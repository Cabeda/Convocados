import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  decideAdmission,
  nextReadyIssue,
  pickReadyIssues,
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
    expect(decision).toEqual({ run: true, reason: expect.stringContaining("free slots") });
  });

  it("skips a younger issue so the queue cannot starve", () => {
    // At cap 4 the younger issue runs too (rank-within-slots); at cap 1 the
    // single slot belongs to the oldest ready issue.
    const decision = decideAdmission({
      ...base,
      maxInFlight: 1,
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
    expect(decideAdmission({ ...base, candidate: 10, issues: [], openChanges: [] }).reason).toContain("unoffered");
  });

  it("runs at most one risk-lane issue at a time", () => {
    const issues = [
      issue(10, day(1), ["database"]),
      issue(11, day(2), ["database"]),
      issue(12, day(3)),
    ];
    const openChanges = [change(90, "factory/10-schema")];
    const lane = { ...base, riskLabels: ["database"], issues, openChanges };
    expect(decideAdmission({ ...lane, candidate: 11 }).reason).toContain("risk lane busy");
    expect(decideAdmission({ ...lane, candidate: 12 }).run).toBe(true);
    // Force (the heartbeat's dispatch mode) bypasses FIFO rank only: a busy
    // lane still refuses, a free lane still admits past older ready issues.
    expect(decideAdmission({ ...lane, candidate: 11, force: true }).reason).toContain("risk lane busy");
    expect(decideAdmission({ ...lane, candidate: 12, force: true }).run).toBe(true);
  });

  it("picked by the heartbeat implies admitted by label admission", () => {
    // Two live leases consume two of three slots; a lane-blocked database
    // issue ahead of a plain one must not make the picker/admission disagree.
    const leasedDb: IssueRef = { ...issue(10, day(1), ["database"]), leaseAt: NOW, leaseRun: "1" };
    const leasedPlain: IssueRef = { ...issue(11, day(2)), leaseAt: NOW, leaseRun: "2" };
    const issues = [leasedDb, leasedPlain, issue(12, day(3), ["database"]), issue(13, day(4))];
    const input = { ...base, maxInFlight: 3, riskLabels: ["database"], issues, openChanges: [] };
    const picked = pickReadyIssues(input).map((i) => i.number);
    expect(picked).toEqual([13]);
    expect(decideAdmission({ ...input, candidate: 13 }).run).toBe(true);
  });

  it("a live lease blocks its issue and consumes the slot; expiry frees both", () => {
    const leased: IssueRef = { ...issue(10, day(1)), leaseAt: hoursAgo(0.5), leaseRun: "42" };
    const issues = [leased, issue(11, day(2))];
    const capOne = { ...base, maxInFlight: 1, issues, openChanges: [] };
    expect(decideAdmission({ ...capOne, candidate: 10 }).reason).toContain("leased by run 42");
    expect(decideAdmission({ ...capOne, candidate: 11 }).run).toBe(false);
    const expired: IssueRef = { ...issue(10, day(1)), leaseAt: hoursAgo(3), leaseRun: "42" };
    expect(decideAdmission({ ...capOne, issues: [expired, issue(11, day(2))], candidate: 10 }).run).toBe(true);
  });

  it("a run's own lease neither blocks its candidate nor consumes the slot", () => {
    // #2347/#2358: claim re-decides after admit leased this same run, at cap
    // 1 the only slot is its own lease. Deleting either exemption (not
    // self-blocking, not slot-occupying) declines every rescued offer.
    const own: IssueRef = { ...issue(10, day(1)), leaseAt: hoursAgo(0.5), leaseRun: "self" };
    const atCapOne = { ...base, maxInFlight: 1, issues: [own], openChanges: [] };
    expect(decideAdmission({ ...atCapOne, candidate: 10, liveRunToken: "self" }).run).toBe(true);
    expect(decideAdmission({ ...atCapOne, candidate: 10, liveRunToken: "other-run" }).run).toBe(false);
    expect(decideAdmission({ ...atCapOne, candidate: 10 }).run).toBe(false);
  });

  it("wires GITHUB_RUN_ID as the live-run token at both CLI sites", () => {
    // The exemption above is only live in production if main() passes the
    // Actions run id in: dropping either wiring site silently declines
    // every rescued offer while the pure-decision test stays green (#18).
    const runtime = readFileSync(new URL("../../scripts/factory/admission.ts", import.meta.url), "utf8");
    expect(runtime.match(/liveRunToken: process\.env\.GITHUB_RUN_ID \|\| undefined/g)).toHaveLength(2);
  });
});
