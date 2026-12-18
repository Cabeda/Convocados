/**
 * Delivery must happen under a token that is alive (#937).
 *
 * The agent step may run 110 minutes; an App token lives 60. #937 and #1452
 * finished, passed Gate 1, then died on `git push` with `Bad credentials` —
 * while `continue-on-error` reported success. So the work job holds no push
 * scope, and a separate job mints a fresh token afterwards.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  deliveryPlan,
  sliceBody,
  isDeliverableBranch,
  parseStatus,
  readHandoff,
  titleFor,
} from "../../scripts/factory/deliver";
interface Job {
  needs?: string | string[];
  if?: string;
  permissions?: Record<string, unknown> | string;
  outputs?: Record<string, string>;
  steps?: Array<{
    name?: string;
    id?: string;
    if?: string;
    uses?: string;
    with?: Record<string, unknown>;
    env?: Record<string, unknown>;
    run?: string;
    "continue-on-error"?: boolean;
  }>;
}

function jobs(): Record<string, Job> {
  const raw = readFileSync(path.join(process.cwd(), ".github/workflows/factory-issue.yml"), "utf8");
  return (parse(raw) as { jobs?: Record<string, Job> }).jobs ?? {};
}

const usesOf = (job: Job) =>
  (job.steps ?? []).map((s) => s.uses).filter((u): u is string => typeof u === "string");

describe("the branch a handoff names", () => {
  it("accepts factory/<issue>-<slug>", () => {
    expect(isDeliverableBranch("factory/937-anonymous-device-notifications")).toBe(true);
  });

  it.each(["main", "feature/x", "factory/", "factory/abc-x", "factory/937-", null, undefined])(
    "refuses %s",
    (branch) => {
      expect(isDeliverableBranch(branch as string | null | undefined)).toBe(false);
    },
  );
});

describe("the handoff a run leaves behind", () => {
  it("delivers only an explicit review", () => {
    expect(parseStatus("review\n")).toBe("review");
    expect(parseStatus("blocked")).toBe("blocked");
    expect(parseStatus(null)).toBe("blocked");
  });

  it("reads status, branch and title, and still names a Change without a title", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "factory-handoff-"));
    writeFileSync(path.join(dir, "status"), "review\n");
    writeFileSync(path.join(dir, "branch"), "factory/937-anonymous-device-notifications\n");
    writeFileSync(path.join(dir, "title"), "feat: anonymous device notifications\n");

    expect(readHandoff(dir)).toEqual({
      status: "review",
      branch: "factory/937-anonymous-device-notifications",
      title: "feat: anonymous device notifications",
    });
    expect(titleFor("", 937)).toBe("factory: work Issue #937");
  });
});

describe("the work job cannot outlive its credential", () => {
  it("holds no App token and no contents:write", () => {
    const factory = jobs().factory;
    expect(factory, "factory-issue.yml must have a factory job").toBeDefined();
    expect(usesOf(factory)).not.toContain("./.github/actions/factory-token");
    expect(JSON.stringify(factory.permissions ?? {})).not.toContain('"contents":"write"');
  });

  it("runs as the job's own read/claim token", () => {
    const agent = jobs().factory.steps?.find((s) => s.name === "Implement the ready issue");
    expect(JSON.stringify(agent?.env ?? {})).toContain("github.token");
  });

  it("uploads the staged handoff from outside the checkout", () => {
    // upload-artifact skips hidden paths unless asked: run 39447497995 logged
    // "No files were found with the provided path: .factory-handoff/" and
    // delivered an empty Blocked even though the work was committed. The
    // packaging step now stages the handoff under runner.temp, which is not
    // hidden, so the upload needs no include-hidden-files opt-in.
    const upload = jobs().factory.steps?.find((s) => s.uses === "actions/upload-artifact@v7");
    expect(upload?.with?.name).toBe("factory-handoff-${{ github.run_attempt }}");
    expect(upload?.with?.["retention-days"]).toBe(30);
    expect(String(upload?.with?.path ?? "")).toContain("factory-handoff/");
    expect(String(upload?.with?.path ?? "")).not.toContain(".factory-handoff");
  });
});

describe("delivery runs after the work, with a fresh token", () => {
  it("passes --force only on workflow_dispatch", () => {
    const steps = jobs().admit?.steps ?? [];
    const admit = steps.find((s) => s.id === "admit");
    const script = String(admit?.run ?? "");
    const dir = mkdtempSync(path.join(tmpdir(), "factory-admit-force-"));
    try {
      const bin = path.join(dir, "bin");
      mkdirSync(bin);
      const log = path.join(dir, "calls");
      writeFileSync(log, "");
      writeFileSync(path.join(bin, "node"), "#!/bin/sh\nprintf '%s\\n' \"$@\" >> \"$CALLS\"\n", { mode: 0o755 });
      for (const eventName of ["workflow_dispatch", "issues"]) {
        writeFileSync(log, "");
        writeFileSync(path.join(dir, "out"), "");
        const rendered = script.replaceAll("${{ github.event_name }}", eventName);
        const result = spawnSync("bash", ["-e", "-c", rendered], {
          encoding: "utf8",
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: log, ISSUE_NUMBER: "2271", GITHUB_OUTPUT: path.join(dir, "out") },
        });
        expect(result.status, result.stderr).toBe(0);
        const calls = readFileSync(log, "utf8");
        expect(calls, eventName).toContain("--issue");
        expect(calls, eventName).toContain("2271");
        if (eventName === "workflow_dispatch") expect(calls).toContain("--force");
        else expect(calls).not.toContain("--force");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("admits only the label that queues work", () => {
    const admit = jobs().admit;
    expect(admit, "factory-issue.yml must have an admit job").toBeDefined();
    const cond = (admit?.if ?? "").replace(/\s+/g, " ").trim();
    expect(cond).toBe("vars.FACTORY_PAUSED != 'true' && !cancelled() && (github.event_name == 'workflow_dispatch' || (github.event.action == 'labeled' && github.event.label.name == (vars.FACTORY_READY_LABEL || 'ready-for-agent')) || (github.event.action == 'opened' && needs.intake.outputs.queued == 'true'))");
    expect(admit.needs).toBe("intake");
  });

  it("depends on the work job, runs even when it fails, and mints its own token", () => {
    const deliver = jobs().deliver;
    expect(deliver, "factory-issue.yml must have a deliver job").toBeDefined();
    expect(deliver.needs).toEqual(["factory", "admit", "validate"]);
    // The validate job gates delivery on the exact packaged bundle: without
    // it, delivery could publish a commit Gate 1 never ran on.
    const validate = jobs().validate;
    expect(validate?.needs).toBe("factory");
    expect(JSON.stringify(validate?.steps ?? [])).toContain("Run Gate 1 on the candidate");
    // Pause must skip the whole deliver job, not just the publication step:
    // otherwise a paused run still downloads the handoff and mints a
    // write-scoped installation token before the publish step skips.
    expect((deliver.if ?? "").replace(/\s+/g, " ").trim()).toBe(
      "always() && !cancelled() && needs.admit.outputs.run == 'true' && vars.FACTORY_PAUSED != 'true' && vars.FACTORY_APP_ID != '' && vars.FACTORY_MODEL != ''",
    );
    expect(usesOf(deliver)).toEqual(expect.arrayContaining([expect.stringMatching(/^Cabeda\/mordecai\/\.github\/actions\/factory-token@[a-f0-9]{40}$/)]));
  });

  it("validates a successful package when dispatch skips intake", () => {
    // The explicit status check replaces the implicit success() across the
    // dependency chain. The direct factory result and package still gate work.
    const validate = jobs().validate;
    expect(validate?.if?.replace(/\s+/g, " ").trim()).toBe(
      "!cancelled() && needs.factory.result == 'success' && needs.factory.outputs.packaged == 'true'",
    );
  });

  it("reserves the attempt before claiming the lease, and gates the run on it", () => {
    // Mordecai v1.22.0's admission --claim rejects a run with no reservation
    // marker ("attempt not reserved", exit 65), so without this step every
    // admitted run dies before the factory job starts.
    const admit = jobs().admit;
    const steps = admit?.steps ?? [];
    const reserve = steps.find((s) => s.id === "reserve");
    const claim = steps.find((s) => s.name === "Lease the issue to this run");
    expect(reserve?.run).toContain("issue-attempt.ts");
    expect(String(reserve?.if ?? "").replace(/\s+/g, " ").trim())
      .toBe("vars.FACTORY_PAUSED != 'true' && steps.admit.outputs.run == 'true'");
    expect(String(reserve?.env?.ISSUE ?? "")).toContain("github.event.issue.number");
    expect(String(claim?.if ?? "").replace(/\s+/g, " ").trim())
      .toBe("vars.FACTORY_PAUSED != 'true' && steps.reserve.outputs.run == 'true'");
    expect(steps.indexOf(reserve!)).toBeLessThan(steps.indexOf(claim!));
    expect(admit?.outputs?.run).toBe("${{ steps.reserve.outputs.run }}");
    // A pause that skips the agent after a successful reservation must refund
    // the unused attempt instead of leaving the Issue with a burned attempt.
    const refund = jobs().refund;
    expect(refund, "factory-issue.yml must have a refund job").toBeDefined();
    expect(refund?.needs).toEqual(["admit", "factory"]);
    expect(refund?.permissions, "refund job can delete the reservation, post the refund and release the lease").toEqual({ contents: "read", issues: "write", "pull-requests": "read" });
    const refundIf = String(refund?.if ?? "").replace(/\s+/g, " ").trim();
    expect(refundIf, "refund condition matches both skip shapes with OR, not AND").toBe(
      "always() && needs.admit.outputs.run == 'true' && (needs.factory.result == 'skipped' || needs.factory.outputs.agent-outcome == 'skipped')",
    );
    const refundRuns = (state: { admitRun: string; factoryResult: string; agentOutcome: string }) =>
      (refundIf.match(/needs\.admit\.outputs\.run == 'true'/) !== null && state.admitRun === "true") &&
      (refundIf.includes("||")
        ? (state.factoryResult === "skipped" || state.agentOutcome === "skipped")
        : state.factoryResult === "skipped" && state.agentOutcome === "skipped");
    expect(refundRuns({ admitRun: "true", factoryResult: "skipped", agentOutcome: "" }),
      "factory job skipped by pause still refunds").toBe(true);
    expect(refundRuns({ admitRun: "true", factoryResult: "success", agentOutcome: "skipped" }),
      "agent step skipped mid-job still refunds").toBe(true);
    expect(refundRuns({ admitRun: "true", factoryResult: "success", agentOutcome: "success" })).toBe(false);
    expect(refundRuns({ admitRun: "", factoryResult: "skipped", agentOutcome: "" })).toBe(false);
    expect(jobs().factory?.outputs?.["agent-outcome"]).toBe("${{ steps.agent.outcome }}");
    const refundStep = (refund?.steps ?? []).find((s) => s.name === "Refund the unused reservation and remove its marker");
    const refundScript = String(refundStep?.run ?? "");
    expect(refundStep?.env).toEqual({
      GH_TOKEN: "${{ github.token }}",
      ISSUE: "${{ github.event.issue.number || inputs.issue }}",
      RUN_ID: "${{ github.run_id }}",
      RUN_ATTEMPT: "${{ github.run_attempt }}",
    });
    expect(refundScript).toContain("factory:issue-attempt:");
    expect(refundScript).toContain("--method DELETE");
    expect(refundScript).toContain("factory:attempt-refund");
    expect(refundScript, "refund comment is truthful for every skip, not only pause").not.toContain("The factory paused before the agent ran");

    // Execute the refund step against a multi-page comment list: the marker
    // can sit on a later page on a busy Issue, and exactly this run's marker
    // is deleted while the refund audit comment is posted.
    const dir = mkdtempSync(path.join(tmpdir(), "factory-issue-refund-"));
    try {
      const bin = path.join(dir, "bin");
      mkdirSync(bin);
      const log = path.join(dir, "calls");
      writeFileSync(log, "");
      writeFileSync(path.join(bin, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALLS, JSON.stringify(args) + "\\n");
if (args.includes("--paginate")) {
  const pages = JSON.parse(process.env.PAGES_JSON);
  console.log(JSON.stringify(args.includes("--slurp") ? pages : pages.flat()));
}
`, { mode: 0o755 });
      const runRefund = (pages: unknown) => {
        writeFileSync(log, "");
        writeFileSync(path.join(bin, "pages.json"), "");
        return spawnSync("/bin/bash", ["-euc", refundScript], {
          encoding: "utf8",
          env: {
            ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: log,
            PAGES_JSON: JSON.stringify(pages), GH_TOKEN: "fixture", GITHUB_REPOSITORY: "owner/repo", ISSUE: "7",
            RUN_ID: "99", RUN_ATTEMPT: "1", RUNNER_TEMP: dir,
          },
        });
      };
      const multipage = runRefund([
        [{ id: 41, body: "old comment", user: { login: "visitor" } }],
        [
          { id: 42, body: "<!-- factory:issue-attempt:7:99:1 -->", user: { login: "github-actions[bot]" } },
          { id: 43, body: "<!-- factory:issue-attempt:7:99:1 -->", user: { login: "visitor" } },
          { id: 44, body: "unrelated", user: { login: "github-actions[bot]" } },
          { id: 45, body: "quoted <!-- factory:issue-attempt:7:99:1 --> in a longer comment", user: { login: "github-actions[bot]" } },
        ],
      ]);
      expect(multipage.status, multipage.stderr).toBe(0);
      const calls = readFileSync(log, "utf8");
      const callsList = calls.trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as string[]);
      expect(callsList).toContainEqual(["api", "--paginate", "--slurp", "repos/owner/repo/issues/7/comments"]);
      expect(calls).toContain('["api","--method","DELETE","repos/owner/repo/issues/comments/42"]');
      expect(calls).not.toContain("comments/43");
      expect(calls).not.toContain("comments/44");
      expect(calls, "only the exact reservation marker is deleted, not a bot comment quoting it").not.toContain("comments/45");
      expect(calls).toContain("factory:attempt-refund");
      const audit = callsList.find(args => args[0] === "issue" && args[1] === "comment");
      expect(audit, "the audit comment goes to this Issue with the exact body").toEqual([
        "issue", "comment", "7", "--repo", "owner/repo", "--body",
        "<!-- factory:attempt-refund -->\nThe agent did not run for this reservation; the unused issue-attempt reservation is refunded.",
      ]);

      // No matching marker is a loud failure: never report a refund without
      // deleting the reservation marker.
      const missing = runRefund([[{ id: 44, body: "unrelated", user: { login: "github-actions[bot]" } }]]);
      expect(missing.status, "missing reservation marker fails the refund").not.toBe(0);
      const missingCalls = readFileSync(log, "utf8");
      expect(missingCalls).not.toContain("DELETE");
      expect(missingCalls).not.toContain("factory:attempt-refund");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const verifyStep = (refund?.steps ?? []).find((s) => s.name === "Verify the materialized runtime matches the stamped pin" && s.id === "verify");
    expect(verifyStep?.id, "verify exposes its outcome to fence the release").toBe("verify");
    const releaseStep = (refund?.steps ?? []).find((s) => s.name === "Release the lease this run took without working");
    expect(releaseStep?.if, "release runs after refund failures but never after a failed pin verify")
      .toBe("always() && steps.verify.outcome == 'success'");
    expect(releaseStep?.env, "release carries auth and the lease/admission inputs").toEqual({
      GH_TOKEN: "${{ github.token }}",
      ISSUE: "${{ github.event.issue.number || inputs.issue }}",
      FACTORY_READY_LABEL: "${{ vars.FACTORY_READY_LABEL }}",
      FACTORY_BLOCKED_LABEL: "${{ vars.FACTORY_BLOCKED_LABEL }}",
      FACTORY_LEASE_TTL_HOURS: "${{ vars.FACTORY_LEASE_TTL_HOURS }}",
    });
    expect(String(releaseStep?.run ?? "")).toBe('node scripts/factory/admission.ts --release "$ISSUE"');
    expect(refund?.steps?.some((s) => s.uses?.startsWith("Cabeda/mordecai/.github/actions/factory-runtime@")), "release materializes the runtime").toBe(true);

    // Execute the job's two shell steps in order after a refund failure: a
    // transient DELETE failure (or zero marker match) must still release the
    // lease, because `always()` on the release step is what keeps it reachable.
    const jobDir = mkdtempSync(path.join(tmpdir(), "factory-refund-job-"));
    try {
      const bin = path.join(jobDir, "bin");
      mkdirSync(bin);
      const log = path.join(jobDir, "calls");
      const released = path.join(jobDir, "released");
      writeFileSync(log, "");
      writeFileSync(path.join(bin, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALLS, JSON.stringify(args) + "\\n");
if (process.env.FAIL_DELETE && args.includes("DELETE")) process.exit(1);
if (args.includes("--paginate")) console.log(JSON.stringify(process.env.NO_MATCH ? [[]] : [[
  { id: 42, body: "<!-- factory:issue-attempt:7:99:1 -->", user: { login: "github-actions[bot]" } },
]]));
`, { mode: 0o755 });
      writeFileSync(path.join(bin, "node"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.includes("-e")) {
  if (!process.env.NO_MATCH) console.log("42");
} else if (args.some(arg => arg.endsWith("admission.ts"))) {
  fs.writeFileSync(process.env.RELEASED, "released\\n");
}
`, { mode: 0o755 });
      writeFileSync(path.join(bin, "git"), `#!/bin/sh
echo ${"a".repeat(40)}
`, { mode: 0o755 });
      const runStep = (run: string) => spawnSync("/bin/bash", ["-euc", run], {
        cwd: jobDir, encoding: "utf8",
        env: {
          ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: log, RELEASED: released,
          GH_TOKEN: "fixture", GITHUB_REPOSITORY: "owner/repo", ISSUE: "7",
          RUN_ID: "99", RUN_ATTEMPT: "1", RUNNER_TEMP: jobDir,
        },
      });
      const releaseExpression = String(releaseStep?.if ?? "").replace(/\s+/g, " ").trim();
      const releaseRunsAfter = (verifyOutcome: string) =>
        releaseExpression.includes("always()") &&
        (!releaseExpression.includes("steps.verify.outcome == 'success'") || verifyOutcome === "success");
      for (const [name, flags] of [
        ["injected DELETE failure", { FAIL_DELETE: "1" }],
        ["zero marker match", { NO_MATCH: "1" }],
      ] as const) {
        rmSync(released, { force: true });
        writeFileSync(log, "");
        const env = { ...flags };
        const refundRun = spawnSync("/bin/bash", ["-euc", refundScript], {
          cwd: jobDir, encoding: "utf8",
          env: {
            ...process.env, ...env, PATH: `${bin}:${process.env.PATH}`, CALLS: log, RELEASED: released,
            GH_TOKEN: "fixture", GITHUB_REPOSITORY: "owner/repo", ISSUE: "7",
            RUN_ID: "99", RUN_ATTEMPT: "1", RUNNER_TEMP: jobDir,
          },
        });
        expect(refundRun.status, `${name}: refund fails before release`).not.toBe(0);
        const refundCalls = readFileSync(log, "utf8");
        const refundOutput = `${refundRun.stdout}${refundRun.stderr}`;
        if (flags.FAIL_DELETE) {
          expect(refundOutput, "DELETE failure reaches the DELETE call").not.toContain("not found");
          expect(refundCalls).toContain("DELETE");
        } else {
          expect(refundOutput, "zero-match fails at the marker guard").toContain("not found");
          expect(refundCalls).not.toContain("DELETE");
        }
        // GitHub's implicit success() skips the release when its predecessor
        // failed; only an explicit always() ANDed with the verify outcome keeps
        // the release reachable here without outrunning a pin mismatch.
        expect(releaseRunsAfter("success"), `${name}: release condition survives refund failure`).toBe(true);
        const releaseRun = runStep(String(releaseStep?.run ?? ""));
        expect(releaseRun.status, releaseRun.stderr).toBe(0);
        expect(readFileSync(released, "utf8"), `${name}: lease released`).toBe("released\n");
      }

      // Composed sequence: a failed pin verify must not stamp a release marker.
      rmSync(released, { force: true });
      writeFileSync(log, "");
      const verifyRun = spawnSync("/bin/bash", ["-euc", String(verifyStep?.run ?? "")], {
        cwd: jobDir, encoding: "utf8",
        env: {
          ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: log, RELEASED: released,
          FACTORY_RUNTIME_SHA: "b".repeat(40),
        },
      });
      expect(verifyRun.status, "mismatched runtime pin fails verify").not.toBe(0);
      // Refund has no if: its implicit success() skips on a failed verify. The
      // release's always() is ANDed with verify success, so it skips too.
      expect(refundStep?.if).toBeUndefined();
      expect(releaseRunsAfter(verifyRun.status === 0 ? "success" : "failure"),
        "a failed verify never releases the lease").toBe(false);
      expect(() => readFileSync(released)).toThrow();
      expect(readFileSync(log, "utf8")).toBe("");
    } finally {
      rmSync(jobDir, { recursive: true, force: true });
    }
  });

  it("releases only this run's live lease through the real admission CLI", () => {
    const root = mkdtempSync(path.join(tmpdir(), "factory-lease-release-"));
    try {
      const bin = path.join(root, "bin");
      mkdirSync(bin);
      const callsPath = path.join(root, "calls");
      const leaseAt = new Date().toISOString();
      writeFileSync(callsPath, "");
      writeFileSync(path.join(bin, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALLS, JSON.stringify(args) + "\\n");
if (args[0] === "issue" && args[1] === "list") {
  console.log(JSON.stringify([{
    number: 7, createdAt: "2026-12-01T00:00:00Z", labels: [{ name: "ready-for-agent" }],
    comments: [{
      body: "<!-- factory:lease:99:" + process.env.LEASE_AT + " -->",
      createdAt: process.env.LEASE_AT, author: { login: "github-actions[bot]" },
    }],
  }]));
} else if (args[0] === "pr" && args[1] === "list") {
  console.log("[]");
} else if (args[0] === "issue" && args[1] === "comment") {
  console.log("commented");
} else {
  process.exit(71);
}
`, { mode: 0o755 });
      const runRelease = (runId: string, target: string) => spawnSync(process.execPath, [
        path.join(process.cwd(), "scripts/factory/admission.ts"), "--release", ...(target ? [target] : []),
      ], {
        cwd: process.cwd(), encoding: "utf8",
        env: {
          ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: callsPath, LEASE_AT: leaseAt,
          GH_TOKEN: "fixture", GITHUB_REPOSITORY: "owner/repo", GITHUB_RUN_ID: runId,
        },
      });
      const own = runRelease("99", "7");
      expect(own.status, own.stderr).toBe(0);
      const ownCalls = readFileSync(callsPath, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]);
      expect(ownCalls.find(args => args[0] === "issue" && args[1] === "comment")).toEqual([
        "issue", "comment", "7", "--body",
        "<!-- factory:lease:released:1970-01-01T00:00:00.000Z -->\nfactory: released",
        "--repo", "owner/repo",
      ]);

      writeFileSync(callsPath, "");
      const other = runRelease("100", "7");
      expect(other.status, other.stderr).toBe(0);
      const otherCalls = readFileSync(callsPath, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]);
      expect(otherCalls.some(args => args[0] === "issue" && args[1] === "comment"),
        "another run may not release this lease").toBe(false);

      writeFileSync(callsPath, "");
      const missing = runRelease("99", "");
      expect(missing.status, "missing target exits 64").toBe(64);
      expect(missing.stderr).toContain("--release");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("surfaces a refused attempt on the Issue instead of stranding it green", () => {
    // issue-attempt.ts exits 0 with run=false when a budget is spent. Without
    // this step the picker re-offers the Issue forever and nothing records why.
    const steps = jobs().admit?.steps ?? [];
    const deferral = steps.find((s) => s.name === "Surface a refused attempt on the Issue");
    expect(deferral).toBeDefined();
    expect(String(deferral?.if ?? "").replace(/\s+/g, " ").trim())
      .toBe("vars.FACTORY_PAUSED != 'true' && steps.admit.outputs.run == 'true' && steps.reserve.outcome == 'success' && steps.reserve.outputs.run == 'false'");
    // Composed pause flip: reserve skipped (pause true at that step) then pause
    // lifted before deferral evaluates leaves empty outputs; the deferral must
    // not treat that as a refusal and label the Issue blocked.
    const runsDeferral = (ctx: { paused: string; admitRun: string; reserveOutcome: string; reserveRun: string }) =>
      String(deferral?.if ?? "").replace(/\s+/g, " ").trim().split(" && ").every(part => {
        const m = part.match(/^(vars\.FACTORY_PAUSED|steps\.(admit|reserve)\.(outputs\.run|outcome))\s*(==|!=)\s*'([^']*)'$/);
        expect(m, `simple conjunct: ${part}`).toBeTruthy();
        const actual = m![1] === "vars.FACTORY_PAUSED" ? ctx.paused
          : m![2] === "admit" ? ctx.admitRun
          : m![3] === "outcome" ? ctx.reserveOutcome : ctx.reserveRun;
        return m![4] === "==" ? actual === m![5] : actual !== m![5];
      });
    expect(runsDeferral({ paused: "false", admitRun: "true", reserveOutcome: "skipped", reserveRun: "" }),
      "paused reserve skip is not a refusal").toBe(false);
    expect(runsDeferral({ paused: "false", admitRun: "true", reserveOutcome: "failure", reserveRun: "" }),
      "crashed reserve is not a budget refusal").toBe(false);
    expect(runsDeferral({ paused: "false", admitRun: "true", reserveOutcome: "success", reserveRun: "false" }),
      "an actual refusal still surfaces").toBe(true);
    expect(deferral?.env, "deferral carries auth and target context").toEqual({
      GH_TOKEN: "${{ github.token }}",
      ISSUE: "${{ github.event.issue.number || inputs.issue }}",
      BLOCKED_LABEL: "${{ vars.FACTORY_BLOCKED_LABEL || 'factory:blocked' }}",
      REASON: "${{ steps.reserve.outputs.reason }}",
    });
    const script = String(deferral?.run ?? "");
    expect(script).toContain("gh issue comment");
    expect(script).toContain("gh issue edit");
    expect(script).toContain("--add-label");
    const reserve = steps.find((s) => s.id === "reserve");
    expect(String(reserve?.run ?? "")).toContain("reason=");
    // Execute the step with a fake gh: the trim-then-default for the blocked
    // label must survive whitespace-only and padded config. Without this,
    // reverting to the raw env value stays green while production comments
    // "Blocked", applies no hold, and the picker re-offers the Issue forever.
    const dir = mkdtempSync(path.join(tmpdir(), "factory-refused-"));
    const calls = path.join(dir, "calls.log");
    try {
      writeFileSync(path.join(dir, "gh"), `#!/bin/sh\nprintf "%s\\n" "$*" >> "$CALLS"\n`, { mode: 0o755 });
      chmodSync(path.join(dir, "gh"), 0o755);
      const run = (blockedLabel: string) => {
        writeFileSync(calls, "");
        const result = spawnSync("bash", ["-e", "-c", script], {
          encoding: "utf8",
          env: {
            ...process.env, PATH: `${dir}:${process.env.PATH}`, CALLS: calls,
            ISSUE: "2271", BLOCKED_LABEL: blockedLabel, REASON: "budget exhausted",
          },
        });
        expect(result.status, result.stderr).toBe(0);
        return readFileSync(calls, "utf8");
      };
      // Exact line match: a trailing-space label passes a prefix toContain
      // but GitHub rejects it as an unknown label.
      expect(run("   ").split("\n")).toContain("issue edit 2271 --add-label factory:blocked");
      expect(run(" custom:blocked ").split("\n")).toContain("issue edit 2271 --add-label custom:blocked");
      expect(run("   ").split("\n").filter(line => line.startsWith("issue edit")))
        .toEqual(["issue edit 2271 --add-label factory:blocked"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("forwards the reservation refusal reason from the reserve step into the deferral comment", () => {
    const steps = jobs().admit?.steps ?? [];
    const reserve = steps.find((s) => s.id === "reserve");
    const deferral = steps.find((s) => s.name === "Surface a refused attempt on the Issue");
    const agentStep = jobs().factory?.steps?.find((s) => s.id === "agent");
    expect(String(agentStep?.if ?? "").replace(/\s+/g, " ").trim(), "implementer agent step re-checks paused")
      .toBe("vars.FACTORY_PAUSED != 'true'");
    const deliverStep = jobs().deliver?.steps?.find((s) => s.name === "Push the branch, open the Change, and report");
    expect(deliverStep, "deliver step exists").toBeDefined();
    expect(String(deliverStep?.if ?? "").replace(/\s+/g, " ").trim(), "deliver step re-checks paused at step time")
      .toBe("vars.FACTORY_PAUSED != 'true'");
    expect(reserve?.run).toContain("node scripts/factory/issue-attempt.ts");
    expect(String(deferral?.run ?? "")).toContain("--body");
    expect(deferral?.env?.REASON, "deferral reads the reserve step's reason output")
      .toBe("${{ steps.reserve.outputs.reason }}");
    expect(deferral?.env?.ISSUE, "deferral targets the event or workflow_dispatch issue")
      .toBe("${{ github.event.issue.number || inputs.issue }}");
    const dir = mkdtempSync(path.join(tmpdir(), "factory-reserve-reason-"));
    try {
      const bin = path.join(dir, "bin");
      mkdirSync(bin);
      writeFileSync(path.join(bin, "node"), "#!/bin/sh\nprintf '%s' \"$FAKE_RESERVE_OUTPUT\"\nif [ -n \"$FAIL_RESERVE\" ]; then exit 1; fi\n", { mode: 0o755 });
      writeFileSync(path.join(bin, "gh"), `#!/bin/sh
printf '%s\\n' "$*" >> "$CALLS"
if [ "$2" = "comment" ] && [ -n "$FAIL_COMMENT" ]; then exit 1; fi
`, { mode: 0o755 });
      for (const reason of ["Issue attempt budget exhausted", "Daily issue budget exhausted", "Attempt already reserved"]) {
        const output = path.join(dir, "output");
        const calls = path.join(dir, "calls");
        writeFileSync(output, "");
        writeFileSync(calls, "");
        const reserveResult = spawnSync("bash", ["-e", "-c", String(reserve?.run ?? "")], {
          encoding: "utf8",
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_OUTPUT: output, FAKE_RESERVE_OUTPUT: reason },
        });
        expect(reserveResult.status, reserveResult.stderr).toBe(0);
        expect(reserveResult.stdout).toContain(reason);
        const reasonLine = readFileSync(output, "utf8").match(/^reason=(.*)$/m)?.[1] ?? "";
        expect(reasonLine).toBe(reason);
        const deferralResult = spawnSync("bash", ["-e", "-c", String(deferral?.run ?? "")], {
          encoding: "utf8",
          env: {
            ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: calls,
            ISSUE: "2271", BLOCKED_LABEL: "factory:blocked", REASON: reasonLine,
          },
        });
        expect(deferralResult.status, deferralResult.stderr).toBe(0);
        expect(readFileSync(calls, "utf8")).toContain(reason);
      }
      {
        const output = path.join(dir, "output");
        writeFileSync(output, "");
        const failedReserve = spawnSync("bash", ["-e", "-c", String(reserve?.run ?? "")], {
          encoding: "utf8",
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_OUTPUT: output, FAIL_RESERVE: "1" },
        });
        expect(failedReserve.status, "a thrown reservation fails loudly").not.toBe(0);
        expect(readFileSync(output, "utf8")).not.toContain("reason=");
        expect(reserve?.["continue-on-error"], "reserve step must not swallow a thrown reservation").not.toBe(true);
      }
      const calls = path.join(dir, "calls");
      writeFileSync(calls, "");
      const failed = spawnSync("bash", ["-e", "-c", String(deferral?.run ?? "")], {
        encoding: "utf8",
        env: {
          ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: calls, FAIL_COMMENT: "1",
          ISSUE: "2271", BLOCKED_LABEL: "factory:blocked", REASON: "Issue attempt budget exhausted",
        },
      });
      expect(failed.status).not.toBe(0);
      const order = readFileSync(calls, "utf8").split("\n").filter(Boolean);
      expect(order.some(line => line.includes("issue comment"))).toBe(true);
      expect(order.some(line => line.includes("--add-label"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a handoff pushes without opening a Change", () => {
  // A Blocked run used to leave its commits in an artifact nothing reads: the
  // "a killed run keeps its work" claim was false, and the next run started
  // from an empty branch and paid for the same reproduction again.
  it("pushes and opens a Change only for an explicit review", () => {
    expect(deliveryPlan("review", "factory/1-thing", true)).toEqual({ push: true, openChange: true });
  });

  it("pushes a Blocked run's branch, and opens nothing", () => {
    expect(deliveryPlan("blocked", "factory/1-thing", true)).toEqual({
      push: true,
      openChange: false,
    });
  });

  it("ships an explicit blocked slice only on a no-issue Issue (v1.13+)", () => {
    expect(deliveryPlan("blocked", "factory/1-thing", true, true, true)).toEqual({ push: true, openChange: true });
    // Without the no-issue label (sliceShip=false) nothing opens.
    expect(deliveryPlan("blocked", "factory/1-thing", true, false, true)).toEqual({ push: true, openChange: false });
    // Collapsed-enum blocked (missing/crashed handoff) never opens.
    expect(deliveryPlan("blocked", "factory/1-thing", true, true, false)).toEqual({ push: true, openChange: false });
    expect(deliveryPlan("blocked", "factory/1-thing", false, true, true)).toEqual({ push: false, openChange: false });
  });

  it("strips every canonical closing form from a slice body (v1.13+)", async () => {
    const { CLOSING_KEYWORD } = await import("../../scripts/check-pr-closing-keyword.mjs");
    const forms = [
      "closes #1", "close #1", "closed #1", "fixes #1", "fix #1", "fixed #1",
      "resolves #1", "resolve #1", "resolved #1",
      "Closes #1", "Fixes #1", "Fix #1", "Close #1", "Resolves #1", "Resolved: #1", "Closed: #1",
      "Fixes Cabeda/Convocados#1", "closes cabeda/convocados#1",
    ];
    for (const closing of forms) {
      const sliced = sliceBody(`## Summary\n\n${closing}\n\nBody.\n`, 1);
      expect(CLOSING_KEYWORD.test(sliced), closing).toBe(false);
      expect(sliced).toContain("Slice of #1");
      expect(sliced).toContain("does not close the Issue");
    }
  });

  it("pushes nothing without a deliverable branch or a bundle", () => {
    expect(deliveryPlan("review", "main", true)).toEqual({ push: false, openChange: false });
    expect(deliveryPlan("review", "factory/1-thing", false)).toEqual({
      push: false,
      openChange: false,
    });
  });
});

describe("the fixer keeps its branch and its token apart", () => {
  const workflow = (file: string) =>
    (parse(
      readFileSync(path.join(process.cwd(), ".github/workflows", file), "utf8"),
    ) as { jobs?: Record<string, Job> }).jobs ?? {};

  it("creates the branch before the agent, so a killed run keeps its work", () => {
    const names = (workflow("factory-fix.yml").fix?.steps ?? []).map((s) => s.name ?? "");
    const branch = names.indexOf("Start the Change branch");
    const agent = names.indexOf("Run the Fixer");
    expect(branch, "factory-fix.yml must pre-create the branch").toBeGreaterThanOrEqual(0);
    expect(branch, "the branch must exist before the agent runs").toBeLessThan(agent);
  });

  it("keeps the repair credential read-only and publishes from a separate job", () => {
    // The action requires a write-capable token (it configures git, posts a
    // tracking comment and can push the dirty branch itself), so the round
    // cannot be read-only. What is structural: the round never pushes, and the
    // push job never runs agent-shaped code.
    const jobs = workflow("factory-fix-loop.yml");
    const round = JSON.stringify(jobs.round ?? {});
    expect(round).not.toContain("git push");
    expect(round).toContain('"GH_TOKEN"');
    expect(round).toContain('\\"contents\\":\\"read\\"');
    expect(usesOf(jobs.push ?? {})).not.toContain("anomalyco/opencode/github@latest");
    expect(JSON.stringify(jobs.push?.permissions ?? {})).toBe("{}");
  });
});


describe("every agent that cannot fetch reads a snapshot instead", () => {
  // The pinned agents open by reading `.factory-context/`, and the implementer
  // has no bash at all. Without a step that writes the snapshot, run
  // 48788536363 could not read Issue #2339 and reported Blocked with no work.
  const workflow = (file: string) =>
    (parse(
      readFileSync(path.join(process.cwd(), ".github/workflows", file), "utf8"),
    ) as { jobs?: Record<string, Job> }).jobs ?? {};

  it("gives the implementer the Issue before it runs", () => {
    const steps = workflow("factory-issue.yml").factory?.steps ?? [];
    const names = steps.map((s) => s.name ?? "");
    const snapshot = steps.find((s) => s.name === "Fetch the issue snapshot");
    expect(snapshot?.run ?? "").toContain(".factory-context/issue.json");
    expect(names.indexOf("Fetch the issue snapshot")).toBeLessThan(
      names.indexOf("Implement the ready issue"),
    );
  });

  it("gives the reviewer the plan, the Change and the diff before it runs", () => {
    const steps = workflow("factory-reviewer.yml").reviewer?.steps ?? [];
    const names = steps.map((s) => s.name ?? "");
    const context = steps.find((s) => s.name === "Capture the review context")?.run ?? "";
    for (const file of ["review-plan.json", "pr.json", "diff.patch"]) {
      expect(context, `the reviewer reads .factory-context/${file}`).toContain(file);
    }
    // An empty delta is indistinguishable from "nothing changed"; the reviewer
    // reads the whole Change instead.
    expect(context).not.toContain("delta.patch");
    expect(names.indexOf("Capture the review context")).toBeLessThan(
      names.indexOf("Review the Change"),
    );
  });
});

describe("executed slice delivery (marker provenance)", () => {
  async function runDelivery(files: Record<string, string>, labels: string[], extraEnv: Record<string, string> = {}) {
    const { mkdirSync, rmSync } = await import("node:fs");
    const { execFileSync } = await import("node:child_process");
    const root = mkdtempSync(path.join(tmpdir(), "factory-slice-"));
    try {
      mkdirSync(path.join(root, "bin"));
      for (const [file, value] of Object.entries(files)) writeFileSync(path.join(root, file), value);
      const trace = path.join(root, "calls");
      const script = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const entry = { token: process.env.GH_TOKEN, args };
if (args[0] === "pr" && args[1] === "create") {
  const at = args.indexOf("--body-file");
  entry.createdBody = at >= 0 ? fs.readFileSync(args[at + 1], "utf8") : null;
  console.log("https://github.com/example/repo/pull/42");
}
if (args[0] === "api") console.log(process.env.MOCK_LABELS ?? "[]");
fs.appendFileSync(process.env.TRACE, JSON.stringify(entry) + "\\n");
`;
      for (const command of ["gh", "git"]) writeFileSync(path.join(root, "bin", command), script, { mode: 0o700 });
      execFileSync(process.execPath, [path.join(process.cwd(), "scripts/factory/deliver.ts")], {
        env: { ...process.env, PATH: `${path.join(root, "bin")}:${process.env.PATH}`, TRACE: trace,
          MOCK_LABELS: JSON.stringify(labels),
          GH_TOKEN: "installation-token", ISSUE: "937", HANDOFF_DIR: root, ...extraEnv },
        stdio: "pipe",
      });
      const calls = readFileSync(trace, "utf8").trim().split("\n").filter(Boolean)
        .map((line) => JSON.parse(line) as { args: string[]; createdBody?: string | null });
      return {
        created: calls.filter((c) => c.args.slice(0, 2).join(" ") === "pr create"),
        pushed: calls.some((c) => c.args.join(" ") === "push --porcelain origin factory/937-test"),
        comments: calls.filter((c) => c.args.slice(0, 3).join(" ") === "issue comment 937")
          .map((c) => c.args[c.args.indexOf("--body") + 1] ?? ""),
        labels: calls.flatMap((c) => c.args.slice(0, 2).join(" ") === "issue edit"
          ? c.args.filter((_arg, index) => c.args[index - 1] === "--add-label") : []),
      };
    } finally { rmSync(root, { recursive: true, force: true }); }
  }

  const sliceFiles = (extra: Record<string, string>): Record<string, string> => ({
    status: "blocked", branch: "factory/937-test", title: "slice",
    "change.bundle": "bundle", "pr-body.md": "Fixes Cabeda/Convocados#937\n\nSlice body.\n",
    "comment.md": "notes", "agent-outcome": "success", ...extra,
  });

  it("(a) a validation-failed marked handoff never opens a slice Change", async () => {
    const run = await runDelivery(sliceFiles({ "validation-failed": "Gate 1 did not validate.\n" }), ["no-issue"]);
    expect(run.created).toEqual([]);
    expect(run.pushed).toBe(true);
  });

  it("(b) an unmarked blocked slice on a no-issue Issue opens one Change with a stripped body", async () => {
    const { CLOSING_KEYWORD } = await import("../../scripts/check-pr-closing-keyword.mjs");
    const run = await runDelivery(sliceFiles({}), ["no-issue"]);
    expect(run.created).toHaveLength(1);
    expect(run.created[0].createdBody).toBeTruthy();
    expect(CLOSING_KEYWORD.test(run.created[0].createdBody ?? "")).toBe(false);
    expect(run.created[0].createdBody).toContain("Slice of #937");
  });

  it("(c) a missing-status handoff (collapsed blocked) never opens a Change", async () => {
    const files = sliceFiles({});
    delete files.status;
    const run = await runDelivery(files, ["no-issue"]);
    expect(run.created).toEqual([]);
  });

  it("(d) a Gate 1-failed handoff is held as a retriable technical failure, not an unclassified decision", async () => {
    const run = await runDelivery(sliceFiles({ "validation-failed": "Gate 1 did not validate the candidate.\n" }), []);
    expect(run.created).toEqual([]);
    const notice = run.comments.at(-1) ?? "";
    expect(notice).toContain("<!-- factory:block:technical -->");
    expect(notice).toContain("<!-- factory:diagnosis:");
    expect(notice).not.toContain("<!-- factory:block:unknown -->");
    expect(notice).not.toContain("has not been classified");
    expect(notice).not.toContain("/factory resume");
    expect(run.labels).toContain("factory:blocked");
  });

  it("(e) a blocked handoff with a concrete owner question still asks the owner", async () => {
    const question = JSON.stringify({ question: "Publish the protected change?", recommendation: "Yes, after review." });
    const run = await runDelivery(sliceFiles({ "owner-question.json": question }), []);
    expect(run.created).toEqual([]);
    const notice = run.comments.at(-1) ?? "";
    expect(notice).toContain("<!-- factory:block:decision -->");
    expect(notice).toContain("Publish the protected change?");
    expect(notice).toContain("Yes, after review.");
    expect(notice).toContain("/factory resume");
    expect(notice).not.toContain("<!-- factory:block:technical -->");
  });

  it("(f) an owner-publication hold still asks for a concrete choice", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "factory-owner-publication-"));
    try {
      const publication = path.join(dir, "owner-publication.json");
      writeFileSync(publication, JSON.stringify({ head: "a".repeat(40), protectedPaths: ["scripts/factory/gate.sh"] }));
      const run = await runDelivery(sliceFiles({}), [], {
        OWNER_PUBLICATION_FILE: publication,
        RUNTIME_SHA: "b".repeat(40),
        GITHUB_RUN_ID: "1",
        GITHUB_REPOSITORY: "Cabeda/Convocados",
      });
      const notice = run.comments.at(-1) ?? "";
      expect(notice).toContain("<!-- factory:block:decision -->");
      expect(notice).toContain("Owner publication required");
      expect(notice).toContain("scripts/factory/gate.sh");
      expect(notice).toContain("mordecai publish-bundle");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("App delivery identity", () => {
  it("delivers PRs, pushes and comments with the installation token", async () => {
    const { mkdirSync, rmSync } = await import("node:fs");
    const { execFileSync } = await import("node:child_process");
    const root = mkdtempSync(path.join(tmpdir(), "factory-delivery-"));
    try {
      mkdirSync(path.join(root, "bin"));
      for (const [file, value] of Object.entries({ status: "review", branch: "factory/937-test", title: "fix: test delivery", "change.bundle": "bundle", "pr-body.md": "Fixes #937", "comment.md": "Verified" })) {
        writeFileSync(path.join(root, file), value);
      }
      const trace = path.join(root, "calls");
      const script = `#!/usr/bin/env node
require("node:fs").appendFileSync(process.env.TRACE,
  JSON.stringify({ token: process.env.GH_TOKEN, args: process.argv.slice(2) }) + "\\n");
if (process.argv[2] === "pr" && process.argv[3] === "create")
  console.log("https://github.com/example/repo/pull/42");
`;
      for (const command of ["gh", "git"]) writeFileSync(path.join(root, "bin", command), script, { mode: 0o700 });
      execFileSync(process.execPath, [path.join(process.cwd(), "scripts/factory/deliver.ts")], {
        env: { ...process.env, PATH: `${path.join(root, "bin")}:${process.env.PATH}`, TRACE: trace,
          GH_TOKEN: "installation-token", FACTORY_PAT: "unused-person-token", ISSUE: "937", HANDOFF_DIR: root },
        stdio: "pipe",
      });
      const calls = readFileSync(trace, "utf8").trim().split("\n")
        .map((line) => JSON.parse(line) as { token: string; args: string[] });
      expect(calls.every((call) => call.token === "installation-token")).toBe(true);
      expect(calls.some((call) => call.args.slice(0, 2).join(" ") === "pr create")).toBe(true);
      expect(calls.some((call) => call.args.join(" ") === "push --porcelain origin factory/937-test")).toBe(true);
      expect(calls.some((call) => call.args.slice(0, 3).join(" ") === "issue comment 937")).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
