import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { netAttempts } from "../../scripts/factory/decisions.ts";
import { cleanGenerated, repairBody } from "../../scripts/factory/round-publication.ts";
import { waitingOnHumanLabels } from "../../scripts/factory/admission.ts";

const root = process.cwd();
const env = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, env: env(), encoding: "utf8" }).trim();
const commit = (message: string) => git("-c", "user.name=fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", message);
const body = (n = 7) => `## Summary\nCurrent behavior\n## Evidence\nActual regression output\n## Merge Danger\nTwo-way\nCloses #${n}\n`;
const target = { repository: "other-owner/consumer", pr: 11, head: "a".repeat(40) };

beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "factory-round-publication-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
function checkout() {
  mkdirSync(path.join(dir, "cache")); mkdirSync(path.join(dir, ".factory-runtime/scripts/factory"), { recursive: true });
  for (const file of ["scripts/factory/round-publication.ts", "scripts/factory/sync-round-branch.sh", "scripts/factory/trusted-handoff.ts", "scripts/check-pr-closing-keyword.mjs"]) copyFileSync(path.join(root, ".factory-runtime", file), path.join(dir, ".factory-runtime", file));
  writeFileSync(path.join(dir, "cache/types.d.ts"), "base\n"); writeFileSync(path.join(dir, "app.ts"), "base\n");
  writeFileSync(path.join(dir, ".gitignore"), ".factory-handoff/\n");
  git("init", "-q", "-b", "main"); git("add", "."); commit("base");
  git("update-ref", "refs/remotes/origin/main", "HEAD"); git("switch", "-qc", "factory/7-fix");
  git("update-ref", "refs/remotes/origin/factory/7-fix", "HEAD");
  mkdirSync(path.join(dir, ".factory-handoff")); writeFileSync(path.join(dir, ".factory-handoff/pr-body.md"), body());
}
function packageRound(outcome = "success", validation = "success", gate = "success") {
  const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
  const script = workflow.jobs.round.steps.find((step: { name?: string }) => step.name === "Package the round").run
    .replaceAll("${{ needs.ledger.outputs.branch }}", "factory/7-fix").replaceAll("${{ needs.ledger.outputs.pr }}", "11")
    .replaceAll("${{ steps.validation.outcome }}", validation).replaceAll("${{ steps.gate.outcome }}", gate);
  execFileSync("bash", ["-euc", script], { cwd: dir, env: { ...env(), AGENT_OUTCOME: outcome, FACTORY_GENERATED_PATHS: '["cache/types.d.ts"]' }, stdio: "pipe" });
}

