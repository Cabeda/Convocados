import { DEFAULT_EXPECTED_GAMES, rankPointsFor } from "./seasonRank";

export interface LeaderboardTeam {
  name: string;
  players: string[];
}

export interface LeaderboardGame {
  id: string;
  dateTime: Date | string;
  status: string;
  isFriendly: boolean;
  scoreOne: number | null;
  scoreTwo: number | null;
  teams: [LeaderboardTeam, LeaderboardTeam];
}

export interface SeasonMember {
  membershipId: string;
  name: string;
  crewId: string | null;
  crewName: string | null;
  withdrawnAt: Date | string | null;
}

/** One player's own optional numbers in one game (entered after the game, never part of the order). */
export interface PlayerGameStats {
  goals: number;
  assists: number;
  mvp: boolean;
}

/** gameId -> normalized player name (see `normalizeName`) -> that player's stats in the game. */
export type GameStatsByGame = ReadonlyMap<string, ReadonlyMap<string, PlayerGameStats>>;

export interface LeaderboardOptions {
  startsAt?: Date | string | null;
  endsAt?: Date | string | null;
  /** Optional per-game goals/assists/MVP, filled in by the server from Match Events and votes. */
  gameStats?: GameStatsByGame;
  /**
   * Season rule version. "season-v1" (default) counts only a Crew's best six
   * Games; "season-v2" credits the next two Games at half weight; "season-v3"
   * scales that six-plus-two split to `expectedGames`.
   */
  ruleVersion?: string;
  /**
   * Games the Season is expected to hold (its stored `expectedGames`). Only
   * "season-v3" reads it; missing or invalid values fall back to the
   * eight-game pilot shape (six full + two half).
   */
  expectedGames?: number | null;
}

/** The criteria that order the player table, in the order they are applied. */
export type TieBreakKey = "rp" | "games" | "goalDifference" | "goalsFor" | "wins";

/** What one qualifying game paid one player. */
export interface PlayerGameResult {
  gameId: string;
  /** ISO timestamp of the game. */
  dateTime: string;
  side: 1 | 2;
  ownScore: number;
  opponentScore: number;
  result: "W" | "D" | "L";
  /** Rank Points the result paid. */
  rp: 3 | 1 | 0;
  /** The player's own goals in this game (0 when none recorded). */
  goals: number;
  assists: number;
  mvp: boolean;
}

export interface PlayerStanding {
  /** The shared Place (1, 2, 2, 4): rows level on every ranking criterion share it. */
  rank: number;
  name: string;
  crewName: string | null;
  /** Rank Points: 3 per win, 1 per draw. */
  points: number;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  /** TEAM goals while the player was on the pitch — not the player's own goals. */
  goalsFor: number;
  goalsAgainst: number;
  goalDifference: number;
  /** First criterion separating this row from the row below; null for the last row or a row level with it. */
  decidedBy: TieBreakKey | null;
  /** Season-scoped own goals, assists and MVP awards; 0 until the server fills them. */
  goals: number;
  assists: number;
  mvp: number;
  /** Per-game results, oldest first. */
  games: PlayerGameResult[];
}

export interface CrewGameScore {
  gameId: string;
  score: number;
  /** Whether this Game counts at full weight (among the Crew's best full-weight Games). */
  counted: boolean;
  /** Share of the score that reaches the Season total: 1, 0.5 (half-weight Games) or 0. */
  credit: number;
}

/**
 * Season-v1 Crew standing. Unlike a player row, a Crew does not hold a
 * football W/D/L record: each member scores 3/1/0 from their own match side,
 * and the Crew's per-game score is the mean of its participating members.
 * `points` is the Crew's Season total (see `crewPoints`) and is the value the
 * Crew ranks on. `tieBreakTotal` sums every represented game (including the
 * ones outside the credited window) and breaks ties on an equal total.
 */
export interface CrewStanding {
  rank: number;
  crewId: string;
  name: string;
  points: number;
  tieBreakTotal: number;
  roundsRepresented: number;
  /** Rounds counted at full weight (the full window for the Season's rule version). */
  roundsCounted: number;
  gameScores: CrewGameScore[];
}

