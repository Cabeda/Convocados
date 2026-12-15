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
