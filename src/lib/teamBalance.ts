/**
 * Stable balanced draw — pure, no DB.
 *
 * A balanced draw used to re-split everyone from scratch on every join or
 * leave, so the teams reshuffled all week. Here the previous lineup is the
 * starting point: players keep their side, newcomers fill the side that needs
 * them, and players are swapped only while the predicted result sits outside
 * the balance band. Balance is the same team-vs-team expected score that
 * prices Season Rank (ADR 0056), so "even" means the same thing everywhere.
 */
import { expectedScore } from "./elo";
import type { Imatch } from "./random";
import { canonicalSnapshotName } from "./snapshotParticipants";

/** Teams count as balanced when each side's win chance is within 50% ± this. */
export const BALANCE_BAND = 0.05;

export interface RatedPlayer {
  name: string;
  rating: number;
}

export interface StableBalanceResult {
  teams: Imatch[];
  /** Team one's win chance, 0..1. */
  chance: number;
  /** Players who switched from the side they had in `previous`. */
  moved: number;
}

const avg = (ratings: number[]) => (ratings.length ? ratings.reduce((s, r) => s + r, 0) / ratings.length : 1000);

/** Team one's chance to beat team two, from the team rating averages. */
export function winChance(teamOne: number[], teamTwo: number[]): number {
  return expectedScore(avg(teamOne), avg(teamTwo));
}

/**
 * Balance `players` into two sides, changing `previous` (name → side index)
 * as little as possible. Each side differs in size by at most one.
 */
export function stableBalance(
  players: readonly RatedPlayer[],
  previous: ReadonlyMap<string, 0 | 1>,
  teamNames: [string, string],
): StableBalanceResult {
  const rating = new Map(players.map((p) => [p.name, p.rating]));
  const sides: [string[], string[]] = [[], []];
  const newcomers: RatedPlayer[] = [];
  for (const p of players) {
    const prior = previous.get(p.name);
    if (prior === undefined) newcomers.push(p);
    else sides[prior].push(p.name);
  }

  const ratingsOf = (s: string[]) => s.map((n) => rating.get(n) ?? 1000);
  const chanceOf = () => winChance(ratingsOf(sides[0]), ratingsOf(sides[1]));
  const gap = () => Math.abs(chanceOf() - 0.5);

  // Newcomers, strongest first, go to the smaller side, or the weaker one on a tie.
  for (const p of [...newcomers].sort((a, b) => b.rating - a.rating || a.name.localeCompare(b.name))) {
    const target = sides[0].length !== sides[1].length
      ? (sides[0].length < sides[1].length ? 0 : 1)
      : (chanceOf() <= 0.5 ? 0 : 1);
    sides[target].push(p.name);
  }

  // A leaver can leave the sides lopsided: move the player whose move balances best.
  while (Math.abs(sides[0].length - sides[1].length) > 1) {
    const from = sides[0].length > sides[1].length ? 0 : 1;
    let best = -1;
    let bestGap = Infinity;
    sides[from].forEach((name, i) => {
      sides[from].splice(i, 1);
      sides[1 - from].push(name);
      const g = gap();
      sides[1 - from].pop();
      sides[from].splice(i, 0, name);
      if (g < bestGap) { bestGap = g; best = i; }
    });
    sides[1 - from].push(...sides[from].splice(best, 1));
  }

  // Swap one pair at a time, the pair that helps most, until inside the band.
  while (gap() > BALANCE_BAND) {
    const before = gap();
    let bestSwap: [number, number] | null = null;
    let bestGap = before;
    for (let i = 0; i < sides[0].length; i++) {
      for (let j = 0; j < sides[1].length; j++) {
        [sides[0][i], sides[1][j]] = [sides[1][j], sides[0][i]];
        const g = gap();
        [sides[0][i], sides[1][j]] = [sides[1][j], sides[0][i]];
        if (g < bestGap) { bestGap = g; bestSwap = [i, j]; }
      }
    }
    if (!bestSwap) break;
    const [i, j] = bestSwap;
    [sides[0][i], sides[1][j]] = [sides[1][j], sides[0][i]];
  }

  const moved = players.filter((p) => {
    const prior = previous.get(p.name);
    return prior !== undefined && !sides[prior].includes(p.name);
  }).length;

  return {
    teams: sides.map((names, i) => ({
      team: teamNames[i],
      players: names.map((name, order) => ({ name, order })),
    })),
    chance: chanceOf(),
    moved,
  };
}

export interface TeamBalanceView {
  /** Win chance per side in whole percent, summing to 100. */
  percent: [number, number];
  /** Inside the balance band. */
  balanced: boolean;
}

/**
 * The team view's balance line for a two-team draw. Shows no single player's
 * rating, so it is safe to show to everyone. Null unless both sides have players.
 */
export function teamBalanceView(
  teams: readonly { members: readonly { name: string }[] }[],
  ratings: ReadonlyMap<string, number>,
): TeamBalanceView | null {
  if (teams.length !== 2 || teams.some((t) => t.members.length === 0)) return null;
  // Exact row first; a case-variant row (snapshot casing) counts only when it
  // is the one row with that normalized name — the same resolution the
  // rating writer and formation draws use, so the displayed balance cannot
  // disagree with the draw that was actually made.
  const ratingKeys = [...ratings.keys()];
  const of = (i: number) => teams[i].members.map((m) => ratings.get(canonicalSnapshotName(m.name, [ratingKeys])) ?? 1000);
  const chance = winChance(of(0), of(1));
  const one = Math.round(chance * 100);
  // Judge the percentages as shown, so "45% · 55%" never reads as unbalanced.
  return { percent: [one, 100 - one], balanced: Math.abs(one - 50) <= BALANCE_BAND * 100 };
}
