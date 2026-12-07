import { afterEach, describe, expect, it, vi } from "vitest";

// Importing the module under NODE_ENV=test builds the logger with no transport,
// so no pino worker thread starts; only the resolver is exercised here.
import { prettyTransportTarget } from "../lib/logger.server";

describe("logger transport", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("skips pino-pretty in production and test", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(prettyTransportTarget()).toBeNull();

    vi.stubEnv("NODE_ENV", "test");
    expect(prettyTransportTarget()).toBeNull();
  });

  it("resolves pino-pretty in development", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(prettyTransportTarget()).toMatch(/pino-pretty/);
  });
});