describe("repair publication follows validated work", () => {
  it("keeps body transport behind trusted policy, a read-only model token and the stale-round guard", () => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const steps = workflow.jobs.round.steps;
    const index = (name: string) => steps.findIndex((step: { name?: string }) => step.name === name);
    expect(index("Select the trusted OpenCode release")).toBeLessThan(index("Check out the Change"));
    expect(steps[index("Select the trusted OpenCode release")].run).toContain("loadConfig().workspace?.generatedPaths");
    expect(JSON.parse(steps[index("Mint a token for the round")].with.permissions)).toEqual({ contents: "read", pull_requests: "read", issues: "read", actions: "read" });
    const push = workflow.jobs.push.steps.find((step: { run?: string }) => step.run?.includes("round-publication.ts publish-body")).run;
    expect(push.indexOf("repair-state.ts check")).toBeLessThan(push.indexOf("round-publication.ts publish-body"));
    expect(push.indexOf("round-publication.ts publish-body")).toBeLessThan(push.indexOf('git push origin "$BRANCH"'));
    expect(push).not.toContain("git checkout");
  });
  it("removes regenerated cache noise while preserving the product fix and bundle", () => {
    checkout(); writeFileSync(path.join(dir, "app.ts"), "fixed\n"); writeFileSync(path.join(dir, "cache/types.d.ts"), "old noise\n");
    git("add", "."); commit("model fix"); writeFileSync(path.join(dir, "cache/types.d.ts"), "gate regenerated\n");
    packageRound();
    expect(readFileSync(path.join(dir, "cache/types.d.ts"), "utf8")).toBe("base\n");
    expect(readFileSync(path.join(dir, "app.ts"), "utf8")).toBe("fixed\n");
    expect(git("diff", "origin/main", "--name-only")).toBe("app.ts");
    expect(git("bundle", "list-heads", ".factory-handoff/round.bundle")).toContain("refs/heads/factory/7-fix");
  });
  it("moves nothing for a description-only repair", () => {
    checkout(); const previous = git("rev-parse", "HEAD"); packageRound();
    expect(git("rev-parse", "factory/7-fix")).toBe(previous);
    expect(git("diff", "origin/main", "--name-only")).toBe("");
    // The marker is what lets the writer publish the body against the captured
    // head and start the review the missing push event would have started.
    expect(readFileSync(path.join(dir, ".factory-handoff/validated"), "utf8")).toBe("validated\n");
    expect(() => git("bundle", "list-heads", ".factory-handoff/round.bundle")).toThrow();
  });
  it("marks only a validated round for publication", () => {
    checkout(); packageRound("success", "failure");
    expect(() => readFileSync(path.join(dir, ".factory-handoff/validated"), "utf8")).toThrow();
  });
  it("does not mark a round whose credential-free Gate failed", () => {
    checkout(); packageRound("success", "success", "failure");
    expect(() => readFileSync(path.join(dir, ".factory-handoff/validated"), "utf8")).toThrow();
  });
  it("removes pre-existing validated and bundle control files before packaging", () => {
    checkout();
    writeFileSync(path.join(dir, ".factory-handoff/validated"), "validated\n");
    writeFileSync(path.join(dir, ".factory-handoff/round.bundle"), "planted\n");
    packageRound("success", "failure");
    expect(() => readFileSync(path.join(dir, ".factory-handoff/validated"), "utf8")).toThrow();
    expect(() => readFileSync(path.join(dir, ".factory-handoff/round.bundle"), "utf8")).toThrow();
    writeFileSync(path.join(dir, ".factory-handoff/validated"), "validated\n");
    writeFileSync(path.join(dir, ".factory-handoff/round.bundle"), "planted\n");
    packageRound("success", "success", "failure");
    expect(() => readFileSync(path.join(dir, ".factory-handoff/validated"), "utf8")).toThrow();
    expect(() => readFileSync(path.join(dir, ".factory-handoff/round.bundle"), "utf8")).toThrow();
  });
  it("clears a planted bundle even when the round made no commits", () => {
    checkout();
    writeFileSync(path.join(dir, ".factory-handoff/round.bundle"), "planted\n");
    packageRound();
    expect(readFileSync(path.join(dir, ".factory-handoff/validated"), "utf8")).toBe("validated\n");
    expect(() => readFileSync(path.join(dir, ".factory-handoff/round.bundle"), "utf8")).toThrow();
  });
  it("refuses to bundle a round that touches owner-protected paths", () => {
    checkout();
    mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(path.join(dir, ".github/workflows/evil.yml"), "name: evil\n");
    git("add", ".github/workflows/evil.yml"); commit("evil workflow");
    expect(() => packageRound()).toThrow();
    expect(() => readFileSync(path.join(dir, ".factory-handoff/round.bundle"), "utf8")).toThrow();
  });
  it.each(["workflow", "symlink"])("push job refuses a round that adds a protected %s", kind => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const publishRun = String(workflow.jobs.push.steps.find((s: { id?: string }) => s.id === "publish")?.run ?? "");
    const temp = mkdtempSync(path.join(tmpdir(), "factory-push-guard-"));
    const repo = path.join(temp, "repo");
    const remote = path.join(temp, "origin.git");
    try {
      mkdirSync(repo);
      const runGit = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: env(), encoding: "utf8" }).trim();
      runGit(temp, "init", "--bare", "origin.git");
      runGit(repo, "init", "--initial-branch=main");
      runGit(repo, "config", "user.name", "Fixture");
      runGit(repo, "config", "user.email", "fixture@example.test");
      writeFileSync(path.join(repo, "README.md"), "base\n");
      runGit(repo, "add", ".");
      runGit(repo, "commit", "-m", "base");
      const base = runGit(repo, "rev-parse", "HEAD");
      runGit(repo, "update-ref", "refs/remotes/origin/main", base);
      runGit(repo, "remote", "add", "origin", remote);
      runGit(repo, "push", "origin", "main");
      runGit(repo, "switch", "-qc", "factory/7-fix");
      if (kind === "workflow") {
        mkdirSync(path.join(repo, ".github/workflows"), { recursive: true });
        writeFileSync(path.join(repo, ".github/workflows/evil.yml"), "name: evil\n");
        runGit(repo, "add", ".github/workflows/evil.yml");
      } else {
        symlinkSync("/etc/passwd", path.join(repo, "evil-link"));
        runGit(repo, "add", "evil-link");
      }
      runGit(repo, "commit", "-m", "protected change");
      runGit(repo, "update-ref", "refs/remotes/origin/factory/7-fix", base);
      mkdirSync(path.join(repo, ".factory-handoff"));
      runGit(repo, "bundle", "create", path.join(repo, ".factory-handoff/round.bundle"), "refs/heads/factory/7-fix");
      runGit(repo, "switch", "main");
      writeFileSync(path.join(repo, ".factory-handoff/reply.md"), "reply\n");
      writeFileSync(path.join(repo, ".factory-handoff/validated"), "validated\n");
      symlinkSync(path.join(root, ".factory-runtime"), path.join(repo, ".factory-runtime"));
      const bin = path.join(temp, "bin");
      mkdirSync(bin);
      writeFileSync(path.join(bin, "node"), `#!/bin/sh
case "$1" in *repair-state.ts) exit 0 ;; esac
exec ${JSON.stringify(process.execPath)} "$@"
`, { mode: 0o755 });
      writeFileSync(path.join(bin, "gh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const result = spawnSync("/bin/bash", ["-euc", publishRun], {
        cwd: repo, encoding: "utf8",
        env: {
          ...env(), PATH: `${bin}:${env().PATH}`, PR: "7", BRANCH: "factory/7-fix",
          HANDOFF_DIR: ".factory-handoff", ROUND_RESULT: "success", REPAIR_STATE: "{}",
          GH_TOKEN: "fixture", GITHUB_REPOSITORY: "owner/repo", GITHUB_OUTPUT: path.join(temp, "out"),
          FACTORY_READY_LABEL: "", FACTORY_BLOCKED_LABEL: "", FACTORY_ATTEMPTS_PER_TASK: "",
        },
      });
      expect(result.status, "protected paths are refused before push").not.toBe(0);
      expect(result.stderr).toContain("Owner publication required");
      expect(runGit(remote, "for-each-ref")).not.toContain("refs/heads/factory/7-fix");
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
  it.each(["success", "failure", "cancelled", "skipped"])("retains the actual agent outcome %s for trusted block reporting", outcome => {
    checkout(); packageRound(outcome);
    expect(readFileSync(path.join(dir, ".factory-handoff/agent-outcome"), "utf8")).toBe(`${outcome}\n`);
  });
  it.each([null, "cache/file", ["../app.ts"], ["/tmp/file"], [".git/config"], ["a\\b"], ["x\ny"]])("rejects unsafe configuration %j before invoking Git", paths => {
    const run = vi.fn(); expect(() => cleanGenerated(paths, "origin/main", run)).toThrow(); expect(run).not.toHaveBeenCalled();
  });
  it("no-ops for an empty generated-path list without invoking Git", () => {
    const run = vi.fn(); expect(() => cleanGenerated([], "origin/main", run)).not.toThrow(); expect(run).not.toHaveBeenCalled();
  });
  it("refuses a repair body that adds a closing reference the previous body lacked", () => {
    const bare = "## Summary\nSlice\n## Evidence\nOutput\n## Merge Danger\nTwo-way\n";
    writeFileSync(path.join(dir, "pr-body.md"), body());
    const run = vi.fn((_command: string, _args: string[]) => JSON.stringify({ body: bare, headRefOid: target.head }));
    expect(() => repairBody(dir, target, run, true)).toThrow();
    expect(run).toHaveBeenCalledTimes(1);
  });
  it("requires tracked base files and rejects symlinks", () => {
    checkout(); const run = (_command: string, args: string[]) => git(...args);
    expect(() => cleanGenerated(["missing.ts"], "origin/main", run)).toThrow("tracked");
    symlinkSync("app.ts", path.join(dir, "link")); git("add", "link"); commit("link");
    expect(() => cleanGenerated(["link"], "HEAD", run)).toThrow("regular");
  });
  it("validates descriptions and preserves closing references before a head-bound metadata write", () => {
    writeFileSync(path.join(dir, "pr-body.md"), body());
    const run = vi.fn((_command: string, _args: string[]) => JSON.stringify({ body: body(), headRefOid: target.head }));
    repairBody(dir, target, run, false); expect(run).toHaveBeenCalledTimes(1);
    run.mockClear(); repairBody(dir, target, run, true);
    expect(run.mock.calls[1][0]).toBe("gh");
    expect(run.mock.calls[1][1]).toEqual(["pr", "edit", "11", "--repo", target.repository, "--body-file", path.join(dir, "pr-body.md")]);
    for (const invalid of [body(8), "Closes #7", "", body().replace("Evidence", "Guesswork")]) {
      writeFileSync(path.join(dir, "pr-body.md"), invalid); run.mockClear();
      expect(() => repairBody(dir, target, run, true)).toThrow(); expect(run).toHaveBeenCalledTimes(1);
    }
  });
  it("publishes a body that closes nothing and applies the no-issue label itself", () => {
    const bare = "## Summary\nSlice of a larger Issue\n## Evidence\nRegression output\n## Merge Danger\nTwo-way\n";
    writeFileSync(path.join(dir, "pr-body.md"), bare);
    const run = vi.fn((_command: string, _args: string[]) => JSON.stringify({ body: bare, headRefOid: target.head }));
    repairBody(dir, target, run, false); expect(run).toHaveBeenCalledTimes(1);
    run.mockClear(); repairBody(dir, target, run, true);
    expect(run.mock.calls[1][1]).toContain("--body-file");
    expect(run.mock.calls[2][1]).toEqual(["pr", "edit", "11", "--repo", target.repository, "--add-label", "no-issue"]);
    // Dropping an existing closing reference still fails: nothing may be hidden.
    const run2 = vi.fn((_command: string, _args: string[]) => JSON.stringify({ body: body(), headRefOid: target.head }));
    expect(() => repairBody(dir, target, run2, true)).toThrow();
  });
  it("preserves cross-repo closing references and normalises only same-repo qualification", () => {
    const sections = "## Summary\nSlice\n## Evidence\nOutput\n## Merge Danger\nTwo-way\n";
    const ownQualified = `${sections}Closes ${target.repository}#7\n`;
    const bare = `${sections}Closes #7\n`;
    writeFileSync(path.join(dir, "pr-body.md"), bare);
    const crossRepo = (_command: string, _args: string[]) =>
      JSON.stringify({ body: `${sections}Closes other/repo#7\n`, headRefOid: target.head });
    expect(() => repairBody(dir, target, crossRepo, true),
      "dropping a cross-repo closing reference must throw").toThrow();
    writeFileSync(path.join(dir, "pr-body.md"), `${sections}Closes other/repo#7\n`);
    expect(() => repairBody(dir, target, crossRepo, true)).not.toThrow();
    writeFileSync(path.join(dir, "pr-body.md"), ownQualified);
    const bareBody = (_command: string, _args: string[]) => JSON.stringify({ body: bare, headRefOid: target.head });
    expect(() => repairBody(dir, target, bareBody, true),
      "same-repo qualified #N normalises to bare #N").not.toThrow();
    writeFileSync(path.join(dir, "pr-body.md"), bare);
    expect(() => repairBody(dir, target, bareBody, true)).not.toThrow();
  });

  it("normalises same-repo closing references case-insensitively for a mixed-case repository", () => {
    const mixedTarget = { ...target, repository: "Other-Owner/Consumer" };
    const sections = "## Summary\nSlice\n## Evidence\nOutput\n## Merge Danger\nTwo-way\n";
    const bare = `${sections}Closes #7\n`;
    const bareBody = (_command: string, _args: string[]) => JSON.stringify({ body: bare, headRefOid: target.head });
    for (const [previous, label] of [
      [`${sections}Closes Other-Owner/Consumer#7\n`, "mixed-case qualified ref"],
      [`${sections}Closes other-owner/consumer#7\n`, "lowercased qualified ref"],
      [`${sections}Closes OTHER-OWNER/CONSUMER#7\n`, "uppercased qualified ref"],
    ] as const) {
      writeFileSync(path.join(dir, "pr-body.md"), bare);
      const previousRun = (_command: string, _args: string[]) => JSON.stringify({ body: previous, headRefOid: target.head });
      expect(() => repairBody(dir, mixedTarget, previousRun, true), `${label} normalises to #7`).not.toThrow();
      writeFileSync(path.join(dir, "pr-body.md"), previous);
      expect(() => repairBody(dir, mixedTarget, bareBody, true), `${label} equals bare #7`).not.toThrow();
    }
  });
  const parkCase = (options: {
    labels?: string[]; failView?: boolean; viewFailures?: number; hangView?: boolean; failList?: boolean; failEditOnce?: boolean; listFailures?: number; failCreateOnceLanded?: boolean;
    failWaiting?: boolean; failComment?: boolean; failCreateAlways?: boolean; failEditAlways?: boolean; expectFailure?: boolean;
    hangComment?: boolean; hangCreate?: boolean; hangOwner?: boolean; hangWaiting?: boolean; emptyOwner?: boolean; title?: string; listLagAfterCreate?: number; failFirstRelistAfterCreate?: boolean; initialLagLists?: number; emptyCreate?: boolean; createOutput?: string;
    existingBlocker?: number; readyLabel?: string; blockedLabel?: string; failOwner?: boolean;
    blockerContent?: string | null; genericKind?: string; attemptFails?: boolean; omitReply?: boolean;
  }) => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const step = workflow.jobs.push.steps.find((current: { run?: string }) => current.run?.includes("round-publication.ts publish-body"));
    expect(step.env.FACTORY_READY_LABEL).toBe("${{ vars.FACTORY_READY_LABEL }}");
    expect(step.env.FACTORY_BLOCKED_LABEL).toBe("${{ vars.FACTORY_BLOCKED_LABEL }}");
    expect(step.env.FACTORY_OWNER).toBeUndefined();
    // The inline node snippets keep their exact imports and argument order:
    // the fakes below dispatch on behaviour, these pins catch swapped
    // blockKind arguments or a broken import path the fakes would hide.
    expect(step.run).toContain('import {loadConfig} from "./scripts/factory/config.mjs"; process.stdout.write(loadConfig().owner)');
    expect(step.run.split('import {loadConfig} from "./scripts/factory/config.mjs"').length - 1, "both inline config imports kept").toBe(2);
    expect(step.run).toContain('import {waitingOnHumanLabels} from "./scripts/factory/admission.ts"');
    expect(step.run).toContain("waitingOnHumanLabels()");
    expect(step.run).toContain('import {readFileSync} from "node:fs";');
    expect(step.run).toContain('import {blockKind} from "./scripts/factory/block-report.ts";');
    expect(step.run).toContain('import {readFileSync, writeFileSync} from "node:fs";');
    expect(step.run).toContain('import {blockKind, blockNotice} from "./scripts/factory/block-report.ts";');
    expect(step.run).toContain('blockKind(read("status"), read("agent-outcome"), read("owner-question.json"))');
    expect(step.run).toContain('console.log(blockKind(read("status"), read("agent-outcome"), read("owner-question.json")))');
    expect(step.run).toContain("for (const label of waitingOnHumanLabels()) console.log(label);");
    expect(step.run).toContain('blockNotice(blockKind(read("status"), read("agent-outcome"), question), loadConfig().owner, question, process.env.BLOCK_FACTS)');
    const start = step.run.indexOf('if [ "$ROUND_RESULT" != "success" ]; then');
    const end = step.run.indexOf('if [ ! -f "$HANDOFF_DIR/reply.md" ]', start);
    expect(start).not.toBe(-1);
    expect(end).toBeGreaterThan(start);
    const park = step.run.slice(start, end);

    const caseDir = mkdtempSync(path.join(tmpdir(), "factory-park-"));
    try {
      const bin = path.join(caseDir, "bin");
      mkdirSync(bin);
      mkdirSync(path.join(caseDir, ".factory-handoff"));
      if (options.blockerContent !== null) {
        writeFileSync(path.join(caseDir, ".factory-handoff/blocker.md"), options.blockerContent ?? `${options.title ?? "Fix the E2E test"}\nDetails\n`);
      }
      if (!options.omitReply) writeFileSync(path.join(caseDir, ".factory-handoff/reply.md"), "ROUND-REPLY-SENTINEL\n");
      const calls = path.join(caseDir, "calls.jsonl");
      const viewCount = path.join(caseDir, "views.count");
      writeFileSync(path.join(bin, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const fixture = JSON.parse(process.env.PARK_FIXTURE);
const args = process.argv.slice(2);
fs.appendFileSync(process.env.PARK_CALLS, JSON.stringify(args) + "\\n");
if (args[0] === "issue" && args[1] === "list") {
  if (fixture.failList) { process.stderr.write("list lookup failed\\n"); process.exit(1); }
  let initialLists = 0;
  try { initialLists = Number(fs.readFileSync(process.env.PARK_INITIAL_LISTS, "utf8")); } catch {}
  initialLists += 1;
  fs.writeFileSync(process.env.PARK_INITIAL_LISTS, String(initialLists));
  if (initialLists <= fixture.initialLagLists) { console.log(""); process.exit(0); }
  let failedLists = 0;
  try { failedLists = Number(fs.readFileSync(process.env.PARK_LISTS, "utf8")); } catch {}
  if (failedLists < fixture.listFailures) {
    fs.writeFileSync(process.env.PARK_LISTS, String(failedLists + 1));
    process.stderr.write("list lookup failed\\n");
    process.exit(1);
  }
  const landed = fs.existsSync(process.env.PARK_CREATED);
  if (landed && fixture.failFirstRelistAfterCreate && !fs.existsSync(process.env.PARK_RELIST_FAILED)) {
    fs.writeFileSync(process.env.PARK_RELIST_FAILED, "failed");
    process.stderr.write("re-list failed transiently\\n");
    process.exit(1);
  }
  if (landed) {
    let lists = 0;
    try { lists = Number(fs.readFileSync(process.env.PARK_LISTS_AFTER, "utf8")); } catch {}
    lists += 1;
    fs.writeFileSync(process.env.PARK_LISTS_AFTER, String(lists));
    console.log(lists > fixture.listLagAfterCreate ? "77" : "");
  } else {
    console.log(fixture.existingBlocker ? "77" : "");
  }
} else if (args[0] === "issue" && args[1] === "create") {
  if (fixture.hangCreate) setTimeout(() => {}, 5000);
  else if (fixture.failCreateAlways) { process.stderr.write("create failed\\n"); process.exit(1); }
  const body = fs.readFileSync(args[args.indexOf("--body-file") + 1], "utf8");
  fs.appendFileSync(process.env.PARK_CALLS, JSON.stringify({ created: body }) + "\\n");
  if (fixture.failCreateOnceLanded && !fs.existsSync(process.env.PARK_CREATED)) {
    fs.writeFileSync(process.env.PARK_CREATED, "landed");
    process.stderr.write("create timed out after landing\\n");
    process.exit(1);
  }
  console.log(fixture.emptyCreate ? "" : fixture.createOutput ?? "https://github.invalid/owner/repo/issues/77");
} else if (args[0] === "issue" && args[1] === "view") {
  if (fixture.hangView) setTimeout(() => {}, 5000);
  else {
    let failed = 0;
    try { failed = Number(fs.readFileSync(process.env.PARK_VIEWS, "utf8")); } catch {}
    if (failed < fixture.viewFailures) {
      fs.writeFileSync(process.env.PARK_VIEWS, String(failed + 1));
      process.stderr.write("label lookup failed\\n");
      process.exit(1);
    }
    for (const name of fixture.labels) console.log(name);
  }
} else if (args[0] === "pr" && args[1] === "view") {
  const expected = ["pr", "view", "11", "--repo", "owner/repo", "--json", "headRefOid,mergeable", "--jq", '"head " + .headRefOid[0:7] + ", mergeable=" + .mergeable'];
  if (process.env.RETRY_FAIL_VIEW || process.env.PARK_FAIL_VIEW || JSON.stringify(args) !== JSON.stringify(expected)) process.exit(1);
  console.log("head abc1234, mergeable=true");
} else if (args[0] === "pr" && args[1] === "comment") {
  if (fixture.hangComment) setTimeout(() => {}, 5000);
  else if (fixture.failComment) { process.stderr.write("comment failed\\n"); process.exit(1); }
  else {
    const body = fs.readFileSync(args[args.indexOf("--body-file") + 1], "utf8");
    fs.appendFileSync(process.env.PARK_CALLS, JSON.stringify({ comment: body }) + "\\n");
  }
} else if (args[0] === "pr" && args[1] === "edit") {
  if (fixture.failEditAlways) { process.stderr.write("edit failed\\n"); process.exit(1); }
  if (fixture.failEditOnce) {
    let tried = 0;
    try { tried = Number(fs.readFileSync(process.env.PARK_EDITS, "utf8")); } catch {}
    fs.writeFileSync(process.env.PARK_EDITS, String(tried + 1));
    if (tried === 0) { process.stderr.write("edit failed\\n"); process.exit(1); }
  }
} else {
  throw new Error("Unexpected gh call: " + args.join(" "));
}
`, { mode: 0o755 });
      writeFileSync(path.join(bin, "node"), `#!${process.execPath}
(async () => {
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.PARK_CALLS, JSON.stringify({ node: args }) + "\\n");
const code = args.join(" ");
if (code.includes("waitingOnHumanLabels")) {
  if (process.env.PARK_WAITING_HANG) setTimeout(() => {}, 5000);
  else if (process.env.PARK_WAITING_FAIL) { process.stderr.write("waiting import failed\\n"); process.exit(1); }
  else {
    const { waitingOnHumanLabels } = await import(process.env.PARK_ADMISSION);
    for (const label of waitingOnHumanLabels()) console.log(label);
  }
} else if (args.some(arg => arg.endsWith("attempt.ts"))) process.exit(process.env.PARK_ATTEMPT_FAILS ? 1 : 0);
if (code.includes("writeFileSync") && code.includes("blockKind")) {
  fs.writeFileSync(path.join(process.env.HANDOFF_DIR, "decision.md"), "<!-- factory:block:" + (process.env.PARK_GENERIC_KIND || "technical") + " -->\\nblocked " + (process.env.BLOCK_FACTS || "") + "\\n");
} else if (code.includes("blockKind")) {
  process.stdout.write(process.env.PARK_GENERIC_KIND || "technical");
} else if (code.includes("loadConfig().owner")) {
  if (process.env.PARK_OWNER_HANG) setTimeout(() => {}, 5000);
  else if (process.env.PARK_OWNER_FAIL) process.exit(1);
  else if (process.env.PARK_OWNER_EMPTY) process.stdout.write("");
  else process.stdout.write("Cabeda");
} else {
  process.stdout.write("Cabeda");
}
})();
`, { mode: 0o755 });
      writeFileSync(path.join(bin, "sleep"), `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(process.env.PARK_CALLS, JSON.stringify({ sleep: process.argv.slice(2) }) + "\\n");
`, { mode: 0o755 });
      writeFileSync(path.join(bin, "timeout"), `#!${process.execPath}
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.PARK_CALLS, JSON.stringify({ timeout: args }) + "\\n");
const [duration, command, ...rest] = args;
const parsed = duration.endsWith("s") ? Number(duration.slice(0, -1)) * 1000 : Number(duration) * 1000;
const match = process.env.PARK_TIMEOUT_MATCH ?? "";
const ms = process.env.PARK_TIMEOUT_FORCE_MS && (!match || args.join(" ").includes(match)) ? Number(process.env.PARK_TIMEOUT_FORCE_MS) : parsed;
const child = spawn(command, rest, { stdio: "inherit" });
const timer = setTimeout(() => child.kill("SIGKILL"), ms);
child.on("exit", (code, signal) => { clearTimeout(timer); process.exit(code ?? (signal ? 124 : 1)); });
`, { mode: 0o755 });
      let output = "";
      let execError: unknown;
      try {
        output = execFileSync("bash", ["-euc", `set -o pipefail\n${park}`], {
          cwd: caseDir, encoding: "utf8", stdio: "pipe", timeout: 120_000, killSignal: "SIGKILL",
          env: {
            ...env(),
            PATH: `${bin}:${env().PATH}`,
            GH_TOKEN: "fixture", GITHUB_REPOSITORY: "owner/repo", GITHUB_REPOSITORY_OWNER: "Cabeda", PR: "11",
            HANDOFF_DIR: ".factory-handoff", GITHUB_SERVER_URL: "https://github.com", GITHUB_RUN_ID: "1",
            ROUND_RESULT: "failure",
            PARK_CALLS: calls, PARK_VIEWS: viewCount, PARK_EDITS: path.join(caseDir, "edits.count"),
            PARK_LISTS: path.join(caseDir, "lists.count"), PARK_CREATED: path.join(caseDir, "created.landed"), PARK_LISTS_AFTER: path.join(caseDir, "lists-after.count"), PARK_RELIST_FAILED: path.join(caseDir, "relist-failed.marker"), PARK_INITIAL_LISTS: path.join(caseDir, "initial-lists.count"),
            PARK_GENERIC_KIND: options.genericKind ?? "technical",
            ...(options.attemptFails ? { PARK_ATTEMPT_FAILS: "1" } : {}),
            ...(options.hangView || options.hangComment || options.hangCreate || options.hangOwner || options.hangWaiting ? { PARK_TIMEOUT_FORCE_MS: "100" } : {}),
            ...(options.hangOwner ? { PARK_TIMEOUT_MATCH: "loadConfig().owner" }
              : options.hangWaiting ? { PARK_TIMEOUT_MATCH: "waitingOnHumanLabels" }
              : options.hangView ? { PARK_TIMEOUT_MATCH: "issue view" }
              : options.hangComment ? { PARK_TIMEOUT_MATCH: "pr comment" }
              : options.hangCreate ? { PARK_TIMEOUT_MATCH: "issue create" } : {}),
            PARK_FIXTURE: JSON.stringify({
              labels: options.labels ?? [],
              viewFailures: options.viewFailures ?? (options.failView ? 3 : 0),
              hangView: options.hangView ?? false,
              failList: options.failList ?? false,
              failComment: options.failComment ?? false,
              failCreateAlways: options.failCreateAlways ?? false,
              failEditAlways: options.failEditAlways ?? false,
              failEditOnce: options.failEditOnce ?? false,
              listFailures: options.listFailures ?? 0,
              failCreateOnceLanded: options.failCreateOnceLanded ?? false,
              listLagAfterCreate: options.listLagAfterCreate ?? 0,
              failFirstRelistAfterCreate: options.failFirstRelistAfterCreate ?? false,
              initialLagLists: options.initialLagLists ?? 0,
              emptyCreate: options.emptyCreate ?? false,
              createOutput: options.createOutput ?? null,
              hangComment: options.hangComment ?? false,
              hangCreate: options.hangCreate ?? false,
              existingBlocker: options.existingBlocker ?? null,
            }),
            FACTORY_READY_LABEL: options.readyLabel ?? "",
            FACTORY_BLOCKED_LABEL: options.blockedLabel ?? "",
            PARK_ADMISSION: path.join(root, "scripts/factory/admission.ts"),
            ...(options.failWaiting ? { PARK_WAITING_FAIL: "1" } : {}),
            ...(options.hangWaiting ? { PARK_WAITING_HANG: "1" } : {}),
            ...(options.failOwner ? { PARK_OWNER_FAIL: "1" } : {}),
            ...(options.hangOwner ? { PARK_OWNER_HANG: "1" } : {}),
            ...(options.emptyOwner ? { PARK_OWNER_EMPTY: "1" } : {}),
          },
        });
      } catch (error) {
        execError = error;
        const failed = error as { stdout?: unknown; stderr?: unknown };
        output = `${typeof failed.stdout === "string" ? failed.stdout : ""}\n${typeof failed.stderr === "string" ? failed.stderr : ""}`;
      }
      const text = readFileSync(calls, "utf8");
      const entries = (text.trim() ? text.trim().split("\n") : []).map(line => JSON.parse(line) as string[] | { comment?: string; created?: string; sleep?: string[]; timeout?: string[]; node?: string[] });
      const comments = entries.filter((entry): entry is { comment: string } => !Array.isArray(entry) && entry.comment !== undefined);
      const edits = entries.filter((entry): entry is string[] => Array.isArray(entry) && entry[0] === "pr" && entry[1] === "edit");
      const commentAt = entries.findIndex(entry => !Array.isArray(entry) && entry.comment !== undefined);
      const editAt = entries.findIndex(entry => Array.isArray(entry) && entry[0] === "pr" && entry[1] === "edit");
      const edit = entries[editAt] as string[] | undefined;
      if (execError && !options.failList && !options.expectFailure) throw execError;
      if (!execError) {
        // The park branch must exit before the generic failure handler: exactly
        // one park comment and one label edit, never a second hold notice.
        expect(comments).toHaveLength(1);
        if (options.blockerContent === undefined || (options.blockerContent !== null && /\S/.test(options.blockerContent))) expect(edits, output).toHaveLength(options.failEditOnce ? 2 : 1);
      }
      return {
        failed: Boolean(execError),
        comment: comments[0]?.comment ?? "",
        comments: comments.map(entry => entry.comment),
        edits: edits.length,
        labels: edit ? edit.flatMap((arg, index) => edit[index - 1] === "--add-label" ? [arg] : []) : [],
        order: [commentAt, editAt],
        created: entries.find(entry => !Array.isArray(entry) && entry.created !== undefined),
        calls: entries.filter(Array.isArray) as string[][],
        nodeCalls: entries.flatMap(entry => !Array.isArray(entry) && entry.node !== undefined ? [entry.node] : []),
        sleeps: entries.flatMap(entry => !Array.isArray(entry) && entry.sleep !== undefined ? [entry.sleep] : []),
        timeouts: entries.flatMap(entry => !Array.isArray(entry) && entry.timeout !== undefined ? [entry.timeout] : []),
        sequence: entries.flatMap(entry => Array.isArray(entry) ? [[entry[0], entry[1]]] : entry.sleep !== undefined ? [["sleep", ...entry.sleep]] : []),
        output,
      };
    } finally {
      rmSync(caseDir, { recursive: true, force: true });
    }
  };

  it("parks a pickable blocker with the park hold only and no owner escalation", () => {
    const slug = createHash("sha256").update("Fix the E2E test").digest("hex").slice(0, 12);
    const result = parkCase({ labels: ["ready-for-agent"] });
    expect(result.comment).toContain("<!-- factory:blocked-by:#77 -->");
    expect(result.comment).toContain("**Queued for the factory.**");
    expect(result.comment).toContain("already carries `ready-for-agent`");
    expect(result.comment).not.toContain("@Cabeda");
    expect(result.comment).not.toContain("no owner action needed");
    expect(result.labels).toEqual(["factory:blocked"]);
    expect(result.order[0]).toBeGreaterThanOrEqual(0);
    expect(result.order[0]).toBeLessThan(result.order[1]);
    expect((result.created as { created: string }).created).toBe(`Fix the E2E test\nDetails\n\n<!-- factory:blocker:${slug} -->\n`);
    expect(result.comment.split("ROUND-REPLY-SENTINEL")).toHaveLength(2);
    expect(result.comments).toHaveLength(1);
    expect(result.edits).toBe(1);
    const list = result.calls.find(call => call[0] === "issue" && call[1] === "list");
    expect(list).toEqual(["issue", "list", "--repo", "owner/repo", "--state", "open", "--search", `factory:blocker:${slug}`, "--json", "number", "--jq", ".[0].number // \"\""]);
    expect(result.calls.find(call => call[0] === "issue" && call[1] === "create")).toContain("Fix the E2E test");
    const view = result.calls.find(call => call[0] === "issue" && call[1] === "view");
    expect(view).toEqual(["issue", "view", "77", "--repo", "owner/repo", "--json", "labels", "--jq", ".labels[].name"]);
    expect(result.calls).toContainEqual(["pr", "comment", "11", "--repo", "owner/repo", "--body-file", ".factory-handoff/decision.md"]);
    expect(result.calls).toContainEqual(["pr", "edit", "11", "--repo", "owner/repo", "--add-label", "factory:blocked"]);
    expect(result.calls.filter(call => call[0] === "issue" && call[1] === "view")).toHaveLength(1);
    expect(result.calls.filter(call => call[0] === "issue" && call[1] === "list")).toHaveLength(3);
    expect(result.sleeps).toEqual([["2"], ["4"]]);
    expect(result.timeouts.length).toBeGreaterThan(0);
    expect(result.timeouts.every(timeout => timeout[0] === "30s")).toBe(true);
    for (const verb of [["issue", "list"], ["issue", "create"], ["issue", "view"], ["pr", "comment"], ["pr", "edit"]]) {
      expect(result.timeouts.some(timeout => timeout[2] === verb[0] && timeout[3] === verb[1]), `timeout wraps ${verb.join(" ")}`).toBe(true);
    }
  });

  it("escalates an unlabelled blocker to the owner and adds needs-human", () => {
    const result = parkCase({ labels: [] });
    expect(result.comment).toContain("@Cabeda #77 is not in the ready queue");
    expect(result.comment).toContain("only you can label it `ready-for-agent`");
    expect(result.labels).toEqual(["factory:blocked", "needs-human"]);
    expect(result.calls).toContainEqual(["pr", "comment", "11", "--repo", "owner/repo", "--body-file", ".factory-handoff/decision.md"]);
    expect(result.calls).toContainEqual(["pr", "edit", "11", "--repo", "owner/repo", "--add-label", "factory:blocked", "--add-label", "needs-human"]);
    expect(result.order[0]).toBeLessThan(result.order[1]);
  });

  // Hard-coded expectation: removing a label from production must fail here,
  // not shrink the case population derived from the production export.
  const EXPECTED_WAITING = ["needs-human", "ready-for-human", "wayfinder:grilling", "factory:blocked"];
  it("production waiting set equals the expected set", () => {
    expect(waitingOnHumanLabels()).toEqual(EXPECTED_WAITING);
  });
  it.each(EXPECTED_WAITING)(
    "escalates a blocker offered with the waiting label %s (admission skips it)", held => {
      const result = parkCase({ labels: ["ready-for-agent", held] });
      expect(result.comment).toContain(`@Cabeda #77 is waiting on a human (${held})`);
      expect(result.comment).not.toContain("Queued for the factory");
      expect(result.labels).toEqual(["factory:blocked", "needs-human"]);
    },
  );

  it("escalates when the blocker labels cannot be read, a custom label applies, or owner lookup fails", { timeout: 180_000 }, () => {
    const unreadable = parkCase({ failView: true });
    expect(unreadable.comment).toContain("@Cabeda #77's labels could not be read after 3 attempts");
    expect(unreadable.comment).not.toContain("is not in the ready queue");
    expect(unreadable.comment).not.toContain("Queued for the factory");
    expect(unreadable.output).toContain("::warning title=Blocker labels unreadable::");
    expect(unreadable.labels).toEqual(["factory:blocked", "needs-human"]);
    expect(unreadable.calls.filter(call => call[0] === "issue" && call[1] === "view")).toHaveLength(3);
    expect(unreadable.sleeps).toEqual([["2"], ["4"], ["2"], ["4"]]);

    expect(unreadable.timeouts.filter(timeout => timeout[2] === "issue" && timeout[3] === "view")).toHaveLength(3);
    expect(unreadable.timeouts.filter(timeout => timeout[2] === "issue" && timeout[3] === "view").every(timeout => timeout[0] === "30s")).toBe(true);

    const recovered = parkCase({ labels: ["ready-for-agent"], viewFailures: 1 });
    expect(recovered.comment).toContain("**Queued for the factory.**");
    expect(recovered.output).not.toContain("::warning");
    expect(recovered.labels).toEqual(["factory:blocked"]);
    expect(recovered.calls.filter(call => call[0] === "issue" && call[1] === "view")).toHaveLength(2);
    expect(recovered.sleeps).toEqual([["2"], ["4"], ["2"]]);

    const hung = parkCase({ labels: ["ready-for-agent"], hangView: true });
    expect(hung.comment).toContain("labels could not be read after 3 attempts");
    expect(hung.timeouts.filter(timeout => timeout[2] === "issue" && timeout[3] === "view")).toHaveLength(3);
    expect(hung.labels).toEqual(["factory:blocked", "needs-human"]);

    const customReady = parkCase({ labels: ["custom-ready"], readyLabel: "custom-ready" });
    expect(customReady.comment).toContain("already carries `custom-ready`");
    expect(customReady.labels).toEqual(["factory:blocked"]);
    const wrongReady = parkCase({ labels: ["ready-for-agent"], readyLabel: "custom-ready" });
    expect(wrongReady.comment).toContain("only you can label it `custom-ready`");
    expect(wrongReady.labels).toEqual(["factory:blocked", "needs-human"]);

    const customBlocked = parkCase({ labels: ["ready-for-agent", "custom:blocked"], blockedLabel: "custom:blocked" });
    expect(customBlocked.comment).toContain("waiting on a human (custom:blocked)");
    expect(customBlocked.labels).toEqual(["custom:blocked", "needs-human"]);

    const noOwner = parkCase({ labels: [], failOwner: true });
    expect(noOwner.comment).toContain("@Cabeda #77 is not in the ready queue");
    expect(noOwner.output).toContain("::warning title=Owner lookup failed::");
    expect(noOwner.labels).toEqual(["factory:blocked", "needs-human"]);

    const waitingDown = parkCase({ labels: ["ready-for-agent"], failWaiting: true });
    expect(waitingDown.comment).toContain("waiting labels could not be derived");
    expect(waitingDown.comment).not.toContain("Queued for the factory");
    expect(waitingDown.output).toContain("::warning title=Waiting labels unavailable::");
    expect(waitingDown.labels).toEqual(["factory:blocked", "needs-human"]);
  });

  it("aborts visibly on comment, create, and edit failures without a false park", { timeout: 180_000 }, () => {
    const commentDown = parkCase({ labels: [], failComment: true, expectFailure: true });
    expect(commentDown.failed).toBe(true);
    expect(commentDown.comments).toEqual([]);
    expect(commentDown.edits).toBe(0);
    expect(commentDown.calls.filter(call => call[0] === "pr" && call[1] === "comment")).toHaveLength(1);

    const createDown = parkCase({ labels: ["ready-for-agent"], failCreateAlways: true, expectFailure: true });
    expect(createDown.failed).toBe(true);
    expect(createDown.calls.filter(call => call[0] === "issue" && call[1] === "create")).toHaveLength(1);
    expect(createDown.sleeps).toEqual([["2"], ["4"], ["2"], ["4"], ["6"]]);
    expect(createDown.timeouts.filter(timeout => timeout[2] === "issue" && timeout[3] === "list")).toHaveLength(6);
    const afterCreate = createDown.sequence.slice(createDown.sequence.findIndex(step => step[0] === "issue" && step[1] === "create") + 1);
    expect(afterCreate).toEqual([["sleep", "2"], ["issue", "list"], ["sleep", "4"], ["issue", "list"], ["sleep", "6"], ["issue", "list"]]);
    expect(createDown.comments).toEqual([]);
    expect(createDown.edits).toBe(0);
    expect(createDown.output).toContain("::error title=Blocker create failed::");

    const escalatedRetry = parkCase({ labels: [], failEditOnce: true });
    expect(escalatedRetry.failed).toBe(false);
    expect(escalatedRetry.edits).toBe(2);
    expect(escalatedRetry.labels).toEqual(["factory:blocked", "needs-human"]);
    for (const call of escalatedRetry.calls.filter(call => call[0] === "pr" && call[1] === "edit")) {
      expect(call).toEqual(["pr", "edit", "11", "--repo", "owner/repo", "--add-label", "factory:blocked", "--add-label", "needs-human"]);
    }
    expect(escalatedRetry.timeouts.filter(timeout => timeout[0] === "30s" && timeout[2] === "pr" && timeout[3] === "edit")).toHaveLength(2);

    const editDown = parkCase({ labels: [], failEditAlways: true, expectFailure: true });
    expect(editDown.failed).toBe(true);
    expect(editDown.comments).toHaveLength(1);
    expect(editDown.edits).toBe(2);

    const queuedRetry = parkCase({ labels: ["ready-for-agent"], failEditOnce: true });
    expect(queuedRetry.failed).toBe(false);
    expect(queuedRetry.edits).toBe(2);
    expect(queuedRetry.labels).toEqual(["factory:blocked"]);
    for (const call of queuedRetry.calls.filter(call => call[0] === "pr" && call[1] === "edit")) {
      expect(call).toEqual(["pr", "edit", "11", "--repo", "owner/repo", "--add-label", "factory:blocked"]);
    }
    expect(queuedRetry.timeouts.filter(timeout => timeout[0] === "30s" && timeout[2] === "pr" && timeout[3] === "edit")).toHaveLength(2);

    const emptyCreate = parkCase({ labels: ["ready-for-agent"], emptyCreate: true, expectFailure: true });
    expect(emptyCreate.failed).toBe(true);
    expect(emptyCreate.comments).toEqual([]);
    expect(emptyCreate.edits).toBe(0);
    expect(emptyCreate.output).toContain("created blocker number could not be read");

    // The number extraction anchors at end-of-output: a digit run earlier in
    // the URL must not win, and trailing garbage must refuse the park.
    const digitOwner = parkCase({ labels: ["ready-for-agent"], createOutput: "https://github.com/owner2/repo/issues/77" });
    expect(digitOwner.comment).toContain("factory:blocked-by:#77");
    const trailingGarbage = parkCase({ labels: ["ready-for-agent"], createOutput: "https://github.com/owner/repo/issues/77 trailing", expectFailure: true });
    expect(trailingGarbage.failed).toBe(true);
    expect(trailingGarbage.comments).toEqual([]);
    expect(trailingGarbage.edits).toBe(0);
    expect(trailingGarbage.output).toContain("created blocker number could not be read");

    const commentHang = parkCase({ labels: [], hangComment: true, expectFailure: true });
    expect(commentHang.failed).toBe(true);
    expect(commentHang.comments).toEqual([]);
    expect(commentHang.edits).toBe(0);
    expect(commentHang.timeouts.filter(timeout => timeout[2] === "pr" && timeout[3] === "comment")).toHaveLength(1);

    const createHang = parkCase({ labels: ["ready-for-agent"], hangCreate: true, expectFailure: true });
    expect(createHang.failed).toBe(true);
    expect(createHang.timeouts.filter(timeout => timeout[2] === "issue" && timeout[3] === "create")).toHaveLength(1);
    expect(createHang.comments).toEqual([]);
    expect(createHang.output).toContain("::error title=Blocker create failed::");

    const listRecovered = parkCase({ labels: ["ready-for-agent"], listFailures: 1 });
    expect(listRecovered.failed).toBe(false);
    expect(listRecovered.calls.filter(call => call[0] === "issue" && call[1] === "list")).toHaveLength(3);
    expect(listRecovered.sleeps).toEqual([["2"], ["4"]]);
    expect(listRecovered.labels).toEqual(["factory:blocked"]);

    const createLagged = parkCase({ labels: ["ready-for-agent"], failCreateOnceLanded: true, listLagAfterCreate: 1 });
    expect(createLagged.failed).toBe(false);
    expect(createLagged.calls.filter(call => call[0] === "issue" && call[1] === "create")).toHaveLength(1);
    expect(createLagged.calls.filter(call => call[0] === "issue" && call[1] === "list")).toHaveLength(5);
    expect(createLagged.comment).toContain("factory:blocked-by:#77");

    const paddedBlocked = parkCase({ labels: ["ready-for-agent", "custom:blocked"], blockedLabel: " custom:blocked " });
    expect(paddedBlocked.comment).toContain("waiting on a human (custom:blocked)");
    expect(paddedBlocked.labels).toEqual(["custom:blocked", "needs-human"]);

    const relistRecovered = parkCase({ labels: ["ready-for-agent"], failCreateOnceLanded: true, failFirstRelistAfterCreate: true });
    expect(relistRecovered.failed).toBe(false);
    expect(relistRecovered.calls.filter(call => call[0] === "issue" && call[1] === "create")).toHaveLength(1);
    expect(relistRecovered.comment).toContain("factory:blocked-by:#77");

    const paddedReady = parkCase({ labels: ["custom-ready"], readyLabel: " custom-ready " });
    expect(paddedReady.comment).toContain("Queued for the factory");
    expect(paddedReady.labels).toEqual(["factory:blocked"]);

    const whitespaceReady = parkCase({ labels: ["ready-for-agent"], readyLabel: "   " });
    expect(whitespaceReady.comment).toContain("Queued for the factory");
    expect(whitespaceReady.comment).toContain("already carries `ready-for-agent`");
    const whitespaceBlocked = parkCase({ labels: [], blockedLabel: "   " });
    expect(whitespaceBlocked.labels).toEqual(["factory:blocked", "needs-human"]);

    const createLanded = parkCase({ labels: ["ready-for-agent"], failCreateOnceLanded: true });
    expect(createLanded.failed).toBe(false);
    expect(createLanded.comment).toContain("factory:blocked-by:#77");
    expect(createLanded.calls.filter(call => call[0] === "issue" && call[1] === "create")).toHaveLength(1);
    const landedLists = createLanded.calls.filter(call => call[0] === "issue" && call[1] === "list");
    expect(landedLists).toHaveLength(4);
    const landedSlug = createHash("sha256").update("Fix the E2E test").digest("hex").slice(0, 12);
    for (const list of landedLists) {
      expect(list).toEqual(["issue", "list", "--repo", "owner/repo", "--state", "open", "--search", `factory:blocker:${landedSlug}`, "--json", "number", "--jq", ".[0].number // \"\""]);
    }

    const initialLag = parkCase({ labels: ["ready-for-agent"], existingBlocker: 77, initialLagLists: 2 });
    expect(initialLag.failed).toBe(false);
    expect(initialLag.calls.some(call => call[0] === "issue" && call[1] === "create")).toBe(false);
    expect(initialLag.calls.filter(call => call[0] === "issue" && call[1] === "list")).toHaveLength(3);
    expect(initialLag.sleeps).toEqual([["2"], ["4"]]);
    expect(initialLag.comment).toContain("factory:blocked-by:#77");

    const ownerHang = parkCase({ labels: [], hangOwner: true });
    expect(ownerHang.failed).toBe(false);
    expect(ownerHang.comment).toContain("@Cabeda #77 is not in the ready queue");
    expect(ownerHang.output).toContain("::warning title=Owner lookup failed::");
    expect(ownerHang.timeouts.some(timeout => timeout[1] === "node")).toBe(true);

    const ownerEmpty = parkCase({ labels: [], emptyOwner: true });
    expect(ownerEmpty.comment).toContain("@Cabeda #77 is not in the ready queue");
    expect(ownerEmpty.output).toContain("::warning title=Owner lookup empty::");

    const waitingHang = parkCase({ labels: ["ready-for-agent"], hangWaiting: true });
    expect(waitingHang.timeouts.some(timeout => timeout[0] === "30s" && timeout[1] === "node" && timeout.some(arg => arg.includes("waitingOnHumanLabels")))).toBe(true);
    expect(waitingHang.comment).toContain("waiting labels could not be derived");
    expect(waitingHang.labels).toEqual(["factory:blocked", "needs-human"]);

    const superstringReady = parkCase({ labels: ["ready-for-agent-2"] });
    expect(superstringReady.comment).toContain("is not in the ready queue");
    expect(superstringReady.labels).toEqual(["factory:blocked", "needs-human"]);
    const superstringHeld = parkCase({ labels: ["ready-for-agent", "needs-human-2"] });
    expect(superstringHeld.comment).toContain("Queued for the factory");
    expect(superstringHeld.labels).toEqual(["factory:blocked"]);
  });

  it("reuses an open blocker Issue without filing a duplicate", () => {
    const slug = createHash("sha256").update("Fix the E2E test").digest("hex").slice(0, 12);
    const result = parkCase({ labels: ["ready-for-agent"], existingBlocker: 77 });
    expect(result.calls.some(call => call[0] === "issue" && call[1] === "create")).toBe(false);
    const list = result.calls.find(call => call[0] === "issue" && call[1] === "list");
    expect(list).toEqual(["issue", "list", "--repo", "owner/repo", "--state", "open", "--search", `factory:blocker:${slug}`, "--json", "number", "--jq", ".[0].number // \"\""]);
    expect(result.comment).toContain("#77");
    expect(result.labels).toEqual(["factory:blocked"]);
  });

  it("refuses to file a blocker when the lookup itself fails", () => {
    const result = parkCase({ labels: ["ready-for-agent"], failList: true });
    expect(result.failed).toBe(true);
    expect(result.comments).toEqual([]);
    expect(result.edits).toBe(0);
    expect(result.calls.some(call => call[0] === "issue" && call[1] === "create")).toBe(false);
    expect(result.calls.filter(call => call[0] === "issue" && call[1] === "list")).toHaveLength(3);
    expect(result.sleeps).toEqual([["2"], ["2"]]);
    expect(result.output).toContain("::error title=Blocker lookup failed::");
    expect(result.output).toContain("list lookup failed");
  });

  it("falls through to generic handling when blocker.md is missing or empty", { timeout: 180_000 }, () => {
    for (const blockerContent of [null, ""] as const) {
      const result = parkCase({ blockerContent, genericKind: "technical" });
      expect(result.failed).toBe(false);
      expect(result.comment).toContain("<!-- factory:retry -->");
      expect(result.comment.split("ROUND-REPLY-SENTINEL")).toHaveLength(2);
      expect(result.labels).toEqual([]);
      expect(result.edits).toBe(0);
      expect(result.created).toBeUndefined();
      expect(result.nodeCalls).toContainEqual(["scripts/factory/attempt.ts", "11", "review"]);
    }
    const blankFirstLine = parkCase({ blockerContent: "\nDetails\n", labels: ["ready-for-agent"] });
    expect(blankFirstLine.created).toBeDefined();
    expect(blankFirstLine.calls.find(call => call[0] === "issue" && call[1] === "create")).toContain("Details");
    const whitespaceOnly = parkCase({ blockerContent: "  \n\n", genericKind: "technical" });
    expect(whitespaceOnly.comment).toContain("<!-- factory:retry -->");
    expect(whitespaceOnly.created).toBeUndefined();
    const decision = parkCase({ blockerContent: null, genericKind: "decision" });
    expect(decision.comment).toContain("<!-- factory:block:decision -->");
    expect(decision.comment).toContain("head abc1234");
    expect(decision.labels).toEqual(["needs-human"]);
    expect(decision.nodeCalls.some(call => call.some(arg => arg.endsWith("attempt.ts")))).toBe(false);
  });
  it("slugifies the blocker title truncated at 200 chars", { timeout: 180_000 }, () => {
    const base = "A".repeat(150);
    const slugOf = (title: string) => createHash("sha256").update(title.slice(0, 200)).digest("hex").slice(0, 12);
    const searchOf = (result: ReturnType<typeof parkCase>) =>
      result.calls.find(call => call[0] === "issue" && call[1] === "list")?.[result.calls.find(call => call[0] === "issue" && call[1] === "list")!.indexOf("--search") + 1];
    const first = parkCase({ labels: ["ready-for-agent"], title: `${base}${"B".repeat(100)}` });
    expect(searchOf(first)).toBe(`factory:blocker:${slugOf(`${base}${"B".repeat(100)}`)}`);
    const beyondCut = parkCase({ labels: ["ready-for-agent"], title: `${"A".repeat(200)}B` });
    const sameCut = parkCase({ labels: ["ready-for-agent"], title: `${"A".repeat(200)}C` });
    expect(searchOf(beyondCut)).toBe(`factory:blocker:${slugOf("A".repeat(200))}`);
    expect(searchOf(sameCut)).toBe(searchOf(beyondCut));
    // GitHub rejects an over-10k body: the create body is bounded at 10,000
    // bytes before the marker so an oversized blocker.md still parks.
    const oversized = parkCase({ labels: ["ready-for-agent"], blockerContent: "A".repeat(10_500) });
    expect((oversized.created as { created: string }).created)
      .toBe(`${"A".repeat(10_000)}\n<!-- factory:blocker:${slugOf("A".repeat(200))} -->\n`);
  });

  it("publishes the repaired body through the CLI and applies no-issue for a closing-free body", () => {
    const caseDir = mkdtempSync(path.join(tmpdir(), "factory-publish-cli-"));
    try {
      const log = path.join(caseDir, "calls.jsonl");
      const bin = path.join(caseDir, "bin");
      mkdirSync(bin);
      const head = "a".repeat(40);
      writeFileSync(path.join(bin, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALLS, JSON.stringify(args) + "\\n");
if (args[0] === "pr" && args[1] === "view") {
  console.log(JSON.stringify({ body: process.env.PREV_BODY, headRefOid: ${JSON.stringify(head)} }));
} else if (args[0] === "pr" && args[1] === "edit") {
  // accepted
} else {
  process.stderr.write("unexpected: " + args.join(" ") + "\\n"); process.exit(1);
}
`, { mode: 0o755 });
      const publish = (previous: string) => {
        writeFileSync(path.join(caseDir, "pr-body.md"), previous);
        writeFileSync(log, "");
        const result = spawnSync(process.execPath, [path.join(root, "scripts/factory/round-publication.ts"), "publish-body"], {
          cwd: root, encoding: "utf8",
          env: {
            ...env(), PATH: `${bin}:${process.env.PATH}`, CALLS: log, PREV_BODY: previous,
            HANDOFF_DIR: caseDir,
            REPAIR_STATE: JSON.stringify({ repository: "owner/repo", pr: 11, head }),
          },
        });
        expect(result.status, result.stderr).toBe(0);
        return readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]);
      };
      const bare = publish(body().replace("Closes #7\n", ""));
      expect(bare).toEqual([
        ["pr", "view", "11", "--repo", "owner/repo", "--json", "body,headRefOid"],
        ["pr", "edit", "11", "--repo", "owner/repo", "--body-file", path.join(caseDir, "pr-body.md")],
        ["pr", "edit", "11", "--repo", "owner/repo", "--add-label", "no-issue"],
      ]);
      const closing = publish(body());
      expect(closing).toEqual([
        ["pr", "view", "11", "--repo", "owner/repo", "--json", "body,headRefOid"],
        ["pr", "edit", "11", "--repo", "owner/repo", "--body-file", path.join(caseDir, "pr-body.md")],
      ]);
    } finally {
      rmSync(caseDir, { recursive: true, force: true });
    }
  });

  it("accepts the section headings in the casing the Change already uses", () => {
    writeFileSync(path.join(dir, "pr-body.md"), body().replace("## Merge Danger", "## Merge danger"));
    const run = vi.fn((_command: string, _args: string[]) => JSON.stringify({ body: body(), headRefOid: target.head }));
    repairBody(dir, target, run, true);
    expect(run.mock.calls[1][1]).toContain("--body-file");
  });
  const retryCase = (options: { kind?: string; attemptFails?: boolean; attemptExit?: number; failView?: boolean; failComment?: boolean; failEdit?: boolean; hangComment?: boolean; hangEdit?: boolean; hangView?: boolean; hangKind?: boolean; hangNotice?: boolean; hangAttempt?: boolean; omitReply?: boolean }) => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const publish = workflow.jobs.push.steps.find((step: { run?: string }) => step.run?.includes("round-publication.ts publish-body")).run;
    const start = publish.indexOf("# What failed decides who answers it");
    const end = publish.indexOf('if [ ! -f "$HANDOFF_DIR/reply.md" ]', start);
    expect(start).not.toBe(-1);
    expect(end).toBeGreaterThan(start);
    const block = publish.slice(start, end);

    const caseDir = mkdtempSync(path.join(tmpdir(), "factory-retry-"));
    try {
      const bin = path.join(caseDir, "bin");
      mkdirSync(bin);
      mkdirSync(path.join(caseDir, ".factory-handoff"));
      if (!options.omitReply) writeFileSync(path.join(caseDir, ".factory-handoff/reply.md"), "ROUND-REPLY-SENTINEL\n");
      const calls = path.join(caseDir, "calls.jsonl");
      writeFileSync(path.join(bin, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.RETRY_CALLS, JSON.stringify(args) + "\\n");
if (args[0] === "pr" && args[1] === "view") {
  if (process.env.RETRY_HANG_VIEW) setTimeout(() => {}, 5000);
  else {
    const expected = ["pr", "view", "11", "--repo", "owner/repo", "--json", "headRefOid,mergeable", "--jq", '"head " + .headRefOid[0:7] + ", mergeable=" + .mergeable'];
    if (process.env.RETRY_FAIL_VIEW || JSON.stringify(args) !== JSON.stringify(expected)) process.exit(1);
    console.log("head abc1234, mergeable=true");
  }
} else if (args[0] === "pr" && args[1] === "comment") {
  if (process.env.RETRY_HANG_COMMENT) setTimeout(() => {}, 5000);
  else if (process.env.RETRY_FAIL_COMMENT) { process.stderr.write("comment failed\\n"); process.exit(1); }
  else {
    const body = fs.readFileSync(args[args.indexOf("--body-file") + 1], "utf8");
    fs.appendFileSync(process.env.RETRY_CALLS, JSON.stringify({ comment: body }) + "\\n");
  }
} else if (args[0] === "pr" && args[1] === "edit") {
  if (process.env.RETRY_HANG_EDIT) setTimeout(() => {}, 5000);
  else if (process.env.RETRY_FAIL_EDIT) { process.stderr.write("edit failed\\n"); process.exit(1); }
} else {
  throw new Error("Unexpected gh call: " + args.join(" "));
}
`, { mode: 0o755 });
      writeFileSync(path.join(bin, "node"), `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.RETRY_CALLS, JSON.stringify({ node: args }) + "\\n");
const code = args.join(" ");
if (args.some(arg => arg.endsWith("attempt.ts"))) {
  if (process.env.RETRY_HANG_ATTEMPT) setTimeout(() => {}, 5000);
  else if (process.env.RETRY_ATTEMPT_EXIT) process.exit(Number(process.env.RETRY_ATTEMPT_EXIT));
  else process.exit(process.env.RETRY_ATTEMPT_FAILS ? 1 : 0);
}
else if (code.includes("writeFileSync") && code.includes("blockKind")) {
  if (process.env.RETRY_HANG_NOTICE) setTimeout(() => {}, 5000);
  else {
    fs.writeFileSync(path.join(process.env.HANDOFF_DIR, "decision.md"), "<!-- factory:block:" + process.env.RETRY_KIND + " -->\\nblocked " + (process.env.BLOCK_FACTS || "") + "\\n");
  }
} else if (code.includes("blockKind")) {
  if (process.env.RETRY_HANG_KIND) setTimeout(() => {}, 5000);
  else process.stdout.write(process.env.RETRY_KIND || "technical");
} else {
  process.stdout.write("Cabeda");
}
`, { mode: 0o755 });
      writeFileSync(path.join(bin, "timeout"), `#!${process.execPath}
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.RETRY_CALLS, JSON.stringify({ timeout: args }) + "\\n");
const [duration, command, ...rest] = args;
const parsed = duration.endsWith("s") ? Number(duration.slice(0, -1)) * 1000 : Number(duration) * 1000;
const match = process.env.RETRY_TIMEOUT_MATCH ?? "";
const ms = process.env.RETRY_TIMEOUT_FORCE_MS && (!match || args.join(" ").includes(match)) ? Number(process.env.RETRY_TIMEOUT_FORCE_MS) : parsed;
const child = spawn(command, rest, { stdio: "inherit" });
const timer = setTimeout(() => child.kill("SIGKILL"), ms);
child.on("exit", (code, signal) => { clearTimeout(timer); process.exit(code ?? (signal ? 124 : 1)); });
`, { mode: 0o755 });
      let failed = false;
      try {
        execFileSync("bash", ["-euc", `set -o pipefail\nif true; then\n${block}`], {
          cwd: caseDir, encoding: "utf8", stdio: "pipe", timeout: 120_000, killSignal: "SIGKILL",
          env: {
            ...env(),
            PATH: `${bin}:${env().PATH}`,
            GH_TOKEN: "fixture", GITHUB_REPOSITORY: "owner/repo", GITHUB_REPOSITORY_OWNER: "Cabeda", PR: "11",
            HANDOFF_DIR: ".factory-handoff", GITHUB_SERVER_URL: "https://github.com", GITHUB_RUN_ID: "1",
            RETRY_CALLS: calls, RETRY_KIND: options.kind ?? "technical",
            ...(options.attemptFails ? { RETRY_ATTEMPT_FAILS: "1" } : {}),
            ...(options.attemptExit !== undefined ? { RETRY_ATTEMPT_EXIT: String(options.attemptExit) } : {}),
            ...(options.failView ? { RETRY_FAIL_VIEW: "1" } : {}),
            ...(options.failComment ? { RETRY_FAIL_COMMENT: "1" } : {}),
            ...(options.failEdit ? { RETRY_FAIL_EDIT: "1" } : {}),
            ...(options.hangComment ? { RETRY_HANG_COMMENT: "1", RETRY_TIMEOUT_FORCE_MS: "1000", RETRY_TIMEOUT_MATCH: "pr comment" } : {}),
            ...(options.hangEdit ? { RETRY_HANG_EDIT: "1", RETRY_TIMEOUT_FORCE_MS: "1000", RETRY_TIMEOUT_MATCH: "pr edit" } : {}),
            ...(options.hangView ? { RETRY_HANG_VIEW: "1", RETRY_TIMEOUT_FORCE_MS: "1000", RETRY_TIMEOUT_MATCH: "pr view" } : {}),
            ...(options.hangKind ? { RETRY_HANG_KIND: "1", RETRY_TIMEOUT_FORCE_MS: "1000", RETRY_TIMEOUT_MATCH: "blockKind(read" } : {}),
            ...(options.hangNotice ? { RETRY_HANG_NOTICE: "1", RETRY_TIMEOUT_FORCE_MS: "1000", RETRY_TIMEOUT_MATCH: "blockNotice(" } : {}),
            ...(options.hangAttempt ? { RETRY_HANG_ATTEMPT: "1", RETRY_TIMEOUT_FORCE_MS: "1000", RETRY_TIMEOUT_MATCH: "attempt.ts" } : {}),
          },
        });
      } catch {
        failed = true;
      }
      const entries = readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as string[] | { comment?: string; node?: string[]; timeout?: string[] });
      const comments = entries.filter((entry): entry is { comment: string } => !Array.isArray(entry) && entry.comment !== undefined).map(entry => entry.comment);
      const edits = (entries.filter(Array.isArray) as string[][]).filter(args => args[0] === "pr" && args[1] === "edit");
      const labels = edits.flatMap(args => args.filter((_arg, index) => args[index - 1] === "--add-label"));
      const nodeCalls = entries.flatMap(entry => !Array.isArray(entry) && entry.node !== undefined ? [entry.node] : []);
      const editAt = entries.findIndex(entry => Array.isArray(entry) && entry[0] === "pr" && entry[1] === "edit");
      const commentAt = entries.findIndex(entry => !Array.isArray(entry) && entry.comment !== undefined);
      const editBeforeComment = editAt >= 0 && commentAt >= 0 ? editAt < commentAt : null;
      const timeouts = entries.flatMap(entry => !Array.isArray(entry) && entry.timeout !== undefined ? [entry.timeout] : []);
      return { failed, comment: comments.at(-1) ?? "", comments, edits: edits.length, labels, nodeCalls, calls: entries.filter(Array.isArray) as string[][], editBeforeComment, timeouts };
    } finally {
      rmSync(caseDir, { recursive: true, force: true });
    }
  };

  it("retries a mechanical round on its remaining budget instead of holding it for the owner", () => {
    const retried = retryCase({});
    expect(retried.comment).toContain("<!-- factory:retry -->");
    expect(retried.comment).not.toContain("<!-- factory:block:");
    expect(retried.comment.split("ROUND-REPLY-SENTINEL")).toHaveLength(2);
    expect(retried.comments).toHaveLength(1);
    expect(retried.edits).toBe(0);
    expect(retried.labels).toEqual([]);
    expect(retried.nodeCalls).toContainEqual(["scripts/factory/attempt.ts", "11", "review"]);
    expect(retried.timeouts.length).toBeGreaterThan(0);
    expect(retried.timeouts.every(timeout => timeout[0] === "30s")).toBe(true);

    const exhausted = retryCase({ attemptFails: true });
    expect(exhausted.comment.split("ROUND-REPLY-SENTINEL")).toHaveLength(2);
    expect(exhausted.comment).toContain("<!-- factory:block:technical -->");
    expect(exhausted.comment).toContain("head abc1234");
    expect(exhausted.calls).toContainEqual(["pr", "view", "11", "--repo", "owner/repo", "--json", "headRefOid,mergeable", "--jq", '"head " + .headRefOid[0:7] + ", mergeable=" + .mergeable']);
    expect(exhausted.editBeforeComment).toBe(true);
    expect(exhausted.comment).not.toContain("factory:retry");
    expect(exhausted.comments).toHaveLength(1);
    expect(exhausted.edits).toBe(1);
    expect(exhausted.labels).toEqual(["needs-human"]);
    expect(exhausted.nodeCalls).toContainEqual(["scripts/factory/attempt.ts", "11", "review"]);

    const decision = retryCase({ kind: "decision" });
    expect(decision.comment.split("ROUND-REPLY-SENTINEL")).toHaveLength(2);
    expect(decision.comment).toContain("<!-- factory:block:decision -->");
    expect(decision.comment).toContain("head abc1234");
    expect(decision.comment).not.toContain("factory:retry");
    expect(decision.labels).toEqual(["needs-human"]);
    expect(decision.nodeCalls.some(call => call.some(arg => arg.endsWith("attempt.ts")))).toBe(false);

    const unknown = retryCase({ kind: "unknown" });
    expect(unknown.comment).toContain("<!-- factory:block:unknown -->");
    expect(unknown.comment).not.toContain("factory:retry");
    expect(unknown.labels).toEqual(["needs-human"]);
    expect(unknown.editBeforeComment).toBe(true);
    expect(unknown.nodeCalls.some(call => call.some(arg => arg.endsWith("attempt.ts")))).toBe(false);

    const viewDown = retryCase({ kind: "decision", failView: true });
    expect(viewDown.comment).toContain("<!-- factory:block:decision -->");
    expect(viewDown.comment).not.toContain("head abc1234");
    expect(viewDown.labels).toEqual(["needs-human"]);
    expect(viewDown.editBeforeComment).toBe(true);

    const editDown = retryCase({ kind: "decision", failEdit: true });
    expect(editDown.failed).toBe(true);
    expect(editDown.comments).toEqual([]);
    expect(editDown.edits).toBe(1);

    const commentDown = retryCase({ kind: "decision", failComment: true });
    expect(commentDown.failed).toBe(true);
    expect(commentDown.comments).toEqual([]);
    expect(commentDown.edits).toBe(1);
    expect(commentDown.labels).toEqual(["needs-human"]);

    const commentHang = retryCase({ kind: "decision", hangComment: true });
    expect(commentHang.failed).toBe(true);
    expect(commentHang.comments).toEqual([]);
    expect(commentHang.edits).toBe(1);

    const technicalCommentHang = retryCase({ hangComment: true });
    expect(technicalCommentHang.failed).toBe(true);
    expect(technicalCommentHang.comments).toEqual([]);
    expect(technicalCommentHang.timeouts.some(timeout => timeout[0] === "30s" && timeout[2] === "pr" && timeout[3] === "comment")).toBe(true);

    const editHang = retryCase({ kind: "decision", hangEdit: true });
    expect(editHang.failed).toBe(true);
    expect(editHang.comments).toEqual([]);
    expect(editHang.edits).toBe(1);
    expect(editHang.timeouts.some(timeout => timeout[0] === "30s" && timeout[2] === "pr" && timeout[3] === "edit")).toBe(true);

    const kindHang = retryCase({ hangKind: true });
    expect(kindHang.failed).toBe(true);
    expect(kindHang.comments).toEqual([]);
    expect(kindHang.timeouts.some(timeout => timeout[0] === "30s" && timeout[1] === "node")).toBe(true);

    const noticeHang = retryCase({ kind: "decision", hangNotice: true });
    expect(noticeHang.failed).toBe(true);
    expect(noticeHang.comments).toEqual([]);
    expect(noticeHang.edits).toBe(1);
    expect(noticeHang.timeouts.some(timeout => timeout[0] === "30s" && timeout[1] === "node" &&
      timeout.some(arg => String(arg).includes("blockNotice("))), "the notice node is time-bounded").toBe(true);

    // A hung or crashing ledger read (timeout 124 / exit 2) is not evidence
    // the budget is exhausted: fail loudly instead of holding the Change.
    const attemptHang = retryCase({ kind: "technical", hangAttempt: true });
    expect(attemptHang.failed).toBe(true);
    expect(attemptHang.comments).toHaveLength(0);
    expect(attemptHang.labels).toEqual([]);
    const ledgerDown = retryCase({ kind: "technical", attemptExit: 2 });
    expect(ledgerDown.failed).toBe(true);
    expect(ledgerDown.comments).toHaveLength(0);
    expect(ledgerDown.labels).toEqual([]);

    const viewHang = retryCase({ kind: "decision", hangView: true });
    expect(viewHang.failed).toBe(false);
    expect(viewHang.comment).toContain("<!-- factory:block:decision -->");
    expect(viewHang.comment).not.toContain("head abc1234");
    expect(viewHang.labels).toEqual(["needs-human"]);
    expect(viewHang.timeouts.some(timeout => timeout[0] === "30s" && timeout[2] === "pr" && timeout[3] === "view")).toBe(true);
  });
  it("still posts comments and labels when reply.md is missing", () => {
    const parked = parkCase({ labels: ["ready-for-agent"], omitReply: true });
    expect(parked.failed).toBe(false);
    expect(parked.comment).toContain("**Parked on an unrelated blocker.**");
    expect(parked.labels).toEqual(["factory:blocked"]);
    const retried = retryCase({ omitReply: true });
    expect(retried.failed).toBe(false);
    expect(retried.comment).toContain("<!-- factory:retry -->");
    expect(retried.edits).toBe(0);
    const decision = retryCase({ kind: "decision", omitReply: true });
    expect(decision.failed).toBe(false);
    expect(decision.comment).toContain("<!-- factory:block:decision -->");
    expect(decision.labels).toEqual(["needs-human"]);
  });
  it("check-body CLI is read-only and only views the PR", () => {
    const caseDir = mkdtempSync(path.join(tmpdir(), "factory-check-cli-"));
    try {
      const bare = body().replace("Closes #7\n", "");
      writeFileSync(path.join(caseDir, "pr-body.md"), bare);
      const log = path.join(caseDir, "calls.jsonl");
      const bin = path.join(caseDir, "bin");
      mkdirSync(bin);
      const head = "a".repeat(40);
      writeFileSync(path.join(bin, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALLS, JSON.stringify(args) + "\\n");
if (args[0] === "pr" && args[1] === "view") {
  console.log(JSON.stringify({ body: process.env.PREV_BODY, headRefOid: ${JSON.stringify(head)} }));
} else {
  process.stderr.write("unexpected: " + args.join(" ") + "\\n"); process.exit(1);
}
`, { mode: 0o755 });
      const result = spawnSync(process.execPath, [path.join(root, "scripts/factory/round-publication.ts"), "check-body"], {
        cwd: root, encoding: "utf8",
        env: {
          ...env(), PATH: `${bin}:${process.env.PATH}`, CALLS: log, PREV_BODY: bare,
          HANDOFF_DIR: caseDir,
          REPAIR_STATE: JSON.stringify({ repository: "owner/repo", pr: 11, head }),
        },
      });
      expect(result.status, result.stderr).toBe(0);
      const calls = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]);
      expect(calls).toEqual([["pr", "view", "11", "--repo", "owner/repo", "--json", "body,headRefOid"]]);
    } finally {
      rmSync(caseDir, { recursive: true, force: true });
    }
  });

  it("a successful push step without reply.md exits cleanly leaving the bundle as an artifact", () => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const step = workflow.jobs.push.steps.find((current: { run?: string }) => current.run?.includes("round-publication.ts publish-body"));
    const run = String(step.run);
    const start = run.indexOf('if [ ! -f "$HANDOFF_DIR/reply.md" ]; then');
    const end = run.indexOf("\nfi", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const snippet = run.slice(start, end + "\nfi".length);
    expect(snippet).toContain("exit 0");
    const caseDir = mkdtempSync(path.join(tmpdir(), "factory-no-reply-"));
    try {
      const bin = path.join(caseDir, "bin");
      mkdirSync(bin);
      const log = path.join(caseDir, "calls");
      writeFileSync(log, "");
      for (const tool of ["gh", "git"]) {
        writeFileSync(path.join(bin, tool), `#!/bin/sh\necho ${tool} "$@" >> "$CALLS"\nexit 1\n`, { mode: 0o755 });
      }
      const result = spawnSync("bash", ["-euc", `set -euo pipefail\n${snippet}`], {
        cwd: caseDir, encoding: "utf8",
        env: {
          ...env(), PATH: `${bin}:${process.env.PATH}`, CALLS: log,
          HANDOFF_DIR: ".factory-handoff", BRANCH: "factory/7-fix",
        },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain("The round did not finish; its bundle stays an artifact.");
      expect(readFileSync(log, "utf8")).toBe("");
      expect(start, "guard precedes body publication and push").toBeLessThan(run.indexOf("round-publication.ts publish-body"));
      expect(start).toBeLessThan(run.indexOf('git fetch "$HANDOFF_DIR/round.bundle"'));
      expect(start).toBeLessThan(run.indexOf('git push origin "$BRANCH"'));
    } finally {
      rmSync(caseDir, { recursive: true, force: true });
    }
  });

  it("publishes a closing body without applying no-issue", () => {
    writeFileSync(path.join(dir, "pr-body.md"), body());
    const calls: string[][] = [];
    const run = vi.fn((command: string, args: string[]) => {
      calls.push([command, ...args]);
      if (args[0] === "pr" && args[1] === "view") return JSON.stringify({ body: body(), headRefOid: target.head });
      return "";
    });
    repairBody(dir, target, run, true);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(["gh", "pr", "edit", "11", "--repo", target.repository, "--body-file", path.join(dir, "pr-body.md")]);
    expect(calls.some(call => call.includes("--add-label"))).toBe(false);
  });
  it("pins push job wiring, package expressions, recheck wiring and step env", () => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const squeeze = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();
    const push = workflow.jobs.push;
    expect(squeeze(push.if)).toBe("always() && vars.FACTORY_PAUSED != 'true' && needs.ledger.outputs.run == 'true'");
    expect(push.outputs?.recheck).toBe("${{ steps.publish.outputs.recheck }}");
    expect(workflow.jobs.recheck.if).toBe("vars.FACTORY_PAUSED != 'true' && needs.push.outputs.recheck == 'true'");
    expect(squeeze(workflow.jobs.round.if)).toBe("vars.FACTORY_PAUSED != 'true' && needs.ledger.outputs.run == 'true'");
    const validationStep = workflow.jobs.round.steps.find((s: { id?: string }) => s.id === "validation");
    expect(validationStep?.if, "validation re-checks paused; agent failure fails it inside the run")
      .toBe("vars.FACTORY_PAUSED != 'true'");
    expect(validationStep?.env, "validation carries its auth and ledger state").toEqual({
      GH_TOKEN: "${{ steps.app-token.outputs.token }}",
      REPAIR_STATE: "${{ needs.ledger.outputs.state }}",
    });
    expect(String(validationStep?.run ?? ""), "a failed agent fails validation rather than skipping it")
      .toContain('test "${{ steps.agent.outcome }}" = success');
    {
      // Execute the validation step with a valid handoff and stubbed gate:
      // outcome failure must fail before Gate 1 is invoked; success passes.
      const failDir = mkdtempSync(path.join(tmpdir(), "factory-validation-agent-"));
      try {
        mkdirSync(path.join(failDir, ".factory-handoff"));
        mkdirSync(path.join(failDir, "bin"));
        mkdirSync(path.join(failDir, ".factory-runtime/scripts/factory"), { recursive: true });
        for (const file of ["scripts/factory/round-publication.ts", "scripts/check-pr-closing-keyword.mjs"]) {
          copyFileSync(path.join(root, ".factory-runtime", file), path.join(failDir, ".factory-runtime", file));
        }
        const validBody = "## Summary\nRepair\n## Evidence\nRegression test\n## Merge Danger\nTwo-way\nCloses #7\n";
        writeFileSync(path.join(failDir, ".factory-handoff/pr-body.md"), validBody);
        writeFileSync(path.join(failDir, ".factory-handoff/status"), "review\n");
        writeFileSync(path.join(failDir, "bin/gh"), `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify({ body: validBody, headRefOid: "a".repeat(40) })}\nJSON\n`, { mode: 0o700 });
        writeFileSync(path.join(failDir, "bin/git"), "#!/bin/sh\ncase \"$*\" in *--quiet*) exit 0;; esac\nexit 0\n", { mode: 0o700 });
        const gateLog = path.join(failDir, "gate-calls");
        writeFileSync(path.join(failDir, "bin/bash"), `#!/bin/sh\nprintf '%s ' "$@" > "${gateLog}"\nexit 0\n`, { mode: 0o700 });
        writeFileSync(gateLog, "");
        const runValidation = (outcome: string) => spawnSync("/bin/bash", ["-euc", String(validationStep?.run ?? "").replaceAll("${{ steps.agent.outcome }}", outcome)], {
          cwd: failDir, encoding: "utf8",
          env: {
            ...env(), PATH: `${path.join(failDir, "bin")}:${env().PATH}`,
            REPAIR_STATE: JSON.stringify({ repository: "owner/repo", pr: 11, head: "a".repeat(40) }),
          },
        });
        const failed = runValidation("failure");
        expect(failed.status, "agent failure fails the validation step").not.toBe(0);
        expect(readFileSync(gateLog, "utf8"), "failed agent never reaches Gate 1").toBe("");
        const passed = runValidation("success");
        expect(passed.status, passed.stderr).toBe(0);
        expect(String(validationStep?.run ?? ""), "validation runs the trusted runtime copy")
          .toContain("node .factory-runtime/scripts/factory/round-publication.ts check-body");
        expect(String(validationStep?.run ?? "")).not.toContain("node scripts/factory/");
        const gateStep = workflow.jobs.round.steps.find((s: { id?: string }) => s.id === "gate");
        expect(gateStep?.if, "the Gate runs after validation without a guard").toBeUndefined();
        expect(gateStep?.env, "the Gate never receives credentials").toBeUndefined();
        expect(String(gateStep?.run ?? "")).toContain('bash "$RUNNER_TEMP/factory-gate.sh" --base main');
        expect(String(gateStep?.run ?? "")).not.toContain("bash scripts/factory/gate.sh");
        const gateRun = spawnSync("/bin/bash", ["-euc", String(gateStep?.run ?? "")], {
          cwd: failDir, encoding: "utf8",
          env: { ...env(), RUNNER_TEMP: failDir, PATH: `${path.join(failDir, "bin")}:${env().PATH}` },
        });
        expect(gateRun.status, gateRun.stderr).toBe(0);
        expect(readFileSync(gateLog, "utf8")).toContain("factory-gate.sh --base main");
      } finally {
        rmSync(failDir, { recursive: true, force: true });
      }
    }
    const refundStep = workflow.jobs.round.steps.find((s: { name?: string }) => s.name === "Refund the round when the agent was paused out");
    expect(String(refundStep?.if ?? "").replace(/\s+/g, " ").trim())
      .toBe("steps.agent.outcome == 'skipped' && steps.record.outcome == 'success'");
    expect(refundStep?.env).toEqual({
      GH_TOKEN: "${{ steps.refund-token.outputs.token }}",
      PR: "${{ needs.ledger.outputs.pr }}",
    });
    expect(refundStep?.run).toContain("factory:attempt-refund");
    {
      const refundDir = mkdtempSync(path.join(tmpdir(), "factory-round-refund-"));
      try {
        const bin = path.join(refundDir, "bin");
        mkdirSync(bin);
        const log = path.join(refundDir, "calls");
        writeFileSync(log, "");
        writeFileSync(path.join(bin, "gh"), `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(process.env.CALLS, JSON.stringify(process.argv.slice(2)) + "\\n");
if (process.env.FAIL_GH) process.exit(1);
`, { mode: 0o755 });
        const refundResult = spawnSync("/bin/bash", ["-euc", String(refundStep?.run ?? "")], {
          encoding: "utf8",
          env: {
            ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: log,
            GH_TOKEN: "fixture", PR: "11", GITHUB_REPOSITORY: "owner/repo",
          },
        });
        expect(refundResult.status, refundResult.stderr).toBe(0);
        const calls = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]);
        const comment = calls.find(args => args[0] === "pr" && args[1] === "comment");
        expect(comment, "refund posts a PR comment through gh").toBeDefined();
        expect(comment).toContain("11");
        expect(comment).toContain("--repo");
        expect(comment).toContain("owner/repo");
        expect(comment).toContain("--body");
        expect(comment).toEqual([
          "pr", "comment", "11", "--repo", "owner/repo", "--body",
          "<!-- factory:attempt-refund -->\nThe round was paused out before the agent ran; the recorded spend is refunded so the budget is not burned on unpublished work.",
        ]);
        const failedRefund = spawnSync("/bin/bash", ["-euc", String(refundStep?.run ?? "")], {
          encoding: "utf8",
          env: {
            ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: log, FAIL_GH: "1",
            GH_TOKEN: "fixture", PR: "11", GITHUB_REPOSITORY: "owner/repo",
          },
        });
        expect(failedRefund.status, "a failed refund comment fails the step").not.toBe(0);
      } finally {
        rmSync(refundDir, { recursive: true, force: true });
      }
    }
    for (const mintId of ["record-token", "refund-token"]) {
      const mint = workflow.jobs.round.steps.find((s: { id?: string }) => s.id === mintId);
      const consumer = mintId === "record-token"
        ? workflow.jobs.round.steps.find((s: { id?: string }) => s.id === "record")
        : refundStep;
      expect(JSON.parse(String(mint?.with?.permissions ?? "{}")), `${mintId} is scoped to PR writes`)
        .toEqual({ pull_requests: "write" });
      expect(mint?.with?.role).toBe("${{ needs.ledger.outputs.role || 'repairer' }}");
      expect(mint?.with?.identities, `${mintId} binds the role identities`).toBe("${{ secrets.FACTORY_IDENTITIES }}");
      expect(mint?.with?.["legacy-id"], `${mintId} binds the legacy App id`).toBe("${{ vars.FACTORY_APP_ID }}");
      expect(mint?.with?.["legacy-key"], `${mintId} binds the legacy App key`).toBe("${{ secrets.FACTORY_APP_KEY }}");
      expect(workflow.jobs.round.steps.indexOf(mint), `${mintId} mints before its consumer`)
        .toBeLessThan(workflow.jobs.round.steps.indexOf(consumer));
    }
    const roundStepsNow = workflow.jobs.round.steps;
    const recordIdx = roundStepsNow.findIndex((s: { name?: string }) => s.name === "Record the round attempt");
    const runtimeAt = roundStepsNow.findIndex((s: { uses?: string }) => s.uses?.startsWith("Cabeda/mordecai/.github/actions/factory-runtime"));
    const checkoutChangeAt = roundStepsNow.findIndex((s: { name?: string }) => s.name === "Check out the Change");
    const installAt = roundStepsNow.findIndex((s: { run?: string }) => s.run?.includes("pnpm install"));
    expect(recordIdx, "record runs after runtime materialization").toBeGreaterThan(runtimeAt);
    expect(recordIdx, "record runs before the Change branch is checked out").toBeLessThan(checkoutChangeAt);
    expect(recordIdx, "record runs before dependency install so a pre-record failure still advances the Attempt").toBeLessThan(installAt);
    expect(roundStepsNow.findIndex((s: { uses?: string }) => s.uses?.startsWith("actions/setup-node")),
      "Node 24 is selected before the record step runs TypeScript runtime code").toBeLessThan(recordIdx);
    expect(roundStepsNow.findIndex((s: { id?: string }) => s.id === "record-token"),
      "the write-scoped record token is minted before the Change checkout").toBeLessThan(checkoutChangeAt);
    const recordRun = String(roundStepsNow.find((s: { id?: string }) => s.id === "record")?.run ?? "");
    expect(recordRun, "record runs trusted materialized runtime code, not the branch symlink")
      .toContain("node .factory-runtime/scripts/factory/attempt.ts");
    expect(recordRun).not.toMatch(/node scripts\/factory\/attempt\.ts/);
    const budgetStep = workflow.jobs.ledger.steps.find((s: { id?: string }) => s.id === "budget");
    expect(squeeze(budgetStep.if)).toBe("vars.FACTORY_PAUSED != 'true' && steps.resolve.outputs.pr != ''");
    const agentStep = workflow.jobs.round.steps.find((s: { id?: string }) => s.id === "agent");
    expect(agentStep?.if).toBe("vars.FACTORY_PAUSED != 'true' && steps.record.outcome == 'success'");
    const refundMint = workflow.jobs.round.steps.find((s: { id?: string }) => s.id === "refund-token");
    expect(squeeze(refundMint?.if)).toBe(squeeze(refundStep?.if));
    // Composed pause/record sequence: evaluate record, agent and refund
    // conditions together under one paused value for each step, so an
    // impossible combination cannot be asserted in isolation.
    const runsStep = (condition: unknown, ctx: { paused: string; record?: string; agent?: string }) =>
      squeeze(condition).split(" && ").every(part => {
        const match = part.match(/^(vars\.FACTORY_PAUSED|steps\.(record|agent)\.outcome)\s*(==|!=)\s*'([^']*)'$/);
        expect(match, `simple conjunct: ${part}`).toBeTruthy();
        const actual = match![1] === "vars.FACTORY_PAUSED" ? ctx.paused
          : match![2] === "record" ? ctx.record! : ctx.agent!;
        return match![3] === "==" ? actual === match![4] : actual !== match![4];
      });
    const recordStep = workflow.jobs.round.steps.find((s: { id?: string }) => s.id === "record");
    const recordMint = workflow.jobs.round.steps.find((s: { id?: string }) => s.id === "record-token");
    expect(squeeze(recordMint?.if), "record mint shares the record step's paused guard")
      .toBe(squeeze(recordStep?.if));
    const outcome = (condition: unknown, ctx: { paused: string; record?: string; agent?: string }) =>
      runsStep(condition, ctx) ? "success" : "skipped";
    const pausedStatic = (paused: string) => {
      const record = outcome(recordStep?.if, { paused });
      const agent = outcome(agentStep?.if, { paused, record });
      const refund = runsStep(refundStep?.if, { paused, record, agent });
      return { record, agent, refund };
    };
    expect(pausedStatic("true"), "paused throughout: nothing records, runs or refunds")
      .toEqual({ record: "skipped", agent: "skipped", refund: false });
    expect(pausedStatic("false"), "unpaused throughout: record and agent run, refund never")
      .toEqual({ record: "success", agent: "success", refund: false });
    // A pause landing between record and agent leaves the spend recorded and
    // the agent skipped: exactly the refund step runs.
    const flipped = (() => {
      const record = outcome(recordStep?.if, { paused: "false" });
      const agent = outcome(agentStep?.if, { paused: "true", record });
      return { record, agent, refund: runsStep(refundStep?.if, { paused: "true", record, agent }) };
    })();
    expect(flipped).toEqual({ record: "success", agent: "skipped", refund: true });
    // Recorded spend + refund nets to zero used attempts.
    expect(netAttempts([
      { body: "factory: attempt <review> (1/10)", author: { login: "github-actions" } },
      { body: "<!-- factory:attempt-refund -->", author: { login: "github-actions" } },
    ], "Cabeda", "factory: attempt")).toBe(0);
    const publish = push.steps.find((step: { id?: string }) => step.id === "publish");
    expect(publish.if, "publish step re-checks paused at step time").toBe("vars.FACTORY_PAUSED != 'true'");
    expect(publish.env).toEqual({
      GH_TOKEN: "${{ steps.push-token.outputs.token }}",
      PR: "${{ needs.ledger.outputs.pr }}",
      BRANCH: "${{ needs.ledger.outputs.branch }}",
      HANDOFF_DIR: ".factory-handoff",
      ROUND_RESULT: "${{ needs.round.result }}",
      REPAIR_STATE: "${{ needs.ledger.outputs.state }}",
      FACTORY_READY_LABEL: "${{ vars.FACTORY_READY_LABEL }}",
      FACTORY_BLOCKED_LABEL: "${{ vars.FACTORY_BLOCKED_LABEL }}",
      FACTORY_ATTEMPTS_PER_TASK: "${{ vars.FACTORY_ATTEMPTS_PER_TASK }}",
    });
    const packageStep = workflow.jobs.round.steps.find((step: { name?: string }) => step.name === "Package the round");
    {
      const steps = workflow.jobs.round.steps;
      const indexOf = (step: unknown) => steps.indexOf(step);
      const refundToken = steps.find((s: { id?: string }) => s.id === "refund-token");
      const ordered = [
        agentStep, refundToken, refundStep, validationStep, packageStep,
      ].map(indexOf);
      expect(ordered.every(index => index >= 0), "all outcome-dependent steps exist").toBe(true);
      for (let i = 1; i < ordered.length; i++) {
        expect(ordered[i - 1], `outcome-dependent step ${i - 1} precedes ${i}`).toBeLessThan(ordered[i]);
      }
    }
    expect(packageStep.env?.AGENT_OUTCOME).toBe("${{ steps.agent.outcome }}");
    expect(packageStep.if).toBe("always()");
    expect(packageStep.run).toContain('branch="${{ needs.ledger.outputs.branch }}"');
    expect(packageStep.run).toContain("needs.ledger.outputs.pr");
    expect(packageStep.run, "package runs the trusted runtime copy").toContain("node .factory-runtime/scripts/factory/round-publication.ts clean-generated");
    expect(packageStep.run).toContain("bash .factory-runtime/scripts/factory/sync-round-branch.sh");
    expect(packageStep.run).not.toContain("node scripts/factory/");
    expect(packageStep.run).toContain("rm -f .factory-handoff/validated .factory-handoff/round.bundle");
    expect(packageStep.run.indexOf("rm -f .factory-handoff/validated")).toBeLessThan(packageStep.run.indexOf("printf 'validated"));
    expect(packageStep.run).toContain('node .factory-runtime/scripts/factory/trusted-handoff.ts guard "origin/$branch" "$branch" "origin/main"');
    expect(packageStep.run.indexOf("trusted-handoff.ts guard")).toBeLessThan(packageStep.run.indexOf("git bundle create"));
    const baseGateStep = workflow.jobs.round.steps.find((s: { id?: string }) => s.id === "base-gate");
    expect(String(baseGateStep?.run ?? ""), "the Gate is extracted before candidate code is checked out")
      .toContain('git show "origin/main:scripts/factory/gate.sh" > "$RUNNER_TEMP/factory-gate.sh"');
    const roundNames = workflow.jobs.round.steps.map((s: { name?: string }) => s.name);
    expect(roundNames.indexOf("Extract the trusted Gate before checking out the Change"))
      .toBeLessThan(roundNames.indexOf("Check out the Change"));
    const pushRun = String(workflow.jobs.push.steps.find((s: { id?: string }) => s.id === "publish")?.run ?? "");
    expect(pushRun.indexOf("trusted-handoff.ts guard")).toBeGreaterThan(pushRun.indexOf('git fetch "$HANDOFF_DIR/round.bundle"'));
    expect(pushRun.indexOf("trusted-handoff.ts guard")).toBeLessThan(pushRun.indexOf('git push origin "$BRANCH"'));
    expect(pushRun).toContain('trusted-handoff.ts guard "origin/$BRANCH" "$BRANCH" "origin/main"');
    const integrationStep = workflow.jobs.round.steps.find((s: { name?: string }) => s.name?.startsWith("Integrate the current base"));
    expect(integrationStep?.if, "only conflicting Changes merge the base").toBe("needs.ledger.outputs.role == 'integrator'");
    expect(String(refundStep?.run ?? ""), "refund comment body has a real newline, not a literal backslash-n").not.toContain("factory:attempt-refund -->\\n");
    const upload = workflow.jobs.round.steps.find((step: { uses?: string }) => step.uses?.startsWith("actions/upload-artifact"));
    expect(upload?.if).toBe("always()");
    expect(upload?.with?.["include-hidden-files"]).toBe(true);
    const pushCheckout = push.steps.find((step: { uses?: string }) => step.uses?.startsWith("actions/checkout"));
    expect(pushCheckout?.with?.["fetch-depth"], "push checkout keeps full history for the bundle").toBe(0);
    const download = push.steps.find((step: { uses?: string }) => step.uses?.startsWith("actions/download-artifact"));
    expect(download?.["continue-on-error"], "missing round artifact still lets the retry/park notice post").toBe(true);
    expect(upload?.with?.name).toBe("factory-round");
    expect(download?.with?.name).toBe("factory-round");
    expect(upload?.with?.path).toBe(".factory-handoff/");
    expect(download?.with?.path).toBe(".factory-handoff");
  });

  it("sets recheck only for a body-only validated round", () => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const step = workflow.jobs.push.steps.find((current: { run?: string }) => current.run?.includes("round-publication.ts publish-body"));
    const run = String(step.run);
    const start = run.indexOf('if [ "$pushed" = "0" ]');
    const end = run.indexOf("\nfi", start);
    const snippet = run.slice(start, end + "\nfi".length);
    expect(run).toContain("pushed=0");
    expect(start, "recheck gating follows the bundle/push block").toBeGreaterThan(run.indexOf('git push origin "$BRANCH"'));
    expect(start).toBeGreaterThan(run.indexOf('if [ "$pushed" = "1" ]'));
    expect(start).toBeLessThan(run.indexOf('gh pr comment "$PR" --repo "$GITHUB_REPOSITORY" --body-file "$HANDOFF_DIR/reply.md"'));
    const recheckJob = workflow.jobs.recheck;
    expect(recheckJob.steps[0].env?.PR).toBe("${{ needs.ledger.outputs.pr }}");
    expect(recheckJob.steps[0].run)
      .toBe('gh workflow run factory-reviewer.yml --repo "$GITHUB_REPOSITORY" --ref "${{ github.event.repository.default_branch }}" -f pr="$PR"');
    const caseDir = mkdtempSync(path.join(tmpdir(), "factory-recheck-"));
    try {
      const output = path.join(caseDir, "output");
      const execute = (pushed: string, files: string[]) => {
        const handoff = path.join(caseDir, "handoff");
        rmSync(handoff, { recursive: true, force: true });
        mkdirSync(handoff, { recursive: true });
        for (const file of files) writeFileSync(path.join(handoff, file), "x\n");
        writeFileSync(output, "");
        const result = spawnSync("bash", ["-euc", `pushed=${pushed}\n${snippet}`], {
          cwd: caseDir, encoding: "utf8",
          env: { ...env(), HANDOFF_DIR: handoff, GITHUB_OUTPUT: output },
        });
        expect(result.status, result.stderr).toBe(0);
        return readFileSync(output, "utf8");
      };
      expect(execute("0", ["validated", "pr-body.md"])).toBe("recheck=true\n");
      expect(execute("1", ["validated", "pr-body.md"])).toBe("");
      expect(execute("0", ["validated"])).toBe("");
      expect(execute("0", ["pr-body.md"])).toBe("");
    } finally {
      rmSync(caseDir, { recursive: true, force: true });
    }
  });
  it("push preamble propagates repair-state errors and stands down on a superseded round", () => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const step = workflow.jobs.push.steps.find((current: { run?: string }) => current.run?.includes("round-publication.ts publish-body"));
    const run = String(step.run);
    const preamble = run.slice(run.indexOf("set -euo pipefail"), run.indexOf('if [ "$ROUND_RESULT" != "success" ]'));
    const caseDir = mkdtempSync(path.join(tmpdir(), "factory-preamble-"));
    try {
      const bin = path.join(caseDir, "bin");
      mkdirSync(bin);
      const log = path.join(caseDir, "calls");
      writeFileSync(log, "");
      writeFileSync(path.join(bin, "node"), "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$CALLS\"\nexit ${REPAIR_EXIT:-0}\n", { mode: 0o755 });
      for (const [exitCode, expected] of [["0", 0], ["10", 0], ["2", 2]] as const) {
        writeFileSync(log, "");
        const result = spawnSync("bash", ["-euc", `${preamble}\necho PROCEEDED`], {
          cwd: caseDir, encoding: "utf8",
          env: { ...env(), PATH: `${bin}:${process.env.PATH}`, CALLS: log, REPAIR_EXIT: exitCode },
        });
        expect(result.status, `exit ${exitCode}`).toBe(expected);
        if (expected === 0 && exitCode === "0") expect(result.stdout).toContain("PROCEEDED");
        if (exitCode === "10") expect(result.stdout).not.toContain("PROCEEDED");
      }
    } finally {
      rmSync(caseDir, { recursive: true, force: true });
    }
  });

  it("pushes an ahead bundle and sets pushed=1, and refuses a non-factory branch", () => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const step = workflow.jobs.push.steps.find((current: { run?: string }) => current.run?.includes("round-publication.ts publish-body"));
    const run = String(step.run);
    const branchGuard = run.slice(run.indexOf('case "$BRANCH" in'), run.indexOf("# Publish the body"));
    const bundleBlock = run.slice(run.indexOf("pushed=0"), run.indexOf('if [ "$pushed" = "0" ]'));
    const caseDir = mkdtempSync(path.join(tmpdir(), "factory-push-block-"));
    try {
      const bin = path.join(caseDir, "bin");
      mkdirSync(bin);
      const log = path.join(caseDir, "calls");
      const scriptDir = path.join(caseDir, "scripts/factory");
      mkdirSync(scriptDir, { recursive: true });
      const handoff = path.join(caseDir, ".factory-handoff");
      mkdirSync(handoff, { recursive: true });
      writeFileSync(path.join(scriptDir, "retire-stray-round-prs.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      writeFileSync(path.join(bin, "git"), `#!/bin/sh
printf '%s\\n' "git $*" >> "$CALLS"
if [ "$1" = "rev-list" ]; then echo "$AHEAD_COUNT"; fi
if [ "$1" = "push" ] && [ -n "$FAIL_PUSH" ]; then exit 1; fi
exit 0
`, { mode: 0o755 });
      writeFileSync(path.join(bin, "gh"), "#!/bin/sh\nprintf '%s\\n' \"gh $*\" >> \"$CALLS\"\n", { mode: 0o755 });
      writeFileSync(path.join(bin, "node"), "#!/bin/sh\nprintf '%s\\n' \"node $*\" >> \"$CALLS\"\n", { mode: 0o755 });
      const execute = (branch: string, ahead: string, bundle: boolean, extraEnv: Record<string, string> = {}) => {
        writeFileSync(log, "");
        if (bundle) {
          writeFileSync(path.join(handoff, "round.bundle"), "x");
          writeFileSync(path.join(handoff, "validated"), "validated\n");
        } else {
          rmSync(path.join(handoff, "round.bundle"), { force: true });
          rmSync(path.join(handoff, "validated"), { force: true });
        }
        writeFileSync(path.join(handoff, "reply.md"), "round reply\n");
        const script = `set -euo pipefail\n${branchGuard}\n${bundleBlock}\n`;
        const result = spawnSync("bash", ["-euc", script], {
          cwd: caseDir, encoding: "utf8",
          env: {
            ...env(), PATH: `${bin}:${process.env.PATH}`, CALLS: log, BRANCH: branch,
            HANDOFF_DIR: ".factory-handoff", AHEAD_COUNT: ahead, ...extraEnv,
          },
        });
        return { result, calls: readFileSync(log, "utf8") };
      };
      const refused = execute("main", "1", true);
      expect(refused.result.status).toBe(1);
      expect(refused.result.stderr).toContain("Refusing a branch that is not factory/*: main");
      expect(refused.calls).not.toContain("push origin");
      const ahead = execute("factory/7-fix", "1", true);
      expect(ahead.result.status, ahead.result.stderr).toBe(0);
      expect(ahead.calls).toContain("git push origin factory/7-fix");
      const equal = execute("factory/7-fix", "0", true);
      expect(equal.result.status, equal.result.stderr).toBe(0);
      expect(equal.calls).not.toContain("git push origin");
      expect(equal.calls).toContain("git rev-list --count origin/factory/7-fix..factory/7-fix");
      const noBundle = execute("factory/7-fix", "1", false);
      expect(noBundle.result.status, noBundle.result.stderr).toBe(0);
      expect(noBundle.calls).not.toContain("git push origin");
      const failedPush = execute("factory/7-fix", "1", true, { FAIL_PUSH: "1" });
      expect(failedPush.result.status, "a failing push fails the publish step").not.toBe(0);
      expect(readFileSync(path.join(handoff, "reply.md"), "utf8")).not.toContain("Pushed factory/7-fix.");
    } finally {
      rmSync(caseDir, { recursive: true, force: true });
    }
  });

  it("executes the publish success path for bundle, body-only and refused-branch cases", () => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const step = workflow.jobs.push.steps.find((current: { run?: string }) => current.run?.includes("round-publication.ts publish-body"));
    const runText = String(step.run);
    const slice = runText.slice(runText.indexOf('case "$BRANCH" in'));
    const caseDir = mkdtempSync(path.join(tmpdir(), "factory-publish-success-"));
    try {
      const bin = path.join(caseDir, "bin");
      mkdirSync(bin);
      const log = path.join(caseDir, "calls");
      const handoff = path.join(caseDir, ".factory-handoff");
      mkdirSync(handoff, { recursive: true });
      const scriptDir = path.join(caseDir, "scripts/factory");
      mkdirSync(scriptDir, { recursive: true });
      writeFileSync(path.join(scriptDir, "retire-stray-round-prs.sh"), "#!/bin/sh\nprintf 'retire %s\\n' \"$*\" >> \"$CALLS\"\nexit 0\n", { mode: 0o755 });
      writeFileSync(path.join(bin, "git"), `#!/bin/sh
printf '%s\\n' "git $*" >> "$CALLS"
case "$1" in
  fetch) if [ ! -f .factory-handoff/round.bundle ]; then echo "missing round.bundle" >&2; exit 1; fi; exit 0 ;;
  rev-list)
    if [ "$2" = "--count" ] && [ "$3" = "origin/$BRANCH..$BRANCH" ]; then echo "$AHEAD_COUNT";
    elif [ "$3" = "$BRANCH..origin/$BRANCH" ]; then echo "9";
    else echo "unexpected rev-list args: $*" >&2; exit 1; fi ;;
  push) if [ -n "$FAIL_PUSH" ]; then exit 1; fi; exit 0 ;;
  *) exit 0 ;;
