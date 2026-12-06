import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = process.cwd();

describe("owner decisions run outside advisory housekeeping", () => {
  type Job = { needs?: unknown; concurrency?: { group?: string }; permissions?: Record<string, string>; steps: Array<{ id?: string; if?: string; run?: string; uses?: string; with?: Record<string, string>; env?: Record<string, string> }> };
  const workflow = () => parse(readFileSync(path.join(root, ".github/workflows/factory-decisions.yml"), "utf8")) as { on: Record<string, { types?: string[] }>; jobs: Record<string, Job> };

  it("uses the resolved target lock for both event and sweep paths, without an agent", () => {
    const doc = workflow();
    expect(doc.on.issue_comment.types).toEqual(["created"]);
    expect(doc.on.pull_request_target.types).toEqual(["labeled"]);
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
});