/** Games a Crew's total counts at full weight. */
export const CREW_BEST_OF = 6;
/** Games beyond the best six that season-v2 still credits, at half weight (the pilot Season is eight rounds). */
const CREW_HALF_ROUNDS = 2;
/** Weight of the Games beyond the full-weight window. */
const CREW_HALF_WEIGHT = 0.5;
export const DEFAULT_RULE_VERSION = "season-v1";
/** The rule new Seasons are created with. */
export const CURRENT_RULE_VERSION = "season-v3";

/** How many of a Crew's best Games count at full weight, and how many more at half. */
export interface CrewScoringWindow {
  fullRounds: number;
  halfRounds: number;
}

/**
 * The credited window for a Season rule (#2227, ADR 0060). season-v1 counts
 * the best six; season-v2 adds two at half weight. season-v3 scales that
 * six-plus-two pilot split to the Season's expected games: three quarters of
 * them count at full weight and the rest at half (4 expected games → 3 + 1,
 * 8 → 6 + 2, 52 → 39 + 13), so the total of credited Games is always the
 * expected count and Games beyond it earn the Crew nothing. The split is
 * stamped on the Season at creation (`ruleVersion`), so Seasons already
 * created — started or completed — keep their window. A missing or invalid
 * expected count falls back to the pilot's eight games (6 + 2).
 */
export function crewScoringWindow(
  ruleVersion: string = DEFAULT_RULE_VERSION,
  expectedGames?: number | null,
): CrewScoringWindow {
  if (ruleVersion === "season-v2") return { fullRounds: CREW_BEST_OF, halfRounds: CREW_HALF_ROUNDS };
  if (ruleVersion !== "season-v3") return { fullRounds: CREW_BEST_OF, halfRounds: 0 };
  const expected = expectedGames !== null && expectedGames !== undefined && Number.isFinite(expectedGames) && Math.trunc(expectedGames) >= 1
    ? Math.trunc(expectedGames)
    : DEFAULT_EXPECTED_GAMES;
  const fullRounds = Math.min(expected, Math.max(1, Math.round((expected * CREW_BEST_OF) / (CREW_BEST_OF + CREW_HALF_ROUNDS))));
  return { fullRounds, halfRounds: expected - fullRounds };
}

/**
 * A Crew's Season total from its per-Game scores. season-v1 sums the best six.
 * season-v2 sums the best six and credits the next two at half. season-v3
 * scales that split to `expectedGames` (see `crewScoringWindow`). Playing
 * more Games together can never lower the total, and Games beyond the
 * credited window cannot inflate it.
 */
export function crewPoints(
  scores: readonly number[],
  ruleVersion: string = DEFAULT_RULE_VERSION,
  expectedGames?: number | null,
): number {
  const { fullRounds, halfRounds } = crewScoringWindow(ruleVersion, expectedGames);
  const sorted = [...scores].sort((a, b) => b - a);
  const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
  const scored = sorted.slice(0, fullRounds + halfRounds);
  return sum(scored.slice(0, fullRounds)) + CREW_HALF_WEIGHT * sum(scored.slice(fullRounds));
}

export interface LeaderboardResult {
  gamesCount: number;
  players: PlayerStanding[];
  crews: CrewStanding[];
}

interface MutableStanding {
  name: string;
  points: number;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  goalsFor: number;
  goalsAgainst: number;
  goals: number;
  assists: number;
  mvp: number;
  games: PlayerGameResult[];
}

interface MutableCrewStanding {
  crewId: string;
  name: string;
  gameScores: CrewGameScore[];
}

/** The key player names are matched on: trimmed, case-insensitive. */
export function normalizeName(name: string): string {
  return name.trim().toLocaleLowerCase();
}

function timeOf(value: Date | string): number {
  return new Date(value).getTime();
}

function validDate(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const time = timeOf(value);
  return Number.isNaN(time) ? null : time;
}

function isValidScore(value: number | null): value is number {
  return value !== null && Number.isInteger(value) && value >= 0;
}

/**
 * Whole-window Crew eligibility: an enrolled member counts toward their Crew
 * for every eligible Game in the Season window, regardless of when they were
 * added. Only withdrawal removes them, from the withdrawal instant onward.
 * Player standings are not gated by this: everyone who played ranks.
 */
