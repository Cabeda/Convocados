import { spawnSync } from "node:child_process";
import console from "node:console";
import { env } from "node:process";
import process, { argv } from "node:process";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.mjs";

export function opencodeArgs(args, config = loadConfig()) {
  const version = config.runtime?.opencode;
  if (!/^2\.\d+\.\d+$/.test(version ?? "")) throw new Error("Configure an exact stable OpenCode 2 version");
  return ["exec", "--yes", "--package", `@opencode/cli@${version}`, "--", "opencode", ...args, "--standalone"];
}
/** @template {object} [T={}] @param {T} [overlay] */
export function opencodeConfig(config = loadConfig(), overlay = {}) {
  const { keepTokens, buffer } = config.runtime?.compaction ?? {};
  if (!Number.isSafeInteger(keepTokens) || keepTokens < 1000 || !/^(?:[1-9]|[1-4]\d)%$/.test(buffer ?? "")) throw new Error("Configure a bounded context retention policy");
  return { compaction: { auto: true, keep: { tokens: keepTokens }, buffer }, ...overlay };
}
if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) {
  if (argv[2] === "package") { console.log(opencodeArgs([])[3]); process.exit(0); }
  if (argv[2] === "config") { console.log(JSON.stringify(opencodeConfig())); process.exit(0); }
  const child = spawnSync("npm", opencodeArgs(argv.slice(2)), { stdio: "inherit",
    env: { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify(opencodeConfig(loadConfig(), JSON.parse(env.OPENCODE_CONFIG_CONTENT || "{}"))) } });
  process.exitCode = child.status ?? 1;
}
