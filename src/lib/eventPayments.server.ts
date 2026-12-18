/**
 * The live payment roll of an Event's current Game.
 *
 * ADR 0016 made the current Game's `GameParticipant` rows the authoritative
 * Roster and `GamePayment` the per-occurrence payment record. The legacy
 * event-scoped `PlayerPayment` rows are a second ledger that can disagree with
 * the roll users act on (#2173), so every event-scoped payment surface reads
 * and writes through here.
 *
 * Pre-Game Events have no `currentGameId`. These helpers return null for them,
 * which tells the caller to keep its legacy path until the migration drop
 * (#1987); the two one-off migrators are the only other PlayerPayment readers.
 */
import type { GamePayment } from "@prisma/client";
import { prisma } from "./db.server";

/** The Event's live Game id, or null for a pre-Game Event. */
async function currentGameIdForEvent(eventId: string): Promise<string | null> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { currentGameId: true },
  });
  return event?.currentGameId ?? null;
}

/** The current Game's payment roll; null when there is no Game to scope to. */
export async function listCurrentGamePayments(eventId: string): Promise<GamePayment[] | null> {
  const gameId = await currentGameIdForEvent(eventId);
  return gameId
    ? prisma.gamePayment.findMany({ where: { gameId, archivedAt: null }, orderBy: { playerName: "asc" } })
    : null;
}

/** One player's live row in the current Game, or null. */
export async function findCurrentGamePayment(eventId: string, playerName: string): Promise<GamePayment | null> {
  const gameId = await currentGameIdForEvent(eventId);
  return gameId
    ? prisma.gamePayment.findFirst({ where: { gameId, playerName, archivedAt: null } })
    : null;
}

/**
 * Upsert one player's live row on a Game's roll. `recordPerGameShare` resolves
 * the target (current Game + EventPlayer) before it posts any ledger money, so
 * a player with no roster row fails closed instead of leaving an unrepresented
 * charge on the ledger.
 */
export async function upsertCurrentGamePayment(args: {
  gameId: string;
  eventPlayerId: string;
  playerName: string;
  amount: number;
  status: string;
  paidAt: Date | null;
}): Promise<GamePayment> {
  return prisma.gamePayment.upsert({
    where: {
      gameId_eventPlayerId: { gameId: args.gameId, eventPlayerId: args.eventPlayerId },
    },
    create: {
      gameId: args.gameId,
      eventPlayerId: args.eventPlayerId,
      playerName: args.playerName,
      amount: args.amount,
      status: args.status,
      paidAt: args.paidAt,
    },
    update: {
      playerName: args.playerName,
      amount: args.amount,
      status: args.status,
      paidAt: args.paidAt,
      archivedAt: null,
    },
  });
}

export interface BulkPaidRow {
  playerName: string;
  /** The roll row's share in euros — the credit `recordReceived` must post for it. */
  amount: number;
}

export interface BulkPaidResult {
  gameId: string;
  rows: BulkPaidRow[];
  updated: number;
}

/** Move every pending/sent row of the current Game to paid; null for a pre-Game Event. */
export async function bulkMarkCurrentGamePaymentsPaid(eventId: string): Promise<BulkPaidResult | null> {
  const gameId = await currentGameIdForEvent(eventId);
  if (!gameId) return null;
  const where = { gameId, archivedAt: null, status: { in: ["pending", "sent"] } };
  const pending = await prisma.gamePayment.findMany({ where, select: { playerName: true, amount: true } });
  const result = await prisma.gamePayment.updateMany({ where, data: { status: "paid", paidAt: new Date() } });
  return { gameId, rows: pending, updated: result.count };
}
