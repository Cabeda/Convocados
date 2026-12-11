import { prisma } from "./db.server";
import { namesFromTeamsSnapshot } from "./snapshotParticipants";
import { activeParticipantsWhere } from "./activeParticipants.server";
import type { LeaderboardGame } from "./leaderboard";
import { parseTeamsSnapshot, type SnapshotTeams } from "./gameSnapshot";

export interface RosterOccurrence {
  /** Game id when a Game row exists for the occurrence, else null. */
  gameId: string | null;
  /** The occurrence's roster, in order. */
  names: string[];
  /** Who actually played: the drawn sides, else the frozen snapshot, else the roster. */
  playedNames: string[];
  /** The drawn sides, when GameParticipant.team carries both (else the frozen sides). */
  teams: SnapshotTeams | null;
  /** True when the names came from GameParticipant (durable), false = snapshot residue. */
  fromGame: boolean;
}

type Occurrence = {
  gameId?: string | null;
  historyId?: string | null;
  dateTime?: Date | null;
  teamsSnapshot?: string | null;
};

/** The frozen snapshot of the same occurrence, for a legacy row with no drawn side. */
async function snapshotForOccurrence(eventId: string, occurrence: Occurrence): Promise<string | null> {
  if (occurrence.historyId) {
    const byId = await prisma.gameHistory.findFirst({
      where: { id: occurrence.historyId, eventId },
      select: { teamsSnapshot: true },
    });
    if (byId) return byId.teamsSnapshot;
  }
  if (!occurrence.dateTime) return null;
  const byTime = await prisma.gameHistory.findFirst({
    where: { eventId, dateTime: occurrence.dateTime },
    orderBy: { createdAt: "desc" },
    select: { teamsSnapshot: true },
  });
  return byTime?.teamsSnapshot ?? null;
}

function lineupNames(teams: SnapshotTeams | null, fallback: string[]): string[] {
  return [...new Set(teams ? teams.flatMap((team) => team.players) : fallback)];
}

/**
 * Who played one occurrence (ADR 0016 / mrcokrf9), and on which sides.
 *
 * The durable `GameParticipant.team` assignment is the lineup; the frozen
 * `GameHistory.teamsSnapshot` is only the legacy fallback for an occurrence
 * whose sides were never written through to the Game.
 */
export async function occurrenceRoster(eventId: string, occurrence: Occurrence): Promise<RosterOccurrence> {
  const game = occurrence.gameId
    ? await prisma.game.findFirst({
        where: { id: occurrence.gameId, eventId },
        select: { id: true, teamOneName: true, teamTwoName: true },
      })
    : occurrence.dateTime
      ? await prisma.game.findFirst({
          where: { eventId, dateTime: occurrence.dateTime },
          orderBy: { createdAt: "desc" },
          select: { id: true, teamOneName: true, teamTwoName: true },
        })
      : null;

  const frozen = occurrence.teamsSnapshot !== undefined
    ? occurrence.teamsSnapshot
    : await snapshotForOccurrence(eventId, occurrence);

  if (game) {
    const participants = await prisma.gameParticipant.findMany({
      where: activeParticipantsWhere(game.id),
      orderBy: [{ slot: "asc" }, { order: "asc" }],
      select: { team: true, eventPlayer: { select: { name: true } } },
    });
    if (participants.length > 0) {
      const rosterNames = participants.map((p) => p.eventPlayer.name);
      const drawn = lineupFromGame({ ...game, participants });
      const frozenTeams = parseTeamsSnapshot(frozen);
      // Any assigned side is a draw, even a one-sided one: the participants
      // carrying a team are who played. This is the same predicate the
      // batched drawn-participants lookup uses, so the ballot, the voter
      // count and the edit seat cannot disagree on a partial draw.
      const assignedNames = [...new Set(
        participants
          .filter((p) => p.team?.trim())
          .map((p) => p.eventPlayer.name?.trim())
          .filter((name): name is string => !!name),
      )];
      return {
        gameId: game.id,
        teams: drawn ?? frozenTeams,
        // `names` is the occurrence's roster, as it always was: attendance,
        // stats and priority readers count everyone recorded for the Game.
        names: rosterNames,
        // Who played is the drawn side. With rows but no sides, a *complete*
        // frozen lineup still names who played; a partial one cannot, so the
        // durable roster wins over its residue (mrcokrf9).
        playedNames: drawn
          ? lineupNames(drawn, [])
          : assignedNames.length > 0
            ? assignedNames
            : frozenTeams
              ? lineupNames(frozenTeams, [])
              : rosterNames,
        fromGame: true,
      };
    }
    // Game exists but nobody recorded — fall through to snapshot residue.
  }
  const teams = parseTeamsSnapshot(frozen);
  const names = lineupNames(teams, namesFromTeamsSnapshot(frozen));
  return { gameId: game?.id ?? null, teams, names, playedNames: names, fromGame: false };
}

/** Batch variant: names per occurrence, keyed by the caller's own key. */
export async function occurrenceRosterNamesMap<K extends string>(
  eventId: string,
  occurrences: Array<{
    key: K;
    gameId?: string | null;
    historyId?: string | null;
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
