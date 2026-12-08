import { describe, it, expect } from "vitest";
import {
  TIER_NAMES,
  TIER_COLORS,
  TIER_SHARES,
  RP_WIN,
  RP_DRAW,
  RP_LOSS,
  MIN_EXPECTED_GAMES,
  DEFAULT_EXPECTED_GAMES,
  rankPointsFor,
  expectedSeasonGames,
  scaledTierEdges,
  maxSeasonPoints,
  tierOf,
  tierProgress,
} from "~/lib/seasonRank";
import type { RecurrenceRule } from "~/lib/recurrence";

const EDGES = [0, 50, 100, 150, 200, 250];

function days(from: string, to: string) {
  return { windowStart: new Date(`${from}T00:00:00Z`), windowEnd: new Date(`${to}T23:59:59.999Z`) };
}

describe("seasonRank — Rank Points are Season points (ADR 0058)", () => {
  it("exposes the six tier names and colours", () => {
    expect(TIER_NAMES).toEqual(["Bronze", "Silver", "Gold", "Platinum", "Diamond", "Master"]);
    expect(TIER_COLORS).toHaveLength(TIER_NAMES.length);
  });

  describe("rankPointsFor", () => {
    it("pays 3 for a win, 1 for a draw, 0 for a loss", () => {
      expect(RP_WIN).toBe(3);
      expect(RP_DRAW).toBe(1);
      expect(RP_LOSS).toBe(0);
      expect(rankPointsFor(2, 1)).toBe(3);
      expect(rankPointsFor(2, 2)).toBe(1);
      expect(rankPointsFor(0, 0)).toBe(1);
      expect(rankPointsFor(1, 2)).toBe(0);
    });
  });

  describe("expectedSeasonGames", () => {
    it("falls back to 8 when the Event has no recurrence rule", () => {
      expect(DEFAULT_EXPECTED_GAMES).toBe(8);
      expect(expectedSeasonGames({ rule: null, ...days("2026-01-01", "2026-12-31") })).toBe(8);
    });

    it("counts a weekly Event once a week over the inclusive day window", () => {
      const weekly: RecurrenceRule = { freq: "weekly", interval: 1, byDay: "TU" };
      // 28 inclusive days = 4 weeks
      expect(expectedSeasonGames({ rule: weekly, ...days("2026-03-01", "2026-03-28") })).toBe(4);
      // a year of weekly games
      expect(expectedSeasonGames({ rule: weekly, ...days("2026-01-01", "2026-12-31") })).toBe(52);
    });

    it("scales a weekly rule by the number of weekdays and the interval", () => {
      const twice: RecurrenceRule = { freq: "weekly", interval: 1, byDay: "MO,TH" };
      expect(expectedSeasonGames({ rule: twice, ...days("2026-03-01", "2026-03-28") })).toBe(8);
      const fortnight: RecurrenceRule = { freq: "weekly", interval: 2, byDay: "MO" };
      expect(expectedSeasonGames({ rule: fortnight, ...days("2026-01-01", "2026-12-31") })).toBe(26);
    });

    it("treats a weekly rule with no weekday as one game a week", () => {
      expect(expectedSeasonGames({ rule: { freq: "weekly", interval: 1 }, ...days("2026-03-01", "2026-03-28") })).toBe(4);
    });

    it("handles daily, monthly and yearly rules", () => {
      expect(expectedSeasonGames({ rule: { freq: "daily", interval: 1 }, ...days("2026-03-01", "2026-03-10") })).toBe(10);
      expect(expectedSeasonGames({ rule: { freq: "daily", interval: 2 }, ...days("2026-03-01", "2026-03-10") })).toBe(5);
      expect(expectedSeasonGames({ rule: { freq: "monthly", interval: 1 }, ...days("2026-01-01", "2026-12-31") })).toBe(12);
      expect(expectedSeasonGames({ rule: { freq: "yearly", interval: 1 }, ...days("2026-01-01", "2030-12-31") })).toBe(5);
    });

    it("never drops below the floor of 4 games", () => {
      expect(MIN_EXPECTED_GAMES).toBe(4);
      const weekly: RecurrenceRule = { freq: "weekly", interval: 1, byDay: "TU" };
      expect(expectedSeasonGames({ rule: weekly, ...days("2026-03-01", "2026-03-07") })).toBe(4);
      expect(expectedSeasonGames({ rule: { freq: "yearly", interval: 1 }, ...days("2026-03-01", "2026-03-31") })).toBe(4);
    });

    it("tolerates a missing or zero interval and a reversed window", () => {
      expect(expectedSeasonGames({ rule: { freq: "daily", interval: 0 }, ...days("2026-03-01", "2026-03-10") })).toBe(10);
      expect(expectedSeasonGames({ rule: { freq: "daily", interval: 1 }, windowStart: new Date("2026-03-10T00:00:00Z"), windowEnd: new Date("2026-03-01T00:00:00Z") })).toBe(4);
    });
  });

  describe("scaledTierEdges", () => {
    it("is a fixed share of 3 x expected games: 0, 10, 20, 32, 45, 60 %", () => {
      expect(TIER_SHARES).toEqual([0, 0.1, 0.2, 0.32, 0.45, 0.6]);
      expect(maxSeasonPoints(52)).toBe(156);
      // 156 points: 0, 15.6, 31.2, 49.92, 70.2, 93.6
      expect(scaledTierEdges(52)).toEqual([0, 16, 31, 50, 70, 94]);
    });

    it("keeps six strictly increasing edges starting at 0 even for the smallest Season", () => {
      const edges = scaledTierEdges(MIN_EXPECTED_GAMES);
      expect(edges).toHaveLength(6);
      expect(edges[0]).toBe(0);
      for (let i = 1; i < edges.length; i++) expect(edges[i]).toBeGreaterThan(edges[i - 1]);
      // 12 points: 0, 1.2, 2.4, 3.84, 5.4, 7.2
      expect(edges).toEqual([0, 1, 2, 4, 5, 7]);
    });

    it("forces a minimum step of 1 when rounding would collapse bands", () => {
      const edges = scaledTierEdges(1); // 3 points: 0, .3, .6, .96, 1.35, 1.8 -> 0,0,1,1,1,2
      for (let i = 1; i < edges.length; i++) expect(edges[i]).toBe(edges[i - 1] + 1);
    });

    it("asks a short and a long Season for the same share of the available points", () => {
      const short = scaledTierEdges(8);
      const long = scaledTierEdges(52);
      expect(short[5] / maxSeasonPoints(8)).toBeCloseTo(long[5] / maxSeasonPoints(52), 1);
    });
  });

  describe("tierOf", () => {
    it("returns the last band whose edge is <= RP", () => {
      expect(tierOf(0, EDGES)).toBe(0);
      expect(tierOf(49, EDGES)).toBe(0);
      expect(tierOf(50, EDGES)).toBe(1);
      expect(tierOf(260, EDGES)).toBe(5);
    });

    it("never gives a lower Tier for more RP", () => {
      const edges = scaledTierEdges(12);
      let previous = 0;
      for (let rp = 0; rp <= maxSeasonPoints(12); rp++) {
        const tier = tierOf(rp, edges);
        expect(tier).toBeGreaterThanOrEqual(previous);
        previous = tier;
      }
    });
  });

  describe("tierProgress", () => {
    it("reports where RP sits inside its band", () => {
      expect(tierProgress(75, 1, EDGES)).toEqual({ pct: 50, toNext: 25, nextTier: 2 });
    });
    it("is full at the top Tier", () => {
      expect(tierProgress(300, 5, EDGES)).toEqual({ pct: 100, toNext: null, nextTier: null });
    });
    it("is empty for a zero-width band", () => {
      expect(tierProgress(5, 0, [0, 0])).toEqual({ pct: 0, toNext: 0, nextTier: 1 });
    });
  });
});
