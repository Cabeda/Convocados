import type { APIRoute } from "astro";
import { prisma } from "../../../../../lib/db.server";
import { getSession } from "../../../../../lib/auth.helpers.server";
import { rateLimitResponse } from "../../../../../lib/apiRateLimit.server";
import { confirmSpot } from "../../../../../lib/priority.server";
import { grantActiveSpot } from "../../../../../lib/game.server";
import { upsertEventPlayerForRoster } from "../../../../../lib/rosterCore.server";
import { finishRosterAdd } from "../../../../../lib/teamFormation.server";
import { isBannedFromEvent } from "../../../../../lib/eventAuthz.server";

/** POST — player confirms their priority spot */
export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const session = await getSession(request);
  if (!session?.user) return Response.json({ error: "Authentication required." }, { status: 401 });

  const event = await prisma.event.findUnique({
    where: { id: params.id },
    select: { id: true, dateTime: true, currentGameId: true, maxPlayers: true },
  });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  if (await isBannedFromEvent(event.id, session.user.id)) {
    return Response.json({ error: "This account is banned from this event.", code: "EVENT_BANNED" }, { status: 403 });
  }

  const result = await confirmSpot(event.id, session.user.id, event.dateTime);
  if (!result) return Response.json({ error: "No pending confirmation found." }, { status: 404 });

  if (result.status === "confirmed") {
    // ADR 0016: the roster keys a player on their event-scoped identity, not
    // on the caller's current display name. A user who renamed their account
    // after joining must land on the row the active slice and the teams draw
    // already use — keying on session.user.name would mint a second identity
    // for the same person and the confirmed spot would be silently skipped.
    const existingPlayer = await prisma.player.findFirst({
      where: { eventId: event.id, userId: session.user.id },
    });
    const rosterIdentity = await prisma.eventPlayer.findFirst({
      where: { eventId: event.id, userId: session.user.id },
      select: { name: true },
    });
    const rosterName = rosterIdentity?.name ?? existingPlayer?.name ?? session.user.name;

    // Auto-add player to the event if not already there
    if (!existingPlayer) {
      const maxOrder = await prisma.player.aggregate({
        where: { eventId: event.id },
        _max: { order: true },
      });
      await prisma.player.create({
        data: {
          eventId: event.id,
          name: rosterName,
          userId: session.user.id,
          order: (maxOrder._max.order ?? -1) + 1,
        },
      });
    }

    // ADR 0016/0020: guaranteed active spot via GameParticipant. Confirming a
    // priority spot always yields an active slot — if the game is full, the
    // last non-priority active player is evicted to the bench.
    if (event.currentGameId) {
      const eventPlayer = await upsertEventPlayerForRoster(event.id, {
        name: rosterName,
        userId: session.user.id,
        user: { id: session.user.id, name: rosterName },
      });
      await grantActiveSpot(
        event.id,
        event.currentGameId,
        eventPlayer.id,
        event.maxPlayers,
      );
      // Team sync seam: place when active (grantActiveSpot already evicted a
      // non-priority player if needed — validateTeams inside the seam evicts
      // them from the draw), draw when full and undrawn.
      await finishRosterAdd(event.id, eventPlayer.name, event.maxPlayers, event.currentGameId);
    }
  }

  return Response.json({ ok: true, status: result.status });
};
