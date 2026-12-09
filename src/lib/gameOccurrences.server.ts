import { prisma } from "./db.server";
import { activeParticipantsInGamesWhere } from "./activeParticipants.server";

/** One played occurrence, read from the durable Game model (ADR 0016). */
export interface GameOccurrence {
  id: string;
  eventId: string;
  status: string;
  dateTime: Date;
  /** Who played, from the Game's active GameParticipant roster. */
  playerNames: string[];
}

/**
 * Played occurrences for one or more Events, read from `Game` + `GameParticipant`
 * rather than the frozen `GameHistory.teamsSnapshot` (mrcokrf9, #2176).
 *
 * Participants exclude archived and pending (invite-ghost) rows through the
 * shared `activeParticipantsInGamesWhere` seam, so this answers "who played"
 * exactly as `occurrenceRoster` does — without a query per occurrence.
 */
export async function playedGameOccurrences(
  eventIds: readonly string[],
): Promise<GameOccurrence[]> {
  if (eventIds.length === 0) return [];

  const games = await prisma.game.findMany({
    where: { eventId: { in: [...eventIds] }, status: "played" },
    select: { id: true, eventId: true, status: true, dateTime: true },
    orderBy: { dateTime: "asc" },
  });
  if (games.length === 0) return [];

  const participants = await prisma.gameParticipant.findMany({
    where: activeParticipantsInGamesWhere(games.map((g) => g.id)),
    orderBy: { order: "asc" },
    select: { gameId: true, eventPlayer: { select: { name: true } } },
  });

  const namesByGame = new Map<string, string[]>();
  for (const row of participants) {
    const names = namesByGame.get(row.gameId) ?? [];
    names.push(row.eventPlayer.name);
    namesByGame.set(row.gameId, names);
  }

  return games.map((game) => ({
    ...game,
    playerNames: namesByGame.get(game.id) ?? [],
  }));
}
