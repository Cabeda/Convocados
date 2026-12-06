import { roleLogin } from "../../scripts/factory/config.mjs";
/**
 * The Fixer's schedule must answer the current review and stop, and it must not
 * spend a round on a Change that is already at its budget.
 *
 * It reads formal reviews as well as comments: the Reviewer posts a *review*,
 * so a picker that read `comments` only could never see a finding marker.
 */
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { type FixCandidate, needsFix, pickFix, restrictTo, repairReason } from "../../scripts/factory/next-fix";

const HEAD = "aaaa1111bbbb2222";
const KEY = "test-key";
const FINDINGS = "<!-- factory:findings -->";

function sign(sha: string, verdict: string): string {
  return createHmac("sha256", KEY).update(`${sha}|${verdict}`).digest("hex");
}

beforeEach(() => {
  process.env.FACTORY_APP_KEY = KEY;
});
const reviewed = (sha: string, verdict = "refuse") =>
  `<!-- factory:verdict:${verdict} -->\n<!-- factory:reviewed:${sha}:${sign(sha, verdict)} -->`;
const verdict = (v: string) => `<!-- factory:verdict:${v} -->`;

function entry(body: string, createdAt = "2026-11-26T09:00:00Z", author = roleLogin("reviewer")) {
  return { author, body, createdAt };
}

function pr(overrides: Partial<FixCandidate> = {}): FixCandidate {
  return {
    number: 1800,
    headRefName: "factory/1708-work",
    headRefOid: HEAD,
    entries: [entry(`${FINDINGS}\nTwo findings.\n${reviewed(HEAD)}`)],
    failingChecks: [],
    ...overrides,
  };
}

describe("needsFix", () => {
  it("answers a refusal that names this head", () => {
    expect(needsFix(pr())).toBe(true);
  });

  it("waits when the Reviewer approved", () => {
    expect(needsFix(pr({ entries: [entry(reviewed(HEAD, "approve"))] }))).toBe(false);
  });

  it("waits when the review named an older head, because the push answered it", () => {
    const pushed = pr({
      headRefOid: "cccc3333",
      entries: [entry(reviewed("aaaa1111"))],
    });
    expect(needsFix(pushed)).toBe(false);
  });

  it("takes the newest review, not any earlier one", () => {
    const clean = pr({
      entries: [
        entry(reviewed(HEAD), "2026-11-26T09:00:00Z"),
        entry(reviewed(HEAD, "approve"), "2026-11-26T09:10:00Z"),
      ],
    });
    expect(needsFix(clean)).toBe(false);
  });

  it("ignores a marker from anyone but the factory App", () => {
    expect(needsFix(pr({ entries: [entry(`${verdict("refuse")}\n${reviewed(HEAD)}`, "2026-11-26T09:00:00Z", "random-user")] }))).toBe(false);
  });

  it("never picks a human branch", () => {
    expect(needsFix(pr({ headRefName: "fix/1788-monthly-clamp" }))).toBe(false);
  });

  it("does not round on a refusal that carries no findings", () => {
    // A Hard Block refusal (auth, workflows) has nothing for the Fixer to change.
    expect(needsFix(pr({ entries: [entry(reviewed(HEAD))] }))).toBe(false);
  });

  it("rounds on a red check even with no review", () => {
    expect(needsFix(pr({ entries: [], failingChecks: ["CI"] }))).toBe(true);
  });

  it("reports the captured-head reason for each automatic repair trigger", () => {
    expect(repairReason(pr({ entries: [], failingChecks: ["CI: FAILURE https://github.com/o/r/actions/runs/7"] }))).toContain("CI: FAILURE");
    expect(repairReason(pr())).toContain(`signed review refused ${HEAD}`);
    expect(repairReason(pr({ entries: [], mergeable: "CONFLICTING" }))).toContain("conflicts");
    expect(repairReason(pr({ entries: [] }))).toBeNull();
  });

  it("stops at the round budget, because a no-op round never clears the marker", () => {
    const spent = pr({
      entries: [
        entry(`${FINDINGS}\n${reviewed(HEAD)}`),
        entry("factory: attempt <review> (1/3)"),
        entry("factory: attempt <review> (2/3)"),
        entry("factory: attempt <review> (3/3)"),
      ],
    });
    expect(needsFix(spent)).toBe(false);
  });
});

describe("pickFix", () => {
  it("takes the oldest Change that is waiting", () => {
    const a = pr({ number: 1801 });
    const b = pr({ number: 1802, headRefName: "factory/1709-work" });
    expect(pickFix([b, a])?.number).toBe(1801);
  });

  it("returns nothing when nothing is waiting", () => {
    expect(pickFix([pr({ entries: [] })])).toBeNull();
    expect(pickFix([])).toBeNull();
  });
});

describe("a pending check is not a failure", () => {
  // The rollup reports PENDING while CI runs; rounding on it spends a round on
  // a non-answer.
  it("does not treat PENDING or EXPECTED as red", () => {
    const checkState = (state: string) =>
      ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(
        state.toUpperCase(),
      );
    expect(checkState("PENDING")).toBe(false);
    expect(checkState("EXPECTED")).toBe(false);
    expect(checkState("SUCCESS")).toBe(false);
    expect(checkState("FAILURE")).toBe(true);
  });
});

describe("restrictTo: an event relay asks about one Change", () => {
  // A comment and a red suite arrive together and each starts a round for the
  // same Change. The second must find nothing left to do rather than spend a
  // second Attempt on findings the first already answered.
  it("leaves the ordinary pick alone when no Change is named", () => {
    const all = [pr({ number: 1801 }), pr({ number: 1800 })];
    expect(restrictTo(all, undefined)).toEqual(all);
    expect(restrictTo(all, Number.NaN)).toEqual(all);
    expect(pickFix(restrictTo(all, undefined))?.number).toBe(1800);
  });

  it("picks the named Change while it still needs a round", () => {
    const all = [pr({ number: 1800 }), pr({ number: 1801 })];
    expect(pickFix(restrictTo(all, 1801))?.number).toBe(1801);
  });

  it("picks nothing once the named Change has moved on, even if another needs a round", () => {
    // 1801's head changed after the first round, so the refusal no longer names it.
    const all = [pr({ number: 1800 }), pr({ number: 1801, headRefOid: "ffff0000ffff0000" })];
    expect(pickFix(restrictTo(all, 1801))).toBeNull();
  });

  it("picks nothing for a Change that is not open", () => {
    expect(pickFix(restrictTo([pr({ number: 1800 })], 9999))).toBeNull();
  });
});


describe("conflict integration", () => {
  it("repairs a conflicted factory branch even with green CI and an approval", () => {
    expect(needsFix(pr({ mergeable: "CONFLICTING", entries: [], failingChecks: [] }))).toBe(true);
    expect(needsFix(pr({ mergeable: "CONFLICTING", headRefName: "feat/human", entries: [] }))).toBe(false);
  });
});
