import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** One predicate controls both execution and the name of the required scan. */
export function codeqlMode(enabled, event, mode) {
  if (event === "workflow_dispatch" && mode === "validate") return "validate";
  if (enabled !== "true") return "inactive";
  if (["push", "pull_request", "schedule"].includes(event)) return "scan";
  return event === "workflow_dispatch" && mode === "scan" ? "scan" : "inactive";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = codeqlMode(process.env.CODEQL_ADVANCED_ENABLED, process.env.GITHUB_EVENT_NAME, process.env.CODEQL_MODE);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `mode=${mode}\n`);
  else console.log(mode);
}
