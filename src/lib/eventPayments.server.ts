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
export async function currentGameIdForEvent(eventId: string): Promise<string | null> {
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
 * Upsert a player's current-Game row. Null when the Event has no Game or the
 * name has no `EventPlayer`, so the caller can keep its legacy path.
 */
export async function upsertCurrentGamePayment(
  eventId: string,
  playerName: string,
  data: { amount: number; status: string; paidAt?: Date | null },
): Promise<GamePayment | null> {
  const gameId = await currentGameIdForEvent(eventId);
  if (!gameId) return null;
  const eventPlayer = await prisma.eventPlayer.findUnique({
    where: { eventId_name: { eventId, name: playerName } },
    select: { id: true },
  });
  if (!eventPlayer) return null;
  const row = { playerName, amount: data.amount, status: data.status, paidAt: data.paidAt ?? null };
  return prisma.gamePayment.upsert({
    where: { gameId_eventPlayerId: { gameId, eventPlayerId: eventPlayer.id } },
    create: { gameId, eventPlayerId: eventPlayer.id, ...row },
    update: { ...row, archivedAt: null },
  });
}

export interface BulkPaidResult {
  gameId: string;
  playerNames: string[];
  updated: number;
}

/** Move every pending/sent row of the current Game to paid; null for a pre-Game Event. */
export async function bulkMarkCurrentGamePaymentsPaid(eventId: string): Promise<BulkPaidResult | null> {
  const gameId = await currentGameIdForEvent(eventId);
  if (!gameId) return null;
  const where = { gameId, archivedAt: null, status: { in: ["pending", "sent"] } };
  const pending = await prisma.gamePayment.findMany({ where, select: { playerName: true } });
  const result = await prisma.gamePayment.updateMany({ where, data: { status: "paid", paidAt: new Date() } });
  return { gameId, playerNames: pending.map((p) => p.playerName), updated: result.count };
}
