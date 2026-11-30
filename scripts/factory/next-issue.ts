/**
 * Pick the next Issue the Fixer should work.
 *
 * The queue lives on GitHub and is read on every run: an Issue is queued when
 * an Explorer labelled it `factory:explored`, and it leaves the queue when it is
 * Blocked, promoted to the human queue, already has an open Change, or carries a
 * live Claim. Oldest first, so the backlog drains in the order it was filed.
 *
 * This is a module, not a workflow step, because the ordering rules decide which
 * Issue a machine spends an hour on. A regex typo inside a workflow ships green.
 */
import { appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const QUEUED = "factory:explored";
export const BLOCKED = "factory:blocked";
export const HUMAN_QUEUE = "ready-for-agent";
/** The Claim comment, exactly as `janitor.md` and the Factory write it. */
export const CLAIM = "factory: claiming";
/** A Claim is a lease: a run that died must not strand its Issue forever. */
export const CLAIM_TTL_MS = 2 * 60 * 60 * 1000;

/**
 * How many of the machine's own Changes may be open at once.
 *
 * Three lanes every fifteen minutes opened Changes far faster than the Reviewer
 * could read them: 42 open on 2026-11-27, queued behind a pipeline that lands a
 * few an hour, so the newest work sat unread and the oldest rotted to sixteen
 * commits behind. The cap is the queue admitting it is full. It is not a
 * budget — nothing is lost, the Issue stays `factory:explored`, and the cap
 * lifts by itself as Changes land.
 */
export const MAX_OPEN_CHANGES = Number(process.env.FACTORY_MAX_OPEN ?? 8);

export interface IssueSummary {
  number: number;
  createdAt: string;
  labels: Array<{ name: string }>;
  comments: Array<{ body: string; createdAt: string }>;
}

function hasLabel(issue: IssueSummary, label: string): boolean {
  return issue.labels.some((l) => l.name === label);
}

function claimIsLive(issue: IssueSummary, now: number): boolean {
  const last = issue.comments
    .filter((c) => c.body.includes(CLAIM))
    .reduce((newest, c) => Math.max(newest, Date.parse(c.createdAt)), 0);
  return last > 0 && now - last < CLAIM_TTL_MS;
}

/** `factory/<issue>-<slug>` is the only branch the delivery step will push. */
export function hasOpenChange(issue: IssueSummary, headRefs: string[]): boolean {
  return headRefs.some((ref) => ref.startsWith(`factory/${issue.number}-`));
}

export function isQueued(issue: IssueSummary, headRefs: string[], now: number): boolean {
  return (
    hasLabel(issue, QUEUED) &&
    !hasLabel(issue, BLOCKED) &&
    !hasLabel(issue, HUMAN_QUEUE) &&
    !hasOpenChange(issue, headRefs) &&
    !claimIsLive(issue, now)
  );
}

/**
 * Lanes partition the queue by Issue number so two runs can work at once
 * without racing the same Issue. A Claim comment is written after the pick, so
 * two lanes picking simultaneously would both win the read; a deterministic
 * partition removes the race instead of trying to win it.
 */
export interface Lane {
  lane: number;
  lanes: number;
}

export function inLane(issue: IssueSummary, { lane, lanes }: Lane): boolean {
  return lanes <= 1 || issue.number % lanes === lane;
}

/** Every Change this machine owns, which is what the cap counts. */
export function openChangeCount(headRefs: string[]): number {
  return headRefs.filter((ref) => ref.startsWith("factory/")).length;
}

/**
 * What the Fixer says when the cap, not the backlog, is why it did nothing.
 *
 * A full queue used to look exactly like an empty one: the run went green with
 * `issue=` and a line on stderr nobody reads, while nine Changes waited on a
 * person. Most of them wait on Cabeda by design (one human gate), so the signal
 * is for the person: it names the number and the cap, and it adds no comment,
 * Issue or label — a workflow annotation and the run's summary only.
 */
export function queueFullMessage(open: number, cap: number): string {
  return `queue is full: ${open} open Changes awaiting Cabeda (cap ${cap}) — the Fixer starts no new work until some land`;
}

export function pickNext(
  issues: IssueSummary[],
  headRefs: string[],
  now: number,
  partition: Lane = { lane: 0, lanes: 1 },
  maxOpen: number = MAX_OPEN_CHANGES,
): IssueSummary | null {
  if (openChangeCount(headRefs) >= maxOpen) return null;
  const next = issues
    .filter((issue) => inLane(issue, partition))
    .filter((issue) => isQueued(issue, headRefs, now))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.number - b.number)[0];
  return next ?? null;
}

function gh<T>(args: string[]): T {
  return JSON.parse(
    execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }),
  ) as T;
}

function main(): number {
  const repo = process.env.GITHUB_REPOSITORY ?? "Cabeda/Convocados";
  const issues = gh<IssueSummary[]>([
    "issue", "list", "--repo", repo, "--state", "open", "--label", QUEUED,
    "--limit", "200", "--json", "number,createdAt,labels,comments",
  ]);
  const changes = gh<Array<{ headRefName: string }>>([
    "pr", "list", "--repo", repo, "--state", "open", "--limit", "200", "--json", "headRefName",
  ]);

  const lane = Number(process.env.FACTORY_LANE ?? "0");
  const lanes = Number(process.env.FACTORY_LANES ?? "1");
  const partition = { lane: Number.isInteger(lane) ? lane : 0, lanes: lanes > 0 ? lanes : 1 };
  const headRefs = changes.map((p) => p.headRefName);
  const next = pickNext(issues, headRefs, Date.now(), partition);
  if (!next && openChangeCount(headRefs) >= MAX_OPEN_CHANGES) {
    const message = queueFullMessage(openChangeCount(headRefs), MAX_OPEN_CHANGES);
    // A notice annotation shows on the run page; the summary shows on its first
    // screen. Neither posts anything to a Change or an Issue.
    console.log(`::notice title=Queue is full::${message}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Fixer queue\n\n${message}\n`);
    }
  }
  const file = process.env.GITHUB_OUTPUT;
  if (file) {
    appendFileSync(file, `issue=${next?.number ?? ""}\n`);
  } else {
    console.log(next?.number ?? "");
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
