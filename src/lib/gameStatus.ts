/**
 * Game status helpers — derives a game's phase from its kickoff and configured
 * duration, so every reader answers upcoming / in_progress / played the same
 * way whether or not the stored status has caught up.
 */

export type GamePhase = "upcoming" | "in_progress" | "played" | "cancelled";

/**
 * The phase of the occurrence at `game.dateTime` + `durationMinutes`.
 *
 * Stored status is authoritative for cancellation, and for a game already
 * marked played once the occurrence has started. A future occurrence is always
 * upcoming: a reschedule moves the Event clock, and the old Game clock must not
 * keep reporting it as played.
 */
export function gamePhase(
  game: { dateTime: Date | string; status?: string | null },
  durationMinutes: number,
  now: Date = new Date(),
): GamePhase {
  if (game.status === "cancelled") return "cancelled";

  const start = typeof game.dateTime === "string" ? new Date(game.dateTime) : game.dateTime;
  if (start > now) return "upcoming";

  const endTime = new Date(start.getTime() + durationMinutes * 60 * 1000);
  if (endTime <= now) return "played";

  return game.status === "played" ? "played" : "in_progress";
}

/**
 * Returns true if the game has ended: dateTime + durationMinutes <= now.
 * Accepts Date objects or ISO strings for dateTime.
 */
export function isGameEnded(
  dateTime: Date | string,
  durationMinutes: number,
  now: Date = new Date(),
): boolean {
  return gamePhase({ dateTime, status: null }, durationMinutes, now) === "played";
}
