import { prisma } from "./db.server";
import { gamePhase, type GamePhase } from "./gameStatus";

/** How far a stored status may move on its own. Cancellation is terminal. */
const PHASE_RANK: Record<string, number> = {
  upcoming: 0,
  in_progress: 1,
  played: 2,
};

/**
 * Persist a derived phase, but only forward. A reschedule may move an
 * occurrence back to upcoming; that reset belongs to the edit that moved it,
 * not to a reader racing it.
 */
export async function persistGamePhase(
  gameId: string,
  from: string,
  to: GamePhase,
): Promise<void> {
  if (from === "cancelled") return;
  if ((PHASE_RANK[to] ?? 0) <= (PHASE_RANK[from] ?? 0)) return;
  await prisma.game.updateMany({
    where: { id: gameId, status: from },
    data: { status: to },
  });
}

/**
 * Lazy phase write for the current Game, keyed off the Event occurrence — the
 * same kickoff the card shows and the reschedule path moves.
 */
export async function syncCurrentGamePhase(
  event: {
    currentGameId: string | null;
    dateTime: Date;
    durationMinutes: number;
    archivedAt?: Date | null;
  },
  now: Date = new Date(),
): Promise<GamePhase | null> {
  if (event.archivedAt || !event.currentGameId) return null;
  const game = await prisma.game.findUnique({
    where: { id: event.currentGameId },
    select: { id: true, status: true },
  });
  if (!game) return null;
  const phase = gamePhase(
    { dateTime: event.dateTime, status: game.status },
    event.durationMinutes,
    now,
  );
  await persistGamePhase(game.id, game.status, phase);
  return phase;
}
