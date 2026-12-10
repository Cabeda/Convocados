import { changeForIssue, type IssueRef, type OpenChange } from "./admission.ts";

export interface StatusPull extends OpenChange {
  createdAt: string;
  headRefOid: string;
  isCrossRepository: boolean;
  mergeable: string;
  reviewDecision: string | null;
  verdict?: "approved" | "refused" | "pending" | "needs-human";
  roundsLeft?: number;
}

export interface StatusSnapshot {
  pulls: StatusPull[];
  issues: IssueRef[];
}

const states = ["Awaiting review", "Refused (rounds left)", "Approved / unmerged", "Needs human", "Conflicting", "Draft"] as const;
type PullState = typeof states[number];

function pullState(pull: StatusPull, held: boolean): PullState {
  if (held || pull.verdict === "needs-human") return "Needs human";
  if (pull.isDraft) return "Draft";
  if (pull.mergeable === "CONFLICTING") return "Conflicting";
  if (pull.verdict === "refused") return pull.roundsLeft ? "Refused (rounds left)" : "Needs human";
  if (pull.verdict === "approved" || (!pull.verdict && pull.reviewDecision === "APPROVED")) return "Approved / unmerged";
  if (!pull.verdict && pull.reviewDecision === "CHANGES_REQUESTED") return "Needs human";
  return "Awaiting review";
}

type Item = { number: number; createdAt: string };
const oldestFirst = (a: Item, b: Item) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.number - b.number;
const numberList = (items: Item[]) => items.map(item => `#${item.number}`);
function compact(items: string[]): string {
  return items.length > 8 ? `${items.slice(0, 8).join(", ")} (+${items.length - 8} more)` : items.join(", ") || "—";
}

export function formatFactoryStatus(snapshot: StatusSnapshot, waitingLabels: readonly string[]): string {
  const hasHold = (item: { labels: string[] }) => item.labels.some(label => waitingLabels.includes(label));
  const pulls = [...snapshot.pulls].sort(oldestFirst);
  const groups = new Map(states.map(state => [state, [] as string[]]));
  for (const pull of pulls) {
    const state = pullState(pull, hasHold(pull));
    groups.get(state)?.push(state === "Refused (rounds left)"
      ? `#${pull.number} (${pull.roundsLeft} left)` : `#${pull.number}`);
  }
  const changes = pulls.filter(pull => !pull.isCrossRepository);
  const ready: IssueRef[] = [], held: IssueRef[] = [], linked: IssueRef[] = [];
  for (const issue of [...snapshot.issues].sort(oldestFirst)) {
    if (hasHold(issue)) held.push(issue);
    else if (changeForIssue(issue.number, changes)) linked.push(issue);
    else ready.push(issue);
  }
  const oldest = [
    ...pulls.filter(pull => !pull.isDraft || hasHold(pull)).map(pull => ({ ...pull, kind: "PR" })),
    ...[...ready, ...held].map(issue => ({ ...issue, kind: "Issue" })),
  ].sort(oldestFirst)[0];
  const rows: Array<[string, string[]]> = [
    ...Array.from(groups.entries()),
    ["Ready issue queue depth", numberList(ready)],
    ["Ready label, but held", numberList(held)],
    ["Ready label, with open PR", numberList(linked)],
    ["Oldest waiting item", oldest ? [`${oldest.kind} #${oldest.number} (${oldest.createdAt})`] : []],
  ];
  return [
    `${"Factory status".padEnd(27)}${"Count".padStart(6)}  Items`,
    ...rows.map(([label, items]) => `${label.padEnd(27)}${String(items.length).padStart(6)}  ${compact(items)}`),
  ].join("\n");
}
