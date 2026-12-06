#!/usr/bin/env node
/**
 * `factory validate --config factory.yaml`
 *
 * Exit codes: 0 valid · 3 invalid config · 64 bad usage.
 * The gate and doctor commands land in the next slice.
 */
import { ConfigError, readConfig } from "./config.ts";

const USAGE = `agentic pipeline

  factory validate [--config <path>]   parse and check a config

exit codes: 0 valid · 3 invalid config · 64 bad usage`;

function main(args: string[]): number {
  const [command, flag, value] = args;
  const defaultFile = args.length === 1;
  const namedFile = args.length === 3 && flag === "--config" && value.trim() !== "" && !value.startsWith("-");
  if (command !== "validate" || (!defaultFile && !namedFile)) {
    console.error(USAGE);
    return 64;
  }
  const path = namedFile ? value : "factory.yaml";
  try {
    const config = readConfig(path);
    const { implementer, reviewer } = config.agents;
    console.log(`valid: ${config.vcs.repo} · ${config.pipeline.gates.length} gate(s) · ` +
      `${implementer.provider}/${implementer.model} → ${reviewer.provider}/${reviewer.model}`);
    return 0;
  } catch (error) {
    if (error instanceof ConfigError) {
      for (const issue of error.issues) console.error(`${issue.path}: ${issue.message}`);
      return 3;
    }
    throw error;
  }
}

process.exitCode = main(process.argv.slice(2));
