import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { argv, cwd, env } from "node:process";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL, URL } from "node:url";
import { loadConfig } from "./config.mjs";

/** Narrow read-only operations exposed to models instead of a general shell. */
export function evidenceCommand(args, config = loadConfig(), root = cwd(), repository = env.GITHUB_REPOSITORY) {
  if (args[0] === "search" && args.length === 2 && args[1].length > 0 && args[1].length <= 200) {
    return ["git", ["grep", "--no-index", "--exclude-standard", "--no-textconv", "--no-color", "--line-number", "--fixed-strings", "-I", "-e", args[1], "--", ".", ":(exclude)*.env", ":(exclude)*.env.*", ":(exclude)*.pem"]];
  }
  if (args[0] === "git" && args.length === 2) {
    const reads = { log: ["log", "--oneline", "--since=36.hours", "HEAD"], diff: ["diff", "HEAD"], show: ["show", "HEAD"], status: ["status", "--short"] };
    if (!Object.hasOwn(reads, args[1])) throw new Error("Unsupported repository read");
    return ["git", reads[args[1]]];
  }
  if (args[0] === "github" && args.length === 2) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? "") ||
        !/^[a-z\d_-]+(?:\/[a-z\d_-]+)*(?:\?[a-z\d_=&%-]+)?$/i.test(args[1])) throw new Error("Expected a relative repository API endpoint");
    return ["gh", ["api", `repos/${repository}/${args[1]}`, "--method", "GET"]];
  }
  if (args[0] !== "browser") throw new Error("Use github <endpoint> or browser open|snapshot|screenshot|viewport|close");
  const [action, ...values] = args.slice(1);
  let command;
  if (action === "open" && values.length === 1) {
    const url = new URL(values[0]);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.origin !== new URL(config.operations.url).origin) throw new Error("Browser navigation must stay on the configured app origin");
    command = ["open", url.href];
  } else if (["snapshot", "close"].includes(action) && !values.length) command = [action];
  else if (action === "screenshot" && values.length === 1 && /^[a-z\d-]+\.png$/.test(values[0])) {
    command = [action, resolve(root, ".factory-daily/evidence", values[0])];
  } else if (action === "viewport" && values.length === 2 && values.every(v => /^\d+$/.test(v) && Number(v) >= 320 && Number(v) <= 2560)) {
    command = ["set", "viewport", ...values];
  } else throw new Error("Unsupported read-only browser operation or output path");
  const version = config.runtime?.browser;
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error("Configure an exact browser version");
  const session = createHash("sha256").update(root).digest("hex").slice(0, 12);
  return ["npm", ["exec", "--yes", "--package", `agent-browser@${version}`, "--", "agent-browser", "--session", `factory-${session}`, ...command]];
}
if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) {
  const [command, args] = evidenceCommand(argv.slice(2));
  mkdirSync(".factory-daily/evidence", { recursive: true });
  try { execFileSync(command, args, { stdio: "inherit" }); }
  catch (error) { if ((command !== "git" || args[0] !== "grep") || error.status !== 1) throw error; }
}
