import { execFileSync } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { activeAttempts } from "./decisions.ts";
import { loadConfig, resolveRole } from "./config.mjs";

interface Operations { url: string; apps: string[]; recovery: string }
interface Recovery {
  health: () => Promise<boolean>;
  restart: (app: string) => Promise<void>;
  attempted: boolean;
  paused: boolean;
  deploying: boolean;
}
interface IncidentComment { body: string; author?: { login?: string; type?: string } }

export function recoveryMarkers(comments: IncidentComment[], owner: string, operator: string) {
  const trusted = activeAttempts(comments, owner).filter(comment =>
    comment.author?.type === "Bot" && comment.author.login === operator);
  return {
    attempted: trusted.some(comment => comment.body.includes("<!-- factory:recovery-attempt -->")),
    decisionPending: trusted.some(comment => comment.body.includes("<!-- factory:decision -->")),
  };
}

export function deploymentInProgress(jobs: Array<{ name: string; status: string }>): boolean {
  return jobs.some((job) => job.status === "in_progress" && ["Deploy", "Deploy Scheduler Worker"].includes(job.name));
}

export async function inspectHealth(url: string, probe: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await probe(url, { signal: AbortSignal.timeout(10_000), cache: "no-store" });
    const body = await response.json() as { status?: string; degraded?: boolean };
    return response.ok && body.status === "ok" && !body.degraded;
  } catch {
    return false;
  }
}

async function waitForHealth(url: string): Promise<boolean> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (await inspectHealth(url)) return true;
    if (attempt < 5) await setTimeout(10_000);
  }
  return false;
}

/** CLI failures can embed credentials in stderr; redact before logs or issue publication. */
export function recoveryError(error: unknown): string {
  const failure = error as { message?: string; stderr?: Buffer | string } | null;
  let detail = [failure?.message ?? String(error), failure?.stderr?.toString()].filter(Boolean).join("\n");
  for (const [name, value] of Object.entries(process.env)) {
    if (value && /TOKEN|SECRET|PASSWORD|PRIVATE_KEY|API_KEY|FACTORY_(APP|REVIEW)_KEY/i.test(name)) {
      detail = detail.replaceAll(value, "[REDACTED]");
    }
  }
  return detail.replace(/\bBearer\s+\S+|\b(?:gh[pousr]_|github_pat_)[\w]+/gi, "[REDACTED]").slice(0, 2000);
}

export async function runRecovery(config: Operations, io: Recovery): Promise<string> {
  if (await io.health()) return "healthy";
  if (io.paused || io.deploying || io.attempted || config.recovery !== "restart-once") return "blocked";
  for (const app of config.apps) await io.restart(app);
  return await io.health() ? "recovered" : "blocked";
}

