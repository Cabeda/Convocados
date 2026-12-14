import { prisma } from "./db.server";
import { activeParticipantsInGamesWhere } from "./activeParticipants.server";

/** A played Game occurrence, with who played it from its durable roster. */
export interface GameOccurrence {
  status: string;
  dateTime: Date;
  playerNames: string[];
}

interface ParticipantRow {
  team: string | null;
  eventPlayer: { name: string };
}

/**
 * Who played a Game's active roll: when any row is assigned to a side, only
 * the assigned rows played; a never-drawn roll counts every active row.
 * Trimmed names and order-free deduplication keep attendance stable.
 */
function playedNames(rows: ParticipantRow[]): string[] {
  const active = rows
    .map((row) => ({
      name: row.eventPlayer.name.trim(),
      team: row.team?.trim() ?? "",
    }))
    .filter((row) => row.name.length > 0);
  const assigned = active.filter((row) => row.team.length > 0);
  return [...new Set((assigned.length > 0 ? assigned : active).map((row) => row.name))];
}

/**
 * The played occurrences of an Event, read from the durable `Game` rows and
 * their active `GameParticipant` roster in two batched queries.
 *
 * Pending invite ghosts and archived participants are excluded by the shared
 * `activeParticipantsInGamesWhere` seam. Cancelled/upcoming Games are not
 * occurrences anyone played and are omitted here.
 */
export async function playedGameOccurrences(eventId: string): Promise<GameOccurrence[]> {
  const games = await prisma.game.findMany({
    where: { eventId, status: "played" },
    select: { id: true, status: true, dateTime: true },
    orderBy: { dateTime: "asc" },
  });
  if (games.length === 0) return [];

  const participants = await prisma.gameParticipant.findMany({
    where: activeParticipantsInGamesWhere(games.map((game) => game.id)),
    orderBy: [{ slot: "asc" }, { order: "asc" }],
    select: { gameId: true, team: true, eventPlayer: { select: { name: true } } },
  });
  const participantsByGame = new Map<string, ParticipantRow[]>();
  for (const row of participants) {
    const list = participantsByGame.get(row.gameId) ?? [];
    list.push({ team: row.team, eventPlayer: row.eventPlayer });
    participantsByGame.set(row.gameId, list);
  }

  return games.map((game) => ({
    status: game.status,
    dateTime: game.dateTime,
    playerNames: playedNames(participantsByGame.get(game.id) ?? []),
  }));
}
