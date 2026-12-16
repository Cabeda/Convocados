import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = process.cwd();

describe("owner decisions run outside advisory housekeeping", () => {
  type Job = {
    needs?: unknown;
    if?: string;
    concurrency?: { group?: string; "cancel-in-progress"?: boolean };
    permissions?: Record<string, string>;
    outputs?: Record<string, string>;
    strategy?: { "fail-fast"?: boolean; "max-parallel"?: number; matrix?: { issue?: string } };
    steps: Array<{ id?: string; name?: string; if?: string; run?: string; uses?: string; with?: Record<string, string>; env?: Record<string, string>; "continue-on-error"?: boolean }>;
  };
  const workflow = () => parse(readFileSync(path.join(root, ".github/workflows/factory-decisions.yml"), "utf8")) as {
    on: { issue_comment: { types?: string[] }; pull_request_target: { types?: string[] }; issues: { types?: string[] }; schedule?: Array<{ cron: string }>; workflow_dispatch: { inputs: { issue: { required: boolean } } } };
    jobs: Record<string, Job>;
  };

  it("uses the resolved target lock for both event and sweep paths, without an agent", () => {
    const doc = workflow();
    expect(doc.on.issue_comment.types).toEqual(["created"]);
    expect(doc.on.pull_request_target.types).toEqual(["labeled"]);
    expect(doc.on.issues.types).toEqual(["labeled"]);
    expect(doc.on.schedule?.[0]?.cron).toBe("2,17,32,47 * * * *");
    expect(doc.on.workflow_dispatch.inputs.issue.required).toBe(false);
    expect(doc.jobs.decide.needs).toBe("pick");
    expect(doc.jobs.decide.concurrency?.group).toContain("matrix.issue");
    expect(JSON.stringify(doc.jobs)).not.toMatch(/opencode|prisma|pnpm/);
    const janitor = readFileSync(path.join(root, ".github/workflows/factory-janitor.yml"), "utf8");
    expect(janitor).not.toContain("node scripts/factory/decisions.ts");
  });

  it("verifies receipts with the existing key only in trusted decision jobs", () => {
    const doc = workflow();
    const expected = "${{ secrets.FACTORY_REVIEW_KEY || secrets.FACTORY_APP_KEY }}";
    for (const job of [doc.jobs.pick, doc.jobs.decide]) {
      const step = job.steps.find(item => item.run?.startsWith("node scripts/factory/decisions.ts"));
      expect(step?.env?.FACTORY_APP_KEY).toBe(expected);
      expect(job.steps.find(item => item.uses?.startsWith("actions/checkout"))?.with?.ref).toBe("${{ github.event.repository.default_branch }}");
    }
    expect(JSON.stringify(doc.jobs.wake)).not.toContain("secrets.");
  });

  it("wakes roles only after a validated resume, using the workflow token", () => {
    const doc = workflow();
    const job = doc.jobs.wake;
    expect(job.needs).toEqual(["pick", "decide"]);
    expect(job.concurrency?.group).toBe(doc.jobs.decide.concurrency?.group);
    expect(JSON.stringify(job)).not.toContain("secrets.");
    expect(doc.jobs.decide.permissions?.actions).toBeUndefined();
    const decisionIndex = job.steps.findIndex(step => step.id === "decisions");
    const wakeIndex = job.steps.findIndex(step => step.run?.includes("scripts/factory/wake.sh"));
    expect(decisionIndex).toBeGreaterThanOrEqual(0);
    expect(wakeIndex).toBeGreaterThan(decisionIndex);
    expect(job.steps[wakeIndex].if).toBe("steps.decisions.outputs.resumed == 'true'");
    expect(job.steps[wakeIndex].env?.GH_TOKEN).toBe("${{ github.token }}");
    const completeIndex = job.steps.findIndex(step => step.run?.includes("decisions.ts --complete"));
    expect(completeIndex).toBeGreaterThan(wakeIndex);
    for (const step of job.steps.filter(item => item.uses?.startsWith("actions/checkout"))) {
      expect(step.with?.ref).toBe("${{ github.event.repository.default_branch }}");
    }
  });

  it("wires pick outputs, matrices, run flags, token bindings and concurrency", () => {
    const doc = workflow();
    expect(doc.jobs.pick.outputs?.targets, "pick exposes its step output to decide/wake").toBe("${{ steps.pick.outputs.targets }}");
    expect(doc.jobs.pick.steps.find(step => step.run?.startsWith("node scripts/factory/decisions.ts"))?.id).toBe("pick");
    expect(doc.jobs.pick.steps.find(step => step.id === "pick")?.run).toBe("node scripts/factory/decisions.ts --pick");
    for (const name of ["decide", "wake"] as const) {
      expect(doc.jobs[name].strategy?.matrix?.issue, `${name} matrix resolves the pick targets`)
        .toBe("${{ fromJSON(needs.pick.outputs.targets) }}");
      expect(doc.jobs[name].strategy?.["fail-fast"], `${name} leg failure must not cancel other targets`).toBe(false);
      expect(doc.jobs[name].concurrency?.["cancel-in-progress"], `${name} must not cancel an in-flight handoff`).toBe(false);
      expect(doc.jobs[name].needs === "pick" || Array.isArray(doc.jobs[name].needs), `${name} needs pick`).toBe(true);
    }
    const decideStep = doc.jobs.decide.steps.find(step => step.id === "decisions");
    expect(decideStep?.run, "decide is the write-capable run").toBe("node scripts/factory/decisions.ts");
    const wakeStep = doc.jobs.wake.steps.find(step => step.id === "decisions");
    expect(wakeStep?.run, "wake reads the pending handoff").toBe("node scripts/factory/decisions.ts --pending");
    expect(doc.jobs.wake.steps.find(step => step.run?.includes("decisions.ts --complete"))?.run)
      .toBe("node scripts/factory/decisions.ts --complete");
    expect(doc.jobs.wake.steps.find(step => step.run?.includes("decisions.ts --complete"))?.["continue-on-error"],
      "complete step must not swallow a failed label delete").not.toBe(true);
    // Mutating jobs run under their minted App token, not github.token, and
    // must request the write permissions those mutations need. Read-only
    // steps use github.token.
    const triageOffer = doc.jobs.triage.steps.find(step => step.run === "node scripts/factory/triage.ts");
    expect(triageOffer?.env?.GH_TOKEN).toBe("${{ steps.app-token.outputs.token }}");
    expect(decideStep?.env?.GH_TOKEN).toBe("${{ steps.app-token.outputs.token }}");
    expect(doc.jobs.pick.steps.find(step => step.id === "pick")?.env?.GH_TOKEN).toBe("${{ github.token }}");
    expect(wakeStep?.env?.GH_TOKEN).toBe("${{ github.token }}");
    expect(doc.jobs.wake.steps.find(step => step.run?.includes("decisions.ts --complete"))?.env?.GH_TOKEN).toBe("${{ github.token }}");
    const tokenPermissions = (job: Job) => job.steps
      .find(step => step.uses?.startsWith("Cabeda/mordecai/.github/actions/factory-token"))
      ?.with?.permissions;
    expect(tokenPermissions(doc.jobs.triage)).toBe('{"issues":"write"}');
    expect(tokenPermissions(doc.jobs.decide)).toBe('{"issues":"write","pull_requests":"write"}');
    for (const job of [doc.jobs.triage, doc.jobs.decide]) {
      const tokenStep = job.steps.find(step => step.uses?.startsWith("Cabeda/mordecai/.github/actions/factory-token"));
      expect(tokenStep?.with?.role, "triage/decide mint the janitor role").toBe("janitor");
      expect(tokenStep?.with?.identities, "token step receives identities").toBe("${{ secrets.FACTORY_IDENTITIES }}");
      expect(tokenStep?.with?.["legacy-id"]).toBe("${{ vars.FACTORY_APP_ID }}");
      expect(tokenStep?.with?.["legacy-key"]).toBe("${{ secrets.FACTORY_APP_KEY }}");
    }
    // Exact job permission maps: no write scope leaks into read-only jobs,
    // and the wake/complete handoff keeps the scopes it needs.
    expect(doc.jobs.pick.permissions).toEqual({ contents: "read", issues: "write", "pull-requests": "read" });
    expect(doc.jobs.triage.permissions).toEqual({ contents: "read" });
    expect(doc.jobs.decide.permissions).toEqual({ contents: "read" });
    expect(doc.jobs.wake.permissions).toEqual({ actions: "write", contents: "read", issues: "write", "pull-requests": "read" });
  });
});
