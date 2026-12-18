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

/**
 * The latest played occurrence of each Event, for readers that need a single
 * "most recent game" card (Home's settle/vote tasks) rather than the full
 * attendance list.
 *
 * The occurrence is the same chooser-resolved Game `playedGameOccurrences`
 * uses, so an advance duplicate collapsing onto its one Game cannot resurface
 * a card a second time. Timing and score come from that Game when it resolves
 * (a kickoff edit moves the Game, not its GameHistory); only a pre-Game
 * occurrence falls back to its frozen history row. Every history collapsed
 * onto the Game is kept, so a vote stored on any sibling still clears the
 * card. No Game is invented from a clock — a played Game with no history row
 * is not an occurrence.
 */
export interface LatestPlayedOccurrence {
  /** Game.dateTime when a Game resolves, else the canonical history's dateTime. */
  dateTime: Date;
  /** The chooser-resolved Game, or null for a pre-Game (snapshot-only) occurrence. */
  gameId: string | null;
  /** The canonical history row (the snapshot-carrying sibling wins). */
  history: {
    id: string;
    dateTime: Date;
    createdAt: Date;
    teamsSnapshot: string | null;
  };
  /** Every history collapsed onto this occurrence; a vote on any of them counts. */
  historyIds: string[];
  /** True when the Game or the canonical history already carries a score. */
  hasScore: boolean;
}

export async function latestPlayedOccurrenceByEvent(
  eventIds: readonly string[],
): Promise<Map<string, LatestPlayedOccurrence>> {
  const out = new Map<string, LatestPlayedOccurrence>();
  if (eventIds.length === 0) return out;

  const [histories, events] = await Promise.all([
    prisma.gameHistory.findMany({
      where: { eventId: { in: [...eventIds] }, status: "played" },
      select: {
        id: true,
        eventId: true,
        dateTime: true,
        createdAt: true,
        teamsSnapshot: true,
        scoreOne: true,
        scoreTwo: true,
      },
      orderBy: { dateTime: "asc" },
    }),
    prisma.event.findMany({
      where: { id: { in: [...eventIds] } },
      select: { id: true, dateTime: true, currentGameId: true },
    }),
  ]);
  if (histories.length === 0) return out;

  const eventById = new Map(events.map((e) => [e.id, e]));
  const gameIdByHistory = await settledGameIdsByOccurrence(
    histories.flatMap((h) => {
      const event = eventById.get(h.eventId);
      if (!event) return [];
      return [{
        key: h.id,
        event,
        latestHistory: {
          id: h.id,
          dateTime: h.dateTime,
          createdAt: h.createdAt,
          teamsSnapshot: h.teamsSnapshot,
        },
      }];
    }),
  );

  type HistoryRow = (typeof histories)[number];
  const groups = new Map<string, { eventId: string; gameId: string | null; rows: HistoryRow[]; canonical: HistoryRow }>();
  for (const h of histories) {
    const gameId = gameIdByHistory.get(h.id) ?? null;
    const key = gameId ?? `history:${h.id}`;
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { eventId: h.eventId, gameId, rows: [h], canonical: h });
    } else {
      group.rows.push(h);
      // Same keep rule as `playedGameOccurrences`: the snapshot-carrying
      // sibling is the canonical row the legacy bridge and score read use.
      if (group.canonical.teamsSnapshot === null && h.teamsSnapshot !== null) group.canonical = h;
    }
  }

  const gameIds = [...new Set([...groups.values()].map((g) => g.gameId).filter((id): id is string => !!id))];
  const games = gameIds.length
    ? await prisma.game.findMany({
        where: { id: { in: gameIds } },
        select: { id: true, dateTime: true, scoreOne: true, scoreTwo: true },
      })
    : [];
  const gameById = new Map(games.map((g) => [g.id, g]));

  for (const group of groups.values()) {
    const game = group.gameId ? gameById.get(group.gameId) : undefined;
    const occurrence: LatestPlayedOccurrence = {
      dateTime: game?.dateTime ?? group.canonical.dateTime,
      gameId: group.gameId,
      history: {
        id: group.canonical.id,
        dateTime: group.canonical.dateTime,
        createdAt: group.canonical.createdAt,
        teamsSnapshot: group.canonical.teamsSnapshot,
      },
      historyIds: group.rows.map((r) => r.id),
      hasScore:
        (group.canonical.scoreOne !== null && group.canonical.scoreTwo !== null) ||
        (!!game && game.scoreOne !== null && game.scoreTwo !== null),
    };
    const current = out.get(group.eventId);
    if (!current || occurrence.dateTime.getTime() > current.dateTime.getTime()) {
      out.set(group.eventId, occurrence);
    }
  }
  return out;
}
