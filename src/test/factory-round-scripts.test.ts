/**
 * A round's work lands on the Change's own branch, and the agent action's
 * stray branch and PR are retired — without ever moving a branch that is not a
 * fast-forward, or touching one that is not the factory's.
 *
 * Real git, real shell, a fake `gh`: the failure these scripts answer is a
 * ref-and-bundle problem, which a mock of either would hide.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const scripts = path.resolve(__dirname, "../../scripts/factory");
const SYNC = path.join(scripts, "sync-round-branch.sh");
const RETIRE = path.join(scripts, "retire-stray-round-prs.sh");

let dir: string;

/**
 * The environment without git's own: a pre-push hook runs with GIT_DIR (and
 * friends) pointing at the real repository, which would send every `git` here
 * to it instead of to the throwaway repo.
 */
function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  return { ...env, ...extra };
}

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8", env: cleanEnv() }).trim();
}

function commit(file: string, message: string): string {
  writeFileSync(path.join(dir, file), `${message}\n`);
  git("add", file);
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
}

function run(script: string, args: string[], env: Record<string, string> = {}) {
  return spawnSync("bash", [script, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: cleanEnv(env),
  });
}

/** A checkout shaped like the round job's: `factory/1-work` with an origin tip. */
function roundCheckout(): { base: string; tip: string } {
  git("init", "-q", "-b", "main");
  const base = commit("a.txt", "base");
  git("switch", "-q", "-c", "factory/1-work");
  const tip = commit("b.txt", "the change");
  // The remote-tracking ref `gh pr checkout` leaves behind.
  git("update-ref", "refs/remotes/origin/factory/1-work", tip);
  return { base, tip };
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "factory-round-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("sync-round-branch: the work goes back on the Change's branch", () => {
  it("moves the factory branch to HEAD when the action committed on its own branch", () => {
    const { tip } = roundCheckout();
    // What the action does: a new branch from the checked-out one, and the
    // agent commits there.
    git("switch", "-q", "-c", "opencode/dispatch-abc123-20261129T000000");
    const work = commit("fix.txt", "the round's fix");

    const out = run(SYNC, ["factory/1-work"]);

    expect(out.status).toBe(0);
    expect(git("rev-parse", "refs/heads/factory/1-work")).toBe(work);
    expect(git("rev-list", "--count", `${tip}..refs/heads/factory/1-work`)).toBe("1");
  });

  it("moves the branch even when it is the one checked out", () => {
    roundCheckout();
    const work = commit("fix.txt", "committed on the branch itself");
    // HEAD *is* factory/1-work and already at the tip: nothing to do.
    expect(run(SYNC, ["factory/1-work"]).status).toBe(0);
    expect(git("rev-parse", "refs/heads/factory/1-work")).toBe(work);
  });

  it("never moves a branch HEAD does not descend from", () => {
    const { base, tip } = roundCheckout();
    // The agent wandered onto a branch cut from main: not a fast-forward.
    git("switch", "-q", "-c", "opencode/dispatch-def456-20261129T000000", base);
    commit("unrelated.txt", "unrelated work");

    const out = run(SYNC, ["factory/1-work"]);

    expect(out.status).toBe(0);
    expect(out.stderr).toContain("does not descend");
    expect(git("rev-parse", "refs/heads/factory/1-work")).toBe(tip);
  });

  it("never drops a commit the remote has and HEAD lacks", () => {
    const { tip } = roundCheckout();
    // Someone pushed after the round checked out: origin is ahead of HEAD.
    git("switch", "-q", "-c", "opencode/dispatch-aaa111-20261129T000000");
    commit("fix.txt", "the round's fix");
    git("switch", "-q", "factory/1-work");
    const ahead = commit("c.txt", "pushed meanwhile");
    git("update-ref", "refs/remotes/origin/factory/1-work", ahead);
    git("switch", "-q", "opencode/dispatch-aaa111-20261129T000000");
    git("update-ref", "refs/heads/factory/1-work", tip);

    const out = run(SYNC, ["factory/1-work"]);

    expect(out.stderr).toContain("does not descend from origin/factory/1-work");
    expect(git("rev-parse", "refs/heads/factory/1-work")).toBe(tip);
  });

  it.each(["main", "feature/x", "opencode/dispatch-abc", "factory/", ""])(
    "refuses to touch %j, which is not a factory branch",
    (branch) => {
      roundCheckout();
      const out = run(SYNC, [branch]);
      expect(out.status).toBe(1);
      expect(git("rev-parse", "refs/heads/main")).toBe(git("rev-parse", "main"));
    },
  );

  it("does nothing when the branch is absent", () => {
    roundCheckout();
    const out = run(SYNC, ["factory/2-work"]);
    expect(out.status).toBe(0);
    expect(out.stdout).toContain("does not exist");
  });
});

