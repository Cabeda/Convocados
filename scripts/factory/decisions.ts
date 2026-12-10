import { hasOwnerMergeNotice } from "./owner-merge.ts";
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadConfig, resolveRole } from "./config.mjs";
import { blockNotice, latestBlockedBy, reportedBlockKind } from "./block-report.ts";

interface Comment { body?: string; author?: { login?: string } }
// The decide job posts the unblock ack as its role identity (janitor → the
// login factory.json names), never under a literal this file could drift
// from. Derive the set from config, like the publishers list in main().
let unblockPublishersCache: Set<string> | null = null;
function unblockPublishers(): Set<string> {
  if (!unblockPublishersCache) {
    const config = loadConfig();
    unblockPublishersCache = new Set([
      "github-actions[bot]",
      ...Object.keys(config.roles).map(role => resolveRole(config, role).login),
    ]);
  }
  return unblockPublishersCache;
}

/**
 * An authenticated owner command explicitly renews the bounded repair budget.
 * So does a publisher's unblock ack: when the Issue a Change was parked on
 * closes, the decisions sweep resumes it without the owner, and the rounds
 * spent before parking must not count against the resumed work.
 */
export function activeAttempts<T extends Comment>(comments: T[], owner: string): T[] {
  const resumed = comments.findLastIndex((comment) =>
    (comment.author?.login === owner && comment.body?.trim() === "/factory resume") ||
    (unblockPublishers().has(comment.author?.login ?? "") && (comment.body ?? "").includes("<!-- factory:unblocked:")));
  return comments.slice(resumed + 1);
}

