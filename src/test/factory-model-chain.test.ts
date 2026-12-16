import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../scripts/factory/config.mjs";
import { opencodeConfig } from "../../scripts/factory/opencode.mjs";
import {
  isUnavailableError,
  parseModelChain,
  pickForRetry,
  pickForResolve,
} from "../../scripts/factory/model-chain.mjs";

const MUSE = { providerID: "opencode-go", id: "muse-ember-1.1-free" };
const DEEPSEEK = { providerID: "opencode-go", id: "deepseek-v4.1-flash" };
const CODEX = { providerID: "openai", id: "gpt-codex" };
const CHAIN = [MUSE, DEEPSEEK, CODEX];
const NOW = 1_000_000;

const down = (...models: Array<{ providerID: string; id: string }>) =>
  new Map(models.map((m) => [`${m.providerID}/${m.id}`, NOW + 60_000]));

describe("factory model chain parsing", () => {
  it("splits provider at the first slash and keeps slashes in the model id", () => {
    expect(parseModelChain(["openrouter/anthropic/claude-sonnet-5.5"])).toEqual([
      { providerID: "openrouter", id: "anthropic/claude-sonnet-5.5" },
    ]);
  });

  it("rejects empty, malformed, and duplicated chains before a run starts", () => {
    expect(() => parseModelChain([])).toThrow("modelChain");
    expect(() => parseModelChain("opencode-go/muse-ember-1.1-free")).toThrow("modelChain");
    expect(() => parseModelChain(["noslash"])).toThrow("modelChain");
    expect(() => parseModelChain(["/model"])).toThrow("modelChain");
    expect(() => parseModelChain(["provider/"])).toThrow("modelChain");
    expect(() => parseModelChain(["a/b", "a/b"])).toThrow("duplicated");
  });

  it("the committed factory.json chain starts at the preferred model", () => {
    const chain = parseModelChain(loadConfig().runtime.modelChain);
    expect(chain[0]).toEqual(MUSE);
    expect(chain.length).toBeGreaterThanOrEqual(2);
  });

  it("opencodeConfig fails fast on a malformed chain", () => {
    const config = loadConfig();
    expect(() => opencodeConfig({ ...config, runtime: { ...config.runtime, modelChain: ["bogus"] } })).toThrow("modelChain");
    expect(() => opencodeConfig(config)).not.toThrow();
  });

  it("every model workflow binds FACTORY_MODEL_CHAIN from the repo variable", () => {
    for (const name of [
      "factory-daily.yml", "factory-fix.yml", "factory-fix-loop.yml", "factory-issue.yml",
      "factory-janitor.yml", "factory-reviewer.yml", "factory-sweep.yml",
    ]) {
      const workflow = readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), "utf8");
      expect(workflow, name).toContain("FACTORY_MODEL_CHAIN: ${{ vars.FACTORY_MODEL_CHAIN }}");
    }
  });
});

describe("unavailability classification", () => {
  it("treats quota, overload, server, and transport failures as unavailable", () => {
    expect(isUnavailableError({ status: 429, type: "x", message: "" })).toBe(true);
    expect(isUnavailableError({ status: 503, type: "x", message: "" })).toBe(true);
    expect(isUnavailableError({ status: 408, type: "x", message: "" })).toBe(true);
    expect(isUnavailableError({ type: "provider.overloaded", message: "" })).toBe(true);
    expect(isUnavailableError({ type: "x", message: "fetch failed" })).toBe(true);
  });

  it("does not fall back for request-shaped failures", () => {
    expect(isUnavailableError({ status: 400, type: "provider.invalid-request", message: "bad request" })).toBe(false);
    expect(isUnavailableError({ status: 401, type: "x", message: "unauthorized" })).toBe(false);
  });
});

describe("resolve pick (same provider only)", () => {
  it("keeps the head while it is healthy", () => {
    expect(pickForResolve(CHAIN, new Map(), MUSE, NOW)).toEqual(MUSE);
  });

  it("moves to the next healthy model on the same provider", () => {
    expect(pickForResolve(CHAIN, down(MUSE), MUSE, NOW)).toEqual(DEEPSEEK);
  });

  it("switches back to the head once its cooldown expires", () => {
    const expired = new Map([["opencode-go/muse-ember-1.1-free", NOW - 1]]);
    expect(pickForResolve(CHAIN, expired, DEEPSEEK, NOW)).toEqual(MUSE);
  });

  it("never crosses providers, even to a healthy earlier model", () => {
    expect(pickForResolve(CHAIN, new Map(), CODEX, NOW)).toEqual(CODEX);
    expect(pickForResolve(CHAIN, down(CODEX), CODEX, NOW)).toBeUndefined();
  });

  it("leaves models outside the chain alone", () => {
    expect(pickForResolve(CHAIN, down(MUSE, DEEPSEEK), { providerID: "anthropic", id: "claude-sonnet" }, NOW)).toBeUndefined();
  });
});

describe("retry pick (any provider, strictly later in the chain)", () => {
  it("moves to a cross-provider next model when the current one is down", () => {
    expect(pickForRetry(CHAIN, down(DEEPSEEK), DEEPSEEK, NOW)).toEqual(CODEX);
  });

  it("skips models that are themselves cooling down", () => {
    expect(pickForRetry(CHAIN, down(MUSE, DEEPSEEK), MUSE, NOW)).toEqual(CODEX);
  });

  it("returns nothing when nothing later in the chain is healthy", () => {
    expect(pickForRetry(CHAIN, down(CODEX), CODEX, NOW)).toBeUndefined();
    expect(pickForRetry(CHAIN, down(MUSE, DEEPSEEK, CODEX), MUSE, NOW)).toBeUndefined();
  });
});
