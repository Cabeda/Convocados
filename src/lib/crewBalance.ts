/**
 * Dead-simple Crew balance readout: one average per Crew and the spread
 * between the strongest and the weakest. No expected-win model, no score.
 */

/** Rounded average Rating of a Crew, or null when it has no rated member. */
export function crewAverageRating(ratings: readonly number[]): number | null {
  if (ratings.length === 0) return null;
  return Math.round(ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length);
}

export type CrewRatingSpread = {
  strongest: number;
  weakest: number;
  spread: number;
};

/** Strongest/weakest Crew averages and their difference; null with fewer than two rated Crews. */
export function crewRatingSpread(averages: ReadonlyArray<number | null>): CrewRatingSpread | null {
  const rated = averages.filter((average): average is number => average !== null);
  if (rated.length < 2) return null;
  const strongest = Math.max(...rated);
  const weakest = Math.min(...rated);
  return { strongest, weakest, spread: strongest - weakest };
}
