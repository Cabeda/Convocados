/**
 * The Attempt ledger is the only thing that stops the Reviewer and the Fixer
 * arguing forever: `scripts/factory/attempt.ts` writes one comment per round and
 * `next-fix.ts` counts them. A write that fails silently reports a round GitHub
 * never recorded, so the count stays at zero, the same Change is picked again,
 * and the budget-exhausted handoff to Cabeda can never fire.
 *
 * Reproduced 2026-11-27 on PR #1873: the ledger logged "Attempt 1 recorded
 * (budget 3)" at 13:18 while the Change carried zero attempt comments. The write
 * now exits 2 on failure and 1 when the budget is spent, because the ledger has
 * to tell those apart. These tests drive the real script with a stubbed `gh`.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../scripts/factory/config.mjs";

const root = resolve(__dirname, "../..");
const BUDGET = loadConfig().limits.attemptsPerTask;
let dir: string;
let binDir: string;

/**
 * A `gh` that answers `pr view` and fails `pr comment`.
 * `attempts` is how many attempt comments already exist on the Change.
 */
function stubGh({ attempts = 0, commentExit = 1, author = "Cabeda", extraComments = [] }: { attempts?: number; commentExit?: number; author?: string; extraComments?: Array<{ body: string; author: { login: string } }> } = {}) {
  const comments = [
    ...Array.from({ length: attempts }, (_, i) => ({
      body: `factory: attempt <review> (${i + 1}/${BUDGET})`,
      // Ledger markers count only from writer identities since the
      // author-scoped netAttempts hardening (Mordecai v1.8.0).
      author: { login: author },
    })),
    ...extraComments,
  ];
  const path = join(binDir, "gh");
  writeFileSync(
    path,
    `#!/bin/sh
printf '%s\\n' "$*" >> "$CALLS"
case "$1 $2" in
  "pr view")
    case "$*" in
      *"--json number"*) echo 1873 ;;
      *) if [ -n "$RAW_LEDGER" ]; then printf '%s' "$LEDGER_RAW"; else echo '{"comments":${JSON.stringify(comments)},"labels":[]}'; fi ;;
    esac
    ;;
  "pr comment") echo "HTTP 403: Resource not accessible by integration" >&2; exit ${commentExit} ;;
esac
exit 0
`,
  );
  chmodSync(path, 0o755);
}

function runAttempt(...args: string[]) {
  return spawnSync("node", ["scripts/factory/attempt.ts", ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GITHUB_REPOSITORY: "example/sports", GITHUB_RUN_ID: "99",
      FACTORY_ATTEMPT_REASON: "CI: FAILURE https://github.com/example/sports/actions/runs/7",
      CALLS: join(dir, "calls"), PATH: `${binDir}:${process.env.PATH}` },
  });
}

