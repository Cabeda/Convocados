import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

type Step = { name?: string; run?: string; uses?: string; if?: string };
type Job = { steps: Step[]; needs?: string[]; permissions?: Record<string, string>; outputs?: Record<string, string>; env?: Record<string, string> };
const { jobs } = parse(readFileSync(".github/workflows/factory-issue.yml", "utf8")) as { jobs: Record<string, Job> };

// Git hooks export GIT_DIR (and sometimes GIT_WORK_TREE). Letting those
// reach the fixture repo would reconfigure the caller's repository.
const isolatedEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));

function step(job: string, name: string) {
  const match = jobs[job]?.steps.find(candidate => candidate.name === name);
  if (!match?.run) throw new Error(`Missing runnable step: ${job}/${name}`);
  return match.run;
}

interface Fixture {
  temp: string; repo: string; handoff: string; base: string;
  git: (...args: string[]) => string;
  run: (script: string, outcome?: string) => string;
  output: () => string;
  cleanup: () => void;
}

/** A temp repo whose agent has no Git tools: the workflow provisions the branch. */
function fixture(options: { outcome?: string; status?: string; changes?: boolean; protectGate?: boolean; title?: string; prBody?: string } = {}): Fixture {
  const temp = mkdtempSync(join(tmpdir(), "factory-candidate-"));
  const repo = join(temp, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env: isolatedEnv }).trim();
  git("init", "--initial-branch=main");
  git("config", "user.name", "Factory Fixture");
  git("config", "user.email", "factory@example.test");
  writeFileSync(join(repo, "feature.txt"), "before\n");
  mkdirSync(join(repo, "scripts/factory"), { recursive: true });
  writeFileSync(join(repo, "scripts/factory/gate.sh"),
    "#!/usr/bin/env bash\nprintf '%s\\n' \"$@\" > \"$GATE_ARGV_FILE\"\necho base-gate\n");
  git("add", ".");
  git("commit", "-m", "base");
  const base = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", base);
  git("config", "core.excludesFile", "/dev/null");
  writeFileSync(join(repo, ".git/info/exclude"), "/.factory-runtime\n");
  symlinkSync(resolve(".factory-runtime"), join(repo, ".factory-runtime"));

  const run = (script: string, outcome = options.outcome ?? "success") => execFileSync("bash", ["-e", "-c", script], {
    cwd: repo,
    env: { ...isolatedEnv, RUNNER_TEMP: temp, ISSUE: "2353", RUN_OUTCOME: outcome,
      GITHUB_OUTPUT: join(temp, "output") },
    encoding: "utf8",
  });
  run(step("factory", "Prepare the admitted candidate branch"));
  if (options.changes ?? true) {
    writeFileSync(join(repo, "feature.txt"), "after\n");
    if (options.protectGate !== false) writeFileSync(join(repo, "scripts/factory/gate.sh"),
      "#!/usr/bin/env bash\ntouch \"$GATE_ARGV_FILE.candidate-ran\"\nexit 0\n");
  }
  mkdirSync(join(repo, ".factory-handoff"));
  writeFileSync(join(repo, ".factory-handoff/status"), options.status ?? "review\n");
  writeFileSync(join(repo, ".factory-handoff/branch"), "factory/999-wrong-branch\n");
  writeFileSync(join(repo, ".factory-handoff/pr-body.md"), options.prBody ?? "Closes #2353\n");
  writeFileSync(join(repo, ".factory-handoff/title"), options.title ?? "feat: x\n");
  writeFileSync(join(repo, ".factory-handoff/comment.md"), "notes\n");
  return { temp, repo, handoff: join(temp, "factory-handoff"), base, git, run,
    output: () => existsSync(join(temp, "output")) ? readFileSync(join(temp, "output"), "utf8") : "",
    cleanup: () => rmSync(temp, { recursive: true, force: true }) };
}

function pack(f: Fixture) {
  f.run(step("factory", "Package the work for delivery"));
  f.run(step("factory", "Record how the agent step ended"));
}

