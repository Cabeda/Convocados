/**
 * Player progress derivation — pure, no DB. Turns the raw season/lifetime
 * totals GET /api/me/stats already computes into the engagement block both
 * clients render identically: form, streaks, badges, the monthly quest, the
 * single nearest milestone, and the active-Season chase target.
 */

import { RP_WIN } from "./seasonRank";

export type BadgeId =
  | "firstWin"
  | "tenGames"
  | "everPresent"
  | "firstMvp"
  | "hatTrick"
  | "fiveMvps"
  | "fiftyGames"
  | "crew20";

export type FormResult = "W" | "D" | "L";

export interface PlayerProgressSeason {
  eventId: string;
  eventTitle: string;
  rp: number;
  tierName: string | null;
  nextTierName: string | null;
  /** RP left to the next tier; null at the top tier or while provisional. */
  toNextRp: number | null;
  /** 0–100 through the current tier band. */
  pct: number;
  chaseName: string | null;
  chaseGap: number | null;
}

export interface PlayerProgressInput {
  totalGames: number;
  totalWins: number;
  totalGoals: number;
  totalMvps: number;
  form: FormResult[];
  streak: number;
  longestStreak: number;
  coPlayers: number;
  hatTrick: boolean;
  everPresent: boolean;
  questPlayedThisMonth: number;
  questScoredThisMonth: boolean;
  questVotedMvpThisMonth: boolean;
  bestMonthGoals: number;
  season: PlayerProgressSeason | null;
}

export interface PlayerBadge {
  id: BadgeId;
  earned: boolean;
  value: number;
  target: number;
}

export type MilestoneKind = "tier" | "games50" | "mvp5" | "goals5";

export interface PlayerMilestone {
  kind: MilestoneKind;
  /** Estimated games until done (tier: RP toNext / RP_WIN, the win payout). */
  remaining: number;
  pct: number;
  toNextRp: number | null;
  nextTierName: string | null;
}

export interface PlayerProgress {
  form: FormResult[];
  formWins: number;
  streak: number;
  longestStreak: number;
  bestMonthGoals: number;
  badges: PlayerBadge[];
  quest: {
    play: { value: number; target: 3 };
    score: { value: number; target: 1 };
    vote: { value: number; target: 1 };
  };
  milestone: PlayerMilestone | null;
  season: PlayerProgressSeason | null;
}

const clamp = (v: number, target: number) => Math.min(Math.max(v, 0), target);

export function derivePlayerProgress(input: PlayerProgressInput): PlayerProgress {
  const { totalGames, totalWins, totalGoals, totalMvps } = input;

  const badges: PlayerBadge[] = [
    { id: "firstWin", earned: totalWins >= 1, value: clamp(totalWins, 1), target: 1 },
    { id: "tenGames", earned: totalGames >= 10, value: clamp(totalGames, 10), target: 10 },
    { id: "everPresent", earned: input.everPresent, value: input.everPresent ? 1 : 0, target: 1 },
    { id: "firstMvp", earned: totalMvps >= 1, value: clamp(totalMvps, 1), target: 1 },
    { id: "hatTrick", earned: input.hatTrick, value: input.hatTrick ? 1 : 0, target: 1 },
    { id: "fiveMvps", earned: totalMvps >= 5, value: clamp(totalMvps, 5), target: 5 },
    { id: "fiftyGames", earned: totalGames >= 50, value: clamp(totalGames, 50), target: 50 },
    { id: "crew20", earned: input.coPlayers >= 20, value: clamp(input.coPlayers, 20), target: 20 },
  ];

  const candidates: PlayerMilestone[] = [];
  if (input.season?.tierName && input.season.toNextRp !== null && input.season.nextTierName) {
    candidates.push({
      kind: "tier",
      remaining: Math.max(1, Math.ceil(input.season.toNextRp / RP_WIN)),
      pct: input.season.pct,
      toNextRp: input.season.toNextRp,
      nextTierName: input.season.nextTierName,
    });
  }
  if (totalGames < 50) {
    candidates.push({
      kind: "games50",
      remaining: 50 - totalGames,
      pct: Math.round((totalGames / 50) * 100),
      toNextRp: null,
      nextTierName: null,
    });
  }
  if (totalMvps < 5) {
    candidates.push({
      kind: "mvp5",
      remaining: 5 - totalMvps,
      pct: Math.round((totalMvps / 5) * 100),
      toNextRp: null,
      nextTierName: null,
    });
  }
  const nextGoals = (Math.floor(totalGoals / 5) + 1) * 5;
  candidates.push({
    kind: "goals5",
    remaining: nextGoals - totalGoals,
    pct: Math.round(((totalGoals % 5) / 5) * 100),
    toNextRp: null,
    nextTierName: null,
  });

  const priority: Record<MilestoneKind, number> = { tier: 0, games50: 1, mvp5: 2, goals5: 3 };
  candidates.sort((a, b) => a.remaining - b.remaining || priority[a.kind] - priority[b.kind]);

  return {
    form: input.form,
    formWins: input.form.filter((r) => r === "W").length,
    streak: input.streak,
    longestStreak: input.longestStreak,
    bestMonthGoals: input.bestMonthGoals,
    badges,
    quest: {
      play: { value: clamp(input.questPlayedThisMonth, 3), target: 3 },
      score: { value: input.questScoredThisMonth ? 1 : 0, target: 1 },
      vote: { value: input.questVotedMvpThisMonth ? 1 : 0, target: 1 },
    },
    milestone: candidates[0] ?? null,
    season: input.season,
  };
}
