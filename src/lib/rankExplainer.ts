/**
 * Pure helpers shared by the post-game Rank reveal and the per-event Rank
 * explainer page. No server imports — safe to use from client components and
 * to unit-test in the node project.
 *
 * Rank Points are the Season's points (ADR 0058): a win pays 3, a draw 1, a
 * loss 0. Everything here is plain data (numbers, names and i18n KEYS); the
 * components render the words.
 */

import type { TieBreakKey } from "./leaderboard";
import { RP_DRAW, RP_LOSS, RP_WIN, TIER_NAMES, TIER_SHARES, maxSeasonPoints } from "./seasonRank";

export type RankOutcome = 1 | 0.5 | 0;

/** Win/draw/loss from the posted score, from team one's point of view. */
export function outcomeFromScore(scoreOne: number | null, scoreTwo: number | null): RankOutcome {
  if (scoreOne === null || scoreTwo === null) return 0.5;
  if (scoreOne > scoreTwo) return 1;
  if (scoreOne < scoreTwo) return 0;
  return 0.5;
}

/** Win/draw/loss from one side's point of view (`side` 1 = team one, 2 = team two). */
export function outcomeForSide(scoreOne: number | null, scoreTwo: number | null, side: 1 | 2): RankOutcome {
  const teamOne = outcomeFromScore(scoreOne, scoreTwo);
  if (side === 1 || teamOne === 0.5) return teamOne;
  return teamOne === 1 ? 0 : 1;
}

/** The Rank Points an outcome pays: 3, 1 or 0. */
export function rankPointsForOutcome(outcome: RankOutcome): 3 | 1 | 0 {
  return outcome === 1 ? RP_WIN : outcome === 0.5 ? RP_DRAW : RP_LOSS;
}

/**
 * The viewer's Season Rank movement for one Game, as returned by
 * `postGameStatus.seasonRank`. Structurally a subset of the server's
 * `ViewerGameRank` so client components need not import a server module.
 */
export interface SeasonRankMovement {
  seasonId: string;
  seasonName: string;
  counted: boolean;
  /** RP this game paid: 3, 1 or 0. */
  delta: number;
  /** RP without this game. */
  before: number;
  /** RP with this game. */
  after: number;
  tierBefore: number;
  tierAfter: number;
  /** Always false (RP is exact from the first game). */
  provisional: false;
  gamesThisSeason: number;
  /** The Season's Tier cut-offs. */
  edges: number[];
  /** The viewer's shared Place with this game. */
  place: number;
  /** The viewer's Place without this game, or null when not in that table. */
  placeBefore: number | null;
}

/**
 * The viewer's Crew standing inside a Season. `pointsDelta` is what the Game
 * being revealed paid the Crew; it stays null while that Game has not counted
 * yet (no score), so the UI never invents a payout. Place movement is shown by
 * `place` itself — a Crew can gain points without climbing.
 */
export interface ViewerCrewStanding {
  crewId: string;
  name: string;
  /** 1-based place among the Season's Crews. */
  place: number;
  placeCount: number;
  points: number;
  /** Points this Game paid the Crew. Null while this Game is not counted. */
  pointsDelta: number | null;
}

/**
 * The viewer's CURRENT Season Rank, as of the Games already counted —
 * independent of whether the Game being wrapped up has a score yet. Delivered
 * alongside `seasonRank` so the post-game card can show a Rank before the score
 * lands instead of an empty section.
 */
export interface SeasonRankStanding {
  seasonId: string;
  seasonName: string;
  /** The viewer's RP. */
  rank: number;
  /** The viewer's shared Place in the Season table. */
  place: number;
  tier: number;
  /** Always false (RP is exact from the first game). */
  provisional: false;
  gamesThisSeason: number;
  edges: number[];
  crew: ViewerCrewStanding | null;
}

/**
 * The delight moment (#2381): this Game counted, and it lifted the viewer —
 * a tier-up, or an overtake in the table (a better shared Place than without
 * this Game). The growth prompt rides on this moment in the recap. A Place
 * of 0 (a server that predates Places) never counts as an overtake.
 */
export function isDelightfulRankMovement(
  move: Pick<SeasonRankMovement, "counted" | "tierBefore" | "tierAfter" | "place" | "placeBefore"> | null | undefined,
): boolean {
  if (!move?.counted) return false;
  if (move.tierAfter > move.tierBefore) return true;
  return move.placeBefore !== null && move.place >= 1 && move.place < move.placeBefore;
}

