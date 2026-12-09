/**
 * The local daily-review entrypoint must dispatch the same workflow the schedule
 * runs, then report that run's result. Fake external commands prove it: the
 * failure these tests answer is a second runtime path selecting a global CLI.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = path.resolve(__dirname, "../..");
const RUNNER = path.join(root, "scripts/daily-review/run.sh");
const DATE = "2026-12-06";

const fakeGh = `#!/usr/bin/env bash
echo "$*" >> "$GH_LOG"
case "$1 $2" in
  "auth status") [[ "\${GH_SCENARIO:-}" == "auth-fail" ]] && { echo "not logged in" >&2; exit 1; }; exit 0 ;;
  "repo view") echo "main"; exit 0 ;;
  "run list")
    if [[ "$*" == *"--jq"* ]]; then
      if [[ "$*" == *"databaseId"* ]]; then echo ""; else echo "\${GH_DUPLICATE:-false}"; fi
    else echo "STATUS TITLE WORKFLOW BRANCH EVENT ELAPSED"; echo "completed Daily review factory-daily.yml main workflow_dispatch 1m"; fi
    exit 0 ;;
  "workflow run") [[ "\${GH_SCENARIO:-}" == "dispatch-fail" ]] && { echo "dispatch failed" >&2; exit 7; }
    echo "https://github.com/Cabeda/Convocados/actions/runs/12345"; exit 0 ;;
  "run watch") [[ "\${GH_SCENARIO:-}" == "watch-fail" ]] && { echo "run failed" >&2; exit 1; }
    echo "run completed"; exit 0 ;;
esac
exit 0
`;
const fakeOpencode = `#!/usr/bin/env bash\necho "$*" >> "$NO_OPENCODE_SENTINEL"\nexit 99\n`;
const fakeSystemctl = `#!/usr/bin/env bash\necho "convocados-daily-review.timer"\n`;

let dir: string;
let stateDir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "daily-review-runner-"));
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  for (const [name, body] of [["gh", fakeGh], ["opencode", fakeOpencode], ["systemctl", fakeSystemctl]] as const) {
    writeFileSync(path.join(bin, name), body, { mode: 0o755 });
    chmodSync(path.join(bin, name), 0o755);
  }
  stateDir = path.join(dir, "state", "convocados", "daily-review");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(args: string[], env: Record<string, string> = {}) {
  const result = spawnSync("bash", [RUNNER, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${path.join(dir, "bin")}:${process.env.PATH}`,
      XDG_STATE_HOME: path.join(dir, "state"),
      DAILY_REVIEW_REPO: "Cabeda/Convocados",
      DAILY_REVIEW_REF: "main",
      DAILY_REVIEW_DATE: DATE,
      GH_LOG: path.join(dir, "gh.log"),
      NO_OPENCODE_SENTINEL: path.join(dir, "opencode-called"),
      ...env,
    },
  });
  const calls = existsSync(path.join(dir, "gh.log"))
    ? readFileSync(path.join(dir, "gh.log"), "utf8").trim().split("\n").filter(Boolean)
    : [];
  return { ...result, calls };
}
const read = (name: string) => readFileSync(path.join(stateDir, name), "utf8");

describe("local daily-review dispatcher", () => {
  it("dispatches the shared workflow and reports the watched run", () => {
    const result = run([]);
    expect(result.status).toBe(0);
    expect(result.calls.some(call => call.startsWith("workflow run factory-daily.yml"))).toBe(true);
    expect(result.calls.some(call => call.startsWith("run watch 12345"))).toBe(true);
    expect(existsSync(path.join(dir, "opencode-called"))).toBe(false);
    expect(read("last-run.txt")).toContain("status=ok");
    expect(read(`${DATE}.log`)).toContain("actions/runs/12345");
  });

  it("does not dispatch a second run for the same UTC day", () => {
    const result = run([], { GH_DUPLICATE: "true" });
    expect(result.status).toBe(0);
    expect(result.calls.some(call => call.startsWith("workflow run"))).toBe(false);
    expect(read(`${DATE}.log`)).toContain("status=skipped");
    expect(result.calls.find(call => call.startsWith("run list"))).toContain("--json status,conclusion,createdAt");
  });

  it("keeps --dry-run mutation-free and prints the exact command", () => {
    const result = run(["--dry-run"]);
    expect(result.status).toBe(0);
    expect(result.calls.some(call => call.startsWith("workflow run"))).toBe(false);
    expect(result.calls.some(call => call.startsWith("run watch"))).toBe(false);
    expect(read(`${DATE}.log`)).toContain("status=would-dispatch");
    expect(read(`${DATE}.log`)).toContain("command=gh workflow run factory-daily.yml --ref main");
  });

  it.each([
    ["dispatch", { GH_SCENARIO: "dispatch-fail" }, 7],
    ["watched run", { GH_SCENARIO: "watch-fail" }, 1],
  ])("propagates a %s failure", (_name, env, status) => {
    const result = run([], env);
    expect(result.status).toBe(status);
    expect(read("last-failure.txt")).toContain(`exit=${status}`);
  });

  it("reports status and the installed timer without dispatching", () => {
    const result = run(["--status"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("convocados-daily-review.timer");
    expect(result.stdout).toContain("run: completed");
    expect(result.calls.some(call => call.startsWith("workflow run"))).toBe(false);
  });

  it("has one runtime path: no global CLI, legacy agent or blanket approval", () => {
    const script = readFileSync(RUNNER, "utf8");
    expect(script).not.toMatch(/\bopencode\s+run\b/);
    expect(script).not.toMatch(/--agent\s+daily-review/);
    expect(script).not.toMatch(/--auto\b/);
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-daily.yml"), "utf8"));
    expect(Object.keys(workflow.on)).toContain("workflow_dispatch");
    const discover = workflow.jobs.discover.steps.map((step: { run?: string }) => step.run ?? "").join("\n");
    expect(discover).toContain("expert-runtime.mjs prepare");
    expect(discover).toContain("expert-runtime.mjs verify");
    expect(discover).toContain("opencode.mjs run --agent orchestrator");
    const publish = workflow.jobs.publish.steps.map((step: { run?: string }) => step.run ?? "").join("\n");
    expect(publish).toContain("file-issue.mjs");
    expect(publish).toContain("digest.mjs");
  });
});
