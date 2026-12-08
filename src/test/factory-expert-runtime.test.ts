import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { expertRuntime, verifyExpert } from "../../scripts/factory/expert-runtime.mjs";
import { evidenceCommand } from "../../scripts/factory/expert-evidence.mjs";
import { opencodeArgs, opencodeConfig } from "../../scripts/factory/opencode.mjs";

const gitEnv = { ...process.env };
for (const key of Object.keys(gitEnv)) if (key.startsWith("GIT_")) delete gitEnv[key];
let root: string;
const config = { runtime: { opencode: "2.9.7", browser: "1.2.3", compaction: { keepTokens: 16000, buffer: "15%" } },
  experts: { lenses: ["ux", "qa"], orchestratorPrompt: "prompt.md" },
  operations: { url: "https://example.test/health" } };
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "expert-runtime-")); writeFileSync(join(root, "prompt.md"), "Inspect evidence"); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("expert runtime policy", () => {
  it("fails preflight for the effective legacy default that ignored frontmatter denials", () => {
    expect(() => verifyExpert("daily/ux", [{ action: "*", resource: "*", effect: "allow" }], root)).toThrow("unexpected read policy");
  });
  it("checks read-only lenses and narrowly writable orchestration for another consumer", () => {
    const runtime = expertRuntime(config, root);
    expect(Object.keys(runtime.config.agents)).toEqual(["daily/ux", "daily/qa", "orchestrator"]);
    for (const [agent, profile] of Object.entries(runtime.config.agents)) {
      expect(verifyExpert(agent, profile.permissions, root)).toMatchObject({ agent, status: "passed" });
    }
    expect(runtime.config.agents.orchestrator.system).toBe("Inspect evidence");
    for (const action of ["edit", "webfetch", "grep"]) expect(runtime.config.policies).toContainEqual({ action: "tool.use", resource: `${action}:*`, effect: "deny" });
    expect(runtime.config.policies).toContainEqual({ action: "tool.use", resource: "shell:node scripts/factory/expert-evidence.mjs *", effect: "allow" });
  });
  it("prepares isolated cache/state/evidence paths without changing HOME", () => {
    const policy = join(root, "factory.json"); writeFileSync(policy, JSON.stringify(config));
    const output = join(root, "env");
    execFileSync(process.execPath, [resolve("scripts/factory/expert-runtime.mjs"), "prepare"], {
      cwd: root, env: { ...gitEnv, FACTORY_CONFIG: policy, GITHUB_ENV: output },
    });
    const values = readFileSync(output, "utf8");
    for (const key of ["TMPDIR", "XDG_CACHE_HOME", "XDG_STATE_HOME", "OPENCODE_CONFIG_CONTENT"]) expect(values).toContain(`${key}<<`);
    expect(values).toContain(join(root, ".factory-daily/tmp"));
    expect(values).not.toMatch(/^HOME(?:=|<<)/m);
  });
  it.each([{ runtime: { opencode: "latest", browser: "1.2.3" } }, { experts: { lenses: ["../outside"] } }])("rejects unsafe runtime configuration", change => {
    expect(() => expertRuntime({ ...config, ...change }, root)).toThrow();
  });
});

