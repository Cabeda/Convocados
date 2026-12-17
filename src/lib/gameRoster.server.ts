import type { Prisma } from "@prisma/client";
import { prisma } from "./db.server";
import { drawnNamesFromSnapshot, namesFromTeamsSnapshot, normalizeName } from "./snapshotParticipants";
import { activeParticipantsWhere } from "./activeParticipants.server";
import type { LeaderboardGame } from "./leaderboard";
import { parseTeamsSnapshot, type SnapshotTeams } from "./gameSnapshot";

export interface RosterOccurrence {
  /** Game id when a Game row exists for the occurrence, else null. */
  gameId: string | null;
  /** Player names who played, in order. Durable roll first, snapshot only pre-Game. */
  names: string[];
  /** Who actually played, for the ballot/banner readers: the same durable resolution as `names`. */
  playedNames: string[];
  /** The drawn sides, when GameParticipant.team carries both; the frozen sides only when no side was assigned. */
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

type RosterParticipantRow = { team: string | null; eventPlayer: { name: string } };

/**
 * Who played a Game that exists, and on which sides — the one predicate the
 * single and batched roster reads share. The durable roll is authoritative,
 * including an empty one (a purge/merge of the last player must not resurrect
 * the frozen name): any assigned side is a draw, even a one-sided one, so the
 * assigned rows played; with no assignment, the frozen names that still match
 * a durable row played, else the whole never-drawn roll — unless the frozen
 * lineup is complete, in which case a roll it matches none of was never
 * drawn. The frozen sides are
 * borrowed for `teams` only in that no-assignment case, restricted to the
 * durable rows — a one-sided draw never falls back to a stale complete
 * snapshot for display either.
 */
function playedFromGame(
  game: { teamOneName: string | null; teamTwoName: string | null },
  participants: RosterParticipantRow[],
  frozen: string | null,
): { playedNames: string[]; teams: SnapshotTeams | null } {
  if (participants.length === 0) return { playedNames: [], teams: null };
  const rosterNames = participants.map((p) => p.eventPlayer.name);
  const drawn = lineupFromGame({ ...game, participants });
  if (drawn) return { playedNames: lineupNames(drawn, []), teams: drawn };
  const assignedNames = [...new Set(
    participants
      .filter((p) => p.team?.trim())
      .map((p) => p.eventPlayer.name?.trim())
      .filter((name): name is string => !!name),
  )];
  if (assignedNames.length > 0) return { playedNames: assignedNames, teams: null };
  // Exact-case names its own row; a normalized match counts only when it
  // resolves to one roster row, so an undrawn case-variant namesake (SAM
  // beside drawn Sam) never enters the ballot through the snapshot.
  const inSnapshot = drawnNamesFromSnapshot(rosterNames, namesFromTeamsSnapshot(frozen));
  const frozenTeams = parseTeamsSnapshot(frozen);
  // A *complete* frozen lineup is a credible drawn record even when it
  // matches no durable row (the roster row was never drawn): nobody on the
  // roll played. An incomplete snapshot cannot name the lineup, so the
  // durable roll stands when nothing in it matches.
  const playedNames = inSnapshot.length > 0 ? inSnapshot : frozenTeams ? [] : rosterNames;
  let teams: SnapshotTeams | null = null;
  if (frozenTeams) {
    const playedSet = new Set(playedNames.map(normalizeName));
    const filtered = frozenTeams.map((team) => ({
      name: team.name,
      players: team.players.filter((name) => playedSet.has(normalizeName(name))),
    }));
    teams = filtered.some((team) => team.players.length > 0) ? filtered as SnapshotTeams : null;
  }
  return { playedNames, teams };
}

/**
 * Who played one occurrence (ADR 0016 / mrcokrf9), and on which sides.
 *
 * A `Game` is the durable occurrence, so its `GameParticipant` rows are
 * authoritative — including an empty roll, which is what a purge/merge of the
 * occurrence's last player leaves behind. The frozen `teamsSnapshot` is
 * residue: it only separates drawn players from the bench on a never-drawn
 * roll (restricted to durable rows, `playedFromGame`), and is read directly
 * only for an occurrence that has no `Game` yet (pre-backfill). Same rule as
 * `loadReplayGames`. Callers that resolved the occurrence through a kickoff
 * edit pass its `gameId` explicitly; the dateTime lookup below is the
 * pre-drift pairing.
 */
export async function occurrenceRoster(eventId: string, occurrence: Occurrence): Promise<RosterOccurrence> {
  // An explicit `gameId: null` is a resolved "no Game for this occurrence"
  // (the chooser failed closed): the dateTime lookup must not resurrect the
  // excluded Game. Only an absent `gameId` leaves the occurrence unresolved,
  // and only then does the dateTime pairing apply.
  const game = occurrence.gameId !== undefined
    ? (occurrence.gameId
      ? await prisma.game.findFirst({
          where: { id: occurrence.gameId, eventId },
          select: { id: true, teamOneName: true, teamTwoName: true },
        })
      : null)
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
    const { playedNames, teams } = playedFromGame(game, participants, frozen);
    return { gameId: game.id, names: playedNames, playedNames, teams, fromGame: true };
  }
  const teams = parseTeamsSnapshot(frozen);
  const names = lineupNames(teams, namesFromTeamsSnapshot(frozen));
  return { gameId: null, teams, names, playedNames: names, fromGame: false };
}

