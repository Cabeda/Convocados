/**
 * The landing page's fairness proof — pure, DB-free and, crucially, random-free.
 *
 * A visitor types ten names and a 1–10 skill for each, then taps once. The
 * proof compares two ways of splitting those ten players into two teams of
 * five:
 *
 *  - Random: the mean |win chance − 50%| over all 126 unordered 5v5 splits.
 *  - Balanced: the app's own `stableBalance` fresh draw, priced by the same
 *    `teamBalanceView` the event page uses.
 *
 * "Random" is the exact mean over the whole split space, never a sampled
 * draw: the number is reproducible and cannot cherry-pick a lucky split.
 * No caller may inject a random source here, so a refresh cannot change the
 * proof a visitor just saw.
 */
import { stableBalance, teamBalanceView, winChance, type RatedPlayer } from "./teamBalance";

export const DEMO_PLAYER_COUNT = 10;
export const MIN_SKILL = 1;
export const MAX_SKILL = 10;

/** One skill step is 100 ELO points, centred so a 5.5 averages to 1000. */
export function skillToRating(skill: number): number {
  return 1000 + (skill - 5.5) * 100;
}

export interface DemoPlayer {
  name: string;
  skill: number;
}

export interface FairnessProof {
  /** Mean |win chance − 50| over all unordered 5v5 splits, in whole percent. */
  randomDelta: number;
  /** |win chance − 50| of the balanced draw, in whole percent. */
  balancedDelta: number;
  /** Balanced draw's displayed win chances [team one, team two], summing to 100. */
  winPercent: [number, number];
  /** Inside the app's balance band, judged on the percentages as shown. */
  balanced: boolean;
  /** The balanced draw's two sides (names in input order). */
  teams: [string[], string[]];
}

/**
 * All 126 unordered 5v5 splits of ten players. Keeping player zero on side A
 * makes each unordered split appear exactly once; B is the complement.
 */
export function allFiveVsFiveSplits(players: readonly RatedPlayer[]): Array<[RatedPlayer[], RatedPlayer[]]> {
  if (players.length !== DEMO_PLAYER_COUNT) return [];
  const [first, ...rest] = players;
  const splits: Array<[RatedPlayer[], RatedPlayer[]]> = [];
  const chosen: RatedPlayer[] = [];
  const walk = (start: number) => {
    if (chosen.length === DEMO_PLAYER_COUNT / 2 - 1) {
      const a = [first, ...chosen];
      const inA = new Set(a.map((p) => p.name));
      splits.push([a, rest.filter((p) => !inA.has(p.name))]);
      return;
    }
    for (let i = start; i < rest.length; i++) {
      chosen.push(rest[i]);
      walk(i + 1);
      chosen.pop();
    }
  };
  walk(0);
  return splits;
}

/**
 * The fairness proof for ten named players. Null for any other roster size so
 * the component never divides by zero on a half-filled form.
 */
export function computeFairnessDemo(players: readonly DemoPlayer[]): FairnessProof | null {
  if (players.length !== DEMO_PLAYER_COUNT) return null;
  const rated: RatedPlayer[] = players.map((p) => ({ name: p.name, rating: skillToRating(p.skill) }));
  const splits = allFiveVsFiveSplits(rated);
  const randomDelta = Math.round(
    (splits.reduce((sum, [a, b]) => sum + Math.abs(winChance(a.map((p) => p.rating), b.map((p) => p.rating)) - 0.5), 0) / splits.length) * 100,
  );

  const balanced = stableBalance(rated, new Map(), ["A", "B"]);
  const ratings = new Map(rated.map((p) => [p.name, p.rating]));
  const view = teamBalanceView(
    balanced.teams.map((team) => ({ members: team.players.map((p) => ({ name: p.name })) })),
    ratings,
  )!;
  return {
    randomDelta,
    balancedDelta: Math.abs(view.percent[0] - 50),
    winPercent: [view.percent[0], view.percent[1]],
    balanced: view.balanced,
    teams: [
      balanced.teams[0].players.map((p) => p.name),
      balanced.teams[1].players.map((p) => p.name),
    ] as [string[], string[]],
  };
}