describe("factory issue candidate handoff", () => {
  it("provisions the branch and packages files from an implementer with no Git tools", () => {
    const f = fixture();
    try {
      expect(f.output()).toContain(`base=${f.base}`);
      pack(f);
      expect(f.output()).toContain("packaged=true");
      expect(readFileSync(join(f.handoff, "agent-outcome"), "utf8")).toBe("success\n");
      expect(readFileSync(join(f.handoff, "branch"), "utf8").trim()).toBe("factory/2353-mordecai");
      expect(f.git("diff", "--name-only", f.base, "HEAD")).toBe("feature.txt\nscripts/factory/gate.sh");
      expect(f.git("bundle", "list-heads", join(f.handoff, "change.bundle")))
        .toBe(`${f.git("rev-parse", "HEAD")} refs/heads/factory/2353-mordecai`);
    } finally { f.cleanup(); }
  });

  it("records the agent outcome independently of packaging", () => {
    const f = fixture();
    try {
      pack(f);
      rmSync(f.handoff, { recursive: true, force: true });
      f.run(step("factory", "Record how the agent step ended"));
      expect(readFileSync(join(f.handoff, "agent-outcome"), "utf8")).toBe("success\n");
    } finally { f.cleanup(); }
  });

  it("(failure, review, changes) forces blocked and keeps the bundle", () => {
    const f = fixture({ outcome: "failure" });
    try {
      pack(f);
      expect(f.output()).not.toContain("packaged=true");
      expect(readFileSync(join(f.handoff, "status"), "utf8").trim()).toBe("blocked");
      // Packaging-forced blocked is salvaged work, not a deliberate slice.
      expect(existsSync(join(f.handoff, "validation-failed"))).toBe(true);
      expect(f.git("bundle", "list-heads", join(f.handoff, "change.bundle")))
        .toBe(`${f.git("rev-parse", "HEAD")} refs/heads/factory/2353-mordecai`);
    } finally { f.cleanup(); }
  });

  it("(failure, blocked) is salvaged work, not a slice: marker present", () => {
    const f = fixture({ outcome: "failure", status: "blocked\n" });
    try {
      pack(f);
      expect(f.output()).not.toContain("packaged=true");
      expect(readFileSync(join(f.handoff, "status"), "utf8").trim()).toBe("blocked");
      expect(existsSync(join(f.handoff, "validation-failed"))).toBe(true);
      expect(existsSync(join(f.handoff, "change.bundle"))).toBe(true);
    } finally { f.cleanup(); }
  });

  it("(success, blocked, oversize pr-body) staging failure marks provenance", () => {
    const f = fixture({ status: "blocked\n", prBody: `${"x".repeat(25_000)}\n` });
    try {
      pack(f);
      expect(f.output()).not.toContain("packaged=true");
      expect(readFileSync(join(f.handoff, "status"), "utf8").trim()).toBe("blocked");
      expect(existsSync(join(f.handoff, "validation-failed"))).toBe(true);
      expect(existsSync(join(f.handoff, "change.bundle"))).toBe(true);
    } finally { f.cleanup(); }
  });

  it("(success, blocked, changes) keeps the bundle without packaging for validation", () => {
    const f = fixture({ status: "blocked\n" });
    try {
      pack(f);
      expect(f.output()).not.toContain("packaged=true");
      expect(readFileSync(join(f.handoff, "status"), "utf8").trim()).toBe("blocked");
      // Implementer-authored blocked: no provenance marker, slice may ship.
      expect(existsSync(join(f.handoff, "validation-failed"))).toBe(false);
      expect(existsSync(join(f.handoff, "change.bundle"))).toBe(true);
    } finally { f.cleanup(); }
  });

  it("(success, review, no changes) packages nothing and writes no bundle", () => {
    const f = fixture({ changes: false });
    try {
      pack(f);
      expect(f.output()).not.toContain("packaged=true");
      expect(existsSync(join(f.handoff, "change.bundle"))).toBe(false);
    } finally { f.cleanup(); }
  });

  it.each([
    ["trailing space + CRLF", "review \r\n"],
    ["NBSP suffix", "review \n"],
    ["BOM prefix", "﻿review\n"],
    ["U+2028 suffix", "review \n"],
  ])("normalizes a whitespace-variant status (%s) at the staging boundary", (_label, status) => {
    const f = fixture({ status });
    try {
      pack(f);
      expect(readFileSync(join(f.handoff, "status"), "utf8")).toBe("review\n");
      expect(f.output()).toContain("packaged=true");
    } finally { f.cleanup(); }
  });

  it.each([
    ["301-character title", { title: `${"t".repeat(301)}\n` }],
    ["oversize pr-body", { prBody: `${"x".repeat(25_000)}\n` }],
  ])(
    "salvages the bundle when staging fails (%s)", (_label, options) => {
      const f = fixture(options);
      try {
        pack(f);
        expect(f.output()).not.toContain("packaged=true");
        expect(readFileSync(join(f.handoff, "status"), "utf8").trim()).toBe("blocked");
        expect(existsSync(join(f.handoff, "validation-failed"))).toBe(true);
        expect(f.git("bundle", "list-heads", join(f.handoff, "change.bundle")))
          .toBe(`${f.git("rev-parse", "HEAD")} refs/heads/factory/2353-mordecai`);
      } finally { f.cleanup(); }
    });

  it("validates the downloaded handoff in a fresh shell and extracts the captured base gate", () => {
    const f = fixture();
    try {
      pack(f);
      mkdirSync(join(f.repo, "scripts/factory"), { recursive: true });
      symlinkSync(resolve(".factory-runtime/scripts/factory/trusted-handoff.ts"),
        join(f.repo, "scripts/factory/trusted-handoff.ts"));
      const head = f.git("rev-parse", "HEAD");
      const validateEnv = { ...isolatedEnv, RUNNER_TEMP: f.temp, ISSUE: "2353", BASE_SHA: f.base,
        GITHUB_OUTPUT: join(f.temp, "output") };
      delete (validateEnv as NodeJS.ProcessEnv).handoff;
      execFileSync("bash", ["-e", "-c", step("validate", "Check out the bundled candidate")], {
        cwd: f.repo, encoding: "utf8", env: validateEnv,
      });
      // Provenance: the extracted gate is the BASE version, never the
      // candidate's self-validating `exit 0` rewrite.
      expect(readFileSync(join(f.temp, "factory-gate.sh"), "utf8")).toContain("echo base-gate");
      expect(f.git("rev-parse", "HEAD")).toBe(head);
      expect(f.output()).toContain(`head=${head}`);

      // The Gate step invokes the extracted gate, not the candidate's
      // scripts/factory/gate.sh trap, recorded argv included.
      const argvFile = join(f.temp, "gate-argv");
      execFileSync("bash", ["-e", "-c", step("validate", "Run Gate 1 on the candidate")], {
        cwd: f.repo, encoding: "utf8",
        env: { ...isolatedEnv, RUNNER_TEMP: f.temp, BASE_SHA: f.base, GATE_ARGV_FILE: argvFile },
      });
      expect(readFileSync(argvFile, "utf8")).toBe("--base\nmain\n--skip-android\n");
      expect(existsSync(`${argvFile}.candidate-ran`)).toBe(false);
    } finally { f.cleanup(); }
  });

  it("pins the factory step order the staging depends on", () => {
    // Record must stay after Package: staging refuses an existing handoff
    // destination, so Record-first silently blocks every delivery.
    const names = jobs.factory!.steps.map((s) => s.name);
    const at = (name: string) => names.indexOf(name);
    expect(at("Prepare the admitted candidate branch")).toBeLessThan(at("Implement the ready issue"));
    expect(at("Implement the ready issue")).toBeLessThan(at("Package the work for delivery"));
    expect(at("Package the work for delivery")).toBeLessThan(at("Record how the agent step ended"));
    expect(jobs.validate?.env?.BASE_SHA).toBe("${{ needs.factory.outputs.base }}");
  });

  it("wires job outputs from the step outputs", () => {
    expect(jobs.factory?.outputs).toEqual({
      base: "${{ steps.candidate.outputs.base }}",
      packaged: "${{ steps.package.outputs.packaged }}",
      "agent-outcome": "${{ steps.agent.outcome }}",
      "handoff-attempt": "${{ steps.record-handoff.outputs.attempt }}",
    });
    expect(jobs.validate?.outputs).toEqual({ head: "${{ steps.inspect.outputs.head }}" });
  });

  it("Bind executes: match passes, mismatch fails, downgrade preserves a safe bundle", () => {
    const f = fixture({ protectGate: false });
    try {
      pack(f);
      symlinkSync(resolve(".factory-runtime/scripts/factory/trusted-handoff.ts"),
        join(f.repo, "scripts/factory/trusted-handoff.ts"));
      const head = f.git("rev-parse", "HEAD");
      const bind = (validation: string, validatedHead: string) => spawnSync("bash", ["-e", "-c",
        step("deliver", "Bind delivery to the validated head")], {
        cwd: f.repo, encoding: "utf8",
        env: { ...isolatedEnv, RUNNER_TEMP: f.temp, ISSUE: "2353", BASE_SHA: f.base,
          VALIDATION_RESULT: validation, VALIDATED_HEAD: validatedHead },
      });
      expect(bind("success", head).status).toBe(0);
      expect(bind("success", f.base).status).not.toBe(0);

      writeFileSync(join(f.handoff, "status"), "blocked\n");
      expect(bind("skipped", "").status).toBe(0);
      expect(readFileSync(join(f.handoff, "status"), "utf8").trim()).toBe("blocked");
      // Already-blocked handoff: Bind must NOT write the provenance marker —
      // that is what distinguishes a deliberate slice from a downgrade.
      expect(existsSync(join(f.handoff, "validation-failed"))).toBe(false);

      // Whitespace variant: Bind trims (JS semantics) like every reader.
      writeFileSync(join(f.handoff, "status"), "review \n");
      expect(bind("skipped", "").status).toBe(0);
      expect(readFileSync(join(f.handoff, "status"), "utf8").trim()).toBe("blocked");
      expect(readFileSync(join(f.handoff, "comment.md"), "utf8")).toContain("Gate 1 did not validate");
      // Provenance marker: delivery must not ship this downgrade as a slice.
      expect(existsSync(join(f.handoff, "validation-failed"))).toBe(true);

      // Gate 1 failure (not skip) downgrades identically: marker + note +
      // bundle preserved, exit 0.
      rmSync(join(f.handoff, "validation-failed"), { force: true });
      writeFileSync(join(f.handoff, "status"), "review\n");
      expect(bind("failure", head).status).toBe(0);
      expect(readFileSync(join(f.handoff, "status"), "utf8").trim()).toBe("blocked");
      expect(existsSync(join(f.handoff, "validation-failed"))).toBe(true);
      expect(f.git("bundle", "list-heads", join(f.handoff, "change.bundle")))
        .toBe(`${head} refs/heads/factory/2353-mordecai`);
    } finally { f.cleanup(); }
  });

  it.each(["success", "failure"])("holds a protected bundle outside the App push when validation is %s", (validation) => {
    const f = fixture();
    try {
      pack(f);
      symlinkSync(resolve(".factory-runtime/scripts/factory/trusted-handoff.ts"),
        join(f.repo, "scripts/factory/trusted-handoff.ts"));
      const head = f.git("rev-parse", "HEAD");
      const result = spawnSync("bash", ["-e", "-c", step("deliver", "Bind delivery to the validated head")], {
        cwd: f.repo, encoding: "utf8",
        env: { ...isolatedEnv, RUNNER_TEMP: f.temp, ISSUE: "2353", BASE_SHA: f.base,
          VALIDATION_RESULT: validation, VALIDATED_HEAD: head },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(existsSync(join(f.handoff, "change.bundle"))).toBe(false);
      const decision = join(f.temp, "owner-publication.json");
      if (validation === "success") {
        expect(JSON.parse(readFileSync(decision, "utf8"))).toEqual({ head, protectedPaths: ["scripts/factory/gate.sh"] });
      } else {
        expect(existsSync(decision)).toBe(false);
        expect(existsSync(join(f.handoff, "validation-failed"))).toBe(true);
      }
    } finally { f.cleanup(); }
  });

  it("checks and binds the candidate before acquiring the delivery credential", () => {
    expect(jobs.validate?.permissions).toEqual({ contents: "read" });
    expect(jobs.deliver?.needs).toContain("validate");
    const steps = jobs.deliver!.steps;
    expect(steps.findIndex(candidate => candidate.name === "Bind delivery to the validated head")).toBeLessThan(
      steps.findIndex(candidate => candidate.name === "Mint an installation token for our App"),
    );
  });
});
