import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { rateLimitResponse } from "../../../../lib/apiRateLimit.server";
import { getSession } from "../../../../lib/auth.helpers.server";

import { authorizeEventMutation } from "../../../../lib/eventAuthz.server";
import { finishRosterAdd } from "../../../../lib/teamFormation.server";
import { enqueuePushSetupHintSafe } from "../../../../lib/pushSetupHint";

const UNDO_WINDOW_MS = 60_000; // 60 seconds

/**
 * A player may take their own place back, and only that. Everything is read from what the server recorded, never from
 * the token the client sends back:
 *  - the removal was the player's own: the Rsvp "no" has no `respondedByUserId` (an organizer's removal stamps theirs), so
 *    an organizer's removal cannot be undone by the person it removed;
 *  - it happened within the undo window, by the server's clock (the client's `removedAt` is only a hint);
 *  - the name was theirs, resolved the way leave resolves it (EventPlayer.userId, else the linked Player row).
 */
async function isTakingOwnPlaceBack(
  request: Request, eventId: string, currentGameId: string | null, name: string, userId: unknown,
): Promise<boolean> {
  const session = await getSession(request);
  const me = session?.user?.id;
  if (!me || userId !== me || !currentGameId) return false;
  const ep = await prisma.eventPlayer.findUnique({ where: { eventId_name: { eventId, name } }, select: { id: true, userId: true } });
  if (!ep) return false;
  const player = ep.userId ? null : await prisma.player.findUnique({ where: { eventId_name: { eventId, name } }, select: { userId: true } });
  if ((ep.userId ?? player?.userId ?? null) !== me) return false;
  const rsvp = await prisma.rsvp.findUnique({
    where: { eventPlayerId_gameId: { eventPlayerId: ep.id, gameId: currentGameId } },
    select: { status: true, respondedAt: true, respondedByUserId: true },
  });
  return rsvp?.status === "no" && rsvp.respondedByUserId === null && !!rsvp.respondedAt
    && Date.now() - rsvp.respondedAt.getTime() <= UNDO_WINDOW_MS;
}

/** POST — undo a player removal by re-inserting them at their original position */
export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const eventId = params.id ?? "";
  const { name, order, userId, removedAt } = await request.json();

  if (!name || typeof order !== "number" || !removedAt) {
    return Response.json({ error: "Invalid undo data." }, { status: 400 });
  }

  // Check time window
  if (Date.now() - removedAt > UNDO_WINDOW_MS) {
    return Response.json({ error: "Undo window expired." }, { status: 410 });
  }

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    include: { players: { orderBy: { order: "asc" } } },
  });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  // Undo re-adds a player and can link an account, so it is an organizer action.
  // Ownerless events stay openly manageable while unlisted (no-account flow).
  const authz = await authorizeEventMutation(request, event);
  if (!authz.allowed && !(await isTakingOwnPlaceBack(request, eventId, event.currentGameId, name, userId))) {
    return Response.json({ error: "Only the event owner can do this." }, { status: 403 });
  }

  // Removal soft-archives the Player row, so the undo must revive that row
  // rather than insert a second one: the unique (eventId, name) constraint sees
  // the archived row. Only a genuinely active player blocks the undo.
  const active = event.players.filter((p) => p.archivedAt === null);
  const existing = active.find((p) => p.name === name);
  if (existing) {
    return Response.json({ error: `"${name}" is already in the list.` }, { status: 409 });
  }
  const archived = event.players.find((p) => p.name === name && p.archivedAt !== null);

  // Shift active players at or after the original position to make room
  const toShift = active.filter((p) => p.order >= order);
  await prisma.$transaction([
    ...toShift.map((p) =>
      prisma.player.update({ where: { id: p.id }, data: { order: p.order + 1 } })
    ),
    archived
      ? prisma.player.update({
          where: { id: archived.id },
          data: { archivedAt: null, order, userId: userId ?? archived.userId },
        })
      : prisma.player.create({
          data: {
            name,
            eventId,
            order,
            userId: userId ?? null,
          },
        }),
  ]);

  // Restore follow if the player had a linked account
  if (userId) {
    await prisma.eventFollow.upsert({
      where: { eventId_userId: { eventId, userId } },
      create: { eventId, userId },
      update: {},
    });
    enqueuePushSetupHintSafe(userId, eventId);
  }

  // ADR 0016: restore GameParticipant for the current Game. The removal
  // wrote Rsvp="no" (Declined roster) — restoring presence resets it to "yes".
  if (event.currentGameId) {
    const ep = await prisma.eventPlayer.findUnique({
      where: { eventId_name: { eventId, name } },
    });
    if (ep) {
      await prisma.gameParticipant.upsert({
        where: { gameId_eventPlayerId: { gameId: event.currentGameId, eventPlayerId: ep.id } },
        create: { gameId: event.currentGameId, eventPlayerId: ep.id, order, status: "active" },
        update: { archivedAt: null, order, status: "active" },
      });
      await prisma.rsvp.upsert({
        where: { eventPlayerId_gameId: { eventPlayerId: ep.id, gameId: event.currentGameId } },
        create: { eventPlayerId: ep.id, gameId: event.currentGameId, status: "yes", respondedAt: new Date() },
        update: { status: "yes", respondedAt: new Date() },
      });
    }
  }

  // Re-sync teams if the restored player is in the active range. This must run
  // AFTER the GameParticipant restore above: addPlayerToTeams derives the
  // active slice from the current game's participants, so calling it while the
  // leaver is still archived sees them as bench and silently skips them —
  // leaving the restored player off the draw entirely.
  // Team sync seam: place when active (self-guards on the restored order),
  // evict stale members, draw when the roster is full and undrawn.
  await finishRosterAdd(eventId, name, event.maxPlayers, event.currentGameId);


  return Response.json({ ok: true });
};
