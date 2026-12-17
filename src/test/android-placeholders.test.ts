/**
 * Execute the shared placeholder writer in a disposable checkout and verify
 * that the Android CI jobs request the same files they wrote before.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const scriptPath = path.resolve("scripts/ci/android-placeholders.sh");
const googleServices = `{
  "project_info": { "project_number": "000000000000", "project_id": "placeholder", "storage_bucket": "placeholder.appspot.com" },
  "client": [{ "client_info": { "mobilesdk_app_id": "1:000000000000:android:0000000000000000", "android_client_info": { "package_name": "com.cabeda.Convocados" } }, "api_key": [{ "current_key": "placeholder" }] }],
  "configuration_version": "1"
}
`;
const localProperties = "GOOGLE_SERVER_CLIENT_ID=placeholder.apps.googleusercontent.com\n";

interface Step { name?: string; run?: string; uses?: string; if?: string }
interface Job { steps?: Step[] }
type Workflow = { jobs: Record<string, Job> };

function fixture(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "android-placeholders-"));
  mkdirSync(path.join(dir, "scripts", "ci"), { recursive: true });
  cpSync(scriptPath, path.join(dir, "scripts", "ci", "android-placeholders.sh"));
  return dir;
}

/** Always call from a foreign cwd: the script must resolve android-app from itself. */
function run(dir: string, ...args: string[]): number {
  const cwd = mkdtempSync(path.join(tmpdir(), "android-placeholders-cwd-"));
  try {
    execFileSync("sh", [path.join(dir, "scripts", "ci", "android-placeholders.sh"), ...args], { cwd, stdio: "pipe" });
    return 0;
  } catch (err) {
    return (err as { status?: number }).status ?? -1;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

function callsToScript(doc: Workflow): Array<{ job: string; step: Step }> {
  const calls: Array<{ job: string; step: Step }> = [];
  for (const [job, def] of Object.entries(doc.jobs)) {
    for (const step of def.steps ?? []) {
      if (step.run?.includes("scripts/ci/android-placeholders.sh")) calls.push({ job, step });
    }
  }
  return calls;
}

describe("shared Android placeholder script", () => {
  it("creates both files byte-identically on a fresh checkout (empty state)", () => {
    const dir = fixture();
    try {
      expect(run(dir)).toBe(0);
      expect(readFileSync(path.join(dir, "android-app/app/google-services.json"), "utf8")).toBe(googleServices);
      expect(readFileSync(path.join(dir, "android-app/local.properties"), "utf8")).toBe(localProperties);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("overwrites stale real-looking files instead of preserving them", () => {
    const dir = fixture();
    try {
      const app = path.join(dir, "android-app/app");
      mkdirSync(app, { recursive: true });
      writeFileSync(path.join(app, "google-services.json"), '{ "project_info": { "project_id": "REAL" } }\n');
      writeFileSync(path.join(dir, "android-app/local.properties"), "GOOGLE_SERVER_CLIENT_ID=real.apps.googleusercontent.com\n");
      expect(run(dir)).toBe(0);
      expect(readFileSync(path.join(app, "google-services.json"), "utf8")).toBe(googleServices);
      expect(readFileSync(path.join(dir, "android-app/local.properties"), "utf8")).toBe(localProperties);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.each([
    ["google-services", "app/google-services.json", "local.properties"],
    ["local-properties", "local.properties", "app/google-services.json"],
  ])("mode %s writes only its own file", (mode, written, untouched) => {
    const dir = fixture();
    try {
      expect(run(dir, mode)).toBe(0);
      expect(existsSync(path.join(dir, "android-app", written))).toBe(true);
      expect(existsSync(path.join(dir, "android-app", untouched))).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("rejects an unknown mode with exit 2 before writing anything", () => {
    const dir = fixture();
    try {
      expect(run(dir, "bogus")).toBe(2);
      expect(existsSync(path.join(dir, "android-app"))).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("keeps the CI Android placeholder legs on the same script with their original file sets", () => {
    const testYml = parse(readFileSync(".github/workflows/test.yml", "utf8")) as Workflow;
    const testCalls = callsToScript(testYml);
    expect(testCalls.map(c => c.step.run).sort()).toEqual([
      "sh scripts/ci/android-placeholders.sh google-services",
      "sh scripts/ci/android-placeholders.sh local-properties",
    ]);
  });
});