esac
`, { mode: 0o755 });
      writeFileSync(path.join(bin, "gh"), "#!/bin/sh\nprintf '%s\\n' \"gh $*\" >> \"$CALLS\"\nexit 0\n", { mode: 0o755 });
      writeFileSync(path.join(bin, "node"), "#!/bin/sh\nprintf '%s\\n' \"node $*\" >> \"$CALLS\"\nexit 0\n", { mode: 0o755 });
      const execute = (branch: string, ahead: string, files: string[], extraEnv: Record<string, string> = {}) => {
        rmSync(handoff, { recursive: true, force: true });
        mkdirSync(handoff, { recursive: true });
        writeFileSync(path.join(handoff, "reply.md"), "round reply\n");
        for (const file of files) writeFileSync(path.join(handoff, file), "x\n");
        writeFileSync(log, "");
        const output = path.join(caseDir, `out-${branch.replaceAll("/", "-")}-${ahead}-${files.join("-")}`);
        writeFileSync(output, "");
        const result = spawnSync("bash", ["-euc", `set -euo pipefail\n${slice}`], {
          cwd: caseDir, encoding: "utf8",
          env: {
            ...env(), PATH: `${bin}:${process.env.PATH}`, CALLS: log, BRANCH: branch,
            HANDOFF_DIR: ".factory-handoff", PR: "11", GITHUB_REPO: "owner/repo", GITHUB_REPOSITORY: "owner/repo",
            GITHUB_OUTPUT: output, AHEAD_COUNT: ahead, ...extraEnv,
          },
        });
        return { result, calls: readFileSync(log, "utf8"), output: readFileSync(output, "utf8") };
      };
      const ahead = execute("factory/7-fix", "1", ["round.bundle", "validated", "pr-body.md"]);
      expect(ahead.result.status, ahead.result.stderr).toBe(0);
      expect(ahead.output).toBe("");
      expect(ahead.calls).toContain("git push origin factory/7-fix");
      expect(ahead.calls).toContain("node scripts/factory/round-publication.ts publish-body");
      expect(readFileSync(path.join(handoff, "reply.md"), "utf8")).toContain("Pushed factory/7-fix.");
      expect(ahead.calls).toContain("retire factory/7-fix");
      const noBody = execute("factory/7-fix", "1", ["round.bundle", "validated"]);
      expect(noBody.result.status, noBody.result.stderr).toBe(0);
      expect(noBody.calls).toContain("git push origin factory/7-fix");
      expect(noBody.calls).not.toContain("publish-body");
      const noValidated = execute("factory/7-fix", "1", ["round.bundle", "pr-body.md"]);
      expect(noValidated.result.status, noValidated.result.stderr).toBe(0);
      expect(noValidated.calls, "an unvalidated bundle is never pushed").not.toContain("git push origin");
      expect(noValidated.calls).not.toContain("publish-body");
      expect(ahead.calls).toContain('git fetch .factory-handoff/round.bundle +refs/heads/factory/7-fix:refs/heads/factory/7-fix');
      expect(ahead.calls.indexOf("gh auth setup-git")).toBeGreaterThan(-1);
      expect(ahead.calls.indexOf("gh auth setup-git")).toBeLessThan(ahead.calls.indexOf("git push origin"));
      const equal = execute("factory/7-fix", "0", ["round.bundle", "validated"]);
      expect(equal.result.status, equal.result.stderr).toBe(0);
      expect(equal.calls).not.toContain("git push origin");
      expect(readFileSync(path.join(handoff, "reply.md"), "utf8"), "no push ⇒ no Pushed note").not.toContain("Pushed");
      expect(equal.calls, "no push ⇒ no stray-PR retirement").not.toContain("retire");
      const bodyOnly = execute("factory/7-fix", "0", ["validated", "pr-body.md"]);
      expect(bodyOnly.result.status, bodyOnly.result.stderr).toBe(0);
      expect(bodyOnly.output).toBe("recheck=true\n");
      expect(bodyOnly.calls, "a body-only validated round publishes its description")
        .toContain("node scripts/factory/round-publication.ts publish-body");
      expect(bodyOnly.calls).toContain("gh pr comment 11 --repo owner/repo --body-file .factory-handoff/reply.md");
      expect(bodyOnly.calls).not.toContain("git push origin");
      expect(bodyOnly.calls, "a body-only round has no bundle to fetch").not.toContain("git fetch");
      expect(readFileSync(path.join(handoff, "reply.md"), "utf8")).not.toContain("Pushed");
      expect(bodyOnly.calls).not.toContain("retire");
      const refused = execute("main", "1", ["round.bundle"]);
      expect(refused.result.status).toBe(1);
      expect(refused.calls).not.toContain("git push origin");
    } finally {
      rmSync(caseDir, { recursive: true, force: true });
    }
  });

  it("executes the budget step around attempt --set exit codes", () => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const step = workflow.jobs.ledger.steps.find((s: { id?: string }) => s.id === "budget");
    const caseDir = mkdtempSync(path.join(tmpdir(), "factory-budget-step-"));
    try {
      const bin = path.join(caseDir, "bin");
      mkdirSync(bin);
      writeFileSync(path.join(bin, "node"), `#!/bin/sh
