/**
 * Stakes Preview — pure projection of an unplayed Game's Season outcome.
 * See ADR 0050, ADR 0058 and the "Stakes Preview" glossary entry.
 *
 * No database dependency: the server assembles the inputs (the Season table and
 * Crew standings) and this module derives, for each of the three side results,
 * every lineup player's Season Contribution, each Crew's resulting Crew Round
 * Score, and the movement in the Season table and the Crew standings. A result
 * pays exactly 3, 1 or 0 RP, so every scenario is exact.
 */

import { crewPoints, rankPlayers } from "./leaderboard";
import { tierOf } from "./seasonRank";

export type MatchOutcome = "teamOne" | "draw" | "teamTwo";
export type Side = "teamOne" | "teamTwo";

/** The three side results, always projected in this order. */
export const OUTCOMES: readonly MatchOutcome[] = ["teamOne", "draw", "teamTwo"];

/** One Season member's current row in the player table. */
export interface StakesPlayerInput {
  name: string;
  /** Current RP (Season points). */
  rp: number;
  /** Games played this Season. */
  played: number;
  wins: number;
  /** TEAM goals while the player was on the pitch. */
  goalsFor: number;
  goalsAgainst: number;
  crewId: string | null;
  crewName: string | null;
}

export interface StakesCrewInput {
  crewId: string;
  name: string;
  /** Raw per-round scores represented so far (may be fractional means). */
  scores: number[];
}

export interface StakesSideInput {
  players: string[];
}

export interface StakesInput {
  teamOne: StakesSideInput;
  teamTwo: StakesSideInput;
  players: StakesPlayerInput[];
  crews: StakesCrewInput[];
  /** The Season's Tier cut-offs (frozen with its expected games). */
  edges: number[];
  /** Season rule version; decides how a Crew's Games beyond the full-weight window count. */
  ruleVersion?: string;
  /** Games the Season is expected to hold; "season-v3" scales its Crew window to this count. */
  expectedGames?: number | null;
}

export interface PlayerProjection {
  name: string;
  side: Side;
  crewId: string | null;
  crewName: string | null;
  /** Season Contribution: 3 (win), 1 (draw), 0 (loss). */
  contribution: number;
  /** RP this result pays: exactly 3, 1 or 0. */
  rpDelta: number;
  /** RP now. */
  rankBefore: number;
  /** RP after the result: `rankBefore + rpDelta`. */
  rankAfter: number;
  tierBefore: number;
  tierAfter: number;
  /** Always false: RP is exact from the first game. Kept for old clients. */
  provisional: false;
  /** Same value as `placeBefore`; kept for old clients. */
  positionBefore: number;
  /** Same value as `placeAfter`; kept for old clients. */
  positionAfter: number;
  /** Shared Place in the Season table now. */
  placeBefore: number;
  /**
   * Shared Place after the result, assuming the narrowest scoreline (1-0 win,
   * 0-0 draw, 0-1 loss): the real score may still move a player between rows
   * level on RP and games played.
   */
  placeAfter: number;
  /** Places climbed in the Season table (positive = up). */
  passed: number;
}

export interface CrewProjection {
  crewId: string;
  name: string;
  /** Displayed round score, rounded half-up to whole points. */
  roundScore: number;
  membersInLineup: number;
  positionBefore: number;
  positionAfter: number;
  /** Places climbed in the standings (positive = up). */
  passed: number;
}

export interface StakesScenario {
  outcome: MatchOutcome;
  players: PlayerProjection[];
  crews: CrewProjection[];
}

/** One lineup player's Crew association, present even with no scenarios left. */
export interface StakesLineupPlayer {
  name: string;
  side: Side;
  crewId: string | null;
  crewName: string | null;
  /** A Season participant (has Rank; may be a free agent with no Crew). */
  participant: boolean;
}

