import { execFileSync } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { activeAttempts } from "./decisions.ts";
import { loadConfig } from "./config.mjs";

interface Operations { url: string; apps: string[]; recovery: string }
interface Recovery {
  health: () => Promise<boolean>;
  restart: (app: string) => Promise<void>;
  attempted: boolean;
  paused: boolean;
  deploying: boolean;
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

export async function runRecovery(config: Operations, io: Recovery): Promise<string> {
  if (await io.health()) return "healthy";
  if (io.paused || io.deploying || io.attempted || config.recovery !== "restart-once") return "blocked";
  for (const app of config.apps) await io.restart(app);
  return await io.health() ? "recovered" : "blocked";
}

async function main(): Promise<void> {
  const config = loadConfig();
  const healthy = await inspectHealth(config.operations.url);
  if (process.argv.includes("--verify-only")) {
    if (!healthy) throw new Error("Public production health verification failed");
    return;
  }
  const repo = process.env.GITHUB_REPOSITORY ?? "Cabeda/Convocados";
  const gh = (...args: string[]) => execFileSync("gh", [...args, "--repo", repo], { encoding: "utf8" }).trim();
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
  const comments = JSON.parse(gh("issue", "view", String(number), "--json", "comments")).comments as Array<{ body: string; author?: { login?: string } }>;
  const attempted = activeAttempts(comments, config.owner).some((comment) => comment.body.includes(marker));
  const activeReleases = execFileSync("gh", ["run", "list", "--repo", repo, "--workflow", "release.yml", "--status", "in_progress", "--json", "databaseId"], { encoding: "utf8" });
  const deploying = (JSON.parse(activeReleases) as Array<{ databaseId: number }>).some((run) => {
    const jobs = execFileSync("gh", ["api", `repos/${repo}/actions/runs/${run.databaseId}/jobs`, "-f", "per_page=100", "--method", "GET", "--jq", ".jobs"], { encoding: "utf8" });
    // Each run has fewer than 100 jobs. Request one array so API failures stop remediation.
    return deploymentInProgress(JSON.parse(jobs));
  });
  const paused = process.env.FACTORY_PAUSED === "true";
  if (deploying || paused) return; // A subsequent pass retries after the deployment or pause ends.
  if (!attempted) gh("issue", "comment", String(number), "--body", `${marker}\nRestarting the configured services once. Persistent storage is retained.`);
  const outcome = await runRecovery(config.operations, {
    attempted, deploying, paused,
    health: async () => {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        if (await inspectHealth(config.operations.url)) return true;
        await setTimeout(10_000);
      }
      return false;
    },
    restart: async (app) => {
      const token = app === "convocados-scheduler" ? process.env.FLY_SCHEDULER_TOKEN : process.env.FLY_DEPLOY_TOKEN;
      if (!token) throw new Error(`Missing recovery credentials for ${app}`);
      execFileSync("flyctl", ["apps", "restart", app], { env: { ...process.env, FLY_API_TOKEN: token }, stdio: "pipe" });
    },
  }).catch(() => "blocked");
  if (outcome === "recovered" || outcome === "healthy") {
    gh("issue", "comment", String(number), "--body", "Production health is verified after recovery.");
    gh("issue", "close", String(number));
  } else {
    gh("issue", "edit", String(number), "--add-label", "needs-human");
    if (!comments.some((comment) => comment.body.includes("<!-- factory:decision -->"))) {
      gh("issue", "comment", String(number), "--body", `<!-- factory:decision -->\n@${config.owner} the restart recovery budget is spent and production is unhealthy. Decide whether to investigate infrastructure, approve a compatible image rollback, or change configuration. The controller retains the incident and will check health again.`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error("Operations controller failed. Inspect this run and the incident."); process.exitCode = 1; });
}
