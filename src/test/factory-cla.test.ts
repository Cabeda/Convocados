import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { claAllowlist, loadConfig, roleLogin } from "../../scripts/factory/config.mjs";

const config = {
  owner: "Cabeda", identity: "master",
  identities: { master: { login: "master[bot]" }, reviewer: { login: "reviewer[bot]" }, unused: { login: "unused[bot]" } },
  roles: { implementer: {}, repairer: {}, reviewer: { identity: "reviewer" } },
};

describe("configured CLA exemptions", () => {
  it("includes the active master and per-role identities once, retaining platform and legacy accounts", () => {
    const names = claAllowlist(config).split(",");
    expect(names).toEqual(expect.arrayContaining(["Cabeda", "GitHub", "web-flow", "convocarados-factory[bot]", "convocados-factory[bot]", "master[bot]", "reviewer[bot]"]));
    expect(names).not.toContain("unused[bot]");
    expect(names).not.toContain("*");
    expect(new Set(names).size).toBe(names.length);
  });
  it("uses the repository's configured identities without another registration list", () => {
    expect(claAllowlist().split(",")).toContain(roleLogin("implementer"));
    expect(claAllowlist().split(",")).toContain(loadConfig().owner);
  });
  it.each(["*", "Cabeda,other", ""])("rejects malformed owner %j", owner => {
    expect(() => claAllowlist({ ...config, owner })).toThrow("Invalid CLA owner");
  });
  it("rejects a human or missing account assigned to a bot role", () => {
    expect(() => claAllowlist({ ...config, identities: { ...config.identities, master: { login: "human" } } })).toThrow("Unknown identity");
    expect(() => claAllowlist({ ...config, identity: "missing" })).toThrow("Unknown identity");
  });
});

describe("privileged CLA workflow", () => {
  type Step = { id?: string; uses?: string; run?: string; with?: Record<string, string> };
  const steps = () => (parse(readFileSync(".github/workflows/cla.yml", "utf8")).jobs.cla.steps as Step[]);
  it("passes the computed registry allowlist to the actual CLA action", () => {
    const all = steps();
    const action = all.find(step => step.uses?.startsWith("contributor-assistant/github-action@"))!;
    const resolver = all.find(step => step.id === "cla-allowlist");
    if (!resolver) {
      // Reproduce the live failure before the registry-backed resolver exists.
      expect(action.with?.allowlist.split(",")).toContain(roleLogin("implementer"));
      return;
    }
    expect(action.with?.allowlist).toBe("${{ steps.cla-allowlist.outputs.allowlist }}");
    const dir = mkdtempSync(join(tmpdir(), "factory-cla-"));
    try {
      const output = join(dir, "output");
      execFileSync("bash", ["-e", "-c", resolver.run!], { cwd: process.cwd(), env: { ...process.env, GITHUB_OUTPUT: output } });
      expect(readFileSync(output, "utf8").trim()).toBe(`allowlist=${claAllowlist()}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("reads only trusted default-branch code and pins every action", () => {
    const all = steps();
    const checkout = all.find(step => step.uses?.startsWith("actions/checkout@"));
    expect(checkout?.with?.ref).toBe("${{ github.event.repository.default_branch }}");
    expect(checkout?.with?.["persist-credentials"]).toBe(false);
    for (const step of all.filter(step => step.uses)) expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
  });
});
