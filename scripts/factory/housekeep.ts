/**
 * Mechanical queue hygiene, in code.
 *
 * Three states used to need a human to notice them:
 *   - a Sweeper Issue for a pull request that has since merged or closed;
 *   - a Change whose review rounds are spent, sitting exactly like work in progress;
 *   - a Change that is merely behind `main`, waiting for someone to click "update".
 *
 * Each is a deterministic rule, so it lives here and runs from the janitor.
 * `--dry-run` prints what would change and touches nothing.
 */
import { execFileSync } from "node:child_process";

export const NEEDS_HUMAN = "needs-human";
export const SWEEPER_TITLE = /^\[Sweeper\] PR #(\d+) stuck/;

export interface SweeperIssue {
  number: number;
  title: string;
}

export interface PullState {
  number: number;
  state: "OPEN" | "MERGED" | "CLOSED";
}

export interface Change {
  number: number;
  reviewDecision: string;
  labels: string[];
  mergeStateStatus: string;
  headRefName: string;
  /** `factory: attempt` comments seen on the Change. */
  attempts: number;
}

/** Sweeper Issues whose pull request is no longer open. */
export function closableSweeperIssues(issues: SweeperIssue[], pulls: PullState[]): Array<SweeperIssue & { pr: number }> {
  const byNumber = new Map(pulls.map((p) => [p.number, p.state]));
  const out: Array<SweeperIssue & { pr: number }> = [];
  for (const issue of issues) {
    const match = SWEEPER_TITLE.exec(issue.title);
    if (!match) continue;
    const pr = Number(match[1]);
    if (byNumber.get(pr) !== "OPEN") out.push({ ...issue, pr });
  }
  return out;
}

/** A Change the machine can no longer advance: every review round is spent. */
export function roundsSpent(change: Change, maxRounds = 3): boolean {
  return change.reviewDecision === "CHANGES_REQUESTED" && change.attempts >= maxRounds;
}

/** A Change that is only behind the base branch: GitHub can update it for us. */
export function behindBase(change: Change): boolean {
  return change.mergeStateStatus === "BEHIND" && /^(factory|opencode)\//.test(change.headRefName);
}

function gh(args: string[], dryRun: boolean): string {
  const command = ["gh", ...args].join(" ");
  if (dryRun) {
    console.log(`  would run: ${command}`);
    return "";
  }
  return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function ghJson<T>(args: string[]): T {
  return JSON.parse(execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })) as T;
}

function main(args: string[]): number {
  const dryRun = args.includes("--dry-run");
  const repo = process.env.GITHUB_REPOSITORY ?? "Cabeda/Convocados";
  let changed = 0;

  // 1. Stale Sweeper Issues.
  type RawIssue = { number: number; title: string; labels: Array<{ name: string }> };
  const issues = ghJson<RawIssue[]>([
    "issue", "list", "--repo", repo, "--state", "open", "--label", "factory:explored",
    "--limit", "100", "--json", "number,title,labels",
  ]);
  const candidates = issues
    .map((i) => ({ number: i.number, title: i.title }))
    .filter((i) => SWEEPER_TITLE.test(i.title));
  const pulls = candidates.map((i) => {
    const pr = Number(SWEEPER_TITLE.exec(i.title)![1]);
    try {
      const state = ghJson<{ state: PullState["state"] }>([
        "pr", "view", String(pr), "--repo", repo, "--json", "state",
      ]).state;
      return { number: pr, state };
    } catch {
      return { number: pr, state: "CLOSED" as const };
    }
  });
  for (const issue of closableSweeperIssues(candidates, pulls)) {
    console.log(`close #${issue.number}: its pull request #${issue.pr} is no longer open`);
    gh(["issue", "comment", String(issue.number), "--repo", repo, "--body",
      `Closing: pull request #${issue.pr} is no longer open, so this evidence is resolved.`], dryRun);
    gh(["issue", "close", String(issue.number), "--repo", repo], dryRun);
    changed += 1;
  }

  // 2. Changes whose review rounds are spent, and 3. Changes only behind base.
  type RawChange = {
    number: number; reviewDecision: string; labels: Array<{ name: string }>;
    mergeStateStatus: string; headRefName: string;
  };
  const changes = ghJson<RawChange[]>([
    "pr", "list", "--repo", repo, "--state", "open", "--limit", "100",
    "--json", "number,reviewDecision,labels,mergeStateStatus,headRefName",
  ]).map((c) => ({
    number: c.number,
    reviewDecision: c.reviewDecision,
    labels: c.labels.map((l) => l.name),
    mergeStateStatus: c.mergeStateStatus,
    headRefName: c.headRefName,
    attempts: 0,
  }));

  for (const change of changes) {
    if (behindBase(change)) {
      console.log(`update #${change.number}: behind ${"main"}`);
      gh(["pr", "update-branch", String(change.number), "--repo", repo], dryRun);
      changed += 1;
    }
    if (change.reviewDecision !== "CHANGES_REQUESTED" || change.labels.includes(NEEDS_HUMAN)) continue;
    const comments = ghJson<{ comments: Array<{ body: string }> }>([
      "pr", "view", String(change.number), "--repo", repo, "--json", "comments",
    ]).comments;
    change.attempts = comments.filter((c) => c.body.includes("factory: attempt")).length;
    if (!roundsSpent(change)) continue;
    console.log(`needs-human #${change.number}: ${change.attempts} review rounds spent`);
    gh(["pr", "edit", String(change.number), "--repo", repo, "--add-label", NEEDS_HUMAN], dryRun);
    gh(["pr", "comment", String(change.number), "--repo", repo, "--body",
      `**Needs a human.** ${change.attempts} review rounds are spent and the reviewer still refuses. The findings are in its last review; this Change no longer advances on its own.`], dryRun);
    changed += 1;
  }

  console.log(dryRun ? `dry run: ${changed} change(s) would be made` : `${changed} change(s) made`);
  return 0;
}

if (process.argv[1]?.endsWith("housekeep.ts")) process.exitCode = main(process.argv.slice(2));
