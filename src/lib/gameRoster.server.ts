import { prisma } from "./db.server";
import { namesFromTeamsSnapshot } from "./snapshotParticipants";
import { activeParticipantsWhere } from "./activeParticipants.server";
import type { LeaderboardGame } from "./leaderboard";
import { parseTeamsSnapshot, type SnapshotTeams } from "./gameSnapshot";

export interface RosterOccurrence {
  /** Game id when a Game row exists for the occurrence, else null. */
  gameId: string | null;
  /** Player names who played, in order. GP-first, snapshot fallback. */
  names: string[];
  /** True when the names came from GameParticipant (durable), false = snapshot residue. */
  fromGame: boolean;
}

/**
 * Who-played names for one occurrence (ADR 0016 / mrcokrf9).
 *
 * Prefers the durable `GameParticipant` rows (joined to EventPlayer) and falls
 * back to the frozen `GameHistory.teamsSnapshot` for pre-backfill rows. Keyed
 * by game id when known, else by matching the occurrence dateTime.
 */
export async function occurrenceRoster(
  eventId: string,
  occurrence: { gameId?: string | null; dateTime?: Date | null; teamsSnapshot?: string | null },
): Promise<RosterOccurrence> {
  const game = occurrence.gameId
    ? await prisma.game.findFirst({
        where: { id: occurrence.gameId, eventId },
        select: { id: true },
      })
    : occurrence.dateTime
      ? await prisma.game.findFirst({
          where: { eventId, dateTime: occurrence.dateTime },
          orderBy: { createdAt: "desc" },
          select: { id: true },
        })
      : null;

  if (game) {
    const participants = await prisma.gameParticipant.findMany({
      where: activeParticipantsWhere(game.id),
      orderBy: { order: "asc" },
      select: { eventPlayer: { select: { name: true } } },
    });
    if (participants.length > 0) {
      return { gameId: game.id, names: participants.map((p) => p.eventPlayer.name), fromGame: true };
    }
    // Game exists but nobody recorded — fall through to snapshot residue.
    return { gameId: game.id, names: namesFromTeamsSnapshot(occurrence.teamsSnapshot), fromGame: false };
  }

  return { gameId: null, names: namesFromTeamsSnapshot(occurrence.teamsSnapshot), fromGame: false };
}

/** Batch variant: names per occurrence, keyed by the caller's own key. */
export async function occurrenceRosterNamesMap<K extends string>(
  eventId: string,
  occurrences: Array<{
    key: K;
    gameId?: string | null;
    dateTime?: Date | null;
    teamsSnapshot?: string | null;
  }>,
): Promise<Map<K, string[]>> {
  const out = new Map<K, string[]>();
  for (const o of occurrences) {
    const roster = await occurrenceRoster(eventId, o);
    out.set(o.key, roster.names);
  }
  return out;
}

/**
 * Attach durable who-played names (GameParticipant) to history-shaped rows,
 * snapshot residue as fallback (mrcokrf9).
 */
export async function withRosterNames<T extends { id: string; dateTime: Date; teamsSnapshot: string | null }>(
  eventId: string,
  history: T[],
): Promise<Array<T & { playerNames: string[] }>> {
  const namesById = await occurrenceRosterNamesMap(
    eventId,
    history.map((h) => ({ key: h.id, dateTime: h.dateTime, teamsSnapshot: h.teamsSnapshot })),
  );
  return history.map((h) => ({ ...h, playerNames: namesById.get(h.id) ?? [] }));
}

type LineupDb = Pick<typeof prisma, "game" | "gameHistory" | "gameParticipant">;

