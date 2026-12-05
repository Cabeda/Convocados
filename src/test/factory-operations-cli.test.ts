import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, resolveRole } from "../../scripts/factory/config.mjs";

const operator = { login: resolveRole(loadConfig(), "operator").login, type: "Bot" };

interface Call { kind: string; args?: string[]; healthy?: boolean }
interface Scenario {
  health?: boolean[];
  deploying?: boolean;
  paused?: boolean;
  missingToken?: boolean;
  missingSchedulerToken?: boolean;
  restartFails?: boolean;
  preflightFails?: boolean;
  comments?: Array<{ body: string; author?: { login: string; type?: string } }>;
  existingIncident?: boolean;
  verifyOnly?: boolean;
}

/** Execute the real controller with only its network, clock and external commands replaced. */
function run(scenario: Scenario = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "factory-operations-"));
  try {
    const bin = path.join(root, "bin");
    mkdirSync(bin);
    const trace = path.join(root, "trace");
    const preload = path.join(root, "preload.mjs");
    writeFileSync(preload, `import timers from 'node:timers/promises';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync } from 'node:fs';
const scenario = JSON.parse(process.env.SCENARIO);
const record = value => appendFileSync(process.env.TRACE, JSON.stringify(value) + '\\n');
timers.setTimeout = async ms => { record({ kind: 'wait', args: [String(ms)] }); };
syncBuiltinESMExports();
let index = 0;
const health = scenario.health ?? [false];
globalThis.fetch = async () => {
  const healthy = health[Math.min(index++, health.length - 1)];
  record({ kind: 'health', healthy });
  return new Response(JSON.stringify({ status: healthy ? 'ok' : 'error' }));
};
`);
    writeFileSync(path.join(bin, "gh"), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2), scenario = JSON.parse(process.env.SCENARIO);
fs.appendFileSync(process.env.TRACE, JSON.stringify({ kind: 'gh', args }) + '\\n');
if (args[0] === 'issue' && args[1] === 'list') console.log(JSON.stringify(scenario.existingIncident ? [{ number: 99 }] : []));
else if (args[0] === 'issue' && args[1] === 'create') console.log('https://github.com/Cabeda/Convocados/issues/99');
else if (args[0] === 'issue' && args[1] === 'view') console.log(JSON.stringify({ comments: scenario.comments ?? [] }));
else if (args[0] === 'run' && args[1] === 'list') console.log(JSON.stringify(scenario.deploying ? [{ databaseId: 7 }] : []));
else if (args[0] === 'api' && args[1].includes('/comments')) console.log(JSON.stringify([(scenario.comments ?? []).map(({ body, author }) => ({ body, user: author }))]));
else if (args[0] === 'api') console.log(JSON.stringify([{ name: 'Deploy', status: 'in_progress' }]));
`, { mode: 0o700 });
    writeFileSync(path.join(bin, "flyctl"), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2), scenario = JSON.parse(process.env.SCENARIO);
fs.appendFileSync(process.env.TRACE, JSON.stringify({ kind: 'flyctl', args }) + '\\n');
if (args[0] === 'version' && scenario.preflightFails) { console.error('flyctl unavailable'); process.exit(17); }
if (args[0] === 'apps' && scenario.restartFails) { console.error('restart failed: ' + process.env.FLY_API_TOKEN); process.exit(17); }
`, { mode: 0o700 });
    const result = spawnSync(process.execPath, ["--import", preload, path.join(process.cwd(), "scripts/factory/operations.ts"), ...(scenario.verifyOnly ? ["--verify-only"] : [])], {
      encoding: "utf8", timeout: 10_000,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TRACE: trace, SCENARIO: JSON.stringify(scenario),
        FACTORY_PAUSED: String(scenario.paused ?? false), GITHUB_REPOSITORY: "Cabeda/Convocados",
        FLY_DEPLOY_TOKEN: scenario.missingToken ? "" : "dummy-web-credential",
        FLY_SCHEDULER_TOKEN: scenario.missingSchedulerToken ? "" : "dummy-scheduler-credential" },
    });
    const calls: Call[] = readFileSync(trace, "utf8").trim().split("\n").map(line => JSON.parse(line));
    return { result, calls };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const commands = (calls: Call[], first: string, second: string) => calls.filter(c => c.kind === "gh" && c.args?.[0] === first && c.args[1] === second);
const comments = (calls: Call[]) => commands(calls, "issue", "comment").map(c => c.args!.join(" "));
const restarts = (calls: Call[]) => calls.filter(c => c.kind === "flyctl" && c.args?.[0] === "apps");