/** Everything the client needs to render the Stakes Preview surfaces. */
export interface StakesPreviewData {
  seasonId: string;
  seasonName: string;
  rankEnabled: boolean;
  roundAvailable: boolean;
  roundsCounted: number;
  /** The viewer's lineup name; per-player Rank movement is theirs alone. */
  viewerName: string;
  lineup: StakesLineupPlayer[];
  /** Empty when the Season has no available round left. */
  scenarios: StakesScenario[];
}

/** Crew per lineup player name (null = free agent / not a Season participant). */
export function crewMapFromLineup(
  lineup: readonly StakesLineupPlayer[],
): Record<string, { crewId: string; crewName: string } | null> {
  const map: Record<string, { crewId: string; crewName: string } | null> = {};
  for (const p of lineup) {
    if (!p.participant) continue; // not a Season participant — no chip at all
    map[p.name] = p.crewId && p.crewName ? { crewId: p.crewId, crewName: p.crewName } : null;
  }
  return map;
}

/**
 * Season Contribution per player for the given lineups and outcome. Depends only
 * on which side a player is on, so the client can derive it live while dragging
 * without the hidden Skill Rating.
 */
export function liveContribution(
  teamOne: readonly string[],
  teamTwo: readonly string[],
  outcome: MatchOutcome,
): Record<string, number> {
  const map: Record<string, number> = {};
  for (const name of teamOne) map[name] = contributionFor("teamOne", outcome);
  for (const name of teamTwo) map[name] = contributionFor("teamTwo", outcome);
  return map;
}

/**
 * The lineup players whose Season Contribution makes up a Crew's projected round
 * score, in lineup order. A guest (not a participant), a withdrawn member or a
 * free agent carries no Crew id in the scenario, so their name never appears
 * here — and the projected score and place are exactly what `projectStakes`
 * computed from these same rows.
 */
export function countedMembers(scenario: StakesScenario, crewId: string): string[] {
  return scenario.players.filter((p) => p.crewId === crewId).map((p) => p.name);
}

/** The roster names behind each Crew's live score, from the same roster and Crew map. */
export function liveCrewMembers(
  roster: ReadonlyArray<{ name: string; side: Side }>,
  crewByPlayer: Record<string, { crewId: string; crewName: string } | null>,
): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const { name } of roster) {
    const crew = crewByPlayer[name];
    if (!crew) continue;
    (map[crew.crewId] ??= []).push(name);
  }
  return map;
}

/** A Crew's round score (mean of its lineup members) over the given roster. */
export function liveCrewRoundScore(
  roster: ReadonlyArray<{ name: string; side: Side }>,
  crewByPlayer: Record<string, { crewId: string; crewName: string } | null>,
  contributionByPlayer: Record<string, number>,
): Record<string, number> {
  const map: Record<string, number> = {};
  for (const [crewId, names] of Object.entries(liveCrewMembers(roster, crewByPlayer))) {
    const points = names.map((name) => contributionByPlayer[name] ?? 0);
    map[crewId] = points.reduce((sum, value) => sum + value, 0) / points.length;
  }
  return map;
}

/** Round tournament points to whole numbers, half-up. */
export function roundPoints(value: number): number {
  return Math.round(value);
}

/** Season Contribution for a player on `side` under a scenario outcome. */
export function contributionFor(side: Side, outcome: MatchOutcome): number {
  if (outcome === "draw") return 1;
  return outcome === side ? 3 : 0;
}

function total(scores: readonly number[]): number {
  return scores.reduce((sum, value) => sum + value, 0);
}

/** RP, games, wins and TEAM goals a player has after a result, on the narrowest scoreline. */
function afterResult(p: StakesPlayerInput, contribution: number): StakesPlayerInput {
  const won = contribution === 3;
  const lost = contribution === 0;
  return {
    ...p,
    rp: p.rp + contribution,
    played: p.played + 1,
    wins: p.wins + (won ? 1 : 0),
    goalsFor: p.goalsFor + (won ? 1 : 0),
    goalsAgainst: p.goalsAgainst + (lost ? 1 : 0),
  };
}

