import { describe, expect, it, vi } from "vitest";
import { currentFailures, loadCheckEvidence, type CheckRunEvidence } from "../../scripts/factory/check-evidence.ts";

const head = "a".repeat(40);
function check(conclusion: string | null, createdAt: string, workflow = "links", app = "actions"): CheckRunEvidence {
  return { __typename: "CheckRun", name: "PR Links Issue", conclusion,
    status: conclusion ? "COMPLETED" : "QUEUED", startedAt: null, completedAt: null,
    detailsUrl: `https://github.com/o/r/actions/runs/${createdAt === "2026-12-06T03:37:34Z" ? "1" : "2"}`,
    checkSuite: { app: { id: app, slug: "github-actions" }, workflowRun: { id: createdAt, createdAt, workflow: { id: workflow, name: workflow } } } };
}
const old = "2026-12-06T03:37:34Z", newer = "2026-12-06T03:37:35Z";

describe("repair check evidence", () => {
  it("does not spend a repair on the PR2154 cancelled check after its replacement passed", () => {
    expect(currentFailures([check("CANCELLED", old), check("SUCCESS", newer)])).toEqual([]);
    expect(currentFailures([check("SUCCESS", newer), check("CANCELLED", old)])).toEqual([]);
  });
  it("waits for a newer queued replacement but acts when that replacement fails", () => {
    expect(currentFailures([check("FAILURE", old), check(null, newer)])).toEqual([]);
    expect(currentFailures([check(null, old), check("FAILURE", newer)])[0]).toContain("FAILURE");
  });
  it("keeps independent failures and never lets another workflow or App erase one", () => {
    for (const replacement of [check("SUCCESS", newer, "other"), check("SUCCESS", newer, "links", "other")]) {
      expect(currentFailures([check("FAILURE", old), replacement])).toHaveLength(1);
      expect(currentFailures([check("FAILURE", old), replacement])[0]).toContain("https://github.com/o/r/actions/runs/1");
    }
    expect(currentFailures([check("FAILURE", old), { ...check("ERROR", newer), name: "CI" }])).toHaveLength(2);
  });
  it("does not infer freshness from completion time or array order when generation evidence is ambiguous", () => {
    const failure = check("FAILURE", old), success = check("SUCCESS", old);
    success.completedAt = "2026-12-06T04:00:00Z";
    expect(currentFailures([failure, success])).toHaveLength(1);
    expect(currentFailures([check("FAILURE", "invalid"), check("SUCCESS", newer)])).toHaveLength(1);
    expect(currentFailures([{ ...failure, checkSuite: null }, success])).toHaveLength(1);
  });
  it("uses check starts within a rerun of the same workflow run, and retains an unorderable queued retry", () => {
    const failure = { ...check("FAILURE", old), startedAt: "2026-12-06T03:37:01Z" };
    const success = { ...check("SUCCESS", old), startedAt: "2026-12-06T03:38:00Z" };
    expect(currentFailures([failure, success])).toEqual([]);
    expect(currentFailures([failure, check(null, old)])).toHaveLength(1);
  });
  it("keeps legacy statuses separate by publisher and from named check runs", () => {
    const status = (state: string, createdAt: string, login = "publisher") => ({ __typename: "StatusContext" as const, context: "PR Links Issue", state, createdAt, creator: { login } });
    expect(currentFailures([status("FAILURE", old), status("SUCCESS", newer)])).toEqual([]);
    expect(currentFailures([status("FAILURE", old), status("SUCCESS", newer, "other")])).toHaveLength(1);
    expect(currentFailures([check("FAILURE", old), status("SUCCESS", newer)])).toHaveLength(1);
  });
  it("fetches every evidence page for the captured commit and stops on incomplete API data", () => {
    let calls = 0;
    const run = vi.fn((_args: string[]) => ({ data: { repository: { object: { oid: head, statusCheckRollup: { contexts: {
      nodes: ++calls === 1 ? [check("CANCELLED", old)] : [check("SUCCESS", newer)],
      pageInfo: { hasNextPage: calls === 1, endCursor: "next" },
    } } } } } }));
    expect(currentFailures(loadCheckEvidence("other/consumer", head, run))).toEqual([]);
    expect(run.mock.calls).toHaveLength(2);
    expect(run.mock.calls[0][0]).toContain(`oid=${head}`);
    expect(run.mock.calls[1][0]).toContain("endCursor=next");
    expect(() => loadCheckEvidence("other/consumer", head, () => ({ errors: [{ message: "denied" }] }))).toThrow();
    expect(() => loadCheckEvidence("other/consumer", head, () => ({ data: { repository: { object: { oid: "b".repeat(40), statusCheckRollup: null } } } }))).toThrow();
    expect(() => loadCheckEvidence("other/consumer", head, () => ({ data: { repository: { object: { oid: head, statusCheckRollup: {
      contexts: { nodes: [], pageInfo: { hasNextPage: true, endCursor: null } },
    } } } } }))).toThrow("pagination");
  });
});