function runAttemptWithLedger(ledgerOutput: string) {
  stubGh({ commentExit: 0 });
  return spawnSync("node", ["scripts/factory/attempt.ts", "1873", "review", "--set"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GITHUB_REPOSITORY: "example/sports", GITHUB_RUN_ID: "99",
      RAW_LEDGER: "1", LEDGER_RAW: ledgerOutput,
      CALLS: join(dir, "calls"), PATH: `${binDir}:${process.env.PATH}` },
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "attempt-test-"));
  binDir = join(dir, "bin");
  mkdirSync(binDir, { recursive: true });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("recording an Attempt", () => {
  it("exits 2 and records nothing when the comment cannot be written", () => {
    stubGh({ commentExit: 1 });
    const result = runAttempt("1873", "review", "--set");
    expect(result.status).toBe(2);
    expect(result.stdout).not.toContain("recorded");
    expect(result.stderr).toContain("could not be recorded");
    // gh's own message, not just the command line: a 403 that prints only the
    // invocation cost an hour of guessing on 2026-11-27.
    expect(result.stderr).toContain("HTTP 403");
  });

  it.each([["empty", ""], ["non-JSON", "HTTP 502: Bad Gateway"]])("exits 2 without writing or escalating on a %s ledger read", (_name, output) => {
    const result = runAttemptWithLedger(output);
    expect(result.status, "a failed ledger read must not look like a spent budget").toBe(2);
    expect(result.stderr).toContain("cannot read the Attempt ledger");
    const calls = readFileSync(join(dir, "calls"), "utf8");
    expect(calls).not.toMatch(/^(?:pr|issue) comment/m);
    expect(calls).not.toContain("--add-label");
    expect(calls).not.toContain("needs-human");
  });

  it("exits 1, not 2, when the round spends the budget", () => {
    // Exit 1 is the signal the ledger tolerates and still runs the round on.
    // Collapsing it into the write failure is what let an unrecorded round run.
    stubGh({ attempts: BUDGET - 1, commentExit: 0 });
    const result = runAttempt("1873", "review", "--set");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("recorded");
  });

  it("ignores attempt markers from non-writer authors (author-scoped ledger)", () => {
    stubGh({ attempts: BUDGET + 5, commentExit: 0, author: "visitor-person" });
    const result = runAttempt("1873", "review", "--set");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Attempt 1 recorded");
  });

  it("ignores visitor refund markers: a spent budget stays spent", () => {
    stubGh({
      attempts: BUDGET,
      commentExit: 0,
      extraComments: Array.from({ length: 3 }, () => ({
        body: "factory:attempt-refund",
        author: { login: "visitor-person" },
      })),
    });
    const spent = runAttempt("1873", "review");
    expect(spent.status).toBe(1);
    expect(spent.stdout).toContain("budget spent");
    const refunds = spawnSync("node", ["scripts/factory/refund-count.ts"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PR: "1873", GITHUB_REPOSITORY: "example/sports", PATH: `${binDir}:${process.env.PATH}` },
    });
    expect(refunds.stdout.trim()).toBe("0");
  });

  it("counts writer refunds: a spent budget is restored by its own refunds", () => {
    stubGh({
      attempts: BUDGET,
      commentExit: 0,
      extraComments: Array.from({ length: 2 }, () => ({
        body: "factory:attempt-refund",
        author: { login: "Cabeda" },
      })),
    });
    const refunds = spawnSync("node", ["scripts/factory/refund-count.ts"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PR: "1873", GITHUB_REPOSITORY: "example/sports", PATH: `${binDir}:${process.env.PATH}` },
    });
    expect(refunds.stdout.trim()).toBe("2");
    const result = runAttempt("1873", "review");
    expect(result.status).toBe(0);
  });

  it("counts the production ledger identities (github-actions and the App master)", () => {
    // Fix-loop posts markers as github-actions[bot] (GITHUB_TOKEN): spent.
    stubGh({ attempts: BUDGET, author: "github-actions[bot]" });
    expect(runAttempt("1873", "review").status).toBe(1);
    // App master spend alone reads spent (discriminating: if the master
    // identity stopped counting, this would exit 0 like the visitor case).
    stubGh({ attempts: BUDGET, author: "convocados-master[bot]" });
    const masterSpent = runAttempt("1873", "review");
    expect(masterSpent.status).toBe(1);
    expect(masterSpent.stdout).toContain("budget spent");
    // App master spend + its own refunds: refunds restore budget.
    stubGh({
      attempts: BUDGET,
      commentExit: 0,
      author: "convocados-master[bot]",
      extraComments: Array.from({ length: 2 }, () => ({
        body: "factory:attempt-refund",
        author: { login: "convocados-master[bot]" },
      })),
    });
    const masterRefunds = spawnSync("node", ["scripts/factory/refund-count.ts"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PR: "1873", GITHUB_REPOSITORY: "example/sports", PATH: `${binDir}:${process.env.PATH}` },
    });
    expect(masterRefunds.stdout.trim()).toBe("2");
    expect(runAttempt("1873", "review").status).toBe(0);
  });

  it("exits 0 when a normal round is recorded", () => {
    stubGh({ attempts: 0, commentExit: 0 });
    const result = runAttempt("1873", "review", "--set");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Attempt 1 recorded");
    expect(readFileSync(join(dir, "calls"), "utf8")).toContain("<!-- factory:run:99 -->");
    expect(readFileSync(join(dir, "calls"), "utf8")).toContain("--repo example/sports");
    expect(readFileSync(join(dir, "calls"), "utf8")).toContain("Reason: CI: FAILURE https://github.com/example/sports/actions/runs/7");
  });
});
