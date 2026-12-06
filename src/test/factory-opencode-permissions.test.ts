import { describe, expect, it } from "vitest";
import { effectiveAction, verifyCore } from "../../scripts/factory/opencode-permissions.mjs";

describe("V2 permission contract", () => {
  it("matches whole paths, last-rule overrides and no-argument shell patterns", () => {
    const rules = [{ action: "read", resource: "*", effect: "allow" }, { action: "read", resource: "*.pem", effect: "deny" }];
    expect(effectiveAction(rules, "read", "certs/deep/private.pem")).toBe("deny");
    expect(effectiveAction([{ action: "shell", resource: "git status *", effect: "allow" }], "shell", "git status")).toBe("allow");
    expect(effectiveAction([], "read", "src/file.ts")).toBe("ask");
  });
  it("checks core token and editing boundaries, including ignored V1 guards", () => {
    for (const agent of ["factory", "fixer", "reviewer"]) {
      const rules = [{ action: "*", resource: "*", effect: "deny" }, { action: "edit", resource: "src/*", effect: agent === "reviewer" ? "deny" : "allow" }];
      expect(verifyCore(agent, rules)).toMatchObject({ agent, status: "passed" });
      expect(() => verifyCore(agent, [...rules, { action: "webfetch", resource: "*", effect: "allow" }])).toThrow("webfetch");
    }
  });
});
