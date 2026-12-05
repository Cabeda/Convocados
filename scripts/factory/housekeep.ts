/**
 * Mechanical queue hygiene, in code.
 *
 * Three states used to need a human to notice them:
 *   - a Sweeper Issue for a pull request that has since merged or closed;
 *   - a Change whose review rounds are spent, sitting exactly like work in progress;
 *   - a Change that is merely behind `main`, waiting for someone to click "update".
 *
 * Each is a deterministic rule, so it lives here and runs from the janitor.
 * Every action is independent: one failing `gh` call must not abort the pass,
 * and a failed lookup is never treated as evidence that a pull request closed.
 * `--dry-run` prints what would change and touches nothing.
 */
import { activeAttempts } from "./decisions.ts";
import { loadConfig } from "./config.mjs";
import { latestReview, reviewEntries, signedVerifier } from "./automerge-eligibility.ts";
import { execFileSync } from "node:child_process";

export const NEEDS_HUMAN = "needs-human";
/** The machine marker the Sweeper writes; prose titles are kept as a fallback. */
export const SWEEPER_MARKER = /<!--\s*sweeper-pr:\s*(\d+)\s*-->/;
export const SWEEPER_TITLE = /^\[Sweeper\] PR #(\d+) stuck/;

export interface SweeperIssue {
  number: number;
  title: string;
  body?: string;
}

export type PullState = "OPEN" | "MERGED" | "CLOSED" | "UNKNOWN";

export interface Change {
  number: number;
  reviewDecision: string;
  labels: string[];
  mergeStateStatus: string;
  headRefName: string;
  /** `factory: attempt` comments seen on the Change. */
  attempts: number;
}

/** The pull request a Sweeper Issue is about, from the marker or the old title. */
export function sweeperPr(issue: SweeperIssue): number | null {
  const marker = SWEEPER_MARKER.exec(issue.body ?? "");
  if (marker) return Number(marker[1]);
  const title = SWEEPER_TITLE.exec(issue.title);
  return title ? Number(title[1]) : null;
}

/**
 * Sweeper Issues whose pull request is resolved. `UNKNOWN` (a failed lookup) is
 * not resolution: the Issue stays open rather than losing live evidence.
 */
export function closableSweeperIssues(
  issues: SweeperIssue[],
  pulls: Array<{ number: number; state: PullState }>,
): Array<SweeperIssue & { pr: number }> {
  const byNumber = new Map(pulls.map((p) => [p.number, p.state]));
  const out: Array<SweeperIssue & { pr: number }> = [];
  for (const issue of issues) {
    const pr = sweeperPr(issue);
    if (pr === null) continue;
    const state = byNumber.get(pr) ?? "UNKNOWN";
    if (state === "MERGED" || state === "CLOSED") out.push({ ...issue, pr });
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

function main(args: string[]): number {
  const dryRun = args.includes("--dry-run");
  const repo = process.env.GITHUB_REPOSITORY ?? "Cabeda/Convocados";
  let changed = 0;
  let failed = 0;

  const gh = (argv: string[]): string => {
    if (dryRun) {
      console.log(`  would run: gh ${argv.join(" ")}`);
      return "";
    }
    return execFileSync("gh", argv, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  };
  const ghJson = <T>(argv: string[]): T =>
    JSON.parse(execFileSync("gh", argv, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })) as T;
  /** One unit of work: a failure is logged, counted, and the pass continues. */
  const attempt = (label: string, run: () => void) => {
    try {
      run();
      changed += 1;
    } catch (error) {
      failed += 1;
      const message = error instanceof Error ? error.message : String(error);
      console.error(`${label}: ${message.split("\n")[0]}`);
    }
  };

  // 1. Stale Sweeper Issues.
  type RawIssue = { number: number; title: string; body: string };
  const issues = ghJson<RawIssue[]>([
    "issue", "list", "--repo", repo, "--state", "open", "--label", "factory:explored",
    "--limit", "100", "--json", "number,title,body",
  ]).filter((i) => sweeperPr(i) !== null);

  const pulls = issues.map((i) => {
    const pr = sweeperPr(i)!;
    try {
      const state = ghJson<{ state: PullState }>(["pr", "view", String(pr), "--repo", repo, "--json", "state"]).state;
      return { number: pr, state };
    } catch {
      // Unknown, not closed: a rate limit must not close live evidence.
      return { number: pr, state: "UNKNOWN" as const };
    }
  });
  for (const issue of closableSweeperIssues(issues, pulls)) {
    attempt(`close #${issue.number}`, () => {
      console.log(`close #${issue.number}: pull request #${issue.pr} is resolved`);
      gh(["issue", "comment", String(issue.number), "--repo", repo, "--body",
        `Closing: pull request #${issue.pr} is no longer open, so this evidence is resolved.`]);
      gh(["issue", "close", String(issue.number), "--repo", repo]);
    });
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
      attempt(`update #${change.number}`, () => {
        console.log(`update #${change.number}: behind the base branch`);
        gh(["pr", "update-branch", String(change.number), "--repo", repo]);
      });
    }
    if (!change.headRefName.startsWith("factory/") || change.labels.includes(NEEDS_HUMAN)) continue;
    try {
      const detail = ghJson<{ headRefOid: string; comments: Array<{ body: string; author?: { login?: string } }>; reviews: Array<{ body: string; submittedAt: string; author?: { login?: string } }> }>([
        "pr", "view", String(change.number), "--repo", repo, "--json", "headRefOid,comments,reviews",
      ]);
      const entries = activeAttempts(detail.comments, loadConfig().owner);
      change.attempts = entries.filter((comment) => comment.body.includes("factory: attempt")).length;
      const review = latestReview(reviewEntries(detail), signedVerifier(process.env.FACTORY_APP_KEY ?? ""));
      if ((review?.head === detail.headRefOid && review.verdict === "refuse") || change.mergeStateStatus === "DIRTY") {
        change.reviewDecision = "CHANGES_REQUESTED";
      }
    } catch {
      continue;
    }
    if (!roundsSpent(change, loadConfig().limits.attemptsPerTask)) continue;
    attempt(`needs-human #${change.number}`, () => {
      console.log(`needs-human #${change.number}: ${change.attempts} review rounds spent`);
      gh(["pr", "edit", String(change.number), "--repo", repo, "--add-label", NEEDS_HUMAN]);
      gh(["pr", "comment", String(change.number), "--repo", repo, "--body",
        `**Needs a human.** ${change.attempts} review rounds are spent and the reviewer still refuses. The findings are in its last review; this Change no longer advances on its own.`]);
    });
  }

  console.log(
    dryRun
      ? `dry run: ${changed} change(s) would be made`
      : `${changed} change(s) made${failed > 0 ? `, ${failed} failed` : ""}`,
  );
  return failed > 0 ? 1 : 0;
}

if (process.argv[1]?.endsWith("housekeep.ts")) process.exitCode = main(process.argv.slice(2));
