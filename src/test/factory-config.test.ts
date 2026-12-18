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
    const files = new Map<string, unknown>([[".factory-review/verdict", verdict], [".factory-review/publish-outcome", "posted"]]);
    if (body !== undefined) files.set(".factory-review/review.md", body);
    if (superseded) files.set(".factory-review/superseded", "true");
    const create = vi.fn();
    const run = new Function("require", "github", "context", "process", `return (async () => { ${script} })()`);
    await run(() => ({ existsSync: (path: string) => files.has(path), readFileSync: (path: string) => files.get(path) }),
      { rest: { checks: { create }, issues: { listComments: vi.fn() } }, paginate: async () => [] },
      { repo: { owner: "owner", repo: "repo" } },
      { env: { EXPECTED_HEAD: "captured-head", SIGN_RESULT: signed, PR: "123" } });
    if (superseded) {
      // Head-moved stand-down: superseded marker alone means the newer run
      // owns the verdict — this run publishes no check at all.
      expect(create).not.toHaveBeenCalled();
    } else {
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ head_sha: "captured-head", conclusion: expected }));
    }
  });

  it("does not publish a check when the sign step stood down (head-moved superseded state)", async () => {
    const { readFileSync } = await import("node:fs");
    const { parse } = await import("yaml");
    const workflow = parse(readFileSync(".github/workflows/factory-reviewer.yml", "utf8"));
    const script = workflow.jobs.publish.steps.find((step: { name?: string }) => step.name === "Publish current-head review check").with.script;
    const create = vi.fn();
    const run = new Function("require", "github", "context", "process", `return (async () => { ${script} })()`);
    // Real head-moved state: verdict file says approve, superseded marker
    // present, no publish-outcome. The check step must not create anything.
    const files = new Map<string, unknown>([
      [".factory-review/verdict", "approve"],
      [".factory-review/review.md", "Complete independent review"],
      [".factory-review/superseded", "superseded"],
    ]);
    await run(
      () => ({
        existsSync: (path: string) => files.has(path),
        readFileSync: (path: string) => files.get(path),
      }),
      { rest: { checks: { create } } },
      { repo: { owner: "owner", repo: "repo" } },
      { env: { EXPECTED_HEAD: "captured-head", SIGN_RESULT: "success", PR: "123" } },
    );
    expect(create).not.toHaveBeenCalled();
  });

  it("adopts the existing verdict's check when a later run stands down", async () => {
    const { readFileSync } = await import("node:fs");
    const { parse } = await import("yaml");
    const workflow = parse(readFileSync(".github/workflows/factory-reviewer.yml", "utf8"));
    const script = workflow.jobs.publish.steps.find((step: { name?: string }) => step.name === "Publish current-head review check").with.script;
    const create = vi.fn();
    const run = new Function("require", "github", "context", "process", `return (async () => { ${script} })()`);
    const files = new Map<string, unknown>([
      [".factory-review/publish-outcome", "superseded"],
      [".factory-review/superseded", "superseded"],
      [".factory-review/covered-verdict", "approve"],
    ]);
    await run(
      () => ({
        existsSync: (path: string) => files.has(path),
        readFileSync: (path: string) => files.get(path),
      }),
      { rest: { checks: { create } } },
      { repo: { owner: "owner", repo: "repo" } },
      { env: { EXPECTED_HEAD: "captured-head", SIGN_RESULT: "success", PR: "123" } },
    );
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ head_sha: "captured-head", conclusion: "success" }));
  });

  it("does not publish a check when the guard outcome is indeterminate", async () => {
    const { readFileSync } = await import("node:fs");
    const { parse } = await import("yaml");
    const workflow = parse(readFileSync(".github/workflows/factory-reviewer.yml", "utf8"));
    const script = workflow.jobs.publish.steps.find((step: { name?: string }) => step.name === "Publish current-head review check").with.script;
    const create = vi.fn();
    const run = new Function("require", "github", "context", "process", `return (async () => { ${script} })()`);
    const files = new Map<string, unknown>([[".factory-review/publish-outcome", "indeterminate"]]);
    await run(
      () => ({
        existsSync: (path: string) => files.has(path),
        readFileSync: (path: string) => files.get(path),
      }),
      { rest: { checks: { create } } },
      { repo: { owner: "owner", repo: "repo" } },
      { env: { EXPECTED_HEAD: "captured-head", SIGN_RESULT: "success", PR: "123" } },
    );
    expect(create).not.toHaveBeenCalled();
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
    const problems = setupProblems(single, [{ type: "pull_request", parameters: { required_approving_review_count: 1 } }], 123);
    expect(problems).toContainEqual(expect.stringContaining("Single-bot operation"));
  });

  it("requires Factory Review from the configured Reviewer App integration", async () => {
    const { setupProblems } = await import("../../scripts/factory/doctor.mjs");
    const bootstrap = {
      ...config,
      autonomy: { mergeTwoWayDoors: false },
      limits: { concurrentChanges: 1 },
    };
    const rules = (integrationId: number) => [
      { type: "pull_request", parameters: { required_approving_review_count: 0 } },
      { type: "update" },
      { type: "required_status_checks", parameters: { required_status_checks: [
        { context: "CI", integration_id: 15368 },
        { context: "Factory Review", integration_id: integrationId },
      ] } },
    ];
    // Wrong App binding: the check would never satisfy the ruleset.
    expect(setupProblems(bootstrap, rules(999), 123))
      .toContainEqual(expect.stringContaining("Require Factory Review from the configured Reviewer App"));
    expect(setupProblems(bootstrap, rules(123), 123)).toEqual([]);
  });

  const runDoctor = async (env: Record<string, string>, labels: string[], rules: unknown[] = []) => {
    const { spawnSync } = await import("node:child_process");
    const { chmodSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "factory-doctor-"));
    try {
      const labelJson = JSON.stringify([labels.map(name => ({ name }))]);
      const rulesJson = JSON.stringify(rules);
      writeFileSync(join(dir, "gh"), `#!${process.execPath}
const args = process.argv.slice(2);
const all = args.join(" ");
if (all.includes("/rules/branches/")) {
  const expected = process.env.EXPECTED_BRANCH;
  process.stdout.write(expected && !all.includes("/rules/branches/" + expected) ? "[]" : ${JSON.stringify(rulesJson)});
} else if (all.includes("/labels")) {
  // Labels only come back when the caller paginates, like real multi-page repos.
  process.stdout.write(args.includes("--paginate") && args.includes("--slurp") ? ${JSON.stringify(labelJson)} : "[]");
} else if (all.includes("installation")) process.stdout.write(process.env.FAIL_INSTALLATION ? (process.exit(1), "") : process.env.INSTALLATION_JSON ?? "[]");
else if (all.includes("graphql")) {
  if (process.env.CHECK_GRAPHQL_ARGS && !(args.includes("o=Cabeda") && args.includes("n=Convocados"))) process.exit(1);
  process.stdout.write(process.env.FAIL_GRAPHQL ? (process.exit(1), "") : process.env.GRAPHQL_JSON ?? "[]");
}
else process.stdout.write("[]");
`, { mode: 0o755 });
      chmodSync(join(dir, "gh"), 0o755);
      return spawnSync(process.execPath, [join(process.cwd(), "scripts/factory/doctor.mjs")], {
        cwd: process.cwd(), encoding: "utf8",
        env: {
          ...process.env, PATH: `${dir}:${process.env.PATH}`,
          GITHUB_REPOSITORY: "Cabeda/Convocados", DEFAULT_BRANCH: "main", REVIEWER_APP_ID: "123",
          ...env,
        },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("resolves doctor delivery labels through the configured ready and blocked labels", async () => {
    const { spawnSync } = await import("node:child_process");
    const labels = (env: Record<string, string>) => {
      const result = spawnSync(process.execPath, [
        "--input-type=module", "-e",
        'import { DELIVERY_LABELS } from "./scripts/factory/doctor.mjs"; console.log(DELIVERY_LABELS.join(","));',
      ], { cwd: process.cwd(), encoding: "utf8", env: { ...process.env, ...env } });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    // DELIVERY_LABELS is evaluated at import time; reverted literals or
    // untrimmed padded values both fail this exact pin.
    expect(labels({ FACTORY_READY_LABEL: " custom-ready ", FACTORY_BLOCKED_LABEL: " custom:blocked " }))
      .toBe("custom-ready,factory:review,custom:blocked,needs-human");
    expect(labels({ FACTORY_READY_LABEL: "   ", FACTORY_BLOCKED_LABEL: "   " }))
      .toBe("ready-for-agent,factory:review,factory:blocked,needs-human");
  });

  it("doctor main reports configured missing labels and exits non-zero", async () => {
    const result = await runDoctor(
      { FACTORY_REVIEW_KEY: "k".repeat(40), FACTORY_READY_LABEL: " custom-ready ", FACTORY_BLOCKED_LABEL: " custom:blocked " },
      ["ready-for-agent", "factory:review", "factory:blocked", "needs-human"],
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Create the custom-ready label");
    expect(result.stderr).toContain("Create the custom:blocked label");
    expect(result.stderr).not.toContain("Create the ready-for-agent label");
    expect(result.stderr).not.toContain("Create the factory:blocked label");
  });

  it("doctor main requires a separate review signing key only for the reviewer role", async () => {
    const labels = ["ready-for-agent", "factory:review", "factory:blocked", "needs-human"];
    for (const key of ["", "k".repeat(31)]) {
      const bad = await runDoctor({ FACTORY_REVIEW_KEY: key }, labels);
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain("Configure a separate repository review signing key");
    }
    const implementer = await runDoctor({ FACTORY_REVIEW_KEY: "", FACTORY_DOCTOR_ROLE: "implementer" }, labels);
    expect(implementer.stderr).not.toContain("Configure a separate repository review signing key");
  });

  it("doctor main exits zero on a complete configuration", async () => {
    const { mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "factory-doctor-config-"));
    try {
      const configPath = join(dir, "factory.yaml");
      writeFileSync(configPath, readFileSync("factory.yaml", "utf8"));
      const rules = [
        { type: "deletion" },
        { type: "non_fast_forward" },
        { type: "pull_request", parameters: { required_approving_review_count: 0, require_last_push_approval: false } },
        { type: "required_status_checks", parameters: { required_status_checks: [
          { context: "CI", integration_id: 15368 },
          { context: "Factory Review", integration_id: 123 },
        ] } },
      ];
      const result = await runDoctor(
        {
          FACTORY_CONFIG: configPath, FACTORY_REVIEW_KEY: "k".repeat(32),
          DEFAULT_BRANCH: "release/next", EXPECTED_BRANCH: "release%2Fnext",
        },
        ["ready-for-agent", "factory:review", "factory:blocked", "needs-human"],
        rules,
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("configured");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("requires pull-request/update rules, the GitHub Actions CI check and no last-push deadlock", async () => {
    const { setupProblems } = await import("../../scripts/factory/doctor.mjs");
    const bootstrap = {
      ...config,
      roles: { implementer: {}, reviewer: { identity: "reviewer" } },
      autonomy: { mergeTwoWayDoors: false },
      limits: { concurrentChanges: 1 },
    };
    const valid = [
      { type: "pull_request", parameters: { required_approving_review_count: 0, require_last_push_approval: false } },
      { type: "update" },
      { type: "required_status_checks", parameters: { required_status_checks: [
        { context: "CI", integration_id: 15368 },
        { context: "Factory Review", integration_id: 123 },
      ] } },
    ];
    expect(setupProblems(bootstrap, valid, 123)).toEqual([]);
    expect(setupProblems(bootstrap, valid.filter(rule => rule.type !== "update"), 123))
      .toContainEqual(expect.stringContaining("Require pull requests"));
    expect(setupProblems(bootstrap, valid.filter(rule => rule.type !== "pull_request"), 123))
      .toContainEqual(expect.stringContaining("Require pull requests"));
    const wrongCi = valid.map(rule => rule.type === "required_status_checks"
      ? { ...rule, parameters: { required_status_checks: [
        { context: "CI", integration_id: 999 },
        { context: "Factory Review", integration_id: 123 },
      ] } }
      : rule);
    expect(setupProblems(bootstrap, wrongCi, 123))
      .toContainEqual(expect.stringContaining("Require CI from GitHub Actions"));
    const wrongCiContext = valid.map(rule => rule.type === "required_status_checks"
      ? { ...rule, parameters: { required_status_checks: [
        { context: "Lint", integration_id: 15368 },
        { context: "Factory Review", integration_id: 123 },
      ] } }
      : rule);
    expect(setupProblems(bootstrap, wrongCiContext, 123))
      .toContainEqual(expect.stringContaining("Require CI from GitHub Actions"));
    const wrongReviewContext = valid.map(rule => rule.type === "required_status_checks"
      ? { ...rule, parameters: { required_status_checks: [
        { context: "CI", integration_id: 15368 },
        { context: "Other", integration_id: 123 },
      ] } }
      : rule);
    expect(setupProblems(bootstrap, wrongReviewContext, 123))
      .toContainEqual(expect.stringContaining("Require Factory Review from the configured Reviewer App"));
    expect(setupProblems({ ...bootstrap, autonomy: { mergeTwoWayDoors: true } }, valid, 123)).toEqual([]);
    // Steady-state policy: the checked-in config enables two-way-door merges,
    // and live rulesets protect with deletion + non_fast_forward instead of an
    // update rule. Setup must pass on that real shape.
    const { loadConfig } = await import("../../scripts/factory/config.mjs");
    const liveRules = [
      { type: "deletion" },
      { type: "non_fast_forward" },
      { type: "pull_request", parameters: { required_approving_review_count: 0, require_last_push_approval: false } },
      { type: "required_status_checks", parameters: { required_status_checks: [
        { context: "CI", integration_id: 15368 },
        { context: "Factory Review", integration_id: 123 },
      ] } },
      { type: "code_scanning" },
    ];
    const checkedIn = loadConfig();
    expect(checkedIn.autonomy?.mergeTwoWayDoors).toBe(true);
    expect(setupProblems(checkedIn, liveRules, 123)).toEqual([]);
    expect(setupProblems(checkedIn, liveRules.filter(rule => rule.type !== "non_fast_forward"), 123))
      .toContainEqual(expect.stringContaining("restrict default branch updates"));
    expect(setupProblems({ ...bootstrap, limits: { concurrentChanges: 0 } }, valid, 123))
      .toContainEqual(expect.stringContaining("at least one active change"));
    expect(setupProblems({ ...bootstrap, limits: { concurrentChanges: 1.5 } }, valid, 123))
      .toContainEqual(expect.stringContaining("at least one active change"));
    const singleBot = { ...bootstrap, roles: { implementer: {}, reviewer: {} } };
    const lastPush = valid.map(rule => rule.type === "pull_request"
      ? { ...rule, parameters: { required_approving_review_count: 0, require_last_push_approval: true } }
      : rule);
    expect(setupProblems(singleBot, lastPush, 123))
      .toContainEqual(expect.stringContaining("Single-bot operation requires native approval count zero"));

    expect(setupProblems({ ...bootstrap, roles: { implementer: { permissions: { discussions: "admin" } }, reviewer: { identity: "reviewer" } }, feedback: { reportFactoryDefects: true } }, valid, 123))
      .toEqual([]);
    const feedbackConfig = {
      ...bootstrap,
      roles: { implementer: { permissions: { discussions: "read" } }, reviewer: { identity: "reviewer" } },
      feedback: { reportFactoryDefects: true },
    };
    expect(setupProblems(feedbackConfig, valid, 123))
      .toContainEqual(expect.stringContaining("feedback.reportFactoryDefects requires discussions: write"));
    const { feedbackProblems } = await import("../../scripts/factory/doctor.mjs");
    expect(feedbackProblems({ feedback: { reportFactoryDefects: true } }, null, null).problems)
      .toEqual(expect.arrayContaining([
        expect.stringContaining("Could not read the App installation permissions"),
        expect.stringContaining("Could not read the repository Discussions settings"),
      ]));
    expect(feedbackProblems({ feedback: { reportFactoryDefects: true } }, { discussions: "write" }, { hasDiscussionsEnabled: false }).warnings)
      .toContainEqual(expect.stringContaining("Discussions are disabled"));
    expect(feedbackProblems({ feedback: { reportFactoryDefects: true } }, { discussions: "write" }, {
      hasDiscussionsEnabled: true, discussionCategories: { nodes: [{ name: "Other" }] },
    }).warnings).toContainEqual(expect.stringContaining('"Factory feedback"'));
    expect(feedbackProblems({ feedback: { reportFactoryDefects: false } }, null, null))
      .toEqual({ problems: [], warnings: [] });
    const validRepo = { hasDiscussionsEnabled: true, discussionCategories: { nodes: [{ name: "Factory feedback" }] } };
    for (const permissions of [{ discussions: "read" }, {}]) {
      expect(feedbackProblems({ feedback: { reportFactoryDefects: true } }, permissions, validRepo).problems)
        .toContainEqual(expect.stringContaining("Grant the App installation discussions: write"));
    }
    expect(feedbackProblems({ feedback: { reportFactoryDefects: true } }, { discussions: "write" }, {}).problems)
      .toContainEqual(expect.stringContaining("Could not read the repository Discussions settings"));
    const split = { ...bootstrap, roles: { implementer: {}, reviewer: { identity: "reviewer" } } };
    const splitApprovals = valid.map(rule => rule.type === "pull_request"
      ? { ...rule, parameters: { required_approving_review_count: 1, require_last_push_approval: false } }
      : rule);
    expect(setupProblems(split, splitApprovals, 123)).toEqual([]);
    const brokenRole = { ...bootstrap, roles: { ...bootstrap.roles, janitor: { identity: "missing" } } };
    expect(() => setupProblems(brokenRole, valid, 123)).toThrow("Unknown identity");
    const ciOnly = valid.map(rule => rule.type === "required_status_checks"
      ? { ...rule, parameters: { required_status_checks: [{ context: "CI", integration_id: 15368 }] } }
      : rule);
    expect(setupProblems(bootstrap, ciOnly, 123, "implementer")).toEqual([]);
    expect(feedbackProblems({ feedback: { reportFactoryDefects: true } }, { discussions: "admin" }, {
      hasDiscussionsEnabled: true,
      discussionCategories: { nodes: [{ name: "Other" }, { name: "Factory feedback" }] },
    })).toEqual({ problems: [], warnings: [] });
  });

  it("doctor main exercises the implementer feedback validation", async () => {
    const { mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "factory-feedback-doctor-"));
    try {
      const configPath = join(dir, "factory.yaml");
      const configText = readFileSync("factory.yaml", "utf8")
        .replace(
          "  implementer:\n    permissions:\n      contents: write\n      pull_requests: write\n      issues: write",
          "  implementer:\n    permissions:\n      contents: write\n      pull_requests: write\n      issues: write\n      discussions: write",
        ) + "\nfeedback:\n  reportFactoryDefects: true\n";
      writeFileSync(configPath, configText);
      const rules = [
        { type: "pull_request", parameters: { required_approving_review_count: 0, require_last_push_approval: false } },
        { type: "update" },
        { type: "required_status_checks", parameters: { required_status_checks: [
          { context: "CI", integration_id: 15368 },
          { context: "Factory Review", integration_id: 123 },
        ] } },
      ];
      const graphql = JSON.stringify({ data: { repository: { hasDiscussionsEnabled: true, discussionCategories: { nodes: [{ name: "Factory feedback" }] } } } });
      const bad = await runDoctor({
        FACTORY_CONFIG: configPath, FACTORY_DOCTOR_ROLE: "implementer", CHECK_GRAPHQL_ARGS: "1",
        INSTALLATION_JSON: JSON.stringify({ permissions: { discussions: "read" } }), GRAPHQL_JSON: graphql,
      }, ["ready-for-agent", "factory:review", "factory:blocked", "needs-human"], rules);
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain("Grant the App installation discussions: write");
      const good = await runDoctor({
        FACTORY_CONFIG: configPath, FACTORY_DOCTOR_ROLE: "implementer", CHECK_GRAPHQL_ARGS: "1",
        INSTALLATION_JSON: JSON.stringify({ permissions: { discussions: "write" } }), GRAPHQL_JSON: graphql,
      }, ["ready-for-agent", "factory:review", "factory:blocked", "needs-human"], rules);
      expect(good.status, good.stderr).toBe(0);
      const unavailable = await runDoctor({
        FACTORY_CONFIG: configPath, FACTORY_DOCTOR_ROLE: "implementer",
        FAIL_INSTALLATION: "1", FAIL_GRAPHQL: "1",
      }, ["ready-for-agent", "factory:review", "factory:blocked", "needs-human"], rules);
      expect(unavailable.status).toBe(1);
      expect(unavailable.stderr).toContain("Could not verify the App installation");
      expect(unavailable.stderr).toContain("Could not read the repository Discussions settings");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("doctor main fails fast when the setup context is missing", async () => {
    const labels = ["ready-for-agent", "factory:review", "factory:blocked", "needs-human"];
    const missingContexts: Array<Record<string, string>> = [
      { GITHUB_REPOSITORY: "" }, { DEFAULT_BRANCH: "" }, { REVIEWER_APP_ID: "" },
    ];
    for (const env of missingContexts) {
      const result = await runDoctor(env, labels);
      expect(result.status, JSON.stringify(env)).not.toBe(0);
      expect(result.stderr).toContain("Missing GitHub setup context");
    }
  });

  it("accepts a complete bootstrap configuration", async () => {
    const { setupProblems } = await import("../../scripts/factory/doctor.mjs");
    const bootstrap = {
      ...config,
      autonomy: { mergeTwoWayDoors: false },
      limits: { concurrentChanges: 1 },
    };
    expect(setupProblems(bootstrap, [
      { type: "pull_request", parameters: { required_approving_review_count: 0 } },
      { type: "update" },
      { type: "required_status_checks", parameters: { required_status_checks: [
        { context: "CI", integration_id: 15368 },
        { context: "Factory Review", integration_id: 123 },
      ] } },
    ], 123)).toEqual([]);
  });
});

describe("repair integration workflow", () => {
  it.each([["review", false], ["review", true], ["blocked", false]])("validates %s repair status with native diff %s", async (status, android) => {
    const { copyFileSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { execFileSync } = await import("node:child_process");
    const { parse } = await import("yaml");
    const { jobs } = parse(readFileSync(".github/workflows/factory-fix-loop.yml", "utf8"));
    const validationScript = String(jobs.round.steps.find((step: { id?: string }) => step.id === "validation").run)
      .replaceAll("${{ steps.agent.outcome }}", "success");
    const gateScript = String(jobs.round.steps.find((step: { id?: string }) => step.id === "gate").run);
    const root = mkdtempSync(join(tmpdir(), "factory-gate-"));
    try {
      mkdirSync(join(root, ".factory-handoff"));
      mkdirSync(join(root, "bin"));
      mkdirSync(join(root, ".factory-runtime/scripts/factory"), { recursive: true });
      for (const file of ["scripts/factory/round-publication.ts", "scripts/check-pr-closing-keyword.mjs"]) copyFileSync(join(".factory-runtime", file), join(root, ".factory-runtime", file));
      const body = "## Summary\nRepair\n## Evidence\nRegression test\n## Merge Danger\nTwo-way\nCloses #7\n";
      writeFileSync(join(root, ".factory-handoff/pr-body.md"), body);
      writeFileSync(join(root, "bin/gh"), `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify({ body, headRefOid: "a".repeat(40) })}\nJSON\n`, { mode: 0o700 });
      writeFileSync(join(root, ".factory-handoff/status"), status);
      writeFileSync(join(root, "bin/git"), `#!/bin/sh\ncase "$*" in *--quiet*) exit ${android ? 1 : 0};; esac\n`, { mode: 0o700 });
      writeFileSync(join(root, "bin/bash"), '#!/bin/sh\nprintf "%s " "$@"\n', { mode: 0o700 });
      const run = (script: string) => execFileSync("/bin/bash", ["-e", "-c", script], { cwd: root, env: { ...process.env,
        REPAIR_STATE: JSON.stringify({ repository: "owner/repo", pr: 11, head: "a".repeat(40) }),
        RUNNER_TEMP: root,
        PATH: `${join(root, "bin")}:${process.env.PATH}` }, encoding: "utf8", stdio: "pipe" });
      if (status === "blocked") expect(() => run(validationScript)).toThrow();
      else {
        expect(run(validationScript)).toBe("");
        expect(run(gateScript)).toBe(`${join(root, "factory-gate.sh")} --base main ${android ? "" : "--skip-android "}`);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it("retains merge history and stops failed validation before publication", async () => {
    const { readFileSync } = await import("node:fs");
    const { parse } = await import("yaml");
    const { jobs } = parse(readFileSync(".github/workflows/factory-fix-loop.yml", "utf8"));
    expect(jobs.round.steps.find((step: { uses?: string }) => step.uses === "actions/checkout@v7").with["fetch-depth"]).toBe(0);
    expect(jobs.round.steps.find((step: { id?: string }) => step.id === "gate").run).toContain('bash "$RUNNER_TEMP/factory-gate.sh" --base main');
    expect(jobs.round.steps.find((step: { id?: string }) => step.id === "gate").env).toBeUndefined();
    expect(jobs.round.steps.find((step: { name?: string }) => step.name === "Extract the trusted Gate before checking out the Change").run)
      .toContain('git show "origin/main:scripts/factory/gate.sh" > "$RUNNER_TEMP/factory-gate.sh"');
    expect(jobs.push.steps.find((step: { name?: string }) => step.name === "Push the round and post its reply").run).toContain('[ "$ROUND_RESULT" != "success" ]');
  });
});
