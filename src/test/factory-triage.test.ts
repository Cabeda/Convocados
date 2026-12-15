import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

describe("backlog triage publisher", () => {
  it("offers under the trimmed custom ready label and skips an already-offered issue", () => {
    const dir = mkdtempSync(join(tmpdir(), "factory-triage-"));
    const log = join(dir, "gh.log");
    try {
      writeFileSync(join(dir, "gh"), [
        "#!/usr/bin/env bash",
        'printf "%s\\n" "$*" >> "$CALLS"',
        'case "$*" in',
        '  *"--method POST"*) exit 0 ;;',
        '  *"/comments?per_page="*) printf "%s" "$COMMENTS" ;;',
        '  *) printf "%s" "$ISSUES" ;;',
        "esac",
      ].join("\n"), { mode: 0o755 });
      chmodSync(join(dir, "gh"), 0o755);
      const run = (issues: object, readyLabel = " custom-ready ", blockedLabel = "") => {
        writeFileSync(log, "");
        const result = spawnSync(process.execPath, [join(repoRoot, "scripts/factory/triage.ts")], {
          cwd: repoRoot,
          encoding: "utf8",
          env: {
            ...process.env, PATH: `${dir}:${process.env.PATH}`, CALLS: log,
            GITHUB_REPOSITORY: "Cabeda/Convocados",
            // Padded on purpose: triage must resolve through readyLabel()
            // (trim-then-default); an env-or-default revert posts the padded
            // name and fails to skip an already custom-ready issue.
            FACTORY_READY_LABEL: readyLabel,
            FACTORY_BLOCKED_LABEL: blockedLabel,
            ISSUES: JSON.stringify(issues),
            COMMENTS: JSON.stringify([{ user: { login: "Cabeda" }, body: "<!-- factory:triage:ready -->" }]),
          },
        });
        return { result, calls: readFileSync(log, "utf8") };
      };

      const offered = run([{ number: 88, labels: [] }]);
      expect(offered.result.status).toBe(0);
      expect(offered.calls).toContain("labels[]=custom-ready");
      expect(offered.calls).not.toContain("labels[]= custom-ready ");

      const skipped = run([{ number: 88, labels: [{ name: "custom-ready" }] }]);
      expect(skipped.result.status).toBe(0);
      expect(skipped.calls).not.toContain("/comments?per_page=");
      expect(skipped.calls).not.toContain("POST");

      // Whitespace-only: readyLabel() falls back to the default instead of
      // resolving to "" (which would offer under an empty label and never
      // skip an already ready-for-agent issue).
      const whitespaceOffered = run([{ number: 88, labels: [] }], "   ");
      expect(whitespaceOffered.result.status).toBe(0);
      expect(whitespaceOffered.calls).toContain("labels[]=ready-for-agent");
      const whitespaceSkipped = run([{ number: 88, labels: [{ name: "ready-for-agent" }] }], "   ");
      expect(whitespaceSkipped.result.status).toBe(0);
      expect(whitespaceSkipped.calls).not.toContain("/comments?per_page=");
      expect(whitespaceSkipped.calls).not.toContain("POST");

      // Blocked label resolves through blockedLabel(): padded custom holds,
      // whitespace-only falls back to the default hold.
      const paddedBlocked = run([{ number: 88, labels: [{ name: "custom:blocked" }] }], " custom-ready ", " custom:blocked ");
      expect(paddedBlocked.result.status).toBe(0);
      expect(paddedBlocked.calls).not.toContain("/comments?per_page=");
      expect(paddedBlocked.calls).not.toContain("POST");
      const whitespaceBlocked = run([{ number: 88, labels: [{ name: "factory:blocked" }] }], " custom-ready ", "   ");
      expect(whitespaceBlocked.result.status).toBe(0);
      expect(whitespaceBlocked.calls).not.toContain("/comments?per_page=");
      expect(whitespaceBlocked.calls).not.toContain("POST");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
