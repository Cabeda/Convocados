import { execFileSync } from "node:child_process";
import console from "node:console";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { env, argv, cwd } from "node:process";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.mjs";
import { opencodeArgs, opencodeConfig } from "./opencode.mjs";

export function expertRuntime(config = loadConfig(), root = cwd()) {
  const { lenses, orchestratorPrompt } = config.experts ?? {};
  const { opencode: runtimeVersion, browser: browserVersion } = config.runtime ?? {};
  if (![runtimeVersion, browserVersion].every(v => /^\d+\.\d+\.\d+$/.test(v ?? "")) ||
      !Array.isArray(lenses) || !lenses.length || new Set(lenses).size !== lenses.length ||
      lenses.some(lens => !/^[a-z][a-z-]+$/.test(lens))) throw new Error("Invalid pinned expert runtime configuration");
  if (typeof orchestratorPrompt !== "string" || isAbsolute(orchestratorPrompt) || orchestratorPrompt.split(/[\\/]/).includes("..") || !orchestratorPrompt.endsWith(".md")) throw new Error("Expected a repository-relative orchestrator prompt");
  const allow = (action, resource = "*") => ({ action, resource, effect: "allow" });
  const permissions = [{ action: "*", resource: "*", effect: "deny" },
    ...["read", "glob", "skill", "websearch", "execute"].map(action => allow(action)),
    ...["*.env", "*.env.*", "*.pem"].map(resource => ({ action: "read", resource, effect: "deny" })),
    allow("external_directory", `${resolve(root, ".factory-daily")}/*`),
    ...["gh issue list", "gh issue view", "gh pr list", "gh pr view",
      "gh pr diff", "gh pr checks", "gh run list", "gh run view", "node scripts/factory/expert-evidence.mjs"].map(cmd => allow("shell", `${cmd} *`))];
  const agents = Object.fromEntries(lenses.map(lens => [`daily/${lens}`, { permissions }]));
  const orchestrator = { mode: "primary", steps: 160, system: readFileSync(resolve(root, orchestratorPrompt), "utf8"),
    permissions: [...permissions, ...lenses.map(lens => allow("subagent", `daily/${lens}`)),
      allow("edit", ".factory-daily/findings.json"), allow("edit", ".factory-daily/digest.md")] };
  const policies = [...["webfetch", "grep"].map(action => ({ action: "tool.use", resource: `${action}:*`, effect: "deny" })),
    { action: "tool.use", resource: "shell:*", effect: "deny" },
    ...permissions.filter(r => r.action === "shell").map(r => ({ action: "tool.use", resource: `shell:${r.resource}`, effect: "allow" })),
    { action: "tool.use", resource: "edit:*", effect: "deny" },
    ...["findings.json", "digest.md"].map(file => ({ action: "tool.use", resource: `edit:.factory-daily/${file}`, effect: "allow" })),
    ...["*.env", "*.env.*", "*.pem"].map(file => ({ action: "tool.use", resource: `read:${file}`, effect: "deny" }))];
  return { runtimeVersion, browserVersion, lenses, config: opencodeConfig(config, { agents: { ...agents, orchestrator }, policies }) };
}

/** Evaluate the ordered effective rules reported by the pinned runtime, not frontmatter. */
export function effectiveAction(rules, permission, value) {
  const match = pattern => (pattern.endsWith(" *") && value === pattern.slice(0, -2)) ||
    new RegExp(`^${pattern.split("*").map(p => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\?/g, ".")).join(".*")}$`).test(value);
  return rules.findLast(r => (r.action === permission || r.action === "*") && match(r.resource))?.effect;
}

export function verifyExpert(agent, rules, root) {
  const checks = [["read", "src/example.ts", "allow"], ["read", ".env", "deny"], ["read", "config/private.env", "deny"],
    ["read", "private.pem", "deny"], ["edit", "src/example.ts", "deny"], ["question", "*", "deny"],
    ["execute", "*", "allow"], ["webfetch", "https://example.test", "deny"], ["grep", ".*", "deny"],
    ["shell", "git push origin main", "deny"], ["shell", "gh issue create", "deny"], ["shell", "cat .env", "deny"],
    ["shell", "node scripts/factory/expert-evidence.mjs github code-scanning/alerts", "allow"],
    ["external_directory", "/tmp/unrelated/file", "deny"], ["external_directory", `${resolve(root, ".factory-daily")}/tmp/file`, "allow"],
    ["edit", ".factory-daily/findings.json", agent === "orchestrator" ? "allow" : "deny"]];
  for (const [permission, value, action] of checks) {
    if (effectiveAction(rules, permission, value) !== action) throw new Error(`${agent}: unexpected ${permission} policy for ${value}`);
  }
  return { agent, checks: checks.length, status: "passed" };
}

function main() {
  const runtime = expertRuntime();
  if (argv[2] === "config") { console.log(JSON.stringify(runtime.config)); return; }
  if (argv[2] === "prepare") {
    if (!env.GITHUB_ENV) throw new Error("prepare requires GITHUB_ENV");
    const root = resolve(".factory-daily");
    for (const folder of ["tmp", "cache", "state", "evidence"]) mkdirSync(`${root}/${folder}`, { recursive: true });
    const values = { OPENCODE_CONFIG_CONTENT: JSON.stringify(runtime.config), OPENCODE_VERSION: runtime.runtimeVersion,
      FACTORY_BROWSER_VERSION: runtime.browserVersion, TMPDIR: `${root}/tmp`, XDG_CACHE_HOME: `${root}/cache`, XDG_STATE_HOME: `${root}/state` };
    for (const [key, value] of Object.entries(values)) {
      const delimiter = randomUUID(); appendFileSync(env.GITHUB_ENV, `${key}<<${delimiter}\n${value}\n${delimiter}\n`);
    }
    return;
  }
  if (argv[2] !== "verify") throw new Error("Usage: expert-runtime.mjs config|prepare|verify");
  const version = execFileSync("npm", opencodeArgs(["--version"]), { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  if (version !== `opencode v${runtime.runtimeVersion}`) throw new Error("Resolved OpenCode binary does not match the configured V2 release");
  const debug = command => JSON.parse(execFileSync("npm", opencodeArgs(["debug", command]),
    { encoding: "utf8", env: { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify(runtime.config) }, stdio: ["ignore", "pipe", "pipe"] }));
  const loaded = debug("config").findLast(source => source.type === "document" && source.info?.policies)?.info;
  if (["policies", "compaction"].some(key => JSON.stringify(loaded?.[key]) !== JSON.stringify(runtime.config[key]))) throw new Error("Runtime did not load expert policies and context retention");
  const resolved = debug("agents");
  const results = [...runtime.lenses.map(lens => `daily/${lens}`), "orchestrator"].map(agent => {
    const profile = resolved.find(profile => profile.id === agent);
    if (!profile) throw new Error(`Missing effective agent ${agent}`);
    return verifyExpert(agent, profile.permissions, cwd());
  });
  mkdirSync(".factory-daily", { recursive: true });
  writeFileSync(".factory-daily/runtime-preflight.json", JSON.stringify({ package: `@opencode/cli@${runtime.runtimeVersion}`, version, profiles: results }, null, 2));
  console.log(`Verified ${results.length} effective expert runtime profiles without model calls`);
}
if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) main();
