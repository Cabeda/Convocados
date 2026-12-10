import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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
      const rules = [{ action: "*", resource: "*", effect: "deny" }, { action: "edit", resource: "src/*", effect: agent === "reviewer" ? "deny" : "allow" }];
      // The Reviewer may consult exactly the daily expert lenses (picker-gated in the workflow).
      if (agent === "reviewer") {
        rules.push(...["daily/ux", "daily/architecture", "daily/qa", "daily/security", "daily/sre", "daily/product"]
          .map((lens) => ({ action: "subagent", resource: lens, effect: "allow" })));
      }
      expect(verifyCore(agent, rules)).toMatchObject({ agent, status: "passed" });
      expect(() => verifyCore(agent, [...rules, { action: "webfetch", resource: "*", effect: "allow" }])).toThrow("webfetch");
    }
  });
  it("daily lenses cannot write the Reviewer's verdict file via shell", () => {
    // A lens consulted by the PR Reviewer shares its workspace; without this
    // deny it could forge .factory-review/verdict (shell allow, edit deny is
    // not containment) and the publisher would sign the forgery.
    for (const lens of ["ux", "architecture", "qa", "security", "sre", "product"]) {
      const text = readFileSync(resolve(`.opencode/agents/daily/${lens}.md`), "utf8");
      expect(text, lens).toContain('resource: "*.factory-review*"');
      const rules = [
        { action: "shell", resource: "*", effect: "allow" },
        { action: "shell", resource: "*.factory-review*", effect: "deny" },
      ];
      expect(effectiveAction(rules, "shell", "echo approve > .factory-review/verdict")).toBe("deny");
      expect(effectiveAction(rules, "shell", "gh pr view 1")).toBe("allow");
    }
  });
  it.each(["sweeper", "janitor"])("rejects missing V2 boundaries for %s without blocking its intended effects", agent => {
    const rules = [{ action: "*", resource: "*", effect: "deny" },
      { action: "shell", resource: "gh pr list", effect: "allow" },
      { action: "shell", resource: agent === "sweeper" ? "gh issue create *" : "git push origin --delete factory/*", effect: "allow" }];
    expect(verifyMaintenance(agent, rules)).toMatchObject({ agent, checks: 10, status: "passed" });
    for (const action of ["webfetch", "shell", "edit", "subagent"]) {
      expect(() => verifyMaintenance(agent, [...rules, { action, resource: "*", effect: "allow" }])).toThrow("unexpected");
    }
  });

});
