/**
 * Deliver what the Factory agent produced, under a token minted now.
 *
 * An App token lives 60 minutes; the agent step may run 110. Minting it in the
 * agent's job (#937) meant every long run finished, died on `git push` with
 * `Bad credentials`, and still reported success. So the agent only commits and
 * writes `.factory-handoff/`; this runs later, with a fresh token.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { blockKind, blockNotice, type BlockKind } from "./block-report.ts";
import { loadConfig } from "./config.mjs";

export type Status = "review" | "blocked";

export interface Handoff {
  status: Status;
  branch: string | null;
  title: string;
}

/** `factory/<issue>-<slug>` only: the bundle carries history, so an unchecked
 *  name here could push onto main or a human branch. */
const DELIVERABLE_BRANCH = /^factory\/\d{1,6}-[a-z0-9][a-z0-9-]*$/;

export function isDeliverableBranch(branch: string | null | undefined): branch is string {
  return typeof branch === "string" && DELIVERABLE_BRANCH.test(branch);
}

/** Only an explicit `review` ships; a missing file is a run that never reached
 *  its handoff. */
export function parseStatus(raw: string | null | undefined): Status {
  return raw?.trim() === "review" ? "review" : "blocked";
}

export function titleFor(raw: string | null | undefined, issue: number): string {
  const title = raw?.trim();
  return title ? title : `factory: work Issue #${issue}`;
}

/**
 * What a handoff may do. A Blocked run still pushes its branch: the commit that
 * reproduces the defect is the expensive part, and a run killed before its
 * Handoff has no `status` at all — discarding it made the "a killed run keeps
 * its work" claim false. Only `review` opens a Change.
 */
export interface DeliveryPlan {
  push: boolean;
  openChange: boolean;
}

export function deliveryPlan(
  status: Status,
  branch: string | null,
  hasBundle: boolean,
): DeliveryPlan {
  if (!isDeliverableBranch(branch) || !hasBundle) return { push: false, openChange: false };
  return { push: true, openChange: status === "review" };
}

/**
 * One sentence on how the agent step ended, for the Blocked comment.
 *
 * Both workflows run the agent with `continue-on-error`, so a step that died in
 * a second looks the same as one that ran its whole budget: nine Issues were
 * Blocked with "run ended without a deliverable Change" and nothing to say
 * which. The workflow writes `steps.<agent>.outcome` — the real result, which
 * `continue-on-error` does not rewrite — to `.factory-handoff/agent-outcome`.
 * It is a pointer to the run log, not a diagnosis: the action's own error text
 * is not available to a later job.
 */
export function describeAgentOutcome(raw: string | null | undefined, hasHandoff = false): string {
  switch (raw?.trim()) {
    case "success":
      return hasHandoff
        ? "The agent step finished and wrote its handoff."
        : "The agent step finished but left no handoff.";
    case "failure":
      return "The agent step **failed** — the action's error is in the run log.";
    case "cancelled":
      return "The agent step was **cancelled** — it hit its time budget or the run was stopped.";
    case "skipped":
      return "The agent step was **skipped** — an earlier step did not finish.";
    default:
      return "";
  }
}

/** The note for a Blocked run whose branch was pushed but not opened as a Change. */
export function preservedNote(branch: string, raw: string | null | undefined): string {
  return [
    `**Blocked.** No Change was opened, but the work is preserved on \`${branch}\`.`,
    describeAgentOutcome(raw, true),
  ]
    .filter(Boolean)
    .join(" ");
}

function read(dir: string, file: string): string | null {
  const full = path.join(dir, file);
  return existsSync(full) ? readFileSync(full, "utf8") : null;
}

export function readHandoff(dir: string): Handoff {
  return {
    status: parseStatus(read(dir, "status")),
    branch: read(dir, "branch")?.trim() ?? null,
    title: read(dir, "title")?.trim() ?? "",
  };
}

function run(command: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    env: env ? { ...process.env, ...env } : process.env,
  });
}

