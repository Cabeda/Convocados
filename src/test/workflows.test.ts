/**
 * Every workflow file must be valid, or the factory is silently inert.
 *
 * This exists because a factory role once shipped with an invalid trigger
 * (`check_suite: completed` instead of `check_suite: {types: [completed]}`) and
 * nothing noticed for weeks. A workflow with a malformed `on:` block parses as
 * YAML but is rejected by GitHub at load time, so the role simply never runs —
 * and the only visible symptom is a red run on `main` that nobody is watching,
 * because the workflow never gated a pull request.
 *
 * A dependency bump that touched the file is what finally surfaced it. That is
 * the whole argument for this test: validity must not depend on some unrelated
 * commit happening to re-validate the file.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { claAllowlist } from "../../scripts/factory/config.mjs";

const repoRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
const workflowsDir = resolve(repoRoot, ".github/workflows");

interface Workflow {
  /** GitHub's payload key. YAML 1.1 reads a bare `on:` as the boolean true. */
  on?: Record<string, unknown> | string | boolean;
  permissions?: Record<string, unknown> | string;
  jobs?: Record<string, WorkflowJob>;
}

interface WorkflowJob {
  uses?: string;
  permissions?: Record<string, unknown> | string;
  steps?: Array<{ uses?: string; run?: string; with?: Record<string, unknown> }>;
}

const workflowFiles = readdirSync(workflowsDir)
  .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
  .sort();

/** Event names that exist. Guards against typos that silently never fire. */
const KNOWN_EVENTS = new Set([
  "branch_protection_rule",
  "check_run",
  "check_suite",
  "create",
  "delete",
  "deployment",
  "deployment_status",
  "discussion",
  "discussion_comment",
  "fork",
  "gollum",
  "issue_comment",
  "issues",
  "merge_group",
  "milestone",
  "page_build",
  "project",
  "project_card",
  "project_column",
  "public",
  "pull_request",
  "pull_request_comment",
  "pull_request_review",
  "pull_request_review_comment",
  "pull_request_target",
  "push",
  "registry_package",
  "release",
  "repository_dispatch",
  "schedule",
  "status",
  "watch",
  "workflow_call",
  "workflow_dispatch",
  "workflow_run",
]);

const TRIGGER_FILTERS = new Set(["types", "branches", "branches-ignore", "paths", "paths-ignore", "tags", "tags-ignore", "workflows", "inputs", "schedule", "types-ignore"]);

/** Events whose payload is attacker-influenced, so `permissions` must be explicit. */
const PRIVILEGED_EVENTS = new Set([
  "pull_request_target",
  "issue_comment",
  "workflow_run",
  "pull_request",
]);

describe("workflow files are valid", () => {
  it("there are workflows to check", () => {
    expect(workflowFiles.length).toBeGreaterThan(0);
  });

  it.each(workflowFiles)("%s parses and declares jobs", (file) => {
    const raw = readFileSync(join(workflowsDir, file), "utf8");
    let doc: Workflow;
    try {
      doc = parse(raw) as Workflow;
    } catch (err) {
      throw new Error(`${file} is not valid YAML: ${(err as Error).message}`, { cause: err });
    }
    expect(doc, `${file} must be a mapping`).toBeTypeOf("object");
    expect(Object.keys(doc?.jobs ?? {}).length, `${file} must declare at least one job`).toBeGreaterThan(0);
  });

  it.each(workflowFiles)("%s has a structurally valid `on:` block", (file) => {
    const doc = parse(readFileSync(join(workflowsDir, file), "utf8")) as Workflow;
    // A bare `on:` is the YAML 1.1 boolean `true`; GitHub reads the key as `on`.
    const trigger = doc.on ?? (doc as Record<string, unknown>)[true as unknown as string];

    expect(trigger, `${file} must declare \`on:\``).toBeDefined();

    if (typeof trigger === "string") {
      // Valid shorthand: `on: push`.
      expect(KNOWN_EVENTS.has(trigger), `${file}: unknown event "${trigger}"`).toBe(true);
      return;
    }

    expect(trigger, `${file}: \`on:\` must map event names to filters`).toBeTypeOf("object");

    for (const [event, filters] of Object.entries(trigger as Record<string, unknown>)) {
      expect(KNOWN_EVENTS.has(event), `${file}: unknown event "${event}"`).toBe(true);

      // `schedule` is the one event whose value is a list of cron entries, not a
      // filter map. Everything else must be a map.
      if (event === "schedule") {
        expect(
          Array.isArray(filters) && filters.every((f) => f && typeof f === "object" && "cron" in (f as object)),
          `${file}: \`on.schedule\` must be a list of {cron: ...} entries`,
        ).toBe(true);
        continue;
      }

      // The bug this file exists for: `check_suite: completed` puts a filter
      // *value* where the trigger map is required, so GitHub rejects the file.
      if (filters === null || filters === undefined) continue;
      expect(
        filters,
        `${file}: \`on.${event}\` must be a map of filters, not "${String(filters)}". Use \`types: [${String(filters)}]\`.`,
      ).toBeTypeOf("object");

      for (const key of Object.keys(filters as Record<string, unknown>)) {
        expect(
          TRIGGER_FILTERS.has(key),
          `${file}: \`on.${event}\` has unknown filter "${key}"`,
        ).toBe(true);
      }

      // Every event except schedule/workflow_dispatch must narrow its types,
      // otherwise it fires on every action and burns the runner budget.
      if (event === "workflow_dispatch") continue;
      const types = (filters as Record<string, unknown>).types;
      if (types === undefined) continue;
      expect(
        Array.isArray(types) && types.length > 0,
        `${file}: \`on.${event}.types\` must be a non-empty list`,
      ).toBe(true);
    }
  });

  it.each(workflowFiles)("%s pins its `permissions`", (file) => {
    const doc = parse(readFileSync(join(workflowsDir, file), "utf8")) as Workflow;
    const trigger = doc.on ?? (doc as Record<string, unknown>)[true as unknown as string];
    const events =
      typeof trigger === "string" ? [trigger] : Object.keys((trigger ?? {}) as Record<string, unknown>);

    const touchesUntrustedCode = events.some((e) => PRIVILEGED_EVENTS.has(e));
    const topLevel = doc.permissions;
    const jobPerms = Object.values(doc.jobs ?? {}).map((j) => j.permissions);

    // Default `GITHUB_TOKEN` scopes are broad. Every workflow that touches
    // untrusted input must say what it can do, either at the top level or on
    // every job that runs a step.
    if (!touchesUntrustedCode) return;

    const declared =
      topLevel !== undefined || (jobPerms.length > 0 && jobPerms.every((p) => p !== undefined));
    expect(
      declared,
      `${file} runs on ${events.filter((e) => PRIVILEGED_EVENTS.has(e)).join(", ")} and must declare \`permissions\` explicitly (use \`permissions: {}\` for least privilege)`,
    ).toBe(true);
  });
});

describe("workflow actions select explicit references", () => {
  const allSteps = workflowFiles.flatMap((file) => {
    const doc = parse(readFileSync(join(workflowsDir, file), "utf8")) as Workflow;
    return Object.entries(doc.jobs ?? {}).flatMap(([jobId, job]) =>
      (job.steps ?? [])
        .filter((s): s is { uses: string } => typeof s.uses === "string")
        .map((s) => ({ file, jobId, uses: s.uses })),
    );
  });

  it("there are actions to check", () => {
    expect(allSteps.length).toBeGreaterThan(0);
  });

  it.each(allSteps)("$file $jobId selects a reference for $uses", ({ uses }) => {
    // Repository actions require a reference; immutable factory pins are checked below.
    if (uses.startsWith("./") || uses.startsWith("docker://")) return;
    const version = uses.split("@")[1];
    expect(version, `"${uses}" must pin a version or SHA`).toBeTruthy();
  });
});

describe("master-bot action references are immutable", () => {
  const files = [
    ".github/workflows/factory-daily.yml", ".github/workflows/factory-operations.yml",
    ".github/workflows/factory-reviewer.yml", ".github/workflows/factory-setup.yml",
    ".github/workflows/factory-decisions.yml",
  ];
  it.each(files)("%s requires full commit SHAs for every remote action", file => {
    const doc = parse(readFileSync(join(repoRoot, file), "utf8")) as Workflow & {
      runs?: { steps?: Array<{ uses?: string }> };
    };
    const refs = [
      ...Object.values(doc.jobs ?? {}).flatMap(job => [job.uses, ...(job.steps ?? []).map(step => step.uses)]),
      ...(doc.runs?.steps ?? []).map(step => step.uses),
    ].filter((ref): ref is string => typeof ref === "string" && !ref.startsWith("./"));
    expect(refs.length, `${file} must contain remote references to validate`).toBeGreaterThan(0);
    for (const ref of refs) expect(ref, `${file}: ${ref} must use a full commit SHA`).toMatch(/^[^@\s]+@[a-f0-9]{40}$/i);
  });
});

