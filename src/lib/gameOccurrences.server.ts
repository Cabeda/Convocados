import { prisma } from "./db.server";
import { occurrenceRosterNamesMap } from "./gameRoster.server";

/** A played occurrence, with who played it from the durable roster. */
export interface GameOccurrence {
  status: string;
  dateTime: Date;
  playerNames: string[];
}

/**
 * The played occurrences of an Event. A settled `GameHistory` row is the
 * occurrence record (a recurrence snapshot, a manual history entry, or a watch
 * row before backfill); who played it comes from the durable `Game` roster
 * through the shared `occurrenceRosterNamesMap` seam, with the frozen snapshot
 * only for an occurrence that still has no `Game` yet. A clock-derived
 * `Game.status` alone is not an occurrence, and deleting the history row
 * removes the occurrence.
 */
export async function playedGameOccurrences(eventId: string): Promise<GameOccurrence[]> {
  const history = await prisma.gameHistory.findMany({
    where: { eventId, status: "played" },
    select: { id: true, status: true, dateTime: true, teamsSnapshot: true },
    orderBy: { dateTime: "asc" },
  });
  if (history.length === 0) return [];

  const namesById = await occurrenceRosterNamesMap(
    eventId,
    history.map((entry) => ({
      key: entry.id,
      dateTime: entry.dateTime,
      teamsSnapshot: entry.teamsSnapshot,
    })),
  );

  return history.map((entry) => ({
    status: entry.status,
    dateTime: entry.dateTime,
    playerNames: namesById.get(entry.id) ?? [],
  }));
}
