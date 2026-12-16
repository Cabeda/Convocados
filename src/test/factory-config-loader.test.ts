import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyFactoryEnvOverrides, loadConfig } from "../../scripts/factory/config.mjs";
import { parseModelChain } from "../../scripts/factory/model-chain.mjs";
import { parseSimpleYaml } from "../../scripts/factory/factory-yaml.mjs";

describe("parseSimpleYaml (the factory.yaml subset)", () => {
  it("parses nested maps, scalar lists, inline lists, and typed scalars", () => {
    const parsed = parseSimpleYaml([
      "# comment",
      "identity: master",
      "limits:",
      "  concurrentChanges: 1",
      "  attemptsPerTask: 10",
      "autonomy:",
      "  promoteIssues: true",
      "experts:",
      "  lenses: [ux, qa]",
      "  roles:",
      "    - orchestrator",
      "    - reviewer",
      "runtime:",
      '  modelChain: ["opencode-go/muse-ember-1.1-free", "opencode-go/deepseek-v4.1-flash"]',
      "  compaction:",
      "    keepTokens: 16000",
      '    buffer: "15%"',
      "workspace:",
      "  generatedPaths: []",
      "owner: Cabeda # trailing comment",
      "ratio: 1.5",
      "nothing: null",
    ].join("\n"));

    expect(parsed).toEqual({
      identity: "master",
      limits: { concurrentChanges: 1, attemptsPerTask: 10 },
      autonomy: { promoteIssues: true },
      experts: { lenses: ["ux", "qa"], roles: ["orchestrator", "reviewer"] },
      runtime: {
        modelChain: ["opencode-go/muse-ember-1.1-free", "opencode-go/deepseek-v4.1-flash"],
        compaction: { keepTokens: 16000, buffer: "15%" },
      },
      workspace: { generatedPaths: [] },
      owner: "Cabeda",
      ratio: 1.5,
      nothing: null,
    });
  });

  it("keeps colons and hashes inside quoted strings", () => {
    expect(parseSimpleYaml('url: "https://x.dev:8443/a#b"\nname: \'it\'\'s\'')).toEqual({
      url: "https://x.dev:8443/a#b",
      name: "it's",
    });
  });

  it("rejects tabs, duplicate keys, and shapeless lines with named errors", () => {
    expect(() => parseSimpleYaml("a:\n\tb: 1")).toThrow(/tab/);
    expect(() => parseSimpleYaml("a: 1\na: 2")).toThrow(/duplicate key: a/);
    expect(() => parseSimpleYaml("just words")).toThrow(/key: value/);
  });
});

describe("loadConfig precedence: env > factory.yaml > factory.json", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const tempDir = () => {
    const dir = mkdtempSync(join(tmpdir(), "factory-config-"));
    dirs.push(dir);
    return dir;
  };
  const jsonConfig = (owner: string) => JSON.stringify({ owner, limits: { concurrentChanges: 1 }, runtime: { modelChain: ["opencode-go/muse-ember-1.1-free"] } });
  const yamlConfig = (owner: string) => `owner: ${owner}\nlimits:\n  concurrentChanges: 1\nruntime:\n  modelChain: ["opencode-go/muse-ember-1.1-free"]\n`;

  it("prefers factory.yaml over factory.json in the same directory", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "factory.json"), jsonConfig("JsonOwner"));
    writeFileSync(join(dir, "factory.yaml"), yamlConfig("YamlOwner"));
    expect(loadConfig(dir).owner).toBe("YamlOwner");
    expect(loadConfig(join(dir, "factory.json")).owner).toBe("JsonOwner");
  });

  it("falls back to factory.json when no yaml exists", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "factory.json"), jsonConfig("JsonOwner"));
    expect(loadConfig(join(dir, "factory.json")).owner).toBe("JsonOwner");
  });

  it("resolves the consumer root (cwd) before the runtime's own root", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "factory.yaml"), yamlConfig("ConsumerOwner"));
    const previous = process.cwd();
    process.chdir(dir);
    try {
      expect(loadConfig().owner).toBe("ConsumerOwner");
    } finally {
      process.chdir(previous);
    }
  });

  it("the committed factory.yaml parses and carries the chain", () => {
    const config = loadConfig();
    expect(config.identity).toBe("master");
    expect(config.owner).toBeTruthy();
    expect(config.runtime.modelChain[0]).toBe("opencode-go/muse-ember-1.1-free");
    // The unset-var fallback values: mutating these silently loses the
    // admission policy (cap 10 + exclusive database lane).
    expect(config.limits.concurrentChanges).toBe(10);
    expect(config.limits.concurrentReviews).toBe(10);
    expect(config.limits.issuesPerDay).toBe(100);
    expect(config.limits.riskLabels).toEqual(["database"]);
  });
});

