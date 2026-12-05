import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { opencodeArgs, opencodeConfig } from "../../scripts/factory/opencode.mjs";

const config = { runtime: { opencode: "2.9.7", compaction: { keepTokens: 16000, buffer: "15%" } } };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("trusted factory runtime bootstrap", () => {
  it("pins a stable V2 package and starts each invocation privately", () => {
    expect(opencodeArgs(["run", "--agent", "reviewer"], config)).toEqual([
      "exec", "--yes", "--package", "@opencode/cli@2.9.7", "--", "opencode", "run", "--agent", "reviewer", "--standalone",
    ]);
    for (const opencode of ["latest", "1.19.6", "2.4.5-rc.1"]) expect(() => opencodeArgs([], { runtime: { opencode } })).toThrow();
  });
  it("retains recent context without discarding consumer policy", () => {
    expect(opencodeConfig(config, { policies: ["consumer policy"] })).toEqual({
      compaction: { auto: true, keep: { tokens: 16000 }, buffer: "15%" }, policies: ["consumer policy"],
    });
    for (const buffer of ["0%", "100%", "latest"]) expect(() => opencodeConfig({ runtime: { compaction: { keepTokens: 16000, buffer } } })).toThrow();
  });
  it("selects the package from another consumer without starting a model", () => {
    const root = mkdtempSync(join(tmpdir(), "factory-v2-bootstrap-")); roots.push(root);
    const policy = join(root, "factory.json"); writeFileSync(policy, JSON.stringify(config));
    expect(execFileSync(process.execPath, [resolve("scripts/factory/opencode.mjs"), "package"], {
      cwd: root, env: { ...process.env, FACTORY_CONFIG: policy }, encoding: "utf8",
    }).trim()).toBe("@opencode/cli@2.9.7");
  });
});