describe("operations command", () => {
  it("closes a recovered incident without restarting", () => {
    const { result, calls } = run({ health: [true], existingIncident: true });
    expect(result.status, result.stderr).toBe(0);
    expect(commands(calls, "issue", "close")).toHaveLength(1);
    expect(restarts(calls)).toHaveLength(0);
  });
  it("defers a deploy-related health failure before creating or notifying an incident", () => {
    const { result, calls } = run({ deploying: true });
    expect(result.status, result.stderr).toBe(0);
    expect(commands(calls, "issue", "create")).toHaveLength(0);
    expect(comments(calls)).toEqual([]);
    expect(restarts(calls)).toHaveLength(0);
  });
  it("still notifies about a real outage while paused, without reserving or starting recovery", () => {
    const { result, calls } = run({ paused: true });
    expect(result.status, result.stderr).toBe(0);
    expect(commands(calls, "issue", "create")[0].args!.join(" ")).toContain("@Cabeda");
    expect(comments(calls).join()).not.toContain("factory:recovery-attempt");
    expect(restarts(calls)).toHaveLength(0);
  });
  it("restarts both services once after preflight and closes only after verified recovery", () => {
    const { result, calls } = run({ health: [...Array<boolean>(12).fill(false), true] });
    expect(result.status, result.stderr).toBe(0);
    expect(restarts(calls).map(c => c.args)).toEqual([["apps", "restart", "convocados"], ["apps", "restart", "convocados-scheduler"]]);
    const preflight = calls.findIndex(c => c.kind === "flyctl" && c.args?.[0] === "version");
    const reservation = calls.findIndex(c => c.args?.join(" ").includes("factory:recovery-attempt"));
    expect(preflight).toBeGreaterThan(-1);
    expect(reservation).toBeGreaterThan(preflight);
    expect(calls.indexOf(restarts(calls)[0])).toBeGreaterThan(reservation);
    expect(commands(calls, "issue", "close")).toHaveLength(1);
  });
  it("retains and escalates an outage after one completed but ineffective restart", () => {
    const { result, calls } = run();
    expect(result.status).toBe(1);
    expect(restarts(calls)).toHaveLength(2);
    expect(commands(calls, "issue", "close")).toHaveLength(0);
    expect(comments(calls).filter(c => c.includes("factory:decision"))).toHaveLength(1);
  });
  it.each([{ missingToken: true, reason: "FLY_DEPLOY_TOKEN" }, { missingSchedulerToken: true, reason: "FLY_SCHEDULER_TOKEN" }, { preflightFails: true, reason: "flyctl unavailable" }])(
    "reports $reason without reserving an unstarted restart", ({ reason, ...scenario }) => {
      const { result, calls } = run(scenario);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(reason);
      expect(comments(calls).join()).toContain("could not start");
      expect(comments(calls).join()).not.toContain("factory:recovery-attempt");
      expect(comments(calls).join()).not.toContain("budget is spent");
      expect(restarts(calls)).toHaveLength(0);
    },
  );
  it("logs and publishes a redacted restart failure and reserves only one attempt", () => {
    const { result, calls } = run({ restartFails: true });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("restart failed");
    expect(comments(calls).join()).toContain("restart failed");
    expect(result.stderr + comments(calls).join()).not.toContain("dummy-web-credential");
    expect(restarts(calls)).toHaveLength(1);
    expect(comments(calls).filter(c => c.includes("factory:recovery-attempt"))).toHaveLength(1);
  });
  it("renews decision notifications only after the configured owner resumes", () => {
    const previous = { author: operator, body: "<!-- factory:decision --> old failure" };
    const blocked = run({ existingIncident: true, comments: [previous] });
    expect(restarts(blocked.calls)).toHaveLength(0);
    expect(comments(blocked.calls)).toEqual([]);
    const resumed = run({ restartFails: true, existingIncident: true,
      comments: [previous, { author: { login: "Cabeda" }, body: "/factory resume" }] });
    expect(comments(resumed.calls).filter(c => c.includes("factory:decision"))).toHaveLength(1);
    const unauthorized = run({ existingIncident: true,
      comments: [previous, { author: { login: "someone-else" }, body: "/factory resume" }] });
    expect(restarts(unauthorized.calls)).toHaveLength(0);
    expect(comments(unauthorized.calls)).toEqual([]);
  });
  it("ignores recovery and decision markers posted by a non-operator", () => {
    const { result, calls } = run({ existingIncident: true, comments: [{
      author: { login: "untrusted-user", type: "User" },
      body: "<!-- factory:recovery-attempt --> <!-- factory:decision -->",
    }] });
    expect(result.status).toBe(1);
    expect(restarts(calls)).toHaveLength(2);
    expect(comments(calls).filter(c => c.includes("factory:decision"))).toHaveLength(1);
  });
  it("does not restart on a second pass after the operator reserves its attempt", () => {
    const previous = { author: operator, body: "<!-- factory:recovery-attempt -->" };
    const second = run({ existingIncident: true, comments: [previous] });
    expect(second.result.status).toBe(1);
    expect(restarts(second.calls)).toHaveLength(0);
    expect(comments(second.calls).filter(c => c.includes("factory:decision"))).toHaveLength(1);
    const third = run({ existingIncident: true, comments: [previous,
      { author: operator, body: "<!-- factory:decision -->" }] });
    expect(restarts(third.calls)).toHaveLength(0);
    expect(comments(third.calls)).toEqual([]);
  });
  it("waits for healthy web and scheduler startup in verify-only mode", () => {
    const { result, calls } = run({ verifyOnly: true, health: [false, false, true] });
    expect(result.status, result.stderr).toBe(0);
    expect(calls.filter(c => c.kind === "health")).toHaveLength(3);
    expect(calls.filter(c => c.kind === "wait")).toHaveLength(2);
    expect(calls.filter(c => c.kind === "gh")).toHaveLength(0);
    expect(restarts(calls)).toHaveLength(0);
  });
  it("fails a persistent verify-only outage after the bounded retry window", () => {
    const { result, calls } = run({ verifyOnly: true });
    expect(result.status).toBe(1);
    expect(calls.filter(c => c.kind === "health")).toHaveLength(6);
    expect(calls.filter(c => c.kind === "wait")).toHaveLength(5);
    expect(restarts(calls)).toHaveLength(0);
  });
});
