/**
 * Pure Season Rank functions — no database dependency.
 * A visible, 0-based seasonal ladder layered on top of the lifetime Skill
 * Rating (see src/lib/elo.ts). See ADR 0031 and docs/rank-ladder-spec.md.
 */

import { expectedScore } from "./elo";

export const TIER_NAMES = ["Bronze", "Silver", "Gold", "Platinum", "Diamond", "Master"] as const;

/** Presentation colours per tier (index-aligned with TIER_NAMES). */
export const TIER_COLORS = ["#8c6a4a", "#8892a0", "#c9a227", "#3fa8a0", "#5b8def", "#9b6bff"];

/**
 * Rank Point scale. The whole ladder — seeds, payouts and the derived tier
 * edges — is denominated in Rank Points (RP). ×10 is a pure denomination
 * change: every ratio is identical, but a win reads as a number worth chasing
 * instead of "+1".
 */
export const RANK_POINT_SCALE = 10;

/**
 * Upper bound on the expected score used to price a Season Rank game.
 * Without it a heavy favourite's win prices at ~0 and rounds away to nothing
 * (`K·(1−E) < 0.5`). Clamping to [1−cap, cap] guarantees a win always pays
 * `K·(1−cap)` while leaving the shape of the curve — and therefore even games
 * — untouched.
 */
export const EXPECTED_CLAMP = 0.9;

/** Bound an expected score into [1−cap, cap] so a win can never pay nothing. */
export function clampExpected(expected: number, cap: number = EXPECTED_CLAMP): number {
  return Math.min(Math.max(expected, 1 - cap), cap);
}

/**
 * Provisional window for unseeded players: clamp(round(0.25N), 3, 10) games.
 * `N` is the season's expected game count.
 */
export function provisionalGames(N: number): number {
  return Math.min(10, Math.max(3, Math.round(0.25 * N)));
}

export interface KRankOptions {
  /** Whether the player has a prior Season (seeded from Skill Rating). */
  seeded: boolean;
  /** Provisional window for unseeded players. */
  provisionalWindow: number;
}

/**
 * K-factor for the Rank layer. Seeded players always move at 32; unseeded
 * players move at 64 until their provisional window ends, then 32.
 */
export function kRank(seasonGames: number, { seeded, provisionalWindow }: KRankOptions): number {
  return !seeded && seasonGames < provisionalWindow ? 64 : 32;
}

/** Minimum Season games before a Tier is shown (and before a Rank shapes the tier edges). */
export const PROVISIONAL_MIN = 3;

/**
 * Narrowest tier band: one even-game win (`32 · 0.5 · SCALE`). Keeps a bunched
 * ladder — early Season, everyone near 0 — from collapsing every edge to 0.
 */
export const MIN_TIER_STEP = 160;

/**
 * Legacy skill-above-anchor seed, kept only for the docs lesson that shows why
 * it was dropped. Seasons now start every player at 0 (see computeSeasonRank).
 */
export function seedRank(skill: number, anchor: number): number {
  return Math.round(Math.max(0, skill - anchor) * RANK_POINT_SCALE);
}

/**
 * Apply a delta to the hidden Rank, whole and floored at 0. A Rank in hidden
 * debt made a win or draw invisible (the display stayed at 0); with the floor
 * every result that pays shows on the ladder.
 */
export function applyGame(R: number, delta: number): number {
  return Math.max(0, Math.round(R + delta));
}

/** Displayed Rank: rounded, floored at 0. */
export function displayRank(R: number): number {
  return Math.max(0, Math.round(R));
}

/**
 * Per-game Rank delta in Rank Points: the player's TEAM average Skill Rating
 * against the opponents' average (never Season Rank). Pricing a player's own
 * skill against a team average told a strong player on a balanced side they
 * were a heavy favourite, so a winning record could lose Rank. `outcome` is 1
 * (win), 0.5 (draw), or 0 (loss). Expected score is clamped so a win always
 * pays at least `K·(1−cap)` RP.
 */
export function rankDelta(
  teamAvgSkill: number,
  opponentAvgSkill: number,
  outcome: number,
  options: KRankOptions & { seasonGames: number },
): number {
  const k = kRank(options.seasonGames, options);
  const expected = clampExpected(expectedScore(teamAvgSkill, opponentAvgSkill));
  return Math.round(k * (outcome - expected) * RANK_POINT_SCALE);
}

/** Tier index for a displayed Rank: the last band whose edge is <= R. */
export function tierOf(R: number, edges: number[]): number {
  let band = 0;
  for (let i = 0; i < edges.length; i++) if (R >= edges[i]) band = i;
  return band;
}

