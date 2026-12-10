import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { DEFAULT_READY_LABEL, DEFAULT_WAITING_ON_HUMAN, type IssueRef } from "./admission.ts";
import { loadConfig, resolveRole } from "./config.mjs";
import { activeAttempts } from "./decisions.ts";
import { REVIEWED_MARKER, VERDICT_MARKER } from "./automerge-eligibility.ts";
import { formatFactoryStatus, type StatusPull, type StatusSnapshot } from "./status-view.ts";

interface StatusPolicy {
  owner: string;
  reviewer: string;
  roundBudget: number;
  attemptWriters: readonly string[];
  readyLabel: string;
  waitingLabels: readonly string[];
}

interface ReviewCheck {
  id: number;
  head_sha: string;
  name: string;
  status: string;
  conclusion: string | null;
  app: { slug: string } | null;
  output: { title: string | null } | null;
}
interface IssueComment {
  id: number;
  body: string | null;
  user: { login: string } | null;
}
type RunGh = (args: string[]) => string;
const listLimit = 1000;

const gh: RunGh = args => execFileSync("gh", args, {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000, maxBuffer: 8 * 1024 * 1024,
});
const jsonLines = <T>(stdout: string): T[] =>
  stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as T);

function fetchList<T>(run: RunGh, args: string[]): T[] {
  const rows: T[] = JSON.parse(run([...args, "--limit", String(listLimit)]));
  if (!Array.isArray(rows) || rows.length >= listLimit) throw new Error("GitHub list is incomplete; no status published");
  return rows;
}

function readReview(run: RunGh, repo: string, pull: StatusPull, policy: StatusPolicy): Partial<StatusPull> {
  if (!/^[a-f\d]{40}$/i.test(pull.headRefOid) || !Number.isSafeInteger(pull.number) || pull.number < 1) {
    throw new Error("Invalid pull request status target");
  }
  const checks = jsonLines<ReviewCheck>(run([
    "api", `repos/${repo}/commits/${pull.headRefOid}/check-runs?check_name=Factory%20Review&filter=all&per_page=100`,
    "--paginate", "--jq", ".check_runs[]",
  ]));
  const current = checks
    .filter(check => check.head_sha === pull.headRefOid && check.name === "Factory Review" && check.app?.slug === policy.reviewer)
    .sort((a, b) => b.id - a.id)[0];
  if (current?.status === "completed" && current.conclusion === "success") return { verdict: "approved" };
  if (current?.status !== "completed" || current.conclusion !== "failure" || current.output?.title !== "refuse") {
    return { verdict: "pending" };
  }
  const rawComments = jsonLines<IssueComment>(run([
    "api", `repos/${repo}/issues/${pull.number}/comments?per_page=100`, "--paginate", "--jq", ".[]",
  ]));
  // This is an operator hint, not merge authority. The exact-head check is
  // already App-authored; use that App's latest exact-head report to tell
  // repairable findings from a refusal that requires an owner decision.
  const review = rawComments.filter(comment =>
    comment.user?.login === `${policy.reviewer}[bot]` &&
    comment.body?.match(REVIEWED_MARKER)?.[1] === pull.headRefOid,
  ).sort((a, b) => b.id - a.id)[0];
  if (review?.body?.match(VERDICT_MARKER)?.[1] !== "refuse" ||
      !review.body.includes("<!-- factory:findings -->")) {
    return { verdict: "needs-human" };
  }
  const comments = rawComments.map(comment => ({ body: comment.body ?? "", author: { login: comment.user?.login } }));
  const used = activeAttempts(comments, policy.owner).filter(comment =>
    comment.author.login && policy.attemptWriters.includes(comment.author.login) &&
    /^factory: attempt <review> \(\d+\/\d+\)/.test(comment.body),
  ).length;
  return { verdict: "refused", roundsLeft: Math.max(0, policy.roundBudget - used) };
}

export function fetchFactoryStatus(repo: string, policy: StatusPolicy, run: RunGh = gh): StatusSnapshot {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("Invalid GitHub repository");
  type Raw<T> = Omit<T, "labels"> & { labels: Array<{ name: string }> };
  const pulls = fetchList<Raw<StatusPull>>(run, [
    "pr", "list", "--repo", repo, "--state", "open",
    "--json", "number,createdAt,updatedAt,labels,headRefName,headRefOid,isDraft,isCrossRepository,mergeable,reviewDecision",
  ]).map(pull => ({ ...pull, labels: pull.labels.map(label => label.name) }));
  const issues = fetchList<Raw<IssueRef>>(run, [
    "issue", "list", "--repo", repo, "--state", "open", "--label", policy.readyLabel,
    "--json", "number,createdAt,labels",
  ]).map(issue => ({ ...issue, labels: issue.labels.map(label => label.name) }));
  return {
    issues,
    pulls: pulls.map(pull => {
      if (pull.isCrossRepository || !pull.headRefName.startsWith("factory/") || pull.isDraft ||
          pull.mergeable === "CONFLICTING" || pull.labels.some(label => policy.waitingLabels.includes(label))) return pull;
      return { ...pull, ...readReview(run, repo, pull, policy) };
    }),
  };
}

function main(): void {
  const config = loadConfig();
  const repo = process.env.GITHUB_REPOSITORY ?? gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]).trim();
  const policy = {
    owner: config.owner,
    reviewer: resolveRole(config, "reviewer").login.replace(/\[bot\]$/, ""),
    roundBudget: config.limits.attemptsPerTask,
    attemptWriters: [config.owner, "github-actions[bot]", resolveRole(config, "repairer").login, resolveRole(config, "integrator").login],
    readyLabel: process.env.FACTORY_READY_LABEL || DEFAULT_READY_LABEL,
    waitingLabels: process.env.FACTORY_BLOCKED_LABEL
      ? ["needs-human", process.env.FACTORY_BLOCKED_LABEL] : DEFAULT_WAITING_ON_HUMAN,
  };
  console.log(formatFactoryStatus(fetchFactoryStatus(repo, policy), policy.waitingLabels));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    console.error(`factory status: ${stderr?.split("\n")[0] || (error as Error).message}`);
    process.exitCode = 1;
  }
}
