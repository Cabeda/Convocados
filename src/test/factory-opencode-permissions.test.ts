import { describe, expect, it } from "vitest";
import { effectiveAction, verifyCore, verifyMaintenance } from "../../scripts/factory/opencode-permissions.mjs";

describe("V2 permission contract", () => {
  it("matches whole paths, last-rule overrides and no-argument shell patterns", () => {
    const rules = [{ action: "read", resource: "*", effect: "allow" }, { action: "read", resource: "*.pem", effect: "deny" }];
    expect(effectiveAction(rules, "read", "certs/deep/private.pem")).toBe("deny");
    expect(effectiveAction([{ action: "shell", resource: "git status *", effect: "allow" }], "shell", "git status")).toBe("allow");
    expect(effectiveAction([], "read", "src/file.ts")).toBe("ask");
  });
  it("checks core token and editing boundaries, including ignored V1 guards", () => {
    for (const agent of ["factory", "fixer", "reviewer"]) {
      const rules = [{ action: "*", resource: "*", effect: "deny" }, { action: "edit", resource: "src/*", effect: agent === "reviewer" ? "deny" : "allow" },
        { action: "edit", resource: ".github/workflows/*", effect: agent === "factory" ? "allow" : "deny" }];
      expect(verifyCore(agent, rules)).toMatchObject({ agent, status: "passed" });
      expect(() => verifyCore(agent, [...rules, { action: "webfetch", resource: "*", effect: "allow" }])).toThrow("webfetch");
      // Re-admitting a lens subagent to the Reviewer must trip the contract:
      // the lens would share the verdict workspace and could forge its files.
      if (agent === "reviewer") {
        expect(() => verifyCore(agent, [...rules, { action: "subagent", resource: "daily/ux", effect: "allow" }])).toThrow("daily/ux");
      }
    }
  });
  it.each(["sweeper", "janitor"])("rejects missing V2 boundaries for %s without blocking its intended effects", agent => {
    const rules = [{ action: "*", resource: "*", effect: "deny" },
      { action: "shell", resource: "gh pr list", effect: "allow" },
      { action: "shell", resource: agent === "sweeper" ? "gh issue create *" : "gh pr list", effect: "allow" }];
    expect(verifyMaintenance(agent, rules)).toMatchObject({ agent, checks: 10, status: "passed" });
    for (const action of ["webfetch", "shell", "edit", "subagent"]) {
      expect(() => verifyMaintenance(agent, [...rules, { action, resource: "*", effect: "allow" }])).toThrow("unexpected");
    }
  });

});
