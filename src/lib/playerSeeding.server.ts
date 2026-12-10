/**
 * "Know this player" seeding — the DB half of `playerSeeding.ts`.
 *
 * Who may answer: the event owner/admins and any signed-in group member
 * (linked EventPlayer/Player row). Anonymous and outsider callers cannot, and
 * nobody answers about themselves. Answers never expose a rating: the API
 * returns names and vote progress only, so the owner/admin-only ratings gate
 * (`GET /api/events/[id]/ratings`) stays intact for non-admins.
 *
 * Each informative answer writes the newcomer's estimate straight onto their
 * PlayerRating (`rating` + `initialRating` + OpenSkill posterior), gamesPlayed
 * still 0 — so `balanceTeams` uses it immediately and `recalculateAllRatings`
 * later replays history from it. Players with real games are never touched.
 */
import { prisma } from "./db.server";
import { checkOwnership } from "./auth.helpers.server";
import { enqueueNotification } from "./notificationQueue.server";
import {
  applySeedingVotes,
  pickAnchor,
  SEED_PRIOR,
  SEED_VOTES_NEEDED,
  type AnchorInfo,
  type SeedingChoice,
  type SeedingVote,
} from "./playerSeeding";
import { DEFAULT_MU, DEFAULT_SIGMA, ratingToMu } from "./skill";
import { logEvent } from "./eventLog.server";

export interface SeedingVoter {
  userId: string;
  name: string;
}

export type NextComparison =
  | {
      kind: "next";
      candidateName: string;
      anchorName: string;
      /** Profile photo of the linked account, when the player has one. */
      candidateImageUrl: string | null;
      anchorImageUrl: string | null;
      informativeVotes: number;
      votesNeeded: number;
    }
  | { kind: "done" };

export type RecordVoteResult =
  | { ok: true; next: NextComparison }
  | { ok: false; status: 400 | 403 | 409; error: string };

/** Two "don't know"s about the same newcomer and we stop asking this voter. */
const SKIPS_PER_CANDIDATE = 2;

interface RosterPlayer {
  name: string;
  userId: string | null;
  imageUrl: string | null;
}

interface SeedingContext {
  roster: RosterPlayer[];
  ratingByName: Map<string, { rating: number; mu: number; sigma: number; gamesPlayed: number }>;
  votesByCandidate: Map<string, SeedingVote[]>;
  /** `${candidateName}::${anchorName}` pairs (JSON-tuple key) this voter already answered. */
  voterSeenPairs: Set<string>;
  voterSkipCountByCandidate: Map<string, number>;
}

function pairKey(candidate: string, anchor: string): string {
  return JSON.stringify([candidate.toLowerCase(), anchor.toLowerCase()]);
}

function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Resolve who is asking, or why they may not. Owner/admins always may;
 * everyone else needs a linked player row in this group.
 */
export async function resolveSeedingVoter(
  request: Request,
  event: { id: string; ownerId: string | null; eloEnabled: boolean },
): Promise<{ voter: SeedingVoter } | { error: string; status: 401 | 403 }> {
  const { isOwner, isAdmin, session } = await checkOwnership(request, event.ownerId, undefined, event.id);
  const user = session?.user;
  if (!user) return { error: "Sign in to rank new players.", status: 401 };
  if (!event.eloEnabled) return { error: "Ratings are turned off for this event.", status: 403 };
  if (isOwner || isAdmin) return { voter: { userId: user.id, name: user.name } };

  const linked =
    (await prisma.eventPlayer.findFirst({
      where: { eventId: event.id, userId: user.id },
      select: { id: true },
    })) ??
    (await prisma.player.findFirst({
      where: { eventId: event.id, userId: user.id },
      select: { id: true },
    }));
  if (!linked) return { error: "Only players in this game can rank new players.", status: 403 };
  return { voter: { userId: user.id, name: user.name } };
}

