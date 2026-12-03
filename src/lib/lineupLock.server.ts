import { isGameEnded } from "./gameStatus";

/**
 * The lineup a Game was played with is final once the Game has ended (#1787).
 *
 * Every live lineup-mutating route asks this same question, so the freeze
 * cannot drift between randomize, reset, reorder, the teams endpoints and the
 * player remove/position writes. Post-game corrections belong to the history
 * editor, which re-syncs payments.
 */
export function lineupLocked(event: { dateTime: Date | string; durationMinutes: number }): boolean {
  return isGameEnded(event.dateTime, event.durationMinutes);
}

export const LINEUP_LOCKED_MESSAGE = "The game has already ended — the lineup can no longer be changed.";

export const lineupLockedResponse = () =>
  Response.json({ error: LINEUP_LOCKED_MESSAGE }, { status: 409 });
