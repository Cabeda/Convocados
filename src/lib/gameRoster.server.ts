import type { Prisma } from "@prisma/client";
import { prisma } from "./db.server";
import { namesFromTeamsSnapshot, normalizeName } from "./snapshotParticipants";
import { activeParticipantsWhere } from "./activeParticipants.server";
import type { LeaderboardGame } from "./leaderboard";
import { parseTeamsSnapshot, type SnapshotTeams } from "./gameSnapshot";

export interface RosterOccurrence {
  /** Game id when a Game row exists for the occurrence, else null. */
  gameId: string | null;
  /** Player names who played, in order. Durable roll first, snapshot only pre-Game. */
  names: string[];
  /** True when the names came from GameParticipant (durable), false = snapshot residue. */
  fromGame: boolean;
}

/**
 * Who-played names for one occurrence (ADR 0016 / mrcokrf9).
 *
 * A `Game` is the durable occurrence, so its `GameParticipant` rows are
 * authoritative — including an empty roll, which is what a purge/merge of the
 * occurrence's last player leaves behind. The frozen `teamsSnapshot` is residue
 * and is only read for an occurrence that has no `Game` yet (pre-backfill).
 * Same rule as `loadReplayGames`.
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
      select: { team: true, eventPlayer: { select: { name: true } } },
    });
    const names = participants.map((p) => p.eventPlayer.name);
    // Who played is who was drawn: a participant with no team assignment sat
    // on the bench. Same rule as participants.server's drawnParticipants —
    // team assignments when present, else the frozen names that still match
    // a durable row, else the whole roll (a never-drawn roster).
    const drawn = participants.filter((p) => p.team?.trim()).map((p) => p.eventPlayer.name);
    if (drawn.length > 0) return { gameId: game.id, names: drawn, fromGame: true };
    const snapshotNames = new Set(namesFromTeamsSnapshot(occurrence.teamsSnapshot).map(normalizeName));
    const inSnapshot = names.filter((name) => snapshotNames.has(normalizeName(name)));
    return { gameId: game.id, names: inSnapshot.length > 0 ? inSnapshot : names, fromGame: true };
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
 * with the frozen snapshot only for an occurrence that has no Game yet
 * (mrcokrf9).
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

interface DurableParticipant {
  team: string | null;
  slot: number | null;
  order: number;
  eventPlayer: { name: string };
}

const SERVED_SNAPSHOT_SELECT = {
  id: true,
  dateTime: true,
  createdAt: true,
  teamOneName: true,
  teamTwoName: true,
  participants: {
    where: { archivedAt: null, status: { not: "pending" } },
    // Not team asc: group order is decided in teamsSnapshotFromGame from the
    // Game's teamOne/teamTwo names, never alphabetically (see there).
    orderBy: [{ slot: "asc" as const }, { order: "asc" as const }],
    select: { team: true, slot: true, order: true, eventPlayer: { select: { name: true } } },
  },
};

/**
 * The teams snapshot the history UI/PATCH contract expects, built from a Game's
 * durable roll. Names come only from `GameParticipant`, so a purged or
 * merged-away identity can never be served back from the frozen GameHistory
 * copy. Null means "no recorded lineup" (e.g. the occurrence's last player was
 * purged); the card renders that as an empty lineup.
 */
export function teamsSnapshotFromGame(
  game: {
    teamOneName: string | null;
    teamTwoName?: string | null;
    participants: DurableParticipant[];
  },
  frozenSnapshot?: string | null,
): string | null {
  // Grouping for a roll whose rows carry no team assignment (a draw that
  // predates the team sync, or the event-level reconstruction): the frozen
  // snapshot's team per name, still restricted to durable rows so a purged
  // or merged-away name cannot come back through it.
  const frozenTeamByName = new Map<string, string>();
  const frozenTeamOrder: string[] = [];
  if (frozenSnapshot) {
    try {
      const teams = JSON.parse(frozenSnapshot) as Array<{ team?: string; players?: Array<{ name?: string }> }>;
      if (Array.isArray(teams)) {
        for (const team of teams) {
          const teamName = team.team?.trim();
          if (!teamName) continue;
          if (!frozenTeamOrder.includes(teamName)) frozenTeamOrder.push(teamName);
          for (const player of team.players ?? []) {
            const key = normalizeName(player.name);
            if (key && !frozenTeamByName.has(key)) frozenTeamByName.set(key, teamName);
          }
        }
      }
    } catch { /* malformed frozen copy: no grouping to borrow */ }
  }

  const hasDrawn = game.participants.some((p) => p.team?.trim());
  const groups = new Map<string, Array<{ name: string; order: number; slot: number | null }>>();
  for (const p of game.participants) {
    const name = p.eventPlayer.name?.trim();
    if (!name) continue;
    // A participant with no team was never drawn into the teams (bench):
    // grouping them under Team 1 would serve a name that never played, and
    // recomputed eloUpdates would credit them. Same rule as lineupFromGame.
    // When no row carries a team, the frozen grouping above distinguishes
    // the drawn names from the bench instead.
    let team = p.team?.trim();
    if (!team) {
      if (hasDrawn) continue;
      team = frozenTeamByName.get(normalizeName(name)) ?? game.teamOneName?.trim() ?? "Team 1";
      if (frozenTeamByName.size > 0 && !frozenTeamByName.has(normalizeName(name))) continue;
    }
    const rows = groups.get(team) ?? [];
    rows.push({ name, order: p.order, slot: p.slot });
    groups.set(team, rows);
  }
  if (groups.size === 0) return null;
  // teams[0] is the scoreOne side for computeHistoryDeltas, so group order is
  // score order, never alphabetical or insertion order: teamOne first, then
  // teamTwo (mirror lineupFromGame), then the frozen draw order for a roll
  // that borrowed its grouping, then whatever remains in roll order.
  const orderedTeams: string[] = [];
  const pushTeam = (team: string | null | undefined) => {
    const key = team?.trim();
    if (key && groups.has(key) && !orderedTeams.includes(key)) orderedTeams.push(key);
  };
  const oneName = game.teamOneName?.trim() ?? null;
  const twoName = game.teamTwoName?.trim() ?? null;
  if (oneName && groups.has(oneName)) {
    pushTeam(oneName);
    pushTeam(twoName);
  } else if (twoName && groups.has(twoName) && groups.size === 2) {
    // Only teamTwo is recorded: the other side is teamOne.
    for (const key of groups.keys()) if (key !== twoName) pushTeam(key);
    pushTeam(twoName);
  }
  for (const team of frozenTeamOrder) pushTeam(team);
  pushTeam(twoName);
  for (const key of groups.keys()) pushTeam(key);
  return JSON.stringify(orderedTeams.map((team) => ({ team, players: groups.get(team)! })));
}