function isMemberEligible(member: SeasonMember, dateTime: number): boolean {
  const withdrawnAt = validDate(member.withdrawnAt);
  return withdrawnAt === null || dateTime < withdrawnAt;
}

type NormalizedTeamPlayers = [Array<[string, string]>, Array<[string, string]>];

function normalizeTeamPlayers(game: LeaderboardGame): NormalizedTeamPlayers | null {
  if (!Array.isArray(game.teams) || game.teams.length !== 2) return null;
  let malformed = false;
  const teamPlayers = game.teams.map((team) => {
    const unique = new Map<string, string>();
    for (const rawName of team.players) {
      const name = rawName.trim();
      const key = normalizeName(name);
      if (!key) continue;
      if (unique.has(key)) {
        malformed = true;
        continue;
      }
      unique.set(key, name);
    }
    return [...unique.entries()];
  });
  if (malformed || teamPlayers.some((team) => team.length === 0)) return null;
  const teamOneNames = new Set(teamPlayers[0].map(([key]) => key));
  if (teamPlayers[1].some(([key]) => teamOneNames.has(key))) return null;
  return [teamPlayers[0], teamPlayers[1]];
}

function createStanding(name: string): MutableStanding {
  return {
    name, points: 0, played: 0, wins: 0, draws: 0, losses: 0, goalsFor: 0, goalsAgainst: 0,
    goals: 0, assists: 0, mvp: 0, games: [],
  };
}

function addResult(
  standing: MutableStanding,
  game: { id: string; dateTime: Date | string },
  side: 1 | 2,
  ownScore: number,
  opponentScore: number,
  stats: PlayerGameStats | undefined,
): void {
  const rp = rankPointsFor(ownScore, opponentScore);
  standing.played += 1;
  standing.goalsFor += ownScore;
  standing.goalsAgainst += opponentScore;
  standing.points += rp;
  if (rp === 3) standing.wins += 1;
  else if (rp === 1) standing.draws += 1;
  else standing.losses += 1;

  const goals = stats?.goals ?? 0;
  const assists = stats?.assists ?? 0;
  const mvp = stats?.mvp ?? false;
  standing.goals += goals;
  standing.assists += assists;
  if (mvp) standing.mvp += 1;
  standing.games.push({
    gameId: game.id,
    dateTime: new Date(game.dateTime).toISOString(),
    side,
    ownScore,
    opponentScore,
    result: rp === 3 ? "W" : rp === 1 ? "D" : "L",
    rp,
    goals,
    assists,
    mvp,
  });
}

/** The numbers the player table is ordered by. */
export interface RankableRow {
  name: string;
  points: number;
  played: number;
  wins: number;
  goalsFor: number;
  goalsAgainst: number;
}

/** The ranking criteria in the order they are applied, each "higher is better" after sign. */
const TIE_BREAKS: ReadonlyArray<readonly [TieBreakKey, (s: RankableRow) => number]> = [
  ["rp", (s) => s.points],
  // Fewer games played ranks higher, but a member who has not played at all
  // never outranks one who has: sitting out is not an efficient record.
  ["games", (s) => (s.played === 0 ? -1_000_000 : -s.played)],
  ["goalDifference", (s) => s.goalsFor - s.goalsAgainst],
  ["goalsFor", (s) => s.goalsFor],
  ["wins", (s) => s.wins],
];

/** The first criterion on which `a` (ranked above) and `b` differ, or null when they are level. */
function firstDifference(a: RankableRow, b: RankableRow): TieBreakKey | null {
  for (const [key, value] of TIE_BREAKS) if (value(a) !== value(b)) return key;
  return null;
}

/** Player order: RP, fewer games, goal difference, goals for, wins. The name only orders the display. */
export function compareStandings(a: RankableRow, b: RankableRow): number {
  for (const [, value] of TIE_BREAKS) {
    const diff = value(b) - value(a);
    if (diff !== 0) return diff;
  }
  return a.name.localeCompare(b.name);
}

/**
 * Put rows in table order and give each its shared Place (1, 2, 2, 4) and the
 * criterion that separates it from the row below. Shared by the Season table
 * and the Stakes Preview so a projected Place is computed by the same rule.
 */