async function loadContext(eventId: string, voterUserId: string): Promise<SeedingContext> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { currentGameId: true },
  });

  // The next game's roster when there is one; the group roster otherwise.
  let roster: RosterPlayer[] = [];
  if (event?.currentGameId) {
    const participants = await prisma.gameParticipant.findMany({
      where: { gameId: event.currentGameId, status: "active", archivedAt: null },
      select: { eventPlayer: { select: { name: true, userId: true } } },
    });
    roster = participants.map((p) => ({ name: p.eventPlayer.name, userId: p.eventPlayer.userId, imageUrl: null }));
  }
  if (roster.length === 0) {
    const eventPlayers = await prisma.eventPlayer.findMany({
      where: { eventId },
      select: { name: true, userId: true },
    });
    roster = eventPlayers.map((p) => ({ name: p.name, userId: p.userId, imageUrl: null }));
  }
  if (roster.length === 0) {
    roster = await prisma.player
      .findMany({ where: { eventId, archivedAt: null }, select: { name: true, userId: true } })
      .then((rows) => rows.map((p) => ({ name: p.name, userId: p.userId, imageUrl: null })));
  }

  // Profile photos for linked accounts — the swipe deck shows a face when
  // there is one (same image the player lists already render).
  const linkedIds = roster.map((p) => p.userId).filter((id): id is string => !!id);
  if (linkedIds.length > 0) {
    const users = await prisma.user.findMany({
      where: { id: { in: linkedIds } },
      select: { id: true, image: true },
    });
    const imageById = new Map(users.map((u) => [u.id, u.image]));
    for (const player of roster) {
      player.imageUrl = player.userId ? imageById.get(player.userId) ?? null : null;
    }
  }

  const [ratingRows, voteRows] = await Promise.all([
    prisma.playerRating.findMany({ where: { eventId } }),
    prisma.knowPlayerVote.findMany({ where: { eventId }, orderBy: { createdAt: "asc" } }),
  ]);

  const ratingByName = new Map(
    ratingRows.map((r) => [
      r.name,
      {
        rating: r.rating,
        mu: r.ratingMu ?? ratingToMu(r.rating),
        sigma: r.ratingSigma ?? DEFAULT_SIGMA,
        gamesPlayed: r.gamesPlayed,
      },
    ]),
  );

  const votesByCandidate = new Map<string, SeedingVote[]>();
  const voterSeenPairs = new Set<string>();
  const voterSkipCountByCandidate = new Map<string, number>();
  for (const row of voteRows) {
    const list = votesByCandidate.get(row.candidateName) ?? [];
    list.push({
      anchorName: row.anchorName,
      anchorMu: row.anchorMu,
      anchorSigma: row.anchorSigma,
      choice: row.choice as SeedingChoice,
    });
    votesByCandidate.set(row.candidateName, list);
    if (row.voterUserId === voterUserId) {
      voterSeenPairs.add(pairKey(row.candidateName, row.anchorName));
      if (row.choice === "skip") {
        // An anchorless skip is the explicit "don't know him" from a
        // notification action — it alone retires this candidate for the voter.
        const weight = row.anchorName === "" ? SKIPS_PER_CANDIDATE : 1;
        voterSkipCountByCandidate.set(
          row.candidateName,
          (voterSkipCountByCandidate.get(row.candidateName) ?? 0) + weight,
        );
      }
    }
  }

  return { roster, ratingByName, votesByCandidate, voterSeenPairs, voterSkipCountByCandidate };
}

function isVoterPlayer(player: RosterPlayer, voter: SeedingVoter): boolean {
  return player.userId === voter.userId || sameName(player.name, voter.name);
}

/** Established ladder rung or already-seeded newcomer, as an anchor. */
function anchorPoolFor(ctx: SeedingContext, candidate: RosterPlayer, voter: SeedingVoter): AnchorInfo[] {
  const pool: AnchorInfo[] = [];
  for (const player of ctx.roster) {
    if (sameName(player.name, candidate.name) || isVoterPlayer(player, voter)) continue;
    const row = ctx.ratingByName.get(player.name);
    if (!row) continue;
    const votes = ctx.votesByCandidate.get(player.name) ?? [];
    if (row.gamesPlayed > 0 || applySeedingVotes(votes).seeded) {
      pool.push({ name: player.name, rating: row.rating, mu: row.mu, sigma: row.sigma });
    }
  }
  if (pool.length > 0) return pool;
  // Cold start — nobody carries a ladder yet. Compare against the unseeded
  // crowd at the prior; seeded players join the pool above as they finish.
  return ctx.roster
    .filter((p) => !sameName(p.name, candidate.name) && !isVoterPlayer(p, voter))
    .map((p) => ({ name: p.name, rating: SEED_PRIOR.rating, mu: SEED_PRIOR.mu, sigma: SEED_PRIOR.sigma }));
}