/** The two sides from durable participants; null when teams were not drawn. */
function lineupFromGame(row: {
  teamOneName: string | null;
  teamTwoName: string | null;
  participants: Array<{ team: string | null; eventPlayer: { name: string } }>;
}): SnapshotTeams | null {
  const groups = new Map<string, string[]>();
  for (const p of row.participants) {
    const team = p.team?.trim();
    const name = p.eventPlayer.name?.trim();
    if (team && name) groups.set(team, [...(groups.get(team) ?? []), name]);
  }
  const keys = [...groups.keys()];
  if (keys.length !== 2) return null;
  const oneKey =
    (row.teamOneName && groups.has(row.teamOneName) ? row.teamOneName : undefined) ??
    (row.teamTwoName && groups.has(row.teamTwoName) ? keys.find((key) => key !== row.teamTwoName) : undefined) ??
    keys[0];
  const twoKey = keys.find((key) => key !== oneKey)!;
  return [{ name: oneKey, players: groups.get(oneKey)! }, { name: twoKey, players: groups.get(twoKey)! }];
}

const LINEUP_SELECT = {
  id: true, dateTime: true, createdAt: true, teamOneName: true, teamTwoName: true,
  participants: { where: { archivedAt: null, status: { not: "pending" } }, orderBy: [{ slot: "asc" as const }, { order: "asc" as const }], select: { team: true, eventPlayer: { select: { name: true } } } },
};

/**
 * Replay games from the frozen GameHistory snapshot — the single history
 * source of truth (teams and score from the same record, so standings can
 * never contradict the match history pages). The Game lineup is only a
 * fallback for occurrences with no parseable snapshot (pre-backfill rows);
 * mixing snapshot scores with drawn sides produced flipped results when the
 * two stores diverged. `id` stays the GameHistory-authored occurrence id:
 * Match Events, MVP votes and ELO key off it.
 */
export async function loadReplayGames(
  eventId: string,
  occurrences: ReadonlyArray<{ id: string; dateTime: Date; status: string; isFriendly: boolean; scoreOne: number | null; scoreTwo: number | null }>,
  db: LineupDb = prisma,
): Promise<LeaderboardGame[]> {
  if (occurrences.length === 0) return [];
  const ids = occurrences.map((o) => o.id);
  const times = occurrences.map((o) => o.dateTime);
  const [games, histories] = await Promise.all([
    db.game.findMany({
      where: { eventId, OR: [{ id: { in: ids } }, { dateTime: { in: times } }] },
      orderBy: { createdAt: "desc" },
      select: LINEUP_SELECT,
    }),
    db.gameHistory.findMany({
      where: { eventId, OR: [{ id: { in: ids } }, { dateTime: { in: times } }] },
      orderBy: { createdAt: "desc" },
      select: { id: true, dateTime: true, createdAt: true, teamsSnapshot: true },
    }),
  ]);
  const gameById = new Map(games.map((game) => [game.id, game]));
  const gameByTime = new Map<number, (typeof games)[number]>();
  for (const game of games) if (!gameByTime.has(game.dateTime.getTime())) gameByTime.set(game.dateTime.getTime(), game);
  const snapshotById = new Map(histories.map((h) => [h.id, h]));
  // When each history's own snapshot is parseable, else -Infinity. Computed
  // once: the dedupe compares siblings and the resolution below re-reads them,
  // and re-parsing per comparison made the precedence rule look like three.
  const parseableAt = new Map(
    histories.map((h) => [h.id, parseTeamsSnapshot(h.teamsSnapshot) ? h.createdAt.getTime() : -Infinity] as const),
  );
  const snapshotAt = (id: string): number => parseableAt.get(id) ?? -Infinity;
  // Every sibling snapshot at a dateTime (newest first), not just one: a newer
  // malformed/null sibling must not poison the time slot ahead of a valid one.
  const snapshotsByTime = new Map<number, Array<string | null>>();
  for (const h of histories) {
    const time = h.dateTime.getTime();
    snapshotsByTime.set(time, [...(snapshotsByTime.get(time) ?? []), h.teamsSnapshot]);
  }

  // Collapse duplicate histories onto their one Game: the reset/PATCH siblings
  // that share a dateTime are one occurrence, not two replays. Prefer the
  // sibling carrying a *parseable* frozen snapshot, since ELO flags and MVP
  // votes are keyed by that history id — a malformed or duplicate-player
  // snapshot string is non-null but unparseable, and must not block a later
  // valid sibling (occurrence order at one dateTime is not guaranteed).
  const replay = new Map<string, LeaderboardGame>();
  for (const o of occurrences) {
    const game = gameById.get(o.id) ?? gameByTime.get(o.dateTime.getTime());
    // Frozen resolution: this occurrence's snapshot if parseable, else any
    // parseable snapshot among same-dateTime siblings, else the Game lineup.
    // A malformed by-id string is non-null, so a plain ?? chain would never
    // reach a valid sibling — including on the single-occurrence path
    // (`loadReplayLineup`), where the dedupe below cannot rescue it.
    let teams = parseTeamsSnapshot(snapshotById.get(o.id)?.teamsSnapshot ?? null);
    if (!teams) {
      for (const sibling of snapshotsByTime.get(o.dateTime.getTime()) ?? []) {
        teams = parseTeamsSnapshot(sibling);
        if (teams) break;
      }
    }
    teams ??= game ? lineupFromGame(game) : null;
    if (!teams) continue;
    const key = game?.id ?? o.id;
    const kept = replay.get(key);
    // Keep the newest sibling carrying a parseable snapshot, so replay credits the
    // same row the history page shows. Two non-parseable siblings keep the first.
    if (kept && snapshotAt(kept.id) >= snapshotAt(o.id)) continue;
    replay.set(key, { ...o, teams });
  }
  return [...replay.values()];
}

