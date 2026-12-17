import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { getSession, checkOwnership } from "../../../../lib/auth.helpers.server";
import { calculateAttendance } from "../../../../lib/attendance";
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

  // The rating re-rank gate is manager-only and reads PlayerRating.gamesPlayed —
  // the reset endpoint's own count — not the attendance appearances above. A
  // viewer never gets the trigger on their own row. Non-managers and events with
  // ratings off get null/false, so the page never disagrees with the server.
  const { isOwner, isAdmin, session: authSession } = await checkOwnership(request, event.ownerId, session ?? undefined, eventId);
  let viewerNameKey: string | null = null;
  if (authSession?.user?.id) {
    const own = await prisma.eventPlayer.findFirst({
      where: { eventId, userId: authSession.user.id },
      select: { name: true },
    });
    viewerNameKey = own?.name.toLowerCase() ?? null;
  }
  let players = result.players.map((p) => ({ ...p, ratingGamesPlayed: null as number | null, canRerank: false }));
  if ((isOwner || isAdmin) && event.eloEnabled && players.length > 0) {
    const names = players.map((p) => p.name);
    const rows = await prisma.playerRating.findMany({
      where: { eventId, name: { in: names } },
      select: { name: true, gamesPlayed: true },
    });
    const gamesByName = new Map(rows.map((r) => [r.name.toLowerCase(), r.gamesPlayed]));
    players = players.map((p) => {
      const gamesPlayed = gamesByName.get(p.name.toLowerCase()) ?? 0;
      return {
        ...p,
        ratingGamesPlayed: gamesPlayed,
        canRerank: gamesPlayed <= RE_RERANK_MAX_GAMES && p.name.toLowerCase() !== viewerNameKey,
      };
    });
  }

  return Response.json({ ...result, players });
};