/** Shared Places of the player table, by name. */
function playerPlaces(rows: StakesPlayerInput[]): Map<string, number> {
  const rankable = rows.map((r) => ({ ...r, points: r.rp }));
  return new Map(rankPlayers(rankable).map(({ row, place }) => [row.name, place]));
}

/** 1-based standings positions, Season total first, then all-games total, then name. */
function crewPositions(
  rows: Array<{ crewId: string; name: string; scores: number[] }>,
  ruleVersion?: string,
  expectedGames?: number | null,
): Map<string, number> {
  const sorted = [...rows].sort(
    (a, b) =>
      crewPoints(b.scores, ruleVersion, expectedGames) - crewPoints(a.scores, ruleVersion, expectedGames) ||
      total(b.scores) - total(a.scores) ||
      a.name.localeCompare(b.name),
  );
  return new Map(sorted.map((row, index) => [row.crewId, index + 1]));
}

/** Project the Season outcome of an unplayed Game for all three side results. */
export function projectStakes(input: StakesInput): StakesScenario[] {
  const byName = new Map(input.players.map((p) => [p.name, p]));

  const placeBefore = playerPlaces(input.players);
  const crewPositionBefore = crewPositions(
    input.crews.map((c) => ({ crewId: c.crewId, name: c.name, scores: c.scores })),
    input.ruleVersion,
    input.expectedGames,
  );

  const lineup: Array<[Side, string[]]> = [
    ["teamOne", input.teamOne.players],
    ["teamTwo", input.teamTwo.players],
  ];

  return OUTCOMES.map((outcome) => {
    const rows = lineup.flatMap(([side, names]) =>
      names.flatMap((name) => {
        const p = byName.get(name);
        if (!p) return []; // lineup guest — not a Season participant
        const contribution = contributionFor(side, outcome);
        return [{ p, side, contribution, after: afterResult(p, contribution) }];
      }),
    );

    const placeAfter = playerPlaces(
      input.players.map((p) => rows.find((r) => r.p.name === p.name)?.after ?? p),
    );

    const players: PlayerProjection[] = rows.map((r) => {
      const before = placeBefore.get(r.p.name) ?? 0;
      const after = placeAfter.get(r.p.name) ?? 0;
      return {
        name: r.p.name,
        side: r.side,
        crewId: r.p.crewId,
        crewName: r.p.crewName,
        contribution: r.contribution,
        rpDelta: r.contribution,
        rankBefore: r.p.rp,
        rankAfter: r.after.rp,
        tierBefore: tierOf(r.p.rp, input.edges),
        tierAfter: tierOf(r.after.rp, input.edges),
        provisional: false,
        positionBefore: before,
        positionAfter: after,
        placeBefore: before,
        placeAfter: after,
        passed: before - after,
      };
    });

    const crewRoundContributions = new Map<string, number[]>();
    for (const r of rows) {
      if (!r.p.crewId) continue;
      const list = crewRoundContributions.get(r.p.crewId) ?? [];
      list.push(r.contribution);
      crewRoundContributions.set(r.p.crewId, list);
    }
    const roundScoreOf = (crewId: string): number => {
      const list = crewRoundContributions.get(crewId) ?? [];
      return list.length ? total(list) / list.length : 0;
    };

    const crewPositionAfter = crewPositions(
      input.crews.map((c) => ({
        crewId: c.crewId,
        name: c.name,
        scores: [...c.scores, roundScoreOf(c.crewId)],
      })),
      input.ruleVersion,
      input.expectedGames,
    );

    const crews: CrewProjection[] = input.crews.map((c) => {
      const before = crewPositionBefore.get(c.crewId) ?? 0;
      const after = crewPositionAfter.get(c.crewId) ?? 0;
      return {
        crewId: c.crewId,
        name: c.name,
        roundScore: roundPoints(roundScoreOf(c.crewId)),
        membersInLineup: (crewRoundContributions.get(c.crewId) ?? []).length,
        positionBefore: before,
        positionAfter: after,
        passed: before - after,
      };
    });

    return { outcome, players, crews };
  });
}
