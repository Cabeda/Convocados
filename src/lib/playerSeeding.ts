/**
 * "Know this player" seeding — pure placement math, no DB.
 *
 * A group's veterans already carry a ladder (their `rating`/`mu`/`sigma`).
 * Placing a newcomer is a sorting problem, not a number-guessing problem: ask
 * "who's stronger, the newcomer or this anchor?" against the anchor nearest
 * the current estimate, fold the answer into an OpenSkill 1v1 posterior, and
 * repeat. Five informative answers (win/lose/tie) narrow a newcomer to
 * roughly a 50-point band — plenty for balanced teams, no typed ELO needed.
 * "Skip" (don't know them) never moves the estimate; it only stops that pair
 * being asked again.
 *
 * Votes are replayed from the prior on every read (see
 * `playerSeeding.server.ts`), so each anchor's posterior is snapshotted onto
 * the vote at cast time and the replay is deterministic.
 */
import { rate, rating as openskillRating, type Rating } from "openskill";
import {
  DEFAULT_MU,
  DEFAULT_RATING,
  DEFAULT_SIGMA,
  muToRating,
  ratingToMu,
} from "./skill";

export type SeedingChoice = "candidate" | "anchor" | "tie" | "skip";

/** Informative answers needed before a newcomer is seeded. */
export const SEED_VOTES_NEEDED = 5;

/** Outer clamp for a seeded rating — inside the manual-edit debates, outside normal ladders. */
export const SEED_RATING_MIN = 700;
export const SEED_RATING_MAX = 1300;

export interface AnchorInfo {
  name: string;
  rating: number;
  mu: number;
  sigma: number;
}

export interface SeedingVote {
  anchorName: string;
  anchorMu: number;
  anchorSigma: number;
  choice: SeedingChoice;
}

export interface SeedingEstimate {
  rating: number;
  mu: number;
  sigma: number;
  informativeVotes: number;
  seeded: boolean;
}

/**
 * The anchor nearest the current estimate (the binary-search step), skipping
 * names already asked about. Deterministic: ties keep the first ladder entry
 * in ascending rating order.
 */
export function pickAnchor(
  anchors: AnchorInfo[],
  estimateRating: number,
  exclude: ReadonlySet<string>,
): AnchorInfo | null {
  const sorted = [...anchors].sort((a, b) => a.rating - b.rating || a.name.localeCompare(b.name));
  let best: AnchorInfo | null = null;
  let bestDistance = Infinity;
  for (const anchor of sorted) {
    if (exclude.has(anchor.name)) continue;
    const distance = Math.abs(anchor.rating - estimateRating);
    if (distance < bestDistance) {
      best = anchor;
      bestDistance = distance;
    }
  }
  return best;
}

/** Fold every informative vote into the newcomer's OpenSkill posterior. */
export function applySeedingVotes(votes: SeedingVote[]): SeedingEstimate {
  let candidate: Rating = openskillRating({ mu: DEFAULT_MU, sigma: DEFAULT_SIGMA });
  let informativeVotes = 0;

  for (const vote of votes) {
    if (vote.choice === "skip") continue;
    const anchorRating: Rating = { mu: vote.anchorMu, sigma: vote.anchorSigma };
    if (vote.choice === "candidate") {
      candidate = rate([[candidate], [anchorRating]], { score: [1, 0] })[0][0];
    } else if (vote.choice === "anchor") {
      candidate = rate([[anchorRating], [candidate]])[1][0];
    } else {
      candidate = rate([[candidate], [anchorRating]], { score: [1, 1] })[0][0];
    }
    informativeVotes += 1;
  }

  const unclamped = muToRating(candidate.mu);
  const clampedRating = Math.min(SEED_RATING_MAX, Math.max(SEED_RATING_MIN, unclamped));
  const mu = clampedRating === unclamped ? candidate.mu : ratingToMu(clampedRating);
  return {
    rating: clampedRating,
    mu,
    sigma: candidate.sigma,
    informativeVotes,
    seeded: informativeVotes >= SEED_VOTES_NEEDED,
  };
}

/** The prior a player with no rating row yet carries into seeding. */
export const SEED_PRIOR = { mu: DEFAULT_MU, sigma: DEFAULT_SIGMA, rating: DEFAULT_RATING };
