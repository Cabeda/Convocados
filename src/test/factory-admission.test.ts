import { describe, expect, it } from "vitest";
import {
  decideAdmission,
  nextReadyIssue,
  type AdmissionInput,
  type IssueRef,
  type OpenChange,
} from "../../scripts/factory/admission.ts";

const day = (n: number) => new Date(Date.UTC(2026, 11, n)).toISOString();
const issue = (number: number, createdAt: string, labels: string[] = []): IssueRef => ({ number, createdAt, labels });
const NOW = "2026-12-01T12:00:00Z";
const hoursAgo = (h: number) => new Date(Date.parse(NOW) - h * 3_600_000).toISOString();
const change = (number: number, headRefName: string, over: Partial<OpenChange> = {}): OpenChange => ({
  number, headRefName, labels: [], isDraft: false, updatedAt: hoursAgo(0.1), ...over,
});

const base: Omit<AdmissionInput, "candidate" | "issues" | "openChanges"> = {
  maxInFlight: 4,
  activeHours: 2,
  now: NOW,
};

describe("factory admission", () => {
  it("runs the oldest ready issue", () => {
    const decision = decideAdmission({
      ...base,
      candidate: 10,
      issues: [issue(12, day(3)), issue(10, day(1))],
      openChanges: [],
    });
    expect(decision).toEqual({ run: true, reason: expect.stringContaining("oldest") });
  });

  it("skips a younger issue so the queue cannot starve", () => {
    const decision = decideAdmission({
      ...base,
      candidate: 12,
      issues: [issue(12, day(3)), issue(10, day(1))],
      openChanges: [],
    });
    expect(decision.run).toBe(false);
    expect(decision.reason).toContain("#10");
  });

  it("ignores blocked issues when choosing the oldest", () => {
    const decision = decideAdmission({
      ...base,
      candidate: 12,
      issues: [issue(10, day(1), ["factory:blocked"]), issue(12, day(3))],
      openChanges: [],
    });
    expect(decision.run).toBe(true);
  });

  it("lets the next issue run when the oldest already has a Change", () => {
    // The oldest Issue is claimed, so it is not a candidate; the queue must not
    // stall behind it (it would block every younger Issue forever).
    const decision = decideAdmission({
      ...base,
      candidate: 11,
      issues: [issue(10, day(1)), issue(11, day(2))],
      openChanges: [change(90, "factory/10-fix-the-thing")],
    });
    expect(decision.run).toBe(true);
  });

  it("skips an issue that already has an open Change", () => {
    const decision = decideAdmission({
      ...base,
      candidate: 10,
      issues: [issue(10, day(1))],
      openChanges: [change(90, "factory/10-fix-the-thing")],
    });
    expect(decision).toEqual({ run: false, reason: expect.stringContaining("#90") });
  });

  it("counts only actionable Changes against the cap", () => {
    const openChanges = [
      change(1, "factory/1-a"),
      change(2, "factory/2-b"),
      change(3, "human/topic"), // a human's PR is not factory work
      change(4, "factory/4-c", { isDraft: true }),
      change(5, "factory/5-d", { labels: ["needs-human"] }),
      change(6, "factory/6-e", { labels: ["factory:blocked"] }),
      change(7, "factory/7-f", { updatedAt: hoursAgo(30) }), // stuck, runs nothing
    ];
    // 2 actionable, cap 4: room.
    expect(decideAdmission({ ...base, candidate: 10, issues: [issue(10, day(1))], openChanges }).run).toBe(true);
    // cap 2: full.
    const full = decideAdmission({
      ...base, maxInFlight: 2, candidate: 10, issues: [issue(10, day(1))], openChanges,
    });
    expect(full.run).toBe(false);
    expect(full.reason).toContain("cap 2");
  });

  it("forces a manual dispatch past FIFO but never past the cap", () => {
    const inputs = {
      candidate: 99,
      issues: [issue(10, day(1)), issue(99, day(9))],
      force: true,
    };
    expect(decideAdmission({ ...base, ...inputs, openChanges: [] }).run).toBe(true);
    expect(
      decideAdmission({ ...base, ...inputs, openChanges: [change(1, "factory/1-a"), change(2, "factory/2-b"), change(3, "factory/3-c")], maxInFlight: 3 }).run,
    ).toBe(false);
  });

  it("never forces an unqueued or held issue into implementation", () => {
    const input = { ...base, candidate: 99, force: true, openChanges: [] };
    expect(decideAdmission({ ...input, issues: [] }).run).toBe(false);
    expect(decideAdmission({ ...input, issues: [issue(99, day(9), ["factory:blocked"])] }).run).toBe(false);
  });

  it("honours the repo's own label vocabulary", () => {
    const decision = decideAdmission({
      ...base,
      candidate: 12,
      issues: [issue(10, day(1), ["agent:blocked"]), issue(12, day(3))],
      openChanges: [change(1, "factory/1-a", { labels: ["agent:blocked"] })],
      waitingOnHuman: ["needs-human", "agent:blocked"],
    });
    // #10 is blocked and the one Change is blocked too, so #12 runs with room.
    expect(decision.run).toBe(true);
  });

  it("picks the same candidate admission will accept", () => {
    const issues = [
      issue(9, day(1), ["factory:blocked"]),
      issue(10, day(2)),
      issue(11, day(3)),
    ];
    const openChanges = [change(90, "factory/10-fix")];
    expect(nextReadyIssue(issues, openChanges)?.number).toBe(11);
    expect(nextReadyIssue([], openChanges)).toBeNull();
  });

  it("says why when nothing is ready", () => {
    expect(decideAdmission({ ...base, candidate: 10, issues: [], openChanges: [] }).reason).toContain("no ready issue");
  });
});
