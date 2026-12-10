import { describe, it, expect } from "vitest";
import { derivePlayerProgress, type PlayerProgressInput } from "~/lib/playerProgress";

const base: PlayerProgressInput = {
  totalGames: 47,
  totalWins: 28,
  totalGoals: 12,
  totalMvps: 4,
  form: ["W", "W", "D", "W", "L"],
  streak: 4,
  longestStreak: 9,
  coPlayers: 17,
  hatTrick: false,
  everPresent: true,
  questPlayedThisMonth: 2,
  questScoredThisMonth: false,
  questVotedMvpThisMonth: true,
  bestMonthGoals: 4,
  season: {
    eventId: "evt-1",
    eventTitle: "Thursday Crew",
    rp: 1240,
    tierName: "Gold",
    nextTierName: "Platinum",
    toNextRp: 360,
    pct: 20,
    chaseName: "Marta R.",
    chaseGap: 55,
  },
};

const badge = (p: ReturnType<typeof derivePlayerProgress>, id: string) =>
  p.badges.find((b) => b.id === id)!;

describe("derivePlayerProgress", () => {
  it("derives badges with earned flags and clamped progress values", () => {
    const p = derivePlayerProgress(base);
    expect(badge(p, "firstWin")).toMatchObject({ earned: true, value: 1, target: 1 });
    expect(badge(p, "tenGames")).toMatchObject({ earned: true, value: 10, target: 10 });
    expect(badge(p, "everPresent").earned).toBe(true);
    expect(badge(p, "firstMvp").earned).toBe(true);
    expect(badge(p, "hatTrick")).toMatchObject({ earned: false, value: 0, target: 1 });
    expect(badge(p, "fiveMvps")).toMatchObject({ earned: false, value: 4, target: 5 });
    expect(badge(p, "fiftyGames")).toMatchObject({ earned: false, value: 47, target: 50 });
    expect(badge(p, "crew20")).toMatchObject({ earned: false, value: 17, target: 20 });
    expect(p.badges).toHaveLength(8);
  });

  it("picks the closest milestone: 1 MVP beats 3 games to 50 and the tier", () => {
    const p = derivePlayerProgress(base);
    expect(p.milestone).toMatchObject({ kind: "mvp5", remaining: 1, pct: 80 });
  });

  it("picks the tier milestone when it is the closest games away", () => {
    const p = derivePlayerProgress({
      ...base,
      totalGames: 20,
      totalMvps: 5,
      totalGoals: 10,
      season: { ...base.season!, toNextRp: 3 },
    });
    // RP_WIN = 3: 3 RP to the next tier is one win away.
    expect(p.milestone).toMatchObject({ kind: "tier", remaining: 1, toNextRp: 3, nextTierName: "Platinum" });
  });

  it("falls back to the next-5-goals milestone with no season", () => {
    const p = derivePlayerProgress({ ...base, season: null, totalGames: 60, totalMvps: 6, totalGoals: 13 });
    expect(p.milestone).toMatchObject({ kind: "goals5", remaining: 2, pct: 60 });
    expect(p.season).toBeNull();
  });

  it("normalizes the monthly quest and clamps played at the target", () => {
    const p = derivePlayerProgress({ ...base, questPlayedThisMonth: 9 });
    expect(p.quest).toEqual({
      play: { value: 3, target: 3 },
      score: { value: 0, target: 1 },
      vote: { value: 1, target: 1 },
    });
  });

  it("counts form wins and passes streaks through", () => {
    const p = derivePlayerProgress(base);
    expect(p.formWins).toBe(3);
    expect(p.streak).toBe(4);
    expect(p.longestStreak).toBe(9);
    expect(p.bestMonthGoals).toBe(4);
    expect(p.form).toEqual(["W", "W", "D", "W", "L"]);
  });

  it("new player: no wins yet, milestone is a first win away via games50 path closest", () => {
    const p = derivePlayerProgress({
      ...base,
      totalGames: 1,
      totalWins: 0,
      totalGoals: 0,
      totalMvps: 0,
      form: ["L"],
      streak: 1,
      longestStreak: 1,
      coPlayers: 5,
      hatTrick: false,
      everPresent: false,
      questPlayedThisMonth: 1,
      questScoredThisMonth: false,
      questVotedMvpThisMonth: false,
      season: null,
    });
    expect(badge(p, "firstWin").earned).toBe(false);
    expect(p.formWins).toBe(0);
    // goals5 remaining 5 effort 5; mvp5 effort 5; games50 effort 49 -> tie broken mvp5 before goals5
    expect(p.milestone?.kind).toBe("mvp5");
  });
});
