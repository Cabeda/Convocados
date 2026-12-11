import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";

import { authorizeEventMutation } from "../../../../lib/eventAuthz.server";
import { getSession } from "../../../../lib/auth.helpers.server";
import { authenticateRequest } from "../../../../lib/authenticate.server";
import { canReadEventFinances } from "../../../../lib/eventReadAccess.server";
import { rateLimitResponse } from "../../../../lib/apiRateLimit.server";
import { summarizePayments } from "../../../../lib/paymentSummary";
import { setEventCost } from "../../../../lib/eventCost.server";
import { effectivePaymentMethodsRaw } from "../../../../lib/paymentMethods";
import { resolvePaymentDetails } from "../../../../lib/paymentDetailsResolve.server";
import { listCurrentGamePayments } from "../../../../lib/eventPayments.server";
import { gamePhase } from "../../../../lib/gameStatus";
import { postLedgerEntry, creditRestoredKey } from "../../../../lib/ledger.server";

/** PUT — set or update event cost. Creates/recalculates player payment records. */
export const PUT: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const eventId = params.id ?? "";
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    include: { players: { where: { archivedAt: null }, orderBy: { order: "asc" } } },
  });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const authz = await authorizeEventMutation(request, event);
  if (!authz.allowed) {
    return Response.json({ error: "Only the event owner can do this." }, { status: 403 });
  }

  const body = await request.json();

  try {
    const result = await setEventCost(eventId, body);
    return Response.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : `Non-Error: ${JSON.stringify(err)}`;
    if (message.includes("totalAmount") || message.includes("monthly") || message.includes("dropIn") || message.includes("payment") || message.includes("Invalid type") || message.includes("revolut") || message.includes("Phone number") || message.includes("Value is required")) {
      return Response.json({ error: message }, { status: 400 });
    }
    if (message.includes("No active game")) {
      return Response.json({ error: message }, { status: 400 });
    }
    throw err;
  }
};

