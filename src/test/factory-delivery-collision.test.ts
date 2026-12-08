import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const publisher = path.join(process.cwd(), "scripts/factory/deliver.ts");

function fixture(options: { openPr?: boolean; rejectPush?: boolean; runId?: string; hookEnv?: boolean } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "factory-collision-"));
  const remote = path.join(root, "remote.git");
  const producer = path.join(root, "producer");
  const delivery = path.join(root, "delivery");
  const handoff = path.join(root, "handoff");
  const branch = "factory/1796-month-end";
  // Git hooks export GIT_DIR (and sometimes GIT_WORK_TREE). Letting those
  // reach `git init --bare` would reconfigure the caller's repository.
  const inherited = { ...process.env, ...(options.hookEnv ? {
    GIT_DIR: path.join(root, "hook.git"), GIT_WORK_TREE: path.join(root, "hook-worktree"),
  } : {}) };
  const isolatedEnv = Object.fromEntries(Object.entries(inherited)
    .filter(([key]) => !key.startsWith("GIT_")));
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...isolatedEnv, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" },
  }).trim();
  mkdirSync(producer);
  mkdirSync(handoff);
  mkdirSync(path.join(root, "bin"));
  git(root, "init", "--bare", "--initial-branch=main", remote);
  git(producer, "init", "--initial-branch=main");
  writeFileSync(path.join(producer, "base"), "base");
  git(producer, "add", ".");
  git(producer, "commit", "-m", "base");
  git(producer, "remote", "add", "origin", remote);
  git(producer, "push", "origin", "main");
  git(producer, "switch", "-c", branch);
  writeFileSync(path.join(producer, "old"), "preserved historical work");
  git(producer, "add", ".");
  git(producer, "commit", "-m", "historical work");
  const historical = git(producer, "rev-parse", "HEAD");
  if (!options.rejectPush) git(producer, "push", "origin", branch);
  git(producer, "switch", "main");
  git(producer, "branch", "-D", branch);
  git(producer, "switch", "-c", branch);
  writeFileSync(path.join(producer, "new"), "validated rebuilt work");
  git(producer, "add", ".");
  git(producer, "commit", "-m", "rebuilt work");
  const rebuilt = git(producer, "rev-parse", "HEAD");
  git(producer, "bundle", "create", path.join(handoff, "change.bundle"), `main..${branch}`);
  git(root, "clone", remote, delivery);
  if (options.rejectPush) writeFileSync(path.join(remote, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  for (const [file, value] of Object.entries({ status: "review", branch, title: "fix: month end", "pr-body.md": "Fixes #1796", "comment.md": "Gate 1 green" })) {
    writeFileSync(path.join(handoff, file), value);
  }
  const trace = path.join(root, "calls");
  writeFileSync(path.join(root, "bin", "gh"), `#!/bin/sh
printf '%s\\n' "$*" >> "$TRACE"
case "$1 $2" in
  "pr list") if [ "$OPEN_PR" = true ]; then echo 42; fi ;;
  "pr create") echo https://github.com/example/repo/pull/43 ;;
esac
exit 0
`, { mode: 0o700 });
  return {
    branch, historical, rebuilt,
    run: () => execFileSync(process.execPath, [publisher], { cwd: delivery, encoding: "utf8", stdio: "pipe",
      env: { ...isolatedEnv, PATH: `${path.join(root, "bin")}:${process.env.PATH}`, TRACE: trace,
        OPEN_PR: String(options.openPr ?? false), GITHUB_RUN_ID: options.runId ?? "47552308664",
        ISSUE: "1796", HANDOFF_DIR: handoff } }),
    ref: (name: string) => git(remote, "rev-parse", "--verify", `refs/heads/${name}`),
    calls: () => readFileSync(trace, "utf8"),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe("delivery of rebuilt historical branches", () => {
  it.each([false, true])("preserves historical work and publishes the rebuilt commit (hook environment: %s)", (hookEnv) => {
    const f = fixture({ hookEnv });
    try {
      f.run();
      expect(f.ref(f.branch)).toBe(f.historical);
      expect(f.ref(`${f.branch}-delivery-47552308664`)).toBe(f.rebuilt);
      expect(f.calls()).toContain(`--head ${f.branch}-delivery-47552308664`);
      expect(f.calls()).not.toContain("--add-label factory:blocked");
    } finally { f.cleanup(); }
  });

  it.each([
    { name: "an existing open Change", options: { openPr: true } },
    { name: "an unrelated push rejection", options: { rejectPush: true } },
    { name: "an invalid run ID", options: { runId: "../unsafe" } },
  ])("fails closed for $name", ({ options }) => {
    const f = fixture(options);
    try {
      f.run();
      if (!options.rejectPush) expect(f.ref(f.branch)).toBe(f.historical);
      expect(() => f.ref(`${f.branch}-delivery-47552308664`)).toThrow();
      expect(f.calls()).not.toContain("pr create");
      expect(f.calls()).toContain("--add-label factory:blocked");
    } finally { f.cleanup(); }
  });
});
