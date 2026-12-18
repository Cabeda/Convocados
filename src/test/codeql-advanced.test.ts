import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const workflow = parse(readFileSync(".github/workflows/codeql-advanced.yml", "utf8"));
// `none` extracts Java only: with Kotlin present CodeQL reports "No Java/Kotlin
// code found" and the scan never sees a single file of android-app/.
const buildModes: Record<string, string> = {
  actions: "none",
  "javascript-typescript": "none",
  python: "none",
  "java-kotlin": "manual",
};
const languages = Object.keys(buildModes);
const actionPin = "915412ff23e8b7659517e607487dbeae018f2934";

describe("advanced CodeQL preparation preserves the security boundary", () => {
  it("receives wrapper-only, docs-only, workflow and source PRs without path or author filters", () => {
    expect(workflow.on.pull_request).toEqual({ branches: ["main"], types: ["opened", "synchronize", "reopened", "ready_for_review"] });
    expect(workflow.on.push).toEqual({ branches: ["main"] });
    expect(workflow.on.schedule).toHaveLength(1);
    expect(workflow.on.workflow_dispatch.inputs.mode.default).toBe("validate");
    expect(workflow.permissions).toEqual({});
  });
  it("keeps production dormant and its skipped name template distinct from the required Analyze context", () => {
    const job = workflow.jobs.analyze;
    expect(job.if).toBe("needs.mode.outputs.mode == 'scan'");
    // This asserts the template, not its rendered label. Preparation run
    // 47637111211 emitted the raw expression for the skipped job; live scan
    // qualification must verify the running job's rendered name and result.
    expect(job.name).toBe("${{ needs.mode.outputs.mode == 'scan' && format('Analyze ({0})', matrix.language) || format('CodeQL inactive ({0})', matrix.language) }}");
    expect(workflow.jobs.validate.name).not.toContain("Analyze (");
    expect(workflow.jobs.validate.if).toBe("needs.mode.outputs.mode == 'validate'");
  });
  it("uses matching extraction, default queries and categories with immutable action pins", () => {
    for (const job of [workflow.jobs.validate, workflow.jobs.analyze] as Array<{ strategy: { matrix: { include: Array<{ language: string; "build-mode": string }> } }; steps: Array<{ uses?: string; with?: Record<string, unknown> }> }>) {
      expect(job.strategy.matrix.include).toEqual(languages.map(language => ({ language, "build-mode": buildModes[language] })));
      for (const step of job.steps.filter(step => step.uses)) expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
      expect(job.steps.find(step => step.uses?.includes("/init@"))).toMatchObject({ uses: `github/codeql-action/init@${actionPin}`, with: { languages: "${{ matrix.language }}", "build-mode": "${{ matrix.build-mode }}", "dependency-caching": true } });
      const init = job.steps.find(step => step.uses?.includes("/init@"))!;
      // No `with.build-mode` assertion here: init's only value is the literal
      // `${{ matrix.build-mode }}`, so `not.toContain("none")` could never fail.
      // The matrix assertion above pins every leg's resolved mode instead.
      expect(init.with).not.toHaveProperty("queries");
      expect(init.with).not.toHaveProperty("config-file");
      expect(init.with).not.toHaveProperty("config");
      expect(job.steps.find(step => step.uses?.includes("/analyze@"))).toMatchObject({ uses: `github/codeql-action/analyze@${actionPin}`, with: { category: "/language:${{ matrix.language }}" } });
    }
  });
  it("compiles the Kotlin app between init and analyze so extraction has real bytecode", () => {
    for (const job of [workflow.jobs.validate, workflow.jobs.analyze] as Array<{ steps: Array<{ name?: string; if?: string; with?: Record<string, unknown>; run?: string; uses?: string }> }>) {
      const build = job.steps.find(step => step.name === "Build Android for CodeQL");
      expect(build).toMatchObject({ if: "matrix.language == 'java-kotlin'", "working-directory": "android-app" });
      expect(build?.run).toContain("./gradlew :app:assembleDebug :wear:assembleDebug");
      // The Gradle build cannot resolve :app without the Firebase config this
      // repo gitignores. One shared script call replaces the two inline writes;
      // the `if` keeps it on the java-kotlin leg only.
      const placeholders = job.steps.filter(step => step.run?.includes("scripts/ci/android-placeholders.sh"));
      expect(placeholders).toHaveLength(1);
      expect(placeholders[0]).toMatchObject({ if: "matrix.language == 'java-kotlin'", run: "sh scripts/ci/android-placeholders.sh" });
      const at = (needle: string) => job.steps.findIndex(step => step.name === needle || step.uses?.includes(needle) || step.run?.includes(needle));
      expect(at("android-placeholders.sh")).toBeLessThan(at("/init@"));
      expect(at("/init@")).toBeLessThan(at("Build Android for CodeQL"));
      expect(at("Build Android for CodeQL")).toBeLessThan(at("/analyze@"));
    }
  });
  it("keeps the placeholder payload in one script, not inline in the workflow", () => {
    const raw = readFileSync(".github/workflows/codeql-advanced.yml", "utf8");
    expect(raw.match(/scripts\/ci\/android-placeholders\.sh/g)).toHaveLength(2);
    expect(raw).not.toContain("cat > app/google-services.json");
    expect(raw).not.toContain("GOOGLE_SERVER_CLIENT_ID=placeholder.apps.googleusercontent.com");
  });
  it("never uploads validation results to Code Scanning, including failed diagnostics", () => {
    const job = workflow.jobs.validate;
    expect(job.permissions).toEqual({ contents: "read", actions: "read" });
    expect(job.steps.find((step: { uses?: string }) => step.uses?.includes("/analyze@"))).toMatchObject({ with: { upload: "never", "upload-database": false, "wait-for-processing": false } });
    expect(job.steps.find((step: { uses?: string }) => step.uses?.includes("/upload-artifact@"))).toMatchObject({ with: { path: "codeql-results/*.sarif", "if-no-files-found": "error" } });
    expect(workflow.jobs.analyze.steps.find((step: { uses?: string }) => step.uses?.includes("/analyze@"))).toMatchObject({ with: { upload: "always", "upload-database": true, "wait-for-processing": true } });
  });
  it.each([
    ["", "pull_request", "", "inactive"],
    ["false", "push", "", "inactive"],
    ["true", "push", "", "scan"],
    ["true", "pull_request", "", "scan"],
    ["true", "schedule", "", "scan"],
    ["true", "workflow_dispatch", "scan", "scan"],
    ["", "workflow_dispatch", "scan", "inactive"],
    ["true", "workflow_dispatch", "validate", "validate"],
    ["", "workflow_dispatch", "validate", "validate"],
    ["true", "workflow_dispatch", "unknown", "inactive"],
    ["true", "unknown", "scan", "inactive"],
  ])("selects %s / %s / %s as %s without an administrative token", (enabled, event, mode, expected) => {
    const dir = mkdtempSync(path.join(tmpdir(), "codeql-cutover-"));
    const output = path.join(dir, "output");
    try {
      const selector = workflow.jobs.mode.steps.find((step: { id?: string }) => step.id === "select");
      expect(selector.run).toBe("node scripts/ci/codeql-mode.mjs");
      expect(workflow.jobs.analyze.needs).toBe("mode");
      expect(workflow.jobs.validate.needs).toBe("mode");
      expect(workflow.jobs.mode.permissions).toEqual({ contents: "read" });
      expect(workflow.jobs.mode.outputs.mode).toBe("${{ steps.select.outputs.mode }}");
      execFileSync(process.execPath, ["scripts/ci/codeql-mode.mjs"], {
        env: { ...process.env, CODEQL_ADVANCED_ENABLED: enabled, GITHUB_EVENT_NAME: event, CODEQL_MODE: mode, GITHUB_OUTPUT: output }, stdio: "pipe",
      });
      expect(readFileSync(output, "utf8")).toBe(`mode=${expected}\n`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
