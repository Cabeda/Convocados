import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { cleanGenerated, repairBody } from "../../scripts/factory/round-publication.ts";

const root = process.cwd();
const env = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, env: env(), encoding: "utf8" }).trim();
const commit = (message: string) => git("-c", "user.name=fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", message);
const body = (n = 7) => `## Summary\nCurrent behavior\n## Evidence\nActual regression output\n## Merge Danger\nTwo-way\nCloses #${n}\n`;
const target = { repository: "other-owner/consumer", pr: 11, head: "a".repeat(40) };

beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "factory-round-publication-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
function checkout() {
  mkdirSync(path.join(dir, "cache")); mkdirSync(path.join(dir, "scripts/factory"), { recursive: true });
  for (const file of ["scripts/factory/round-publication.ts", "scripts/factory/sync-round-branch.sh", "scripts/check-pr-closing-keyword.mjs"]) copyFileSync(path.join(root, file), path.join(dir, file));
  writeFileSync(path.join(dir, "cache/types.d.ts"), "base\n"); writeFileSync(path.join(dir, "app.ts"), "base\n");
  writeFileSync(path.join(dir, ".gitignore"), ".factory-handoff/\n");
  git("init", "-q", "-b", "main"); git("add", "."); commit("base");
  git("update-ref", "refs/remotes/origin/main", "HEAD"); git("switch", "-qc", "factory/7-fix");
  git("update-ref", "refs/remotes/origin/factory/7-fix", "HEAD");
  mkdirSync(path.join(dir, ".factory-handoff")); writeFileSync(path.join(dir, ".factory-handoff/pr-body.md"), body());
}
function packageRound(outcome = "success", validation = "success") {
  const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
  const script = workflow.jobs.round.steps.find((step: { name?: string }) => step.name === "Package the round").run
    .replaceAll("${{ needs.ledger.outputs.branch }}", "factory/7-fix").replaceAll("${{ needs.ledger.outputs.pr }}", "11")
    .replaceAll("${{ steps.validation.outcome }}", validation);
  execFileSync("bash", ["-euc", script], { cwd: dir, env: { ...env(), AGENT_OUTCOME: outcome, FACTORY_GENERATED_PATHS: '["cache/types.d.ts"]' }, stdio: "pipe" });
}

