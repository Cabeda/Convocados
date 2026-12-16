import { describe, it, expect } from "vitest";
import { BALANCE_BAND, stableBalance, teamBalanceView, winChance } from "~/lib/teamBalance";

const NAMES: [string, string] = ["Ninjas", "Gunas"];
const rated = (entries: Record<string, number>) => Object.entries(entries).map(([name, rating]) => ({ name, rating }));
const side = (result: ReturnType<typeof stableBalance>, i: 0 | 1) => result.teams[i].players.map((p) => p.name).sort();

describe("winChance", () => {
  it("is 50% for equal team averages and favours the stronger side", () => {
    expect(winChance([1000, 1000], [1000, 1000])).toBeCloseTo(0.5);
    expect(winChance([1200, 1000], [1000, 1000])).toBeGreaterThan(0.5);
  });
  it("compares averages, so a 5v4 side is not favoured just for its extra player", () => {
    expect(winChance([1000, 1000, 1000, 1000, 1000], [1000, 1000, 1000, 1000])).toBeCloseTo(0.5);
  });
});

describe("stableBalance", () => {
  it("keeps last week's teams untouched when they are already within the band", () => {
    const players = rated({ A: 1100, B: 900, C: 1050, D: 950 });
    const previous = new Map<string, 0 | 1>([["A", 0], ["B", 0], ["C", 1], ["D", 1]]);
    const result = stableBalance(players, previous, NAMES);
    expect(side(result, 0)).toEqual(["A", "B"]);
    expect(side(result, 1)).toEqual(["C", "D"]);
    expect(result.moved).toBe(0);
  });

  it("makes the fewest swaps needed to bring a lopsided lineup into the band", () => {
    const players = rated({ A: 1300, B: 1250, C: 1000, D: 750, E: 700, F: 1000 });
    const previous = new Map<string, 0 | 1>([["A", 0], ["B", 0], ["C", 0], ["D", 1], ["E", 1], ["F", 1]]);
    const result = stableBalance(players, previous, NAMES);
    expect(Math.abs(result.chance - 0.5)).toBeLessThanOrEqual(BALANCE_BAND);
    expect(result.moved).toBe(2); // one swap
  });

  it("puts a newcomer on the side that needs them, without moving anyone else", () => {
    const players = rated({ A: 1000, B: 1000, C: 1000, D: 1000, New: 1000 });
    const previous = new Map<string, 0 | 1>([["A", 0], ["B", 0], ["C", 1], ["D", 1]]);
    const result = stableBalance(players, previous, NAMES);
    expect(result.moved).toBe(0);
    expect(result.teams[0].players.length + result.teams[1].players.length).toBe(5);
  });

  it("refills a side a leaver emptied, keeping sizes within one", () => {
    const players = rated({ A: 1000, B: 1000, C: 1000, D: 1000 });
    const previous = new Map<string, 0 | 1>([["A", 0], ["B", 0], ["C", 0], ["D", 0]]);
    const result = stableBalance(players, previous, NAMES);
    expect(result.teams[0].players).toHaveLength(2);
    expect(result.teams[1].players).toHaveLength(2);
  });

  it("with no history draws a balanced split like a fresh draw", () => {
    const players = rated({ A: 1400, B: 1200, C: 1000, D: 800 });
    const result = stableBalance(players, new Map(), NAMES);
    expect(Math.abs(result.chance - 0.5)).toBeLessThanOrEqual(BALANCE_BAND);
    expect(result.teams[0].players).toHaveLength(2);
  });

  it("numbers each side's order from 0 so the formation layout can place them", () => {
    const result = stableBalance(rated({ A: 1000, B: 1000, C: 1000 }), new Map(), NAMES);
    for (const team of result.teams) expect(team.players.map((p) => p.order)).toEqual(team.players.map((_, i) => i));
  });
});

describe("teamBalanceView", () => {
  const team = (...names: string[]) => ({ members: names.map((name) => ({ name })) });

  it("reports whole-percent win chances that sum to 100, and whether they are within the band", () => {
    const ratings = new Map([["A", 1040], ["B", 1000], ["C", 1000], ["D", 1000]]); // avg 1020 vs 1000 -> ~53%
    const view = teamBalanceView([team("A", "B"), team("C", "D")], ratings)!;
    expect(view.percent[0] + view.percent[1]).toBe(100);
    expect(view.percent[0]).toBeGreaterThan(50);
    expect(view.balanced).toBe(true);
  });

  it("says Balanced exactly when the shown percentages are within 45-55", () => {
    // 1000 vs ~1038 rates ~44.5%: it shows as 45% · 55%, which must read as balanced.
    const view = teamBalanceView([team("A"), team("B")], new Map([["A", 1000], ["B", 1038.3]]))!;
    expect(view.percent).toEqual([45, 55]);
    expect(view.balanced).toBe(true);
  });

  it("flags a lopsided draw", () => {
    const ratings = new Map([["A", 1400], ["B", 800]]);
    expect(teamBalanceView([team("A"), team("B")], ratings)!.balanced).toBe(false);
  });

  it("resolves a case-variant rating row to its roster player instead of pricing them at 1000", () => {
    // The row was written under a snapshot's stored casing ("sam"); the
    // drawn member is the canonical roster name ("Sam"). The displayed
    // balance must use the row's 1400 or it contradicts the draw itself.
    const view = teamBalanceView([team("Sam"), team("Bob")], new Map([["sam", 1400], ["Bob", 800]]))!;
    expect(view.balanced).toBe(false);
    expect(view.percent[0]).toBeGreaterThan(50);

    // Ambiguous rows (Sam beside SAM): neither spelling is guessed at.
    const ambiguous = teamBalanceView(
      [team("Sam"), team("Bob")],
      new Map([["sam", 1400], ["SAM", 600], ["Bob", 1000]]),
    )!;
    expect(ambiguous.percent).toEqual([50, 50]);
  });

  it("treats unrated players as 1000 and needs two non-empty sides", () => {
    expect(teamBalanceView([team("X"), team("Y")], new Map())).toEqual({ percent: [50, 50], balanced: true });
    expect(teamBalanceView([team("X"), team()], new Map())).toBeNull();
    expect(teamBalanceView([team("X")], new Map())).toBeNull();
  });
});