describe("applyFactoryEnvOverrides", () => {
  const base = () => ({
    owner: "Cabeda",
    limits: { concurrentChanges: 1, attemptsPerTask: 10, issuesPerDay: 6 },
    runtime: { modelChain: ["opencode-go/muse-ember-1.1-free", "opencode-go/deepseek-v4.1-flash"] },
  });

  it("FACTORY_MODEL replaces only the chain head, keeping fallbacks", () => {
    const config = applyFactoryEnvOverrides(base(), { FACTORY_MODEL: "openai/gpt-codex" });
    expect(config.runtime.modelChain).toEqual(["openai/gpt-codex", "opencode-go/deepseek-v4.1-flash"]);
  });

  it("FACTORY_MODEL naming a later chain entry dedupes instead of crashing startup (#2323)", () => {
    // Production shape: repo var FACTORY_MODEL=opencode-go/deepseek-v4.1-flash
    // (canonical id, verified via gh variable list), committed chain
    // [muse-ember, deepseek]. The override manufactured [deepseek, deepseek],
    // parseModelChain rejected it, and every reviewer/agent run died at
    // startup. The startup validator (parseModelChain) must not throw.
    const config = applyFactoryEnvOverrides(base(), { FACTORY_MODEL: "opencode-go/deepseek-v4.1-flash" });
    expect(config.runtime.modelChain).toEqual(["opencode-go/deepseek-v4.1-flash"]);
    expect(() => parseModelChain(config.runtime.modelChain)).not.toThrow();
  });

  it("FACTORY_MODEL as a bare alias resolves against the committed chain", () => {
    const config = applyFactoryEnvOverrides(base(), { FACTORY_MODEL: "deepseek-v4.1-flash" });
    expect(config.runtime.modelChain).toEqual(["opencode-go/deepseek-v4.1-flash"]);
    expect(() => parseModelChain(config.runtime.modelChain)).not.toThrow();
  });

  it("FACTORY_MODEL_CHAIN replaces the whole chain", () => {
    const config = applyFactoryEnvOverrides(base(), { FACTORY_MODEL_CHAIN: "openai/gpt-codex, claude-agent/opus" });
    expect(config.runtime.modelChain).toEqual(["openai/gpt-codex", "claude-agent/opus"]);
  });

  it("numeric and owner overrides land on their config paths", () => {
    const config = applyFactoryEnvOverrides(base(), {
      FACTORY_CONCURRENT_CHANGES: "2",
      FACTORY_ATTEMPTS_PER_TASK: "3",
      FACTORY_ISSUES_PER_DAY: "0",
      FACTORY_OWNER: "SomeoneElse",
    });
    expect(config.limits).toEqual({ concurrentChanges: 2, attemptsPerTask: 3, issuesPerDay: 0 });
    expect(config.owner).toBe("SomeoneElse");
  });

  it("empty env values are unset (how GitHub vars arrive when unset)", () => {
    const config = applyFactoryEnvOverrides(base(), { FACTORY_MODEL: "", FACTORY_CONCURRENT_CHANGES: "" });
    expect(config.runtime.modelChain[0]).toBe("opencode-go/muse-ember-1.1-free");
    expect(config.limits.concurrentChanges).toBe(1);
  });

  it("invalid override values fail loudly, naming the variable", () => {
    expect(() => applyFactoryEnvOverrides(base(), { FACTORY_CONCURRENT_CHANGES: "many" })).toThrow(/FACTORY_CONCURRENT_CHANGES/);
    expect(() => applyFactoryEnvOverrides(base(), { FACTORY_ATTEMPTS_PER_TASK: "ten" })).toThrow(/FACTORY_ATTEMPTS_PER_TASK/);
    expect(() => applyFactoryEnvOverrides(base(), { FACTORY_ATTEMPTS_PER_TASK: "2.5" })).toThrow(/FACTORY_ATTEMPTS_PER_TASK/);
    expect(() => applyFactoryEnvOverrides(base(), { FACTORY_ATTEMPTS_PER_TASK: "0" })).toThrow(/FACTORY_ATTEMPTS_PER_TASK/);
    expect(() => applyFactoryEnvOverrides(base(), { FACTORY_CONCURRENT_CHANGES: "0" })).toThrow(/FACTORY_CONCURRENT_CHANGES/);
    expect(() => applyFactoryEnvOverrides(base(), { FACTORY_ISSUES_PER_DAY: "ten" })).toThrow(/FACTORY_ISSUES_PER_DAY/);
    expect(() => applyFactoryEnvOverrides(base(), { FACTORY_MODEL_CHAIN: "noslash" })).toThrow(/FACTORY_MODEL_CHAIN/);
    expect(() => applyFactoryEnvOverrides(base(), { FACTORY_MODEL: "noslash" })).toThrow(/FACTORY_MODEL/);
  });
});
