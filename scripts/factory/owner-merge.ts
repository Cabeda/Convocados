import { createHmac, timingSafeEqual } from "node:crypto";
import { BEHIND_BASE, decideFactoryMerge, isTwoWayDoor, type FactoryFacts } from "./automerge-eligibility.ts";
import { roleLogin } from "./config.mjs";

interface NoticeEntry { author: string; body: string; createdAt?: string }
interface NoticeContext { repo: string; number: number; key: string }
/** Domain-bound receipts cannot be replayed as review approvals or on another target. */
export function signOwnerMergeNotice(head: string, entries: NoticeEntry[], owner: string, context: NoticeContext): string | null {
  const resumes = entries.filter(entry => entry.author === owner && entry.body.trim() === "/factory resume");
  const last = resumes.at(-1);
  const resumedAt = last ? Date.parse(last.createdAt ?? "") : 0;
  if (!context.key || (last && !Number.isFinite(resumedAt))) return null;
  // Count commands in the same timestamp too: GitHub timestamps have second precision.
  const generation = last ? `${resumedAt}:${resumes.filter(entry => Date.parse(entry.createdAt ?? "") === resumedAt).length}` : "initial";
  const payload = JSON.stringify(["factory:owner-merge:v1", context.repo, context.number, head, owner, generation]);
  const signature = createHmac("sha256", context.key).update(payload).digest("hex");
  return `<!-- factory:owner-merge:${head}:${signature} -->`;
}
/** An authenticated resume starts a new decision generation, even on the same head. */
export function hasOwnerMergeNotice(head: string, entries: NoticeEntry[], owner: string, context: NoticeContext): boolean {
  const expected = signOwnerMergeNotice(head, entries, owner, context);
  if (!expected) return false;
  const resumed = entries.findLastIndex(entry => entry.author === owner && entry.body.trim() === "/factory resume");
  const login = (value: string) => value.replace(/^app\//, "").replace(/\[bot\]$/, "");
  return entries.slice(resumed + 1).some(entry => {
    if (login(entry.author) !== login(roleLogin("merger"))) return false;
    const marker = entry.body.match(/^<!-- factory:owner-merge:[a-f0-9]{40}:[a-f0-9]{64} -->(?=\n)/)?.[0];
    return !!marker && marker.length === expected.length && timingSafeEqual(Buffer.from(marker), Buffer.from(expected));
  });
}

/** A notification/queue handoff only. This never grants merge authority. */
export function handoffOwnerMerge(
  facts: FactoryFacts,
  run: (args: string[]) => string,
  { owner, repo, dryRun = false, key = process.env.FACTORY_APP_KEY ?? "" }: { owner: string; repo: string; dryRun?: boolean; key?: string },
): boolean {
  const door = isTwoWayDoor(facts.files);
  if (door.eligible) return false;
  const context = { repo, number: facts.number, key };
  const marker = signOwnerMergeNotice(facts.headRefOid, facts.reviews, owner, context);
  if (!marker) return false;
  const notified = hasOwnerMergeNotice(facts.headRefOid, facts.reviews, owner, context);
  // Reuse every non-door gate; never duplicate or relax the actual merge path.
  const gates = decideFactoryMerge({ ...facts, files: [], labels: facts.labels.filter(label => label !== "needs-human") });
  // An exact-head notice persists a pending label write across a base advance.
  // Failed checks, invalid signatures and changed heads still fail closed.
  if (gates.reasons.some(reason => !(notified && reason.includes(BEHIND_BASE)))) return false;
  if (dryRun) return true;
  if (run(["pr", "view", String(facts.number), "--repo", repo, "--json", "headRefOid", "--jq", ".headRefOid"]).trim() !== facts.headRefOid) return false;
  if (!notified) {
    run(["pr", "comment", String(facts.number), "--repo", repo, "--body", `${marker}\n@${owner} this Change is green and approved on ${facts.headRefOid}, but only the owner may merge its one-way changes:\n\n${door.reasons.map(reason => `- ${reason}`).join("\n")}\n\nIt is being handed out of the active queue so other ready Issues can proceed. Review and merge it yourself when ready; fresh checks and review remain required after any head change.`]);
  }
  if (!facts.labels.includes("needs-human")) {
    // Pull requests:write already permits labels on PRs; no new token scope.
    run(["api", "--method", "POST", `repos/${repo}/issues/${facts.number}/labels`, "--field", "labels[]=needs-human"]);
  }
  return true;
}