describe("expert instruction contract", () => {
  it("keeps lens instructions and references within the automated evidence interface", () => {
    const dirs = [".opencode/agents/daily", ".opencode/skills/daily-review/references"];
    const files = [".opencode/skills/daily-review/SKILL.md", ...dirs.flatMap(dir => readdirSync(dir).filter(f => f.endsWith(".md")).map(f => `${dir}/${f}`))];
    for (const file of files) expect(readFileSync(file, "utf8").replace(/^---[\s\S]*?---/, ""), file).not.toMatch(/`(?:gh api|git log|pnpm (?:audit|vitest)|agent-browser|curl |fly (?:status|logs)|scripts\/prod-query\.sh)/);
    expect(readFileSync(".opencode/agents/daily/ux.md", "utf8")).not.toMatch(/~\/\.local\/state|\/tmp\/\*|~\/\.cache/);
  });
});

describe("read-only evidence adapter", () => {
  it("searches source without exposing denied secret files", () => {
    mkdirSync(join(root, "nested"));
    for (const file of ["public.ts", ".env", ".env.local", "private.env", "private.env.local", "private.pem", "nested/private.env", "nested/private.pem", "ignored.ts"]) writeFileSync(join(root, file), "sample evidence");
    writeFileSync(join(root, ".gitignore"), "ignored.ts\n");
    const [command, args] = evidenceCommand(["search", "sample evidence"], config, root);
    expect(execFileSync(command, args, { cwd: root, env: gitEnv, encoding: "utf8" }).trim()).toBe("public.ts:1:sample evidence");
    expect(() => evidenceCommand(["search", "sample", ".env"], config, root)).toThrow();
    const policy = join(root, "factory.json"); writeFileSync(policy, JSON.stringify(config));
    expect(execFileSync(process.execPath, [resolve("scripts/factory/expert-evidence.mjs"), "search", "no matching text"], {
      cwd: root, env: { ...gitEnv, FACTORY_CONFIG: policy }, encoding: "utf8",
    })).toBe("");
  });
  it("keeps git evidence read-only without arbitrary git flags", () => {
    expect(evidenceCommand(["git", "log"], config, root)).toEqual(["git", ["log", "--oneline", "--since=36.hours", "HEAD"]]);
    expect(() => evidenceCommand(["git", "log", "--output=src/index.ts"], config, root)).toThrow();
    for (const args of [["init", "--quiet"], ["config", "user.name", "Factory Test"], ["config", "user.email", "factory@example.test"]]) execFileSync("git", args, { cwd: root, env: gitEnv });
    const commit = (title: string, extra = {}) => execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty", "-m", title], { cwd: root, env: { ...gitEnv, ...extra } });
    commit("outside window", { GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z" });
    for (let i = 0; i < 21; i++) commit(`recent ${i}`);
    const [command, args] = evidenceCommand(["git", "log"], config, root);
    const history = execFileSync(command, args, { cwd: root, env: gitEnv, encoding: "utf8" }).trim().split("\n");
    expect(history).toHaveLength(21); expect(history.join("\n")).not.toContain("outside window");
  });
  it("fixes the repository and HTTP method without passing model arguments to a shell", () => {
    expect(evidenceCommand(["github", "code-scanning/alerts?state=open"], config, root, "other/project"))
      .toEqual(["gh", ["api", "repos/other/project/code-scanning/alerts?state=open", "--method", "GET"]]);
  });
  it.each(["../secrets", "https://outside.test", "issues --method POST", "issues/%2e%2e/secrets"])("rejects an unsafe API target %s", target => {
    expect(() => evidenceCommand(["github", target], config, root, "other/project")).toThrow();
  });
  it("pins the browser and confines screenshots to its evidence directory", () => {
    const [command, args] = evidenceCommand(["browser", "screenshot", "mobile.png"], config, root);
    expect(command).toBe("npm"); expect(args).toContain("agent-browser@1.2.3");
    expect(args.at(-1)).toBe(join(root, ".factory-daily/evidence/mobile.png"));
    expect(evidenceCommand(["browser", "open", "https://example.test/event"], config, root)[1].at(-1)).toBe("https://example.test/event");
    expect(evidenceCommand(["browser", "viewport", "390", "844"], config, root)[1].slice(-4)).toEqual(["set", "viewport", "390", "844"]);
  });
  it.each([["click", "@e1"], ["open", "file:///etc/passwd"], ["open", "https://outside.test"], ["screenshot", "../private.png"], ["viewport", "99999", "99999"]])("rejects unsafe browser operation %s", (...args) => {
    expect(() => evidenceCommand(["browser", ...args], config, root)).toThrow();
  });
});

describe("one OpenCode version for the factory", () => {
  it("resolves the package from consumer configuration and preserves arguments", () => {
    expect(opencodeArgs(["run", "--agent", "reviewer"], config)).toEqual(["exec", "--yes", "--package", "@opencode/cli@2.9.7", "--", "opencode", "run", "--agent", "reviewer", "--standalone"]);
    expect(() => opencodeArgs([], { runtime: { opencode: "latest" } })).toThrow();
    expect(() => opencodeArgs([], { runtime: { opencode: "1.19.6" } })).toThrow();
    expect(opencodeConfig(config, { policies: ["consumer policy"] })).toEqual({
      compaction: { auto: true, keep: { tokens: 16000 }, buffer: "15%" }, policies: ["consumer policy"],
    });
  });
  it("selects the repair package from trusted main before checking out the Change", () => {
    const workflow = parse(readFileSync(".github/workflows/factory-fix-loop.yml", "utf8"));
    const steps = workflow.jobs.round.steps as Array<{ name?: string; run?: string }>;
    expect(steps.findIndex(s => s.name === "Select the trusted OpenCode release")).toBeLessThan(steps.findIndex(s => s.name === "Check out the Change"));
    expect(steps.find(s => s.name === "Answer the findings")?.run).toContain('"$FACTORY_OPENCODE_PACKAGE"');
    const daily = parse(readFileSync(".github/workflows/factory-daily.yml", "utf8"));
    const upload = daily.jobs.discover.steps.find((s: { uses?: string }) => s.uses?.startsWith("actions/upload-artifact@"));
    expect(upload.with.path.split("\n")).not.toContain(".factory-daily/");
    expect(upload.with.path).toContain("runtime-preflight.json");
  });
});
