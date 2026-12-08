import { describe, expect, it } from "vitest";
import { crewAverageRating, crewRatingSpread } from "~/lib/crewBalance";

describe("crewBalance", () => {
  it("rounds the average rating of a Crew, null when empty", () => {
    expect(crewAverageRating([])).toBeNull();
    expect(crewAverageRating([1000])).toBe(1000);
    expect(crewAverageRating([1000, 1001])).toBe(1001);
    expect(crewAverageRating([1000, 1001, 1002])).toBe(1001);
  });

  it("reports the spread between the strongest and weakest Crew averages", () => {
    expect(crewRatingSpread([null, 1200])).toBeNull();
    expect(crewRatingSpread([1200, 1100, null, 1000])).toEqual({ strongest: 1200, weakest: 1000, spread: 200 });
  });
});