async function main(): Promise<void> {
  const config = loadConfig();
  if (process.argv.includes("--verify-only")) {
    if (!await waitForHealth(config.operations.url)) throw new Error("Public production health verification failed after six probes");
    return;
  }
  const healthy = await waitForHealth(config.operations.url);
  const repo = process.env.GITHUB_REPOSITORY ?? "Cabeda/Convocados";
  const gh = (...args: string[]) => execFileSync("gh", [...args, "--repo", repo], { encoding: "utf8" }).trim();
  if (!healthy) {
    const activeReleases = execFileSync("gh", ["run", "list", "--repo", repo, "--workflow", "release.yml", "--status", "in_progress", "--json", "databaseId"], { encoding: "utf8" });
    const deploying = (JSON.parse(activeReleases) as Array<{ databaseId: number }>).some((run) => {
      const jobs = execFileSync("gh", ["api", `repos/${repo}/actions/runs/${run.databaseId}/jobs`, "-f", "per_page=100", "--method", "GET", "--jq", ".jobs"], { encoding: "utf8" });
      // Each run has fewer than 100 jobs. API failures stop remediation.
      return deploymentInProgress(JSON.parse(jobs));
    });
    if (deploying) { console.log("Deployment in progress; deferring outage notification and recovery."); return; }
  }
  gh("label", "create", "factory:incident", "--color", "b60205", "--force");
  const incidents = JSON.parse(gh("issue", "list", "--label", "factory:incident", "--state", "open", "--json", "number")) as Array<{ number: number }>;
  if (healthy) {
    for (const incident of incidents) {
      gh("issue", "comment", String(incident.number), "--body", "Production health is verified. Recovery complete.");
      gh("issue", "close", String(incident.number));
    }
    return;
  }
  let number = incidents[0]?.number;
  if (!number) {
    const url = gh("issue", "create", "--title", "[Incident] Production health failed", "--label", "factory:incident", "--body",
      `@${config.owner} production health failed at ${new Date().toISOString()}. The bounded recovery controller is investigating.\n\nProbe ${config.operations.url}`);
    number = Number(url.split("/").pop());
  }
  const marker = "<!-- factory:recovery-attempt -->";
  // REST retains [bot] and account type; CLI display logins alone also match human handles.
  const pages = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/issues/${number}/comments?per_page=100`, "--paginate", "--slurp"], { encoding: "utf8" })) as Array<Array<{ body: string; user?: IncidentComment["author"] }>>;
  const comments = pages.flat().map(comment => ({ body: comment.body, author: comment.user }));
  const { attempted, decisionPending } = recoveryMarkers(comments, config.owner, resolveRole(config, "operator").login);
  const paused = process.env.FACTORY_PAUSED === "true";
  if (paused) return; // Monitoring and genuine outage notifications continue while paused.
  let reserved = attempted;
  let failure: string | undefined;
  const outcome = await runRecovery(config.operations, {
    attempted: attempted || decisionPending, deploying: false, paused,
    health: () => waitForHealth(config.operations.url),
    restart: async (app) => {
      if (!reserved) {
        // Check every credential and the executable before consuming the single attempt.
        for (const target of config.operations.apps) {
          const name = target === "convocados-scheduler" ? "FLY_SCHEDULER_TOKEN" : "FLY_DEPLOY_TOKEN";
          if (!process.env[name]) throw new Error(`Missing ${name} recovery credentials for ${target}`);
        }
        execFileSync("flyctl", ["version"], { stdio: "pipe" });
        // Reserve immediately before mutation: a crash must not permit a second restart.
        gh("issue", "comment", String(number), "--body", `${marker}\nReserving the single recovery attempt and initiating service restarts. Persistent storage is retained; completion is reported separately.`);
        reserved = true;
      }
      const token = app === "convocados-scheduler" ? process.env.FLY_SCHEDULER_TOKEN : process.env.FLY_DEPLOY_TOKEN;
      execFileSync("flyctl", ["apps", "restart", app], { env: { ...process.env, FLY_API_TOKEN: token }, stdio: "pipe" });
    },
  }).catch((error: unknown) => {
    failure = recoveryError(error);
    console.error(`Production recovery failed: ${failure}`);
    return "blocked";
  });
  if (outcome === "recovered" || outcome === "healthy") {
    gh("issue", "comment", String(number), "--body", "Production health is verified after recovery.");
    gh("issue", "close", String(number));
  } else {
    process.exitCode = 1;
    gh("label", "create", "needs-human", "--color", "d876e3", "--force");
    gh("issue", "edit", String(number), "--add-label", "needs-human");
    if (!decisionPending) {
      const state = reserved ? "The single restart attempt is reserved and production remains unhealthy." : "Automatic recovery could not start.";
      gh("issue", "comment", String(number), "--body", `<!-- factory:decision -->\n@${config.owner} ${state}\n\n${failure ?? "Production health did not recover under the configured policy."}\n\nDecide whether to investigate infrastructure, approve a compatible image rollback, or change configuration. After resolving the blocker, comment /factory resume to renew the recovery budget. Health monitoring continues.`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => { console.error(`Operations controller failed: ${recoveryError(error)}`); process.exitCode = 1; });
}
