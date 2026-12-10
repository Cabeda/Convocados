import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { checkOwnership } from "../../../../lib/auth.helpers.server";
import { rateLimitResponse } from "~/lib/apiRateLimit.server";

/** POST — transfer ownership to another authenticated player */
export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;
  const eventId = params.id ?? "";
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    include: {
      players: { select: { name: true, userId: true } },
      eventPlayers: { select: { name: true, userId: true } },
    },
  });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const { isOwner } = await checkOwnership(request, event.ownerId);
  if (!isOwner) {
    return Response.json({ error: "Only the event owner can transfer ownership." }, { status: 403 });
  }

  const body = await request.json();
  const targetUserId = String(body.targetUserId ?? "").trim();
  if (!targetUserId) {
    return Response.json({ error: "targetUserId is required." }, { status: 400 });
  }

  // Verify the target user is an authenticated player in this event. ADR 0016:
  // the roster the organizer sees is EventPlayer-backed, and an account-linked
  // player can have no legacy Player row at all (crew-proposal acceptance, or a
  // re-join under a new display name). Accept either identity, with the same
  // name fallback the event GET and leave route use, so the picker never offers
  // a target this route rejects.
  const legacyUserIdByName = new Map<string, string>();
  for (const player of event.players) {
    if (player.userId) legacyUserIdByName.set(player.name, player.userId);
  }
  const targetIsPlayer =
    event.players.some((p) => p.userId === targetUserId) ||
    event.eventPlayers.some(
      (ep) =>
        ep.userId === targetUserId ||
        (ep.userId === null && legacyUserIdByName.get(ep.name) === targetUserId),
    );
  if (!targetIsPlayer) {
    return Response.json({ error: "Target user must be an authenticated player in this event." }, { status: 400 });
  }

  await prisma.event.update({
    where: { id: eventId },
    data: { ownerId: targetUserId },
  });


  return Response.json({ ok: true, ownerId: targetUserId });
};
