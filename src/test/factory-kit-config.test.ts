import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../../factory-kit/src/config.ts";
import type { ConfigIssue } from "../../factory-kit/src/types.ts";

const example = readFileSync(new URL("../../factory-kit/examples/factory.yaml", import.meta.url), "utf8");

/** Every issue path/message pair, so a test can assert on a specific problem. */
function issuesOf(text: string): ConfigIssue[] {
  try {
    loadConfig(text);
  } catch (error) {
    if (error instanceof ConfigError) return error.issues;
    throw error;
  }
  throw new Error("expected the config to be rejected");
}

function edit(from: string, to: string): string {
  const next = example.replace(from, to);
  if (next === example) throw new Error(`fixture edit did not apply: ${from}`);
  return next;
}

describe("pipeline config", () => {
  it("accepts the shipped example and applies the defaults", () => {
    const config = loadConfig(example);
    expect(config.version).toBe(1);
    expect(config.vcs.repo).toBe("owner/name");
    expect(config.agents.implementer.provider).toBe("anthropic");
    expect(config.agents.reviewer.model).toBe("gpt-5.1-codex");
    expect(config.pipeline.gates.map((g) => g.name)).toEqual(["lint", "types", "tests", "e2e"]);
    expect(config.pipeline.gates[3].when).toEqual({ kind: "diff", pattern: "^(src/pages/|e2e/)" });
    expect(config.pipeline.scope).toEqual({ maxLines: 400, maxFiles: 20 });
    expect(config.review).toEqual({
      maxRounds: 3, requireBodyMatchesDiff: true, approveAs: "reviewer",
      submit: "comment", onExhausted: "needs-human",
    });
    expect(config.pipeline.admission).toEqual({ maxActive: 4, activeHours: 2 });
    expect(config.pipeline.rebase).toBe("auto");
    expect(config.pipeline.reconcile).toEqual({ closeStaleSweeperIssues: true });
    expect(config.issues.labels.blocked).toBe("agent:blocked");
  });

  it("reports the file, not a stack trace, when the YAML is malformed", () => {
    const issues = issuesOf("version: 1\ngoal: [unclosed");
    expect(issues[0].path).toBe("<yaml>");
  });

  it.each([
    ["missing goal", edit("goal: AGENTS.md\n", ""), "goal"],
    ["unknown provider", edit("provider: anthropic", "provider: claud"), "agents.implementer.provider"],
    ["unknown harness", edit("harness: opencode", "harness: openclaw"), "agents.implementer.harness"],
    ["bad repo", edit("repo: owner/name", "repo: not-a-repo"), "vcs.repo"],
    ["duplicate label", edit("blocked: agent:blocked", "blocked: agent:ready"), "issues.labels"],
  ])("rejects %s", (_label, text, path) => {
    const issues = issuesOf(text);
    expect(issues.map((i) => i.path)).toContain(path);
  });

  it("requires a command for a custom harness", () => {
    const issues = issuesOf(edit("harness: opencode", "harness: custom"));
    expect(issues.map((i) => i.path)).toContain("agents.implementer.harnessCommand");
  });

  it("refuses one App for both actors, because GitHub refuses self-approval", () => {
    const issues = issuesOf(edit("submit: comment", "submit: review"));
    const issue = issues.find((i) => i.path.startsWith("vcs.actors.reviewer"));
    expect(issue?.message).toContain("different GitHub App");
  });

  it("supports one shared App in comment mode with an omitted reviewer override", () => {
    const config = loadConfig(example);
    expect(config.vcs.actors.reviewer).toEqual(config.vcs.actors.implementer);
    expect(config.review.submit).toBe("comment");
  });

  it("allows explicit shared credentials in comment mode but rejects malformed overrides", () => {
    const shared = edit("    implementer: { appIdSecret: FACTORY_APP_ID, appKeySecret: FACTORY_APP_KEY }", "    implementer: { appIdSecret: FACTORY_APP_ID, appKeySecret: FACTORY_APP_KEY }\n    reviewer: { appIdSecret: FACTORY_APP_ID, appKeySecret: FACTORY_APP_KEY }");
    expect(loadConfig(shared).vcs.actors.reviewer).toEqual(loadConfig(shared).vcs.actors.implementer);
    expect(issuesOf(shared.replace("    reviewer: { appIdSecret: FACTORY_APP_ID, appKeySecret: FACTORY_APP_KEY }", "    reviewer: null"))
      .map(i => i.path)).toContain("vcs.actors.reviewer");
  });

  it("moves only the reviewer to a separate identity for native approvals", () => {
    const separate = example.replace("    implementer: { appIdSecret: FACTORY_APP_ID, appKeySecret: FACTORY_APP_KEY }", "    implementer: { appIdSecret: FACTORY_APP_ID, appKeySecret: FACTORY_APP_KEY }\n    reviewer: { appIdSecret: REV_APP_ID, appKeySecret: REV_APP_KEY }")
      .replace("submit: comment", "submit: review");
    expect(loadConfig(separate).vcs.actors.reviewer).toEqual({ appIdSecret: "REV_APP_ID", appKeySecret: "REV_APP_KEY" });
    expect(loadConfig(separate).review.submit).toBe("review");
    expect(issuesOf(separate.replace("appKeySecret: REV_APP_KEY", "appKeySecret: FACTORY_APP_KEY"))
      .some(i => i.message.includes("shared App"))).toBe(true);
  });

  it("requires at least one gate and unique names", () => {
    const empty = issuesOf(example.replace(/ {2}gates:\n(?: {4}- .*\n)+/, "  gates: []\n"));
    expect(empty.map((i) => i.path)).toContain("pipeline.gates");

    const missing = issuesOf(example.replace(/ {2}gates:\n(?: {4}- .*\n)+/, ""));
    expect(missing.map((i) => i.path)).toContain("pipeline.gates");

    const duplicate = issuesOf(edit("{ name: types, run: pnpm typecheck }", "{ name: lint, run: pnpm typecheck }"));
    expect(duplicate.some((i) => i.message.includes("duplicate gate name"))).toBe(true);
  });

  it.each([
    ["an unknown top-level key", edit("goal: AGENTS.md", "goal: AGENTS.md\ngoalPath: x"), "goalPath"],
    ["an unknown nested key", edit("    maxSteps: 80", "    maxStep: 80"), "agents.implementer.maxStep"],
    ["an unknown gate key", edit("run: pnpm typecheck", "cmd: pnpm typecheck"), "pipeline.gates[1].cmd"],
    ["a non-object review", example.replace(/review:\n(?: {2}.*\n)+/, "review: 3\n"), "review"],
    ["a tracker we have no adapter for", edit("tracker: github", "tracker: gitlab"), "issues.tracker"],
    ["a zero line cap", edit("maxLines: 400", "maxLines: 0"), "pipeline.scope.maxLines"],
    ["an empty branch prefix", edit("branchPrefix: feat/agent-", 'branchPrefix: ""'), "pipeline.branchPrefix"],
    [
      "a gatedPaths string instead of a list",
      example.replace(/ {2}gatedPaths:\n(?: {4}(?:- .*|#.*)\n)+/, "  gatedPaths: prisma/migrations/**\n"),
      "pipeline.gatedPaths",
    ],
    ["an unknown submit value", edit("submit: comment", "submit: comment-only"), "review.submit"],
    [
      "a quoted boolean",
      edit("requireBodyMatchesDiff: true", 'requireBodyMatchesDiff: "false"'),
      "review.requireBodyMatchesDiff",
    ],
    [
      "a YAML-1.1 no",
      edit("closeStaleSweeperIssues: true", "closeStaleSweeperIssues: no"),
      "pipeline.reconcile.closeStaleSweeperIssues",
    ],
    ["an empty diff operand", edit('when: "diff:^(src/pages/|e2e/)"', 'when: "diff:"'), "pipeline.gates[3].when"],
    ["an empty dir operand", edit('when: "diff:^(src/pages/|e2e/)"', 'when: "dir:"'), "pipeline.gates[3].when"],
  ])("rejects %s", (_label, text, path) => {
    expect(issuesOf(text).map((i) => i.path)).toContain(path);
  });

  it.each([
    ['when: "diff:^(src/pages/|e2e/)"', "pipeline.gates[3].when"],
    ["run: pnpm typecheck", "pipeline.gates[1].run"],
  ])("rejects a malformed gate at %s", (needle, path) => {
    const broken = needle.startsWith("when")
      ? edit(needle, 'when: "changed:src"')
      : edit(needle, 'run: ""');
    expect(issuesOf(broken).map((i) => i.path)).toContain(path);
  });

  it("honours the queue and handoff overrides", () => {
    const tuned = loadConfig(`
version: 1
goal: AGENTS.md
agents:
  implementer: { harness: opencode, provider: anthropic, model: m, apiKeySecret: A }
  reviewer: { harness: opencode, provider: openai, model: m, apiKeySecret: B }
vcs:
  host: github
  repo: owner/name
  actors:
    implementer: { appIdSecret: IMPL_ID, appKeySecret: IMPL_KEY }
    reviewer: { appIdSecret: REV_ID, appKeySecret: REV_KEY }
pipeline:
  rebase: off
  admission: { maxActive: 2, activeHours: 6 }
  reconcile: { closeStaleSweeperIssues: false }
  gates: [{ name: tests, run: pnpm test }]
review: { maxRounds: 5, submit: comment, onExhausted: stop }
issues:
  tracker: github
  labels: { ready: agent:ready, blocked: agent:blocked, inReview: agent:in-review }
`);
    expect(tuned.pipeline.rebase).toBe("off");
    expect(tuned.pipeline.admission).toEqual({ maxActive: 2, activeHours: 6 });
    expect(tuned.pipeline.reconcile).toEqual({ closeStaleSweeperIssues: false });
    expect(tuned.review).toMatchObject({ maxRounds: 5, submit: "comment", onExhausted: "stop" });
  });

  it("accepts the three condition forms and rejects anything else", () => {
    const go = (when: string) =>
      loadConfig(edit('when: "diff:^(src/pages/|e2e/)"', `when: ${when}`)).pipeline.gates[3].when;
    expect(go("always")).toEqual({ kind: "always" });
    expect(go('"dir:e2e"')).toEqual({ kind: "dir", prefix: "e2e" });
    expect(go('"diff:^src/"')).toEqual({ kind: "diff", pattern: "^src/" });
  });
});
