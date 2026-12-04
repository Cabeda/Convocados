import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.mjs";

interface Comment { body?: string; author?: { login?: string } }
/** An authenticated owner command explicitly renews the bounded repair budget. */
export function activeAttempts<T extends Comment>(comments: T[], owner: string): T[] {
  const resumed = comments.findLastIndex((comment) =>
    comment.author?.login === owner && comment.body?.trim() === "/factory resume");
  return comments.slice(resumed + 1);
}

function main(): void {
  const { owner } = loadConfig();
  const repo = process.env.GITHUB_REPOSITORY ?? "Cabeda/Convocados";
  const gh = (...args: string[]) => execFileSync("gh", args, { encoding: "utf8" }).trim();
  const get = (endpoint: string) => JSON.parse(gh("api", `repos/${repo}/${endpoint}`, "--paginate", "--slurp")).flat();
  const blocked = new Map<number, { number: number; labels: Array<{ name: string }> }>();
  for (const label of ["factory:blocked", "needs-human"]) {
    for (const issue of get(`issues?state=open&labels=${encodeURIComponent(label)}&per_page=100`)) blocked.set(issue.number, issue);
  }
  for (const issue of blocked.values()) {
    const comments = get(`issues/${issue.number}/comments?per_page=100`);
    const events = get(`issues/${issue.number}/events?per_page=100`);
    const lastBlock = events.filter((event: { event: string; label?: { name: string } }) =>
      event.event === "labeled" && ["needs-human", "factory:blocked"].includes(event.label?.name ?? "")).at(-1);
    const since = lastBlock?.created_at ?? "";
    const decision = comments.findLast((comment: { body: string; created_at: string; user: { login: string } }) =>
      comment.user.login === owner && comment.body.trim() === "/factory resume" && comment.created_at >= since);
    if (decision) {
      for (const label of ["factory:blocked", "needs-human"]) {
        if (issue.labels.some((current) => current.name === label)) {
          gh("api", "--method", "DELETE", `repos/${repo}/issues/${issue.number}/labels/${encodeURIComponent(label)}`);
        }
      }
      gh("issue", "comment", String(issue.number), "--repo", repo, "--body", "Owner decision received. The next factory pass resumes this work with a renewed attempt budget.");
      continue;
    }
    const marker = `<!-- factory:decision:${lastBlock?.id ?? issue.number} -->`;
    if (!comments.some((comment: { body: string }) => comment.body.includes(marker))) {
      gh("issue", "comment", String(issue.number), "--repo", repo, "--body", `${marker}\n@${owner} this work needs your decision. Review the latest findings and failed run above. Record your decision here, then comment /factory resume to allow another bounded attempt.`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
