/**
 * A run's token bill is measured, not assumed.
 *
 * Every tuning argument — compaction keep, review turns, retries — was made
 * blind while CI logged no usage. This pins the two shapes the launcher writes:
 * one greppable log line and the step summary beside the configured budget.
 */
import { describe, expect, it } from "vitest";
import { usageLine, usageSummary } from "../../scripts/factory/opencode.mjs";

const tokens = {
  input: 441,
  output: 239,
  reasoning: 24,
  cache: { read: 216_704, write: 0 },
};

describe("factory run telemetry", () => {
  it("names every token class, so a cache hit is visible in the log", () => {
    expect(usageLine(tokens)).toBe(
      "factory-usage: input=441 output=239 reasoning=24 cache-read=216704 cache-write=0",
    );
  });

  it("writes the compaction budget beside the bill", () => {
    const summary = usageSummary(tokens, { keepTokens: 16000, buffer: "15%" });
    expect(summary).toContain("keep 16000 tokens");
    expect(summary).toContain("reserve 15%");
    expect(summary).toContain("216704");
  });

  it("stays silent when a run reported no usage", () => {
    expect(usageSummary(null, {})).toBe("");
    expect(usageLine(null)).toBe("factory-usage: unavailable");
  });
});