function main(): number {
  const repo = process.env.GITHUB_REPOSITORY ?? "Cabeda/Convocados";
  const issue = Number(process.env.ISSUE ?? "");
  const runUrl = process.env.RUN_URL ?? "";
  const dir = process.env.HANDOFF_DIR ?? ".factory-handoff";

  if (!Number.isInteger(issue) || issue <= 0) {
    console.error(`No Issue number to deliver for (ISSUE="${process.env.ISSUE ?? ""}").`);
    return 1;
  }

  const handoff = readHandoff(dir);
  const summary = read(dir, "comment.md")?.trim() ?? "";
  const bundle = path.join(dir, "change.bundle");
  const bodyFile = path.join(dir, "pr-body.md");
  const agentOutcome = read(dir, "agent-outcome");
  const agentNote = describeAgentOutcome(agentOutcome);
  const gh = (args: string[]) => run("gh", args);

  /** A terminal report the Issue can always receive, even when delivery fails. */
  const comment = (body: string) => {
    try {
      gh(["issue", "comment", String(issue), "--repo", repo, "--body", body]);
    } catch {
      // The run is already ending; a failed courtesy comment must not mask why.
    }
  };

  const blocked = (why: string, kind: BlockKind = "technical"): number => {
    comment([blockNotice(kind, loadConfig().owner, read(dir, "owner-question.json")), summary, why, runUrl ? `Run: ${runUrl}` : ""].filter(Boolean).join("\n\n"));
    try {
      gh(["issue", "edit", String(issue), "--repo", repo, "--add-label", "factory:blocked"]);
    } catch {
      console.error("Could not label the Issue factory:blocked.");
    }
    return 0;
  };

  const plan = deliveryPlan(handoff.status, handoff.branch, existsSync(bundle));
  if (!plan.push || !isDeliverableBranch(handoff.branch)) {
    return blocked(
      ["**Blocked.** The run ended without a deliverable Change.", agentNote].filter(Boolean).join(" "),
      blockKind(read(dir, "status"), agentOutcome, read(dir, "owner-question.json")),
    );
  }

  let branch = handoff.branch;
  let deliveryNote = "";
  const openChange = (head: string) => gh([
    "pr", "list", "--repo", repo, "--head", head, "--state", "open",
    "--json", "number", "--jq", ".[0].number",
  ]).trim();

  try {
    // `gh` holds the App token; this teaches git to borrow it without writing
    // the token into .git/config or onto a command line.
    gh(["auth", "setup-git"]);
    // The bundle records the local branch name, not HEAD.
    run("git", ["fetch", bundle, `+refs/heads/${handoff.branch}:refs/heads/${handoff.branch}`]);
    try {
      run("git", ["push", "--porcelain", "origin", branch]);
    } catch (error) {
      // Rebuilt work starts on main, so a preserved historical branch can
      // diverge. Never overwrite it or fork an existing open Change. Other
      // failures (credentials, hooks, network) are not branch collisions.
      const output = error && typeof error === "object" && "stdout" in error
        ? String(error.stdout) : "";
      const runId = process.env.GITHUB_RUN_ID ?? "";
      if (!/^!\t[^\n]*\t\[rejected\] \((non-fast-forward|fetch first)\)$/m.test(output)
        || !/^\d+$/.test(runId) || openChange(branch)) throw error;
      const preserved = branch;
      branch = `${branch}-delivery-${runId}`;
      run("git", ["branch", branch, preserved]);
      run("git", ["push", "origin", branch]);
      deliveryNote = `Historical branch \`${preserved}\` preserved; delivered on \`${branch}\`.`;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return blocked(`**Delivery failed.** ${message}`);
  }

  if (!plan.openChange) {
    return blocked(preservedNote(branch, agentOutcome), blockKind(read(dir, "status"), agentOutcome, read(dir, "owner-question.json")));
  }
  if (!existsSync(bodyFile)) {
    return blocked(
      `**Blocked.** The handoff had no Change body, so there is no Change to open. Work is on \`${branch}\`.`,
    );
  }

  try {

    const existing = openChange(branch);

    const prUrl = existing
      ? gh(["pr", "view", existing, "--repo", repo, "--json", "url", "--jq", ".url"]).trim()
      : gh([
          "pr", "create", "--repo", repo, "--base", "main", "--head", branch,
          "--title", titleFor(handoff.title, issue), "--body-file", bodyFile,
        ]).trim();

    gh(["pr", "edit", prUrl, "--repo", repo, "--add-label", "factory:review"]);
    comment([summary, deliveryNote, `Change: ${prUrl}`, runUrl ? `Run: ${runUrl}` : ""].filter(Boolean).join("\n\n"));
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    comment([summary, `**Delivery failed.** ${message}`, runUrl ? `Run: ${runUrl}` : ""]
      .filter(Boolean)
      .join("\n\n"));
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
