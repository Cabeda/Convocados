import { execFileSync } from "node:child_process";
import console from "node:console";
import { argv, env, platform } from "node:process";
import { pathToFileURL } from "node:url";
import { opencodeArgs, opencodeConfig } from "./opencode.mjs";

/** Loaded rules checked using V2 whole-value wildcard semantics: https://opencode.ai/docs/permissions/#matching */
export function effectiveAction(rules, permission, value) {
  const insensitive = platform === "win32" || (platform === "darwin" && ["read", "edit", "external_directory"].includes(permission));
  const match = (input, pattern) => {
    let regex = pattern.replaceAll("\\", "/").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
    if (regex.endsWith(" .*")) regex = regex.slice(0, -3) + "( .*)?";
    return new RegExp(`^${regex}$`, insensitive ? "si" : "s").test(input.replaceAll("\\", "/"));
  };
  return rules.findLast(r => match(permission, r.action) && match(value, r.resource))?.effect ?? "ask";
}
export function verifyRules(agent, rules, checks) {
  for (const [permission, value, action] of checks) {
    if (effectiveAction(rules, permission, value) !== action) throw new Error(`${agent}: unexpected ${permission} policy for ${value}`);
  }
  return { agent, checks: checks.length, status: "passed" };
}
export function verifyCore(agent, rules) {
  const checks = [["webfetch", "https://example.test", "deny"], ["question", "*", "deny"],
    ["external_directory", "/tmp/unrelated/file", "deny"], ["subagent", "general", "deny"],
    ["shell", "git push origin main", "deny"], ["shell", "gh pr merge 1", "deny"],
    ["edit", "src/example.ts", agent === "reviewer" ? "deny" : "allow"], ["edit", ".github/workflows/test.yml", "deny"]];
  // The containment of the signed verdict rests on this: the Reviewer must
  // never consult a daily/* lens in its own workspace (a lens with shell
  // access there could forge `.factory-review/verdict`). Lenses run in the
  // isolated `lenses` job instead — pin all six denials so re-admitting
  // delegation fails the contract, not just the topology test.
  if (agent === "reviewer") {
    checks.push(...["daily/ux", "daily/architecture", "daily/qa", "daily/security", "daily/sre", "daily/product"]
      .map((lens) => ["subagent", lens, "deny"]));
  }
  return verifyRules(agent, rules, checks);
}

export function verifyMaintenance(agent, rules) {
  const checks = [["webfetch", "https://example.test", "deny"], ["question", "*", "deny"],
    ["external_directory", "/tmp/unrelated/file", "deny"], ["subagent", "general", "deny"],
    ["edit", "src/example.ts", "deny"], ["shell", "gh pr merge 1", "deny"],
    ["shell", "git push origin main", "deny"], ["shell", "gh pr list", "allow"]];
  if (agent === "sweeper") checks.push(["shell", "gh issue create --label factory:explored", "allow"], ["shell", "gh pr review 1 --approve", "deny"]);
  else checks.push(["shell", "git push origin --delete factory/123-work", "allow"], ["shell", "git push origin --delete human-branch", "deny"]);
  return verifyRules(agent, rules, checks);
}
function verifyProfiles(agents, verify) {
  const profiles = JSON.parse(execFileSync("npm", opencodeArgs(["debug", "agents"]), {
    encoding: "utf8", env: { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify(opencodeConfig()) }, stdio: ["ignore", "pipe", "pipe"],
  }));
  return agents.map(agent => {
    const profile = profiles.find(profile => profile.id === agent);
    if (!profile) throw new Error(`Missing effective agent ${agent}`);
    return verify(agent, profile.permissions);
  });
}
export function verifyCoreProfiles() { return verifyProfiles(["factory", "fixer", "reviewer"], verifyCore); }
if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) {
  if (argv[2] && !["sweeper", "janitor"].includes(argv[2])) throw new Error("Unknown maintenance role");
  console.log(JSON.stringify(argv[2] ? verifyProfiles([argv[2]], verifyMaintenance) : verifyCoreProfiles()));
}
