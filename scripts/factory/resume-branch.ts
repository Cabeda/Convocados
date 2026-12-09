/**
 * The branch a retried implementer should continue.
 *
 * A Blocked run keeps its branch on the remote (`deliver.ts` pushes it and
 * preserves it on a `-delivery-<run id>` copy when a rebuild diverges), so a
 * cleared Block can continue the work instead of paying for the same
 * reproduction twice. This chooses it from `git ls-remote` output.
 */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const BRANCH_REF = /^refs\/heads\/(factory\/[^/]+)$/;
const DELIVERY = /-delivery-(\d+)$/;

export interface Resume {
  branch: string | null;
  /** More than one live branch: a human chooses, the agent does not. */
  ambiguous: string[];
}

export function resumeBranch(refs: string[], issue: number): Resume {
  const prefix = `factory/${issue}-`;
  const names = [
    ...new Set(
      refs
        .map((ref) => ref.trim().match(BRANCH_REF)?.[1])
        .filter((name): name is string => !!name && name.startsWith(prefix)),
    ),
  ];
  const live = names.filter((name) => !DELIVERY.test(name)).sort();
  if (live.length > 1) return { branch: null, ambiguous: live };
  if (live.length === 1) return { branch: live[0], ambiguous: [] };
  // Only delivery copies survive: the newest holds the latest retained work.
  const newest = names.sort((a, b) => deliveryId(a) - deliveryId(b)).at(-1);
  return { branch: newest ?? null, ambiguous: [] };
}

function deliveryId(name: string): number {
  return Number(name.match(DELIVERY)?.[1] ?? 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const issue = Number(process.argv[2]);
  if (!Number.isInteger(issue) || issue < 1) {
    console.error("Usage: resume-branch.ts <issue-number>");
    process.exit(1);
  }
  const refs = execFileSync("git", ["ls-remote", "--heads", "origin", `factory/${issue}-*`], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  })
    .split("\n")
    // `git ls-remote` prints "<sha>\t<ref>"; only the ref is a branch name.
    .map((line) => line.split("\t")[1] ?? "");
  const { branch, ambiguous } = resumeBranch(refs, issue);
  if (branch) console.log(branch);
  else if (ambiguous.length) {
    console.error(`Ambiguous retained branches for #${issue}: ${ambiguous.join(", ")}`);
    process.exit(2);
  }
}