export function rankPlayers<T extends RankableRow>(
  rows: readonly T[],
): Array<{ row: T; place: number; decidedBy: TieBreakKey | null }> {
  const ordered = [...rows].sort(compareStandings);
  let place = 0;
  return ordered.map((row, index) => {
    const above = ordered[index - 1];
    // Rows level on every criterion share the Place of the first of them.
    if (!above || firstDifference(above, row) !== null) place = index + 1;
    const below = ordered[index + 1];
    return { row, place, decidedBy: below ? firstDifference(row, below) : null };
  });
}

function finalizePlayer(
  standing: MutableStanding,
  rank: number,
  crewName: string | null,
  decidedBy: TieBreakKey | null,
): PlayerStanding {
  return {
    rank,
    name: standing.name,
    crewName,
    points: standing.points,
    played: standing.played,
    wins: standing.wins,
    draws: standing.draws,
    losses: standing.losses,
    goalsFor: standing.goalsFor,
    goalsAgainst: standing.goalsAgainst,
    goalDifference: standing.goalsFor - standing.goalsAgainst,
    decidedBy,
    goals: standing.goals,
    assists: standing.assists,
    mvp: standing.mvp,
    games: standing.games,
  };
}

function finalizeCrew(
  standing: MutableCrewStanding,
  rank: number,
  ruleVersion: string,
  expectedGames?: number | null,
): CrewStanding {
  // Rank on the Season total; break ties on all represented games.
  const { fullRounds, halfRounds } = crewScoringWindow(ruleVersion, expectedGames);
  const sorted = [...standing.gameScores].sort((a, b) => b.score - a.score);
  const counted = new Set(sorted.slice(0, fullRounds).map((entry) => entry.gameId));
  const scored = new Set(sorted.slice(0, fullRounds + halfRounds).map((entry) => entry.gameId));
  const points = crewPoints(standing.gameScores.map((entry) => entry.score), ruleVersion, expectedGames);
  const tieBreakTotal = standing.gameScores.reduce((sum, entry) => sum + entry.score, 0);
  return {
    rank,
    crewId: standing.crewId,
    name: standing.name,
    points,
    tieBreakTotal,
    roundsRepresented: standing.gameScores.length,
    roundsCounted: Math.min(fullRounds, standing.gameScores.length),
    gameScores: standing.gameScores.map((entry) => ({
      ...entry,
      counted: counted.has(entry.gameId),
      credit: counted.has(entry.gameId) ? 1 : scored.has(entry.gameId) ? CREW_HALF_WEIGHT : 0,
    })),
  };
}

function compareCrews(a: CrewStanding, b: CrewStanding): number {
  return b.points - a.points
    || b.tieBreakTotal - a.tieBreakTotal
    || a.name.localeCompare(b.name);
}

/**
 * Filter games to the ones that qualify for standings: played, non-friendly,
 * both scores valid non-negative integers, within the optional window, and
 * with two well-formed non-overlapping team lineups. Returned in chronological
 * order. Used for both scope selection and standings so they never disagree.
 */
export function filterLeaderboardGames(
  games: readonly LeaderboardGame[],
  options: LeaderboardOptions = {},
): LeaderboardGame[] {
  const startsAt = validDate(options.startsAt);
  const endsAt = validDate(options.endsAt);
  return [...games]
    .filter((game) => game.status === "played" && !game.isFriendly)
    .filter((game) => isValidScore(game.scoreOne) && isValidScore(game.scoreTwo))
    .filter((game) => {
      const dateTime = validDate(game.dateTime);
      return dateTime !== null && (startsAt === null || dateTime >= startsAt) && (endsAt === null || dateTime <= endsAt);
    })
    .filter((game) => normalizeTeamPlayers(game) !== null)
    .sort((a, b) => timeOf(a.dateTime) - timeOf(b.dateTime));
}

