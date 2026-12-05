import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { roleLogin } from "../../scripts/factory/config.mjs";
import { REQUIRED_CHECKS } from "../../scripts/factory/automerge-eligibility.ts";

const head = "a".repeat(40);
const key = "fixture-only-merger-signing-key";
interface Options { behind?: number; labels?: string[]; conclusion?: string | null; conflict?: boolean; humanBranch?: boolean; dryRun?: boolean; movedHead?: boolean }
function run(options: Options = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "factory-merger-"));
  mkdirSync(path.join(dir, "bin"));
  const calls = path.join(dir, "calls");
  const signature = createHmac("sha256", key).update(`${head}|approve`).digest("hex");
  writeFileSync(path.join(dir, "fixture.json"), JSON.stringify({
    options,
    pr: { number: 2109, author: { login: roleLogin("implementer") }, baseRefName: "main",
      headRefName: options.humanBranch ? "feat/human" : "factory/1796-calendar", headRefOid: head,
      isDraft: false, mergeable: options.conflict ? "CONFLICTING" : "MERGEABLE", labels: (options.labels ?? []).map(name => ({ name })) },
    detail: { files: [{ path: "src/lib/calendar.ts" }], reviews: [], comments: [{
      author: { login: roleLogin("reviewer") }, createdAt: "2026-12-05T20:11:45Z",
      body: `<!-- factory:verdict:approve -->\n<!-- factory:reviewed:${head}:${signature} -->`,
    }] },
    checks: [...REQUIRED_CHECKS, "Factory Review"].map((name, index) => index % 2 ?
      { name, conclusion: options.conclusion === undefined ? "SUCCESS" : options.conclusion } :
      { context: name, state: options.conclusion === undefined ? "SUCCESS" : options.conclusion }),
  }));
  writeFileSync(path.join(dir, "bin/gh"), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALLS, JSON.stringify(args) + '\\n');
const f = JSON.parse(fs.readFileSync(process.env.FIXTURE, 'utf8'));
let result;
if (args[0] === 'pr' && args[1] === 'list') result = [f.pr];
else if (args[0] === 'pr' && args[1] === 'view') result = args.includes('statusCheckRollup') ? { statusCheckRollup: f.checks } : f.detail;
else if (args[0] === 'api' && args.some(arg => arg.includes('/compare/'))) { console.log(f.options.behind || 0); process.exit(0); }
else if ((args[0] === 'api' && args.includes('PUT')) || (args[0] === 'pr' && args[1] === 'update-branch')) {
  if (f.options.movedHead && !args.includes('expected_head_sha=' + 'b'.repeat(40))) { console.error('Head moved'); process.exit(1); }
  result = { message: 'Updating branch' };
} else if (args[0] === 'pr' && args[1] === 'merge') result = { merged: true };
else throw new Error('Unexpected gh call: ' + args.join(' '));
console.log(JSON.stringify(result));
`, { mode: 0o700 });
  try {
    const output = execFileSync(process.execPath, [path.join(process.cwd(), "scripts/factory/factory-merge-run.ts")], {
      encoding: "utf8", env: { ...process.env, PATH: `${path.join(dir, "bin")}:${process.env.PATH}`,
        CALLS: calls, FIXTURE: path.join(dir, "fixture.json"), FACTORY_APP_KEY: key,
        FACTORY_PAUSED: "false", DRY_RUN: String(options.dryRun ?? false), GITHUB_REPOSITORY: "Cabeda/Convocados" },
    });
    return { output, calls: readFileSync(calls, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const mutations = (calls: string[][]) => calls.filter(args => args[1] === "merge" || args[1] === "update-branch" || args.includes("PUT"));

describe("factory merger with GitHub-shaped check responses", () => {
  it("merges uppercase successful CheckRuns and StatusContexts with exact-head protection", () => {
    const result = run();
    expect(result.output).toContain("merged #2109");
    expect(mutations(result.calls)).toEqual([expect.arrayContaining(["merge", "--match-head-commit", head])]);
  });
  it("refreshes a green stale base with an expected-head guard and waits for fresh review/CI", () => {
    const result = run({ behind: 1 });
    expect(result.output).toContain("updated #2109 onto main");
    expect(mutations(result.calls)).toEqual([expect.arrayContaining(["PUT", "repos/Cabeda/Convocados/pulls/2109/update-branch", `expected_head_sha=${head}`])]);
  });
  it.each(["FAILURE", "PENDING", "CANCELLED", "SKIPPED", "NEUTRAL", null])("does not refresh or merge checks with %s", conclusion => {
    expect(mutations(run({ behind: 1, conclusion }).calls)).toEqual([]);
  });
  it.each(["needs-human", "factory:blocked"])("does not refresh or merge a Change parked with %s", label => {
    expect(mutations(run({ labels: [label] }).calls)).toEqual([]);
    expect(mutations(run({ behind: 1, labels: [label] }).calls)).toEqual([]);
  });
  it("does not modify a conflicting or human branch", () => {
    expect(mutations(run({ behind: 1, conflict: true }).calls)).toEqual([]);
    expect(mutations(run({ humanBranch: true }).calls)).toEqual([]);
  });
  it("does not refresh or merge during a dry run", () => {
    expect(mutations(run({ dryRun: true }).calls)).toEqual([]);
    expect(mutations(run({ behind: 1, dryRun: true }).calls)).toEqual([]);
  });
  it("does not bypass expected-head rejection or merge after a stale refresh", () => {
    const result = run({ behind: 1, movedHead: true });
    expect(result.output).toContain("could not update #2109");
    expect(result.output).not.toContain("merged #2109");
    expect(mutations(result.calls)).toHaveLength(1);
    expect(mutations(result.calls)[0]).toContain(`expected_head_sha=${head}`);
  });
});