function candidateEstimate(ctx: SeedingContext, candidateName: string) {
  return applySeedingVotes(ctx.votesByCandidate.get(candidateName) ?? []);
}

export async function nextComparison(
  eventId: string,
  voter: SeedingVoter,
  preferredCandidateName?: string,
): Promise<NextComparison> {
  const ctx = await loadContext(eventId, voter.userId);

  // Order that minimises total questions when a creator adds a pile of names
  // and swipes through them: finish whoever is already started (most reads
  // first — each finished player joins the ladder as a real anchor, so the
  // next insertion searches a real ladder), then untouched players in
  // roster (join) order. Round-robin by fewest votes would spend early
  // questions against the all-1000 prior crowd and context-switch constantly.
  const candidates = ctx.roster
    .map((player, rosterIndex) => ({ player, rosterIndex }))
    .filter(({ player }) => !isVoterPlayer(player, voter))
    .map(({ player, rosterIndex }) => ({
      player,
      rosterIndex,
      estimate: candidateEstimate(ctx, player.name),
      row: ctx.ratingByName.get(player.name),
      skips: ctx.voterSkipCountByCandidate.get(player.name) ?? 0,
    }))
    .filter(
      (c) =>
        c.skips < SKIPS_PER_CANDIDATE &&
        !c.estimate.seeded &&
        (!c.row || c.row.gamesPlayed === 0),
    )
    .sort((a, b) => {
      const aStarted = a.estimate.informativeVotes > 0 ? 0 : 1;
      const bStarted = b.estimate.informativeVotes > 0 ? 0 : 1;
      return (
        aStarted - bStarted ||
        b.estimate.informativeVotes - a.estimate.informativeVotes ||
        a.rosterIndex - b.rosterIndex
      );
    });

  if (preferredCandidateName) {
    // The post-add deck asks for the player just named: serve them first, and
    // report done when they are not rankable by this voter (already seeded,
    // has games, or this voter already said they don't know them).
    const idx = candidates.findIndex((c) => sameName(c.player.name, preferredCandidateName));
    if (idx < 0) return { kind: "done" };
    const [preferred] = candidates.splice(idx, 1);
    candidates.unshift(preferred);
  }

  for (const candidate of candidates) {
    const exclude = new Set(
      ctx.roster
        .filter((p) => ctx.voterSeenPairs.has(pairKey(candidate.player.name, p.name)))
        .map((p) => p.name),
    );
    const anchor = pickAnchor(
      anchorPoolFor(ctx, candidate.player, voter),
      candidate.estimate.rating,
      exclude,
    );
    if (anchor) {
      return {
        kind: "next",
        candidateName: candidate.player.name,
        anchorName: anchor.name,
        candidateImageUrl: candidate.player.imageUrl,
        anchorImageUrl: ctx.roster.find((p) => sameName(p.name, anchor.name))?.imageUrl ?? null,
        informativeVotes: candidate.estimate.informativeVotes,
        votesNeeded: SEED_VOTES_NEEDED,
      };
    }
  }
  return { kind: "done" };
}

