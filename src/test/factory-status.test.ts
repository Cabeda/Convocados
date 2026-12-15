import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { formatFactoryStatus, type StatusPull } from "../../scripts/factory/status-view.ts";
import { fetchFactoryStatus } from "../../scripts/factory/status.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

const early = "2026-12-01T10:00:00Z";
const late = "2026-12-02T10:00:00Z";
const head = "a".repeat(40);
const policy = {
  owner: "Cabeda", reviewer: "convocados-master", roundBudget: 3,
  attemptWriters: ["Cabeda", "convocados-master[bot]"],
  readyLabel: "ready-for-agent", waitingLabels: ["needs-human", "factory:blocked"],
};

function pull(number: number, patch: Partial<StatusPull> = {}): StatusPull {
  return {
    number, createdAt: late, updatedAt: late, labels: [], headRefName: "factory/12-work",
    headRefOid: head, isDraft: false, isCrossRepository: false,
    mergeable: "MERGEABLE", reviewDecision: "", ...patch,
  };
}

describe("factory status", () => {
  it("shows mutually exclusive PR states and the admission queue without double counting", () => {
    const output = formatFactoryStatus({
      pulls: [
        pull(30), pull(31, { verdict: "approved", createdAt: early }),
        pull(32, { verdict: "refused", roundsLeft: 2 }),
        pull(33, { verdict: "refused", roundsLeft: 0 }),
        pull(34, { labels: ["needs-human"], mergeable: "CONFLICTING" }),
        pull(35, { mergeable: "CONFLICTING" }), pull(36, { isDraft: true }),
        pull(37, { headRefName: "feat/manual", reviewDecision: "CHANGES_REQUESTED" }),
        pull(38, { isCrossRepository: true, headRefName: "factory/15-some-fork" }),
      ],
      issues: [
        { number: 12, createdAt: early, labels: [] },
        { number: 13, createdAt: early, labels: ["factory:blocked"] },
        { number: 15, createdAt: late, labels: [] },
        { number: 14, createdAt: late, labels: [] },
      ],
    }, policy.waitingLabels);
    expect(output.split("\n").map(line => line.replace(/ {2,}/g, " "))).toEqual([
      "Factory status Count Items",
      "Awaiting review 2 #30, #38",
      "Refused (rounds left) 1 #32 (2 left)",
      "Approved / unmerged 1 #31",
      "Needs human 3 #33, #34, #37",
      "Conflicting 1 #35",
      "Draft 1 #36",
      "Ready issue queue depth 2 #14, #15",
      "Ready label, but held 1 #13",
      "Ready label, with open PR 1 #12",
      "Oldest waiting item 1 Issue #13 (2026-12-01T10:00:00Z)",
    ]);
  });

  it("reports an empty queue without inventing a waiting item", () => {
    const output = formatFactoryStatus({ pulls: [], issues: [] }, policy.waitingLabels);
    expect(output).toMatch(/Ready issue queue depth\s+0\s+—/);
    expect(output).toMatch(/Oldest waiting item\s+0\s+—/);
  });

  it("uses only the configured review publisher on the captured head and counts rounds after an owner resume", () => {
    const otherHead = "b".repeat(40);
    const check = (id: number, title: string, app = policy.reviewer, sha = head) => ({
      id, head_sha: sha, name: "Factory Review", status: "completed",
      app: { slug: app }, conclusion: title === "approve" ? "success" : "failure", output: { title },
    });
    const issue = { number: 8, createdAt: early, labels: [{ name: policy.readyLabel }] };
    const calls: string[][] = [];
    const output = fetchFactoryStatus("Cabeda/Convocados", policy, args => {
      calls.push(args);
      if (args[0] === "pr") return JSON.stringify([{ ...pull(30), labels: [] }]);
      if (args[0] === "issue") return JSON.stringify([issue]);
      if (args[1].includes("check-runs")) {
        return [
          check(1, "approve"), check(2, "refuse"),
          check(3, "approve", "someone-else"), check(4, "approve", policy.reviewer, otherHead),
        ].map(value => JSON.stringify(value)).join("\n");
      }
      const attempt = "factory: attempt <review> (1/3)";
      return [
        { user: { login: "convocados-master[bot]" }, body: attempt },
        { user: { login: "Cabeda" }, body: "/factory resume" },
        { user: { login: "convocados-master[bot]" }, body: attempt },
        { user: { login: "outsider" }, body: "/factory resume" },
        { user: { login: "outsider" }, body: attempt },
        { id: 100, user: { login: "convocados-master[bot]" },
          body: `<!-- factory:findings -->\n<!-- factory:verdict:refuse -->\n<!-- factory:reviewed:${head}:${"f".repeat(64)} -->` },
      ].map(value => JSON.stringify(value)).join("\n");
    });
    expect(output.pulls[0]).toMatchObject({ verdict: "refused", roundsLeft: 2 });
    expect(output.issues[0]?.labels).toEqual(["ready-for-agent"]);
    expect(calls.map(args => args[0])).toEqual(["pr", "issue", "api", "api"]);
    expect(calls.slice(2).every(args => args.includes("--paginate"))).toBe(true);
    expect(calls[2][1]).toContain(`/commits/${head}/check-runs?`);
  });

  it("does not promote a stale approval when the current review is incomplete", () => {
    const output = fetchFactoryStatus("Cabeda/Convocados", policy, args => {
      if (args[0] === "pr") return JSON.stringify([pull(30, { reviewDecision: "APPROVED" })]);
      if (args[0] === "issue") return "[]";
      return [
        { id: 1, conclusion: "success", output: { title: "approve" } },
        { id: 2, conclusion: "failure", output: { title: "Review incomplete" } },
      ].map(value => JSON.stringify({
        ...value, name: "Factory Review", head_sha: head, status: "completed", app: { slug: policy.reviewer },
      })).join("\n");
    });
    expect(output.pulls[0]?.verdict).toBe("pending");
    expect(formatFactoryStatus(output, policy.waitingLabels)).toMatch(/Awaiting review\s+1\s+#30/);
  });

  it("does not print a partial snapshot when a list reaches its limit", () => {
    expect(() => fetchFactoryStatus("Cabeda/Convocados", policy, () => JSON.stringify(Array(1_000).fill(null))))
      .toThrow("GitHub list is incomplete");
  });

  it("fails rather than presenting empty data when GitHub is unavailable", () => {
    expect(() => fetchFactoryStatus("Cabeda/Convocados", policy, () => { throw new Error("offline"); }))
      .toThrow("offline");
    expect(() => fetchFactoryStatus("--repo", policy, () => "[]")).toThrow("Invalid GitHub repository");
  });
});

it("reports an owner-bound refusal as Needs human despite spare rounds", () => {
  const marker = (sha: string) => `<!-- factory:verdict:refuse -->\n<!-- factory:reviewed:${sha}:${"f".repeat(64)} -->`;
  const result = fetchFactoryStatus("Cabeda/Convocados", policy, args => {
    if (args[0] === "pr") return JSON.stringify([pull(30)]);
    if (args[0] === "issue") return "[]";
    if (args[1].includes("check-runs")) {
      return JSON.stringify({
        id: 1, head_sha: head, name: "Factory Review", status: "completed", conclusion: "failure",
        app: { slug: policy.reviewer }, output: { title: "refuse" },
      });
    }
    const bot = { login: "convocados-master[bot]" };
    return [
      { id: 1, user: bot, body: `<!-- factory:findings -->\n${marker(head)}` },
      { id: 2, user: bot, body: marker(head) },
      { id: 3, user: bot, body: `<!-- factory:findings -->\n${marker("b".repeat(40))}` },
      { id: 4, user: { login: "outsider" }, body: `<!-- factory:findings -->\n${marker(head)}` },
    ].map(comment => JSON.stringify(comment)).join("\n");
  });
  expect(formatFactoryStatus(result, policy.waitingLabels)).toMatch(/Needs human\s+1\s+#30/);
});

describe("factory CLI entry points resolve the ready label through config", () => {
  const fakeGh = (dir: string, body: string[]) => {
    writeFileSync(join(dir, "gh"), ["#!/usr/bin/env bash", ...body].join("\n"), { mode: 0o755 });
    chmodSync(join(dir, "gh"), 0o755);
  };
  const spawnCli = (dir: string, script: string, extra: Record<string, string>) => spawnSync(
    process.execPath, [join(repoRoot, "scripts/factory", script)],
    {
      cwd: repoRoot, encoding: "utf8",
      env: {
        ...process.env, PATH: `${dir}:${process.env.PATH}`,
        GITHUB_REPOSITORY: "Cabeda/Convocados", ...extra,
      },
    },
  );

  it("backlog-report counts a custom-ready issue as offered under a padded var", () => {
    const dir = mkdtempSync(join(tmpdir(), "factory-backlog-"));
    try {
      fakeGh(dir, [
        'case "$*" in',
        '  *"/issues?state=open"*) printf "%s" "$ISSUES_JSON" ;;',
        '  *"/pulls?state=open"*) printf "%s" "$PULLS_JSON" ;;',
        '  *) echo "unexpected: $*" >&2; exit 1 ;;',
        "esac",
      ]);
      const result = spawnCli(dir, "backlog-report.ts", {
        FACTORY_READY_LABEL: " custom-ready ",
        ISSUES_JSON: JSON.stringify([[{ number: 88, labels: [{ name: "custom-ready" }] }]]),
        PULLS_JSON: JSON.stringify([[]]),
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("| Offered to factory | 1 |");
      const whitespace = spawnCli(dir, "backlog-report.ts", {
        FACTORY_READY_LABEL: "   ",
        ISSUES_JSON: JSON.stringify([[{ number: 88, labels: [{ name: "ready-for-agent" }] }]]),
        PULLS_JSON: JSON.stringify([[]]),
      });
      expect(whitespace.status, whitespace.stderr).toBe(0);
      expect(whitespace.stdout).toContain("| Offered to factory | 1 |");
      const customBlocked = spawnCli(dir, "backlog-report.ts", {
        FACTORY_READY_LABEL: " custom-ready ", FACTORY_BLOCKED_LABEL: " custom:blocked ",
        ISSUES_JSON: JSON.stringify([[{ number: 88, labels: [{ name: "custom:blocked" }] }]]),
        PULLS_JSON: JSON.stringify([[]]),
      });
      expect(customBlocked.status, customBlocked.stderr).toBe(0);
      expect(customBlocked.stdout).toContain("| Hold to diagnose | 1 |");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("status queries the trimmed custom ready label under a padded var", () => {
    const dir = mkdtempSync(join(tmpdir(), "factory-status-cli-"));
    const calls = join(dir, "calls.log");
    try {
      writeFileSync(calls, "");
      fakeGh(dir, [
        'printf "%s\\n" "$*" >> "$CALLS"',
        'echo "[]"',
      ]);
      const result = spawnCli(dir, "status.ts", {
        CALLS: calls, FACTORY_READY_LABEL: " custom-ready ",
      });
      expect(result.status, result.stderr).toBe(0);
      const recorded = readFileSync(calls, "utf8");
      expect(recorded).toContain("issue list --repo Cabeda/Convocados --state open --label custom-ready");
      expect(recorded).not.toContain("--label  custom-ready");
      writeFileSync(calls, "");
      const whitespace = spawnCli(dir, "status.ts", {
        CALLS: calls, FACTORY_READY_LABEL: "   ",
      });
      expect(whitespace.status, whitespace.stderr).toBe(0);
      expect(readFileSync(calls, "utf8")).toContain("--label ready-for-agent");
      fakeGh(dir, [
        'printf "%s\\n" "$*" >> "$CALLS"',
        'case "$1" in',
        '  pr) echo "[]" ;;',
        '  *) printf "%s" "$ISSUES_JSON" ;;',
        "esac",
      ]);
      writeFileSync(calls, "");
      const customBlocked = spawnCli(dir, "status.ts", {
        CALLS: calls, FACTORY_BLOCKED_LABEL: " custom:blocked ",
        ISSUES_JSON: JSON.stringify([{ number: 9, createdAt: "2026-12-11T00:00:00Z", labels: [{ name: "custom:blocked" }] }]),
      });
      expect(customBlocked.status, customBlocked.stderr).toBe(0);
      expect(customBlocked.stdout).toMatch(/Ready label, but held\s+1\s+#9/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
