/**
 * "Awaiting a decision … no human in 7 days" was posted after about a day.
 * The threshold was an instruction to an agent; it is now arithmetic, here.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  type BlockedIssue,
  decideNudge,
  isBot,
  NUDGE_AFTER_MS,
  NUDGE_MARKER,
  nudgeBody,
} from "../../scripts/factory/blocked-nudge";
import { describeAgentOutcome, preservedNote } from "../../scripts/factory/deliver";
import { roleLogin } from "../../scripts/factory/config.mjs";

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-29T12:00:00Z");
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

function issue(over: Partial<BlockedIssue> = {}): BlockedIssue {
  return {
    number: 1785,
    blockedAt: ago(8),
    comments: [{ body: "**Blocked.** The run ended without a deliverable Change.", createdAt: ago(8), author: "convocarados-factory" }],
    ...over,
  };
}

describe("a Blocked Issue is nudged after seven quiet days, not before", () => {
  it("waits when it was blocked a day ago — the bug", () => {
    const v = decideNudge(issue({ blockedAt: ago(1), comments: [] }), NOW);
    expect(v.nudge).toBe(false);
    expect(v.reason).toContain("under the 7");
  });

  it("waits at six days and nudges at seven", () => {
    expect(decideNudge(issue({ blockedAt: ago(6.99), comments: [] }), NOW).nudge).toBe(false);
    expect(decideNudge(issue({ blockedAt: new Date(NOW - NUDGE_AFTER_MS).toISOString(), comments: [] }), NOW).nudge).toBe(true);
  });

  it("does not take the factory's own comments for a human's", () => {
    const comments = [
      { body: "factory: claiming", createdAt: ago(0.5), author: "convocarados-factory" },
      { body: "report", createdAt: ago(1), author: "app/convocarados-factory" },
      { body: "x", createdAt: ago(0.1), author: "github-actions[bot]" },
    ];
    expect(decideNudge(issue({ comments }), NOW).nudge).toBe(true);
  });

  it("restarts the clock on a human's comment", () => {
    const comments = [{ body: "looking at it", createdAt: ago(2), author: "Cabeda" }];
    const v = decideNudge(issue({ comments }), NOW);
    expect(v.nudge).toBe(false);
  });

  it("asks once per quiet period, and again after the next human reply goes quiet", () => {
    const asked = { body: nudgeBody(issue(), NOW), createdAt: ago(1), author: "convocarados-factory" };
    expect(decideNudge(issue({ comments: [asked] }), NOW).nudge).toBe(false);

    // A person answered nine days ago; the nudge predates that answer, so a
    // fresh quiet period has run its seven days and may be asked about again.
    const olderAsk = { ...asked, createdAt: ago(12) };
    const reply = { body: "later", createdAt: ago(9), author: "Cabeda" };
    expect(decideNudge(issue({ blockedAt: ago(14), comments: [olderAsk, reply] }), NOW).nudge).toBe(true);
  });

  it("fails closed when it cannot tell when the Issue was blocked", () => {
    const v = decideNudge(issue({ blockedAt: null }), NOW);
    expect(v.nudge).toBe(false);
    expect(v.reason).toContain("cannot tell");
  });

  it("classifies the factory's identities as bots and a person as not", () => {
    for (const bot of ["convocarados-factory", "app/convocarados-factory", "convocarados-factory[bot]", "dependabot[bot]", roleLogin("janitor"), roleLogin("janitor").replace(/\[bot\]$/, ""), ""]) {
      expect(isBot(bot), bot).toBe(true);
    }
    expect(isBot("Cabeda")).toBe(false);
  });

  it("marks the comment so it can be found again", () => {
    expect(nudgeBody(issue(), NOW)).toContain(NUDGE_MARKER);
    expect(nudgeBody(issue(), NOW)).toContain("8 days");
  });

  it("reports the quiet window, not the time since the label was applied", () => {
    // Blocked 14 days ago, but a person replied 9 days ago: the interval it may
    // honestly quote is 9, and claiming 14 would read as if the reply were ignored.
    const comments = [{ body: "looking at it", createdAt: ago(9), author: "Cabeda" }];
    const body = nudgeBody(issue({ blockedAt: ago(14), comments }), NOW);
    expect(body).toContain("9 days");
    expect(body).not.toContain("14 days");
  });
});

describe("the janitor's nudge is code, not a prompt", () => {
  const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");

  it("runs the script in the janitor job and tells the agent not to do it", () => {
    const doc = parse(read(".github/workflows/factory-janitor.yml")) as {
      jobs: Record<string, { steps: Array<{ name?: string; run?: string }> }>;
    };
    const run = doc.jobs.janitor.steps.map((s) => s.run ?? "").join("\n");
    expect(run).toContain("node scripts/factory/blocked-nudge.ts");
    expect(read(".opencode/agents/janitor.md")).toContain("blocked-nudge.ts");
    expect(read(".opencode/agents/janitor.md")).not.toContain("no human comment in 7 days, comment once");
  });
});

describe("a Blocked comment says how the agent step ended", () => {
  it("names a failure, a cancel, a skip, and a clean exit with no handoff", () => {
    expect(describeAgentOutcome("failure\n")).toContain("failed");
    expect(describeAgentOutcome("cancelled")).toContain("cancelled");
    expect(describeAgentOutcome("skipped")).toContain("skipped");
    expect(describeAgentOutcome("success")).toContain("left no handoff");
  });

  it("does not call a deliberate Blocked handoff missing work", () => {
    // success + status=blocked + a real branch: the branch was pushed, so the
    // note must not contradict the sentence above it.
    const note = preservedNote("factory/1785-do-the-thing", "success");
    expect(note).toContain("work is preserved on `factory/1785-do-the-thing`");
    expect(note).not.toContain("left no handoff");
  });

  it("says nothing when the workflow did not record it", () => {
    expect(describeAgentOutcome(null)).toBe("");
    expect(describeAgentOutcome("")).toBe("");
    expect(describeAgentOutcome("weird")).toBe("");
  });

  it("is recorded by both agent workflows from the step's own outcome", () => {
    for (const file of [".github/workflows/factory-fix.yml", ".github/workflows/factory-issue.yml"]) {
      const raw = read(file);
      expect(raw, file).toContain("steps.agent.outcome");
      // factory-fix.yml records it inline at the strict path; factory-issue.yml
      // feeds it through its packaging steps into the staged handoff (the
      // recording itself is execution-covered by factory-candidate-packaging).
      if (file.endsWith("factory-fix.yml")) expect(raw, file).toContain(".factory-handoff/agent-outcome");
      else expect(raw, file).toMatch(/agent-outcome/);
      // `outcome`, not `conclusion`: `continue-on-error` rewrites the latter to success.
      expect(raw, file).not.toContain("steps.agent.conclusion");
    }
  });

  function read(file: string) {
    return readFileSync(path.join(process.cwd(), file), "utf8");
  }
});