describe("retire-stray-round-prs: only the action's own PR, only once its work is delivered", () => {
  let log: string;

  /** A `gh` that lists the given PRs and records every call it gets. */
  function fakeGh(prs: unknown[]): Record<string, string> {
    const bin = path.join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    log = path.join(dir, "gh.log");
    writeFileSync(path.join(dir, "prs.json"), JSON.stringify(prs));
    writeFileSync(
      path.join(bin, "gh"),
      [
        "#!/usr/bin/env bash",
        `echo "$*" >> "${log}"`,
        'if [ "$1 $2" = "pr list" ]; then',
        '  jq_filter=""',
        '  while [ $# -gt 0 ]; do [ "$1" = "--jq" ] && jq_filter="$2"; shift; done',
        `  jq -c "$jq_filter" "${path.join(dir, "prs.json")}"`,
        "fi",
        "exit 0",
      ].join("\n"),
    );
    chmodSync(path.join(bin, "gh"), 0o755);
    return { PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: "Cabeda/Convocados" };
  }

  const calls = () => {
    try {
      return readFileSync(log, "utf8");
    } catch {
      return "";
    }
  };

  const stray = (over: Record<string, unknown> = {}) => ({
    number: 1917,
    headRefName: "opencode/dispatch-aaa111-20261129T000000",
    headRefOid: "",
    author: { login: "app/convocarados-factory" },
    ...over,
  });

  it("closes the App's stray PR whose commits are on the pushed branch", () => {
    roundCheckout();
    git("switch", "-q", "-c", "opencode/dispatch-aaa111-20261129T000000");
    const work = commit("fix.txt", "the round's fix");
    git("update-ref", "refs/heads/factory/1-work", work);

    const env = fakeGh([stray({ headRefOid: work })]);
    const out = run(RETIRE, ["factory/1-work"], env);

    expect(out.status).toBe(0);
    expect(calls()).toContain("pr close 1917");
    expect(calls()).toContain("--delete-branch");
  });

  it("leaves a stray whose work is not on the pushed branch", () => {
    const { base } = roundCheckout();
    git("switch", "-q", "-c", "opencode/dispatch-bbb222-20261129T000000", base);
    const orphan = commit("orphan.txt", "an older round's work");
    git("switch", "-q", "factory/1-work");

    const env = fakeGh([stray({ headRefOid: orphan })]);
    const out = run(RETIRE, ["factory/1-work"], env);

    expect(out.stdout).toContain("not on factory/1-work");
    expect(calls()).not.toContain("pr close");
  });

  it("leaves a PR authored by a human, and a non-round branch of the App", () => {
    roundCheckout();
    const tip = git("rev-parse", "HEAD");
    const env = fakeGh([
      stray({ number: 1, headRefOid: tip, author: { login: "Cabeda" } }),
      stray({ number: 2, headRefOid: tip, headRefName: "opencode/issue12-20261129" }),
      stray({ number: 3, headRefOid: tip, headRefName: "feature/x" }),
    ]);

    // The jq filter in the script must drop all three before anything is closed.
    const out = run(RETIRE, ["factory/1-work"], env);

    expect(out.status).toBe(0);
    expect(calls()).not.toContain("pr close");
  });

  it("refuses a branch that is not factory/*", () => {
    roundCheckout();
    const out = run(RETIRE, ["main"], fakeGh([]));
    expect(out.status).toBe(1);
    expect(calls()).not.toContain("pr close");
  });
});
