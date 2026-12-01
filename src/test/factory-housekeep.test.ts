import { describe, expect, it } from "vitest";
import {
  behindBase,
  closableSweeperIssues,
  roundsSpent,
  type Change,
} from "../../scripts/factory/housekeep.ts";

const change = (over: Partial<Change> = {}): Change => ({
  number: 1,
  reviewDecision: "CHANGES_REQUESTED",
  labels: [],
  mergeStateStatus: "CLEAN",
  headRefName: "factory/10-thing",
  attempts: 0,
  ...over,
});

describe("housekeeping rules", () => {
  it("closes a Sweeper Issue once its pull request is merged or closed", () => {
    const issues = [
      { number: 11, title: "[Sweeper] PR #90 stuck: red for 2 days" },
      { number: 12, title: "[Sweeper] PR #91 stuck: no activity" },
      { number: 13, title: "[QA] not a sweeper issue" },
    ];
    const pulls = [
      { number: 90, state: "MERGED" as const },
      { number: 91, state: "OPEN" as const },
    ];
    expect(closableSweeperIssues(issues, pulls)).toEqual([
      { number: 11, title: "[Sweeper] PR #90 stuck: red for 2 days", pr: 90 },
    ]);
  });

  it("treats an unknown pull request as resolved rather than leaving the Issue open", () => {
    const issues = [{ number: 11, title: "[Sweeper] PR #404 stuck: gone" }];
    expect(closableSweeperIssues(issues, [])).toHaveLength(1);
  });

  it("marks a Change needs-human only when the rounds are spent and it is refused", () => {
    expect(roundsSpent(change({ attempts: 3 }))).toBe(true);
    expect(roundsSpent(change({ attempts: 2 }))).toBe(false);
    expect(roundsSpent(change({ attempts: 9, reviewDecision: "APPROVED" }))).toBe(false);
    expect(roundsSpent(change({ attempts: 3, reviewDecision: "REVIEW_REQUIRED" }))).toBe(false);
  });

  it("updates only agent Changes that are merely behind", () => {
    expect(behindBase(change({ mergeStateStatus: "BEHIND" }))).toBe(true);
    expect(behindBase(change({ mergeStateStatus: "BEHIND", headRefName: "human/topic" }))).toBe(false);
    expect(behindBase(change({ mergeStateStatus: "DIRTY" }))).toBe(false);
  });
});
