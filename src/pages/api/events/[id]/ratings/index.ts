import type { APIRoute } from "astro";
import { prisma } from "../../../../../lib/db.server";
import { parsePaginationParams, buildPaginatedResponse } from "../../../../../lib/pagination";
import { checkOwnership } from "../../../../../lib/auth.helpers.server";
import { authorizeEventMutation, eventMutationDenied } from "../../../../../lib/eventAuthz.server";
import { rateLimitResponse } from "../../../../../lib/apiRateLimit.server";
import { logEvent } from "../../../../../lib/eventLog.server";
import { recalculateAllRatings } from "../../../../../lib/elo.server";
import { DEFAULT_SIGMA, ratingToMu } from "../../../../../lib/skill";
import { loadCanonicalRosterPools } from "../../../../../lib/gameRoster.server";
import { canonicalSnapshotName } from "../../../../../lib/snapshotParticipants";

export const GET: APIRoute = async ({ params, request }) => {
  const event = await prisma.event.findUnique({ where: { id: params.id } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  // Skill Rating (the lifetime ELO used for balancing) is an owner/admin tool.
  // Players use Season Rank as the player-facing ladder, so raw ELO is never
  // exposed to non-admins — even when showCompetitiveData is on. Season Rank
  // lives behind its own endpoints and stays player-facing.
  const { isOwner, isAdmin } = await checkOwnership(request, event.ownerId, undefined, params.id);
  if (!isOwner && !isAdmin) {
    return Response.json({ error: "Ratings are hidden for this event." }, { status: 403 });
  }

  const url = new URL(request.url);
  const { limit, cursor } = parsePaginationParams(url);

  const ratings = await prisma.playerRating.findMany({
    where: { eventId: params.id },
    orderBy: { rating: "desc" },
    select: { id: true, name: true, rating: true, initialRating: true, gamesPlayed: true, wins: true, draws: true, losses: true },
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });

  // Compute MVP awards per player for this event
  const votes = await prisma.mvpVote.findMany({
    where: { gameHistory: { eventId: params.id } },
    select: { gameHistoryId: true, votedForName: true },
  });
  const mvpCounts = new Map<string, number>();
  if (votes.length > 0) {
    // Group votes by game, find winner(s) per game
    const byGame = new Map<string, Map<string, number>>();
    for (const v of votes) {
      let game = byGame.get(v.gameHistoryId);
      if (!game) { game = new Map(); byGame.set(v.gameHistoryId, game); }
      game.set(v.votedForName, (game.get(v.votedForName) ?? 0) + 1);
    }
    for (const [, tally] of byGame) {
      const max = Math.max(...tally.values());
      if (max < 1) continue;
      for (const [name, count] of tally) {
        if (count === max) mvpCounts.set(name.toLowerCase(), (mvpCounts.get(name.toLowerCase()) ?? 0) + 1);
      }
    }
  }

  const ratingsWithMvp = ratings.map((r) => ({
    ...r,
    rating: Math.round(r.rating),
    initialRating: r.initialRating === null ? null : Math.round(r.initialRating),
    mvpAwards: mvpCounts.get(r.name.toLowerCase()) ?? 0,
  }));

  return Response.json(buildPaginatedResponse(ratingsWithMvp, limit));
};

/**
 * PATCH — Set a player's initial rating (admin/owner only).
 * Body: { name: string, initialRating: number }
 * Requires allowManualRating to be enabled on the event.
 * Players with 0 games: clamped to [800, 1200].
 * Players with games: clamped to [500, 1500], auto-recalculates.
 */
export const PATCH: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const eventId = params.id ?? "";
  const event = await prisma.event.findUnique({ where: { id: eventId } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  // Gate behind allowManualRating setting
  if (!event.allowManualRating) {
    return Response.json({ error: "Manual rating editing is disabled for this event." }, { status: 403 });
  }

  const authz = await authorizeEventMutation(request, event);
  if (!authz.allowed) {
    return eventMutationDenied(authz, "Only the event owner or admin can set ratings.");
  }
  const session = authz.session;

  const body = await request.json();
  const { name, initialRating } = body as { name?: string; initialRating?: number };

  if (!name || typeof name !== "string") {
    return Response.json({ error: "Player name is required." }, { status: 400 });
  }
  if (initialRating === null || typeof initialRating !== "number" || !isFinite(initialRating)) {
    return Response.json({ error: "initialRating must be a number." }, { status: 400 });
  }

  // A manual initial belongs to the canonical roster player: resolve a
  // case-variant spelling against the roster pools (exact, else unique
  // normalized) so the seed lands on the row the replay and formation read,
  // and the post-recalc re-fetch below finds it. An unrecorded name keeps
  // its trimmed spelling, as before.
  const canonicalName = canonicalSnapshotName(name.trim(), await loadCanonicalRosterPools(eventId));

  // Upsert: create if not exists, update if exists
  const existing = await prisma.playerRating.findUnique({
    where: { eventId_name: { eventId, name: canonicalName } },
  });

  // Tighter range for players with 0 games (800-1200), wider for experienced (500-1500)
  const hasGames = existing ? existing.gamesPlayed > 0 : false;
  const min = hasGames ? 500 : 800;
  const max = hasGames ? 1500 : 1200;
  const clamped = Math.round(Math.min(max, Math.max(min, initialRating)));

  const actorName = session?.user?.name ?? null;
  const actorId = session?.user?.id ?? null;

  if (existing) {
    const oldRating = existing.rating;
    const oldInitial = existing.initialRating;

    // If player has no games yet, also update the live rating and reset the
    // OpenSkill posterior to a fresh prior around the new scalar.
    const data = existing.gamesPlayed === 0
      ? { initialRating: clamped, rating: clamped, ratingMu: ratingToMu(clamped), ratingSigma: DEFAULT_SIGMA }
      : { initialRating: clamped };

    const updated = await prisma.playerRating.update({
      where: { id: existing.id },
      data,
    });

    // Audit log
    logEvent(eventId, "rating_initial_set", actorName, actorId, {
      player: canonicalName,
      oldInitialRating: oldInitial,
      newInitialRating: clamped,
      oldRating,
      hasGames,
    });

    // Auto-recalculate if player has games
    let recalculated = false;
    if (existing.gamesPlayed > 0) {
      try {
        await recalculateAllRatings(eventId);
        recalculated = true;
      } catch { /* recalculation is best-effort */ }
    }

    // Re-fetch the rating after potential recalculation
    const final = recalculated
      ? await prisma.playerRating.findUnique({ where: { eventId_name: { eventId, name: canonicalName } } })
      : updated;

    const finalInitial = final?.initialRating ?? updated.initialRating;

    return Response.json({
      ok: true,
      rating: Math.round(final?.rating ?? updated.rating),
      initialRating: finalInitial === null ? null : Math.round(finalInitial),
      needsRecalculate: false,
      recalculated,
    });
  } else {
    const created = await prisma.playerRating.create({
      data: {
        eventId,
        name: canonicalName,
        rating: clamped,
        ratingMu: ratingToMu(clamped),
        ratingSigma: DEFAULT_SIGMA,
        initialRating: clamped,
      },
    });

    // Audit log
    logEvent(eventId, "rating_initial_set", actorName, actorId, {
      player: canonicalName,
      oldInitialRating: null,
      newInitialRating: clamped,
      oldRating: null,
      hasGames: false,
    });

    return Response.json({ ok: true, rating: created.rating, initialRating: created.initialRating, needsRecalculate: false, recalculated: false });
  }
};