/** GET — get event cost with payments and summary. Owner/admin/participant (or ownerless-unlisted link access). */
export const GET: APIRoute = async ({ params, request }) => {
  const eventId = params.id ?? "";
  const event = await prisma.event.findUnique({ where: { id: eventId } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const authCtx = await authenticateRequest(request);
  const userId = authCtx?.userId ?? (await getSession(request))?.user?.id ?? null;

  if (!(await canReadEventFinances(request, event, userId))) {
    return Response.json({ error: "Only event participants can view costs." }, { status: 403 });
  }

  const eventCost = await prisma.eventCost.findUnique({
    where: { eventId },
  });

  if (!eventCost) return Response.json(null);

  // #2173: a current-Game Event serves that Game's roll; a pre-Game Event
  // keeps the legacy rows until #1987.
  const payments = (await listCurrentGamePayments(eventId)) ?? await prisma.playerPayment.findMany({
    where: { eventCostId: eventCost.id },
    orderBy: { playerName: "asc" },
  });
  const { paidCount, paidAmount } = summarizePayments(payments);

  const hasOverride = !!(eventCost.tempPaymentMethods || eventCost.tempPaymentDetails);

  // The crew pays the Payer, not the organizer. Resolve the same account the
  // game_payer_set/nudge payload uses; a game with no payer (or a stood-down
  // one) shows "nobody is collecting" instead of falling back to the Event's
  // organizer account.
  let payerName: string | null = null;
  let resolvedPaymentMethods: unknown[] = [];
  let paymentSource = "none";
  let viewerIsPayer = false;
  if (event.currentGameId) {
    const game = await prisma.game.findUnique({
      where: { id: event.currentGameId },
      select: {
        payerStoodDownAt: true,
        payerExternalName: true,
        payerEventPlayer: { select: { name: true, userId: true } },
      },
    });
    payerName = game && !game.payerStoodDownAt
      ? (game.payerEventPlayer?.name ?? game.payerExternalName ?? null)
      : null;
    if (payerName) {
      const resolved = await resolvePaymentDetails(event.id, event.currentGameId);
      resolvedPaymentMethods = resolved.methods;
      paymentSource = resolved.source;
    }
    viewerIsPayer = Boolean(
      userId && payerName && game?.payerEventPlayer?.userId === userId && !game?.payerStoodDownAt,
    );
  }

  return Response.json({
    ...eventCost,
    hasOverride,
    maxPlayers: event.maxPlayers,
    effectivePaymentMethods: effectivePaymentMethodsRaw(eventCost.tempPaymentMethods, eventCost.paymentMethods),
    resolvedPaymentMethods,
    payerName,
    paymentSource,
    viewerIsPayer,
    effectivePaymentDetails: eventCost.tempPaymentDetails ?? eventCost.paymentDetails ?? null,
    createdAt: eventCost.createdAt.toISOString(),
    updatedAt: eventCost.updatedAt.toISOString(),
    payments: payments.map((p) => ({
      ...p,
      paidAt: p.paidAt?.toISOString() ?? null,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    })),
    summary: {
      paidCount,
      totalCount: payments.length,
      paidAmount,
    },
  });
};

/** DELETE — remove event cost and all payments. */
export const DELETE: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const eventId = params.id ?? "";
  const event = await prisma.event.findUnique({ where: { id: eventId } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const authz = await authorizeEventMutation(request, event);
  if (!authz.allowed) {
    return Response.json({ error: "Only the event owner can do this." }, { status: 403 });
  }

  const existing = await prisma.eventCost.findUnique({ where: { eventId } });
  if (!existing) return Response.json({ error: "No cost set." }, { status: 404 });

  // #2173: only the live roll the deleted EventCost stood for goes with it. A
  // played Game's rows and ledger are frozen history the history surface reads;
  // a cancelled Game was already reversed and archived at cancellation, so its
  // credit_restored and game_cancelled_credit must not be posted twice.
  //
  // The stored status lags the clock: a Game whose kickoff + duration has
  // passed is played even when nothing synced `status`, and deleting it would
  // erase settled history (gameStatus.ts is the one reader of this rule).
  const currentGame = event.currentGameId
    ? await prisma.game.findUnique({ where: { id: event.currentGameId }, select: { id: true, status: true, dateTime: true } })
    : null;
  const phase = currentGame ? gamePhase(currentGame, event.durationMinutes) : null;
  const liveGameId =
    currentGame && (phase === "upcoming" || phase === "in_progress")
      ? currentGame.id
      : null;

  await prisma.$transaction(async (tx) => {
    await tx.eventCost.delete({ where: { id: existing.id } });
    if (!liveGameId) return;

    // syncGamePayments posted these against the roll; left behind, the
    // join gate charges or credits money for a cost that no longer exists. A
    // self-reported credit is a claim about this very share, so it goes with
    // the roll row; a `payment_received` credit a human confirmed is cash that
    // arrived and is deliberately kept (only the payer-auto one is reversed).
    await tx.walletTransaction.deleteMany({
      where: {
        eventId: event.id,
        eventInstanceId: liveGameId,
        OR: [
          { reason: "per_game_share", direction: "debit" },
          { reason: "payment_self_reported", direction: "credit" },
          { reason: "payment_received", direction: "credit", markedById: "payer-auto" },
        ],
      },
    });

    // The ledger is append-only: a Game Unit redeemed against this charge is
    // returned by a compensating `credit_restored`, never by deleting the
    // redemption (same reversal as a cancelled game).
    const redeemed = await tx.walletTransaction.findMany({
      where: { eventId: event.id, eventInstanceId: liveGameId, reason: "credit_redeemed" },
      select: { id: true, userId: true, currency: true, gameUnits: true },
    });
    for (const r of redeemed) {
      await postLedgerEntry(
        {
          eventId: event.id,
          userId: r.userId,
          amountCents: 0,
          currency: r.currency,
          direction: "credit",
          gameUnits: -r.gameUnits,
          reason: "credit_restored",
          eventInstanceId: liveGameId,
          // Shared with cancelCurrentGame: whichever reverser runs second dedupes.
          idempotencyKey: creditRestoredKey(r.id),
        },
        tx,
      );
    }

    await tx.gamePayment.deleteMany({ where: { gameId: liveGameId } });
    await tx.game.update({
      where: { id: liveGameId },
      data: { costTotalAmount: null, costCurrency: null },
    });
  });

  return Response.json({ ok: true });
};
