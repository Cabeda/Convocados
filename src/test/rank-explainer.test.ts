import { describe, expect, it } from "vitest";
import {
  RANK_POINT_SCHEDULE,
  TIE_BREAK_KEYS,
  TIE_BREAK_ORDER,
  describeSeasonScale,
  isDelightfulRankMovement,
  outcomeForSide,
  rankPointsForOutcome,
  tierBands,
} from "~/lib/rankExplainer";
import { scaledTierEdges } from "~/lib/seasonRank";

describe("rankExplainer — plain data for the explainer (ADR 0058)", () => {
  it("reads a result from each side's point of view", () => {
    expect(outcomeForSide(3, 1, 1)).toBe(1);
    expect(outcomeForSide(3, 1, 2)).toBe(0);
    expect(outcomeForSide(1, 3, 2)).toBe(1);
    expect(outcomeForSide(1, 3, 1)).toBe(0);
    expect(outcomeForSide(2, 2, 1)).toBe(0.5);
    expect(outcomeForSide(2, 2, 2)).toBe(0.5);
    expect(outcomeForSide(null, 2, 2)).toBe(0.5);
  });

  it("pays 3 / 1 / 0 RP for a win / draw / loss", () => {
    expect(rankPointsForOutcome(1)).toBe(3);
    expect(rankPointsForOutcome(0.5)).toBe(1);
    expect(rankPointsForOutcome(0)).toBe(0);
    expect(RANK_POINT_SCHEDULE.map((row) => row.rp)).toEqual([3, 1, 0]);
  });

  it("lists the ranking criteria in order, each with i18n keys for its label, rule and 'decided by' line", () => {
    expect(TIE_BREAK_ORDER).toEqual(["rp", "games", "goalDifference", "goalsFor", "wins"]);
    for (const key of TIE_BREAK_ORDER) {
      expect(TIE_BREAK_KEYS[key].label).toMatch(/^rankTieBreak/);
      expect(TIE_BREAK_KEYS[key].rule).toMatch(/^rankTieBreak/);
      expect(TIE_BREAK_KEYS[key].decidedBy).toMatch(/^rankDecidedBy/);
    }
    const all = TIE_BREAK_ORDER.flatMap((key) => Object.values(TIE_BREAK_KEYS[key]));
    expect(new Set(all).size).toBe(all.length);
  });

  it("describes the Season's own Tier bands from its cut-offs", () => {
    const edges = scaledTierEdges(8); // 0, 2, 5, 8, 11, 14
    const bands = tierBands(edges);
    expect(bands.map((b) => [b.name, b.from, b.to])).toEqual([
      ["Bronze", 0, 2],
      ["Silver", 2, 5],
      ["Gold", 5, 8],
      ["Platinum", 8, 11],
      ["Diamond", 11, 14],
      ["Master", 14, null],
    ]);
    expect(bands.map((b) => b.share)).toEqual([0, 0.1, 0.2, 0.32, 0.45, 0.6]);
  });

  it("names the delight moment (#2381): a counted tier-up or overtake, and nothing else", () => {
    const moved = { counted: true, tierBefore: 2, tierAfter: 2, place: 2, placeBefore: 3 };
    expect(isDelightfulRankMovement({ ...moved, tierAfter: 3 })).toBe(true); // tier-up
    expect(isDelightfulRankMovement(moved)).toBe(true); // overtake: Place 3 → 2
    expect(isDelightfulRankMovement({ ...moved, placeBefore: 2 })).toBe(false); // same Place, same tier
    expect(isDelightfulRankMovement({ ...moved, place: 4 })).toBe(false); // fell back
    expect(isDelightfulRankMovement({ ...moved, placeBefore: null })).toBe(false); // was not in the table
    expect(isDelightfulRankMovement({ ...moved, place: 0, placeBefore: 3 })).toBe(false); // a Place-less old server
    expect(isDelightfulRankMovement({ ...moved, counted: false, tierAfter: 5 })).toBe(false); // not counted yet
    expect(isDelightfulRankMovement(null)).toBe(false);
    expect(isDelightfulRankMovement(undefined)).toBe(false);
  });

  it("explains the scale: expected games, the maximum RP and the bands", () => {
    const scale = describeSeasonScale(52, scaledTierEdges(52));
    expect(scale.expectedGames).toBe(52);
    expect(scale.maxPoints).toBe(156);
    expect(scale.bands[5]).toMatchObject({ name: "Master", from: 94, to: null });
  });
});