type OccurrenceBatchInput<K extends string> = {
  key: K;
  gameId?: string | null;
  historyId?: string | null;
  dateTime?: Date | null;
  teamsSnapshot?: string | null;
};

/**
 * One batched resolution of many already-resolved occurrences: who played and
 * the drawn sides, under the same rule as `occurrenceRoster`/`loadReplayGames`.
 * Shared so the ballot reader and the side readers cannot disagree about the
 * same occurrence — two reads for the Games and their participants, plus one
 * for any frozen snapshot the caller did not carry, never a query per row.
 */
async function resolveOccurrenceLineups<K extends string>(
  eventId: string,
  occurrences: OccurrenceBatchInput<K>[],
): Promise<Map<K, { playedNames: string[]; teams: SnapshotTeams | null }>> {
  const out = new Map<K, { playedNames: string[]; teams: SnapshotTeams | null }>();
  if (occurrences.length === 0) return out;

  // Frozen snapshots the caller did not carry, by history id in one read.
  const frozenByKey = new Map<K, string | null>();
  const missingHistoryIds = occurrences
    .filter((o) => o.teamsSnapshot === undefined && o.historyId)
    .map((o) => o.historyId as string);
  const historyRows = missingHistoryIds.length
    ? await prisma.gameHistory.findMany({
        where: { id: { in: [...new Set(missingHistoryIds)] }, eventId },
        select: { id: true, teamsSnapshot: true },
      })
    : [];
  const snapshotByHistoryId = new Map(historyRows.map((h) => [h.id, h.teamsSnapshot]));
  const missingTimes = occurrences
    .filter((o) => o.teamsSnapshot === undefined && !o.historyId && o.dateTime)
    .map((o) => o.dateTime as Date);
  const historyByTimeRows = missingTimes.length
    ? await prisma.gameHistory.findMany({
        where: { eventId, dateTime: { in: missingTimes } },
        orderBy: { createdAt: "desc" },
        select: { dateTime: true, teamsSnapshot: true },
      })
    : [];
  const snapshotByTime = new Map<number, string | null>();
  for (const h of historyByTimeRows) {
    if (!snapshotByTime.has(h.dateTime.getTime())) snapshotByTime.set(h.dateTime.getTime(), h.teamsSnapshot);
  }
  for (const o of occurrences) {
    frozenByKey.set(o.key, o.teamsSnapshot !== undefined
      ? o.teamsSnapshot
      : o.historyId
        ? snapshotByHistoryId.get(o.historyId) ?? null
        : o.dateTime
          ? snapshotByTime.get(o.dateTime.getTime()) ?? null
          : null);
  }

  // Games by id, plus by dateTime for occurrences the caller left unresolved
  // (`gameId` absent — the latest-created Game at a time, mirroring
  // `occurrenceRoster`). An explicit `gameId: null` is a resolved no-Game and
  // must not resurrect an excluded Game through the dateTime fallback.
  const gameIds = [...new Set(occurrences.map((o) => o.gameId).filter((id): id is string => !!id))];
  const times = occurrences
    .filter((o) => o.gameId === undefined && o.dateTime)
    .map((o) => o.dateTime as Date);
  const games = (gameIds.length || times.length)
    ? await prisma.game.findMany({
        where: {
          eventId,
          OR: [
            ...(gameIds.length ? [{ id: { in: gameIds } }] : []),
            ...(times.length ? [{ dateTime: { in: times } }] : []),
          ],
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, dateTime: true, teamOneName: true, teamTwoName: true },
      })
    : [];
  const gameById = new Map(games.map((g) => [g.id, g]));
  const gameByTime = new Map<number, (typeof games)[number]>();
  for (const g of games) {
    if (!gameByTime.has(g.dateTime.getTime())) gameByTime.set(g.dateTime.getTime(), g);
  }

  const foundGameIds = [...new Set(
    occurrences
      .map((o) => (o.gameId ? gameById.get(o.gameId) : o.gameId === undefined && o.dateTime ? gameByTime.get(o.dateTime.getTime()) : undefined)?.id)
      .filter((id): id is string => !!id),
  )];
  const participantRows = foundGameIds.length
    ? await prisma.gameParticipant.findMany({
        where: {
          gameId: { in: foundGameIds },
          archivedAt: null,
          status: { not: "pending" },
        },
        orderBy: [{ slot: "asc" }, { order: "asc" }],
        select: { gameId: true, team: true, eventPlayer: { select: { name: true } } },
      })
    : [];
  const participantsByGame = new Map<string, RosterParticipantRow[]>();
  for (const row of participantRows) {
    const list = participantsByGame.get(row.gameId) ?? [];
    list.push({ team: row.team, eventPlayer: row.eventPlayer });
    participantsByGame.set(row.gameId, list);
  }

  for (const o of occurrences) {
    const game = o.gameId ? gameById.get(o.gameId) : o.gameId === undefined && o.dateTime ? gameByTime.get(o.dateTime.getTime()) : undefined;
    const frozen = frozenByKey.get(o.key) ?? null;
    if (!game) {
      // No Game yet (pre-backfill): the frozen snapshot is the only record.
      // A duplicate-player snapshot parses as null (the standings rule), so it
      // keeps its names for who-played but offers no side to any form/banner.
      const teams = parseTeamsSnapshot(frozen);
      out.set(o.key, { playedNames: lineupNames(teams, namesFromTeamsSnapshot(frozen)), teams });
      continue;
    }
    out.set(o.key, playedFromGame(game, participantsByGame.get(game.id) ?? [], frozen));
  }
  return out;
}

