import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { getSession, checkOwnership } from "../../../../lib/auth.helpers.server";
import { calculateAttendance, withRatingGamesPlayed } from "../../../../lib/attendance";
import { resolveEventReadAccess } from "../../../../lib/eventReadAccess.server";
import { playedGameOccurrences } from "../../../../lib/gameOccurrences.server";
import { RE_RERANK_MAX_GAMES } from "../../../../lib/playerSeeding";

export const GET: APIRoute = async ({ params, request }) => {
  const eventId = params.id ?? "";

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, ownerId: true, accessPassword: true, eloEnabled: true },
  });

  if (!event) {
    return Response.json({ error: "Not found." }, { status: 404 });
  }

  // Who played each game is roster data, so a password-locked Event takes the
  // same gate as its page (ADR 0034). Unlocked Events keep their anonymous read.
  const session = event.accessPassword ? await getSession(request).catch(() => null) : null;
  const access = await resolveEventReadAccess(request, event, session);
  if (!access.granted) {
    return Response.json({ error: "Access denied.", locked: true, reason: access.reason }, { status: 403 });
  }

  const history = await playedGameOccurrences(eventId);
  const result = calculateAttendance(history);

  // Rating re-evaluation gate, manager-only like the ratings endpoint itself:
  // rating-game counts never reach a non-manager, and the trigger only renders
  // where the server already answered canRerank.
  const { isOwner, isAdmin, session: resolvedSession } = await checkOwnership(
    request,
    event.ownerId,
    session ?? undefined,
    eventId,
  );
  let ratingGamesByName: Map<string, number> | null = null;
  let selfName: string | null = null;
  if ((isOwner || isAdmin) && event.eloEnabled) {
    const ratings = await prisma.playerRating.findMany({
      where: { eventId },
      select: { name: true, gamesPlayed: true },
    });
    ratingGamesByName = new Map(ratings.map((r) => [r.name.toLowerCase(), r.gamesPlayed]));
    const userId = resolvedSession?.user?.id ?? null;
    if (userId) {
      const ep = await prisma.eventPlayer.findFirst({
        where: { eventId, userId },
        select: { name: true },
      });
      selfName = ep?.name ?? resolvedSession?.user?.name ?? null;
    }
  }

  return Response.json({
    totalGames: result.totalGames,
    players: withRatingGamesPlayed(result.players, ratingGamesByName, selfName, RE_RERANK_MAX_GAMES),
  });
};