printf '%s\\n' "node $*" >> "$CALLS"
case "$*" in
  *"--set"*)
    if [ "$SET_EXIT" = "1" ] && [ -n "$SPENT_LINE" ]; then echo "Change 11: Attempt 3 recorded (budget 3) — budget spent"; fi
    exit "$SET_EXIT" ;;
  *)
    if [ "$CHECK_EXIT" = "1" ] && [ -n "$SPENT_LINE" ]; then echo "Change 11: 3 of 3 Attempts used — budget spent"; fi
    exit "$CHECK_EXIT" ;;
esac
`, { mode: 0o755 });
      writeFileSync(path.join(bin, "gh"), "#!/bin/sh\nprintf '%s\\n' \"gh $*\" >> \"$CALLS\"\nexit 0\n", { mode: 0o755 });
      const budgetLog = path.join(caseDir, "budget-calls");
      {
        const output = path.join(caseDir, "out-open");
        writeFileSync(output, "");
        writeFileSync(budgetLog, "");
        const result = spawnSync("bash", ["-euc", String(step.run)], {
          cwd: caseDir, encoding: "utf8",
          env: { ...env(), PATH: `${bin}:${process.env.PATH}`, PR: "11", GITHUB_REPOSITORY: "owner/repo", GITHUB_OUTPUT: output, SET_EXIT: "0", CALLS: budgetLog, CHECK_EXIT: "0" },
        });
        expect(result.status, result.stderr).toBe(0);
        expect(readFileSync(output, "utf8")).toContain("run=true");
        expect(readFileSync(budgetLog, "utf8")).not.toContain("--set");
      }
      const recordStep = workflow.jobs.round.steps.find((s: { name?: string }) => s.name === "Record the round attempt");
      expect(recordStep?.if).toBe("vars.FACTORY_PAUSED != 'true'");
      expect(workflow.jobs.ledger.outputs?.reason, "ledger exports the resolve reason for the recorded Attempt")
        .toBe("${{ steps.resolve.outputs.reason }}");
      expect(recordStep?.env).toEqual({
        GH_TOKEN: "${{ steps.record-token.outputs.token }}",
        PR: "${{ needs.ledger.outputs.pr }}",
        FACTORY_ATTEMPT_REASON: "${{ needs.ledger.outputs.reason }}",
        FACTORY_BLOCKED_LABEL: "${{ vars.FACTORY_BLOCKED_LABEL }}",
        FACTORY_ATTEMPTS_PER_TASK: "${{ vars.FACTORY_ATTEMPTS_PER_TASK }}",
      });
      const roundSteps = workflow.jobs.round.steps;
      expect(roundSteps.indexOf(recordStep), "spend is recorded before the agent runs")
        .toBeLessThan(roundSteps.findIndex((s: { name?: string }) => s.name === "Answer the findings"));
      for (const [setExit, expected] of [["0", 0], ["1", 0], ["2", 2]] as const) {
        writeFileSync(budgetLog, "");
        const result = spawnSync("bash", ["-euc", String(recordStep?.run ?? "")], {
          cwd: caseDir, encoding: "utf8",
          env: { ...env(), PATH: `${bin}:${process.env.PATH}`, PR: "11", GITHUB_REPOSITORY: "owner/repo", GITHUB_OUTPUT: path.join(caseDir, "out-record"), SET_EXIT: setExit, SPENT_LINE: "1", CALLS: budgetLog, CHECK_EXIT: "0" },
        });
        expect(result.status, `record set exit ${setExit}: stdout=${JSON.stringify(result.stdout)} stderr=${JSON.stringify(result.stderr)}`).toBe(expected);
        expect(readFileSync(budgetLog, "utf8")).toContain("node .factory-runtime/scripts/factory/attempt.ts 11 review --set");
      }
      {
        writeFileSync(budgetLog, "");
        const result = spawnSync("bash", ["-euc", String(recordStep?.run ?? "")], {
          cwd: caseDir, encoding: "utf8",
          env: { ...env(), PATH: `${bin}:${process.env.PATH}`, PR: "11", GITHUB_REPOSITORY: "owner/repo", GITHUB_OUTPUT: path.join(caseDir, "out-record"), SET_EXIT: "1", CALLS: budgetLog, CHECK_EXIT: "0" },
        });
        expect(result.status, "crashing record --set (no recorded line) fails loudly").toBe(1);
      }
      {
        writeFileSync(budgetLog, "");
        const output = path.join(caseDir, "out-exhausted");
        writeFileSync(output, "");
        const result = spawnSync("bash", ["-euc", String(step.run)], {
          cwd: caseDir, encoding: "utf8",
          env: { ...env(), PATH: `${bin}:${process.env.PATH}`, PR: "11", GITHUB_REPOSITORY: "owner/repo", GITHUB_OUTPUT: output, SET_EXIT: "0", SPENT_LINE: "1", CALLS: budgetLog, CHECK_EXIT: "1" },
        });
        expect(result.status, result.stderr).toBe(0);
        expect(readFileSync(output, "utf8")).toBe("run=false\n");
        const calls = readFileSync(budgetLog, "utf8");
        expect(calls).toContain("three fix rounds are spent");
        expect(calls).not.toContain("--set");
      }
      {
        writeFileSync(budgetLog, "");
        const output = path.join(caseDir, "out-spent-comment-fails");
        writeFileSync(output, "");
        writeFileSync(path.join(bin, "gh"), "#!/bin/sh\nprintf '%s\\n' \"gh $*\" >> \"$CALLS\"\nexit 1\n", { mode: 0o755 });
        const result = spawnSync("bash", ["-euc", String(step.run)], {
          cwd: caseDir, encoding: "utf8",
          env: { ...env(), PATH: `${bin}:${process.env.PATH}`, PR: "11", GITHUB_REPOSITORY: "owner/repo", GITHUB_OUTPUT: output, SET_EXIT: "0", SPENT_LINE: "1", CALLS: budgetLog, CHECK_EXIT: "1" },
        });
        expect(result.status, "failing spent comment fails the step").not.toBe(0);
        expect(readFileSync(output, "utf8")).not.toContain("run=false");
        writeFileSync(path.join(bin, "gh"), "#!/bin/sh\nprintf '%s\\n' \"gh $*\" >> \"$CALLS\"\nexit 0\n", { mode: 0o755 });
      }
      {
        writeFileSync(budgetLog, "");
        const output = path.join(caseDir, "out-crash1");
        writeFileSync(output, "");
        const crashed = spawnSync("bash", ["-euc", String(step.run)], {
          cwd: caseDir, encoding: "utf8",
          env: { ...env(), PATH: `${bin}:${process.env.PATH}`, PR: "11", GITHUB_REPOSITORY: "owner/repo", GITHUB_OUTPUT: output, SET_EXIT: "0", CALLS: budgetLog, CHECK_EXIT: "1" },
        });
        expect(crashed.status, "crashing check (exit 1, no spent line) fails loudly").toBe(1);
        expect(readFileSync(output, "utf8")).toBe("");
        expect(readFileSync(budgetLog, "utf8")).not.toContain("three fix rounds are spent");
      }
      {
        writeFileSync(budgetLog, "");
        const output = path.join(caseDir, "out-broken");
        writeFileSync(output, "");
        const result = spawnSync("bash", ["-euc", String(step.run)], {
          cwd: caseDir, encoding: "utf8",
          env: { ...env(), PATH: `${bin}:${process.env.PATH}`, PR: "11", GITHUB_REPOSITORY: "owner/repo", GITHUB_OUTPUT: output, SET_EXIT: "0", CALLS: budgetLog, CHECK_EXIT: "2" },
        });
        expect(result.status, "unreadable ledger fails the step").toBe(2);
        expect(readFileSync(output, "utf8")).toBe("");
        const calls = readFileSync(budgetLog, "utf8");
        expect(calls).not.toContain("three fix rounds are spent");
        expect(calls).not.toContain("--set");
      }
    } finally {
      rmSync(caseDir, { recursive: true, force: true });
    }
  });

  it("resolve step stands down for a human branch", () => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const step = workflow.jobs.ledger.steps.find((s: { id?: string }) => s.id === "resolve");
    const caseDir = mkdtempSync(path.join(tmpdir(), "factory-resolve-human-"));
    try {
      const bin = path.join(caseDir, "bin");
      mkdirSync(bin);
      const log = path.join(caseDir, "calls");
      writeFileSync(log, "");
      writeFileSync(path.join(bin, "gh"), "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$CALLS\"\necho human/topic\n", { mode: 0o755 });
      writeFileSync(path.join(bin, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const output = path.join(caseDir, "out");
      writeFileSync(output, "");
      const result = spawnSync("bash", ["-euc", String(step.run)], {
        cwd: caseDir, encoding: "utf8",
        env: {
          ...env(), PATH: `${bin}:${process.env.PATH}`, CALLS: log, GITHUB_OUTPUT: output,
          GITHUB_REPOSITORY: "owner/repo", DISPATCH_PR: "77", KICKED: "false",
        },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toContain("human branch belongs to a human");
      expect(readFileSync(output, "utf8")).toBe("");
    } finally {
      rmSync(caseDir, { recursive: true, force: true });
    }
  });

  it("publish preamble restores set -e so later failures fail the step", () => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const step = workflow.jobs.push.steps.find((current: { run?: string }) => current.run?.includes("round-publication.ts publish-body"));
    const runText = String(step.run);
    const start = runText.indexOf("set -euo pipefail");
    const end = runText.indexOf('if [ ! -f "$HANDOFF_DIR/reply.md" ]', start);
    const slice = runText.slice(start, end);
    const caseDir = mkdtempSync(path.join(tmpdir(), "factory-preamble-e-"));
    try {
      const bin = path.join(caseDir, "bin");
      mkdirSync(bin);
      const handoff = path.join(caseDir, ".factory-handoff");
      mkdirSync(handoff, { recursive: true });
      writeFileSync(path.join(handoff, "status"), "blocked\n");
      writeFileSync(path.join(bin, "node"), `#!${process.execPath}
