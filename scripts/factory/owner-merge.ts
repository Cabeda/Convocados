import { BEHIND_BASE, decideFactoryMerge, isTwoWayDoor, type FactoryFacts } from "./automerge-eligibility.ts";
import { roleLogin } from "./config.mjs";

interface NoticeEntry { author: string; body: string }
/** An authenticated resume starts a new decision generation, even on the same head. */
export function hasOwnerMergeNotice(head: string, entries: NoticeEntry[], owner: string): boolean {
  const resumed = entries.findLastIndex(entry => entry.author === owner && entry.body.trim() === "/factory resume");
  const login = (value: string) => value.replace(/^app\//, "").replace(/\[bot\]$/, "");
  return entries.slice(resumed + 1).some(entry => login(entry.author) === login(roleLogin("merger")) &&
    entry.body.startsWith(`<!-- factory:owner-merge:${head} -->\n`));
}

/** A notification/queue handoff only. This never grants merge authority. */
export function handoffOwnerMerge(
  facts: FactoryFacts,
  run: (args: string[]) => string,
  { owner, repo, dryRun = false }: { owner: string; repo: string; dryRun?: boolean },
): boolean {
  const door = isTwoWayDoor(facts.files);
  if (door.eligible) return false;
  const marker = `<!-- factory:owner-merge:${facts.headRefOid} -->`;
  const notified = hasOwnerMergeNotice(facts.headRefOid, facts.reviews, owner);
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
