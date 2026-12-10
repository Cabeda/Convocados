import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import console from "node:console";
import { env } from "node:process";
import process, { argv } from "node:process";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.mjs";
import { parseModelChain } from "./model-chain.mjs";

export function opencodeArgs(args, config = loadConfig()) {
  const version = config.runtime?.opencode;
  if (!/^2\.\d+\.\d+$/.test(version ?? "")) throw new Error("Configure an exact stable OpenCode 2 version");
  return ["exec", "--yes", "--package", `@opencode/cli@${version}`, "--", "opencode", ...args, "--standalone"];
}
/** @template {object} [T={}] @param {T} [overlay] */
export function opencodeConfig(config = loadConfig(), overlay = {}) {
  if (config.runtime?.modelChain !== undefined) parseModelChain(config.runtime.modelChain);
  const { keepTokens, buffer } = config.runtime?.compaction ?? {};
  if (!Number.isSafeInteger(keepTokens) || keepTokens < 1000 || !/^(?:[1-9]|[1-4]\d)%$/.test(buffer ?? "")) throw new Error("Configure a bounded context retention policy");
  return { compaction: { auto: true, keep: { tokens: keepTokens }, buffer }, ...overlay };
}

/** One greppable line, so a run's bill is in the log without a statistics job. */
export function usageLine(tokens) {
  if (!tokens) return "factory-usage: unavailable";
  const cache = tokens.cache ?? {};
  return `factory-usage: input=${tokens.input ?? 0} output=${tokens.output ?? 0} ` +
    `reasoning=${tokens.reasoning ?? 0} cache-read=${cache.read ?? 0} cache-write=${cache.write ?? 0}`;
}

/** The step summary: the bill next to the compaction budget that shaped it. */
export function usageSummary(tokens, compaction) {
  if (!tokens) return "";
  const cache = tokens.cache ?? {};
  return [
    "### Factory model usage",
    "",
    "| input | output | reasoning | cache read | cache write |",
    "|---:|---:|---:|---:|---:|",
    `| ${tokens.input ?? 0} | ${tokens.output ?? 0} | ${tokens.reasoning ?? 0} | ${cache.read ?? 0} | ${cache.write ?? 0} |`,
    "",
    `Compaction: keep ${compaction?.keepTokens ?? "?"} tokens, reserve ${compaction?.buffer ?? "?"}.`,
    "",
  ].join("\n");
}

/**
 * Report what the run cost. The session database lives on the runner, so it is
 * read before the job ends; a failure here must never fail the run — telemetry
 * that gates is telemetry nobody keeps.
 */
function reportUsage(config) {
  try {
    // A long transcript can exceed spawnSync's 1 MB default with no warning.
    const options = { encoding: "utf8", maxBuffer: 64 << 20 };
    const listed = spawnSync("npm", opencodeArgs(["session", "list", "--format", "json", "--max-count", "1"]), options);
    const id = JSON.parse(listed.stdout || "[]")?.[0]?.id;
    if (!id) return;
    const exported = spawnSync("npm", opencodeArgs(["session", "export", id]), options);
    const tokens = JSON.parse(exported.stdout || "{}")?.info?.tokens;
    if (!tokens) return;
    console.log(usageLine(tokens));
    if (env.GITHUB_STEP_SUMMARY) {
      appendFileSync(env.GITHUB_STEP_SUMMARY, usageSummary(tokens, config.runtime?.compaction));
    }
  } catch (error) {
    console.log(`factory-usage: unavailable (${error instanceof Error ? error.message : String(error)})`);
  }
}

if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) {
  if (argv[2] === "package") { console.log(opencodeArgs([])[3]); process.exit(0); }
  if (argv[2] === "config") { console.log(JSON.stringify(opencodeConfig())); process.exit(0); }
  const config = loadConfig();
  const child = spawnSync("npm", opencodeArgs(argv.slice(2), config), { stdio: "inherit",
    env: { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify(opencodeConfig(config, JSON.parse(env.OPENCODE_CONFIG_CONTENT || "{}"))) } });
  reportUsage(config);
  process.exitCode = child.status ?? 1;
}