/**
 * Batched `occurrenceRoster(...).playedNames` for many occurrences whose Game
 * was already resolved (e.g. by the settled-game chooser).
 */
export async function occurrencePlayedNamesMap<K extends string>(
  eventId: string,
  occurrences: OccurrenceBatchInput<K>[],
): Promise<Map<K, string[]>> {
  const resolved = await resolveOccurrenceLineups(eventId, occurrences);
  const out = new Map<K, string[]>();
  for (const [key, value] of resolved) out.set(key, value.playedNames);
  return out;
}

/**
 * Batched drawn sides for the same occurrences: the replay/roster seam for
 * readers (e.g. the stats form) that must fall back to a Game's durable lineup
 * instead of re-parsing a served snapshot string a duplicate player made
 * unparseable. A no-Game duplicate snapshot has no side, matching replay.
 */
export async function occurrenceTeamsMap<K extends string>(
  eventId: string,
  occurrences: OccurrenceBatchInput<K>[],
): Promise<Map<K, SnapshotTeams | null>> {
  const resolved = await resolveOccurrenceLineups(eventId, occurrences);
  const out = new Map<K, SnapshotTeams | null>();
  for (const [key, value] of resolved) out.set(key, value.teams);
  return out;
}

/** Batch variant: names per occurrence, keyed by the caller's own key. */
export async function occurrenceRosterNamesMap<K extends string>(
  eventId: string,
  occurrences: OccurrenceBatchInput<K>[],
): Promise<Map<K, string[]>> {
  // `names` is the who-played resolution, so the batched played-names read is
  // the same answer in a fixed number of queries.
  return occurrencePlayedNamesMap(eventId, occurrences);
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
  // Borrowed grouping is matched exact-case first (Sam's frozen side is
  // Sam's, never the undrawn namesake SAM's); a normalized match counts
  // only when the frozen copy names that normalized name once.
  const frozenTeamByExactName = new Map<string, string>();
  const frozenTeamByUniqueNormalized = new Map<string, string>();
  const frozenTeamOrder: string[] = [];
  const frozenPlayerNames: string[] = [];
  if (frozenSnapshot) {
    try {
      const teams = JSON.parse(frozenSnapshot) as Array<{ team?: string; players?: Array<{ name?: string }> }>;
      if (Array.isArray(teams)) {
        const frozenPlayers: Array<{ name: string; team: string }> = [];
        for (const team of teams) {
          const teamName = team.team?.trim();
          if (!teamName) continue;
          if (!frozenTeamOrder.includes(teamName)) frozenTeamOrder.push(teamName);
          for (const player of team.players ?? []) {
            if (typeof player.name !== "string" || !player.name.trim()) continue;
            frozenPlayers.push({ name: player.name.trim(), team: teamName });
            frozenPlayerNames.push(player.name.trim());
            if (!frozenTeamByExactName.has(player.name.trim())) {
              frozenTeamByExactName.set(player.name.trim(), teamName);
            }
          }
        }
        const normalizedCounts = new Map<string, number>();
        for (const p of frozenPlayers) {
          const key = normalizeName(p.name);
          normalizedCounts.set(key, (normalizedCounts.get(key) ?? 0) + 1);
        }
        for (const p of frozenPlayers) {
          const key = normalizeName(p.name);
          if (normalizedCounts.get(key) === 1) frozenTeamByUniqueNormalized.set(key, p.team);
        }
      }
    } catch { /* malformed frozen copy: no grouping to borrow */ }
  }
  const frozenTeamFor = (name: string): string | undefined =>
    frozenTeamByExactName.get(name) ?? frozenTeamByUniqueNormalized.get(normalizeName(name));
  // Which durable rows the frozen copy drew at all, by the shared rule: a
  // normalized match is unique among ROSTER rows, so SAM beside Sam is not
  // admitted merely because the frozen copy names "sam" once.
  const frozenAdmitted = new Set(
    drawnNamesFromSnapshot(
      game.participants.map((p) => p.eventPlayer.name?.trim() ?? "").filter(Boolean),
      frozenPlayerNames,
    ),
  );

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
      const frozenTeam = frozenTeamFor(name);
      team = frozenTeam ?? game.teamOneName?.trim() ?? "Team 1";
      if (frozenTeamByExactName.size > 0 && !frozenAdmitted.has(name)) continue;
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
  // By dateTime only for occurrences left unresolved (`gameId` absent); an
  // explicit `gameId: null` is a resolved no-Game whose frozen snapshot stands.
  const times = occurrences
    .filter((o) => o.gameId === undefined)
    .map((o) => o.dateTime)
    .filter((d): d is Date => !!d);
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
      (o.gameId === undefined && o.dateTime ? byTime.get(o.dateTime.getTime()) : undefined);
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

/** One team in the structured `teams` array the history read contract serves. */
export interface ServedTeam {
  name: string;
  players: string[];
}

/** One row in the structured `payments` array the history read contract serves. */
export interface ServedPayment {
  playerName: string;
  amount: number;
  status: string;
  method?: string | null;
}

/**
 * The structured `teams` value for a history read. The served string is already
 * projected from `GameParticipant` (team/slot order) by
 * `teamsSnapshotFromGame` — the frozen copy stands only for a pre-Game row — so
 * reshaping it here cannot introduce a name the legacy string would not show.
 * `parseTeamsSnapshot` keeps the same duplicate/incomplete verdicts, so the
 * array and the string the released clients still read agree by construction.
 */
export function teamsFromServedSnapshot(snapshot: string | null | undefined): ServedTeam[] | null {
  return parseTeamsSnapshot(snapshot ?? null);
}

/**
 * The structured `payments` value for a history read. The served string is
 * `settlementPaymentsSnapshot`'s projection of `GamePayment` (or the durable
 * roll for a legacy/backfilled Game), so this is the same answer in array form.
 * `null` is preserved (finance-gated, untracked, or no recorded roll) so the
 * array carries exactly the information the legacy string does.
 */
export function paymentsFromServedSnapshot(snapshot: string | null | undefined): ServedPayment[] | null {
  if (snapshot === null || snapshot === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(snapshot);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter(
      (row): row is ServedPayment =>
        !!row && typeof row === "object" && typeof (row as ServedPayment).playerName === "string",
    );
  } catch {
    return null;
  }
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
  participants: {
    where: { archivedAt: null, status: { not: "pending" } },
    orderBy: [{ slot: "asc" as const }, { order: "asc" as const }],
    // slot/order are carried so the row shape satisfies `teamsSnapshotFromGame`
    // when a never-drawn roll borrows its sides from the frozen snapshot.
    select: { team: true, slot: true, order: true, eventPlayer: { select: { name: true } } },
  },
};

/**
 * Replay games from the Game lineup. A Game whose roll was never drawn is
 * reconstructed from its durable rows, borrowing the frozen copy only as a
 * grouping hint (the same rule the history UI serves), and is omitted only
 * when no two-sided lineup can be recovered. An occurrence with no Game falls
 * back to the frozen snapshot. `id` stays the GameHistory id: Match Events,
 * MVP votes and ELO key off it.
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
    let teams = game ? lineupFromGame(game) : parseTeamsSnapshot(frozen);
    if (game && !teams) {
      // The roll was never drawn (no row carries a team). Reconstruct its two
      // sides the same way the history UI does: names come only from durable
      // GameParticipant rows, with the frozen copy a grouping hint for the
      // sides — never a source of names. `parseTeamsSnapshot` rejects a
      // one-sided or duplicate-name result, so a game with no real lineup
      // stays dropped instead of being invented.
      teams = parseTeamsSnapshot(teamsSnapshotFromGame(game, frozen));
    }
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
