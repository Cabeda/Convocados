import { describe, it, expect } from "vitest";
import {
  TIER_NAMES,
  provisionalGames,
  kRank,
  clampExpected,
  seedRank,
  rankDelta,
  applyGame,
  displayRank,
  tierOf,
  tierEdges,
  computeSeasonRank,
  type RankGame,
} from "~/lib/seasonRank";

const EDGES = [0, 50, 100, 150, 200, 250];

describe("seasonRank — pure core", () => {
  it("exposes the six tier names", () => {
    expect(TIER_NAMES).toEqual(["Bronze", "Silver", "Gold", "Platinum", "Diamond", "Master"]);
  });

  describe("provisionalGames", () => {
    it("is clamp(round(0.25N), 3, 10)", () => {
      expect(provisionalGames(8)).toBe(3); // round(2) -> floor 3
      expect(provisionalGames(20)).toBe(5);
      expect(provisionalGames(52)).toBe(10); // round(13) -> cap 10
    });
  });

  describe("kRank", () => {
    it("is 32 for seeded players regardless of games", () => {
      expect(kRank(0, { seeded: true, provisionalWindow: 3 })).toBe(32);
      expect(kRank(9, { seeded: true, provisionalWindow: 3 })).toBe(32);
    });
    it("is 64 for unseeded players inside the provisional window", () => {
      expect(kRank(0, { seeded: false, provisionalWindow: 3 })).toBe(64);
      expect(kRank(2, { seeded: false, provisionalWindow: 3 })).toBe(64);
    });
    it("drops to 32 after the provisional window", () => {
      expect(kRank(3, { seeded: false, provisionalWindow: 3 })).toBe(32);
    });
  });

  describe("seedRank", () => {
    it("is the skill above the anchor in Rank Points, never negative", () => {
      expect(seedRank(1000, 879)).toBe(1210);
      expect(seedRank(800, 879)).toBe(0);
    });
    it("rounds a fractional skill to whole Rank Points", () => {
      expect(seedRank(1000.4, 879)).toBe(1214);
      expect(seedRank(1000.6, 879)).toBe(1216);
    });
  });

  describe("clampExpected", () => {
    it("bounds the expected score to [1-cap, cap]", () => {
      expect(clampExpected(0.98)).toBeCloseTo(0.9);
      expect(clampExpected(0.02)).toBeCloseTo(0.1);
      expect(clampExpected(0.5)).toBe(0.5);
      expect(clampExpected(0.7)).toBe(0.7);
    });
  });

  describe("displayRank", () => {
    it("floors at 0 and rounds", () => {
      expect(displayRank(-12.3)).toBe(0);
      expect(displayRank(3.6)).toBe(4);
      expect(displayRank(3.4)).toBe(3);
    });
  });

  describe("rankDelta", () => {
    it("is round(K * (outcome - expected) * SCALE), team average against team average", () => {
      // expected(1100, 1000) ~= 0.6401 -> 32 * (1 - 0.6401) * 10 = 115.2 -> 115
      expect(rankDelta(1100, 1000, 1, { seasonGames: 9, seeded: true, provisionalWindow: 3 })).toBe(115);
      // loss symmetric: 32 * (0 - 0.3599) * 10 = -115.2 -> -115
      expect(rankDelta(1000, 1100, 0, { seasonGames: 9, seeded: true, provisionalWindow: 3 })).toBe(-115);
    });
    it("draw is 0 when skills are equal", () => {
      expect(rankDelta(1000, 1000, 0.5, { seasonGames: 9, seeded: true, provisionalWindow: 3 })).toBe(0);
    });
    it("still pays a favourite's expected win (clamped expected score)", () => {
      // Without the clamp this would be round(32 * 0.0031 * 10) = 0.
      expect(rankDelta(2000, 1000, 1, { seasonGames: 9, seeded: true, provisionalWindow: 3 })).toBe(32);
    });
  });

  describe("applyGame", () => {
    it("adds the delta", () => {
      expect(applyGame(100, 12)).toBe(112);
    });
    it("keeps the hidden Rank a whole number", () => {
      expect(applyGame(100.4, 12)).toBe(112);
    });
    it("never goes below 0, so the next result always shows", () => {
      expect(applyGame(50, -120)).toBe(0);
      expect(applyGame(0, -80)).toBe(0);
    });
  });

  describe("tierOf", () => {
    it("returns the last band whose edge is <= R", () => {
      expect(tierOf(0, EDGES)).toBe(0);
      expect(tierOf(49, EDGES)).toBe(0);
      expect(tierOf(50, EDGES)).toBe(1);
      expect(tierOf(260, EDGES)).toBe(5);
    });
  });

  describe("tierEdges", () => {
    it("returns equal-count percentile edges starting at 0", () => {
      const ranks = [0, 200, 400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200];
      const edges = tierEdges(ranks, 6);
      expect(edges).toEqual([0, 400, 800, 1200, 1400, 1800]);
    });
    it("keeps at least one even-game win between tiers, so a bunched ladder is not all Master", () => {
      expect(tierEdges([0, 0, 0, 0], 6)).toEqual([0, 160, 320, 480, 640, 800]);
      expect(tierEdges([], 6)).toEqual([0, 160, 320, 480, 640, 800]);
    });
  });

  describe("computeSeasonRank", () => {
    const base = { seeded: {}, provisionalWindow: 3 };

    it("starts everyone at 0, so the Season is earned on the pitch", () => {
      const result = computeSeasonRank({
        ...base,
        games: [],
        skill: { Pro: 1400, Rookie: 800 },
        seeded: { Pro: true, Rookie: true },
        edges: EDGES,
      });
      expect(result.get("Pro")!.hidden).toBe(0);
      expect(result.get("Rookie")!.hidden).toBe(0);
    });

    it("pays every member of the winning team, whatever their own skill", () => {
      // Balanced 2v2: team averages are equal (1000 vs 1000), so a win is a coin flip.
      const result = computeSeasonRank({
        ...base,
        games: [{ teamOne: ["Pro", "Rookie"], teamTwo: ["C", "D"], scoreOne: 1, scoreTwo: 0 }],
        skill: { Pro: 1200, Rookie: 800, C: 1000, D: 1000 },
        seeded: { Pro: true, Rookie: true, C: true, D: true },
        edges: EDGES,
      });
      // 32 * (1 - 0.5) * 10 = 160 for both winners, regardless of personal skill.
      expect(result.get("Pro")!.deltas).toEqual([160]);
      expect(result.get("Rookie")!.deltas).toEqual([160]);
      expect(result.get("C")!.deltas).toEqual([0]); // lost from 0: floored
    });

    it("shows a result for a player at 0: a loss costs nothing, the next win counts in full", () => {
      // Regression: a player in hidden Rank debt won and still read 0.
      const result = computeSeasonRank({
        ...base,
        games: [
          { teamOne: ["L"], teamTwo: ["B"], scoreOne: 0, scoreTwo: 1 },
          { teamOne: ["L"], teamTwo: ["B"], scoreOne: 0, scoreTwo: 1 },
          { teamOne: ["L"], teamTwo: ["B"], scoreOne: 1, scoreTwo: 0 },
        ],
        skill: { L: 1000, B: 1000 },
        seeded: { L: true, B: true },
        edges: EDGES,
      });
      const l = result.get("L")!;
      expect(l.deltas).toEqual([0, 0, 160]);
      expect(l.display).toBe(160);
    });

    it("uses the fast K for unseeded players inside the window", () => {
      const result = computeSeasonRank({
        ...base,
        games: [{ teamOne: ["A"], teamTwo: ["B"], scoreOne: 1, scoreTwo: 0 }],
        skill: { A: 1100, B: 1000 },
        seeded: { A: false, B: false },
        edges: EDGES,
      });
      // K=64 -> 64 * 0.3599 * 10 = 230.3 -> 230; B is floored at 0.
      expect(result.get("A")!.deltas).toEqual([230]);
      expect(result.get("B")!.deltas).toEqual([0]);
    });

    it("derives tier edges from this Season's established Ranks when none are given", () => {
      const games: RankGame[] = Array.from({ length: 3 }, () => ({
        teamOne: ["W"], teamTwo: ["L"], scoreOne: 1, scoreTwo: 0,
      }));
      const result = computeSeasonRank({
        ...base,
        games,
        skill: { W: 1000, L: 1000, Idle: 1000 },
        seeded: { W: true, L: true, Idle: true },
      });
      expect(result.get("W")!.display).toBeGreaterThan(0);
      expect(result.get("W")!.tier).toBeGreaterThan(result.get("L")!.tier);
      expect(result.get("Idle")!.tier).toBe(0);
    });

    it("is deterministic and leaves non-participants untouched", () => {
      const result = computeSeasonRank({
        ...base,
        games: [{ teamOne: ["A"], teamTwo: ["B"], scoreOne: 2, scoreTwo: 2 }],
        skill: { A: 1000, B: 1000, C: 1000 },
        seeded: { A: true, B: true, C: true },
        edges: EDGES,
      });
      expect(result.get("A")!.hidden).toBe(0); // draw, equal teams
      expect(result.get("C")!.hidden).toBe(0);
      expect(result.get("C")!.gamesThisSeason).toBe(0);
    });
  });
});
