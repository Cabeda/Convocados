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
  envForPerson,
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
    with?: Record<string, unknown>;
    env?: Record<string, unknown>;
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
    expect(usesOf(factory)).not.toContain("actions/create-github-app-token@v3");
    expect(JSON.stringify(factory.permissions ?? {})).not.toContain('"contents":"write"');
  });

  it("runs as the job's own read/claim token", () => {
    const agent = jobs().factory.steps?.find((s) => s.uses?.startsWith("anomalyco/opencode"));
    expect(JSON.stringify(agent?.env ?? {})).toContain("github.token");
  });

  it("uploads the hidden handoff directory", () => {
    // upload-artifact skips hidden paths unless asked: run 39447497995 logged
    // "No files were found with the provided path: .factory-handoff/" and
    // delivered an empty Blocked even though the work was committed.
    const upload = jobs().factory.steps?.find((s) => s.uses === "actions/upload-artifact@v7");
    expect(upload?.with?.["include-hidden-files"]).toBe(true);
  });
});

describe("delivery runs after the work, with a fresh token", () => {
  it("admits only the label that queues work", () => {
    const admit = jobs().admit;
    expect(admit, "factory-issue.yml must have an admit job").toBeDefined();
    const cond = (admit?.if ?? "").replace(/\s+/g, " ");
    expect(cond).toContain("github.event_name == 'workflow_dispatch'");
    expect(cond).toContain("contains(github.event.label.name, 'ready-for-agent')");
  });

  it("depends on the work job, runs even when it fails, and mints its own token", () => {
    const deliver = jobs().deliver;
    expect(deliver, "factory-issue.yml must have a deliver job").toBeDefined();
    expect(deliver.needs).toEqual(["factory", "admit"]);
    expect(deliver.if).toContain("always()");
    // An admission skip must be a no-op: without this gate, delivery found no
    // handoff and labelled the Issue Blocked, taking it out of the queue.
    expect((deliver.if ?? "").replace(/\s+/g, " ")).toContain("needs.admit.outputs.run == 'true'");
    expect(usesOf(deliver)).toContain("actions/create-github-app-token@v3");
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

  it("keeps the push out of the job that runs the agent, and sets TOKEN", () => {
    // The action requires a write-capable token (it configures git, posts a
    // tracking comment and can push the dirty branch itself), so the round
    // cannot be read-only. What is structural: the round never pushes, and the
    // push job never runs agent-shaped code.
    const jobs = workflow("factory-fix-loop.yml");
    const round = JSON.stringify(jobs.round ?? {});
    expect(round).not.toContain("git push");
    expect(round).toContain('"TOKEN"');
    expect(usesOf(jobs.push ?? {})).not.toContain("anomalyco/opencode/github@latest");
    expect(JSON.stringify(jobs.push?.permissions ?? {})).toBe("{}");
  });
});


describe("the Change is opened as a person, nothing else is", () => {
  // GitHub refuses a review by the author, and the Reviewer is the App, so the
  // Change is opened with FACTORY_PAT. Everything else — the push, the labels,
  // the comments — stays on the App token, which is what the CLA sees.
  it("uses the person token, byte for byte, when the secret is set", () => {
    expect(envForPerson("ghp_example")).toEqual({ GH_TOKEN: "ghp_example" });
  });

  it("inherits instead of sending an empty token when the secret is absent", () => {
    // An empty GH_TOKEN would fail every `gh` call and stop every Change from
    // opening, so "no secret" has to mean "keep the App token", not "no token".
    expect(envForPerson(undefined)).toBeUndefined();
    expect(envForPerson("")).toBeUndefined();
  });

  it("spends the person token on exactly one call", () => {
    const source = readFileSync(
      path.join(process.cwd(), "scripts/factory/deliver.ts"),
      "utf8",
    );
    // The `pr create` argument list. A second use would move labels or comments
    // onto a human identity and change who the CLA sees on the Change.
    expect([...source.matchAll(/ghAsPerson\(\[/g)]).toHaveLength(1);
    expect(source).toContain('"pr", "create"');
  });
});
