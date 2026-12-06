import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const cli = resolve("factory-kit/src/cli.ts");
const example = readFileSync("factory-kit/examples/factory.yaml", "utf8");
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "factory-kit-cli-"));
  writeFileSync(join(dir, "factory.yaml"), example);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: "utf8" });

describe("factory validate CLI exit contract", () => {
  it("returns 0 for an explicit valid file and the default file", () => {
    for (const args of [["validate", "--config", "factory.yaml"], ["validate"]]) {
      const result = run(...args);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("valid: owner/name");
      expect(result.stderr).toBe("");
    }
  });
  it("returns 3 with diagnostic paths for invalid, malformed and unreadable files", () => {
    for (const text of ["version: 1\n", "goal: [unclosed"]) {
      writeFileSync(join(dir, "bad.yaml"), text);
      const result = run("validate", "--config", "bad.yaml");
      expect(result.status).toBe(3);
      expect(result.stderr).not.toContain("at main");
      expect(result.stdout).not.toContain("valid:");
    }
    const missing = run("validate", "--config", "missing.yaml");
    expect(missing.status).toBe(3);
    expect(missing.stderr).toContain("missing.yaml: cannot read the file");
  });
  it.each([
    [], ["doctor"], ["validate", "--config"], ["validate", "--bogus"],
    ["validate", "--config", "--bogus"], ["validate", "--config", ""],
    ["validate", "factory.yaml"], ["validate", "--config", "factory.yaml", "extra"],
    ["validate", "--config", "factory.yaml", "--config", "factory.yaml"],
  ])("returns 64 for bad usage %j even with a valid default config present", (...args) => {
    const result = run(...args);
    expect(result.status).toBe(64);
    expect(result.stdout).not.toContain("valid:");
    expect(result.stderr).toContain("bad usage");
  });
});
