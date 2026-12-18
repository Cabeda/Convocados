import { describe, it, expect } from "vitest";
import { suggestBalancedSwap, type RotationPlayer } from "~/lib/rotationSuggestion";

const roster = (...entries: [string, string | null | undefined][]): RotationPlayer[] =>
  entries.map(([id, position]) => ({ id, position }));

describe("suggestBalancedSwap (#1441)", () => {
  it("proposes the first active row whose position a bench row also has", () => {
    expect(suggestBalancedSwap(roster(["a", "GK"], ["b", "DEF"], ["c", "MID"], ["d", "GK"]), 3, true))
      .toEqual({ outId: "a", inId: "d", position: "GK" });
  });

  it("proposes nothing when positions are turned off, even when rows carry one", () => {
    expect(suggestBalancedSwap(roster(["a", "GK"], ["b", "GK"]), 1, false)).toBeNull();
  });

  it("proposes nothing without recorded positions, while a manual swap remains available", () => {
    expect(suggestBalancedSwap(roster(["a", null], ["b", undefined]), 1, true)).toBeNull();
  });

  it("ignores blank and unknown position values", () => {
    expect(suggestBalancedSwap(roster(["a", ""], ["b", ""], ["c", "XYZ"]), 1, true)).toBeNull();
  });

  it("proposes nothing when there is no bench", () => {
    expect(suggestBalancedSwap(roster(["a", "GK"], ["b", "GK"]), 3, true)).toBeNull();
  });

  it("proposes nothing for an empty roster or a single row", () => {
    expect(suggestBalancedSwap([], 3, true)).toBeNull();
    expect(suggestBalancedSwap(roster(["a", "GK"]), 3, true)).toBeNull();
  });

  it("never proposes a swap between two active rows or two bench rows", () => {
    // Both active rows share DEF; the only bench row has MID.
    expect(suggestBalancedSwap(roster(["a", "DEF"], ["b", "DEF"], ["c", "MID"]), 2, true)).toBeNull();
    // Both bench rows share GK; the active row has MID.
    expect(suggestBalancedSwap(roster(["a", "MID"], ["b", "GK"], ["c", "GK"]), 1, true)).toBeNull();
  });

  it("skips an active row whose position is not on the bench and keeps looking", () => {
    expect(suggestBalancedSwap(roster(["a", "GK"], ["b", "DEF"], ["c", "DEF"]), 2, true))
      .toEqual({ outId: "b", inId: "c", position: "DEF" });
  });

  it("picks the first bench row with that position, in roster order", () => {
    expect(suggestBalancedSwap(roster(["a", "GK"], ["b", "DEF"], ["c", "GK"], ["d", "GK"]), 1, true))
      .toEqual({ outId: "a", inId: "c", position: "GK" });
  });

  it("clamps maxPlayers so an out-of-range value leaves no counterpart", () => {
    expect(suggestBalancedSwap(roster(["a", "GK"], ["b", "GK"]), 99, true)).toBeNull();
    expect(suggestBalancedSwap(roster(["a", "GK"], ["b", "GK"]), 0, true)).toBeNull();
  });
});