function main(): void {
  const config = loadConfig();
  const { owner } = config;
  const publishers = [owner, "github-actions[bot]", "convocarados-factory[bot]",
    ...Object.keys(config.roles).map(role => resolveRole(config, role).login)];
  const repo = process.env.GITHUB_REPOSITORY ?? "Cabeda/Convocados";
  const gh = (...args: string[]) => execFileSync("gh", args, { encoding: "utf8" }).trim();
  const get = (endpoint: string) => JSON.parse(gh("api", `repos/${repo}/${endpoint}`, "--paginate", "--slurp")).flat();
  const target = process.env.FACTORY_DECISION_TARGET ?? "";
  if (target && !/^[1-9]\d*$/.test(target)) throw new Error("FACTORY_DECISION_TARGET must be a positive issue number");
  const pick = process.argv.includes("--pick");
  const pendingOnly = process.argv.includes("--pending");
  const complete = process.argv.includes("--complete");
  if (complete && !target) throw new Error("Completing a resume requires FACTORY_DECISION_TARGET");
  const heldLabels = ["factory:blocked", "needs-human"];
  const pendingLabel = "factory:resume-pending";
  const trackedLabels = [...heldLabels, pendingLabel];
  const blocked = new Map<number, { number: number; state: string; labels: Array<{ name: string }>; pull_request?: object }>();
  if (target) {
    const [issue] = get(`issues/${target}`);
    if (issue.state === "open" && issue.labels.some((label: { name: string }) => trackedLabels.includes(label.name))) {
      blocked.set(issue.number, issue);
    }
  } else {
    for (const label of trackedLabels) {
      for (const issue of get(`issues?state=open&labels=${encodeURIComponent(label)}&per_page=100`)) blocked.set(issue.number, issue);
    }
  }
  const targets: number[] = [];
  let resumed = false;
  for (const issue of blocked.values()) {
    const held = issue.labels.some(label => heldLabels.includes(label.name));
    const pending = issue.labels.some(label => label.name === pendingLabel);
    const removeLabel = (label: string) => gh("api", "--method", "DELETE", `repos/${repo}/issues/${issue.number}/labels/${encodeURIComponent(label)}`);
    if (complete) {
      // Only the successful wake step completes this durable handoff. A new
      // hold is left for its own decision rather than being acknowledged here.
      if (pending && !held) removeLabel(pendingLabel);
      continue;
    }
    const comments = get(`issues/${issue.number}/comments?per_page=100`);
    const events = get(`issues/${issue.number}/events?per_page=100`);
    const lastBlock = events.filter((event: { event: string; label?: { name: string } }) =>
      event.event === "labeled" && heldLabels.includes(event.label?.name ?? "")).at(-1);
    const since = lastBlock?.created_at ?? "";
    const decision = comments.findLast((comment: { body: string; created_at: string; user: { login: string } }) =>
      comment.user.login === owner && comment.body.trim() === "/factory resume" && comment.created_at > since);
    // Parked on an unrelated blocker: the factory resumes it on its own once
    // the blocker Issue closes. No owner command, no decision block. A marker
    // belongs to the current hold iff no hold has ended after it: the park job
    // comments BEFORE it labels, so the current label event postdates its own
    // marker, while a stale marker predates the removal that ended its park.
    // And `--pick`/`--pending` are read-only modes: pick only targets the
    // Change; the write-capable decide run posts the ack and clears the hold,
    // wake reads the ack back.
    const unblocked = comments.some((comment: { body: string; created_at: string; user: { login: string } }) =>
      publishers.includes(comment.user.login) && comment.body.includes("<!-- factory:unblocked:") && comment.created_at > since);
    const lastRemoval = events.filter((event: { event: string; label?: { name: string } }) =>
      event.event === "unlabeled" && heldLabels.includes(event.label?.name ?? "")).at(-1)?.created_at ?? "";
    if (held && !pending) {
      const blocker = latestBlockedBy(comments
        .filter((comment: { created_at: string }) => !lastRemoval || comment.created_at > lastRemoval)
        .map((comment: { body: string }) => comment.body));
      if (blocker) {
        const [blockerIssue] = get(`issues/${blocker}`);
        if (blockerIssue?.state === "closed") {
          if (pick) { targets.push(issue.number); continue; }
          if (!pendingOnly) {
            // Same durable handoff as an owner resume: wake re-reads this
            // Change by its pending label after the holds are gone.
            if (target && !pending) {
              gh("label", "create", pendingLabel, "--repo", repo, "--color", "d4c5f9", "--force");
              gh("issue", "edit", String(issue.number), "--repo", repo, "--add-label", pendingLabel);
            }
            const ack = `<!-- factory:unblocked:${blocker} -->`;
            if (!comments.some((comment: { body: string }) => comment.body.includes(ack))) {
              gh("issue", "comment", String(issue.number), "--repo", repo, "--body", `${ack}\nBlocker #${blocker} is closed. Resuming this work with a renewed attempt budget.`);
            }
            for (const label of heldLabels) {
              if (issue.labels.some((current) => current.name === label)) removeLabel(label);
            }
            resumed = true;
          }
          continue;
        }
      }
    }
    const marker = `<!-- factory:decision:${lastBlock?.id ?? issue.number} -->`;
    let notified = comments.some((comment: { body: string }) => comment.body.includes(marker));
    if (!notified && issue.pull_request && lastBlock?.label?.name === "needs-human") {
      const [pr] = get(`pulls/${issue.number}`);
      notified = hasOwnerMergeNotice(pr.head.sha, comments.map((comment: { body: string; created_at?: string; user: { login: string } }) =>
        ({ author: comment.user.login, body: comment.body, createdAt: comment.created_at })), owner,
        { repo, number: issue.number, key: process.env.FACTORY_APP_KEY ?? "" });
    }
    if (pendingOnly) {
      resumed ||= (pending && !held && !!decision) || (!held && unblocked);
      continue;
    }
    if (pick) {
      if (decision || pending || (held && !notified)) targets.push(issue.number);
      continue;
    }
    if (decision) {
      // Persist before clearing any hold: API/dispatch failures remain visible
      // to the backup picker even after the issue is no longer blocked.
      if (target && !pending) {
        gh("label", "create", pendingLabel, "--repo", repo, "--color", "d4c5f9", "--force");
        gh("issue", "edit", String(issue.number), "--repo", repo, "--add-label", pendingLabel);
      }
      const ack = `<!-- factory:resuming:${lastBlock?.id ?? issue.number} -->`;
      if (!comments.some((comment: { body: string }) => comment.body.includes(ack))) {
        gh("issue", "comment", String(issue.number), "--repo", repo, "--body", `${ack}\nOwner decision received. Resuming this work with a renewed attempt budget.`);
      }
      for (const label of heldLabels) {
        if (issue.labels.some((current) => current.name === label)) {
          removeLabel(label);
        }
      }
      resumed = true;
      continue;
    }
    if (pending) removeLabel(pendingLabel); // A newer block invalidated the old handoff.
    if (held && !notified) {
      const kind = reportedBlockKind(comments.map((comment: { body: string; created_at: string; user: { login: string } }) =>
        ({ body: comment.body, author: comment.user.login, createdAt: comment.created_at })), since, publishers);
      // A block that does not say which head it is about goes stale silently:
      // bases move dozens of commits a day here. Name the head when we can.
      let facts = "";
      if (issue.pull_request) {
        try {
          const [pr] = get(`pulls/${issue.number}`);
          facts = `head ${String(pr.head?.sha ?? "?").slice(0, 7)} into ${pr.base?.ref ?? "?"}, mergeable=${pr.mergeable ?? "unknown"}`;
        } catch { facts = ""; }
      }
      gh("issue", "comment", String(issue.number), "--repo", repo, "--body", `${marker}\n${blockNotice(kind, owner, undefined, facts)}`);
    }
  }
  const output = pick ? `targets=${JSON.stringify(targets.sort((a, b) => a - b))}` : `resumed=${resumed}`;
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${output}\n`);
  else console.log(output);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
