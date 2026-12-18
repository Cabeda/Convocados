import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { roleLogin } from "../../scripts/factory/config.mjs";
import {
  behindBase,
  closableSweeperIssues,
  deletableFactoryBranches,
  roundsSpent,
  sweeperPr,
  type Change,
} from "../../scripts/factory/housekeep.ts";

const change = (over: Partial<Change> = {}): Change => ({
  number: 1,
  reviewDecision: "CHANGES_REQUESTED",
  labels: [],
  mergeStateStatus: "CLEAN",
  headRefName: "factory/10-thing",
  attempts: 0,
  ...over,
});

describe("housekeeping rules", () => {
  it("closes a Sweeper Issue once its pull request is merged or closed", () => {
    const issues = [
      { number: 11, title: "[Sweeper] PR #90 stuck: red for 2 days" },
      { number: 12, title: "[Sweeper] PR #91 stuck: no activity" },
      { number: 13, title: "[QA] not a sweeper issue" },
    ];
    const pulls = [
      { number: 90, state: "MERGED" as const },
      { number: 91, state: "OPEN" as const },
    ];
    expect(closableSweeperIssues(issues, pulls)).toEqual([
      { number: 11, title: "[Sweeper] PR #90 stuck: red for 2 days", pr: 90 },
    ]);
    expect(closableSweeperIssues(
      [{ number: 14, title: "[Sweeper] PR #92 stuck: closed" }],
      [{ number: 92, state: "CLOSED" }],
    )).toEqual([{ number: 14, title: "[Sweeper] PR #92 stuck: closed", pr: 92 }]);
  });

  it("leaves an Issue open when the pull request lookup failed", () => {
    // UNKNOWN is not resolution: a rate limit must not close live evidence.
    const issues = [{ number: 11, title: "[Sweeper] PR #404 stuck: gone" }];
    expect(closableSweeperIssues(issues, [{ number: 404, state: "UNKNOWN" }])).toEqual([]);
  });

  it("finds the pull request from the machine marker before the prose title", () => {
    const issue = {
      number: 11,
      title: "Something the Sweeper worded differently",
      body: "<!-- sweeper-pr: 90 -->\n\nEvidence…",
    };
    expect(sweeperPr(issue)).toBe(90);
    expect(closableSweeperIssues([issue], [{ number: 90, state: "MERGED" }])).toHaveLength(1);
    expect(sweeperPr({ number: 12, title: "no marker", body: "" })).toBeNull();
    expect(sweeperPr({ number: 14, title: "[Sweeper] PR #91 stuck", body: "<!-- sweeper-pr: 90 -->\n\nEvidence…" })).toBe(90);
  });

  it("marks a Change needs-human only when the rounds are spent and it is refused", () => {
    expect(roundsSpent(change({ attempts: 3 }))).toBe(true);
    expect(roundsSpent(change({ attempts: 4 })), "attempts above the budget still count as spent").toBe(true);
    expect(roundsSpent(change({ attempts: 2 }))).toBe(false);
    expect(roundsSpent(change({ attempts: 9, reviewDecision: "APPROVED" }))).toBe(false);
    expect(roundsSpent(change({ attempts: 3, reviewDecision: "REVIEW_REQUIRED" }))).toBe(false);
  });

  it("updates only agent Changes that are merely behind", () => {
    expect(behindBase(change({ mergeStateStatus: "BEHIND" }))).toBe(true);
    expect(behindBase(change({ mergeStateStatus: "BEHIND", headRefName: "opencode/fix-x" }))).toBe(true);
    expect(behindBase(change({ mergeStateStatus: "BEHIND", headRefName: "human/topic" }))).toBe(false);
    expect(behindBase(change({ mergeStateStatus: "DIRTY" }))).toBe(false);
  });

  it("keeps live, fork-colliding and evidence-only factory branches", () => {
    const branch = ["factory/10-thing"];
    expect(deletableFactoryBranches(branch, [{ headRefName: "factory/10-thing", state: "CLOSED", isCrossRepository: true }])).toEqual([]);
    expect(deletableFactoryBranches(branch, [
      { headRefName: "factory/10-thing", state: "CLOSED" },
      { headRefName: "factory/10-thing", state: "OPEN" },
    ])).toEqual([]);
    expect(deletableFactoryBranches(branch, [{ headRefName: "factory/10-thing", state: "OPEN" }])).toEqual([]);
    expect(deletableFactoryBranches(branch, [])).toEqual([]);
    expect(deletableFactoryBranches([...branch, "human/branch"], [{ headRefName: "factory/10-thing", state: "MERGED" }]))
      .toEqual(["factory/10-thing"]);
    expect(deletableFactoryBranches(branch, [{ headRefName: "factory/10-thing", state: "CLOSED" }]))
      .toEqual(["factory/10-thing"]);
    expect(deletableFactoryBranches(["human/branch"], [{ headRefName: "human/branch", state: "MERGED" }]))
      .toEqual([]);
  });

  it("reconcile CLI honours the configured attempt budget", () => {
    const dir = mkdtempSync(join(tmpdir(), "factory-housekeep-cli-"));
    try {
      const bin = join(dir, "bin");
      mkdirSync(bin);
      const log = join(dir, "calls");
      writeFileSync(join(bin, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALLS, JSON.stringify(args) + "\\n");
const all = args.join(" ");
if (args[0] === "issue" && args[1] === "list") { console.log(process.env.ISSUES_JSON || "[]"); process.exit(0); }
if (args[0] === "api" && args.includes("--method")) {
  if (process.env.FAIL_MUTATION) process.exit(1);
  if (process.env.FAIL_FIRST_DELETE && args.some(arg => arg.endsWith("factory/10-thing"))) process.exit(1);
  process.exit(0);
}
if (args[0] === "api") {
  if (process.env.FAIL_REFS) process.exit(1);
  if (!(args.includes("--paginate") && args.includes("--slurp"))) { process.stderr.write("missing flags\\n"); process.exit(1); }
  console.log(all.includes("matching-refs") ? (process.env.REFS_JSON || "[[]]") : "[[]]");
  process.exit(0);
}
if (args[0] === "pr" && args[1] === "list") {
  const open = args.includes("open");
  const labels = process.env.LABELS_JSON ? JSON.parse(process.env.LABELS_JSON) : [];
  const changes = process.env.OPEN_PRS ? JSON.parse(process.env.OPEN_PRS) : [{
    number: 10, reviewDecision: process.env.REVIEW_DECISION || "CHANGES_REQUESTED", labels,
    mergeStateStatus: process.env.MERGE_STATE || "DIRTY", headRefName: "factory/10-thing",
  }];
  console.log(open ? JSON.stringify(changes) : (process.env.ALL_PRS || "[]"));
  process.exit(0);
}
if (args[0] === "pr" && args[1] === "view") {
  if (process.env.FAIL_VIEW_SWEEPER && args[2] === "90") process.exit(1);
  if (process.env.FAIL_VIEW_FIRST && args[2] === "10") process.exit(1);
  if (args.includes("state")) {
    console.log(JSON.stringify({ state: process.env.PULL_STATE || "OPEN" }));
    process.exit(0);
  }
  const attempts = Number(process.env.ATTEMPTS || "0");
  console.log(JSON.stringify({
    headRefOid: "a".repeat(40),
    comments: Array.from({ length: attempts }, () => ({ body: "factory: attempt <review> (1/5)", author: { login: "github-actions[bot]" } })),
    reviews: process.env.REVIEWS ? JSON.parse(process.env.REVIEWS) : [],
  }));
  process.exit(0);
}
if (args[0] === "pr" && /edit|comment|update-branch/.test(args[1])) {
  if (process.env.FAIL_PR_MUTATION) process.exit(1);
  process.exit(0);
}
if (args[0] === "issue") {
  if (process.env.FAIL_CLOSE && args[1] === "close") process.exit(1);
  process.exit(0);
}
process.stderr.write("unexpected: " + all + "\\n"); process.exit(1);
`, { mode: 0o755 });
      const run = (attempts: number, extraEnv: Record<string, string> = {}, args: string[] = []) => {
        writeFileSync(log, "");
        const result = spawnSync(process.execPath, ["scripts/factory/housekeep.ts", ...args], {
          cwd: process.cwd(), encoding: "utf8",
          env: {
            ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: log, ATTEMPTS: String(attempts),
            GITHUB_REPOSITORY: "owner/repo", FACTORY_ATTEMPTS_PER_TASK: "5", ...extraEnv,
          },
        });
        expect(result.status, result.stderr).toBe(0);
        return `${readFileSync(log, "utf8")}\n${result.stdout}`;
      };
      expect(run(4)).not.toContain("--add-label");
      const spent = run(5);
      expect(spent).toContain("--add-label");
      expect(spent).toContain("needs-human");
      expect(run(6, { FACTORY_ATTEMPTS_PER_TASK: "5" }), "over-budget attempts still label needs-human").toContain("--add-label");
      {
        const commentAt = spent.indexOf('"pr","comment"');
        const labelAt = spent.indexOf("--add-label");
        expect(commentAt, "needs-human explanation posts").toBeGreaterThan(-1);
        expect(labelAt, "label edit follows the explanation comment").toBeGreaterThan(-1);
        expect(commentAt).toBeLessThan(labelAt);
      }
      {
        writeFileSync(log, "");
        const result = spawnSync(process.execPath, ["scripts/factory/housekeep.ts"], {
          cwd: process.cwd(), encoding: "utf8",
          env: {
            ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: log, ATTEMPTS: "5",
            FAIL_PR_MUTATION: "1", GITHUB_REPOSITORY: "owner/repo", FACTORY_ATTEMPTS_PER_TASK: "5",
          },
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("needs-human #10");
      }
      expect(run(5, { MERGE_STATE: "DIRTY", REVIEW_DECISION: "REVIEW_REQUIRED" })).toContain("--add-label");

      const refs = JSON.stringify([[{ ref: "refs/heads/factory/10-thing" }]]);
      const merged = JSON.stringify([{ headRefName: "factory/10-thing", state: "MERGED", isCrossRepository: false }]);
      const orphan = run(0, { REFS_JSON: refs, ALL_PRS: merged });
      expect(orphan).toContain("DELETE");
      expect(orphan).toContain("git/refs/heads/factory/10-thing");
      expect(orphan).toContain("--paginate");
      const live = run(0, {
        REFS_JSON: refs,
        ALL_PRS: JSON.stringify([{ headRefName: "factory/10-thing", state: "OPEN", isCrossRepository: false }]),
      });
      expect(live).not.toContain("DELETE");

      const sweeper = run(0, {
        ISSUES_JSON: JSON.stringify([
          { number: 11, title: "[Sweeper] PR #90 stuck: red for 2 days", body: "" },
          { number: 12, title: "[Sweeper] PR #91 stuck: no activity", body: "" },
        ]),
        PULL_STATE: "MERGED",
        LABELS_JSON: JSON.stringify([{ name: "needs-human" }]),
      });
      expect(sweeper).toContain("Closing: pull request #90");
      expect(sweeper).toContain('["issue","list","--repo","owner/repo","--state","open","--label","factory:explored","--limit","100","--json","number,title,body"]');
      expect(sweeper).not.toContain("--add-label");
      const sweeperCalls = sweeper.trim().split("\n").filter(line => line.startsWith("[")).map(line => JSON.parse(line) as string[]);
      const commentAt = sweeperCalls.findIndex(args => args[0] === "issue" && args[1] === "comment");
      const closeAt = sweeperCalls.findIndex(args => args[0] === "issue" && args[1] === "close");
      expect(commentAt).toBeGreaterThan(-1);
      expect(closeAt).toBeGreaterThan(commentAt);
      const failedLookup = run(0, {
        ISSUES_JSON: JSON.stringify([{ number: 11, title: "[Sweeper] PR #90 stuck: red for 2 days", body: "" }]),
        FAIL_VIEW_SWEEPER: "1",
      });
      expect(failedLookup).not.toContain("Closing: pull request #90");

      const behind = run(0, { MERGE_STATE: "BEHIND", REVIEW_DECISION: "APPROVED" });
      expect(behind).toContain("update-branch");
      const behindHeld = run(0, {
        MERGE_STATE: "BEHIND", REVIEW_DECISION: "APPROVED",
        LABELS_JSON: JSON.stringify([{ name: "needs-human" }]),
      });
      expect(behindHeld, "an owner-held Change is never auto-updated").not.toContain("update-branch");

      const dry = run(5, { REFS_JSON: refs, ALL_PRS: merged }, ["--dry-run"]);
      expect(dry).toContain("would run:");
      expect(dry).not.toContain('"--method","DELETE"');
      expect(dry).not.toContain('"--add-label"');

      const failedMutation = (() => {
        writeFileSync(log, "");
        const result = spawnSync(process.execPath, ["scripts/factory/housekeep.ts"], {
          cwd: process.cwd(), encoding: "utf8",
          env: {
            ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: log, ATTEMPTS: "5",
            FAIL_MUTATION: "1", GITHUB_REPOSITORY: "owner/repo", FACTORY_ATTEMPTS_PER_TASK: "5",
            REFS_JSON: refs, ALL_PRS: merged,
          },
        });
        expect(result.status).toBe(1);
        return readFileSync(log, "utf8");
      })();
      expect(failedMutation).toContain("DELETE");

      const twoBranches = (() => {
        writeFileSync(log, "");
        const twoRefs = JSON.stringify([[{ ref: "refs/heads/factory/10-thing" }, { ref: "refs/heads/factory/11-other" }]]);
        const twoPrs = JSON.stringify([
          { headRefName: "factory/10-thing", state: "MERGED", isCrossRepository: false },
          { headRefName: "factory/11-other", state: "MERGED", isCrossRepository: false },
        ]);
        const result = spawnSync(process.execPath, ["scripts/factory/housekeep.ts"], {
          cwd: process.cwd(), encoding: "utf8",
          env: {
            ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: log, ATTEMPTS: "0",
            FAIL_FIRST_DELETE: "1", REFS_JSON: twoRefs, ALL_PRS: twoPrs,
            GITHUB_REPOSITORY: "owner/repo", FACTORY_ATTEMPTS_PER_TASK: "5",
          },
        });
        expect(result.status).toBe(1);
        return readFileSync(log, "utf8");
      })();
      expect(twoBranches).toContain("factory/10-thing");
      expect(twoBranches).toContain("factory/11-other");

      const refsFail = (() => {
        writeFileSync(log, "");
        const result = spawnSync(process.execPath, ["scripts/factory/housekeep.ts"], {
          cwd: process.cwd(), encoding: "utf8",
          env: {
            ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: log, ATTEMPTS: "5",
            FAIL_REFS: "1", GITHUB_REPOSITORY: "owner/repo", FACTORY_ATTEMPTS_PER_TASK: "5",
          },
        });
        return { status: result.status, output: `${readFileSync(log, "utf8")}\n${result.stdout}${result.stderr}` };
      })();
      expect(refsFail.status).toBe(1);
      expect(refsFail.output).toContain("--add-label");
      expect(refsFail.output).toContain("branch cleanup:");

      const spentSkip = run(5, { LABELS_JSON: JSON.stringify([{ name: "needs-human" }]) });
      expect(spentSkip).not.toContain("--add-label");
      expect(spentSkip).not.toContain("Needs a human");

      const failedClose = (() => {
        writeFileSync(log, "");
        const result = spawnSync(process.execPath, ["scripts/factory/housekeep.ts"], {
          cwd: process.cwd(), encoding: "utf8",
          env: {
            ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: log, ATTEMPTS: "5",
            FAIL_CLOSE: "1", PULL_STATE: "MERGED",
            ISSUES_JSON: JSON.stringify([{ number: 11, title: "[Sweeper] PR #90 stuck: red for 2 days", body: "" }]),
            GITHUB_REPOSITORY: "owner/repo", FACTORY_ATTEMPTS_PER_TASK: "5",
          },
        });
        expect(result.status).toBe(1);
        return `${readFileSync(log, "utf8")}\n${result.stdout}`;
      })();
      expect(failedClose).toContain("--add-label");

      const viewFail = run(5, { FAIL_VIEW_FIRST: "1" });
      expect(viewFail).not.toContain("--add-label");
      const twoPrs = run(5, {
        OPEN_PRS: JSON.stringify([
          { number: 10, reviewDecision: "CHANGES_REQUESTED", labels: [], mergeStateStatus: "CLEAN", headRefName: "factory/10-thing" },
          { number: 11, reviewDecision: "CHANGES_REQUESTED", labels: [], mergeStateStatus: "CLEAN", headRefName: "factory/11-other" },
        ]),
        FAIL_VIEW_FIRST: "1",
      });
      expect(twoPrs).toContain("--add-label");

      const human = run(5, {
        OPEN_PRS: JSON.stringify([
          { number: 12, reviewDecision: "CHANGES_REQUESTED", labels: [], mergeStateStatus: "DIRTY", headRefName: "human/topic" },
        ]),
      });
      expect(human, "human Changes are never labelled needs-human").not.toContain("--add-label");
      expect(human).not.toContain("Needs a human");

      const listCalls = run(0).split("\n").filter(line => line.startsWith("["));
      expect(listCalls).toContain('["pr","list","--repo","owner/repo","--state","all","--limit","200","--json","headRefName,state,isCrossRepository"]');
      expect(listCalls).toContain('["pr","list","--repo","owner/repo","--state","open","--limit","100","--json","number,reviewDecision,labels,mergeStateStatus,headRefName"]');

      const key = "test-key";
      const head = "a".repeat(40);
      const sign = (sha: string, verdict: string) => createHmac("sha256", key).update(`${sha}|${verdict}`).digest("hex");
      const verdict = (sha: string, kind: string) => ({
        body: `<!-- factory:verdict:${kind} -->\n<!-- factory:reviewed:${sha}:${sign(sha, kind)} -->`,
        submittedAt: "2026-12-05T10:00:00Z", author: { login: roleLogin("reviewer") },
      });
      const clean = { MERGE_STATE: "CLEAN", REVIEW_DECISION: "REVIEW_REQUIRED", FACTORY_APP_KEY: key };
      expect(run(5, { ...clean, REVIEWS: JSON.stringify([verdict(head, "refuse")]) })).toContain("--add-label");
      expect(run(5, { ...clean, REVIEWS: JSON.stringify([verdict("b".repeat(40), "refuse")]) })).not.toContain("--add-label");
      expect(run(5, { ...clean, REVIEWS: JSON.stringify([verdict(head, "approve")]) })).not.toContain("--add-label");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
