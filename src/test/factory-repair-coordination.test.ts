import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const workflow = parse(readFileSync(".github/workflows/factory-fix-loop.yml", "utf8"));
function ledgerRuns(event: string, pr: string) {
  return new Function("vars", "github", "inputs", `return (${workflow.jobs.ledger.if});`)(
    { FACTORY_PAUSED: "false", FACTORY_APP_ID: "configured", FACTORY_MODEL: "configured" },
    { event_name: event }, { pr },
  );
}

describe("repair routing before the PR lock", () => {
  it.each(["schedule", "workflow_dispatch"])("%s without a PR cannot record an Attempt or run a repair", event => {
    expect(ledgerRuns(event, "")).toBe(false);
    expect(workflow.jobs.pick.permissions).toEqual({ contents: "read", issues: "read", "pull-requests": "read" });
    expect(workflow.jobs.kick.needs).toBe("pick");
    const dispatch = workflow.jobs.kick.steps.find((s: { name?: string }) => s.name === "Start the round for this Change");
    expect(dispatch.env.PR).toContain("needs.pick.outputs.pr");
  });
  it("keeps explicit dispatches under the existing whole-workflow PR lock", () => {
    expect(ledgerRuns("workflow_dispatch", "77")).toBe(true);
    expect(workflow.concurrency.group).toContain("inputs.pr ||");
    expect(workflow.concurrency["cancel-in-progress"]).toBe(false);
    expect(workflow.jobs.round.needs).toBe("ledger");
    expect(workflow.jobs.push.needs).toEqual(["ledger", "round"]);
  });
  it("rejects alternate numeric spellings before they can bypass the canonical PR lock", () => {
    const resolve = workflow.jobs.ledger.steps.find((s: { id?: string }) => s.id === "resolve");
    const result = spawnSync("bash", ["-e", "-c", resolve.run], {
      env: { ...process.env, DISPATCH_PR: "077", KICKED: "false" }, encoding: "utf8",
    });
    expect(result.status).toBe(1);
  });
  it.each([["CONFLICTING", "integrator"], ["MERGEABLE", "repairer"]])("maps %s mergeability to role=%s", (mergeable, role) => {
    const root = mkdtempSync(join(tmpdir(), "repair-role-"));
    try {
      mkdirSync(join(root, "bin"));
      writeFileSync(join(root, "bin/gh"), `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes("--json") && args.includes("headRefName")) console.log("factory/77-repair");
else if (args.includes("--json") && args.includes("mergeable")) console.log(${JSON.stringify(mergeable)});
else process.exit(71);
`, { mode: 0o700 });
      const step = workflow.jobs.ledger.steps.find((s: { id?: string }) => s.id === "resolve");
      const result = spawnSync("bash", ["-e", "-c", step.run], { encoding: "utf8", env: { ...process.env,
        PATH: `${join(root, "bin")}:${process.env.PATH}`, DISPATCH_PR: "77", KICKED: "false",
        GITHUB_OUTPUT: join(root, "out"), GITHUB_REPOSITORY: "o/r" } });
      expect(result.status, result.stderr).toBe(0);
      const out = readFileSync(join(root, "out"), "utf8");
      expect(out).toContain(`role=${role}\n`);
      expect(out).toContain("pr=77\n");
      expect(out).toContain("branch=factory/77-repair\n");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it.each(["", "head aaaa: PR Links Issue [github-actions/PR Hygiene]: FAILURE https://github.com/o/r/actions/runs/7"])("revalidates and carries the current kick reason %j into the budget step", reason => {
    const root = mkdtempSync(join(tmpdir(), "repair-reason-"));
    try {
      mkdirSync(join(root, "bin"));
      writeFileSync(join(root, "bin/node"), `#!/bin/sh
[ "$1" = "scripts/factory/next-fix.ts" ] || exit 72
[ "$2" = "--reason" ] || exit 73
[ -z "\${GITHUB_OUTPUT:-}" ] || exit 74
printf "%s\\n" "$REASON"
`, { mode: 0o700 });
      writeFileSync(join(root, "bin/gh"), '#!/bin/sh\ncase "$*" in *headRefName*) echo factory/77-repair;; *mergeable*) echo MERGEABLE;; *) exit 71;; esac\n', { mode: 0o700 });
      const step = workflow.jobs.ledger.steps.find((s: { id?: string }) => s.id === "resolve");
      const result = spawnSync("bash", ["-e", "-c", step.run], { encoding: "utf8", env: { ...process.env,
        PATH: `${join(root, "bin")}:${process.env.PATH}`, DISPATCH_PR: "77", KICKED: "true", REASON: reason,
        GITHUB_OUTPUT: join(root, "out"), GITHUB_REPOSITORY: "o/r" } });
      expect(result.status).toBe(0);
      if (reason) expect(readFileSync(join(root, "out"), "utf8")).toContain(`reason=${reason}\n`);
      else expect(existsSync(join(root, "out"))).toBe(false);
      const budget = workflow.jobs.ledger.steps.find((s: { id?: string }) => s.id === "budget");
      expect(budget.env.FACTORY_ATTEMPT_REASON).toBe("${{ steps.resolve.outputs.reason }}");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("trusted repair publication generation", () => {
  it("retains stale work without labels, comments or pushes in a different repository", () => {
    const root = mkdtempSync(join(tmpdir(), "repair-state-"));
    try {
      mkdirSync(join(root, "bin"));
      const config = { owner: "AnotherOwner", identity: "bot", identities: { bot: { login: "example-agent[bot]" } },
        roles: { repairer: {}, integrator: {} } };
      writeFileSync(join(root, "config.json"), JSON.stringify(config));
      const pull = { number: 77, state: "open", head: { ref: "factory/77-repair", sha: "a".repeat(40), repo: { full_name: "example/sports" } } };
      const comments = [{ id: 1, user: { login: "AnotherOwner" }, body: "/factory resume" },
        { id: 2, user: { login: "github-actions[bot]" }, body: "factory: attempt <review> (1/3)\n<!-- factory:run:99 -->" }];
      const save = () => writeFileSync(join(root, "data.json"), JSON.stringify({ pull, comments }));
      save();
      writeFileSync(join(root, "bin/gh"), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.TRACE, JSON.stringify(args) + '\\n');
const data = JSON.parse(fs.readFileSync(process.env.DATA, 'utf8'));
if (args[0] !== 'api' || args.some(x => ['--method', '-X', '--input'].includes(x))) process.exit(71);
console.log(JSON.stringify(args[1].includes('/comments?') ? [data.comments] : data.pull));
`, { mode: 0o700 });
      const env = { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}`, FACTORY_CONFIG: join(root, "config.json"),
        GITHUB_REPOSITORY: "example/sports", GITHUB_RUN_ID: "99", PR: "77", GITHUB_OUTPUT: join(root, "out"),
        TRACE: join(root, "trace"), DATA: join(root, "data.json") };
      const script = resolve("scripts/factory/repair-state.ts");
      execFileSync(process.execPath, [script, "capture"], { env });
      const state = readFileSync(env.GITHUB_OUTPUT, "utf8").trim().slice("state=".length);
      const check = () => spawnSync(process.execPath, [script, "check"], { env: { ...env, REPAIR_STATE: state }, encoding: "utf8" });
      expect(check().status).toBe(0);
      // Neither a forged owner resume nor a forged Attempt supersedes the trusted generation.
      comments.push({ id: 3, user: { login: "outsider" }, body: "/factory resume" },
        { id: 4, user: { login: "outsider" }, body: "factory: attempt <review> (3/3)\n<!-- factory:run:100 -->" });
      save(); expect(check().status).toBe(0);
      for (const mutate of [
        () => { pull.head.sha = "b".repeat(40); },
        () => { comments.push({ id: 5, user: { login: "AnotherOwner" }, body: "/factory resume" }); },
        () => { comments.push({ id: 6, user: { login: "example-agent[bot]" }, body: "factory: attempt <review> (2/3)\n<!-- factory:run:100 -->" }); },
      ]) {
        const before = JSON.stringify({ pull, comments }); mutate(); save();
        expect(check().status).toBe(10);
        const restored = JSON.parse(before); Object.assign(pull, restored.pull); comments.splice(0, comments.length, ...restored.comments);
      }
      save();
      const invalid = spawnSync(process.execPath, [script, "check"], { env: { ...env, REPAIR_STATE: "{}" }, encoding: "utf8" });
      expect(invalid.status).not.toBe(0);
      const push = workflow.jobs.push.steps.find((s: { name?: string }) => s.name === "Push the round and post its reply");
      writeFileSync(join(root, "out"), "");
      pull.head.sha = "c".repeat(40); save();
      // Execute the actual publisher shell: the stale guard exits before any mutation.
      const published = spawnSync("bash", ["-e", "-c", push.run], { env: { ...env, REPAIR_STATE: state, ROUND_RESULT: "failure" }, encoding: "utf8" });
      expect(published.status).toBe(0);
      expect(published.stdout).toContain("superseded");
      const calls: string[][] = readFileSync(env.TRACE, "utf8").trim().split("\n").map(line => JSON.parse(line));
      expect(calls.every(args => args[0] === "api" && args[1].startsWith("repos/example/sports/"))).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
