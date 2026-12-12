/**
 * Delivery must happen under a token that is alive (#937).
 *
 * The agent step may run 110 minutes; an App token lives 60. #937 and #1452
 * finished, passed Gate 1, then died on `git push` with `Bad credentials` —
 * while `continue-on-error` reported success. So the work job holds no push
 * scope, and a separate job mints a fresh token afterwards.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  deliveryPlan,
  isDeliverableBranch,
  parseStatus,
  readHandoff,
  titleFor,
} from "../../scripts/factory/deliver";
interface Job {
  needs?: string | string[];
  if?: string;
  permissions?: Record<string, unknown> | string;
  steps?: Array<{
    name?: string;
    uses?: string;
    id?: string;
    if?: string;
    "continue-on-error"?: boolean;
    "timeout-minutes"?: number;
    with?: Record<string, unknown>;
    env?: Record<string, unknown>;
    run?: string;
  }>;
}

function jobs(): Record<string, Job> {
  const raw = readFileSync(path.join(process.cwd(), ".github/workflows/factory-issue.yml"), "utf8");
  return (parse(raw) as { jobs?: Record<string, Job> }).jobs ?? {};
}

const usesOf = (job: Job) =>
  (job.steps ?? []).map((s) => s.uses).filter((u): u is string => typeof u === "string");

describe("the branch a handoff names", () => {
  it("accepts factory/<issue>-<slug>", () => {
    expect(isDeliverableBranch("factory/937-anonymous-device-notifications")).toBe(true);
  });

  it.each(["main", "feature/x", "factory/", "factory/abc-x", "factory/937-", null, undefined])(
    "refuses %s",
    (branch) => {
      expect(isDeliverableBranch(branch as string | null | undefined)).toBe(false);
    },
  );
});

describe("the handoff a run leaves behind", () => {
  it("delivers only an explicit review", () => {
    expect(parseStatus("review\n")).toBe("review");
    expect(parseStatus("blocked")).toBe("blocked");
    expect(parseStatus(null)).toBe("blocked");
  });

  it("reads status, branch and title, and still names a Change without a title", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "factory-handoff-"));
    writeFileSync(path.join(dir, "status"), "review\n");
    writeFileSync(path.join(dir, "branch"), "factory/937-anonymous-device-notifications\n");
    writeFileSync(path.join(dir, "title"), "feat: anonymous device notifications\n");

    expect(readHandoff(dir)).toEqual({
      status: "review",
      branch: "factory/937-anonymous-device-notifications",
      title: "feat: anonymous device notifications",
    });
    expect(titleFor("", 937)).toBe("factory: work Issue #937");
  });
});

describe("the work job cannot outlive its credential", () => {
  it("holds no App token and no contents:write", () => {
    const factory = jobs().factory;
    expect(factory, "factory-issue.yml must have a factory job").toBeDefined();
    expect(usesOf(factory)).not.toContain("./.github/actions/factory-token");
    expect(JSON.stringify(factory.permissions ?? {})).not.toContain('"contents":"write"');
  });

  it("runs as the job's own read/claim token", () => {
    const agent = jobs().factory.steps?.find((s) => s.name === "Implement the ready issue");
    expect(JSON.stringify(agent?.env ?? {})).toContain("github.token");
    // The paid invocation itself (review #18): a gated step that never runs
    // the agent passes every gate pin above while doing no work.
    expect((agent?.run ?? "").trim(), "agent invocation").toBe(
      'node scripts/factory/opencode.mjs run --agent factory --model "$MODEL" "$IMPLEMENT_PROMPT"',
    );
    expect(agent?.["timeout-minutes"], "agent timeout").toBe(45);
    expect(agent?.env?.["MODEL"], "agent model").toBe("${{ vars.FACTORY_MODEL }}");
    expect(
      String(agent?.env?.["IMPLEMENT_PROMPT"] ?? ""),
      "agent prompt addressing",
    ).toContain("${{ github.event.issue.number || inputs.issue }}");
  });

  it("uploads the hidden handoff directory", () => {
    // upload-artifact skips hidden paths unless asked: run 39447497995 logged
    // "No files were found with the provided path: .factory-handoff/" and
    // delivered an empty Blocked even though the work was committed.
    // Package loud, agent tolerated: a swallowed bundle failure loses the
    // completed run on a green run (review #16).
    const pkg = jobs().factory.steps?.find((s) => s.name === "Package the work for delivery");
    expect(pkg, "factory must package its handoff").toBeTruthy();
    expect(pkg?.["continue-on-error"], "package step must fail loudly").toBeUndefined();
    // The bundle line itself (review #19): replacing it with `true` uploads
    // the status files without change.bundle and loses the completed run.
    expect(
      (pkg?.run ?? "").split("\n").map((line) => line.trim()),
      "package bundle line",
    ).toContain('git bundle create .factory-handoff/change.bundle "origin/main..$branch"');
    const agent = jobs().factory.steps?.find((s) => s.name === "Implement the ready issue");
    expect(agent?.["continue-on-error"], "agent tolerance stays pinned").toBe(true);
    const upload = jobs().factory.steps?.find((s) => s.uses === "actions/upload-artifact@v7");
    expect(upload?.with?.["include-hidden-files"]).toBe(true);
    // Loud (review #14): a swallowed transfer loses the completed handoff
    // while deliver's tolerated download and its own success both stand down.
    expect(upload?.["continue-on-error"], "upload must fail loudly").toBeUndefined();
    expect(upload?.with?.["if-no-files-found"], "upload empty-run tolerance").toBe("warn");
  });
});

describe("delivery runs after the work, with a fresh token", () => {
  it("admits only the label that queues work", () => {
    const admit = jobs().admit;
    expect(admit, "factory-issue.yml must have an admit job").toBeDefined();
    const cond = (admit?.if ?? "").replace(/\s+/g, " ");
    expect(cond).toContain("github.event_name == 'workflow_dispatch'");
    expect(cond).toContain("github.event.label.name == (vars.FACTORY_READY_LABEL || 'ready-for-agent')");
    expect(cond).toContain("needs.intake.outputs.queued == 'true'");
    expect(cond).toContain("!cancelled()");
    expect(admit.needs).toBe("intake");
  });

  it("depends on the work job, runs even when it fails, and mints its own token", () => {
    const deliver = jobs().deliver;
    expect(deliver, "factory-issue.yml must have a deliver job").toBeDefined();
    expect(deliver.needs).toEqual(["factory", "claim"]);
    expect(deliver.if).toContain("always()");
    // Delivery follows the work job's verdict: admit decides before the
    // full-history checkout, so its decline can be stale by the time a handoff
    // exists, and gating on it discarded a whole agent run (#2347 review).
    const gate = (deliver.if ?? "").replace(/\s+/g, " ");
    // Claim's verdict, not the work job's output (unpublished on its failure)
    // and not admit's snapshot (stale by delivery time) — review #6.
    expect(gate).toContain("needs.claim.outputs.run == 'true'");
    expect(gate).not.toContain("needs.factory.outputs.worked");
    expect(gate).not.toContain("needs.admit.outputs.run");
    for (const term of ["vars.FACTORY_PAUSED != 'true'", "vars.FACTORY_APP_ID != ''", "vars.FACTORY_MODEL != ''"]) {
      expect(gate, `deliver.if must keep ${term}`).toContain(term);
    }
    expect(usesOf(deliver)).toContain("Cabeda/mordecai/.github/actions/factory-token@ab546a301c61bd278e54cdf2beb47dd99927c09e");
    // Deliver's success is what owns the lease against `release`, so the step
    // that earns it is pinned exactly: a no-op here succeeds vacuously and
    // the completed work is never published (review #11).
    const publish = (deliver.steps ?? []).find((step) => (step.run ?? "").includes("deliver.ts"));
    expect((publish?.run ?? "").trim(), "deliver must run deliver.ts").toBe("node scripts/factory/deliver.ts");
    // …and must be able to fail: either switch makes deliver succeed
    // vacuously, release skips on that success, and the work is lost (#12).
    expect(publish?.if, "publish step must be ungated").toBeUndefined();
    // Addressing (review #14): on dispatch there is no event issue, and the
    // token must be the one minted in this job — either break loses the
    // completed run at the last step.
    expect(publish?.env?.["ISSUE"], "publish ISSUE addressing").toBe(
      "${{ github.event.issue.number || inputs.issue }}",
    );
    expect(publish?.env?.["GH_TOKEN"], "publish token").toBe("${{ steps.app-token.outputs.token }}");
    // Queue-shaping parity with the release step (review #19): deliver.ts's
    // own --release inherits this env, and a custom label/TTL strands the
    // lease it exists to free when the vars are not bound here.
    const releaseStep = (jobs().release?.steps ?? []).find((step) => (step.run ?? "").includes("admission.ts --release"));
    for (const key of ["FACTORY_READY_LABEL", "FACTORY_BLOCKED_LABEL", "FACTORY_LEASE_TTL_HOURS"]) {
      expect(publish?.env?.[key], `publish env ${key}`).toBe(releaseStep?.env?.[key]);
      expect(publish?.env?.[key], `publish env ${key} bound`).toBe("${{ vars." + key + " }}");
    }
    const mint = (deliver.steps ?? []).find((step) => (step.uses ?? "").includes("factory-token"));
    expect(mint?.id, "mint step id").toBe("app-token");
    expect(mint?.with?.["role"], "mint role").toBe("implementer");
    expect(mint?.if, "mint step must be ungated").toBeUndefined();
    expect(mint?.["continue-on-error"], "mint step must fail loudly").toBeUndefined();
    // The minted scope is publish's ceiling (review #16): narrowing it fails
    // every delivery at the last step, in production only.
    expect(
      JSON.parse(String(mint?.with?.["permissions"] ?? "{}")) as Record<string, string>,
      "mint permissions",
    ).toEqual({ contents: "write", pull_requests: "write", issues: "write" });
    expect(publish?.["continue-on-error"], "publish step must fail loudly").toBeUndefined();
  });

  it("pairs the handoff artifact across upload, download and publish", () => {
    // A one-sided rename makes the download fail, its continue-on-error
    // swallows it, deliver succeeds on an empty handoff and release stands
    // down — completed work lost, green (review #13).
    const upload = jobs().factory.steps?.find((s) => s.uses === "actions/upload-artifact@v7");
    const deliver = jobs().deliver;
    const download = deliver.steps?.find((s) => (s.uses ?? "").includes("download-artifact"));
    const publish = deliver.steps?.find((step) => (step.run ?? "").includes("deliver.ts"));
    expect(upload?.with?.["name"], "upload artifact name").toBe("factory-handoff");
    expect(upload?.with?.["path"], "upload artifact path").toBe(".factory-handoff/");
    expect(download?.with?.["name"], "download must name the upload").toBe(upload?.with?.["name"]);
    expect(download?.with?.["path"], "download path").toBe(".factory-handoff");
    expect(download?.uses, "download action version").toBe("actions/download-artifact@v8");
    expect(download?.if, "download must be ungated").toBeUndefined();
    // The one intentional tolerance: an empty run still needs a voice.
    expect(download?.["continue-on-error"], "download tolerance").toBe(true);
    expect(publish?.env?.["HANDOFF_DIR"], "publish must read the download path").toBe(download?.with?.["path"]);
    const steps = deliver.steps ?? [];
    expect(steps.indexOf(download!)).toBeLessThan(steps.indexOf(publish!));
    // Order is the contract in both jobs (review #15): upload before package
    // captures a bundle-less handoff, and publish before mint runs tokenless.
    const factorySteps = jobs().factory.steps ?? [];
    const packageAt = factorySteps.findIndex((step) => step.name === "Package the work for delivery");
    const uploadAt = factorySteps.findIndex((step) => step.uses === "actions/upload-artifact@v7");
    expect(packageAt, "factory must package its handoff").toBeGreaterThan(-1);
    expect(packageAt, "package must precede upload").toBeLessThan(uploadAt);
    const mintAt = steps.findIndex((step) => (step.uses ?? "").includes("factory-token"));
    expect(mintAt, "deliver must mint its token").toBeGreaterThan(-1);
    expect(mintAt, "mint must precede publish").toBeLessThan(steps.indexOf(publish!));
  });
});

describe("a handoff pushes without opening a Change", () => {
  // A Blocked run used to leave its commits in an artifact nothing reads: the
  // "a killed run keeps its work" claim was false, and the next run started
  // from an empty branch and paid for the same reproduction again.
  it("pushes and opens a Change only for an explicit review", () => {
    expect(deliveryPlan("review", "factory/1-thing", true)).toEqual({ push: true, openChange: true });
  });

  it("pushes a Blocked run's branch, and opens nothing", () => {
    expect(deliveryPlan("blocked", "factory/1-thing", true)).toEqual({
      push: true,
      openChange: false,
    });
  });

  it("pushes nothing without a deliverable branch or a bundle", () => {
    expect(deliveryPlan("review", "main", true)).toEqual({ push: false, openChange: false });
    expect(deliveryPlan("review", "factory/1-thing", false)).toEqual({
      push: false,
      openChange: false,
    });
  });
});

describe("the fixer keeps its branch and its token apart", () => {
  const workflow = (file: string) =>
    (parse(
      readFileSync(path.join(process.cwd(), ".github/workflows", file), "utf8"),
    ) as { jobs?: Record<string, Job> }).jobs ?? {};

  it("creates the branch before the agent, so a killed run keeps its work", () => {
    const names = (workflow("factory-fix.yml").fix?.steps ?? []).map((s) => s.name ?? "");
    const branch = names.indexOf("Start the Change branch");
    const agent = names.indexOf("Run the Fixer");
    expect(branch, "factory-fix.yml must pre-create the branch").toBeGreaterThanOrEqual(0);
    expect(branch, "the branch must exist before the agent runs").toBeLessThan(agent);
  });

  it("keeps the repair credential read-only and publishes from a separate job", () => {
    // The action requires a write-capable token (it configures git, posts a
    // tracking comment and can push the dirty branch itself), so the round
    // cannot be read-only. What is structural: the round never pushes, and the
    // push job never runs agent-shaped code.
    const jobs = workflow("factory-fix-loop.yml");
    const round = JSON.stringify(jobs.round ?? {});
    expect(round).not.toContain("git push");
    expect(round).toContain('"GH_TOKEN"');
    expect(round).toContain('\\"contents\\":\\"read\\"');
    expect(usesOf(jobs.push ?? {})).not.toContain("anomalyco/opencode/github@latest");
    expect(JSON.stringify(jobs.push?.permissions ?? {})).toBe("{}");
  });
});


describe("every agent that cannot fetch reads a snapshot instead", () => {
  // The pinned agents open by reading `.factory-context/`, and the implementer
  // has no bash at all. Without a step that writes the snapshot, run
  // 48788536363 could not read Issue #2339 and reported Blocked with no work.
  const workflow = (file: string) =>
    (parse(
      readFileSync(path.join(process.cwd(), ".github/workflows", file), "utf8"),
    ) as { jobs?: Record<string, Job> }).jobs ?? {};

  it("gives the implementer the Issue before it runs", () => {
    const steps = workflow("factory-issue.yml").factory?.steps ?? [];
    const names = steps.map((s) => s.name ?? "");
    const snapshot = steps.find((s) => s.name === "Fetch the issue snapshot");
    expect(snapshot?.run ?? "").toContain(".factory-context/issue.json");
    // The bodies the agent consumes (review #18): gate.sh has no install
    // step, and the snapshot is the agent's only fetch path.
    const install = steps.find((s) => s.name === "Install dependencies");
    expect((install?.run ?? "").trim(), "install body").toBe("pnpm install --frozen-lockfile --prefer-offline");
    const prisma = steps.find((s) => s.name === "Generate Prisma client");
    expect((prisma?.run ?? "").trim(), "prisma body").toBe("pnpm prisma generate");
    expect(prisma?.env?.["DATABASE_URL"], "prisma database url").toBe("file:./prisma/dev.db");
    const snapshotLines = (snapshot?.run ?? "").split("\n").map((line) => line.trim());
    expect(snapshotLines, "snapshot mkdir line").toContain("mkdir -p .factory-context");
    expect(snapshotLines, "snapshot fetch line").toContain('gh issue view "$ISSUE" --repo "$GITHUB_REPOSITORY" \\');
    expect(snapshotLines, "snapshot fields line").toContain(
      "--json number,title,body,comments,labels > .factory-context/issue.json",
    );
    expect(snapshot?.env?.["ISSUE"], "snapshot addressing").toBe(
      "${{ github.event.issue.number || inputs.issue }}",
    );
    expect(names.indexOf("Fetch the issue snapshot")).toBeLessThan(
      names.indexOf("Implement the ready issue"),
    );
  });

  it("gives the reviewer the plan, the Change and the diff before it runs", () => {
    const steps = workflow("factory-reviewer.yml").reviewer?.steps ?? [];
    const names = steps.map((s) => s.name ?? "");
    const context = steps.find((s) => s.name === "Capture the review context")?.run ?? "";
    for (const file of ["review-plan.json", "pr.json", "diff.patch"]) {
      expect(context, `the reviewer reads .factory-context/${file}`).toContain(file);
    }
    // An empty delta is indistinguishable from "nothing changed"; the reviewer
    // reads the whole Change instead.
    expect(context).not.toContain("delta.patch");
    expect(names.indexOf("Capture the review context")).toBeLessThan(
      names.indexOf("Review the Change"),
    );
  });
});

describe("App delivery identity", () => {
  it("delivers PRs, pushes and comments with the installation token", async () => {
    const { mkdirSync, rmSync } = await import("node:fs");
    const { execFileSync } = await import("node:child_process");
    const root = mkdtempSync(path.join(tmpdir(), "factory-delivery-"));
    try {
      mkdirSync(path.join(root, "bin"));
      for (const [file, value] of Object.entries({ status: "review", branch: "factory/937-test", title: "fix: test delivery", "change.bundle": "bundle", "pr-body.md": "Fixes #937", "comment.md": "Verified" })) {
        writeFileSync(path.join(root, file), value);
      }
      const trace = path.join(root, "calls");
      const script = `#!/usr/bin/env node
require("node:fs").appendFileSync(process.env.TRACE,
  JSON.stringify({ token: process.env.GH_TOKEN, args: process.argv.slice(2) }) + "\\n");
if (process.argv[2] === "pr" && process.argv[3] === "create")
  console.log("https://github.com/example/repo/pull/42");
`;
      for (const command of ["gh", "git"]) writeFileSync(path.join(root, "bin", command), script, { mode: 0o700 });
      execFileSync(process.execPath, [path.join(process.cwd(), "scripts/factory/deliver.ts")], {
        env: { ...process.env, PATH: `${path.join(root, "bin")}:${process.env.PATH}`, TRACE: trace,
          GH_TOKEN: "installation-token", FACTORY_PAT: "unused-person-token", ISSUE: "937", HANDOFF_DIR: root },
        stdio: "pipe",
      });
      const calls = readFileSync(trace, "utf8").trim().split("\n")
        .map((line) => JSON.parse(line) as { token: string; args: string[] });
      expect(calls.every((call) => call.token === "installation-token")).toBe(true);
      expect(calls.some((call) => call.args.slice(0, 2).join(" ") === "pr create")).toBe(true);
      expect(calls.some((call) => call.args.join(" ") === "push --porcelain origin factory/937-test")).toBe(true);
      expect(calls.some((call) => call.args.slice(0, 3).join(" ") === "issue comment 937")).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
