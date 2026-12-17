import { prisma } from "./db.server";
import { occurrenceRosterNamesMap } from "./gameRoster.server";
import { settledGameIdsByOccurrence } from "./participants.server";

/** A played occurrence, with who played it from the durable roster. */
export interface GameOccurrence {
  status: string;
  dateTime: Date;
  playerNames: string[];
  /** The chooser-resolved Game for this occurrence, or null when it has none yet. */
  gameId: string | null;
}

/**
 * The played occurrences of an Event. A settled `GameHistory` row is the
 * occurrence record (a recurrence snapshot, a manual history entry, or a watch
 * row before backfill); who played it comes from the durable `Game` roster
 * resolved through the settled-game chooser (`settledGameIdsByOccurrence` —
 * the same pairing the stats, MCP-history and history-list readers use, so a
 * kickoff-time edit that re-timed the Game cannot resurrect the frozen
 * snapshot), with the frozen snapshot only for an occurrence that still has
 * no `Game` yet. A clock-derived `Game.status` alone is not an occurrence,
 * and deleting the history row removes the occurrence.
 */
export async function playedGameOccurrences(eventId: string): Promise<GameOccurrence[]> {
  const history = await prisma.gameHistory.findMany({
    where: { eventId, status: "played" },
    select: { id: true, status: true, dateTime: true, teamsSnapshot: true, createdAt: true },
    orderBy: { dateTime: "asc" },
  });
  if (history.length === 0) return [];

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, dateTime: true, currentGameId: true },
  });
  const gameIdByHistoryId = event
    ? await settledGameIdsByOccurrence(
        history.map((entry) => ({
          key: entry.id,
          event,
          latestHistory: {
            id: entry.id,
            dateTime: entry.dateTime,
            createdAt: entry.createdAt,
            teamsSnapshot: entry.teamsSnapshot,
          },
        })),
      )
    : new Map<string, string | null>();

  const namesById = await occurrenceRosterNamesMap(
    eventId,
    history.map((entry) => ({
      key: entry.id,
      // Explicit null is a resolved no-Game (the chooser failed closed to the
      // snapshot bridge); only a missing Event leaves the dateTime pairing.
      gameId: event ? (gameIdByHistoryId.get(entry.id) ?? null) : undefined,
      historyId: entry.id,
      dateTime: entry.dateTime,
      teamsSnapshot: entry.teamsSnapshot,
    })),
  );

  // Collapse duplicate histories onto their one Game: after a kickoff edit
  // and an advance, the original history and the advance's outgoing
  // duplicate both resolve to the same Game, and counting both would count
  // one match as two attended games (attendance, priority, auto-confirm).
  // Prefer the sibling carrying the frozen snapshot, as `loadReplayGames`
  // does; pre-Game rows (gameId null) still count individually.
  const byGameId = new Map<string, { occurrence: GameOccurrence; teamsSnapshot: string | null }>();
  for (const entry of history) {
    const occurrence: GameOccurrence = {
      status: entry.status,
      dateTime: entry.dateTime,
      playerNames: namesById.get(entry.id) ?? [],
      gameId: gameIdByHistoryId.get(entry.id) ?? null,
    };
    const key = occurrence.gameId ?? `history:${entry.id}`;
    const kept = byGameId.get(key);
    if (!kept) {
      byGameId.set(key, { occurrence, teamsSnapshot: entry.teamsSnapshot });
    } else if (kept.teamsSnapshot === null && entry.teamsSnapshot !== null) {
      byGameId.set(key, { occurrence, teamsSnapshot: entry.teamsSnapshot });
    }
  }
  return [...byGameId.values()]
    .map(({ occurrence }) => occurrence)
    .sort((a, b) => a.dateTime.getTime() - b.dateTime.getTime());
}
