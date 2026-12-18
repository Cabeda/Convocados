/**
 * Payment recording — writes to the per-Event `WalletTransaction` ledger
 * (ADR 0007) and the player's payment record. For an Event with a current Game
 * that record is the Game's `GamePayment` roll (#2173); a pre-Game Event keeps
 * the legacy `PlayerPayment` row until #1987 drops the model. A zero share is
 * paid (OI-2: monthly-covered or fully-redeemed rows stay usable).
 *
 * ADR 0007 — Wallet ledger is the single source of truth for money.
 * ADR 0008 — Monthly subscriptions cover non-cancelled Event instances in
 *             their Subscription Window; missed games earn 1 Game Unit.
 * OI-1    — Monthly subscribers have no per-attendance ledger rows.
 * OI-2    — Monthly-covered or fully-redeemed rows still create a
 *            payment record with amount:0, status:paid.
 *
 * This file is `.server.ts` (not pure) — it talks to Prisma.
 */

import { prisma } from "./db.server";
import { upsertCurrentGamePayment } from "./eventPayments.server";
import { getRosterCapacity } from "./roster.server";
import { computeAvailableUnits, type WalletTx } from "./wallet";
import { perPlayerShare, perPlayerShareCents } from "./gameCost";
import { ledgerKey, postLedgerEntry } from "./ledger.server";
import { ensureSystemUserId, resolvePayerUserId } from "./payerIdentity.server";
import {
  activeSubscriptionCoversDate,
  subscriptionWindowFor,
} from "./monthly";

export type PlayerPaymentMode = "monthly" | "per_game";

export interface RecordPerGameShareArgs {
  eventId: string;
  playerName: string;
  userId: string | null;
  eventInstanceDate: Date;
}

export interface RecordPerGameShareResult {
  mode: PlayerPaymentMode;
  amountCents: number;
  netPlayerPaymentCents: number;
  creditRedeemed: number;
  /** The live GamePayment id on the current Game; null for a pre-Game Event. */
  gamePaymentId: string | null;
  subscriptionId: string | null;
}

/**
 * Find the active MonthlySubscription for this (event, user, instance date),
 * if any.
 */
async function findActiveSubscription(
  eventId: string,
  userId: string,
  eventInstanceDate: Date,
) {
  if (!userId) return null;
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { timezone: true },
  });
  if (!event) return null;
  const window = subscriptionWindowFor(eventInstanceDate, event.timezone || "UTC");
  const sub = await prisma.monthlySubscription.findUnique({
    where: {
      eventId_userId_windowStart: { eventId, userId, windowStart: window.windowStart },
    },
  });
  if (!sub) return null;
  return activeSubscriptionCoversDate(sub, eventInstanceDate) ? sub : null;
}

async function findPlayerByName(eventId: string, playerName: string) {
  return prisma.player.findFirst({ where: { eventId, name: playerName } });
}

async function findEventCost(eventId: string) {
  return prisma.eventCost.findUnique({ where: { eventId } });
}

/** ADR 0019: Resolve per-game share info — gameId, shareCents. */
async function resolveShareInfo(eventId: string, totalAmount: number) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { maxPlayers: true, currentGameId: true },
  });
  const gameId = event?.currentGameId ?? eventId;
  const shareCents = perPlayerShareCents(totalAmount, event?.maxPlayers ?? 1);
  return { gameId, shareCents, currentGameId: event?.currentGameId ?? null };
}

