/**
 * Retained work is continued, not paid for twice.
 *
 * #1771 was implemented from scratch three times (2026-11-27, 12-01, 12-07)
 * because a Blocked run's branch was preserved and then ignored. This picks
 * that branch deterministically, so the retry starts where the last attempt
 * stopped; an ambiguous set stays a human decision.
 */
import { describe, expect, it } from "vitest";
import { resumeBranch } from "../../scripts/factory/resume-branch";

describe("the branch a retry continues", () => {
  it("continues the Issue's own live branch, not a delivery copy", () => {
    expect(
      resumeBranch(
        ["refs/heads/factory/1771-webhooks", "refs/heads/factory/1771-webhooks-delivery-123"],
        1771,
      ),
    ).toEqual({ branch: "factory/1771-webhooks", ambiguous: [] });
  });

  it("starts fresh when nothing was retained", () => {
    expect(resumeBranch(["refs/heads/main", "refs/heads/factory/1800-other"], 1771)).toEqual({
      branch: null,
      ambiguous: [],
    });
  });

  it("refuses to choose between two live branches", () => {
    expect(
      resumeBranch(["refs/heads/factory/1771-b", "refs/heads/factory/1771-a"], 1771),
    ).toEqual({ branch: null, ambiguous: ["factory/1771-a", "factory/1771-b"] });
  });

  it("falls back to the newest delivery copy when that is all that survives", () => {
    expect(
      resumeBranch(
        ["refs/heads/factory/1771-x-delivery-10", "refs/heads/factory/1771-x-delivery-99"],
        1771,
      ),
    ).toEqual({ branch: "factory/1771-x-delivery-99", ambiguous: [] });
  });
});
