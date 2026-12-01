/**
 * Admission control for the factory queue.
 *
 * The trigger is the label, so labelling ten issues used to start ten agent runs
 * at once and starve the runners. This decides, from what a restarted process
 * can read, whether *this* issue is the one that should run now:
 *
 *   - it is the oldest ready issue (FIFO, so no issue starves), and
 *   - it does not already have an open Change, and
 *   - the number of actionable Changes is under the cap.
 *
 * "Actionable" excludes drafts and Changes waiting on a human, so a queue of
 * things the human has not looked at cannot stop the factory from working.
 *
 * Usage: node scripts/factory/admission.ts --issue <n> [--max <n>] [--force]
 * Prints `run` or `skip: <reason>`; with GITHUB_OUTPUT set, writes `run=` too.
 * Exit 0 either way: a skip is a decision, not a failure.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

export interface IssueRef {
  number: number;
  createdAt: string;
  labels: string[];
}

export interface OpenChange {
  number: number;
  headRefName: string;
  labels: string[];
  isDraft: boolean;
}

export interface AdmissionInput {
  candidate: number;
  issues: IssueRef[];
  openChanges: OpenChange[];
  maxInFlight: number;
  /** Manual dispatch: keep the cap, skip the FIFO rule. */
  force?: boolean;
}

export type Admission = { run: boolean; reason: string };

/** Labels that mean "a human owes this a decision", not "the machine must work". */
export const WAITING_ON_HUMAN = new Set(["needs-human", "factory:blocked"]);

const AGENT_BRANCH = /^(factory|opencode)\//;

export function isActionable(change: OpenChange): boolean {
  if (change.isDraft) return false;
  if (!AGENT_BRANCH.test(change.headRefName)) return false;
  return !change.labels.some((label) => WAITING_ON_HUMAN.has(label));
}

/** The open Change an issue already has, if any: `factory/<issue>-<slug>`. */
export function changeForIssue(issue: number, changes: OpenChange[]): OpenChange | undefined {
  const prefix = `factory/${issue}-`;
  return changes.find((c) => c.headRefName.startsWith(prefix));
}

export function decideAdmission(input: AdmissionInput): Admission {
  const already = changeForIssue(input.candidate, input.openChanges);
  if (already) return { run: false, reason: `already has Change #${already.number}` };

  if (!input.force) {
    const ready = input.issues.filter((i) => !i.labels.some((l) => WAITING_ON_HUMAN.has(l)));
    const oldest = [...ready].sort(
      (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.number - b.number,
    )[0];
    if (!oldest) return { run: false, reason: "no ready issue" };
    if (oldest.number !== input.candidate) {
      return { run: false, reason: `older issue #${oldest.number} goes first` };
    }
  }

  const inFlight = input.openChanges.filter(isActionable).length;
  if (inFlight >= input.maxInFlight) {
    return { run: false, reason: `${inFlight} actionable Change(s) open (cap ${input.maxInFlight})` };
  }
  return { run: true, reason: "oldest ready issue, under the cap" };
}

function gh<T>(args: string[]): T {
  return JSON.parse(execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })) as T;
}

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function main(args: string[]): number {
  const issue = Number(flag(args, "--issue") ?? process.env.ISSUE_NUMBER ?? "");
  if (!Number.isInteger(issue) || issue <= 0) {
    console.error("admission: --issue <number> is required");
    return 64;
  }
  const maxInFlight = Number(flag(args, "--max") ?? process.env.FACTORY_MAX_IN_FLIGHT ?? 4);

  const issues = gh<IssueRef[]>([
    "issue", "list", "--state", "open", "--label", "ready-for-agent",
    "--limit", "100", "--json", "number,createdAt,labels",
  ]).map((i) => ({ ...i, labels: i.labels.map((l: unknown) => String(l)) }));

  const openChanges = gh<OpenChange[]>([
    "pr", "list", "--state", "open", "--limit", "100", "--json", "number,headRefName,labels,isDraft",
  ]).map((p) => ({ ...p, labels: p.labels.map((l: unknown) => String(l)) }));

  const decision = decideAdmission({
    candidate: issue,
    issues,
    openChanges,
    maxInFlight,
    force: args.includes("--force"),
  });

  console.log(decision.run ? "run" : `skip: ${decision.reason}`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `run=${decision.run}\nreason=${decision.reason}\n`);
  }
  return 0;
}

if (process.argv[1]?.endsWith("admission.ts")) process.exitCode = main(process.argv.slice(2));
