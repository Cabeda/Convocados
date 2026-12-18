import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { effectiveAction, verifyCore, verifyMaintenance } from "../../scripts/factory/opencode-permissions.mjs";

const factoryAgent = () => readFileSync(new URL("../../.opencode/agents/factory.md", import.meta.url), "utf8");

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
  it("lets the implementer run exact in-round validation but keeps every write command denied (#2470)", () => {
    const agent = factoryAgent();
    const bash = agent.slice(agent.indexOf("  bash:"));

    // The four mechanical failures from #2470 are catchable locally.
    for (const command of ["pnpm typecheck", "pnpm lint", "pnpm vitest run",
      "pnpm check:feature-parity", "pnpm check:api-client"]) {
      expect(bash, `${command} must be runnable before the handoff`).toContain(`"${command}": allow`);
    }
    // A leading wildcard deny keeps the trusted publication/pipeline boundary:
    // no allow-list entry may smuggle in a write, a push, a label or a shell.
    expect(bash).toContain('"*": deny');
    expect(bash).toMatch(/^  bash:\n(?:    [^\n]*\n)+---/m);
    for (const dangerous of ["git push", "gh pr create", "gh pr merge", "gh issue edit", "gh label", "curl"]) {
      expect(bash, `${dangerous} must stay denied`).not.toMatch(new RegExp(`"${dangerous}`));
    }
    // No argument-wildcard: a trailing `*' would let `pnpm lint; curl …` in.
    for (const entry of bash.split("\n").filter(line => line.includes(": allow"))) {
      expect(entry, "an allow entry must be an exact command").not.toContain("*");
    }
    // The instruction to self-validate before handoff is part of the contract.
    expect(agent).toContain("before the handoff");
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
