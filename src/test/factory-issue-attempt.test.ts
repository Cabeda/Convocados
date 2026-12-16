import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, roleLogin } from "../../scripts/factory/config.mjs";
import { attemptWindowStart, issueAttemptsUsed, issueBudget, parseAttempt } from "../../scripts/factory/issue-attempt.ts";

const owner = loadConfig().owner;
const janitor = roleLogin("janitor");
const attempt = (index: number, id = index) => ({
  id, body: `<!-- factory:issue-attempt:59:1:${index} -->`, user: { login: "github-actions[bot]" },
});
const budget = (pin: string, login: string, id: number) => ({
  id,
  body: `<!-- factory:technical-retry:1:${pin}:0123456789abcdef -->\n<!-- factory:budget-build:${pin} -->`,
  user: { login },
});

describe("issue attempt ledger", () => {
  it("ignores forged attempt markers and a stranger budget-build marker", () => {
    const attempts = Array.from({ length: 10 }, (_, index) => attempt(index + 1, 100 + index));
    const forged = { id: 30, body: "<!-- factory:issue-attempt:59:1:11 -->", user: { login: "outside-contributor" } };
    expect(parseAttempt(forged.body, forged.user)).toBeNull();
    expect(parseAttempt(forged.body, { login: "github-actions" })).not.toBeNull();
    expect(issueAttemptsUsed("59", [...attempts, forged], 0)).toBe(10);
    // Another issue's trusted markers never count against issue 59.
    const foreign = [
      { id: 40, body: "<!-- factory:issue-attempt:58:1:1 -->", user: { login: "github-actions[bot]" } },
      { id: 41, body: "<!-- factory:issue-attempt:58:2:1 -->", user: { login: "github-actions[bot]" } },
    ];
    expect(issueAttemptsUsed("59", foreign, 0)).toBe(0);
    expect(issueBudget("59", "<!-- factory:issue-attempt:59:2:1 -->", owner,
      { attemptsPerTask: 1, issuesPerDay: 100 }, foreign, [], janitor)).toBeNull();
    const pin = "a".repeat(40);
    const strangerBudget = budget(pin, "outside-contributor", 20);
    expect(attemptWindowStart([...attempts, strangerBudget], owner, janitor)).toBe(0);
    expect(issueBudget("59", "<!-- factory:issue-attempt:59:2:1 -->", owner,
      { attemptsPerTask: 10, issuesPerDay: 100 }, [...attempts, strangerBudget], [], janitor))
      .toBe("Issue attempt budget exhausted");
  });

  it("does not renew the window for a stranger command or owner prose", () => {
    const attempts = Array.from({ length: 10 }, (_, index) => attempt(index + 1, 1 + index));
    const limits = { attemptsPerTask: 10, issuesPerDay: 100 };
    const record = "<!-- factory:issue-attempt:59:2:1 -->";
    const stranger = [...attempts, { id: 11, body: "/factory resume", user: { login: "outside-contributor" } }];
    expect(attemptWindowStart(stranger, owner, janitor)).toBe(0);
    expect(issueBudget("59", record, owner, limits, stranger, [], janitor)).toBe("Issue attempt budget exhausted");
    const prose = [...attempts, { id: 11, body: "Please /factory resume", user: { login: owner } }];
    expect(attemptWindowStart(prose, owner, janitor)).toBe(0);
    expect(issueBudget("59", record, owner, limits, prose, [], janitor)).toBe("Issue attempt budget exhausted");
  });

  it("refuses an already-reserved record and enforces the daily issue budget", () => {
    const record = "<!-- factory:issue-attempt:59:2:1 -->";
    const limits = { attemptsPerTask: 100, issuesPerDay: 2 };
    const existing = { id: 1, body: record, user: { login: "github-actions[bot]" } };
    expect(issueBudget("59", record, owner, limits, [existing], [], janitor)).toBe("Attempt already reserved");
    const forgedRecord = { id: 2, body: record, user: { login: "outside-contributor" } };
    expect(issueBudget("59", record, owner, limits, [forgedRecord], [], janitor)).toBeNull();
    expect(issueBudget("59", record, owner, { attemptsPerTask: 3, issuesPerDay: 100 }, [attempt(1), attempt(2)], [], janitor)).toBeNull();
    expect(issueBudget("59", record, owner, { attemptsPerTask: 3, issuesPerDay: 100 }, [attempt(1), attempt(2), attempt(3)], [], janitor))
      .toBe("Issue attempt budget exhausted");
    const marker = (runId: number, issue = 59) => ({ id: runId, body: `<!-- factory:issue-attempt:${issue}:${runId}:1 -->`, user: { login: "github-actions[bot]" } });
    expect(issueBudget("59", record, owner, limits, [], [marker(1), marker(2)], janitor)).toBe("Daily issue budget exhausted");
    expect(issueBudget("59", record, owner, limits, [], [marker(1), marker(2, 58)], janitor)).toBe("Daily issue budget exhausted");
    expect(issueBudget("59", record, owner, limits, [], [marker(1)], janitor)).toBeNull();
    const forged = { id: 99, body: "<!-- factory:issue-attempt:59:99:1 -->", user: { login: "outside-contributor" } };
    expect(issueBudget("59", record, owner, limits, [], [marker(1), forged], janitor)).toBeNull();
  });

  it("rejects embedded, trailing and zero-padded attempt markers", () => {
    const actor = { login: "github-actions[bot]" };
    for (const body of [
      "prefix <!-- factory:issue-attempt:59:1:1 -->",
      "<!-- factory:issue-attempt:59:1:1 --> trailing",
      "<!-- factory:issue-attempt:59:1:1 -->\nmore",
      "<!-- factory:issue-attempt:59:0:1 -->",
      "<!-- factory:issue-attempt:59:01:1 -->",
      "<!-- factory:issue-attempt:59:1:0 -->",
      "<!-- factory:issue-attempt:0:1:1 -->",
      "<!-- factory:issue-attempt:059:1:1 -->",
      "<!-- factory:issue-attempt:59:1:01 -->",
    ]) expect(parseAttempt(body, actor)).toBeNull();
    const record = "<!-- factory:issue-attempt:59:2:1 -->";
    const quoted = { id: 1, body: `See ${record} for details`, user: actor };
    expect(issueBudget("59", record, owner, { attemptsPerTask: 10, issuesPerDay: 100 }, [quoted], [], janitor)).toBeNull();
  });

  it("reserve CLI fails fast without run context before any gh call", () => {
    const dir = mkdtempSync(join(tmpdir(), "factory-attempt-context-"));
    try {
      const bin = join(dir, "bin");
      mkdirSync(bin);
      const callsPath = join(dir, "calls");
      writeFileSync(callsPath, "");
      writeFileSync(join(bin, "gh"), "#!/bin/sh\nprintf '%s\\n' \"$@\" >> \"$CALLS\"\n", { mode: 0o755 });
      const baseEnv = { PATH: `${bin}:${process.env.PATH}`, CALLS: callsPath, GITHUB_REPOSITORY: "owner/repo" };
      for (const extra of [
        { ISSUE: "59", GITHUB_OUTPUT: join(dir, "out") },
        { ISSUE: "59", GITHUB_RUN_ID: "77", GITHUB_RUN_ATTEMPT: "2" },
        { GITHUB_REPOSITORY: "", ISSUE: "59", GITHUB_RUN_ID: "77", GITHUB_RUN_ATTEMPT: "2", GITHUB_OUTPUT: join(dir, "out") },
      ]) {
        writeFileSync(callsPath, "");
        const result = spawnSync(process.execPath, ["scripts/factory/issue-attempt.ts"], {
          cwd: process.cwd(), encoding: "utf8", env: { ...baseEnv, ...extra },
        });
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("Missing attempt context");
        expect(readFileSync(callsPath, "utf8")).toBe("");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reserve CLI posts the reservation, emits run=true and uses the UTC day and janitor window", () => {
    const dir = mkdtempSync(join(tmpdir(), "factory-attempt-cli-"));
    try {
      const bin = join(dir, "bin");
      mkdirSync(bin);
      const callsPath = join(dir, "calls");
      const output = join(dir, "output");
      let history: unknown[] = [];
      let today: unknown[] = [];
      const state = join(dir, "state.json");
      writeFileSync(join(bin, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALLS, JSON.stringify(args) + "\\n");
const endpoint = args.find(arg => arg.startsWith("repos/")) ?? "";
if (args.includes("--method")) {
  if (!endpoint.endsWith("/issues/59/comments")) { process.stderr.write("unexpected POST " + endpoint + "\\n"); process.exit(1); }
  process.exit(0);
}
if (!(args.includes("--paginate") && args.includes("--slurp"))) { process.stderr.write("missing pagination flags\\n"); process.exit(1); }
const data = JSON.parse(fs.readFileSync(process.env.STATE, "utf8"));
if (endpoint.includes("/issues/59/comments?")) process.stdout.write(JSON.stringify([data.history]));
else if (endpoint.includes("/issues/comments?")) process.stdout.write(JSON.stringify([data.today]));
else { process.stderr.write("unexpected " + args.join(" ") + "\\n"); process.exit(1); }
`, { mode: 0o755 });
      const run = (extraEnv: Record<string, string> = {}) => {
        writeFileSync(callsPath, "");
        writeFileSync(output, "");
        writeFileSync(state, JSON.stringify({ history, today }));
        const result = spawnSync(process.execPath, ["scripts/factory/issue-attempt.ts"], {
          cwd: process.cwd(), encoding: "utf8",
          env: {
            ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: callsPath, GITHUB_OUTPUT: output,
            STATE: state, TZ: "America/New_York", GITHUB_REPOSITORY: "owner/repo", ISSUE: "59", GITHUB_RUN_ID: "77", GITHUB_RUN_ATTEMPT: "2",
            ...extraEnv,
          },
        });
        const calls = readFileSync(callsPath, "utf8").trim().split("\n").filter(Boolean)
          .map(line => JSON.parse(line) as string[]);
        return { result, calls, output: readFileSync(output, "utf8") };
      };

      const accepted = run();
      expect(accepted.result.status, accepted.result.stderr).toBe(0);
      expect(accepted.output).toBe("run=true\n");
      const posts = accepted.calls.filter(args => args.includes("POST"));
      expect(posts).toHaveLength(1);
      expect(posts[0]).toContain("repos/owner/repo/issues/59/comments");
      expect(posts[0]).toContain("body=<!-- factory:issue-attempt:59:77:2 -->");
      const todayCall = accepted.calls.find(args => args.some(arg => arg.includes("/issues/comments?")));
      expect(todayCall?.some(arg => arg.includes(`since=${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`))).toBe(true);

      history = [{ id: 1, body: `visitor ${"x".repeat(1_200_000)}`, user: { login: "visitor" } }];
      const large = run();
      expect(large.result.status, large.result.stderr).toBe(0);
      expect(large.output).toBe("run=true\n");
      expect(large.calls.some(args => args.includes("POST"))).toBe(true);

      history = Array.from({ length: 10 }, (_, index) => ({
        id: index + 1, body: `<!-- factory:issue-attempt:59:1:${index + 1} -->`, user: { login: "github-actions[bot]" },
      }));
      const refused = run();
      expect(refused.result.status, refused.result.stderr).toBe(0);
      expect(refused.output).toBe("run=false\n");
      expect(refused.result.stdout).toContain("Issue attempt budget exhausted");
      expect(refused.calls.some(args => args.includes("POST"))).toBe(false);

      history = [...history, {
        id: 20,
        body: `<!-- factory:technical-retry:1:${"a".repeat(40)}:0123456789abcdef -->\n<!-- factory:budget-build:${"a".repeat(40)} -->`,
        user: { login: janitor },
      }];
      const renewed = run();
      expect(renewed.result.status, renewed.result.stderr).toBe(0);
      expect(renewed.output).toBe("run=true\n");
      expect(renewed.calls.some(args => args.includes("POST"))).toBe(true);

      history = [1, 2].map(index => ({
        id: index, body: `<!-- factory:issue-attempt:59:1:${index} -->`, user: { login: "github-actions[bot]" },
      }));
      const overTask = run({ FACTORY_ATTEMPTS_PER_TASK: "2" });
      expect(overTask.output).toBe("run=false\n");
      expect(overTask.result.stdout).toContain("Issue attempt budget exhausted");
      expect(overTask.calls.some(args => args.includes("POST"))).toBe(false);

      history = [];
      today = [1, 2].map(runId => ({ id: runId, body: `<!-- factory:issue-attempt:${runId}:${runId}:1 -->`, user: { login: "github-actions[bot]" } }));
      const limited = run({ FACTORY_ISSUES_PER_DAY: "2" });
      expect(limited.output).toBe("run=false\n");
      expect(limited.result.stdout).toContain("Daily issue budget exhausted");
      expect(limited.calls.some(args => args.includes("POST"))).toBe(false);
      today = [];
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("renews the attempt window on an owner resume or a janitor budget-build", () => {
    const attempts = Array.from({ length: 10 }, (_, index) => attempt(index + 1, 1 + index));
    const resumed = [...attempts, { id: 11, body: "/factory resume", user: { login: owner } }];
    expect(attemptWindowStart(resumed, owner, janitor)).toBe(11);
    expect(issueAttemptsUsed("59", resumed, 11)).toBe(0);
    expect(issueBudget("59", "<!-- factory:issue-attempt:59:2:1 -->", owner,
      { attemptsPerTask: 10, issuesPerDay: 100 }, resumed, [], janitor)).toBeNull();

    const pin = "a".repeat(40);
    const renewed = [...attempts, budget(pin, janitor, 20)];
    expect(attemptWindowStart(renewed, owner, janitor)).toBe(20);
    expect(issueBudget("59", "<!-- factory:issue-attempt:59:2:1 -->", owner,
      { attemptsPerTask: 10, issuesPerDay: 100 }, renewed, [], janitor)).toBeNull();
  });
});