/**
 * Player standings are Rank Points (win 3, draw 1, loss 0) aggregated
 * from immutable match snapshots, for everyone who played a qualifying game
 * in the window — Season members and guests alike — plus members who have
 * not played yet, seeded at zero. Crew standings follow the Season's rule
 * version (see `crewScoringWindow`): each effective member scores from their
 * own side, a Crew's per-game score is the mean of its participating members,
 * and the Crew total counts its best Games under that rule. Only effective Crew members contribute to a
 * Crew; `members` carries that roster (and the seeded zero rows) — when it
 * is omitted no crews are produced.
 */
export function calculateLeaderboard(
  games: readonly LeaderboardGame[],
  members?: readonly SeasonMember[],
  options: LeaderboardOptions = {},
): LeaderboardResult {
  const scopedMembers = members ?? [];
  const memberByName = new Map<string, SeasonMember>();
  for (const member of scopedMembers) {
    const key = normalizeName(member.name);
    if (key && !memberByName.has(key)) memberByName.set(key, member);
  }

  const playerStandings = new Map<string, MutableStanding>();
  for (const member of scopedMembers) {
    const key = normalizeName(member.name);
    if (key && !playerStandings.has(key)) playerStandings.set(key, createStanding(member.name.trim()));
  }

  const crewStandings = new Map<string, MutableCrewStanding>();
  for (const member of scopedMembers) {
    if (!member.crewId || !member.crewName || crewStandings.has(member.crewId)) continue;
    crewStandings.set(member.crewId, { crewId: member.crewId, name: member.crewName.trim(), gameScores: [] });
  }

  const validGames = filterLeaderboardGames(games, options);
  let gamesCount = 0;
  for (const game of validGames) {
    const dateTime = timeOf(game.dateTime);
    const teamPlayers = normalizeTeamPlayers(game);
    if (!teamPlayers) continue;

    const scoreOne = game.scoreOne;
    const scoreTwo = game.scoreTwo;
    if (!isValidScore(scoreOne) || !isValidScore(scoreTwo)) continue;
    gamesCount += 1;
    // Each Crew's per-game score is the mean of its participating members'
    // own-side points (3/1/0), regardless of which side they played.
    const crewMemberPoints = new Map<string, number[]>();

    for (const [teamIndex, team] of teamPlayers.entries()) {
      const ownScore = teamIndex === 0 ? scoreOne : scoreTwo;
      const opponentScore = teamIndex === 0 ? scoreTwo : scoreOne;
      for (const [key, displayName] of team) {
        const member = memberByName.get(key);
        const standing = playerStandings.get(key) ?? createStanding(displayName);
        playerStandings.set(key, standing);
        addResult(
          standing,
          game,
          teamIndex === 0 ? 1 : 2,
          ownScore,
          opponentScore,
          options.gameStats?.get(game.id)?.get(key),
        );
        // Crews count effective members only: a guest, or a member past
        // withdrawal, still ranks as a player above but earns their Crew nothing.
        if (member && isMemberEligible(member, dateTime) && member.crewId && member.crewName && crewStandings.has(member.crewId)) {
          const points = crewMemberPoints.get(member.crewId) ?? [];
          points.push(rankPointsFor(ownScore, opponentScore));
          crewMemberPoints.set(member.crewId, points);
        }
      }
    }

    for (const [crewId, memberPoints] of crewMemberPoints) {
      if (memberPoints.length === 0) continue;
      const mean = memberPoints.reduce((sum, value) => sum + value, 0) / memberPoints.length;
      crewStandings.get(crewId)?.gameScores.push({ gameId: game.id, score: mean, counted: false, credit: 0 });
    }
  }

  const crewNameByRow = new Map<MutableStanding, string | null>();
  for (const [key, standing] of playerStandings) crewNameByRow.set(standing, memberByName.get(key)?.crewName ?? null);
  const players = rankPlayers([...playerStandings.values()]).map(({ row, place, decidedBy }) =>
    finalizePlayer(row, place, crewNameByRow.get(row) ?? null, decidedBy),
  );
  const crews = [...crewStandings.values()]
    .filter((standing) => standing.gameScores.length > 0)
    .map((standing) => finalizeCrew(standing, 0, options.ruleVersion ?? DEFAULT_RULE_VERSION, options.expectedGames))
    .sort(compareCrews);
  crews.forEach((crew, index) => { crew.rank = index + 1; });

  return { gamesCount, players, crews };
}
