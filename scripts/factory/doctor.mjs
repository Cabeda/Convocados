import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { loadConfig, resolveRole } from "./config.mjs";

export function setupProblems(config, rules, appId) {
  const problems = [];
  for (const role of Object.keys(config.roles)) resolveRole(config, role);
  const sharedReview = resolveRole(config, "implementer").identity === resolveRole(config, "reviewer").identity;
  if (sharedReview && rules.some((rule) => rule.type === "pull_request" && (rule.parameters.required_approving_review_count > 0 || rule.parameters.require_last_push_approval))) {
    problems.push("Single-bot operation requires native approval count zero and last-push approval disabled in every applicable ruleset");
  }
  const checks = rules.flatMap((rule) => rule.parameters?.required_status_checks ?? []);
  if (!checks.some((check) => check.context === "Factory Review" && check.integration_id && (!appId || check.integration_id === Number(appId)))) {
    problems.push("Require Factory Review from the configured Reviewer App before activating autonomous merge");
  }
  return problems;
}

function main() {
  const repo = process.env.GITHUB_REPOSITORY ?? "Cabeda/Convocados";
  const rules = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/rules/branches/main`], { encoding: "utf8" }));
  const problems = setupProblems(loadConfig(), rules, process.env.REVIEWER_APP_ID);
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exitCode = 1;
  else console.log("Role identities and main review requirements are configured. Run a disposable end-to-end change to verify delivery.");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
