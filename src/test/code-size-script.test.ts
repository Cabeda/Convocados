import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const projectRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
// A push hook runs this suite with GIT_DIR set; without scrubbing, the
// fixture's git commands would operate on the host repository instead of
// the temp one (observed in the pre-push hook, 2026-12-10).
const scrubbedEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));

/**
 * The code-size scoreboard must not be movable by changing what is counted
 * (Core Principle 6): binary files have no lines anyone wrote, generated
 * trees are not source, and the buckets must sum to the total. Fixture:
 * every excluded category sits next to counted code, so a filter regression
 * moves a bucket this test reads.
 */
function runFixture(): Record<string, number> {
  const dir = mkdtempSync(join(tmpdir(), "code-size-"));
  const put = (path: string, content: string | Buffer) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  mkdirSync(join(dir, "scripts"), { recursive: true });
  copyFileSync(resolve(projectRoot, "scripts/code-size.sh"), join(dir, "scripts/code-size.sh"));
  put("src/a.ts", "one\ntwo\nthree\n");
  put("src/test/a.test.ts", "test\n");
  put("prisma/schema.prisma", "model X {}\n");
  put("prisma/migrations/001_init/migration.sql", "select 1;\n");
  put("android-app/app/src/test/MainTest.kt", "class MainTest\n");
  put("src/b.md", "prose\n".repeat(5));
  put("pnpm-lock.yaml", "lock\n".repeat(9));
  put("src/generated/g.ts", "generated\n".repeat(4));
  put(".astro/content.d.ts", "astro\n".repeat(6));
  put("android-app/Main.kt", "class Main\n// done\n");
  // A jar is a zip: its 0x0A bytes are not lines. The baseline-profile
  // manifest is binary XML. Both must contribute zero.
  put("android-app/gradle/wrapper/gradle-wrapper.jar", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x0a, 0x00, 0x0a, 0x0a]));
  put("android-app/base/manifest/AndroidManifest.xml", Buffer.from([0x03, 0x00, 0x08, 0x00, 0x0a, 0x00]));
  execFileSync("git", ["init", "-q"], { cwd: dir, env: scrubbedEnv() });
  execFileSync("git", ["add", "-A"], { cwd: dir, env: scrubbedEnv() });
  const out = execFileSync("bash", ["scripts/code-size.sh", "--json"], { cwd: dir, encoding: "utf8", env: scrubbedEnv() });
  return JSON.parse(out) as Record<string, number>;
}

describe("scripts/code-size.sh", () => {
  // Spawns git + bash subprocesses; under full-suite parallel load the
  // default timeout can flake (observed in the pre-push hook, 2026-12-10).
  it("counts only hand-written text code, in buckets that sum to the total", { timeout: 30_000 }, () => {
    const size = runFixture();
    expect(size.web_source).toBe(3);
    expect(size.web_tests).toBe(1);
    expect(size.android_source).toBe(2);
    expect(size.android_tests).toBe(1);
    // Not in any bucket: .astro output would land in `other`.
    expect(size.other).toBe(0);
    const bucketed = size.web_source + size.web_tests + size.android_source + size.android_tests +
      size.schema + size.migrations + size.scripts;
    expect(bucketed).toBe(size.total);
  });
});
