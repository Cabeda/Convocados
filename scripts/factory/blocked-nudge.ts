/**
 * Nudge a Blocked Issue that has waited for a human — and only then.
 *
 * This used to be an instruction to the janitor agent ("no human comment in 7
 * days, comment once asking for a decision"). The agent read it loosely: the
 * "Awaiting a decision … no human in 7 days" comment landed after about a day,
 * on Issues the factory itself had just blocked. A threshold that has to be
 * exactly seven days is arithmetic, not judgement, so it lives here with a
 * test, and the agent no longer does it.
 *
 * The clock starts at the later of:
 *   - when `factory:blocked` was applied, and
 *   - the last comment a human wrote.
 * A bot's comment — the Blocked report itself, a Claim, an earlier nudge —
 * never restarts it, and never counts as a decision.
 *
 * Usage:
 *   node scripts/factory/blocked-nudge.ts            # nudge what is due
 *   DRY_RUN=true node scripts/factory/blocked-nudge.ts
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, resolveRole } from "./config.mjs";

export const NUDGE_MARKER = "<!-- factory:nudge -->";
export const NUDGE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
export const BLOCKED_LABEL = "factory:blocked";

export interface BlockedIssue {
  number: number;
  /** When `factory:blocked` was last applied; null when GitHub did not say. */
  blockedAt: string | null;
  comments: Array<{ body: string; createdAt: string; author: string }>;
}

/** A machine's comment is never a human decision. */
export function isBot(login: string): boolean {
  const config = loadConfig();
  const identities = Object.keys(config.roles).map(role => resolveRole(config, role).login);
  return (
    login === "" ||
    /\[bot\]$/.test(login) ||
    login.startsWith("app/") ||
    login === "github-actions" ||
    login === "convocarados-factory" ||
    identities.some(identity => login === identity || login === identity.replace(/\[bot\]$/, ""))
  );
}

export interface Verdict {
  nudge: boolean;
  /** Why not (or why), for the run log. */
  reason: string;
}

/**
 * The start of the current quiet period: the later of the label and the last
 * comment a person wrote. One definition, so the nudge and the sentence it
 * posts can never disagree about the interval.
 */
export function quietSince(issue: BlockedIssue): number {
  const blockedAt = issue.blockedAt ? Date.parse(issue.blockedAt) : Number.NaN;
  const lastHuman = issue.comments
    .filter((c) => !isBot(c.author))
    .reduce((newest, c) => Math.max(newest, Date.parse(c.createdAt) || 0), 0);
  return Math.max(blockedAt, lastHuman);
}

export function decideNudge(issue: BlockedIssue, now: number): Verdict {
  const since = quietSince(issue);
  // Unknown start means unknown age. Failing open here is how a fresh Block got
  // nudged within the hour; NaN propagates through max above.
  if (Number.isNaN(since)) return { nudge: false, reason: "cannot tell when it was blocked" };

  const age = now - since;
  if (age < NUDGE_AFTER_MS) {
    const days = (age / 86_400_000).toFixed(1);
    return { nudge: false, reason: `quiet for ${days} days, under the 7 it takes` };
  }

  // Once per quiet period: a nudge after the clock started is already asking.
  const asked = issue.comments.some(
    (c) => c.body.includes(NUDGE_MARKER) && (Date.parse(c.createdAt) || 0) >= since,
  );
  if (asked) return { nudge: false, reason: "already asked in this quiet period" };

  return { nudge: true, reason: `quiet for ${Math.floor(age / 86_400_000)} days` };
}

export function nudgeBody(issue: BlockedIssue, now: number): string {
  const days = Math.floor((now - quietSince(issue)) / 86_400_000);
  return [
    NUDGE_MARKER,
    `**Blocked work needs triage.** This Issue has been \`${BLOCKED_LABEL}\` with no comment from a person for ${days} days.`,
    "Inspect the recorded cause: technical failures need recovery; an owner decision must state a concrete choice and recommendation. Existing budgets and authenticated resume rules still apply.",
  ].join("\n\n");
}

function gh(args: string[]): string {
  return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** The last time the label was applied; the issue's own timeline says so. */
function blockedAt(repo: string, issue: number): string | null {
  try {
    const out = gh([
      "api", `repos/${repo}/issues/${issue}/events`, "--paginate", "--jq",
      `[.[] | select(.event == "labeled" and .label.name == "${BLOCKED_LABEL}") | .created_at] | max // empty`,
    ]).trim();
    // `--paginate` prints one result per page; the latest of them wins.
    return out.split("\n").filter(Boolean).sort().pop() ?? null;
  } catch {
    return null;
  }
}

function main(): number {
  const repo = process.env.GITHUB_REPOSITORY ?? "Cabeda/Convocados";
  const dryRun = process.env.DRY_RUN === "true";
  const now = Date.now();

  const raw = JSON.parse(
    gh([
      "issue", "list", "--repo", repo, "--state", "open", "--label", BLOCKED_LABEL,
      "--limit", "100", "--json", "number,comments",
    ]),
  ) as Array<{ number: number; comments: Array<{ body: string; createdAt: string; author?: { login?: string } | null }> }>;

  let nudged = 0;
  for (const item of raw) {
    const issue: BlockedIssue = {
      number: item.number,
      blockedAt: blockedAt(repo, item.number),
      comments: item.comments.map((c) => ({
        body: c.body ?? "",
        createdAt: c.createdAt,
        author: c.author?.login ?? "",
      })),
    };
    const verdict = decideNudge(issue, now);
    console.log(`#${issue.number}: ${verdict.nudge ? "nudge" : "leave"} — ${verdict.reason}`);
    if (!verdict.nudge || dryRun) continue;
    gh(["issue", "comment", String(issue.number), "--repo", repo, "--body", nudgeBody(issue, now)]);
    nudged += 1;
  }
  console.log(dryRun ? "Dry run: nothing posted." : `Nudged ${nudged} Issue(s).`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
