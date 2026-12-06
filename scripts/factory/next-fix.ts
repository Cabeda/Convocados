/**
 * Pick the factory Change the Fixer should answer next.
 *
 * Same reason as `next-review.ts`: the agent action refuses a run whose actor
 * is the App, and every machine push makes the App the actor. A scheduled run's
 * actor is the human who last touched the workflow, so both machine roles are
 * schedule-driven.
 *
 * A Change needs a round when the *latest* review names the current head and
 * carries the findings marker. A push changes the head, which hands it back to
 * the Reviewer; a round that changes nothing leaves the marker in place, so the
 * Attempt budget — not this predicate — is what stops that loop.
 */
import { activeAttempts } from "./decisions.ts";
import { loadConfig } from "./config.mjs";
import { currentFailures, loadCheckEvidence } from "./check-evidence.ts";
import { appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  latestReview,
  type ReviewEntry,
  reviewEntries,
  type SignatureCheck,
  signedVerifier,
} from "./automerge-eligibility.ts";

/** Only a marker the Reviewer's job could sign counts, even for picking. */
const verify: SignatureCheck = (head, verdict, signature) =>
  signedVerifier(process.env.FACTORY_APP_KEY ?? "")(head, verdict, signature);

export const ROUND_BUDGET = loadConfig().limits.attemptsPerTask;
const ATTEMPT = "factory: attempt <review>";

export interface FixCandidate {
  number: number;
  headRefName: string;
  headRefOid: string;
  /** Comments and formal reviews, already normalised by `reviewEntries`. */
  entries: ReviewEntry[];
  /** Required checks that did not pass. A red one is always worth a round. */
  failingChecks: string[];
  mergeable?: string;
  labels?: string[];
}

export function repairReason(pr: FixCandidate): string | null {
  if (!pr.headRefName.startsWith("factory/")) return null;

  if (pr.labels?.some((label) => ["needs-human", "factory:blocked"].includes(label))) return null;
  const entries = pr.entries ?? [];
  const rounds = activeAttempts(entries.map((entry) => ({ ...entry, author: { login: entry.author } })), loadConfig().owner).filter((c) => (c.body ?? "").includes(ATTEMPT)).length;
  if (rounds >= ROUND_BUDGET) return null;

  if (pr.mergeable === "CONFLICTING" && loadConfig().autonomy.resolveConflicts) return `head ${pr.headRefOid} conflicts with the base`;
  if ((pr.failingChecks ?? []).length > 0) return `head ${pr.headRefOid}: ${pr.failingChecks.join("; ")}`;

  // `latestReview` is author-scoped and time-ordered, so a forged or older
  // marker cannot start a round against the wrong head.
  const latest = latestReview(entries, verify);
  if (!latest || !pr.headRefOid.startsWith(latest.head)) return null;
  // A refusal with no findings is a Hard Block a human must take: a round would
  // change code the Reviewer did not ask to change.
  return latest.verdict === "refuse" && latest.body.includes("<!-- factory:findings -->") ? `signed review refused ${latest.head} with findings` : null;
}

export function needsFix(pr: FixCandidate): boolean { return repairReason(pr) !== null; }

export function pickFix(candidates: FixCandidate[]): FixCandidate | null {
  return candidates.filter(needsFix).sort((a, b) => a.number - b.number)[0] ?? null;
}

/**
 * The picker, asked about one Change. An event relay (`factory-fix-loop.yml`,
 * job `kick`) names the Change an event was about; the round it starts must
 * still run the same predicate, or a comment and a red suite arriving together
 * would spend two of the three rounds on one set of findings.
 *
 * `undefined`/`NaN` means "no restriction": the ordinary pick.
 */
export function restrictTo<T extends { number: number }>(candidates: T[], only: number | undefined): T[] {
  if (only === undefined || Number.isNaN(only)) return candidates;
  return candidates.filter((c) => c.number === only);
}

function gh<T>(args: string[]): T {
  return JSON.parse(
    execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }),
  ) as T;
}

function main(): number {
  const repo = process.env.GITHUB_REPOSITORY ?? "Cabeda/Convocados";
  const raw = gh<
    Array<{ number: number; headRefName: string; headRefOid: string; comments: unknown[]; reviews: unknown[]; mergeable: string; labels: Array<{ name: string }> }>
  >([
    "pr", "list", "--repo", repo, "--state", "open", "--limit", "100",
    "--json", "number,headRefName,headRefOid,comments,reviews,mergeable,labels",
  ]);

  const only = process.env.FACTORY_ONLY_PR ? Number(process.env.FACTORY_ONLY_PR) : undefined;
  const prs: FixCandidate[] = restrictTo(raw, only).filter(pr => pr.headRefName.startsWith("factory/") &&
    !pr.labels.some(label => ["needs-human", "factory:blocked"].includes(label.name))).map((pr) => ({
    number: pr.number,
    mergeable: pr.mergeable,
    labels: pr.labels.map((label) => label.name),
    headRefName: pr.headRefName,
    headRefOid: pr.headRefOid,
    entries: reviewEntries(pr as never),
    failingChecks: currentFailures(loadCheckEvidence(repo, pr.headRefOid)),
  }));

  const next = pickFix(prs);
  if (process.argv.includes("--reason")) {
    // One bounded line is safe to carry through GITHUB_OUTPUT and the ledger.
    console.log((next ? repairReason(next) ?? "" : "").replace(/[\r\n<>`]/g, " ").slice(0, 1500));
    return 0;
  }
  const file = process.env.GITHUB_OUTPUT;
  if (file) {
    appendFileSync(file, `pr=${next?.number ?? ""}\n`);
  } else {
    console.log(next?.number ?? "");
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