describe("factory workflows cannot escalate", () => {
  const factoryWorkflows = workflowFiles.filter((f) => f.startsWith("factory-"));

  it("there are factory workflows", () => {
    expect(factoryWorkflows.length).toBeGreaterThan(0);
  });

  it.each(factoryWorkflows)("%s does not request workflow-write", (file) => {
    const doc = parse(readFileSync(join(workflowsDir, file), "utf8")) as Workflow;
    const raw = JSON.stringify(doc.permissions ?? {});
    expect(raw, `${file} must not hold \`workflows: write\``).not.toContain('"workflows":"write"');
  });

  it.each(factoryWorkflows)("%s never checks out untrusted PR code", (file) => {
    const doc = parse(readFileSync(join(workflowsDir, file), "utf8")) as Workflow;
    const raw = readFileSync(join(workflowsDir, file), "utf8");
    const trigger = doc.on ?? (doc as Record<string, unknown>)[true as unknown as string];
    const events =
      typeof trigger === "string" ? [trigger] : Object.keys((trigger ?? {}) as Record<string, unknown>);

    // `pull_request_target` runs with repo secrets in the context of base-branch
    // code. Checking out the PR head there hands an attacker the runner.
    const dangerous = events.includes("pull_request_target") || events.includes("issue_comment");
    const checksOutHead = /ref:\s*\$\{\{\s*github\.event\.pull_request\.head/.test(raw);
    expect(
      !(dangerous && checksOutHead),
      `${file} checks out PR head on a privileged trigger; that is remote code execution`,
    ).toBe(true);
  });
});

describe("the reviewer is exempt only where it cannot review", () => {
  // A run started by a Dependabot PR or a fork receives no repository secrets,
  // so the App token step fails and the role is red on Changes it could never
  // review — the same constraint the sweeper dodges by running on a schedule.
  // Drafts pay for a review at `opened` and then pay again at `ready_for_review`.
  const reviewerJobIf = () => {
    const doc = parse(readFileSync(join(workflowsDir, "factory-reviewer.yml"), "utf8")) as {
      jobs?: Record<string, { if?: string }>;
    };
    return doc.jobs?.reviewer?.if ?? "";
  };

  it("skips the secretless runs and drafts", () => {
    const condition = reviewerJobIf();
    expect(condition).toContain("github.event.pull_request.user.login != 'dependabot[bot]'");
    expect(condition).toContain(
      "github.event.pull_request.head.repo.full_name == github.repository",
    );
    expect(condition).toContain("!github.event.pull_request.draft");
  });

  it("skips the event that can never read an App-authored Change", () => {
    // The action asserts the *actor's* repo permission. When the App pushed the
    // branch, the App is the actor and its permission is `none`, so this run
    // exits in two seconds without reading anything — and leaves a red
    // `reviewer` check on a head a scheduled run reviews fine. The predicate is
    // on the actor, which is what the failure is about: a human who pushes to a
    // factory branch is a human actor, and that run can review.
    expect(reviewerJobIf()).toContain("github.actor != 'convocarados-factory[bot]'");
    // Assert the complete set of author exemptions, not one member: an extra
    // `!= 'somebody'` exempts a human login from the `pull_request` run, and the
    // schedule only picks `factory/*` branches, so that login is then reviewed
    // by neither path.
    const comparisons = [
      ...reviewerJobIf().matchAll(
        /github\.event\.pull_request\.user\.login\s*(?:[!=]==?)\s*['"]([^'"]+)['"]/g,
      ),
    ].map((m) => m[1]);
    expect(comparisons).toEqual(["dependabot[bot]"]);
    expect(reviewerJobIf(), "no bot-wide author filter").not.toMatch(
      /contains\s*\([^)]*user\.login/,
    );
  });

  it("keeps ready_for_review, the only event that reaches a skipped draft", () => {
    const doc = parse(readFileSync(join(workflowsDir, "factory-reviewer.yml"), "utf8")) as {
      on?: unknown;
    } & Record<string, unknown>;
    const trigger = (doc.on ?? doc["true"]) as { pull_request?: { types?: string[] } } | undefined;
    // Drop this event and every draft is skipped at opened/synchronize/reopened
    // and never reviewed at all — silently, since nothing else would fail.
    expect(trigger?.pull_request?.types ?? []).toContain("ready_for_review");
  });
});

describe("the reviewer check is the gate, not a comment", () => {
  // `reviewer` is a required status check, so a refusal has to fail it. #1866
  // showed "Verdict: refuse" beside a green reviewer job: the findings were
  // readable and mergeable anyway, which is a review nobody has to answer.
  const verdictStep = () => {
    const doc = parse(readFileSync(join(workflowsDir, "factory-reviewer.yml"), "utf8")) as {
      jobs?: Record<string, { steps?: Array<{ name?: string; run?: string }> }>;
    };
    return (doc.jobs?.publish?.steps ?? []).find((s) => s.name === "Record the verdict")?.run ?? "";
  };

  it("fails the check on refuse and on a missing verdict", () => {
    const run = verdictStep();
    // Three `exit 1`: `refuse`, an indeterminate listing, and an empty
    // verdict. An approval is the only path that leaves the check green.
    expect([...run.matchAll(/exit 1/g)]).toHaveLength(3);
    expect(run).toContain("approve) echo");
  });
});

describe("expert lenses never share the verdict workspace", () => {
  // Lenses run in their own job (discarded runner filesystem) and cross into
  // the reviewer job only as findings JSON. If they ever shared the
  // reviewer's workspace, a prompt-injected lens could write
  // `.factory-review/verdict` itself and the publisher would sign a forgery —
  // a command-string deny cannot stop that (`.factory-revie?` globbing walks
  // around any substring rule), so isolation has to be structural.
  const jobs = () => {
    const doc = parse(readFileSync(join(workflowsDir, "factory-reviewer.yml"), "utf8")) as {
      jobs?: Record<string, {
        needs?: string | string[];
        steps?: Array<{ uses?: string; run?: string; with?: { path?: string; name?: string } }>;
      }>;
    };
    return doc.jobs ?? {};
  };
  const stepText = (job: { steps?: Array<{ uses?: string; run?: string; with?: { path?: string } }> }) =>
    (job?.steps ?? []).map((s) => `${s.uses ?? ""} ${s.with?.path ?? ""} ${s.run ?? ""}`).join("\n");

  it("runs picked lenses in their own job and hands findings over as an artifact", () => {
    const j = jobs();
    expect(j.lenses, "a lenses job exists").toBeTruthy();
    const needs = j.reviewer?.needs ?? [];
    expect(Array.isArray(needs) ? needs : [needs]).toContain("lenses");
    expect(stepText(j.lenses!)).toContain("upload-artifact");
    expect(stepText(j.lenses!)).toContain(".factory-lenses/");
    expect(stepText(j.reviewer!)).toContain("download-artifact");
    expect(stepText(j.reviewer!)).toContain(".factory-lenses");
  });

  it("never lets the lenses job touch the signed verdict artifact", () => {
    const j = jobs();
    expect(stepText(j.lenses!)).not.toContain(".factory-review");
    expect(stepText(j.lenses!)).not.toContain("factory-review\n");
    // The verdict upload stays owned by the reviewer job alone.
    expect(stepText(j.reviewer!)).toContain(".factory-review/");
  });
});

describe("a run never leaves the checkout", () => {
  // A read outside the checkout resolves to a permission request, and an
  // unattended run has nobody to answer it: the step waits for its timeout and
  // dies with no verdict. That is what a `/tmp` scratch file did to every review
  // on 2026-11-27 — 25 minutes per run, no output.
  for (const agent of ["reviewer", "fixer"]) {
    it(`tells the ${agent} not to write outside the repository`, () => {
      const prompt = readFileSync(join(repoRoot, ".opencode", "agents", `${agent}.md`), "utf8");
      // Prose instruction, or the stronger frontmatter form: external
      // directories (including /tmp scratch) are denied outright.
      const guarded =
        prompt.includes("Never touch a path outside this checkout") ||
        prompt.includes("external_directory: deny");
      expect(guarded).toBe(true);
    });
  }
});

describe("the CLA preserves historical factory identities", () => {
  // Existing commits keep their original App identity after a role cutover.
  it("exempts the exact legacy login on existing factory commits", () => {
    const raw = readFileSync(join(workflowsDir, "cla.yml"), "utf8");
    expect(raw).toContain("allowlist: ${{ steps.cla-allowlist.outputs.allowlist }}");
    const allowlist = claAllowlist();
    expect(
      allowlist.split(",").map((name) => name.trim()),
      "cla.yml must exempt the factory App by its exact login",
    ).toContain("convocarados-factory[bot]");
  });
});
describe("a factory commit carries an identity the CLA accepts", () => {
  // A Change with a commit author the CLA allowlist does not name can never be
  // merged: the bot cannot sign, and the check fails on every synchronize.
  // #1807 shipped `convocados-factory[bot]` — one letter short of the App's
  // login — and went red on the CLA with a green suite.
  //
  // Explicit committing workflows configure an identity; CLI observation roles
  // no longer inherit the retired action's automatic commits and PR creation.
  const COMMITTING = workflowFiles.filter((file) =>
    readFileSync(join(workflowsDir, file), "utf8").includes("git config user.name"),
  );

  const allowlist = () => {
    return claAllowlist()
      .split(",")
      .map((name) => name.trim());
  };

  it.each(COMMITTING)("%s names a committer the CLA exempts", (file) => {
    const raw = readFileSync(join(workflowsDir, file), "utf8");
    const names = [...raw.matchAll(/user\.name[= ]"([^"]+)"/g)].map((m) => m[1]);
    expect(names.length, `${file} must set the committer identity`).toBeGreaterThan(0);
    for (const name of names) {
      expect(allowlist(), `${file} commits as ${name}, which the CLA does not exempt`).toContain(
        name,
      );
    }
  });

  it.each(workflowFiles)("%s never commits under an unexempted name", (file) => {
    const raw = readFileSync(join(workflowsDir, file), "utf8");
    for (const [, name] of raw.matchAll(/user\.name[= ]"([^"]+)"/g)) {
      expect(allowlist(), `${file} sets user.name ${name}`).toContain(name);
    }
  });
});

describe("CLI maintenance authenticates as the configured App", () => {
  it.each(["factory-sweep.yml", "factory-janitor.yml"])("%s passes the minted token to gh", file => {
    const doc = parse(readFileSync(join(workflowsDir, file), "utf8"));
    const steps = Object.values(doc.jobs).flatMap(job => (job as { steps: { run?: string; env?: Record<string, string> }[] }).steps);
    const agent = steps.find(step => step.run?.includes("opencode.mjs run"));
    expect(agent?.env?.GH_TOKEN).toBe("${{ steps.app-token.outputs.token }}");
  });
});

describe("a Fixer cycle stays inside its budget", () => {
  // Two of the first four runs hung with no output for 77 and 100 minutes and
  // delivered nothing. The work itself takes under ten. The ceiling is what
  // turns a stall into one lost tick instead of one lost hour.
  const fix = () =>
    (parse(readFileSync(join(workflowsDir, "factory-fix.yml"), "utf8")) as {
      jobs: Record<string, { timeout_minutes?: number; steps: Array<{ name?: string; "timeout-minutes"?: number; with?: Record<string, unknown> }> }>;
    }).jobs;

  it("caps the agent step at 25 minutes", () => {
    const steps = Object.values(fix()).flatMap((j) => j.steps);
    const agent = steps.find((s) => s.name === "Run the Fixer");
    expect(agent?.["timeout-minutes"]).toBe(25);
  });

  it("runs the Gate without e2e, which CI covers", () => {
    const raw = readFileSync(join(workflowsDir, "factory-fix.yml"), "utf8");
    expect(raw).toContain("gate.sh --skip-e2e");
  });

  it("forbids the worktree bootstrap on a clean runner", () => {
    const raw = readFileSync(join(process.cwd(), ".opencode/agents/fixer.md"), "utf8");
    expect(raw).toMatch(/Never run `scripts\/worktree-bootstrap\.sh`/);
  });

  it("lets the janitor start the drain, because the cron does not", () => {
    const raw = readFileSync(join(workflowsDir, "factory-janitor.yml"), "utf8");
    expect(raw).toContain("scripts/factory/wake.sh");
    // The App's installation lacks Actions write and a mint that asks for it
    // fails 422 before any dispatch happens; the dispatch rides the run's own
    // GITHUB_TOKEN in a job of its own.
    expect(raw).not.toContain("permission-actions: write");
    expect(raw).not.toContain("repos/$GITHUB_REPOSITORY/dispatches");
  });
});

describe("a dead run still hands over its branch", () => {
  // `deliver.ts` reads the branch from `.factory-handoff/branch` only. A run
  // killed before writing that file committed to `factory/<issue>-work` and had
  // it silently dropped (#1710: 77 minutes, blocked with no branch). The
  // packaging step knows the branch, so it must write it down.
  it("records the branch before bundling it", () => {
    const raw = readFileSync(join(workflowsDir, "factory-fix.yml"), "utf8");
    const records = raw.indexOf("> .factory-handoff/branch");
    const bundles = raw.indexOf("git bundle create");
    expect(records, "the packaging step must write the branch file").toBeGreaterThan(0);
    expect(records, "it must be written before the bundle").toBeLessThan(bundles);
  });
});

describe("the merge gate and the Reviewer's verdict", () => {
  it("merges only through the tested decision, on the commit it decided about", () => {
    const raw = readFileSync(join(workflowsDir, "factory-merge.yml"), "utf8");
    expect(raw).toContain("factory-merge-run.ts");
    const run = readFileSync(join(process.cwd(), "scripts/factory/factory-merge-run.ts"), "utf8");
    expect(run).toContain("--match-head-commit");
  });

  it("names a missing verdict instead of letting silence read as approval", () => {
    // Silence used to read as approval: the reviewer's step had
    // continue-on-error, so a 25-minute timeout posted nothing and passed.
    // The gate now refuses on the absent signature, so the check reports the
    // miss by name; it no longer reddens the Change for a decision the gate
    // already makes.
    const raw = readFileSync(join(workflowsDir, "factory-reviewer.yml"), "utf8");
    expect(raw).toContain("Record the verdict");
    expect(raw).toContain("no verdict was written");
  });

  it("lets the Reviewer write the verdict file and nothing else", () => {
    const raw = readFileSync(join(process.cwd(), ".opencode/agents/reviewer.md"), "utf8");
    expect(raw).toContain('".factory-review/*": allow');
  });
});

describe("the retired explored-Issue worker cannot bypass ready admission", () => {
  const fix = () => readFileSync(join(workflowsDir, "factory-fix.yml"), "utf8");
  const janitor = () => readFileSync(join(workflowsDir, "factory-janitor.yml"), "utf8");

  it("keys the concurrency group by lane", () => {
    // One group for every lane would serialise the whole backlog again. The
    // whole expression, because the lane must reach the key for a `schedule`
    // run (no inputs) and for a dispatch, and a label that is not
    // `factory:explored` must not take lane 0's pending slot.
    const doc = parse(fix()) as { concurrency?: { group?: string; "cancel-in-progress"?: boolean } };
    expect(doc.concurrency?.group?.replace(/\s+/g, " ").trim()).toBe(
      "factory-fix-queue-${{ format('lane-{0}', inputs.lane || 0) }}",
    );
    expect(doc.concurrency?.["cancel-in-progress"]).toBe(false);
  });

  it("has no automatic trigger for unpromoted Explorer findings", () => {
    // Only the validated ready queue may start implementation. The legacy
    // definition is dormant; keep historical manual dispatches recognisable.
    const doc = parse(fix()) as { on?: Record<string, unknown> };
    expect(Object.keys(doc.on ?? {})).toEqual(["workflow_dispatch"]);
  });

  it("does not start on a repository_dispatch, which the action cannot run", () => {
    // "Unsupported event type: repository_dispatch" — after the queue job had
    // already claimed an Issue, which then went Blocked with no deliverable.
    const doc = parse(fix()) as { on?: Record<string, unknown> };
    expect(Object.keys(doc.on ?? {})).not.toContain("repository_dispatch");
    expect(fix()).not.toContain("client_payload");
  });

  it("tells the picker which slice of the queue to take", () => {
    expect(fix()).toContain('FACTORY_LANES: "3"');
    expect(fix()).toContain("FACTORY_LANE: ${{ inputs.lane || 0 }}");
  });

  it("feeds the validated queue from the heartbeat, as workflow_dispatch", () => {
    const wake = readFileSync(join(repoRoot, "scripts/factory/wake.sh"), "utf8");
    expect(wake).toContain('gh workflow run factory-issue.yml --repo "$repo" --ref "$ref" -f issue="$ready_issue"');
    expect(wake).not.toContain("dispatch factory-fix.yml");
    expect(wake).toContain("dispatch factory-reviewer.yml 1");
    expect(wake).toContain("dispatch factory-merge.yml 1 -f dry-run=false");
    expect(janitor()).toContain("scripts/factory/wake.sh");
  });
});

describe("a refused Change gets its round from the tick", () => {
  it("falls back to the picker on a dispatch with no PR", () => {
    // The reviewer signs a refuse and nothing happens until the loop runs; its
    // own cron is unreliable, so the tick must be able to start it.
    const doc = parse(readFileSync(join(workflowsDir, "factory-fix-loop.yml"), "utf8"));
    expect(doc.jobs.pick.if).toContain("inputs.pr == ''");
    expect(doc.jobs.pick.steps.at(-1).run).toBe("node scripts/factory/next-fix.ts");
    expect(doc.jobs.ledger.if).toContain("inputs.pr != ''");
  });
});

describe("the review is readable where a human reads it", () => {
  // The comment carries the whole review, in the thread a human reads. The
  // formal review is what branch protection counts and what `REQUEST_CHANGES`
  // blocks on, so both are posted: body in the comment, verdict in the review.
  it("posts the body as a comment and the verdict as a review", () => {
    const raw = readFileSync(join(workflowsDir, "factory-reviewer.yml"), "utf8");
    expect(raw).toContain('gh pr comment "$PR"');
    expect(raw).toContain('gh pr review "$PR"');
  });
});

describe("a tick can start the round the Reviewer just refused", () => {
  // `ledger` already falls back to `next-fix.ts` when a dispatch carries no PR,
  // and nothing could reach that path: `pr` was a required input, so every
  // dispatch had to name one. A refusal therefore waited on a run that a newer
  // refusal cancelled — 31 Changes with findings and no round on 2026-11-27.
  it("does not require a PR number on dispatch", () => {
    const doc = parse(readFileSync(join(workflowsDir, "factory-fix-loop.yml"), "utf8")) as {
      on?: unknown;
    } & Record<string, unknown>;
    const trigger = (doc.on ?? doc["true"]) as {
      workflow_dispatch?: { inputs?: Record<string, { required?: boolean }> };
    };
    expect(trigger.workflow_dispatch?.inputs?.pr?.required).toBe(false);
  });
});

describe("every App token is minted under the input v3 keeps", () => {
  // #1875 renamed one workflow; the other eight sat on `app-id:` until a human
  // noticed. v3 accepts both and deprecates the old name, so nothing goes red —
  // and when v4 drops it every factory role silently stops minting a token.
  const files = () => readdirSync(workflowsDir).filter((f) => f.endsWith(".yml"));

  it("never uses the deprecated app-id input", () => {
    for (const file of files()) {
      const raw = readFileSync(join(workflowsDir, file), "utf8");
      expect(/\n\s+app-id:/.test(raw), `${file} uses app-id:`).toBe(false);
    }
  });

  it("gives every create-github-app-token@v3 step a client-id", () => {
    for (const file of files()) {
      const doc = parse(readFileSync(join(workflowsDir, file), "utf8")) as {
        jobs?: Record<string, { steps?: Array<{ uses?: string; with?: Record<string, unknown> }> }>;
      };
      for (const [name, job] of Object.entries(doc.jobs ?? {})) {
        for (const step of job.steps ?? []) {
          if (!/actions\/create-github-app-token@v3/.test(step.uses ?? "")) continue;
          expect(step.with?.["client-id"], `${file} ${name}: token step without client-id`).toBeDefined();
        }
      }
    }
  });
});

describe("a round's bundle carries the branch the push job fetches", () => {
  // The round job packages its work as a bundle and the push job fetches
  // `refs/heads/$branch` out of it. A range bundle (`origin/$branch..HEAD`)
  // stores its tip as `HEAD` with no ref, so that fetch fails with "couldn't
  // find remote ref" — after the Attempt had already been recorded. Reproduced
  // 2026-11-27 with PR #1815's round (run 46033882168, push job).
  it("names the ref instead of relying on a range", () => {
    const raw = readFileSync(join(workflowsDir, "factory-fix-loop.yml"), "utf8");
    // The command wraps across a continuation line, so match the command as a
    // block rather than per line.
    expect(raw).toMatch(/git bundle create[\s\S]{0,200}?refs\/heads\/\$branch/);
    expect(raw).not.toMatch(/git bundle create[\s\S]{0,120}?\.\.HEAD/);
  });
});

describe("a lost Attempt stops the round instead of hiding in a budget of zero", () => {
  // `attempt.ts` exits 2 when the Attempt comment cannot be written, and 1 when
  // the round spent the budget. The ledger tolerated both with `|| true`, so a
  // failed write still ran the round, the count stayed at zero, and the same
  // Change was picked again — the three-round handoff could never fire.
  it("tolerates the budget exit and nothing else", () => {
    const raw = readFileSync(join(workflowsDir, "factory-fix-loop.yml"), "utf8");
    expect(raw).not.toMatch(/attempt\.ts "\$PR" review --set \|\| true/);
    expect(raw).toContain('if [ "$spent" -ne 0 ] && [ "$spent" -ne 1 ]; then');
  });
});

describe("a review is bounded by minutes that buy a verdict", () => {
  // On 2026-11-27 reviews used 66 of ~107 workflow minutes, and the only runs
  // that used their full budget wrote no verdict. Every review that finished
  // took 3-5 minutes.
  const reviewer = () =>
    parse(readFileSync(join(workflowsDir, "factory-reviewer.yml"), "utf8")) as {
      concurrency?: unknown;
      jobs?: Record<string, { steps?: Array<{ name?: string; "timeout-minutes"?: number }> }>;
    };

  it("skips a review whose head a newer push superseded", () => {
    const steps = reviewer().jobs?.reviewer?.steps ?? [];
    const run = (name: string) => String((steps.find((s) => s.name === name) as { run?: string })?.run ?? "");

    const guard = steps.find((s) => (s as { id?: string }).id === "current");
    expect(guard, "the reviewer must check whether its head is still current").toBeDefined();
    // The comparison, not merely the step: a guard that compares nothing passes
    // an existence check while protecting nothing.
    expect(run("Is this head still current?")).toContain("headRefOid");
    expect(run("Is this head still current?")).toContain("set -euo pipefail");
    const review = steps.find((s) => s.name === "Review the Change") as { if?: string } | undefined;
    expect(String(review?.if ?? "").replace(/\s+/g, " ").trim(), "reviewer agent re-checks paused at step time")
      .toBe("vars.FACTORY_PAUSED != 'true' && (github.event_name != 'pull_request' || steps.current.outputs.current == 'true')");

    // The pre-run skip leaves no body, so the marker must be written by the
    // guard itself — otherwise the signing step exits at its missing-body check
    // before it ever sees a supersession, and the verdict step reddens.
    expect(run("Is this head still current?")).toContain("superseded");
    // A push during the agent step must drop the post rather than sign the
    // newer head with a review of the older tree, and must not fail the check.
    const published = reviewer().jobs?.publish?.steps ?? [];
    const publishJob = reviewer().jobs?.publish as unknown as { if?: string } | undefined;
    expect(String(publishJob?.if ?? "").replace(/\s+/g, " ").trim(), "publish job re-checks paused")
      .toBe("always() && vars.FACTORY_PAUSED != 'true' && needs.pick.outputs.pr != '' && needs.reviewer.outputs.expected != ''");
    const signStep = published.find((s) => s.name === "Sign and post the review") as unknown as { if?: string } | undefined;
    expect(String(signStep?.if ?? "").replace(/\s+/g, " ").trim(), "sign step re-checks paused at step time")
      .toBe("always() && vars.FACTORY_PAUSED != 'true'");
    const checkStep = published.find((s) => s.name === "Publish current-head review check") as unknown as { if?: string } | undefined;
    expect(String(checkStep?.if ?? "").replace(/\s+/g, " ").trim(), "publish-check step re-checks paused at step time")
      .toBe("always() && vars.FACTORY_PAUSED != 'true' && steps.publisher.outputs.token != '' && needs.reviewer.outputs.expected != ''");
    const sign = String((published.find((s) => s.name === "Sign and post the review") as { run?: string })?.run ?? "");
    expect(sign).toContain("superseded");
    expect(sign.indexOf(".factory-review/superseded")).toBeLessThan(sign.indexOf('if [ ! -s "$body" ]'));
    expect(sign).toContain("needs.reviewer.outputs.expected");
    expect(String((published.find((s) => s.name === "Record the verdict") as { run?: string })?.run)).toContain("superseded");
    expect(String((published.find((s) => s.name === "Record the verdict") as { run?: string })?.run)).toContain("exit 0");
  });

  it("asks the verified guard before synthesizing or posting a verdict", () => {
    const published = reviewer().jobs?.publish?.steps ?? [];
    const sign = String((published.find((s) => s.name === "Sign and post the review") as { run?: string })?.run ?? "");
    // The guard must run before the synthesized refusal and before the post:
    // a racing run that has not seen the prior verdict must stand down, not
    // overwrite the check the signed verdict already owns.
    const firstGuard = sign.indexOf('node "$guard"');
    expect(firstGuard).toBeGreaterThan(-1);
    expect(sign.indexOf("did not finish writing its review")).toBeGreaterThan(firstGuard);
    expect(sign.indexOf("gh pr review")).toBeGreaterThan(firstGuard);
    // A second guard immediately before posting closes the remaining window.
    expect(sign.indexOf('node "$guard"', firstGuard + 1)).toBeGreaterThan(firstGuard);
    // Invoked from the pinned runtime, because this job checks out the default
    // branch and cannot rely on a consumer symlink the Change itself adds.
    expect(sign).toContain('.factory-runtime/scripts/factory/publish-guard.mjs');
    expect(sign).not.toContain("node scripts/factory/publish-guard.mjs");
  });

  it("always leaves a signed verdict and never posts the same head twice", () => {
    const raw = readFileSync(join(workflowsDir, "factory-reviewer.yml"), "utf8");
    const published = reviewer().jobs?.publish?.steps ?? [];
    const sign = String((published.find((s) => s.name === "Sign and post the review") as { run?: string })?.run ?? "");
    // A step-limit kill wrote no body: the publisher synthesizes the honest
    // one instead of posting nothing and looking unreviewed to every trigger.
    expect(sign).toContain("did not finish writing its review");
    expect(sign).toContain('verdict="refuse"');
    // The check step reads the verdict FILE, so the synthesized refusal must
    // land there too — otherwise an approve-then-timeout publishes green.
    expect(sign).toContain("printf 'refuse\\n' > .factory-review/verdict");
    // One signed verdict per head, whatever raced to post it first.
    expect(sign).toContain("already carries a signed verdict");
    expect(sign).toContain("factory:reviewed:");
    // Event and dispatch picks run the same predicate as the schedule.
    expect(raw).toContain("next-review.ts --only");
  });

  it("caps the step and serialises rather than cancelling", () => {
    const doc = reviewer();
    // Serialised, not cancelled: the janitor dispatches review twice per tick,
    // and cancel-in-progress let a tick kill the review it had just picked.
    // The key is per Change, because a shared one also dropped every run of a
    // batch but the first — eight dispatches, one review, seven cancellations.
    expect(doc.concurrency).toEqual({
      group: "factory-review-${{ inputs.pr || github.event.pull_request.number || 'pick' }}",
      "cancel-in-progress": false,
    });
    const step = doc.jobs?.reviewer?.steps?.find((s) => s.name === "Review the Change");
    // 12 was fitted to docs-only diffs and killed real code reviews mid-read;
    // 20 still halves the old 25. The Mordecai migration diff (a whole vendored
    // factory tree deleted for the runtime extraction) killed two reviews mid-read at
    // 20 as well; 60 buys a verdict on migration-scale diffs, still bounded
    // by the reviewer job's 75-minute backstop.
    const cap = step?.["timeout-minutes"] ?? 0;
    expect(cap).toBeGreaterThanOrEqual(15);
    expect(cap).toBeLessThanOrEqual(65);
  });

  it("every job invoking scripts/factory materializes Mordecai @v1.4.1 (factory-runtime action, no submodule)", () => {
    for (const file of workflowFiles) {
      const doc = parse(readFileSync(join(workflowsDir, file), "utf8")) as Workflow;
      for (const [jobName, job] of Object.entries(doc.jobs ?? {})) {
        const steps = job.steps ?? [];
        const invokesFactory = steps.some(
          (s) => typeof s.run === "string" && /(scripts\/factory\/|pnpm test|vitest)/.test(s.run),
        );
        if (!invokesFactory) continue;
        const hasRuntime = steps.some((s) => s.uses?.startsWith("Cabeda/mordecai/.github/actions/factory-runtime@"));
        expect(hasRuntime, `${file} job ${jobName} invokes scripts/factory without the factory-runtime action`).toBe(true);
      }
    }
  });

  it("every Mordecai action pin is the same SHA, tag and ref (no mixed-version jobs)", () => {
    const PIN_SHA = "cc43ddd3824ac23393cd87a6624848fead448921";
    const PIN_TAG = "v1.22.0";
    const ACTIONS = ["factory-runtime", "factory-token"];
    let pinCount = 0;
    for (const file of workflowFiles) {
      const raw = readFileSync(join(workflowsDir, file), "utf8");
      // Raw scan: covers job-level reusable workflows too, and every scan
      // below uses a closed allowlist so a typo or a pin without its version
      // comment cannot satisfy itself. GitHub resolves owner/repo case-
      // insensitively, so the global scan is too: a re-cased pin must fail
      // the exact-format assertion instead of matching nothing.
      for (const match of raw.matchAll(/^[ \t]*(?:- )?uses:\s*(Cabeda\/mordecai\/\S+)(?:\s+#.*)?\s*$/gim)) {
        expect(match[1], `${file} mordecai uses pin`).toMatch(
          new RegExp(`^Cabeda/mordecai/\\.github/actions/(${ACTIONS.join("|")})@${PIN_SHA}$`),
        );
      }
      for (const match of raw.matchAll(/Cabeda\/mordecai\/\.github\/actions\/[a-z-]+@[0-9a-f]{40}(?:\s+#\s+v[\d.]+)?/gi)) {
        pinCount++;
        expect(match[0], `${file} mordecai pin format`).toMatch(
          new RegExp(`^Cabeda/mordecai/\\.github/actions/(${ACTIONS.join("|")})@${PIN_SHA} # ${PIN_TAG.replaceAll(".", "\\.")}$`),
        );
        const rest = raw.slice(match.index + match[0].length).split("\n")[0];
        expect(rest.trim(), `${file} pin line ends after the tag`).toBe("");
      }
      const doc = parse(raw) as Workflow;
      for (const [jobName, job] of Object.entries(doc.jobs ?? {})) {
        const jobUses = (job as { uses?: string }).uses;
        if (jobUses?.toLowerCase().startsWith("cabeda/mordecai/")) {
          const action = jobUses.split("/").pop()?.split("@")[0];
          expect(ACTIONS, `${file} ${jobName} job action name`).toContain(action);
          expect(jobUses, `${file} ${jobName} job pin`).toBe(`Cabeda/mordecai/.github/actions/${action}@${PIN_SHA}`);
        }
        for (const step of job.steps ?? []) {
          if (!step.uses?.toLowerCase().startsWith("cabeda/mordecai/")) continue;
          const action = step.uses.split("/").pop()?.split("@")[0];
          expect(ACTIONS, `${file} ${jobName} action name`).toContain(action);
          // Input shape pins the action kind: a pairwise runtime<->token swap
          // keeps counts and well-formedness, so role/ref inputs decide.
          if (step.with?.role !== undefined) expect(action, `${file} ${jobName} role step mints a token`).toBe("factory-token");
          if (step.with?.ref !== undefined) expect(action, `${file} ${jobName} ref step materializes runtime`).toBe("factory-runtime");
          expect(step.uses, `${file} ${jobName} pin`).toBe(
            `Cabeda/mordecai/.github/actions/${action}@${PIN_SHA}`,
          );
          const ref = step.with?.ref;
          if (step.uses?.includes("factory-runtime")) {
            // The action's ref defaults to floating v1: a runtime step
            // without it silently materializes the latest v1.x tree.
            expect(String(ref), `${file} ${jobName} runtime ref input`).toBe(PIN_TAG);
          } else if (ref !== undefined) {
            expect(String(ref), `${file} ${jobName} ref input`).toBe(PIN_TAG);
          }
        }
      }
    }
    expect(pinCount, "the pin scans matched the expected population of pins").toBe(71);
    // Per-action populations: swapping factory-runtime <-> factory-token on a
    // step must fail even though the extracted-name expectation would pass.
    const allRaw = workflowFiles.map(file => readFileSync(join(workflowsDir, file), "utf8")).join("\n");
    expect([...allRaw.matchAll(/factory-runtime@/g)]).toHaveLength(53);
    expect([...allRaw.matchAll(/factory-token@/g)]).toHaveLength(18);
    for (const script of ["scripts/worktree-bootstrap.sh", "scripts/install-hooks.sh"]) {
      const source = readFileSync(join(repoRoot, script), "utf8");
      expect([...source.matchAll(/^MORDECAI_REF=(.*)$/gm)].map(match => match[1]), `${script} MORDECAI_REF`).toEqual([PIN_TAG]);
    }
  });

  it("materialized runtime HEAD equals the pinned SHA (tags are mutable)", () => {
    const PIN_SHA = "cc43ddd3824ac23393cd87a6624848fead448921";
    const PIN_TAG = "v1.22.0";
    const runtime = join(repoRoot, ".factory-runtime");
    // Read .git/HEAD directly: `git -C` would discover the parent repo if the
    // runtime clone were momentarily absent, masking a missing materialization.
    const gitHead = readFileSync(join(runtime, ".git/HEAD"), "utf8").trim();
    const head = gitHead.startsWith("ref:")
      ? readFileSync(join(runtime, ".git", gitHead.slice("ref:".length).trim()), "utf8").trim()
      : gitHead;
    expect(head).toBe(PIN_SHA);
    // CI materializes via the factory-runtime action (no marker); the local
    // bootstrap scripts write .mordecai-ref. When present it must agree.
    const marker = join(runtime, ".mordecai-ref");
    if (existsSync(marker)) expect(readFileSync(marker, "utf8")).toBe(PIN_TAG);
  });

  it("every runtime step binds the FACTORY_* variables its script reads (config-combination parity)", async () => {
    // The runtime reads deployment configuration from env with code defaults,
    // so an unbound variable silently falls back instead of failing — the
    // deliver steps ran for releases with FACTORY_RUNTIME_SHA bound nowhere,
    // and decisions resolved the default blocked label while the park honoured
    // the configured one. Enumerate the combinations that matter: each script
    // × the variables it reads must be bound at workflow, job, or step level.
    const required: Record<string, string[]> = {
      "admission.ts": ["FACTORY_READY_LABEL", "FACTORY_BLOCKED_LABEL", "FACTORY_MAX_IN_FLIGHT", "FACTORY_ACTIVE_HOURS", "FACTORY_LEASE_TTL_HOURS", "FACTORY_RISK_LABELS"],
      "decisions.ts": ["FACTORY_READY_LABEL", "FACTORY_BLOCKED_LABEL", "FACTORY_RUNTIME_SHA", "FACTORY_ATTEMPTS_PER_TASK"],
      "deliver.ts": ["FACTORY_RUNTIME_SHA", "FACTORY_READY_LABEL", "FACTORY_BLOCKED_LABEL", "FACTORY_LEASE_TTL_HOURS"],
      "blocked-nudge.ts": ["FACTORY_BLOCKED_LABEL"],
      "backlog-report.ts": ["FACTORY_READY_LABEL", "FACTORY_BLOCKED_LABEL"],
      "attempt.ts": ["FACTORY_BLOCKED_LABEL", "FACTORY_ATTEMPTS_PER_TASK"],
      "issue-attempt.ts": ["FACTORY_ATTEMPTS_PER_TASK", "FACTORY_ISSUES_PER_DAY"],
      "housekeep.ts": ["FACTORY_ATTEMPTS_PER_TASK"],
      "factory-merge-run.ts": ["FACTORY_BLOCKED_LABEL"],
      "automerge-run.ts": ["FACTORY_BLOCKED_LABEL"],
      "next-fix.ts": ["FACTORY_BLOCKED_LABEL", "FACTORY_ATTEMPTS_PER_TASK"],
      "next-issue.ts": ["FACTORY_BLOCKED_LABEL"],
      "intake.ts": ["FACTORY_READY_LABEL", "FACTORY_BLOCKED_LABEL"],
      "triage.ts": ["FACTORY_READY_LABEL", "FACTORY_BLOCKED_LABEL"],
      "doctor.mjs": ["FACTORY_READY_LABEL", "FACTORY_BLOCKED_LABEL"],
      "next-review.ts": ["FACTORY_REVIEW_APP_ID"],
      "wake.sh": ["FACTORY_READY_LABEL", "FACTORY_BLOCKED_LABEL", "FACTORY_MAX_IN_FLIGHT", "FACTORY_ACTIVE_HOURS", "FACTORY_LEASE_TTL_HOURS", "FACTORY_RISK_LABELS"],
    };
    let checked = 0;
    for (const file of workflowFiles) {
      const doc = parse(readFileSync(join(workflowsDir, file), "utf8")) as unknown as {
        env?: Record<string, unknown>;
        jobs?: Record<string, { env?: Record<string, unknown>; steps?: Array<{ run?: string; env?: Record<string, unknown> }> }>;
      };
      for (const [jobName, job] of Object.entries(doc.jobs ?? {})) {
        for (const step of job.steps ?? []) {
          if (typeof step.run !== "string") continue;
          // Nearest-scope effective values: a job/step binding shadows the
          // workflow one, and a swapped or hard-coded value must fail here,
          // not silently default in the runtime.
          const bound = new Map<string, unknown>([
            ...Object.entries(doc.env ?? {}),
            ...Object.entries(job.env ?? {}),
            ...Object.entries(step.env ?? {}),
          ]);
          for (const [script, vars] of Object.entries(required)) {
            const invocations = script === "admission.ts"
              ? step.run.split("\n").filter(line => /node\s+scripts\/factory\/admission\.ts/.test(line))
              : step.run.includes(`scripts/factory/${script}`) ? [script] : [];
            if (invocations.length === 0) continue;
            checked++;
            // Claim/release/verify read only the queue + lease inputs; the
            // admission decision itself consumes the full limits set. The
            // reduced set applies only when every invocation in the step is
            // a claim/release/verify.
            const effective = script === "admission.ts" && invocations.every(line => /--(claim|release|verify)\b/.test(line))
              ? ["FACTORY_READY_LABEL", "FACTORY_BLOCKED_LABEL", "FACTORY_LEASE_TTL_HOURS"]
              : vars;
            for (const variable of effective) {
              // FACTORY_REVIEW_APP_ID is the picker-facing name for the same
              // repository variable that mints the reviewer App token.
              const expectedSource = variable === "FACTORY_REVIEW_APP_ID" ? "FACTORY_APP_ID" : variable;
              expect(bound.get(variable), `${file} ${jobName} ${script} binds ${variable} from vars`).toBe(`\${{ vars.${expectedSource} }}`);
            }
          }
        }
      }
    }
    expect(checked, "the parity scan matched the expected step population").toBe(27);
    // The decisions pick trigger must honour the configured blocked label:
    // a dropped fallback silently stops wakeups on the default config.
    const decisions = readFileSync(join(workflowsDir, "factory-decisions.yml"), "utf8").replace(/\s+/g, " ");
    expect(decisions).toContain("github.event.label.name == (vars.FACTORY_BLOCKED_LABEL || 'factory:blocked')");
    expect(decisions).toContain("github.event.label.name == 'needs-human'");
    expect(decisions).toContain("vars.FACTORY_PAUSED != 'true'");
    const decisionsDoc = parse(readFileSync(join(workflowsDir, "factory-decisions.yml"), "utf8")) as unknown as {
      jobs: Record<string, { if?: string; steps?: Array<{ run?: string; if?: string; env?: Record<string, unknown>; "continue-on-error"?: unknown }> }>;
    };
    const squeeze = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();
    // Exact expressions: a leading && swapped to || survives a substring pin
    // while letting pick/triage/decide run when paused, and always() ||
    // !cancelled() lets a cancelled run dispatch.
    expect(squeeze(decisionsDoc.jobs.pick?.if), "pick job gate starts exactly !paused && app")
      .toBe("vars.FACTORY_PAUSED != 'true' && vars.FACTORY_APP_ID != '' && (github.event_name != 'issue_comment' || (github.event.comment.user.type != 'Bot' && (contains(github.event.comment.body, '/factory resume') || contains(github.event.comment.body, '/factory agree') || (vars.FACTORY_APP_SLUG != '' && contains(github.event.comment.body, vars.FACTORY_APP_SLUG))))) && ((github.event_name != 'issues' && github.event_name != 'pull_request_target') || github.event.label.name == (vars.FACTORY_BLOCKED_LABEL || 'factory:blocked') || github.event.label.name == 'needs-human')");
    expect(squeeze(decisionsDoc.jobs.triage?.if), "triage job gate starts exactly !paused && app")
      .toBe("vars.FACTORY_PAUSED != 'true' && vars.FACTORY_APP_ID != '' && (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' || (github.event_name == 'issue_comment' && github.event.comment.user.type != 'Bot' && (contains(github.event.comment.body, '/factory agree') || (vars.FACTORY_APP_SLUG != '' && contains(github.event.comment.body, vars.FACTORY_APP_SLUG)))))");
    expect(squeeze(decisionsDoc.jobs.decide?.if), "decide job gate is exactly !paused && targets")
      .toBe("vars.FACTORY_PAUSED != 'true' && needs.pick.outputs.targets != '' && needs.pick.outputs.targets != '[]'");
    expect(squeeze(decisionsDoc.jobs.wake?.if), "wake job gate is exactly always && !cancelled && targets")
      .toBe("always() && !cancelled() && needs.pick.outputs.targets != '' && needs.pick.outputs.targets != '[]'");
    // The decide step re-checks paused at step time: a pause flipped in while
    // the leg was queued or minting its token must not mutate.
    const decideJobSteps = decisionsDoc.jobs.decide?.steps ?? [];
    const decideStep = decideJobSteps.find(step => typeof step.run === "string" && step.run.includes("scripts/factory/decisions.ts"));
    expect(squeeze(decideStep?.if), "decide decisions step paused guard").toBe("vars.FACTORY_PAUSED != 'true'");
    const triageSteps = decisionsDoc.jobs.triage?.steps ?? [];
    const triageStep = triageSteps.find(step => typeof step.run === "string" && step.run.includes("scripts/factory/triage.ts"));
    expect(squeeze(triageStep?.if), "triage offers step paused guard").toBe("vars.FACTORY_PAUSED != 'true'");
    // Every decisions job fails closed when the materialized runtime HEAD
    // disagrees with the stamped pin variable (or it is unset): code and
    // marker revision must come from one source.
    const verifyRuns = new Set<string>();
    for (const jobName of ["pick", "triage", "decide", "wake"]) {
      const steps = decisionsDoc.jobs[jobName]?.steps ?? [];
      const verifyAt = steps.findIndex(step => step.run?.includes("git -C .factory-runtime rev-parse HEAD"));
      const consumerAt = steps.findIndex(step => typeof step.run === "string" &&
        (step.run.includes("decisions.ts") || step.run.includes("triage.ts")));
      expect(verifyAt, `${jobName} verifies the materialized pin`).toBeGreaterThan(-1);
      expect(steps[verifyAt]?.run).toContain('exit 1');
      expect(steps[verifyAt]?.env?.FACTORY_RUNTIME_SHA, `${jobName} verify step binds the pin var`)
        .toBe("${{ vars.FACTORY_RUNTIME_SHA }}");
      expect(consumerAt === -1 || verifyAt < consumerAt, `${jobName} verifies before its consumer step`).toBe(true);
      verifyRuns.add(String(steps[verifyAt]?.run ?? ""));
    }
    expect(verifyRuns.size, "all four verify copies are identical").toBe(1);
    // Deliver jobs (live and dormant) verify before deliver.ts stamps markers,
    // with copies identical to the decisions verify step.
    for (const file of ["factory-issue.yml", "factory-fix.yml"]) {
      const doc = parse(readFileSync(join(workflowsDir, file), "utf8")) as unknown as {
        jobs: Record<string, { steps?: Array<{ run?: string; env?: Record<string, unknown> }> }>;
      };
      const deliverJob = Object.values(doc.jobs).find(job =>
        (job.steps ?? []).some(step => step.run === "node scripts/factory/deliver.ts"));
      const dSteps = deliverJob?.steps ?? [];
      const dVerify = dSteps.findIndex(step => step.run?.includes("git -C .factory-runtime rev-parse HEAD"));
      const dDeliver = dSteps.findIndex(step => step.run === "node scripts/factory/deliver.ts");
      expect(dVerify, `${file} deliver job verifies the pin`).toBeGreaterThan(-1);
      expect(dVerify).toBeLessThan(dDeliver);
      expect(String(dSteps[dVerify]?.run ?? "")).toContain("exit 1");
      expect(dSteps[dVerify]?.env?.FACTORY_RUNTIME_SHA, `${file} deliver verify binds the pin var`)
        .toBe("${{ vars.FACTORY_RUNTIME_SHA }}");
      expect(String(dSteps[dVerify]?.run ?? ""), `${file} deliver verify copy matches decisions copies`)
        .toBe([...verifyRuns][0]);
    }
    {
      // Execute one deliver verify copy in a fixture repo: unset/mismatch fail, match passes.
      const doc = parse(readFileSync(join(workflowsDir, "factory-issue.yml"), "utf8")) as unknown as {
        jobs: Record<string, { steps?: Array<{ run?: string }> }>;
      };
      const deliverJob = Object.values(doc.jobs).find(job =>
        (job.steps ?? []).some(step => step.run === "node scripts/factory/deliver.ts"));
      const verifyRun = String((deliverJob?.steps ?? []).find(step => step.run?.includes("rev-parse HEAD"))?.run ?? "");
      const dir = mkdtempSync(join(tmpdir(), "factory-deliver-verify-"));
      try {
        const runtime = join(dir, ".factory-runtime");
        mkdirSync(runtime, { recursive: true });
        const { execFileSync: runGit, spawnSync: runShell2 } = await import("node:child_process");
        // A pre-push hook exports GIT_DIR; without scrubbing, fixture commits
        // land on the caller's branch instead of the fixture repo.
        const scrubbedGitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
        runGit("git", ["init", "-q", "-b", "main", runtime], { cwd: runtime, env: scrubbedGitEnv });
        runGit("git", ["-c", "user.name=Factory Test", "-c", "user.email=123@factory.invalid", "-C", runtime, "commit", "-q", "--allow-empty", "-m", "fixture"], { cwd: runtime, env: scrubbedGitEnv });
        const realHead = runGit("git", ["-C", runtime, "rev-parse", "HEAD"], { cwd: runtime, encoding: "utf8", env: scrubbedGitEnv }).toString().trim();
        const runDeliverPin = (pin: string) => runShell2("bash", ["-euc", verifyRun], {
          cwd: dir, encoding: "utf8", env: { ...scrubbedGitEnv, FACTORY_RUNTIME_SHA: pin },
        });
        expect(runDeliverPin("").status, "deliver verify unset pin fails closed").not.toBe(0);
        expect(runDeliverPin("b".repeat(40)).status, "deliver verify mismatch fails closed").not.toBe(0);
        expect(runDeliverPin(realHead).status, "deliver verify match passes").toBe(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    {
      const mergeDoc = parse(readFileSync(join(workflowsDir, "factory-merge.yml"), "utf8")) as unknown as {
        jobs: { merge: { if?: string; steps?: Array<{ name?: string; if?: string }> } };
      };
      expect(squeeze(mergeDoc.jobs.merge.if), "merge job paused conjunct is exact")
        .toBe("vars.FACTORY_PAUSED != 'true' && vars.FACTORY_APP_ID != ''");
      const mergeStep = (mergeDoc.jobs.merge.steps ?? []).find(s => s.name === "Merge the eligible Changes");
      expect(squeeze(mergeStep?.if), "merge step re-checks paused at step time")
        .toBe("vars.FACTORY_PAUSED != 'true'");
      const fixDoc = parse(readFileSync(join(workflowsDir, "factory-fix-loop.yml"), "utf8")) as unknown as {
        jobs: Record<string, { if?: string }>;
      };
      expect(squeeze(fixDoc.jobs.kick?.if), "kick job paused/event predicate is exact").toBe(
        "always() && !cancelled() && vars.FACTORY_PAUSED != 'true' && vars.FACTORY_APP_ID != '' && vars.FACTORY_MODEL != '' && (needs.pick.outputs.pr != '' || (github.event_name == 'pull_request_review' && contains(github.event.review.body, '<!-- factory:findings -->')) || (github.event_name == 'issue_comment' && github.event.issue.pull_request != null && (contains(github.event.comment.body, '<!-- factory:findings -->') || (github.event.comment.user.type != 'Bot' && vars.FACTORY_APP_SLUG != '' && contains(github.event.comment.body, vars.FACTORY_APP_SLUG)))) || (github.event_name == 'check_suite' && github.event.check_suite.conclusion == 'failure' && startsWith(github.event.check_suite.head_branch, 'factory/') && github.event.check_suite.pull_requests[0] != null) )",
      );
      expect(squeeze(fixDoc.jobs.ledger?.if)).toBe(
        "vars.FACTORY_PAUSED != 'true' && vars.FACTORY_APP_ID != '' && vars.FACTORY_MODEL != '' && inputs.pr != '' && (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch')",
      );
    }
    // Every job that materializes the runtime verifies its materialized HEAD
    // against the stamped pin before any consumer runs; the copy is identical
    // and must not be weakened with continue-on-error.
    {
      let materializingJobs = 0;
      const globalRuns = new Set<string>();
      for (const file of workflowFiles) {
        const doc = parse(readFileSync(join(workflowsDir, file), "utf8")) as unknown as {
          jobs?: Record<string, { steps?: Array<{ name?: string; uses?: string; run?: string; env?: Record<string, unknown>; if?: string; "continue-on-error"?: unknown }> }>;
        };
        for (const [jobName, job] of Object.entries(doc.jobs ?? {})) {
          const steps = job.steps ?? [];
          const runtimeAt = steps.findIndex(step => typeof step.uses === "string" && step.uses.includes("Cabeda/mordecai/.github/actions/factory-runtime@"));
          if (runtimeAt === -1) continue;
          materializingJobs += 1;
          const verifyAt = steps.findIndex(step => typeof step.run === "string" && step.run.includes("git -C .factory-runtime rev-parse HEAD"));
          expect(verifyAt, `${file} ${jobName} verifies the materialized pin`).toBeGreaterThan(runtimeAt);
          expect(steps[verifyAt]?.["continue-on-error"], `${file} ${jobName} verify cannot be softened`).not.toBe(true);
          expect(steps[verifyAt]?.if, `${file} ${jobName} verify has no skip condition`).toBeUndefined();
          expect(steps[verifyAt]?.env?.FACTORY_RUNTIME_SHA, `${file} ${jobName} verify binds the pin var`)
            .toBe("${{ vars.FACTORY_RUNTIME_SHA }}");
          expect(String(steps[verifyAt]?.run ?? ""), `${file} ${jobName} verify fails closed`).toContain("exit 1");
          const consumerAt = steps.findIndex((step, index) => index > runtimeAt && index !== verifyAt &&
            ((typeof step.run === "string" && /(scripts\/factory|\.factory-runtime)/.test(step.run)) ||
             JSON.stringify(step).includes("scripts/factory")));
          expect(consumerAt === -1 || verifyAt < consumerAt, `${file} ${jobName} verifies before its consumer`)
            .toBe(true);
          globalRuns.add(String(steps[verifyAt]?.run ?? ""));
        }
      }
      expect(materializingJobs, "every materializing job was checked").toBe(53);
      expect(globalRuns.size, "every verify copy is identical").toBe(1);
    }
    // Mutating janitor/automerge/sweep steps re-check paused at step time.
    const guardOf = (file: string, stepName: string) => {
      const doc = parse(readFileSync(join(workflowsDir, file), "utf8")) as unknown as {
        jobs: Record<string, { steps?: Array<{ name?: string; if?: string; run?: string }> }>;
      };
      for (const job of Object.values(doc.jobs)) {
        const step = (job.steps ?? []).find(s => s.name === stepName);
        if (step) return step;
      }
      return undefined;
    };
    for (const [file, name] of [
      ["factory-janitor.yml", "Nudge Blocked Issues that have waited seven days"],
      ["factory-janitor.yml", "Reconcile queue state"],
      ["factory-janitor.yml", "Housekeeping"],
      ["factory-automerge.yml", "Arm auto-merge on eligible dependency bumps"],
      ["factory-sweep.yml", "Sweep the open Changes"],
    ] as const) {
      expect(guardOf(file, name)?.if, `${file} ${name} step-time paused guard`).toBe("vars.FACTORY_PAUSED != 'true'");
    }
    {
      const dir = mkdtempSync(join(tmpdir(), "factory-pin-verify-"));
      try {
        const runtime = join(dir, ".factory-runtime");
        mkdirSync(runtime, { recursive: true });
        const verifyRun = String(
          (decisionsDoc.jobs.pick?.steps ?? []).find(step => typeof step.run === "string" && step.run.includes("rev-parse HEAD"))?.run ?? "",
        );
        expect(verifyRun).toContain("exit 1");
        const { execFileSync: runGit, spawnSync: runShell } = await import("node:child_process");
        const scrubbedGitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
        runGit("git", ["init", "-q", "-b", "main", runtime], { cwd: runtime, env: scrubbedGitEnv });
        runGit("git", ["-c", "user.name=Factory Test", "-c", "user.email=123@factory.invalid", "-C", runtime, "commit", "-q", "--allow-empty", "-m", "fixture"], { cwd: runtime, env: scrubbedGitEnv });
        const realHead = runGit("git", ["-C", runtime, "rev-parse", "HEAD"], { cwd: runtime, encoding: "utf8", env: scrubbedGitEnv }).toString().trim();
        const runWithPin = (pin: string) => runShell("bash", ["-euc", verifyRun], {
          cwd: dir, encoding: "utf8", env: { ...scrubbedGitEnv, FACTORY_RUNTIME_SHA: pin },
        });
        expect(runWithPin("").status, "unset pin fails closed").not.toBe(0);
        expect(runWithPin("b".repeat(40)).status, "mismatched pin fails closed").not.toBe(0);
        expect(runWithPin(realHead).status, "matching pin passes").toBe(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    // The wake step must see the paused var (wake.sh no-ops on it), and the
    // complete step must re-check it: wake.sh exits 0 when paused, so without
    // the conjunct a pause flipped in after pick strips factory:resume-pending
    // for a wake that never dispatched.
    const decideSteps = decisionsDoc.jobs.wake?.steps ?? [];
    const wakeStep = decideSteps.find(step => typeof step.run === "string" && step.run.includes("wake.sh"));
    expect(wakeStep?.env?.FACTORY_PAUSED, "wake step binds FACTORY_PAUSED").toBe("${{ vars.FACTORY_PAUSED }}");
    expect(wakeStep?.run, "wake step runs wake.sh directly").toBe("bash scripts/factory/wake.sh");
    expect(wakeStep?.["continue-on-error"], "wake step must not swallow a failed dispatch").not.toBe(true);
    const completeStep = decideSteps.find(step => typeof step.run === "string" && step.run.includes("decisions.ts --complete"));
    // Exact match: prepending always() would complete the handoff even when
    // wake.sh itself failed, stripping pending for a dispatch that never ran.
    expect(String(completeStep?.if ?? ""), "complete step gate is exactly resumed && !paused")
      .toBe("steps.decisions.outputs.resumed == 'true' && vars.FACTORY_PAUSED != 'true'");
    // Doctor needs the branch and review signing key before the label check
    // can run: without them the setup check dies on missing context first.
    const setupDoc = parse(readFileSync(join(workflowsDir, "factory-setup.yml"), "utf8")) as unknown as {
      jobs: { doctor: { strategy?: { matrix?: { role?: string[] } }; steps: Array<{ name?: string; run?: string; if?: string; uses?: string; with?: Record<string, string>; env?: Record<string, unknown> }> } };
    };
    const factoryRoles = Object.keys((parse(readFileSync(join(repoRoot, "factory.yaml"), "utf8")) as { roles?: Record<string, unknown> }).roles ?? {});
    expect(setupDoc.jobs.doctor.strategy?.matrix?.role?.slice().sort(), "doctor matrix covers every configured role")
      .toEqual(factoryRoles.slice().sort());
    const doctorStep = setupDoc.jobs.doctor.steps.find(step => typeof step.run === "string" && step.run.includes("doctor.mjs"));
    expect(doctorStep?.if, "doctor runs only for the reviewer role").toBe("matrix.role == 'reviewer'");
    expect(doctorStep?.env?.GH_TOKEN, "doctor uses the owner token for rules read").toBe("${{ secrets.FACTORY_PAT }}");
    expect(doctorStep?.env?.REVIEWER_APP_ID, "doctor uses the minted reviewer App id").toBe("${{ steps.app-token.outputs.app-id }}");
    const gateStep = setupDoc.jobs.doctor.steps.find(step => step.name === "Require an owner token for branch-rule validation");
    expect(gateStep?.if, "owner-token preflight runs for the reviewer role").toBe("matrix.role == 'reviewer'");
    expect(gateStep?.env?.OWNER_TOKEN, "preflight checks FACTORY_PAT").toBe("${{ secrets.FACTORY_PAT }}");
    expect(String(gateStep?.run ?? ""), "preflight gives the owner an actionable message").toContain("FACTORY_PAT secret with repository administration read");
    expect(setupDoc.jobs.doctor.steps.indexOf(gateStep!), "owner-token preflight runs before doctor")
      .toBeLessThan(setupDoc.jobs.doctor.steps.indexOf(doctorStep!));
    const mintAt = setupDoc.jobs.doctor.steps.findIndex(step => step.uses?.startsWith("Cabeda/mordecai/.github/actions/factory-token"));
    expect(mintAt, "doctor matrix mints a token before the doctor step runs")
      .toBeLessThan(setupDoc.jobs.doctor.steps.indexOf(doctorStep!));
    const { spawnSync } = await import("node:child_process");
    const runGate = (token: string) => spawnSync("bash", ["-e", "-c", String(gateStep?.run ?? "")], {
      encoding: "utf8", env: { ...process.env, OWNER_TOKEN: token },
    });
    const missingToken = runGate("");
    expect(missingToken.status, "empty OWNER_TOKEN fails the preflight").not.toBe(0);
    expect(missingToken.stdout + missingToken.stderr).toContain("FACTORY_PAT secret with repository administration read");
    const withToken = runGate("x");
    expect(withToken.status, "a present OWNER_TOKEN passes the preflight").toBe(0);
    expect(withToken.stdout.trim()).toBe("");
    const setupToken = setupDoc.jobs.doctor.steps.find(step => step.uses?.startsWith("Cabeda/mordecai/.github/actions/factory-token"));
    expect(setupToken?.with?.role, "setup mints each matrix leg's role").toBe("${{ matrix.role }}");
    expect(setupToken?.with?.identities).toBe("${{ secrets.FACTORY_IDENTITIES }}");
    expect(setupToken?.with?.["legacy-id"]).toBe("${{ vars.FACTORY_APP_ID }}");
    expect(setupToken?.with?.["legacy-key"]).toBe("${{ secrets.FACTORY_APP_KEY }}");
    const issueDoc = parse(readFileSync(join(workflowsDir, "factory-issue.yml"), "utf8")) as unknown as {
      jobs: Record<string, { steps?: Array<{ id?: string; if?: string; run?: string; env?: Record<string, unknown> }> }>;
    };
    const reserveStep = Object.values(issueDoc.jobs).flatMap(job => job.steps ?? []).find(step => step.id === "reserve");
    expect(String(reserveStep?.if ?? "").replace(/\s+/g, " ").trim(), "reserve rechecks paused and runs only after admission")
      .toBe("vars.FACTORY_PAUSED != 'true' && steps.admit.outputs.run == 'true'");
    expect(reserveStep?.run).toContain("node scripts/factory/issue-attempt.ts");
    expect(reserveStep?.env?.GH_TOKEN, "reserve uses the workflow token").toBe("${{ github.token }}");
    expect(reserveStep?.env?.ISSUE, "reserve accepts event and workflow_dispatch issue targets").toBe("${{ github.event.issue.number || inputs.issue }}");
    expect(reserveStep?.env?.FACTORY_ATTEMPTS_PER_TASK).toBe("${{ vars.FACTORY_ATTEMPTS_PER_TASK }}");
    expect(reserveStep?.env?.FACTORY_ISSUES_PER_DAY).toBe("${{ vars.FACTORY_ISSUES_PER_DAY }}");
    expect(doctorStep?.env?.DEFAULT_BRANCH, "doctor step binds DEFAULT_BRANCH").toBe("${{ github.event.repository.default_branch }}");
    // No App-key fallback: the App PEM always exceeds 32 chars, so a fallback
    // would make the doctor's separate-review-key check permanently green.
    expect(doctorStep?.env?.FACTORY_REVIEW_KEY, "doctor step binds only the separate review signing key")
      .toBe("${{ secrets.FACTORY_REVIEW_KEY }}");
    expect(doctorStep?.env?.FACTORY_READY_LABEL, "doctor step binds the ready label").toBe("${{ vars.FACTORY_READY_LABEL }}");
    expect(doctorStep?.env?.FACTORY_BLOCKED_LABEL, "doctor step binds the blocked label").toBe("${{ vars.FACTORY_BLOCKED_LABEL }}");
    for (const [jobName, job] of Object.entries(decisionsDoc.jobs)) {
      for (const step of job.steps ?? []) {
        if (typeof step.run === "string" && step.run.includes("scripts/factory/decisions.ts")) {
          if (jobName === "pick") {
            expect(step.env?.FACTORY_DECISION_TARGET, "pick step binds the event target").toBe("${{ inputs.issue || github.event.issue.number || github.event.pull_request.number || '' }}");
          } else {
            expect(step.env?.FACTORY_DECISION_TARGET, `${jobName} decisions step binds its matrix target`).toBe("${{ matrix.issue }}");
          }
        }
      }
    }
    const reviewer = readFileSync(join(workflowsDir, "factory-reviewer.yml"), "utf8");
    expect(reviewer).toContain("at most three");
    expect(reviewer).not.toContain("at most two daily/* lenses");
  });

  it("no workflow touches git submodules (Mordecai is a versioned ref, not a submodule)", () => {
    for (const file of workflowFiles) {
      const raw = readFileSync(join(workflowsDir, file), "utf8");
      expect(raw, `${file} still references git submodules`).not.toContain("submodules:");
      expect(raw, `${file} still references git submodules`).not.toContain("git submodule");
      expect(raw, `${file} still references git submodules`).not.toContain("--recurse-submodules");
    }
    expect(existsSync(join(repoRoot, ".gitmodules")), ".gitmodules must not exist once Mordecai is consumed by ref").toBe(false);
  });

  it("no step carries an empty `with:` mapping (GitHub rejects the file at load time)", () => {
    // A `with:` left childless by scripted edits parses as null in YAML — and
    // GitHub refuses the whole workflow file, so no `CI` check is ever
    // created for the head. The yaml package cannot see this; assert shape.
    for (const file of workflowFiles) {
      const doc = parse(readFileSync(join(workflowsDir, file), "utf8")) as Workflow;
      const steps = Object.values(doc.jobs ?? {}).flatMap((job) => job.steps ?? []);
      for (const [index, step] of steps.entries()) {
        if (!("with" in step)) continue;
        const withValue = (step as { with?: unknown }).with;
        expect(
          withValue !== null && typeof withValue === "object" && Object.keys(withValue).length > 0,
          `${file} step ${index} (${String(step.uses ?? step.run ?? "?")}) has an empty with: mapping`,
        ).toBe(true);
      }
    }
  });

  it("the closing-keyword helper copies agree (runtime vs required check)", () => {
    const consumer = readFileSync(join(repoRoot, "scripts/check-pr-closing-keyword.mjs"), "utf8");
    const runtime = readFileSync(join(repoRoot, ".factory-runtime/scripts/check-pr-closing-keyword.mjs"), "utf8");
    expect(runtime, "Mordecai copy diverged from scripts/check-pr-closing-keyword.mjs — sync them").toBe(consumer);
  });

  it("worktree bootstrap materializes Mordecai at the pinned version before installing", () => {
    const script = readFileSync(join(repoRoot, "scripts/worktree-bootstrap.sh"), "utf8");
    expect([...script.matchAll(/^MORDECAI_REF=(.*)$/gm)].map(match => match[1])).toEqual(["v1.22.0"]);
    expect(script).toContain('git clone --depth 1 --branch "$MORDECAI_REF" https://github.com/Cabeda/mordecai .factory-runtime');
    expect(script.indexOf("git clone --depth 1 --branch")).toBeLessThan(script.indexOf("pnpm install --frozen-lockfile"));
    const hooks = readFileSync(join(repoRoot, "scripts/install-hooks.sh"), "utf8");
    expect([...hooks.matchAll(/^MORDECAI_REF=(.*)$/gm)].map(match => match[1])).toEqual(["v1.22.0"]);
    expect(hooks).toContain('git clone --depth 1 --branch "$MORDECAI_REF" https://github.com/Cabeda/mordecai .factory-runtime');
    // Presence is not version: both scripts record the materialized ref and
    // re-clone when it differs, so a pin bump cannot leave a stale runtime
    // silently serving the pre-push gate.
    expect(script).toContain(".factory-runtime/.mordecai-ref");
    expect(hooks).toContain(".factory-runtime/.mordecai-ref");
    // A failed clone must abort hook installation, not install hooks over
    // dangling runtime symlinks and exit 0.
    expect(script).toMatch(/^set -e$/m);
    expect(hooks).toMatch(/^set -e$/m);
  });

  it("refreshes a stale materialized runtime and reuses a matching one", () => {
    const guard = (path: string) => {
      const source = readFileSync(join(repoRoot, path), "utf8");
      const start = source.indexOf("MORDECAI_REF=");
      const endMarker = 'printf %s "$MORDECAI_REF" > .factory-runtime/.mordecai-ref\nfi';
      const end = source.indexOf(endMarker, start);
      expect(start, `${path} guard start`).not.toBe(-1);
      expect(end, `${path} guard end`).toBeGreaterThan(start);
      const flags = source.match(/^set .+$/m)?.[0];
      expect(flags, `${path} must fail closed`).toMatch(/^set -[a-z]*e/);
      expect(source.indexOf(flags as string), `${path} set line precedes the guard`).toBeLessThan(start);
      return `${flags}\n${source.slice(start, end + endMarker.length)}`;
    };
    const run = (path: string, current: string | null, options: { failClone?: boolean } = {}) => {
      const dir = mkdtempSync(join(tmpdir(), "mordecai-guard-"));
      try {
        const bin = join(dir, "bin");
        mkdirSync(bin);
        const calls = join(dir, "git-calls");
        writeFileSync(join(bin, "git"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.GIT_CALLS, JSON.stringify(args) + "\\n");
if (args[0] === "clone") {
  if (process.env.GIT_FAIL_CLONE) { process.stderr.write("simulated clone failure\\n"); process.exit(1); }
  const target = args.at(-1);
  if (fs.existsSync(target) && fs.readdirSync(target).length > 0) {
    process.stderr.write("fatal: destination path already exists and is not an empty directory\\n");
    process.exit(1);
  }
  fs.mkdirSync(target, { recursive: true });
}
`, { mode: 0o755 });
        if (current !== null) {
          mkdirSync(join(dir, ".factory-runtime"));
          writeFileSync(join(dir, ".factory-runtime/.mordecai-ref"), current);
          writeFileSync(join(dir, ".factory-runtime/STALE-SENTINEL"), "stale\n");
        }
        const result = spawnSync("sh", ["-uc", guard(path)], {
          cwd: dir, encoding: "utf8", timeout: 30_000, killSignal: "SIGKILL",
          env: {
            ...process.env, PATH: `${bin}:${process.env.PATH}`, GIT_CALLS: calls,
            ...(options.failClone ? { GIT_FAIL_CLONE: "1" } : {}),
          },
        });
        if (!options.failClone) expect(result.status, result.stderr).toBe(0);
        const clones = existsSync(calls)
          ? readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as string[])
          : [];
        const markerPath = join(dir, ".factory-runtime/.mordecai-ref");
        return {
          status: result.status,
          clones,
          marker: existsSync(markerPath) ? readFileSync(markerPath, "utf8") : null,
          sentinel: existsSync(join(dir, ".factory-runtime/STALE-SENTINEL")),
        };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    for (const script of ["scripts/worktree-bootstrap.sh", "scripts/install-hooks.sh"]) {
      const matching = run(script, "v1.22.0");
      expect(matching.clones, `${script} matching ref`).toEqual([]);
      expect(matching.marker, `${script} matching marker`).toBe("v1.22.0");
      expect(matching.sentinel, `${script} matching tree kept`).toBe(true);
      const stale = run(script, "v1.15.0");
      expect(stale.clones, `${script} stale clone`).toHaveLength(1);
      expect(stale.clones[0]).toEqual(expect.arrayContaining(["clone", "--branch", "v1.22.0"]));
      expect(stale.marker, `${script} stale marker`).toBe("v1.22.0");
      expect(stale.sentinel, `${script} stale tree removed before clone`).toBe(false);
      const missing = run(script, null);
      expect(missing.clones, `${script} missing clone`).toHaveLength(1);
      expect(missing.marker, `${script} missing marker`).toBe("v1.22.0");
      expect(missing.sentinel, `${script} missing sentinel`).toBe(false);
      const failed = run(script, "v1.15.0", { failClone: true });
      expect(failed.status, `${script} failing clone exits nonzero`).not.toBe(0);
      expect(failed.clones, `${script} failing clone attempted`).toHaveLength(1);
      expect(failed.marker, `${script} marker does not advance on clone failure`).not.toBe("v1.22.0");
      expect(failed.sentinel, `${script} stale sentinel after failed clone`).toBe(false);
    }
  });

  it("forbids rebuilding what the checks already produced", () => {
    const raw = readFileSync(join(workflowsDir, "factory-reviewer.yml"), "utf8");
    expect(raw).toContain("no `pnpm install`, `pnpm test`, `pnpm typecheck`");
    // The reviewer's bash is `git show` only, so the diff is captured before the
    // run: an instruction to `gh pr diff` inside the prompt could never execute.
    expect(raw).toContain(".factory-context/diff.patch");
  });

  it("judges the whole Change rather than a scope it cannot verify", () => {
    const raw = readFileSync(join(workflowsDir, "factory-reviewer.yml"), "utf8");
    // The marker is the receipt the picker verifies with the signing key. The
    // reviewer holds no key, so a prior-head hint may not narrow what it reads.
    expect(raw).toContain("factory:reviewed:$head:");
    expect(raw).toContain("unverified hint");
    expect(raw).toContain("Judge the whole");
    expect(raw).toContain(".factory-context/diff.patch");
    // A description-only re-review runs on the same head: the code is unchanged,
    // so the body must be judged against the full diff.
    expect(raw).toContain("A description-only re-review");
    // An empty delta would read as "nothing changed"; the input is gone instead.
    expect(raw).not.toContain("delta.patch");
  });
});

describe("the janitor dispatches one review per tick", () => {
  // Two were dispatched on the theory that reviews were the bottleneck. A
  // concurrency group holds one running and one pending run, so the second
  // replaced the first: six Changes ended up with "no review has named its
  // head" while the janitor logged two dispatches per tick.
  it("sends exactly one review", () => {
    const wake = readFileSync(join(repoRoot, "scripts/factory/wake.sh"), "utf8");
    const ticks = wake.match(/^\s*dispatch factory-reviewer\.yml\b/gm) ?? [];
    expect(ticks).toHaveLength(1);
  });
});

describe("the Attempt ledger can post its comment", () => {
  // `gh pr comment` goes through the pull-requests API. With only `issues: write`
  // the call failed with an empty stderr, and every round was refused as
  // unrecorded — six Changes sat unreviewed behind it on 2026-11-27.
  it("grants the ledger pull-requests: write", () => {
    const doc = parse(readFileSync(join(workflowsDir, "factory-fix-loop.yml"), "utf8")) as {
      jobs?: Record<string, { permissions?: Record<string, string> }>;
    };
    expect(doc.jobs?.ledger?.permissions?.["pull-requests"]).toBe("write");
  });
});

describe("the push job can post its reply", () => {
  // The round's reply is a PR comment. `gh pr comment` goes through the
  // pull-requests API, so the App token needs that scope even though the push
  // itself only needs contents:write. Without it the push lands and the job
  // dies on "Resource not accessible by integration (addComment)".
  it("grants the push job pull-requests: write", () => {
    const raw = readFileSync(join(workflowsDir, "factory-fix-loop.yml"), "utf8");
    const push = raw.slice(raw.indexOf("\n  push:"));
    expect(push).toContain('"pull_requests":"write"');
  });
});

describe("the Reviewer can approve or send a Change back", () => {
  // Formal reviews remain available for Changes authored by another identity.
  // Shared-App operation relies on the dependent signed-review publisher and
  // owner-approved rule cutover; delivery stays paused until that is installed.
  const reviewer = () => readFileSync(join(workflowsDir, "factory-reviewer.yml"), "utf8");

  it("submits an approve and a request-changes, not only a comment", () => {
    expect(reviewer()).toContain('--approve');
    expect(reviewer()).toContain('--request-changes');
    expect(reviewer()).toContain('gh pr review "$PR"');
  });

  it("keeps PR creation on the delivery command path without a personal token", () => {
    const fix = readFileSync(join(workflowsDir, "factory-fix.yml"), "utf8");
    expect(fix).not.toContain("FACTORY_PAT:");
    const deliver = readFileSync(join(process.cwd(), "scripts/factory/deliver.ts"), "utf8");
    expect(deliver).not.toContain("FACTORY_PAT");
    expect(deliver).toContain('"pr", "create"');
  });
});


/** The three events that carry a reason for a round, exactly as `kick` and the lock write them. */
const ROUND_EVENT_CLAUSES = [
  "(github.event_name == 'pull_request_review' && contains(github.event.review.body, '<!-- factory:findings -->'))",
  "(github.event_name == 'issue_comment' && github.event.issue.pull_request != null && (contains(github.event.comment.body, '<!-- factory:findings -->') || (github.event.comment.user.type != 'Bot' && vars.FACTORY_APP_SLUG != '' && contains(github.event.comment.body, vars.FACTORY_APP_SLUG))))",
  "(github.event_name == 'check_suite' && github.event.check_suite.conclusion == 'failure' && startsWith(github.event.check_suite.head_branch, 'factory/') && github.event.check_suite.pull_requests[0] != null)",
];

/**
 * One round at a time per Change; a picker shares the 'pick' key; anything that
 * is neither a round nor a kick gets a group of its own. The whole expression,
 * not a member of it: dropping `issue_comment` or `check_suite` from the
 * relevance test would file a real round as noise, and a `toContain` would
 * stay green.
 */
const FIX_LOOP_GROUP =
  "factory-fix-loop-${{ (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' || " +
  ROUND_EVENT_CLAUSES.join(" || ") +
  ") && (inputs.pr || github.event.pull_request.number || github.event.issue.number || github.event.check_suite.pull_requests[0].number || 'pick') || format('noise-{0}', github.run_id) }}";

describe("rounds on different Changes do not queue behind each other", () => {
  // One shared lock put nine refused Changes four hours apart; they are nine
  // branches, so only two rounds on the *same* Change actually contend.
  it("keys the lock on the Change, and keeps a shared key for the picker", () => {
    const doc = parse(readFileSync(join(workflowsDir, "factory-fix-loop.yml"), "utf8")) as {
      concurrency?: { group?: string };
    };
    // The whole expression, not a member of it: dropping `issue_comment` or
    // `check_suite` would leave both on the shared key — the four-hour queue
    // this Change removes — while a `toContain` kept the suite green.
    expect(doc.concurrency?.group?.replace(/\s+/g, " ").trim()).toBe(FIX_LOOP_GROUP);
  });
});


describe("a batch of reviews is not one review and seven cancellations", () => {
  // `group: factory-review` kept one pending run and cancelled the rest: eight
  // dispatches produced one review. Reads of different Changes contend for
  // nothing.
  it("keys the Reviewer's lock on the Change too", () => {
    const doc = parse(readFileSync(join(workflowsDir, "factory-reviewer.yml"), "utf8")) as {
      concurrency?: { group?: string };
    };
    // The whole expression: a `pull_request` run that lost its own key would
    // collapse back into one group, which is the eight-into-one this fixes.
    expect(doc.concurrency?.group).toBe(
      "factory-review-${{ inputs.pr || github.event.pull_request.number || 'pick' }}",
    );
  });
});


describe("a round is allowed to finish", () => {
  // The `opencode` action opens a pull request at the end of its step. On a
  // read-only pull-requests token that is a 403 which kills the step after the
  // round has done its work — seven of nine rounds on 2026-11-28, 13 minutes
  // each, nothing pushed. The push still happens in its own job.
  it("gives the CLI repair round read access to code and CI logs", () => {
    const doc = parse(readFileSync(join(workflowsDir, "factory-fix-loop.yml"), "utf8")) as {
      jobs?: Record<string, { steps?: Array<{ name?: string; with?: Record<string, unknown> }> }>;
    };
    const mint = (doc.jobs?.round?.steps ?? []).find((s) => s.name === "Mint a token for the round");
    expect(JSON.parse(String(mint?.with?.permissions))).toEqual({ contents: "read", pull_requests: "read", issues: "read", actions: "read" });
  });
});

describe("a round's work lands on the Change's branch, and the action's own PR is retired", () => {
  // The agent action never commits on the branch it starts on: it checks out
  // `opencode/<dispatch|schedule>-…`, the agent commits there, and the action
  // pushes that branch and opens its own PR. The packaging step bundled the
  // untouched `factory/<n>-work` ("Refusing to create empty bundle"), the push
  // job posted "Round complete" without pushing, and the Attempt was spent.
  // The action has no input that turns the branch/PR off (model, agent, share,
  // prompt, use_github_token, mentions, variant, oidc_base_url), so the
  // workflow repairs the ref instead.
  const loop = () => readFileSync(join(workflowsDir, "factory-fix-loop.yml"), "utf8");
  const fix = () => readFileSync(join(workflowsDir, "factory-fix.yml"), "utf8");

  it("moves the branch to HEAD before bundling it, in both fixer workflows", () => {
    for (const raw of [loop(), fix()]) {
      const sync = raw.indexOf("scripts/factory/sync-round-branch.sh");
      const bundle = raw.indexOf("git bundle create");
      expect(sync, "the packaging step must sync the branch").toBeGreaterThan(0);
      expect(sync, "it must run before the bundle").toBeLessThan(bundle);
    }
  });

  it("counts the commits on the branch, not on HEAD, before it bundles", () => {
    // `origin/$branch..HEAD` said "commits exist" while the branch had none,
    // which is how an empty bundle was ever attempted.
    expect(loop()).toContain('git rev-list --count "origin/$branch..refs/heads/$branch"');
    expect(loop()).not.toContain('git rev-list --count "origin/$branch..HEAD"');
  });

  it("retires the stray PR only after the push, in the job that already writes", () => {
    const raw = loop();
    const push = raw.slice(raw.indexOf("\n  push:"));
    const pushed = push.indexOf('git push origin "$BRANCH"');
    const retire = push.indexOf("scripts/factory/retire-stray-round-prs.sh");
    expect(pushed).toBeGreaterThan(0);
    expect(retire, "the cleanup must come after the push").toBeGreaterThan(pushed);
    // A failed cleanup must not turn a delivered round into a red job.
    expect(push).toMatch(/retire-stray-round-prs\.sh "\$BRANCH" \\\s*\n\s*\|\| echo "::warning/);
  });

  it("never force-moves or force-pushes", () => {
    for (const file of [
      "factory-fix-loop.yml",
      "factory-fix.yml",
    ]) {
      const raw = readFileSync(join(workflowsDir, file), "utf8");
      expect(raw, `${file} must not force-push`).not.toMatch(/git push[^\n]*(--force|-f\b|\+refs)/);
      expect(raw, `${file} must not branch -f`).not.toMatch(/git branch -f/);
    }
    for (const script of ["sync-round-branch.sh", "retire-stray-round-prs.sh"]) {
      const raw = readFileSync(join(repoRoot, "scripts/factory", script), "utf8");
      expect(raw, `${script} must stay inside factory/*`).toContain("factory/?*");
      expect(raw).not.toMatch(/git (branch -f|push|reset)/);
    }
  });

  it("grants the push job no scope it did not already have", () => {
    const raw = loop();
    const push = raw.slice(raw.indexOf("\n  push:"));
    // Closing the PR needs pull-requests, deleting its branch needs contents.
    expect(push).toContain('"contents":"write"');
    expect(push).toContain('"pull_requests":"write"');
    expect(push).toContain('"issues":"write"');
    expect(push).not.toContain("permission-actions");
  });
});

describe("only the events the agent action supports reach a round", () => {
  // The released action (v1.19.6) accepts issue_comment,
  // pull_request_review_comment, issues, pull_request, schedule and
  // workflow_dispatch. `pull_request_review` and `check_suite` are not on the
  // list ("Unsupported event type"), and for the user events it asserts the
  // actor's repo permission, which a machine push makes the App's: `none`.
  // `ledger` recorded the Attempt *before* the agent ran, so every one of those
  // runs spent a round of the three on a step that died in a second.
  type LoopDoc = {
    on?: Record<string, unknown>;
    concurrency?: { group?: string; "cancel-in-progress"?: boolean };
    jobs?: Record<string, { if?: string; permissions?: Record<string, string>; steps?: Array<{ env?: Record<string, string>; run?: string; uses?: string }> }>;
  } & Record<string, unknown>;
  const loop = () =>
    parse(readFileSync(join(workflowsDir, "factory-fix-loop.yml"), "utf8")) as LoopDoc;
  const squash = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

  it("records an Attempt only for a schedule or a dispatch", () => {
    const condition = squash(loop().jobs?.ledger?.if);
    expect(condition).toContain("(github.event_name == 'schedule' || github.event_name == 'workflow_dispatch')");
    for (const dead of ["pull_request_review", "issue_comment", "check_suite", "repository_dispatch"]) {
      expect(condition, `ledger must not run on ${dead}`).not.toContain(dead);
    }
  });

  it("turns the other three events into a dispatch of this file, nothing more", () => {
    const kick = loop().jobs?.kick;
    expect(kick?.permissions).toEqual({ actions: "write", issues: "write" });
    const condition = squash(kick?.if);
    for (const event of ["pull_request_review", "issue_comment", "check_suite"]) {
      expect(condition).toContain(`github.event_name == '${event}'`);
    }
    // It must not be able to fire on the event it starts, or on the cron.
    expect(condition).not.toContain("workflow_dispatch");
    expect(condition).not.toContain("schedule");
    const steps = kick?.steps ?? [];
    expect(steps.some((s) => s.uses), "no action, no checkout: nothing to run but gh").toBe(false);
    const run = steps.map((s) => s.run ?? "").join("\n");
    expect(run).toContain("gh workflow run factory-fix-loop.yml");
    expect(run).toContain("-f kick=true");
    expect(run).not.toMatch(/gh (pr|issue) (merge|review|close|edit)/);
  });

  it("asks the picker about the one Change a kick named", () => {
    const run = (loop().jobs?.ledger?.steps ?? []).map((s) => s.run ?? "").join("\n");
    expect(run).toContain('FACTORY_ONLY_PR="$DISPATCH_PR"');
    expect(run).toContain('[ "$KICKED" = "true" ]');
    expect(run).toContain('FACTORY_ONLY_PR="$DISPATCH_PR" GITHUB_OUTPUT=\'\' node scripts/factory/next-fix.ts --reason');
  });

  it("does not start on a repository_dispatch, which the action cannot run", () => {
    expect(Object.keys(loop().on ?? {})).not.toContain("repository_dispatch");
  });

  it("keys the lock on the Change for a round or a kick and on the run for noise", () => {
    expect(squash(loop().concurrency?.group)).toBe(FIX_LOOP_GROUP);
    expect(loop().concurrency?.["cancel-in-progress"]).toBe(false);
  });

  it("gives noise a group of its own, under the predicate `kick` runs under", () => {
    const group = squash(loop().concurrency?.group);
    const kick = squash(loop().jobs?.kick?.if);
    // An event that starts a kick but is filed as noise in the group could be
    // cancelled while it waits, which is the bug this lock fixes read backwards.
    for (const clause of ROUND_EVENT_CLAUSES) {
      expect(kick, `kick must run under: ${clause}`).toContain(clause);
      expect(group, `the lock must treat as a round: ${clause}`).toContain(clause);
    }
    expect(group).toContain("format('noise-{0}', github.run_id)");
  });
});

describe("only the offer takes an Issue's lock", () => {
  // Triage labels arrive in a burst beside `ready-for-agent`.
  // Their runs skip the work, but under a per-Issue key each took the single
  // pending slot and cancelled the run carrying the offer (run 46119422461).
  const doc = () =>
    parse(readFileSync(join(workflowsDir, "factory-issue.yml"), "utf8")) as {
      concurrency?: { group?: string; "cancel-in-progress"?: boolean };
      jobs?: Record<string, { if?: string }>;
    };
  const squash = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

  it("keys the lock on the Issue for the offer and on the run for any other label", () => {
    // The offer is dispatch, a ready-label event, or an owner issue opened
    // and queued by intake. The label comparison is exact equality against
    // the configured label, not a substring match.
    expect(squash(doc().concurrency?.group)).toBe(
      "factory-issue-${{ (github.event_name == 'workflow_dispatch' || github.event.action == 'opened' || (github.event.label.name == (vars.FACTORY_READY_LABEL || 'ready-for-agent'))) && (github.event.issue.number || inputs.issue) || format('noise-{0}', github.run_id) }}",
    );
    expect(doc().concurrency?.["cancel-in-progress"]).toBe(false);
  });

  it("holds the lock under the predicate the work jobs run under", () => {
    // Work jobs no longer repeat the event predicate: they run only when the
    // admit job — the one place the offer predicate lives — says so.
    for (const job of ["factory", "deliver"]) {
      expect(squash(doc().jobs?.[job]?.if), `${job} must gate on admit`).toContain(
        "needs.admit.outputs.run == 'true'",
      );
    }
    // Intake is skipped on dispatch/label paths; without !cancelled() that
    // skip propagates through admit and silently skips the work job even
    // when admit said run (observed live 2026-12-13: leases taken, no work).
    // The admit result conjunct keeps a failed lease claim from starting work.
    expect(squash(doc().jobs?.factory?.if)).toContain("!cancelled()");
    expect(squash(doc().jobs?.factory?.if)).toContain("needs.admit.result == 'success'");
    expect(squash(doc().jobs?.factory?.if)).not.toContain("success()");
    // The whole chain's status guards, pinned together: admit's !cancelled()
    // is what lets it run past the skipped intake; deliver's always() is
    // what lets it report declines. Removing any one silently re-stalls.
    expect(squash(doc().jobs?.admit?.if)).toContain("!cancelled()");
    expect(squash(doc().jobs?.admit?.if)).toContain("vars.FACTORY_PAUSED != 'true'");
    expect(squash(doc().jobs?.deliver?.if)).toContain("always()");
    const admit = squash(doc().jobs?.admit?.if).replace(/[()]/g, "");
    expect(admit).toContain("github.event.label.name == vars.FACTORY_READY_LABEL || 'ready-for-agent'");
    expect(admit).toContain("github.event.action == 'opened' && needs.intake.outputs.queued == 'true'");
  });
});

describe("admission parity and reviewer publish tolerance (v1.4.1 pin)", () => {
  const loadWf = (file: string) =>
    parse(readFileSync(join(workflowsDir, file), "utf8")) as {
      jobs?: Record<string, { permissions?: Record<string, string>; if?: string; steps?: Array<{ name?: string; id?: string; if?: string; run?: string; uses?: string; env?: Record<string, string>; with?: Record<string, unknown>; "continue-on-error"?: boolean }> }>;
    };
  const factoryEntries = (step: { env?: Record<string, string> }) =>
    Object.entries(step.env ?? {}).filter(([k]) => k.startsWith("FACTORY_"));

  it("binds the same FACTORY_* admission inputs, with the same values, in every wake caller and admit", () => {
    const issue = loadWf("factory-issue.yml");
    const admitStep = issue.jobs?.admit?.steps?.find((s) => s.id === "admit");
    const claimStep = issue.jobs?.admit?.steps?.find((s) => (s.run ?? "").includes("admission.ts --claim"));
    expect(admitStep).toBeTruthy();
    // The admission env set is pinned by name: adding a knob means binding it
    // everywhere (FACTORY_CONCURRENT_CHANGES is not one — FACTORY_MAX_IN_FLIGHT
    // is the admission cap knob; the loader maps the former into the same
    // config field only as a fallback when the latter is unset).
    expect(factoryEntries(admitStep!).map(([k]) => k).sort()).toEqual([
      "FACTORY_ACTIVE_HOURS", "FACTORY_BLOCKED_LABEL", "FACTORY_LEASE_TTL_HOURS",
      "FACTORY_MAX_IN_FLIGHT", "FACTORY_READY_LABEL", "FACTORY_RISK_LABELS",
    ]);
    let wakeCallers = 0;
    let livenessCallers = 0;
    for (const file of workflowFiles) {
      const wf = loadWf(file);
      for (const [jobName, job] of Object.entries(wf.jobs ?? {})) {
        for (const step of job.steps ?? []) {
          const run = step.run ?? "";
          const isWake = run.includes("wake.sh");
          const isLiveness = run.includes("queue-liveness.ts");
          if (!isWake && !isLiveness) continue;
          if (isWake) wakeCallers++;
          if (isLiveness) {
            livenessCallers++;
            // Report-only authority is pinned, not just commented: read-only
            // scopes, schedule/dispatch guard, and no token minting step.
            expect(job.permissions, `${file} job ${jobName} report-only scopes`).toEqual({
              contents: "read",
              issues: "read",
              "pull-requests": "read",
            });
            expect(String(job.if).trim(), `${file} job ${jobName} guard`).toBe(
              "github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'",
            );
            for (const st of job.steps ?? []) {
              expect(String(st.uses ?? ""), `${file} job ${jobName} must mint nothing`).not.toContain("factory-token");
            }
            // The report-only check must never substitute for a dispatcher,
            // and its four verdict inputs are pinned to their vars bindings.
            // Normalized to this repo's wake predicate (owner decision):
            // paused unless exactly 'true', and no auxiliary gate exists here.
            expect(step.env?.FACTORY_PAUSED, `${file} job ${jobName} normalized paused binding`)
              .toBe("${{ vars.FACTORY_PAUSED == 'true' && 'true' || 'false' }}");
            expect(step.env?.FACTORY_AUXILIARY, `${file} job ${jobName} normalized auxiliary binding`).toBe("true");
            for (const key of ["FACTORY_APP_ID", "FACTORY_MODEL"]) {
              expect(step.env?.[key], `${file} job ${jobName} must bind ${key}`).toBe("${{ vars." + key + " }}");
            }
            // Run contract: pick queried, failures surface through pipefail,
            // summary written, and nothing dispatching hides in the run string.
            expect(run, `${file} job ${jobName} run contract`).toContain("queue-liveness.ts --pick");
            expect(run, `${file} job ${jobName} run contract`).toContain("set -o pipefail");
            expect(run, `${file} job ${jobName} run contract`).toContain("GITHUB_STEP_SUMMARY");
            expect(run, `${file} job ${jobName} run contract`).not.toContain("wake.sh");
            expect(run, `${file} job ${jobName} run contract`).not.toContain("gh workflow run");
          }
          const wakeEntries = new Map(factoryEntries(step));
          for (const [key, value] of factoryEntries(admitStep!)) {
            expect(wakeEntries.get(key), `${file} job ${jobName} must bind ${key} to the admit value`).toBe(value);
          }
        }
      }
    }
    expect(wakeCallers).toBeGreaterThanOrEqual(2);
    expect(livenessCallers).toBe(1);
    // The claim step reads the same queue admission decided from: its
    // queue-shaping vars must match admit's values exactly.
    for (const key of ["FACTORY_LEASE_TTL_HOURS", "FACTORY_READY_LABEL", "FACTORY_BLOCKED_LABEL"]) {
      expect(claimStep?.env?.[key], `claim step must bind ${key} as admit does`).toBe(admitStep!.env?.[key]);
    }
  });

  it("the janitor prompt never deletes branches housekeep.ts already reconciled", () => {
    const janitor = readFileSync(join(workflowsDir, "factory-janitor.yml"), "utf8");
    expect(janitor).toContain("do not delete branches");
    expect(janitor).not.toContain("delete `factory/*` branches whose");
    expect(janitor).not.toContain("gh auth setup-git");
  });

  it("queue-liveness states match this repo's wake eligibility for normalized inputs", () => {
    const script = join(repoRoot, "scripts/factory/queue-liveness.ts");
    const runLiveness = (env: Record<string, string>, extra: string[] = []) => spawnSync(
      "node", [script, ...extra],
      { cwd: repoRoot, encoding: "utf8", env: { ...process.env, ...env } },
    );
    const base = { FACTORY_AUXILIARY: "true", FACTORY_APP_ID: "1", FACTORY_MODEL: "m" };
    // Wake would dispatch (paused normalized to 'false'): enabled.
    const on = runLiveness({ ...base, FACTORY_PAUSED: "false" });
    expect(on.stdout).toContain("State: enabled");
    // Wake would not dispatch: paused state, and --pick is never queried.
    const paused = runLiveness({ ...base, FACTORY_PAUSED: "true" }, ["--pick"]);
    expect(paused.stdout).toContain("State: paused");
    expect(paused.stdout).not.toContain("eligible");
    const noIdentity = runLiveness(
      { FACTORY_PAUSED: "false", FACTORY_AUXILIARY: "true", FACTORY_APP_ID: "", FACTORY_MODEL: "m" },
      ["--pick"],
    );
    expect(noIdentity.stdout).toContain("State: identity-unconfigured");
    const noModel = runLiveness(
      { FACTORY_PAUSED: "false", FACTORY_AUXILIARY: "true", FACTORY_APP_ID: "1", FACTORY_MODEL: "" },
      ["--pick"],
    );
    expect(noModel.stdout).toContain("State: identity-unconfigured");
  });

  it("queue-liveness --pick executes admission and renders its verdict", () => {
    const dir = mkdtempSync(join(tmpdir(), "liveness-pick-"));
    try {
      const binDir = join(dir, "bin");
      mkdirSync(binDir, { recursive: true });
      const writeStub = (body: string) => {
        writeFileSync(join(binDir, "gh"), body, { mode: 0o755 });
        chmodSync(join(binDir, "gh"), 0o755);
      };
      const runPick = (extra: Record<string, string> = {}) => spawnSync("node", [join(repoRoot, "scripts/factory/queue-liveness.ts"), "--pick"], {
        cwd: repoRoot,
        encoding: "utf8",
        env: {
          ...process.env,
          FACTORY_PAUSED: "false", FACTORY_AUXILIARY: "true", FACTORY_APP_ID: "1", FACTORY_MODEL: "prov/model",
          FACTORY_OWNER_OFFERS_ONLY: "", PATH: `${binDir}:${process.env.PATH}`, ...extra,
        },
      });
      writeStub(`#!/bin/sh
case "$1 $2" in
  "issue list") echo '[{"number":56,"createdAt":"2026-12-11T00:00:00Z","labels":[{"name":"ready-for-agent"}],"comments":[]}]' ;;
  "pr list") echo '[]' ;;
esac
exit 0
`);
      const eligible = runPick();
      expect(eligible.status).toBe(0);
      expect(eligible.stdout).toContain("#56");
      // Multi-eligible queues render every pick, oldest first.
      writeStub(`#!/bin/sh
case "$1 $2" in
  "issue list") echo '[{"number":58,"createdAt":"2026-12-11T01:00:00Z","labels":[{"name":"ready-for-agent"}],"comments":[]},{"number":56,"createdAt":"2026-12-11T00:00:00Z","labels":[{"name":"ready-for-agent"}],"comments":[]}]' ;;
  "pr list") echo '[]' ;;
esac
exit 0
`);
      const multi = runPick();
      expect(multi.status).toBe(0);
      expect(multi.stdout).toContain("#56, #58");
      writeStub(`#!/bin/sh
case "$1 $2" in
  "issue list") echo '[]' ;;
  "pr list") echo '[]' ;;
esac
exit 0
`);
      const empty = runPick();
      expect(empty.stdout).toContain("admission --pick is empty");
      // Padded custom ready var: admission must fetch with the trimmed label
      // (readyLabel()), or gh --label " custom-ready " matches nothing in
      // production and the picker silently offers no work. The stub models
      // gh's label filter instead of ignoring argv.
      writeStub(`#!/bin/sh
case "$1 $2" in
  "issue list")
    prev=""; label=""
    for a in "$@"; do if [ "$prev" = "--label" ]; then label="$a"; fi; prev="$a"; done
    if [ "$label" = "custom-ready" ]; then echo '[{"number":57,"createdAt":"2026-12-11T00:00:00Z","labels":[{"name":"custom-ready"}],"comments":[]}]'; else echo '[]'; fi ;;
  "pr list") echo '[]' ;;
esac
exit 0
`);
      const padded = runPick({ FACTORY_READY_LABEL: " custom-ready " });
      expect(padded.status).toBe(0);
      expect(padded.stdout).toContain("#57");
      // Whitespace-only: readyLabel() falls back to the default instead of
      // resolving to "" (admission would fetch --label "" and offer nothing).
      writeStub(`#!/bin/sh
case "$1 $2" in
  "issue list")
    prev=""; label=""
    for a in "$@"; do if [ "$prev" = "--label" ]; then label="$a"; fi; prev="$a"; done
    if [ "$label" = "ready-for-agent" ]; then echo '[{"number":56,"createdAt":"2026-12-11T00:00:00Z","labels":[{"name":"ready-for-agent"}],"comments":[]}]'; else echo '[]'; fi ;;
  "pr list") echo '[]' ;;
esac
exit 0
`);
      const whitespace = runPick({ FACTORY_READY_LABEL: "   " });
      expect(whitespace.status).toBe(0);
      expect(whitespace.stdout).toContain("#56");
      writeStub("#!/bin/sh\nexit 1\n");
      expect(runPick().status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("scripts/factory is exactly the runtime set plus the consumer gate.sh", () => {
    const consumer = readdirSync(join(repoRoot, "scripts/factory")).sort();
    const runtime = readdirSync(join(repoRoot, ".factory-runtime/scripts/factory")).sort();
    expect(consumer).toEqual(runtime);
    // gate.sh is the one real consumer file; every sibling is a symlink
    // into the materialized runtime (a dangling/missing link fails here).
    expect(lstatSync(join(repoRoot, "scripts/factory/gate.sh")).isSymbolicLink()).toBe(false);
    for (const name of consumer) {
      if (name === "gate.sh") continue;
      expect(lstatSync(join(repoRoot, "scripts/factory", name)).isSymbolicLink(), name).toBe(true);
    }
  });

  it("every config-resolving job sparse-checks-out factory.yaml", () => {
    // loadConfig falls back to the runtime's own factory.yaml when the
    // consumer file is absent from a sparse checkout — the CLA allowlist
    // would exempt the wrong bot identity. Pin the checkout shape.
    for (const file of workflowFiles) {
      const wf = loadWf(file);
      for (const [jobName, job] of Object.entries(wf.jobs ?? {})) {
        const runs = (job.steps ?? []).map((s) => s.run ?? "").join("\n");
        if (!/wake\.sh|admission\.ts|queue-liveness\.ts|claAllowlist|config\.mjs|doctor\.mjs/.test(runs)) continue;
        for (const step of job.steps ?? []) {
          const sparse = step.with?.["sparse-checkout"];
          if (sparse === undefined) continue;
          expect(String(sparse).split("\n").map((l) => l.trim()), `${file} job ${jobName}`)
            .toContain("factory.yaml");
        }
      }
    }
  });

  it("serialises admit decide+claim across issues", () => {
    const issue = loadWf("factory-issue.yml") as unknown as {
      jobs?: Record<string, { concurrency?: { group?: string; "cancel-in-progress"?: boolean; queue?: string } }>;
    };
    expect(issue.jobs?.admit?.concurrency?.group).toBe("factory-admit");
    expect(issue.jobs?.admit?.concurrency?.["cancel-in-progress"]).toBe(false);
    // queue:max lets a whole heartbeat batch pend serially; the default
    // one-pending slot would cancel the middle admit of a 3-issue batch.
    expect(issue.jobs?.admit?.concurrency?.queue).toBe("max");
  });

  it("reserves the attempt, then leases the issue only after admission says run", () => {
    const issue = loadWf("factory-issue.yml");
    const steps = issue.jobs?.admit?.steps ?? [];
    const reserve = steps.find((s) => (s.run ?? "").includes("issue-attempt.ts"));
    const claim = steps.find((s) => (s.run ?? "").includes("admission.ts --claim"));
    expect(reserve).toBeTruthy();
    expect(claim).toBeTruthy();
    expect((reserve!.if ?? "").replace(/\s+/g, " ")).toContain("steps.admit.outputs.run == 'true'");
    expect((claim!.if ?? "").replace(/\s+/g, " ")).toContain("steps.reserve.outputs.run == 'true'");
    expect(steps.indexOf(reserve!)).toBeLessThan(steps.indexOf(claim!));
  });

  it("tolerates a missing review artifact so publishing can synthesize the refuse", () => {
    const reviewer = loadWf("factory-reviewer.yml");
    const publish = reviewer.jobs?.publish?.steps ?? [];
    const download = publish.find((s) => (s.uses ?? "").includes("download-artifact"));
    expect(download?.["continue-on-error"]).toBe(true);
    const sign = publish.find((s) => s.id === "signed");
    const runText = sign?.run ?? "";
    expect(runText.indexOf("mkdir -p .factory-review")).toBeGreaterThanOrEqual(0);
    expect(runText.indexOf("mkdir -p .factory-review")).toBeLessThan(runText.indexOf(".factory-review/verdict"));
  });
});

describe("repair is a round of the fix loop, not a workflow of its own", () => {
  // `factory-repairer.yml` never ran. Its filter compared the *pull request*
  // number with the *issue* number carried in `factory/<issue>-work`, so the
  // condition was false for every check suite (1,288 skipped runs), and its
  // prompt read `github.event.pull_request.number || inputs.pr`, both empty on
  // a check_suite. The fix loop already answers a red suite: `next-fix.ts`
  // counts a failing required check as a reason for a round, and the loop's
  // `check_suite` path kicks it. Two workflows for one job is how the first one
  // went unnoticed.
  it("has no repairer workflow or agent", () => {
    expect(workflowFiles).not.toContain("factory-repairer.yml");
    expect(existsSync(join(repoRoot, ".opencode/agents/repairer.md"))).toBe(false);
  });

  it("names no role that does not exist", () => {
    for (const file of workflowFiles) {
      const raw = readFileSync(join(workflowsDir, file), "utf8");
      expect(raw, `${file} must not hand work to the Repairer`).not.toMatch(/agent:\s*repairer|agents\/repairer/);
    }
  });

  it("answers a red suite through the loop's check_suite kick", () => {
    const doc = parse(readFileSync(join(workflowsDir, "factory-fix-loop.yml"), "utf8")) as {
      on?: Record<string, unknown>;
      jobs?: Record<string, { if?: string }>;
    };
    expect(Object.keys(doc.on ?? {})).toContain("check_suite");
    expect(doc.jobs?.kick?.if).toContain("github.event.check_suite.conclusion == 'failure'");
    expect(doc.jobs?.kick?.if).toContain("startsWith(github.event.check_suite.head_branch, 'factory/')");
  });

  it("every needs.<job>.outputs.<name> reference resolves to a declared job output", () => {
    let references = 0;
    let outputSteps = 0;
    for (const file of workflowFiles) {
      const raw = readFileSync(join(workflowsDir, file), "utf8");
      const doc = parse(raw) as {
        jobs?: Record<string, { outputs?: Record<string, string>; steps?: Array<{ id?: string }> }>;
      };
      for (const match of raw.matchAll(/needs\.([A-Za-z0-9_-]+)\.outputs\.([A-Za-z0-9_-]+)/g)) {
        references += 1;
        const [, jobName, output] = match;
        const declared = doc.jobs?.[jobName]?.outputs?.[output];
        expect(declared, `${file}: needs.${jobName}.outputs.${output} must be declared`).toBeDefined();
      }
      for (const [jobName, job] of Object.entries(doc.jobs ?? {})) {
        const stepIds = new Set((job.steps ?? []).flatMap(step => step.id ? [step.id] : []));
        for (const [outputName, expr] of Object.entries(job.outputs ?? {})) {
          expect(typeof expr, `${file}: ${jobName}.outputs.${outputName} must be a step expression`).toBe("string");
          for (const match of String(expr).matchAll(/steps\.([A-Za-z0-9_-]+)\.(?:outputs|outcome)/g)) {
            outputSteps += 1;
            expect(stepIds.has(match[1]),
              `${file}: ${jobName}.outputs.${outputName} references missing step id ${match[1]}`).toBe(true);
          }
        }
      }
    }
    expect(references, "the output scan matched the expected population").toBeGreaterThan(20);
    expect(outputSteps, "every job output resolves to a real step").toBeGreaterThan(10);
  });

  it("pins the reviewer expected and ledger outputs to their source steps", () => {
    const reviewer = parse(readFileSync(join(workflowsDir, "factory-reviewer.yml"), "utf8")) as {
      jobs?: Record<string, { outputs?: Record<string, string> }>;
    };
    expect(reviewer.jobs?.reviewer?.outputs, "reviewer publishes the expected head").toEqual({
      expected: "${{ steps.current.outputs.expected }}",
    });
    const loop = parse(readFileSync(join(workflowsDir, "factory-fix-loop.yml"), "utf8")) as {
      jobs?: Record<string, { outputs?: Record<string, string> }>;
    };
    expect(loop.jobs?.ledger?.outputs, "ledger outputs come from resolve, snapshot and budget").toEqual({
      pr: "${{ steps.resolve.outputs.pr }}",
      branch: "${{ steps.resolve.outputs.branch }}",
      role: "${{ steps.resolve.outputs.role }}",
      state: "${{ steps.snapshot.outputs.state }}",
      run: "${{ steps.budget.outputs.run }}",
      reason: "${{ steps.resolve.outputs.reason }}",
    });
  });
});

describe("paused mid-job mints no write credentials", () => {
  const load = (file: string) => parse(readFileSync(join(workflowsDir, file), "utf8")) as {
    jobs: Record<string, { permissions?: Record<string, string>; steps?: Array<{ id?: string; name?: string; if?: string }> }>;
  };
  it("guards every write-scoped token mint and the daily publisher at step time", () => {
    expect(load("factory-issue.yml").jobs.deliver.steps?.find(s => s.id === "app-token")?.if,
      "issue delivery mints no write token when paused").toBe("vars.FACTORY_PAUSED != 'true'");
    expect(load("factory-fix-loop.yml").jobs.push.steps?.find(s => s.id === "push-token")?.if,
      "round push mints no write token when paused").toBe("vars.FACTORY_PAUSED != 'true'");
    expect(load("factory-reviewer.yml").jobs.publish.steps?.find(s => s.id === "publisher")?.if,
      "review publishing mints no write token when paused").toBe("vars.FACTORY_PAUSED != 'true'");
    for (const job of ["triage", "decide"]) {
      expect(load("factory-decisions.yml").jobs[job]?.steps?.find(s => s.id === "app-token")?.if,
        `${job} mints no write token when paused`).toBe("vars.FACTORY_PAUSED != 'true'");
    }
    for (const [file, job] of [
      ["factory-janitor.yml", "janitor"],
      ["factory-merge.yml", "merge"],
      ["factory-automerge.yml", "automerge"],
      ["factory-sweep.yml", "sweeper"],
    ] as const) {
      expect(load(file).jobs[job]?.steps?.find(s => s.id === "app-token")?.if,
        `${file} ${job} mints no write token when paused`).toBe("vars.FACTORY_PAUSED != 'true'");
    }
    const daily = load("factory-daily.yml").jobs.publish;
    expect(daily.steps?.find(s => s.id === "app-token")?.if,
      "daily mints no write token when paused").toBe("vars.FACTORY_PAUSED != 'true'");
    expect(daily.steps?.find(s => s.name === "Validate, publish and promote")?.if,
      "daily publish re-checks paused at step time").toBe("vars.FACTORY_PAUSED != 'true'");
  });

  it("grants the reviewer picker checks: read for candidate check-run lookups", () => {
    expect(load("factory-reviewer.yml").jobs.pick?.permissions,
      "next-review.ts lists check runs when FACTORY_REVIEW_APP_ID is set").toEqual({
      contents: "read",
      issues: "read",
      "pull-requests": "read",
      checks: "read",
    });
  });
});
