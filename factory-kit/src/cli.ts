#!/usr/bin/env node
/**
 * `factory validate --config factory.yaml`
 *
 * Exit codes: 0 valid · 3 invalid config · 64 bad usage.
 * The gate and doctor commands land in the next slice.
 */
import { ConfigError, readConfig } from "./config.ts";

const USAGE = `agentic pipeline

  factory validate --config <path>   parse and check a config

exit codes: 0 valid · 3 invalid config · 64 bad usage`;

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function main(args: string[]): number {
  const [command] = args;
  if (command !== "validate") {
    console.error(USAGE);
    return 64;
  }
  const path = flag(args, "--config") ?? "factory.yaml";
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
