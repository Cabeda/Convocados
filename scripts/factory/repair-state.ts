import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadConfig, resolveRole } from "./config.mjs";

export interface RepairState {
  repository: string; pr: number; branch: string; head: string; resume: number; run: string;
}
interface Comment { id: number; body: string; user: { login: string } }
interface Pull { number: number; state: string; head: { ref: string; sha: string; repo: { full_name: string } } }

/** Host-independent generation check; transport and repository policy stay outside it. */
export function currentRepair(expected: RepairState, observed: RepairState, latestAttemptRun: string): boolean {
  return expected.repository === observed.repository && expected.pr === observed.pr &&
    expected.branch === observed.branch && expected.head === observed.head &&
    expected.resume === observed.resume && expected.run === latestAttemptRun;
}

function main(): number {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const pr = Number(process.env.PR);
  const run = process.env.GITHUB_RUN_ID ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !Number.isSafeInteger(pr) || pr < 1 || !/^[1-9]\d*$/.test(run)) {
    throw new Error("Repair state requires a repository, positive PR and workflow run ID");
  }
  const get = (endpoint: string, paginate = false) => JSON.parse(execFileSync("gh", ["api",
    `repos/${repository}/${endpoint}`, ...(paginate ? ["--paginate", "--slurp"] : [])], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  const pull = get(`pulls/${pr}`) as Pull;
  if (pull.number !== pr || pull.state !== "open" || pull.head.repo.full_name.toLowerCase() !== repository.toLowerCase() ||
      !/^factory\/[\w./-]+$/.test(pull.head.ref) || !/^[a-f\d]{40}$/.test(pull.head.sha)) {
    console.log("Repair target is no longer an open same-repository factory Change; artifacts retained.");
    return 10;
  }
  const comments = (get(`issues/${pr}/comments?per_page=100`, true) as Comment[][]).flat();
  const config = loadConfig();
  const resume = comments.filter(c => c.user.login === config.owner && c.body.trim() === "/factory resume")
    .reduce((latest, c) => Math.max(latest, c.id), 0);
  const observed: RepairState = { repository, pr, branch: pull.head.ref, head: pull.head.sha, resume, run };
  if (process.argv[2] === "capture") {
    if (!process.env.GITHUB_OUTPUT) throw new Error("Capture requires GITHUB_OUTPUT");
    appendFileSync(process.env.GITHUB_OUTPUT, `state=${JSON.stringify(observed)}\n`);
    return 0;
  }
  if (process.argv[2] !== "check") throw new Error("Usage: repair-state.ts capture|check");
  const expected = JSON.parse(process.env.REPAIR_STATE ?? "null") as RepairState | null;
  if (!expected || expected.repository !== repository || expected.pr !== pr || expected.run !== run) {
    throw new Error("Missing or mismatched trusted repair state");
  }
  const writers = new Set([config.owner, "github-actions[bot]",
    resolveRole(config, "repairer").login, resolveRole(config, "integrator").login]);
  const latest = comments.filter(c => writers.has(c.user.login) && /^factory: attempt <review> \(\d+\/\d+\)/.test(c.body))
    .sort((a, b) => a.id - b.id).at(-1);
  const attemptRun = latest?.body.match(/<!-- factory:run:([1-9]\d*) -->/)?.[1] ?? "";
  const current = currentRepair(expected, observed, attemptRun);
  if (!current) console.log("Repair superseded by a new head, owner resume or Attempt; artifacts retained without publication.");
  return current ? 0 : 10;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
