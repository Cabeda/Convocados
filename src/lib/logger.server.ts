import pino from "pino";
import { createRequire } from "node:module";

const isProduction = process.env.NODE_ENV === "production";
const isTest = process.env.NODE_ENV === "test";

/**
 * pino resolves a string transport target from the call stack, which Vite's
 * SSR module runner does not provide. Resolve the dev-only target ourselves;
 * pino-pretty is a devDependency, so production and test skip the lookup.
 */
export function prettyTransportTarget(): string | null {
  if (process.env.NODE_ENV === "production" || process.env.NODE_ENV === "test") {
    return null;
  }
  try {
    return createRequire(import.meta.url).resolve("pino-pretty");
  } catch {
    return null;
  }
}

const prettyTarget = prettyTransportTarget();

/**
 * Structured logger for the application.
 * - Production: JSON output for log aggregation
 * - Development: Pretty-printed for readability
 * - Test: Silent to avoid noisy test output
 */
export const logger = pino({
  level: isTest ? "silent" : (process.env.LOG_LEVEL ?? (isProduction ? "info" : "debug")),
  ...(prettyTarget
    ? {
        transport: {
          target: prettyTarget,
          options: {
            colorize: true,
            translateTime: "HH:MM:ss",
            ignore: "pid,hostname",
          },
        },
      }
    : {}),
});

/** Create a child logger scoped to a module. */
export function createLogger(module: string) {
  return logger.child({ module });
}
