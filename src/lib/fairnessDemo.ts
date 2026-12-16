/**
 * Landing fairness demo — pure, no DB, no network.
 *
 * The proof a visitor sees before signing up: with the same ten players and
 * skills, how far a random 5v5 split sits from a 50% win chance (Δ, in
 * percentage points, averaged over every possible split) versus the balanced
 * draw Convocados itself makes. The balanced side reuses the app's own
 * `stableBalance` fresh draw and `teamBalanceView` (same win-chance maths and
 * the same 45–55% band the event page shows), so the demo can never promise a
 * fairness the product does not deliver.
 */
import { stableBalance, teamBalanceView, winChance, type RatedPlayer } from "./teamBalance";

export const DEMO_PLAYER_COUNT = 10;
export const DEMO_MIN_SKILL = 1;
export const DEMO_MAX_SKILL = 10;

/** What a visitor types for one demo player: a name and a 1–10 skill. */
export interface DemoPlayerInput {
  name: string;
  skill: number;
}

export type DemoValidation =
  | { ok: true; players: RatedPlayer[] }
  | { ok: false; reason: "count" | "blank" | "duplicate" };

/**
 * Map a 1–10 skill pick onto the rating scale the balancer prices with.
 * Skill 5.5 is an average player (1000); one step is 80 rating points.
 * Out-of-range picks clamp to the ends so a stray slider value can never
 * produce an extreme rating.
 */
export function skillToRating(skill: number): number {
  const clamped = Math.min(DEMO_MAX_SKILL, Math.max(DEMO_MIN_SKILL, Math.round(skill)));
  return 1000 + (clamped - 5.5) * 80;
}

/**
 * Validate the ten demo rows and convert them to rated players. Names are
 * trimmed; blank names and duplicates (ignoring case and surrounding space)
 * cannot be priced, so the tap stays disabled until they are fixed.
 */
export function validateDemoPlayers(inputs: readonly DemoPlayerInput[]): DemoValidation {
  if (inputs.length !== DEMO_PLAYER_COUNT) return { ok: false, reason: "count" };
  const names = inputs.map((input) => input.name.trim());
  if (names.some((name) => name === "")) return { ok: false, reason: "blank" };
  const seen = new Set<string>();
  for (const name of names) {
    const key = name.toLowerCase();
    if (seen.has(key)) return { ok: false, reason: "duplicate" };
    seen.add(key);
  }
  return {
    ok: true,
    players: inputs.map((input, i) => ({ name: names[i], rating: skillToRating(input.skill) })),
  };
}

export interface FairnessDemoResult {
  /** Mean |win chance − 50%| over every unordered split, in percentage points. */
  randomDelta: number;
  /** |win chance − 50%| of the balanced draw, in percentage points. */
  balancedDelta: number;
  /** Team one's win chance under the balanced draw, 0..1. */
  balancedChance: number;
  /** Win chance per balanced side in whole percent, summing to 100. */
  balancedPercent: [number, number];
  /** Inside the 45–55% balance band, judged on the shown percentages. */
  balanced: boolean;
  /** Player names per balanced side. */
  teams: [string[], string[]];
  /** How many unordered splits the random average covers. */
  splitsConsidered: number;
}

/**
 * Price a set of rated players two ways. Random Δ enumerates every
 * unordered split of equal size (player zero is pinned to team one so a
 * split and its mirror count once — 126 splits for the 10-player demo);
 * balanced Δ is the app's own fresh `stableBalance` draw.
 *
 * Any even player count works; the demo UI always passes ten.
 */
export function fairnessDemo(
  players: readonly RatedPlayer[],
  teamNames: [string, string] = ["Team 1", "Team 2"],
): FairnessDemoResult {
  if (players.length < 2 || players.length % 2 !== 0) {
    throw new RangeError(`fairnessDemo needs an even player count of at least 2, got ${players.length}`);
  }
  const half = players.length / 2;
  let total = 0;
  let splits = 0;
  for (let mask = 0; mask < (1 << players.length); mask++) {
    if ((mask & 1) === 0) continue;
    let bits = 0;
    for (let i = 0; i < players.length; i++) {
      if ((mask & (1 << i)) !== 0) bits += 1;
    }
    if (bits !== half) continue;
    const one: number[] = [];
    const two: number[] = [];
    players.forEach((player, i) => {
      if ((mask & (1 << i)) !== 0) one.push(player.rating);
      else two.push(player.rating);
    });
    total += Math.abs(winChance(one, two) - 0.5) * 100;
    splits += 1;
  }

  const draw = stableBalance(players, new Map(), teamNames);
  const ratings = new Map(players.map((p) => [p.name, p.rating]));
  const view = teamBalanceView(draw.teams.map((team) => ({ members: team.players })), ratings);
  // An even count of at least two always yields two non-empty sides, so the
  // view exists; treat its absence as a broken invariant, not a blank result.
  if (!view) throw new Error("fairnessDemo: balanced draw produced an empty side");

  return {
    randomDelta: total / splits,
    balancedDelta: Math.abs(draw.chance - 0.5) * 100,
    balancedChance: draw.chance,
    balancedPercent: view.percent,
    balanced: view.balanced,
    teams: [
      draw.teams[0].players.map((p) => p.name),
      draw.teams[1].players.map((p) => p.name),
    ],
    splitsConsidered: splits,
  };
}
