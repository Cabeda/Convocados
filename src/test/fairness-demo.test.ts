import { describe, it, expect } from "vitest";
import {
  DEMO_MAX_SKILL,
  DEMO_MIN_SKILL,
  fairnessDemo,
  skillToRating,
  validateDemoPlayers,
  type DemoPlayerInput,
} from "~/lib/fairnessDemo";
import type { RatedPlayer } from "~/lib/teamBalance";

const rated = (entries: [string, number][]) => entries.map(([name, rating]) => ({ name, rating }));
const tenInputs = (patch: Partial<DemoPlayerInput>[] = []): DemoPlayerInput[] =>
  Array.from({ length: 10 }, (_, i) => ({ name: `P${i + 1}`, skill: 5, ...patch[i] }));

describe("skillToRating", () => {
  it("maps the 1–10 scale symmetrically around an average player", () => {
    expect(skillToRating(1)).toBe(640);
    expect(skillToRating(5)).toBe(960);
    expect(skillToRating(6)).toBe(1040);
    expect(skillToRating(10)).toBe(1360);
  });

  it("clamps stray picks to the ends of the scale", () => {
    expect(skillToRating(0)).toBe(skillToRating(DEMO_MIN_SKILL));
    expect(skillToRating(-3)).toBe(skillToRating(DEMO_MIN_SKILL));
    expect(skillToRating(99)).toBe(skillToRating(DEMO_MAX_SKILL));
  });
});

describe("validateDemoPlayers", () => {
  it("accepts ten distinct names and rates them from their skills", () => {
    const result = validateDemoPlayers(tenInputs([{ name: " Ana ", skill: 10 }, { name: "Ben", skill: 1 }]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.players[0]).toEqual({ name: "Ana", rating: 1360 });
    expect(result.players[1]).toEqual({ name: "Ben", rating: 640 });
    expect(result.players).toHaveLength(10);
  });

  it("refuses the wrong player count", () => {
    expect(validateDemoPlayers(tenInputs().slice(0, 9))).toEqual({ ok: false, reason: "count" });
    expect(validateDemoPlayers([...tenInputs(), { name: "P11", skill: 5 }])).toEqual({ ok: false, reason: "count" });
  });

  it("refuses a blank or whitespace-only name", () => {
    expect(validateDemoPlayers(tenInputs([{ name: "   " }]))).toEqual({ ok: false, reason: "blank" });
    expect(validateDemoPlayers(tenInputs([{}, {}, { name: "" }]))).toEqual({ ok: false, reason: "blank" });
  });

  it("refuses duplicate names ignoring case and surrounding space", () => {
    expect(validateDemoPlayers(tenInputs([{ name: "Ana" }, { name: " ana " }]))).toEqual({ ok: false, reason: "duplicate" });
  });
});

describe("fairnessDemo", () => {
  it("prices a lone star the same randomly and balanced: fixed team sizes leave nothing to balance", () => {
    // 1400 vs three 1000s: every 2v2 split averages 1200 vs 1000, so both
    // deltas are the same ~26 points and the demo must not overclaim.
    const result = fairnessDemo(rated([["A", 1400], ["B", 1000], ["C", 1000], ["D", 1000]]));
    expect(result.splitsConsidered).toBe(3);
    expect(result.randomDelta).toBeCloseTo(25.97, 1);
    expect(result.balancedDelta).toBeCloseTo(25.97, 1);
    expect(result.balancedPercent).toEqual([76, 24]);
    expect(result.balanced).toBe(false);
    expect(result.teams[0]).toContain("A");
    expect(result.teams.map((t) => t.length)).toEqual([2, 2]);
  });

  it("shows every split as 50/50 when all ten skills are equal", () => {
    const players = rated(Array.from({ length: 10 }, (_, i) => [`P${i + 1}`, 1000] as [string, number]));
    const result = fairnessDemo(players);
    expect(result.splitsConsidered).toBe(126);
    expect(result.randomDelta).toBe(0);
    expect(result.balancedDelta).toBe(0);
    expect(result.balancedPercent).toEqual([50, 50]);
    expect(result.balanced).toBe(true);
  });

  it("beats the random average when five stars face five weaker players", () => {
    const players: RatedPlayer[] = [
      ...Array.from({ length: 5 }, (_, i) => ({ name: `S${i + 1}`, rating: 1200 })),
      ...Array.from({ length: 5 }, (_, i) => ({ name: `W${i + 1}`, rating: 800 })),
    ];
    const result = fairnessDemo(players);
    expect(result.splitsConsidered).toBe(126);
    // The best possible split is 3 stars + 2 weak vs 2 + 3 (avg 1040 vs 960).
    expect(result.balancedDelta).toBeCloseTo(11.31, 1);
    expect(result.balancedDelta).toBeLessThan(result.randomDelta);
    expect(result.balancedPercent).toEqual([61, 39]);
    expect(result.balancedPercent[0] + result.balancedPercent[1]).toBe(100);
    expect(result.teams.map((t) => t.length)).toEqual([5, 5]);
    expect([...result.teams[0], ...result.teams[1]].sort()).toEqual(players.map((p) => p.name).sort());
  });

  it("balances the demo's default descending skills into the band", () => {
    const inputs: DemoPlayerInput[] = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((skill, i) => ({
      name: `P${i + 1}`,
      skill,
    }));
    const validation = validateDemoPlayers(inputs);
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    const result = fairnessDemo(validation.players);
    expect(result.balanced).toBe(true);
    expect(result.balancedDelta).toBeLessThan(result.randomDelta);
    expect(result.balancedPercent).toEqual([52, 48]);
  });

  it("is deterministic: the same tap answers the same numbers every time", () => {
    const players = rated([["A", 1300], ["B", 900], ["C", 1100], ["D", 800], ["E", 1000], ["F", 700]]);
    expect(fairnessDemo(players)).toEqual(fairnessDemo(players));
  });

  it("refuses an odd or empty player count instead of pricing half a team", () => {
    expect(() => fairnessDemo(rated([["A", 1000]]))).toThrow(RangeError);
    expect(() => fairnessDemo(rated([["A", 1000], ["B", 1000], ["C", 1000]]))).toThrow(RangeError);
    expect(() => fairnessDemo([])).toThrow(RangeError);
  });
});
