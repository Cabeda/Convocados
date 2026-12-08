/**
 * Pure Season Rank functions — no database dependency.
 *
 * Rank Points (RP) are the player's Season points: a win is 3, a draw 1 and a
 * loss 0, counted over the Season's qualifying games from zero. Skill Rating
 * never feeds Season Rank. Tier cut-offs are fixed shares of the most RP the
 * Season can award. See ADR 0058.
 */

import type { RecurrenceRule } from "./recurrence";

export const TIER_NAMES = ["Bronze", "Silver", "Gold", "Platinum", "Diamond", "Master"] as const;

/** Presentation colours per tier (index-aligned with TIER_NAMES). */
export const TIER_COLORS = ["#8c6a4a", "#8892a0", "#c9a227", "#3fa8a0", "#5b8def", "#9b6bff"];

/** Rank Points a result pays. */
export const RP_WIN = 3;
export const RP_DRAW = 1;
export const RP_LOSS = 0;

/** Share of a Season's maximum RP at which each Tier starts (index-aligned with TIER_NAMES). */
export const TIER_SHARES: readonly number[] = [0, 0.1, 0.2, 0.32, 0.45, 0.6];

/** A Season is never planned for fewer games than this. */
export const MIN_EXPECTED_GAMES = 4;

/** Expected games for an Event that does not recur. */
export const DEFAULT_EXPECTED_GAMES = 8;

/** Rank Points one result pays: 3 / 1 / 0. */
export function rankPointsFor(ownScore: number, opponentScore: number): 3 | 1 | 0 {
  if (ownScore > opponentScore) return RP_WIN;
  if (ownScore === opponentScore) return RP_DRAW;
  return RP_LOSS;
}

const DAY_MS = 86_400_000;
const DAYS_PER_MONTH = 30.4375;
const DAYS_PER_YEAR = 365.25;

function utcDayNumber(date: Date): number {
  return Math.floor(date.getTime() / DAY_MS);
}

export interface ExpectedSeasonGamesInput {
  /** The Event's recurrence rule, or null when it does not recur. */
  rule: RecurrenceRule | null;
  /** First instant of the Season's day-granular window (`seasonWindowByDay`). */
  windowStart: Date;
  /** Last instant of the Season's day-granular window. */
  windowEnd: Date;
}

/**
 * How many games a Season is expected to hold: the Event's recurrence rule over
 * the Season window, never fewer than 4, and 8 when the Event does not recur.
 *
 * It is a rate times the window length, not an enumeration of occurrences:
 * `Event.dateTime` is the current occurrence, not the series start.
 */
export function expectedSeasonGames({ rule, windowStart, windowEnd }: ExpectedSeasonGamesInput): number {
  if (!rule) return DEFAULT_EXPECTED_GAMES;
  const windowDays = Math.max(1, utcDayNumber(windowEnd) - utcDayNumber(windowStart) + 1);
  const interval = Math.max(1, rule.interval || 1);
  let perDay: number;
  switch (rule.freq) {
    case "daily":
      perDay = 1 / interval;
      break;
    case "weekly": {
      const weekdays = rule.byDay ? rule.byDay.split(",").filter((d) => d.trim()).length : 0;
      perDay = Math.max(1, weekdays) / (7 * interval);
      break;
    }
    case "monthly":
      perDay = 1 / (DAYS_PER_MONTH * interval);
      break;
    case "yearly":
      perDay = 1 / (DAYS_PER_YEAR * interval);
      break;
    default:
      return DEFAULT_EXPECTED_GAMES;
  }
  return Math.max(MIN_EXPECTED_GAMES, Math.round(windowDays * perDay));
}

/** The most RP a Season of `expectedGames` games can award one player. */
export function maxSeasonPoints(expectedGames: number): number {
  return RP_WIN * expectedGames;
}

/**
 * Tier cut-offs for a Season: `TIER_SHARES` of the maximum RP, rounded, and
 * forced strictly increasing so a tiny Season never collapses two bands into one.
 * Six values, the first always 0.
 */
export function scaledTierEdges(expectedGames: number): number[] {
  const max = maxSeasonPoints(expectedGames);
  const edges: number[] = [];
  for (const [i, share] of TIER_SHARES.entries()) {
    const edge = Math.round(share * max);
    edges.push(i === 0 ? 0 : Math.max(edge, edges[i - 1] + 1));
  }
  return edges;
}

/** Tier index for RP: the last band whose edge is <= RP. */
export function tierOf(rp: number, edges: number[]): number {
  let band = 0;
  for (let i = 0; i < edges.length; i++) if (rp >= edges[i]) band = i;
  return band;
}

/**
 * Where RP sits inside its tier band, for the progress-to-next bar. At the top
 * tier `nextTier`/`toNext` are null and `pct` is 100.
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