/** The replay lineup for one occurrence: frozen snapshot first, Game lineup as fallback. */
export async function loadReplayLineup(
  eventId: string,
  occurrence: { id?: string | null; dateTime: Date },
  db: LineupDb = prisma,
): Promise<SnapshotTeams | null> {
  const games = await loadReplayGames(
    eventId,
    [{ id: occurrence.id ?? "", dateTime: occurrence.dateTime, status: "played", isFriendly: false, scoreOne: null, scoreTwo: null }],
    db,
  );
  return games[0]?.teams ?? null;
}

/**
 * Who played per Game, for settlement: durable teams first, the frozen snapshot
 * only when the Game has none. Tolerates a partially filled snapshot.
 */
export async function loadGameLineupNames(
  db: LineupDb,
  eventId: string,
  games: ReadonlyArray<{ id: string; dateTime: Date }>,
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (games.length === 0) return out;
  const ids = games.map((game) => game.id);
  const rows = await db.gameParticipant.findMany({
    where: { gameId: { in: ids }, team: { not: null }, archivedAt: null, status: { not: "pending" } },
    select: { gameId: true, eventPlayer: { select: { name: true } } },
  });
  for (const row of rows) {
    out.set(row.gameId, new Set([...(out.get(row.gameId) ?? []), row.eventPlayer.name]));
  }
  const unresolved = games.filter((game) => !out.has(game.id));
  if (unresolved.length) {
    const times = unresolved.map((game) => game.dateTime);
    const histories = await db.gameHistory.findMany({
      where: { eventId, OR: [{ id: { in: unresolved.map((game) => game.id) } }, { dateTime: { in: times } }] },
      orderBy: { createdAt: "desc" },
      select: { id: true, dateTime: true, teamsSnapshot: true },
    });
    const byId = new Map(histories.map((h) => [h.id, h.teamsSnapshot]));
    const byTime = new Map<number, string | null>();
    for (const h of histories) if (!byTime.has(h.dateTime.getTime())) byTime.set(h.dateTime.getTime(), h.teamsSnapshot);
    for (const game of unresolved) {
      const names = namesFromTeamsSnapshot(byId.get(game.id) ?? byTime.get(game.dateTime.getTime()) ?? null);
      if (names.length) out.set(game.id, new Set(names));
    }
  }
  return out;
}