describe("repair publication follows validated work", () => {
  it("keeps body transport behind trusted policy, a read-only model token and the stale-round guard", () => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const steps = workflow.jobs.round.steps;
    const index = (name: string) => steps.findIndex((step: { name?: string }) => step.name === name);
    expect(index("Select the trusted OpenCode release")).toBeLessThan(index("Check out the Change"));
    expect(steps[index("Select the trusted OpenCode release")].run).toContain("loadConfig().workspace?.generatedPaths");
    expect(JSON.parse(steps[index("Mint a token for the round")].with.permissions)).toEqual({ contents: "read", pull_requests: "read", issues: "read", actions: "read" });
    const push = workflow.jobs.push.steps.find((step: { run?: string }) => step.run?.includes("round-publication.ts publish-body")).run;
    expect(push.indexOf("repair-state.ts check")).toBeLessThan(push.indexOf("round-publication.ts publish-body"));
    expect(push.indexOf("round-publication.ts publish-body")).toBeLessThan(push.indexOf('git push origin "$BRANCH"'));
    expect(push).not.toContain("git checkout");
  });
  it("removes regenerated cache noise while preserving the product fix and bundle", () => {
    checkout(); writeFileSync(path.join(dir, "app.ts"), "fixed\n"); writeFileSync(path.join(dir, "cache/types.d.ts"), "old noise\n");
    git("add", "."); commit("model fix"); writeFileSync(path.join(dir, "cache/types.d.ts"), "gate regenerated\n");
    packageRound();
    expect(readFileSync(path.join(dir, "cache/types.d.ts"), "utf8")).toBe("base\n");
    expect(readFileSync(path.join(dir, "app.ts"), "utf8")).toBe("fixed\n");
    expect(git("diff", "origin/main", "--name-only")).toBe("app.ts");
    expect(git("bundle", "list-heads", ".factory-handoff/round.bundle")).toContain("refs/heads/factory/7-fix");
  });
  it("moves nothing for a description-only repair", () => {
    checkout(); const previous = git("rev-parse", "HEAD"); packageRound();
    expect(git("rev-parse", "factory/7-fix")).toBe(previous);
    expect(git("diff", "origin/main", "--name-only")).toBe("");
    // The marker is what lets the writer publish the body against the captured
    // head and start the review the missing push event would have started.
    expect(readFileSync(path.join(dir, ".factory-handoff/validated"), "utf8")).toBe("validated\n");
    expect(() => git("bundle", "list-heads", ".factory-handoff/round.bundle")).toThrow();
  });
  it("marks only a validated round for publication", () => {
    checkout(); packageRound("success", "failure");
    expect(() => readFileSync(path.join(dir, ".factory-handoff/validated"), "utf8")).toThrow();
  });
  it.each(["success", "failure", "cancelled", "skipped"])("retains the actual agent outcome %s for trusted block reporting", outcome => {
    checkout(); packageRound(outcome);
    expect(readFileSync(path.join(dir, ".factory-handoff/agent-outcome"), "utf8")).toBe(`${outcome}\n`);
  });
  it.each([null, "cache/file", ["../app.ts"], ["/tmp/file"], [".git/config"], ["a\\b"], ["x\ny"]])("rejects unsafe configuration %j before invoking Git", paths => {
    const run = vi.fn(); expect(() => cleanGenerated(paths, "origin/main", run)).toThrow(); expect(run).not.toHaveBeenCalled();
  });
  it("requires tracked base files and rejects symlinks", () => {
    checkout(); const run = (_command: string, args: string[]) => git(...args);
    expect(() => cleanGenerated(["missing.ts"], "origin/main", run)).toThrow("tracked");
    symlinkSync("app.ts", path.join(dir, "link")); git("add", "link"); commit("link");
    expect(() => cleanGenerated(["link"], "HEAD", run)).toThrow("regular");
  });
  it("validates descriptions and preserves closing references before a head-bound metadata write", () => {
    writeFileSync(path.join(dir, "pr-body.md"), body());
    const run = vi.fn((_command: string, _args: string[]) => JSON.stringify({ body: body(), headRefOid: target.head }));
    repairBody(dir, target, run, false); expect(run).toHaveBeenCalledTimes(1);
    run.mockClear(); repairBody(dir, target, run, true);
    expect(run.mock.calls[1][0]).toBe("gh");
    expect(run.mock.calls[1][1]).toEqual(["pr", "edit", "11", "--repo", target.repository, "--body-file", path.join(dir, "pr-body.md")]);
    for (const invalid of [body(8), "Closes #7", "", body().replace("Evidence", "Guesswork")]) {
      writeFileSync(path.join(dir, "pr-body.md"), invalid); run.mockClear();
      expect(() => repairBody(dir, target, run, true)).toThrow(); expect(run).toHaveBeenCalledTimes(1);
    }
  });
  it("publishes a body that closes nothing and applies the no-issue label itself", () => {
    const bare = "## Summary\nSlice of a larger Issue\n## Evidence\nRegression output\n## Merge Danger\nTwo-way\n";
    writeFileSync(path.join(dir, "pr-body.md"), bare);
    const run = vi.fn((_command: string, _args: string[]) => JSON.stringify({ body: bare, headRefOid: target.head }));
    repairBody(dir, target, run, false); expect(run).toHaveBeenCalledTimes(1);
    run.mockClear(); repairBody(dir, target, run, true);
    expect(run.mock.calls[1][1]).toContain("--body-file");
    expect(run.mock.calls[2][1]).toEqual(["pr", "edit", "11", "--repo", target.repository, "--add-label", "no-issue"]);
    // Dropping an existing closing reference still fails: nothing may be hidden.
    const run2 = vi.fn((_command: string, _args: string[]) => JSON.stringify({ body: body(), headRefOid: target.head }));
    expect(() => repairBody(dir, target, run2, true)).toThrow();
  });
  it("parks an unrelated blocker, escalating to the owner only when it is not pickable", () => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const step = workflow.jobs.push.steps.find((current: { run?: string }) => current.run?.includes("round-publication.ts publish-body"));
    expect(step.env.FACTORY_READY_LABEL).toBe("${{ vars.FACTORY_READY_LABEL }}");
    const publish = step.run;
    const failure = publish.slice(publish.indexOf('if [ "$ROUND_RESULT" != "success" ]'), publish.indexOf("kind="));
    expect(failure).toContain("blocker.md");
    expect(failure).toContain("factory:blocked-by:#");
    expect(failure).toContain('ready_label="${FACTORY_READY_LABEL:-ready-for-agent}"');
    expect(failure).toContain('grep -Fxq -- "$ready_label"');
    expect(failure).toContain("--add-label factory:blocked");
    expect(failure).not.toContain("no owner action needed");
    // Only the unpickable branch escalates: the ready branch leaves escalate
    // empty, and needs-human appears exactly once, inside the escalate guard.
    const branchStart = failure.indexOf('grep -Fxq -- "$ready_label"');
    const elseAt = failure.indexOf("else", branchStart);
    const readyBranch = failure.slice(branchStart, elseAt);
    expect(readyBranch).toContain('escalate=""');
    expect(readyBranch).not.toContain("needs-human");
    const ownerBranch = failure.slice(elseAt, failure.indexOf('if [ -n "$escalate" ]'));
    expect(ownerBranch).toContain("escalate=1");
    expect(ownerBranch).toContain("@$owner");
    expect(failure.match(/needs-human/g)).toHaveLength(1);
    const escalation = failure.slice(failure.indexOf('if [ -n "$escalate" ]'));
    expect(escalation).toContain("--add-label factory:blocked --add-label needs-human");
  });
  it("accepts the section headings in the casing the Change already uses", () => {
    writeFileSync(path.join(dir, "pr-body.md"), body().replace("## Merge Danger", "## Merge danger"));
    const run = vi.fn((_command: string, _args: string[]) => JSON.stringify({ body: body(), headRefOid: target.head }));
    repairBody(dir, target, run, true);
    expect(run.mock.calls[1][1]).toContain("--body-file");
  });
  it("retries a mechanical round on its remaining budget instead of holding it for the owner", () => {
    const workflow = parse(readFileSync(path.join(root, ".github/workflows/factory-fix-loop.yml"), "utf8"));
    const publish = workflow.jobs.push.steps.find((step: { run?: string }) => step.run?.includes("round-publication.ts publish-body")).run;
    const failure = publish.slice(publish.indexOf("# What failed decides who answers it"), publish.indexOf("if [ ! -f \"$HANDOFF_DIR/reply.md\" ]"));
    expect(failure).toContain("attempt.ts \"$PR\" review");
    expect(failure).toContain("factory:retry");
    expect(failure.indexOf("attempt.ts \"$PR\" review")).toBeLessThan(failure.indexOf("--add-label needs-human"));
  });
  it("rejects a changed head, missing description and symlink without publishing", () => {
    writeFileSync(path.join(dir, "pr-body.md"), body());
    const run = vi.fn((_command: string, _args: string[]) => JSON.stringify({ body: body(), headRefOid: "b".repeat(40) }));
    expect(() => repairBody(dir, target, run, true)).toThrow("head"); expect(run).toHaveBeenCalledTimes(1);
    rmSync(path.join(dir, "pr-body.md")); run.mockClear();
    expect(() => repairBody(dir, target, run, true)).toThrow(); expect(run).not.toHaveBeenCalled();
    writeFileSync(path.join(dir, "source"), body()); symlinkSync("source", path.join(dir, "pr-body.md"));
    expect(() => repairBody(dir, target, run, true)).toThrow("regular");
  });
});
