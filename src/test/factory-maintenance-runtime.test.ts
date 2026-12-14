import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const workflow = (name: string) => parse(readFileSync(`.github/workflows/factory-${name}.yml`, "utf8"));

describe("maintenance uses the shared V2 runtime without action publication", () => {
  it("has no action-backed OpenCode invocation in any factory workflow", () => {
    for (const file of readdirSync(".github/workflows").filter(file => file.startsWith("factory-"))) {
      expect(readFileSync(`.github/workflows/${file}`, "utf8"), file).not.toContain("anomalyco/opencode/github");
    }
  });
  it.each([["sweep", "sweeper", 20], ["janitor", "janitor", 15]] as const)("keeps %s bounded and verifies its native policy before inference", (file, role, minutes) => {
    const job = workflow(file).jobs[role];
    expect(job.if).toContain("vars.FACTORY_PAUSED != 'true'");
    const steps = job.steps;
    const agent = steps.find((step: { run?: string }) => step.run?.includes(`run --agent ${role}`));
    expect(agent?.["timeout-minutes"]).toBe(minutes);
    expect(agent?.["continue-on-error"]).toBe(true);
    expect(agent?.env.GH_TOKEN).toBe("${{ steps.app-token.outputs.token }}");
    expect(agent?.env.MODEL).toBe("${{ vars.FACTORY_MODEL }}");
    const preflight = steps.findIndex((step: { run?: string }) => step.run?.includes(`opencode-permissions.mjs ${role}`));
    expect(preflight).toBeGreaterThan(-1);
    expect(preflight).toBeLessThan(steps.indexOf(agent));
    // Branch deletion moved to housekeep.ts (Mordecai v1.8.0 contract):
    // the agent step needs no git credentials preamble.
    if (role === "janitor") expect(agent.run).not.toContain("gh auth setup-git");
    expect(steps.some((step: { run?: string }) => /git (commit|push)/.test(step.run ?? ""))).toBe(false);
  });
  it("keeps reconciliation scripts and the retired queue's two admission guards", () => {
    const janitor = workflow("janitor");
    expect(janitor.jobs.wake.steps.at(-1).run).toBe("bash scripts/factory/wake.sh");
    const runs = janitor.jobs.janitor.steps.map((step: { run?: string }) => step.run).join("\n");
    expect(runs).toContain("node scripts/factory/blocked-nudge.ts");
    expect(runs).toContain("node scripts/factory/housekeep.ts");
    const retired = workflow("fix");
    expect(Object.keys(retired.on)).toEqual(["workflow_dispatch"]);
    expect(retired.jobs.queue.if.trim()).toMatch(/^false &&/);
    const steps = retired.jobs.fix.steps;
    const resolve = steps.findIndex((step: { run?: string }) => step.run?.includes("opencode.mjs package"));
    const branch = steps.findIndex((step: { name?: string }) => step.name === "Start the Change branch");
    expect(resolve).toBeGreaterThan(-1);
    expect(resolve).toBeLessThan(branch);
    expect(steps.find((step: { name?: string }) => step.name === "Run the Fixer").run).toContain('"$FACTORY_OPENCODE_PACKAGE"');
  });
});
