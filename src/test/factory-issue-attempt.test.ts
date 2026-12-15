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
    const marker = (runId: number) => ({ id: runId, body: `<!-- factory:issue-attempt:59:${runId}:1 -->`, user: { login: "github-actions[bot]" } });
    expect(issueBudget("59", record, owner, limits, [], [marker(1), marker(2)], janitor)).toBe("Daily issue budget exhausted");
    expect(issueBudget("59", record, owner, limits, [], [marker(1)], janitor)).toBeNull();
    const forged = { id: 99, body: "<!-- factory:issue-attempt:59:99:1 -->", user: { login: "outside-contributor" } };
    expect(issueBudget("59", record, owner, limits, [], [marker(1), forged], janitor)).toBeNull();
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