export async function recordVote(
  eventId: string,
  voter: SeedingVoter,
  input: { candidateName: string; anchorName: string; choice: SeedingChoice },
): Promise<RecordVoteResult> {
  const ctx = await loadContext(eventId, voter.userId);
  const candidate = ctx.roster.find((p) => sameName(p.name, input.candidateName));
  if (!candidate) return { ok: false, status: 400, error: "That player is not in this game." };
  if (isVoterPlayer(candidate, voter)) {
    return { ok: false, status: 403, error: "You cannot rank yourself." };
  }
  const candidateRow = ctx.ratingByName.get(candidate.name);
  const estimate = candidateEstimate(ctx, candidate.name);
  if (estimate.seeded || (candidateRow && candidateRow.gamesPlayed > 0)) {
    return { ok: false, status: 400, error: "That player already has a rating." };
  }
  if ((ctx.voterSkipCountByCandidate.get(candidate.name) ?? 0) >= SKIPS_PER_CANDIDATE) {
    return { ok: false, status: 403, error: "You already said you don't know this player." };
  }
  const anchor = anchorPoolFor(ctx, candidate, voter).find((a) => sameName(a.name, input.anchorName));
  if (!anchor) return { ok: false, status: 400, error: "That comparison is not on the board." };
  if (ctx.voterSeenPairs.has(pairKey(candidate.name, anchor.name))) {
    return { ok: false, status: 409, error: "You already answered this one." };
  }

  await prisma.knowPlayerVote.create({
    data: {
      eventId,
      candidateName: candidate.name,
      anchorName: anchor.name,
      anchorMu: anchor.mu,
      anchorSigma: anchor.sigma,
      voterUserId: voter.userId,
      voterName: voter.name,
      choice: input.choice,
    },
  });

  if (input.choice !== "skip") {
    const votes = ctx.votesByCandidate.get(candidate.name) ?? [];
    const next = applySeedingVotes([
      ...votes,
      { anchorName: anchor.name, anchorMu: anchor.mu, anchorSigma: anchor.sigma, choice: input.choice },
    ]);
    const rounded = Math.round(next.rating);
    await prisma.playerRating.upsert({
      where: { eventId_name: { eventId, name: candidate.name } },
      create: {
        eventId,
        name: candidate.name,
        rating: next.rating,
        ratingMu: next.mu,
        ratingSigma: next.sigma,
        initialRating: rounded,
      },
      update: { rating: next.rating, ratingMu: next.mu, ratingSigma: next.sigma, initialRating: rounded },
    });
    await prisma.eventPlayer.updateMany({
      where: { eventId, name: candidate.name },
      data: { rating: next.rating, ratingMu: next.mu, ratingSigma: next.sigma },
    });
  }

  return { ok: true, next: await nextComparison(eventId, voter) };
}

/**
 * The notification's "Don't know him" button: the voter declares they cannot
 * judge this candidate at all. Recorded as one anchorless skip (which alone
 * retires the candidate for this voter — see loadContext) and the ping that
 * brought them here is marked read. Idempotent; a no-op for a player who is
 * already seeded or has real games.
 */
export async function dismissCandidate(
  eventId: string,
  voter: SeedingVoter,
  candidateName: string,
): Promise<RecordVoteResult> {
  const ctx = await loadContext(eventId, voter.userId);
  const candidate = ctx.roster.find((p) => sameName(p.name, candidateName));
  if (!candidate) return { ok: false, status: 400, error: "That player is not in this game." };
  if (isVoterPlayer(candidate, voter)) {
    return { ok: false, status: 403, error: "You cannot rank yourself." };
  }

  const row = ctx.ratingByName.get(candidate.name);
  const already = ctx.voterSeenPairs.has(pairKey(candidate.name, ""));
  if (!already && !candidateEstimate(ctx, candidate.name).seeded && (!row || row.gamesPlayed === 0)) {
    await prisma.knowPlayerVote.create({
      data: {
        eventId,
        candidateName: candidate.name,
        anchorName: "",
        anchorMu: SEED_PRIOR.mu,
        anchorSigma: SEED_PRIOR.sigma,
        voterUserId: voter.userId,
        voterName: voter.name,
        choice: "skip",
      },
    });
  }

  // Match on the parsed name, not SQL LIKE: `_`/`%` in a name are wildcards
  // there and could clear a different player's ping.
  const pings = await prisma.inAppNotification.findMany({
    where: { userId: voter.userId, eventId, type: "know_player", readAt: null },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { id: true, body: true },
  });
  const ping = pings.find((p) => {
    try {
      const params = JSON.parse(p.body.slice(p.body.indexOf(":") + 1)) as { name?: unknown };
      return params.name === candidate.name;
    } catch {
      return false;
    }
  });
  if (ping) {
    await prisma.inAppNotification.update({ where: { id: ping.id }, data: { readAt: new Date() } });
  }

  return { ok: true, next: await nextComparison(eventId, voter) };
}

/**
 * Admin "this seed is wrong, start over" — pre-debut only. Deletes the
 * candidate's votes and returns their rating to the fresh prior so the group
 * ranks them again. A player with real games is refused: match evidence
 * outranks opinions, and the initial-rating edit is the tool for that case.
 */
