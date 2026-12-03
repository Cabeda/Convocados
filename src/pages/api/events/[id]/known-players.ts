import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { getSession } from "../../../../lib/auth.helpers.server";
import { resolveEventReadAccess } from "../../../../lib/eventReadAccess.server";

export const GET: APIRoute = async ({ params, request }) => {
  const eventId = params.id ?? "";

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, currentGameId: true, ownerId: true, accessPassword: true },
  });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  // A password-locked Event's roster is exactly what the password withholds
  // (ADR 0034). Unlocked Events keep their anonymous read; account-linked
  // identities stay with the owner, an admin or an invitee.
  const session = await getSession(request).catch(() => null);
  const access = await resolveEventReadAccess(request, event, session);
  if (!access.granted) {
    return Response.json({ error: "Access denied.", locked: true, reason: access.reason }, { status: 403 });
  }

  // Current players in the active game (to exclude from suggestions)
  let currentNames = new Set<string>();
  if (event.currentGameId) {
    const participants = await prisma.gameParticipant.findMany({
      where: { gameId: event.currentGameId, archivedAt: null },
      include: { eventPlayer: { select: { name: true } } },
    });
    currentNames = new Set(participants.map((p) => p.eventPlayer.name.toLowerCase()));
  } else {
    // Fallback: legacy Player table
    const players = await prisma.player.findMany({
      where: { eventId, archivedAt: null },
      select: { name: true },
    });
    currentNames = new Set(players.map((p) => p.name.toLowerCase()));
  }

  // ADR 0016: read all EventPlayers for this event (replaces GameHistory JSON parsing)
  const eventPlayers = await prisma.eventPlayer.findMany({
    where: { eventId },
    select: { name: true, userId: true, gamesPlayed: true },
  });

  const nameCounts = new Map<string, { gamesPlayed: number; userId: string | null }>();
  for (const ep of eventPlayers) {
    nameCounts.set(ep.name, { gamesPlayed: ep.gamesPlayed, userId: ep.userId });
  }

  // Also include followers not already in the map
  const followers = await prisma.eventFollow.findMany({
    where: { eventId },
    include: { user: { select: { id: true, name: true } } },
  });
  for (const f of followers) {
    const name = f.user.name.trim();
    if (name && !nameCounts.has(name)) {
      nameCounts.set(name, { gamesPlayed: 0, userId: f.user.id });
    }
  }

  // Include logged-in user's own name
  // ponytail: ensures self-join autocomplete works even if user has no history/follow
  if (session?.user?.name) {
    const name = session.user.name.trim();
    if (name && !nameCounts.has(name)) {
      nameCounts.set(name, { gamesPlayed: 0, userId: session.user.id });
    }
  }

  const players = Array.from(nameCounts.entries())
    .filter(([name]) => !currentNames.has(name.toLowerCase()))
    .map(([name, data]) => ({
      name,
      gamesPlayed: data.gamesPlayed,
      userId: access.privileged ? data.userId : null,
    }))
    .sort((a, b) => b.gamesPlayed - a.gamesPlayed)
    .slice(0, 30);

  // Resolve profile images for account-linked suggestions in one batch query
  // (EventPlayer has no Prisma relation to User).
  const linkedIds = [...new Set(players.map((p) => p.userId).filter((u): u is string => !!u))];
  const users = linkedIds.length
    ? await prisma.user.findMany({ where: { id: { in: linkedIds } }, select: { id: true, image: true } })
    : [];
  const imageByUserId = new Map(users.map((u) => [u.id, u.image]));

  const payload = players.map((p) => ({
    ...p,
    image: p.userId ? (imageByUserId.get(p.userId) ?? null) : null,
  }));

  return Response.json({ players: payload });
};
