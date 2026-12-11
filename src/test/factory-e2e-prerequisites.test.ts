import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const gate = path.join(process.cwd(), "scripts/factory/gate.sh");

function runGate(options: { failAt?: string; browser?: string; changed?: string; lines?: number; untracked?: string; tracked?: boolean; baseMissing?: boolean } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "factory-e2e-prerequisites-"));
  try {
    mkdirSync(path.join(root, "bin"));
    writeFileSync(path.join(root, "bin/git"), `#!/bin/sh
case "$1 $2" in
  "diff --quiet") [ "$TRACKED" = "1" ] && exit 1 || exit 0 ;;
  "diff --name-only") [ "$TRACKED" = "1" ] && printf '%s\\n' "$CHANGED" ; exit 0 ;;
  "diff --numstat") [ "$TRACKED" = "1" ] && printf '%s\\t%s\\t%s\\n' "$LINES" "$LINES" "$CHANGED" ; exit 0 ;;
  "ls-files --others") printf '%s' "$UNTRACKED" ;;
  "rev-parse --verify") [ "$BASE_MISSING" = "1" ] && exit 1 || exit 0 ;;
esac
exit 0
`, { mode: 0o700 });
    writeFileSync(path.join(root, "bin/pnpm"), `#!/bin/sh
printf '%s\\n' "$*" >> calls
case "$*" in
  build)
    [ "$FAIL_AT" != build ] || exit 1
    mkdir -p dist/server
    printf 'built' > dist/server/entry.mjs ;;
  "exec playwright install --with-deps chromium")
    [ "$FAIL_AT" != browser ] || exit 1
    touch browser-ready ;;
  test:e2e)
    [ -f dist/server/entry.mjs ] || { echo 'Missing built server'; exit 1; }
    if [ -z "$PLAYWRIGHT_CHROMIUM_EXECUTABLE" ]; then
      [ -f browser-ready ] || { echo 'Missing browser installation'; exit 1; }
    fi ;;
esac
exit 0
`, { mode: 0o700 });
    const result = spawnSync("bash", [gate, "--skip-android"], {
      cwd: root, encoding: "utf8",
      env: { ...process.env, PATH: `${path.join(root, "bin")}:${process.env.PATH}`,
        FAIL_AT: options.failAt ?? "", PLAYWRIGHT_CHROMIUM_EXECUTABLE: options.browser ?? "",
        LINES: String(options.lines ?? 1),
        TRACKED: options.tracked === false ? "0" : "1",
        BASE_MISSING: options.baseMissing ? "1" : "0",
        UNTRACKED: options.untracked ?? "",
        CHANGED: options.changed ?? "src/pages/api/example.ts" },
    });
    if (result.error) throw result.error;
    let calls: string[] = [];
    try { calls = readFileSync(path.join(root, "calls"), "utf8").trim().split("\n").filter(Boolean); } catch { calls = []; }
    return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}`, calls };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

describe("factory E2E prerequisites", () => {
  it("builds a fresh server and prepares Chromium before running the E2E suite", () => {
    const result = runGate();
    expect(result.status).toBe(0);
    expect(result.calls).toContain("build");
    expect(result.calls).toContain("exec playwright install --with-deps chromium");
    expect(result.calls).toContain("test:e2e");
  });

  it.each(["build", "browser"])("does not run E2E after a %s preparation failure", (failAt) => {
    const result = runGate({ failAt });
    expect(result.status).toBe(1);
    expect(result.calls).not.toContain("test:e2e");
  });

  it("supports the caller's explicit Chromium executable", () => {
    const result = runGate({ browser: "/custom/chromium" });
    expect(result.status).toBe(0);
    expect(result.calls).toContain("build");
    expect(result.calls).toContain("test:e2e");
    expect(result.calls).not.toContain("exec playwright install --with-deps chromium");
  });

  it("approves an over-cap Change as-is instead of stopping at scope", () => {
    const result = runGate({ lines: 999 });
    expect(result.status).toBe(0);
    expect(result.output).toContain("approved as-is over cap");
    expect(result.calls).toContain("test:e2e");
  });

  it("keeps non-page changes outside the E2E lane", () => {
    const result = runGate({ changed: "src/lib/example.ts" });
    expect(result.status).toBe(0);
    expect(result.calls).not.toContain("build");
    expect(result.calls).not.toContain("exec playwright install --with-deps chromium");
    expect(result.calls).not.toContain("test:e2e");
  });

  it("fails loudly when the base ref cannot be diffed instead of exiting green", () => {
    const result = runGate({ tracked: false, baseMissing: true });
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("does not resolve");
    expect(result.calls).not.toContain("lint");
  });

  it("runs the gates for an untracked-only change instead of exiting green", () => {
    // Factory agents run Gate 1 before `git add`: a brand-new file is
    // untracked, and git diff alone sees no change at all.
    const result = runGate({ tracked: false, untracked: "src/lib/new-file.ts" });
    expect(result.status).toBe(0);
    expect(result.calls).toContain("lint");
    expect(result.calls).toContain("typecheck");
  });
});