export async function resetCandidate(
  eventId: string,
  candidateName: string,
  actorName: string | null,
  actorId: string | null,
): Promise<RecordVoteResult> {
  const ctx = await loadContext(eventId, "");
  let candidate = ctx.roster.find((p) => sameName(p.name, candidateName));
  if (!candidate) {
    // Rankings lists every seeded group member, not only the current game's
    // participants — fall back to the group roster so the button never lies.
    const ep = await prisma.eventPlayer.findFirst({
      where: { eventId, name: candidateName },
      select: { name: true, userId: true },
    });
    if (ep) candidate = { ...ep, imageUrl: null };
  }
  if (!candidate) return { ok: false, status: 400, error: "That player is not in this game." };
  const row = ctx.ratingByName.get(candidate.name);
  if (row && row.gamesPlayed > 0) {
    return {
      ok: false,
      status: 400,
      error: "This player already has games — edit their initial rating instead of re-ranking by opinion.",
    };
  }

  await prisma.knowPlayerVote.deleteMany({ where: { eventId, candidateName: candidate.name } });
  await prisma.playerRating.upsert({
    where: { eventId_name: { eventId, name: candidate.name } },
    create: {
      eventId,
      name: candidate.name,
      rating: 1000,
      ratingMu: DEFAULT_MU,
      ratingSigma: DEFAULT_SIGMA,
      initialRating: null,
    },
    update: { rating: 1000, ratingMu: DEFAULT_MU, ratingSigma: DEFAULT_SIGMA, initialRating: null },
  });
  await prisma.eventPlayer.updateMany({
    where: { eventId, name: candidate.name },
    data: { rating: 1000, ratingMu: DEFAULT_MU, ratingSigma: DEFAULT_SIGMA },
  });
  logEvent(eventId, "know_player_reset", actorName, actorId, { player: candidate.name });
  return { ok: true, next: await nextComparison(eventId, { userId: actorId ?? "", name: actorName ?? "" }) };
}

/**
 * When a newcomer joins, invite the group to rank them. Fire-and-forget from
 * the join fan-out; deduped against a same-candidate invite from the last 7
 * days so a leave/re-join cycle does not re-ping everyone.
 */
export async function notifyKnowPlayer(
  event: { id: string; title: string; ownerId: string | null; eloEnabled: boolean },
  playerName: string,
  url: string,
): Promise<void> {
  if (!event.eloEnabled) return;
  const row = await prisma.playerRating.findUnique({
    where: { eventId_name: { eventId: event.id, name: playerName } },
    select: { gamesPlayed: true },
  });
  if (row && row.gamesPlayed > 0) return;
  const votes = await prisma.knowPlayerVote.findMany({
    where: { eventId: event.id, candidateName: playerName },
    select: { anchorName: true, anchorMu: true, anchorSigma: true, choice: true },
  });
  if (applySeedingVotes(votes.map((v) => ({ anchorName: v.anchorName, anchorMu: v.anchorMu, anchorSigma: v.anchorSigma, choice: v.choice as SeedingChoice }))).seeded) return;

  const recent = await prisma.notificationJob.findFirst({
    where: {
      eventId: event.id,
      type: "know_player",
      createdAt: { gt: new Date(Date.now() - 7 * 86400_000) },
      payload: { contains: `"name":${JSON.stringify(playerName)}` },
    },
    select: { id: true },
  });
  if (recent) return;

  // Coalesce a creator bulk-adding names: one ping per hour per event, not
  // one per name. The deck (event page / Rankings) surfaces every pending
  // newcomer regardless of which ping brought someone in.
  const recentAny = await prisma.notificationJob.findFirst({
    where: {
      eventId: event.id,
      type: "know_player",
      createdAt: { gt: new Date(Date.now() - 3600_000) },
    },
    select: { id: true },
  });
  if (recentAny) return;

  const [members, admins] = await Promise.all([
    prisma.eventPlayer.findMany({
      where: { eventId: event.id, userId: { not: null } },
      select: { userId: true, name: true },
    }),
    prisma.eventAdmin.findMany({ where: { eventId: event.id }, select: { userId: true } }),
  ]);
  const recipients = new Set<string>();
  for (const member of members) {
    if (member.userId && !sameName(member.name, playerName)) recipients.add(member.userId);
  }
  for (const admin of admins) recipients.add(admin.userId);
  if (event.ownerId) recipients.add(event.ownerId);
  if (recipients.size === 0) return;

  await enqueueNotification(event.id, "know_player", {
    title: event.title,
    key: "notifyKnowPlayer",
    params: { name: playerName },
    url: `${url}?knowPlayer=1`,
    spotsLeft: 0,
    recipientUserIds: [...recipients],
  });
}