/**
 * The teams snapshot the history API serves per occurrence. A `Game` is the
 * durable occurrence, so its roll is authoritative — including an empty one;
 * the frozen snapshot is returned only for an occurrence with no `Game` yet.
 * Same rule as `occurrenceRoster` and `loadReplayGames`.
 */
export async function servedTeamsSnapshots<K extends string>(
  eventId: string,
  occurrences: Array<{
    key: K;
    gameId?: string | null;
    dateTime?: Date | null;
    teamsSnapshot?: string | null;
  }>,
  db: LineupDb = prisma,
): Promise<Map<K, string | null>> {
  const out = new Map<K, string | null>();
  if (occurrences.length === 0) return out;

  const ids = occurrences.map((o) => o.gameId).filter((id): id is string => !!id);
  const times = occurrences.map((o) => o.dateTime).filter((d): d is Date => !!d);
  if (ids.length === 0 && times.length === 0) {
    for (const o of occurrences) out.set(o.key, o.teamsSnapshot ?? null);
    return out;
  }

  const filters: Prisma.GameWhereInput[] = [];
  if (ids.length) filters.push({ id: { in: ids } });
  if (times.length) filters.push({ dateTime: { in: times } });
  const games = await db.game.findMany({
    where: { eventId, OR: filters },
    orderBy: { createdAt: "desc" },
    select: SERVED_SNAPSHOT_SELECT,
  });

  const byId = new Map(games.map((game) => [game.id, game]));
  const byTime = new Map<number, (typeof games)[number]>();
  for (const game of games) {
    if (!byTime.has(game.dateTime.getTime())) byTime.set(game.dateTime.getTime(), game);
  }

  for (const o of occurrences) {
    const game =
      (o.gameId ? byId.get(o.gameId) : undefined) ??
      (o.dateTime ? byTime.get(o.dateTime.getTime()) : undefined);
    out.set(o.key, game ? teamsSnapshotFromGame(game, o.teamsSnapshot) : (o.teamsSnapshot ?? null));
  }
  return out;
}

/** Single-occurrence form of `servedTeamsSnapshots`. */
export async function servedTeamsSnapshot(
  eventId: string,
  occurrence: { gameId?: string | null; dateTime?: Date | null; teamsSnapshot?: string | null },
  db: LineupDb = prisma,
): Promise<string | null> {
  const map = await servedTeamsSnapshots(eventId, [{ key: "occurrence", ...occurrence }], db);
  return map.get("occurrence") ?? null;
}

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
 * Replay games from the Game lineup; a Game whose teams were never drawn is
 * omitted. Only an occurrence with no Game falls back to the frozen snapshot.
 * `id` stays the GameHistory id: Match Events, MVP votes and ELO key off it.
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
      select: { id: true, dateTime: true, teamsSnapshot: true },
    }),
  ]);
  const gameById = new Map(games.map((game) => [game.id, game]));
  const gameByTime = new Map<number, (typeof games)[number]>();
  for (const game of games) if (!gameByTime.has(game.dateTime.getTime())) gameByTime.set(game.dateTime.getTime(), game);
  const snapshotById = new Map(histories.map((h) => [h.id, h.teamsSnapshot]));
  const snapshotByTime = new Map<number, string | null>();
  for (const h of histories) if (!snapshotByTime.has(h.dateTime.getTime())) snapshotByTime.set(h.dateTime.getTime(), h.teamsSnapshot);

  // Collapse duplicate histories onto their one Game: the reset/PATCH siblings
  // that share a dateTime are one occurrence, not two replays. Prefer the
  // sibling carrying the frozen snapshot, since ELO flags and MVP votes are
  // keyed by that history id.
  const replay = new Map<string, LeaderboardGame>();
  for (const o of occurrences) {
    const game = gameById.get(o.id) ?? gameByTime.get(o.dateTime.getTime());
    const frozen = snapshotById.get(o.id) ?? snapshotByTime.get(o.dateTime.getTime()) ?? null;
    const teams = game ? lineupFromGame(game) : parseTeamsSnapshot(frozen);
    if (!teams) continue;
    const key = game?.id ?? o.id;
    const kept = replay.get(key);
    if (kept && (snapshotById.get(kept.id) !== null || snapshotById.get(o.id) === null)) continue;
    replay.set(key, { ...o, teams });
  }
  return [...replay.values()];
}

/** The durable lineup for one occurrence, with the same no-Game fallback. */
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
