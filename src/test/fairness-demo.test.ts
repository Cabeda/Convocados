import { describe, it, expect } from "vitest";
import {
  DEMO_PLAYER_COUNT,
  MIN_SKILL,
  MAX_SKILL,
  allFiveVsFiveSplits,
  computeFairnessDemo,
  skillToRating,
  type DemoPlayer,
} from "~/lib/fairnessDemo";
import type { RatedPlayer } from "~/lib/teamBalance";

const NAMES = ["Ada", "Ben", "Cleo", "Dio", "Elle", "Finn", "Gia", "Hugo", "Ivy", "Jo"];

const lineup = (skills: number[]): DemoPlayer[] =>
  NAMES.map((name, i) => ({ name, skill: skills[i] }));

describe("skillToRating", () => {
  it("is monotonic, centred, and within the app's rating range", () => {
    expect(skillToRating(MIN_SKILL)).toBeLessThan(skillToRating(MAX_SKILL));
    expect(skillToRating(5.5)).toBe(1000);
    expect(skillToRating((MIN_SKILL + MAX_SKILL) / 2)).toBe(1000);
    for (let s = MIN_SKILL; s <= MAX_SKILL; s++) {
      expect(skillToRating(s)).toBeGreaterThanOrEqual(500);
      expect(skillToRating(s)).toBeLessThanOrEqual(1500);
    }
  });
});

describe("allFiveVsFiveSplits", () => {
  const rated: RatedPlayer[] = NAMES.map((name, i) => ({ name, rating: skillToRating(i + 1) }));

  it("enumerates exactly the 126 unordered 5v5 splits", () => {
    const splits = allFiveVsFiveSplits(rated);
    expect(splits).toHaveLength(126);
    const signatures = new Set<string>();
    for (const [a, b] of splits) {
      expect(a).toHaveLength(5);
      expect(b).toHaveLength(5);
      const all = [...a, ...b];
      expect(new Set(all.map((p) => p.name)).size).toBe(DEMO_PLAYER_COUNT);
      signatures.add([...a].map((p) => p.name).sort().join(","));
    }
    // One signature per unordered split: no split repeated under a swapped side.
    expect(signatures.size).toBe(splits.length);
  });

  it("refuses a roster that is not exactly ten, so the mean cannot divide by zero", () => {
    expect(allFiveVsFiveSplits(rated.slice(0, 9))).toEqual([]);
    expect(allFiveVsFiveSplits([...rated, { name: "Extra", rating: 1000 }])).toEqual([]);
  });
});

describe("computeFairnessDemo", () => {
  it("proves a varied group is fairer when balanced than when drawn at random", () => {
    const proof = computeFairnessDemo(lineup([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))!;
    expect(proof.randomDelta).toBeGreaterThan(proof.balancedDelta);
    expect(proof.balanced).toBe(true);
    expect(proof.winPercent[0] + proof.winPercent[1]).toBe(100);
    expect(proof.winPercent[0]).toBeGreaterThanOrEqual(45);
    expect(proof.winPercent[0]).toBeLessThanOrEqual(55);
    expect(proof.teams[0]).toHaveLength(5);
    expect(proof.teams[1]).toHaveLength(5);
    expect([...proof.teams[0], ...proof.teams[1]].sort()).toEqual([...NAMES].sort());
  });

  it("an evenly matched group has zero delta on both draws and a 50/50 chance", () => {
    const proof = computeFairnessDemo(lineup([5, 5, 5, 5, 5, 5, 5, 5, 5, 5]))!;
    expect(proof.randomDelta).toBe(0);
    expect(proof.balancedDelta).toBe(0);
    expect(proof.winPercent).toEqual([50, 50]);
    expect(proof.balanced).toBe(true);
  });

  it("is deterministic — repeated taps and a reordered group give the same proof", () => {
    const players = lineup([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const first = computeFairnessDemo(players);
    expect(computeFairnessDemo(players)).toEqual(first);
    const shifted = [...players.slice(5), ...players.slice(0, 5)];
    expect(computeFairnessDemo(shifted)).toEqual(first);
  });

  it("returns null for an incomplete roster instead of a NaN proof", () => {
    expect(computeFairnessDemo(lineup([1, 2, 3, 4, 5, 6, 7, 8, 9]))).toBeNull();
  });
});