/**
 * Where a displayed Rank sits inside its tier band, for the progress-to-next
 * bar. At the top tier `nextTier`/`toNext` are null and `pct` is 100.
 */
export function tierProgress(
  display: number,
  tier: number,
  edges: number[],
): { pct: number; toNext: number | null; nextTier: number | null } {
  const lo = edges[tier] ?? 0;
  const hi = edges[tier + 1];
  if (hi === undefined) return { pct: 100, toNext: null, nextTier: null };
  const span = hi - lo;
  const pct = span > 0 ? Math.min(100, Math.max(0, Math.round(((display - lo) / span) * 100))) : 0;
  return { pct, toNext: Math.max(0, hi - display), nextTier: tier + 1 };
}

/**
 * Percentile-derived (equal-count) tier edges from a Season's established
 * Ranks. Returns `tiers` values, the first always 0, each at least
 * `MIN_TIER_STEP` above the last.
 */
export function tierEdges(ranks: number[], tiers = 6): number[] {
  const sorted = [...ranks].sort((a, b) => a - b);
  const q = (p: number) =>
    sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];
  const edges = [0];
  for (let i = 1; i < tiers; i++) edges.push(Math.max(q(i / tiers), edges[i - 1] + MIN_TIER_STEP));
  return edges;
}

export interface RankGame {
  teamOne: string[];
  teamTwo: string[];
  scoreOne: number;
  scoreTwo: number;
}

export interface PlayerRank {
  name: string;
  /** Hidden Rank, floored at 0. */
  hidden: number;
  /** Displayed Rank: rounded, floored at 0. */
  display: number;
  /** Tier index into TIER_NAMES. */
  tier: number;
  gamesThisSeason: number;
  deltas: number[];
}

export interface SeasonRankInput {
  games: RankGame[];
  /** Lifetime Skill Rating per player (via getLifetimeSkill). */
  skill: Record<string, number>;
  /** Whether each player has a prior Season (false -> provisional fast K). */
  seeded: Record<string, boolean>;
  provisionalWindow: number;
  /** Tier edges; derived from this Season's established Ranks when omitted. */
  edges?: number[];
}

/**
 * Replay one Season: every player starts at 0, every game in order adds its
 * payout, then display Rank and tier are resolved. Lifetime skill only prices
 * each game; it never pre-loads the ladder. Pure and deterministic.
 * Participants missing from `skill` default to 1000.
 */
export function computeSeasonRank(input: SeasonRankInput): Map<string, PlayerRank> {
  const { games, skill, seeded, provisionalWindow } = input;
  const state = new Map<string, PlayerRank>();

  const ensure = (name: string): PlayerRank => {
    let s = state.get(name);
    if (!s) {
      s = { name, hidden: 0, display: 0, tier: 0, gamesThisSeason: 0, deltas: [] };
      state.set(name, s);
    }
    return s;
  };

  for (const name of Object.keys(skill)) ensure(name);

  const skillOf = (n: string) => skill[n] ?? 1000;
  const avg = (names: string[]) => names.reduce((sum, n) => sum + skillOf(n), 0) / names.length;

  for (const g of games) {
    const outcome = g.scoreOne > g.scoreTwo ? 1 : g.scoreOne < g.scoreTwo ? 0 : 0.5;
    const avgOne = avg(g.teamOne);
    const avgTwo = avg(g.teamTwo);

    const apply = (names: string[], teamAvg: number, oppAvg: number, out: number) => {
      for (const n of names) {
        const p = ensure(n);
        const payout = rankDelta(teamAvg, oppAvg, out, {
          seasonGames: p.gamesThisSeason,
          seeded: seeded[n] ?? false,
          provisionalWindow,
        });
        const next = applyGame(p.hidden, payout);
        // Record what the ladder actually moved, so before + delta = after.
        p.deltas.push(next - p.hidden);
        p.hidden = next;
        p.gamesThisSeason += 1;
      }
    };

    apply(g.teamOne, avgOne, avgTwo, outcome);
    apply(g.teamTwo, avgTwo, avgOne, 1 - outcome);
  }

  for (const s of state.values()) s.display = displayRank(s.hidden);
  const edges = input.edges ?? seasonTierEdges(state.values());
  for (const s of state.values()) s.tier = tierOf(s.display, edges);
  return state;
}

/** Tier edges for a replayed Season, from the players past the provisional window. */
export function seasonTierEdges(players: Iterable<Pick<PlayerRank, "display" | "gamesThisSeason">>): number[] {
  const established = [...players].filter((p) => p.gamesThisSeason >= PROVISIONAL_MIN).map((p) => p.display);
  return tierEdges(established, TIER_NAMES.length);
}