async function readLedgerForUser(eventId: string, userId: string): Promise<WalletTx[]> {
  const rows = await prisma.walletTransaction.findMany({
    where: { eventId, userId },
    select: {
      direction: true,
      reason: true,
      gameUnits: true,
      amountCents: true,
      createdAt: true,
      eventInstanceId: true,
      idempotencyKey: true,
    },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => ({
    direction: r.direction as WalletTx["direction"],
    reason: r.reason as WalletTx["reason"],
    gameUnits: r.gameUnits,
    amountCents: r.amountCents,
    createdAt: r.createdAt,
    eventInstanceId: r.eventInstanceId,
    idempotencyKey: r.idempotencyKey,
  }));
}

/**
 * Record that `playerName` is participating in the Event instance at
 * `eventInstanceDate`. Writes the appropriate ledger rows and, for a current-Game
 * Event, the player's row on that Game's payment roll (#2173). Pre-Game Events
 * keep the legacy PlayerPayment row until #1987 drops the model.
 */
export async function recordPerGameShare(
  args: RecordPerGameShareArgs,
): Promise<RecordPerGameShareResult> {
  const { eventId, playerName, userId, eventInstanceDate } = args;

  const eventCost = await findEventCost(eventId);
  if (!eventCost) {
    throw new Error(`No EventCost for event ${eventId}`);
  }

  // Per-game share in cents (rounded to whole cents), and the Game it belongs to.
  const {
    gameId,
    shareCents: baseShareCents,
    currentGameId,
  } = await resolveShareInfo(eventId, eventCost.totalAmount);

  // 1. Is there an active subscription that covers this date?
  const subscription = userId
    ? await findActiveSubscription(eventId, userId, eventInstanceDate)
    : null;

  // Look up the legacy player for the ledger's fallback User id.
  const player = await findPlayerByName(eventId, playerName);

  // #2173: a current-Game Event has one live payment record — the Game's roll.
  // Resolve the EventPlayer that owns it BEFORE posting any ledger money, so a
  // name with no roster row fails closed instead of leaving an unrepresented
  // charge. Pre-Game Events have no Game to scope to and keep the legacy path.
  let rollTarget: { gameId: string; eventPlayerId: string } | null = null;
  if (currentGameId) {
    const eventPlayer = await prisma.eventPlayer.findUnique({
      where: { eventId_name: { eventId, name: playerName } },
      select: { id: true },
    });
    if (!eventPlayer) {
      throw new Error(`No EventPlayer named ${playerName} on the current Game of event ${eventId}`);
    }
    rollTarget = { gameId, eventPlayerId: eventPlayer.id };
  }

  // 2. Monthly-covered players owe nothing; everyone else pays the share plus
  // the drop-in surcharge.
  const amountCents = subscription ? 0 : baseShareCents + eventCost.dropInSurchargeCents;

  // 3. Is there wallet credit available to cover the share?
  const ledger = !subscription && userId ? await readLedgerForUser(eventId, userId) : [];
  const canRedeem = !subscription && computeAvailableUnits(ledger) > 0;
  const creditRedeemed = canRedeem ? 1 : 0;
  const netPlayerPaymentCents = subscription || canRedeem ? 0 : amountCents;

  // 4. Write ledger rows. Per OI-1 a monthly-covered player has none.
  if (!subscription) {
    const ledgerUserId = userId ?? player?.userId ?? (await ensureSystemUserId(eventId, playerName));
    await postLedgerEntry({
      eventId,
      userId: ledgerUserId,
      amountCents,
      currency: eventCost.currency,
      direction: "debit",
      reason: "per_game_share",
      eventInstanceId: gameId,
    });
    // 5. If credit was redeemed, write the credit_redeemed row.
    if (canRedeem) {
      await postLedgerEntry({
        eventId,
        userId: ledgerUserId,
        amountCents: 0,
        currency: eventCost.currency,
        direction: "credit",
        gameUnits: -1,
        reason: "credit_redeemed",
        eventInstanceId: gameId,
      });
    }
  }

  // 6. Record the amount owed on the one live payment record. A zero share
  // (monthly-covered or fully redeemed) is a paid row, as on the legacy ledger.
  const isPaid = netPlayerPaymentCents === 0;
  let gamePaymentId: string | null = null;
  if (rollTarget) {
    const row = await upsertCurrentGamePayment({
      ...rollTarget,
      playerName,
      amount: netPlayerPaymentCents / 100,
      status: isPaid ? "paid" : "pending",
      paidAt: isPaid ? new Date() : null,
    });
    gamePaymentId = row.id;
  } else {
    await prisma.playerPayment.upsert({
      where: {
        eventCostId_playerName: { eventCostId: eventCost.id, playerName },
      },
      create: {
        eventCostId: eventCost.id,
        playerName,
        amount: netPlayerPaymentCents / 100,
        status: isPaid ? "paid" : "pending",
        ...(isPaid && { paidAt: new Date() }),
      },
      update: {
        amount: netPlayerPaymentCents / 100,
        status: isPaid ? "paid" : "pending",
        ...(isPaid && { paidAt: new Date() }),
      },
    });
  }

  return {
    mode: subscription ? "monthly" : "per_game",
    amountCents,
    netPlayerPaymentCents,
    creditRedeemed,
    gamePaymentId,
    subscriptionId: subscription?.id ?? null,
  };
}

// ─── recordSelfReported / recordReceived ───────────────────────────────────

export interface RecordSelfReportedArgs {
  eventId: string;
  userId: string;
  playerName: string;
  /** Optional exact share in euros (2dp). When set, overrides the maxPlayers-derived
   *  share so the self-reported credit matches the actual GamePayment share. */
  amount?: number;
}

export async function recordSelfReported(args: RecordSelfReportedArgs): Promise<void> {
  const { eventId, userId } = args;
  const eventCost = await findEventCost(eventId);
  if (!eventCost) throw new Error(`No EventCost for event ${eventId}`);

  const { gameId, shareCents: derivedShareCents } = await resolveShareInfo(eventId, eventCost.totalAmount);
  const shareCents = args.amount !== undefined ? Math.round(args.amount * 100) : derivedShareCents;

  await postLedgerEntry({
    eventId,
    userId,
    amountCents: shareCents,
    currency: eventCost.currency,
    direction: "credit",
    reason: "payment_self_reported",
    statusAfter: "sent",
    eventInstanceId: gameId,
    idempotencyKey: ledgerKey("selfreported", eventId, userId, gameId),
  });
}

export interface RecordReceivedArgs {
  eventId: string;
  playerName: string;
  markedById: string;
  /** Optional exact share in euros (2dp). When set, overrides the maxPlayers-derived share
   *  so the ledger credit matches the actual GamePayment share (settlement dual-write). */
  amount?: number;
  /** Optional game id the money movement applies to (eventInstanceId). Defaults to current game. */
  gameId?: string;
  /** Optional provider reference (e.g. a Stripe event/charge id) for reconciliation. */
  externalId?: string;
}

export async function recordReceived(args: RecordReceivedArgs): Promise<void> {
  const { eventId, playerName, markedById } = args;
  const eventCost = await findEventCost(eventId);
  if (!eventCost) throw new Error(`No EventCost for event ${eventId}`);

  // The credit must land on the same payer the charge was posted for: the
  // linked EventPlayer/Player account, else the synthetic system user.
  const userId = await resolvePayerUserId(eventId, playerName);
  const { gameId: resolvedGameId, shareCents: derivedShareCents } = await resolveShareInfo(eventId, eventCost.totalAmount);
  const gameId = args.gameId ?? resolvedGameId;
  const shareCents = args.amount !== undefined ? Math.round(args.amount * 100) : derivedShareCents;

  await postLedgerEntry({
    eventId,
    userId,
    amountCents: shareCents,
    currency: eventCost.currency,
    direction: "credit",
    reason: "payment_received",
    statusAfter: "paid",
    eventInstanceId: gameId,
    markedById,
    externalId: args.externalId,
    idempotencyKey: ledgerKey("received", eventId, userId, gameId),
  });
}

// ─── getLedgerForUser ──────────────────────────────────────────────────────

export async function getLedgerForUser(eventId: string, userId: string) {
  return prisma.walletTransaction.findMany({
    where: { eventId, userId },
    orderBy: { createdAt: "desc" },
  });
}

// ─── syncPaymentsForEvent (legacy, kept for backwards compat) ─────────────

/**
 * Recalculate payment shares for an event after player changes.
 * If no EventCost exists, this is a no-op.
 * Preserves existing payment statuses (paid/pending).
 */
export async function syncPaymentsForEvent(eventId: string): Promise<void> {
  const eventCost = await prisma.eventCost.findUnique({ where: { eventId } });
  if (!eventCost) return;

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, maxPlayers: true, ownerId: true, currentGameId: true },
  });
  if (!event) return;

  // #2173: with a current Game the Game roll is the one live payment record.
  // Reconcile it through the module that owns it instead of duplicating the
  // roster into the legacy ledger. Lazy import: settlement imports this module.
  if (event.currentGameId) {
    const { syncGamePayments } = await import("./settlement.server");
    await syncGamePayments(event.currentGameId, eventId);
    return;
  }

  // ADR 0016: the current Game's Roster, already filtered and split into active
  // spots and bench by the module that owns both — same source of truth as the
  // join/leave paths.
  const { active: activePlayers } = await getRosterCapacity(eventId, event.maxPlayers, event.currentGameId);
  // Per-player share = total / required playing slots (maxPlayers), NOT the
  // current roster size — the per-player price is fixed for the event.
  const share = perPlayerShare(eventCost.totalAmount, event.maxPlayers);

  for (const player of activePlayers) {
    const isOwner = event.ownerId && player.userId === event.ownerId;
    await prisma.playerPayment.upsert({
      where: {
        eventCostId_playerName: { eventCostId: eventCost.id, playerName: player.name },
      },
      create: {
        eventCostId: eventCost.id,
        playerName: player.name,
        amount: share,
        ...(isOwner && { status: "paid", paidAt: new Date() }),
      },
      update: {
        amount: share,
      },
    });
  }

  const activeNames = new Set(activePlayers.map((p) => p.name));
  await prisma.playerPayment.deleteMany({
    where: {
      eventCostId: eventCost.id,
      playerName: { notIn: [...activeNames] },
    },
  });
}