const args = process.argv.slice(2);
const code = args.join(" ");
if (args.some(arg => arg.endsWith("repair-state.ts"))) process.exit(0);
if (code.includes("blockNotice(")) {
  const fs = require("node:fs");
  fs.writeFileSync(process.env.HANDOFF_DIR + "/decision.md", "<!-- factory:block:decision -->\\nnotice\\n");
  process.exit(0);
}
if (code.includes("blockKind")) { process.stdout.write("decision"); process.exit(0); }
process.exit(0);
`, { mode: 0o755 });
      writeFileSync(path.join(bin, "gh"), `#!/bin/sh
printf '%s\\n' "gh $*" >> "$CALLS"
case "$*" in
  *"pr view"*) echo "head abc1234, mergeable=MERGEABLE"; exit 0 ;;
  *"pr comment"*) exit 1 ;;
  *) exit 0 ;;
esac
`, { mode: 0o755 });
      writeFileSync(path.join(bin, "git"), "#!/bin/sh\nprintf '%s\\n' \"git $*\" >> \"$CALLS\"\nexit 0\n", { mode: 0o755 });
      const log = path.join(caseDir, "calls");
      writeFileSync(log, "");
      const result = spawnSync("bash", ["-euc", slice], {
        cwd: caseDir, encoding: "utf8",
        env: {
          ...env(), PATH: `${bin}:${process.env.PATH}`, CALLS: log,
          HANDOFF_DIR: ".factory-handoff", ROUND_RESULT: "failure", PR: "11",
          GITHUB_REPOSITORY: "owner/repo", GITHUB_SERVER_URL: "https://github.com",
          GITHUB_RUN_ID: "1", GITHUB_OUTPUT: path.join(caseDir, "out"), BRANCH: "factory/7-fix",
        },
      });
      expect(result.status, "failing gh pr comment fails the step").not.toBe(0);
    } finally {
      rmSync(caseDir, { recursive: true, force: true });
    }
  });

  it("failed generic round stops after its decision comment without publishing or pushing", () => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const step = workflow.jobs.push.steps.find((current: { run?: string }) => current.run?.includes("round-publication.ts publish-body"));
    const runText = String(step.run);
    // Execute the whole publish step so deleting the generic branch's `exit 0`
    // falls through to publish/push/reply and fails the assertions below.
    const slice = runText.slice(runText.indexOf("set -euo pipefail"));
    const caseDir = mkdtempSync(path.join(tmpdir(), "factory-generic-stop-"));
    try {
      const bin = path.join(caseDir, "bin");
      mkdirSync(bin);
      const log = path.join(caseDir, "calls");
      const handoff = path.join(caseDir, ".factory-handoff");
      mkdirSync(handoff, { recursive: true });
      writeFileSync(path.join(handoff, "reply.md"), "round reply\n");
      writeFileSync(path.join(handoff, "round.bundle"), "x");
      writeFileSync(path.join(handoff, "validated"), "validated\n");
      writeFileSync(path.join(handoff, "pr-body.md"), "body\n");
      writeFileSync(path.join(bin, "node"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALLS, JSON.stringify({ node: args }) + "\\n");
const code = args.join(" ");
if (args.some(arg => arg.endsWith("repair-state.ts"))) process.exit(0);
if (code.includes("blockNotice(")) {
  fs.writeFileSync(process.env.HANDOFF_DIR + "/decision.md", "<!-- factory:block:decision -->\\nnotice\\n");
  process.exit(0);
}
if (code.includes("blockKind")) { process.stdout.write("decision"); process.exit(0); }
process.exit(0);
`, { mode: 0o755 });
      writeFileSync(path.join(bin, "gh"), "#!/bin/sh\nprintf '%s\\n' \"gh $*\" >> \"$CALLS\"\ncase \"$*\" in *\"pr view\"*) echo 'head abc1234, mergeable=MERGEABLE' ;; esac\nexit 0\n", { mode: 0o755 });
      writeFileSync(path.join(bin, "git"), "#!/bin/sh\nprintf '%s\\n' \"git $*\" >> \"$CALLS\"\nexit 0\n", { mode: 0o755 });
      writeFileSync(log, "");
      const result = spawnSync("bash", ["-euc", slice.replaceAll("timeout 30s ", "")], {
        cwd: caseDir, encoding: "utf8",
        env: {
          ...env(), PATH: `${bin}:${process.env.PATH}`, CALLS: log,
          HANDOFF_DIR: ".factory-handoff", ROUND_RESULT: "failure", PR: "11", BRANCH: "factory/7-fix",
          GITHUB_REPOSITORY: "owner/repo", GITHUB_REPOSITORY_OWNER: "owner",
          GITHUB_SERVER_URL: "https://github.com", GITHUB_RUN_ID: "1",
          GITHUB_OUTPUT: path.join(caseDir, "out"),
        },
      });
      expect(result.status, result.stderr).toBe(0);
      const calls = readFileSync(log, "utf8");
      expect(calls.match(/gh pr comment/g)).toHaveLength(1);
      expect(calls).not.toContain("publish-body");
      expect(calls).not.toContain("git push");
    } finally {
      rmSync(caseDir, { recursive: true, force: true });
    }
  });

  it("publishes when closing references are merely reordered or duplicated, and refuses oversized bodies", () => {
    const sections = body().slice(0, body().indexOf("Closes"));
    const previous = `${sections}Fixes #9\nCloses #7\n`;
    writeFileSync(path.join(dir, "pr-body.md"), `${sections}Closes #7\nFixes #9\nCloses #7\n`);
    const calls: string[][] = [];
    const run = (_command: string, args: string[]) => {
      calls.push(args);
      return args[1] === "view" ? JSON.stringify({ body: previous, headRefOid: target.head }) : "";
    };
    repairBody(dir, target, run, true);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(["pr", "edit", "11", "--repo", target.repository, "--body-file", path.join(dir, "pr-body.md")]);

    writeFileSync(path.join(dir, "pr-body.md"), "x".repeat(60_001));
    const oversizedRun = vi.fn(() => JSON.stringify({ body: previous, headRefOid: target.head }));
    expect(() => repairBody(dir, target, oversizedRun, true)).toThrow(/bounded|regular/);
    expect(oversizedRun).not.toHaveBeenCalled();
  });

  it("rejects bodies missing any required section", () => {
    for (const section of ["Summary", "Evidence", "Merge Danger"]) {
      writeFileSync(path.join(dir, "pr-body.md"), body().replace(`## ${section}`, "## Other"));
      const run = vi.fn(() => JSON.stringify({ body: body(), headRefOid: target.head }));
      expect(() => repairBody(dir, target, run, false), section).toThrow();
    }
  });
  it("rejects a changed head, missing description and symlink without publishing", () => {
    writeFileSync(path.join(dir, "pr-body.md"), body());
    const run = vi.fn((_command: string, _args: string[]) => JSON.stringify({ body: body(), headRefOid: "b".repeat(40) }));
    expect(() => repairBody(dir, target, run, true)).toThrow("head"); expect(run).toHaveBeenCalledTimes(1);
    rmSync(path.join(dir, "pr-body.md")); run.mockClear();
    expect(() => repairBody(dir, target, run, true)).toThrow(); expect(run).not.toHaveBeenCalled();
    writeFileSync(path.join(dir, "source"), body()); symlinkSync("source", path.join(dir, "pr-body.md"));
    expect(() => repairBody(dir, target, run, true)).toThrow("regular");
  });
});
