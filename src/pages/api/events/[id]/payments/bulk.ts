import type { APIRoute } from "astro";
import { prisma } from "~/lib/db.server";
import { getSession } from "~/lib/auth.helpers.server";
import { authorizeEventMutation } from "~/lib/eventAuthz.server";
import { rateLimitResponse } from "~/lib/apiRateLimit.server";
import { enqueueNotification, drainNotificationQueue } from "~/lib/notificationQueue.server";
import { recordReceived } from "~/lib/payments.server";
import { bulkMarkCurrentGamePaymentsPaid } from "~/lib/eventPayments.server";

/** PUT — bulk mark all pending/sent payments as paid. Owner/Admin only. */
export const PUT: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const eventId = params.id ?? "";
  const event = await prisma.event.findUnique({ where: { id: eventId } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const authz = await authorizeEventMutation(request, event);
  if (!authz.allowed) {
    return Response.json({ error: "Only the event owner can do this." }, { status: 403 });
  }

  const eventCost = await prisma.eventCost.findUnique({ where: { eventId } });
  if (!eventCost) return Response.json({ error: "No cost set for this event." }, { status: 404 });

  // ADR 0017: Get players with pending payments before bulk update to notify them.
  // #2173: with a current Game, settle that Game's roll; pre-Game Events keep
  // the legacy rows until #1987.
  const live = await bulkMarkCurrentGamePaymentsPaid(eventId);
  const legacyPending = live ? [] : await prisma.playerPayment.findMany({
    where: { eventCostId: eventCost.id, status: { in: ["pending", "sent"] } },
    select: { playerName: true },
  });
  const result = live ? { count: live.updated } : await prisma.playerPayment.updateMany({
    where: { eventCostId: eventCost.id, status: { in: ["pending", "sent"] } },
    data: { status: "paid", paidAt: new Date() },
  });
  const pendingRows: Array<{ playerName: string; amount?: number }> = live ? live.rows : legacyPending;
  const pendingPlayerNames = pendingRows.map((p) => p.playerName);
  const gameId = live ? live.gameId : event.currentGameId ?? undefined;

  // ADR 0019 §2: confirm each player through recordReceived — the single ledger
  // write for a received payment — rather than hand-rolling the credit. The
  // roll row's amount is passed so the credit matches the share the organizer
  // settled; a per-game override routinely differs from the template's share.
  if (pendingRows.length > 0) {
    const session = await getSession(request);
    const markedById = session?.user?.id ?? event.ownerId ?? "unknown";
    for (const row of pendingRows) {
      await recordReceived({ eventId, playerName: row.playerName, markedById, gameId, amount: row.amount });
    }
  }

  // ADR 0017: Notify each player whose payment was confirmed (via queue, addressed to the payer)
  if (pendingPlayerNames.length > 0) {
    const players = await prisma.player.findMany({
      where: { eventId, name: { in: pendingPlayerNames }, userId: { not: null } },
      select: { userId: true },
    });
    for (const p of players) {
      if (!p.userId) continue;
      await enqueueNotification(eventId, "payment_confirmed", {
        title: event.title,
        key: "notifyPaymentConfirmed",
        params: { title: event.title },
        url: `/events/${eventId}?action=pay`,
        spotsLeft: 0,
        recipientUserIds: [p.userId],
      });
    }
    if (!process.env.VITEST) {
      await drainNotificationQueue().catch(() => {});
    }
  }

  return Response.json({ ok: true, updated: result.count });
};