export interface RankExplainerHrefParams {
  seasonId?: string | null;
  /** The viewer's RP after the game. Sent as `rank`; `after` is accepted too. */
  rank?: number | null;
  /** RP the game paid: 3, 1 or 0. */
  delta?: number | null;
  outcome?: RankOutcome | null;
  /** The viewer's Place after the game. */
  place?: number | null;
}

/**
 * The per-event explainer URL, pre-filled with this game's numbers so a shared
 * link reproduces the exact calculation.
 */
export function buildRankExplainerHref(eventId: string, params: RankExplainerHrefParams): string {
  const search = new URLSearchParams();
  if (params.seasonId) search.set("seasonId", params.seasonId);
  if (params.rank !== null && params.rank !== undefined) search.set("rank", String(Math.round(params.rank)));
  if (params.delta !== null && params.delta !== undefined) search.set("delta", String(params.delta));
  if (params.outcome !== null && params.outcome !== undefined) search.set("outcome", String(params.outcome));
  if (params.place !== null && params.place !== undefined) search.set("place", String(Math.round(params.place)));
  const query = search.toString();
  return `/events/${eventId}/rank-explainer${query ? `?${query}` : ""}`;
}

// ─── The explainer's content, as plain data ─────────────────────────────────

/** What each result pays, in the order the explainer lists them. */
export const RANK_POINT_SCHEDULE: ReadonlyArray<{ outcome: RankOutcome; rp: 3 | 1 | 0 }> = [
  { outcome: 1, rp: RP_WIN },
  { outcome: 0.5, rp: RP_DRAW },
  { outcome: 0, rp: RP_LOSS },
];

/** The ranking criteria in the order they are applied. */
export const TIE_BREAK_ORDER: readonly TieBreakKey[] = ["rp", "games", "goalDifference", "goalsFor", "wins"];

/**
 * i18n keys for each ranking criterion, one per surface: the short column
 * label, a one-line rule, and the "decided by" sentence for a row. The web and
 * Android lanes add the strings under these names.
 */
export const TIE_BREAK_KEYS: Readonly<Record<TieBreakKey, { label: string; rule: string; decidedBy: string }>> = {
  rp: { label: "rankTieBreakRpLabel", rule: "rankTieBreakRpRule", decidedBy: "rankDecidedByRp" },
  games: { label: "rankTieBreakGamesLabel", rule: "rankTieBreakGamesRule", decidedBy: "rankDecidedByGames" },
  goalDifference: {
    label: "rankTieBreakGoalDifferenceLabel",
    rule: "rankTieBreakGoalDifferenceRule",
    decidedBy: "rankDecidedByGoalDifference",
  },
  goalsFor: { label: "rankTieBreakGoalsForLabel", rule: "rankTieBreakGoalsForRule", decidedBy: "rankDecidedByGoalsFor" },
  wins: { label: "rankTieBreakWinsLabel", rule: "rankTieBreakWinsRule", decidedBy: "rankDecidedByWins" },
};

/** One Tier band of a Season: the RP it starts at, and where the next one begins. */
export interface TierBand {
  tier: number;
  name: string;
  /** First RP in the band. */
  from: number;
  /** First RP of the next band; null for the top band. */
  to: number | null;
  /** The share of the Season's maximum RP the band starts at (0 to 0.6). */
  share: number;
}

/** The Season's own Tier bands, from its (scaled, frozen) cut-offs. */
export function tierBands(edges: readonly number[]): TierBand[] {
  return edges.map((from, tier) => ({
    tier,
    name: TIER_NAMES[tier] ?? "",
    from,
    to: edges[tier + 1] ?? null,
    share: TIER_SHARES[tier] ?? 0,
  }));
}

/** How the Season's cut-offs come about, for the explainer's scale section. */
export interface SeasonScale {
  expectedGames: number;
  /** 3 x expected games: the most RP a Season can award. */
  maxPoints: number;
  bands: TierBand[];
}

export function describeSeasonScale(expectedGames: number, edges: readonly number[]): SeasonScale {
  return { expectedGames, maxPoints: maxSeasonPoints(expectedGames), bands: tierBands(edges) };
}
