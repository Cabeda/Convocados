import { describe, expect, it, vi } from "vitest";
import { resolveRole } from "../../scripts/factory/config.mjs";

const config = {
  identity: "master", identities: { master: { login: "master[bot]" }, reviewer: { login: "reviewer[bot]" } },
  roles: { implementer: {}, reviewer: { identity: "reviewer" } },
};
describe("factory identity selection", () => {
  it("defaults every role to the master while allowing individual overrides", () => {
    expect(resolveRole(config, "implementer")).toEqual({ identity: "master", login: "master[bot]" });
    expect(resolveRole(config, "reviewer").identity).toBe("reviewer");
  });
  it("rejects unknown roles and missing identities before minting credentials", () => {
    expect(() => resolveRole(config, "unknown")).toThrow("Unknown role");
    expect(() => resolveRole({ ...config, identity: "missing" }, "implementer")).toThrow("Unknown identity");
  });
});

describe("trusted review publication", () => {
  it("keeps signing and write credentials out of the model job", async () => {
    const { readFileSync } = await import("node:fs");
    const { parse } = await import("yaml");
    const workflow = parse(readFileSync(".github/workflows/factory-reviewer.yml", "utf8"));
    const reviewer = JSON.stringify(workflow.jobs.reviewer);
    expect(reviewer).not.toContain("FACTORY_REVIEW_KEY");
    const authentication = workflow.jobs.reviewer.steps.find((step: { id?: string }) => step.id === "app-token");
    expect(JSON.parse(authentication.with.permissions)).toEqual({ contents: "read", pull_requests: "read", issues: "read" });
    expect(workflow.jobs.publish.needs).toContain("reviewer");
    expect(JSON.stringify(workflow.jobs.publish)).toContain("Factory Review");
  });
});

describe("current-head review result", () => {
  it.each([
    ["Complete independent review", "approve", "success", false, "success"],
    ["", "approve", "success", false, "failure"],
    ["   \n", "approve", "success", false, "failure"],
    [undefined, "approve", "success", false, "failure"],
    ["Complete independent review", "refuse", "success", false, "failure"],
    ["Complete independent review", "approve", "failure", false, "failure"],
    ["Complete independent review", "approve", "success", true, "failure"],
  ])("publishes a guarded result for body %j and verdict %s", async (body, verdict, signed, superseded, expected) => {
    const { readFileSync } = await import("node:fs");
    const { parse } = await import("yaml");
    const workflow = parse(readFileSync(".github/workflows/factory-reviewer.yml", "utf8"));
    const script = workflow.jobs.publish.steps.find((step: { name?: string }) => step.name === "Publish current-head review check").with.script;
    const files = new Map<string, unknown>([[".factory-review/verdict", verdict]]);
    if (body !== undefined) files.set(".factory-review/review.md", body);
    if (superseded) files.set(".factory-review/superseded", "true");
    const create = vi.fn();
    const run = new Function("require", "github", "context", "process", `return (async () => { ${script} })()`);
    await run(() => ({ existsSync: (path: string) => files.has(path), readFileSync: (path: string) => files.get(path) }),
      { rest: { checks: { create } } }, { repo: { owner: "owner", repo: "repo" } },
      { env: { EXPECTED_HEAD: "captured-head", SIGN_RESULT: signed } });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ head_sha: "captured-head", conclusion: expected }));
  });
});


describe("daily expert evidence access", () => {
  it("lets QA inspect CI runs and security inspect code-scanning alerts", async () => {
    const { readFileSync } = await import("node:fs");
    const { parse } = await import("yaml");
    const { jobs } = parse(readFileSync(".github/workflows/factory-daily.yml", "utf8"));
    expect(jobs.discover.permissions).toMatchObject({ actions: "read", "security-events": "read" });
  });
});

describe("setup validation", () => {
  it("reports the single-bot approval deadlock before activating delivery", async () => {
    const { setupProblems } = await import("../../scripts/factory/doctor.mjs");
    const single = { ...config, roles: { ...config.roles, reviewer: {} } };
    expect(setupProblems(single, [{ type: "pull_request", parameters: { required_approving_review_count: 1 } }])).toHaveLength(2);
    expect(setupProblems(single, [{ type: "required_status_checks", parameters: {
      required_status_checks: [{ context: "Factory Review", integration_id: 123 }],
    } }])).toEqual([]);
  });
});

