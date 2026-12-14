import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { authorizeEventMutation } from "../../../../lib/eventAuthz.server";
import { rateLimitResponse } from "../../../../lib/apiRateLimit.server";
import { recalculateAllRatings } from "../../../../lib/elo.server";
import { backfillUnifiedModel } from "../../../../lib/backfillUnified.server";
import { logEvent } from "../../../../lib/eventLog.server";

export const DELETE: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const eventId = params.id ?? "";
  const event = await prisma.event.findUnique({ where: { id: eventId } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const authz = await authorizeEventMutation(request, event);
  if (!authz.allowed) {
    return Response.json({ error: "Only the event owner or admin can do this." }, { status: 403 });
  }

  const body = await request.json();
  const { name } = body as { name?: string };
  if (!name || typeof name !== "string") {
    return Response.json({ error: "name is required." }, { status: 400 });
  }

  // Purge only reaches durable rows, so materialise the frozen lineups first:
  // a pre-backfill occurrence otherwise keeps the purged name on its snapshot,
  // which occurrenceRoster and the ELO replay still read. Idempotent expand step.
  await backfillUnifiedModel({ eventId });

  const eventPlayers = await prisma.eventPlayer.findMany({ where: { eventId, name }, select: { id: true } });
  const eventPlayerIds = eventPlayers.map((ep) => ep.id);

  await prisma.$transaction(async (tx) => {
    await tx.player.deleteMany({ where: { eventId, name } });
    await tx.playerRating.deleteMany({ where: { eventId, name } });
    await tx.playerPayment.deleteMany({ where: { eventCost: { eventId }, playerName: name } });
    if (eventPlayerIds.length > 0) {
      await tx.game.updateMany({
        where: { eventId, payerEventPlayerId: { in: eventPlayerIds } },
        data: { payerExternalName: name, payerEventPlayerId: null },
      });
    }
    await tx.gamePayment.deleteMany({
      where: {
        game: { eventId },
        OR: [{ playerName: name }, ...(eventPlayerIds.length > 0 ? [{ eventPlayerId: { in: eventPlayerIds } }] : [])],
      },
    });
    await tx.teamMember.deleteMany({ where: { name, team: { eventId } } });
    // MVP tallies read the denormalized voter/voted-for names directly, so a
    // purged winner (or voter) would still render on past games. Delete the
    // identity's votes in this event only — the same display name in another
    // event is a different identity. Both links are tried because gameId is
    // nullable on legacy votes even after the expand links what it can.
    await tx.mvpVote.deleteMany({
      where: {
        AND: [
          { OR: [{ voterName: name }, { votedForName: name }] },
          { OR: [{ game: { eventId } }, { gameHistory: { eventId } }] },
        ],
      },
    });
    await tx.eventPlayer.deleteMany({ where: { eventId, name } });
  });

  // 6. Recalculate ELO only if enabled for this event
  if (event.eloEnabled) {
    await recalculateAllRatings(eventId);
  }

  await logEvent(eventId, "player_removed", authz.session?.user?.name ?? null, authz.session?.user?.id ?? null, {
    playerName: name,
    purged: true,
  });

  return Response.json({ ok: true });
};
