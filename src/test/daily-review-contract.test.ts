import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { fileFinding, validateFinding } from "../../scripts/daily-review/file-issue.mjs";
import { decideAdmission, type IssueRef } from "../../scripts/factory/admission.ts";

const skill = readFileSync(".opencode/skills/daily-review/SKILL.md", "utf8");
const example = () => JSON.parse(skill.match(/```json\n([\s\S]*?)\n```/)![1]).findings[0];

function publish(finding: ReturnType<typeof example>) {
  const issues: Array<{ number: number; state: string; body: string; labels: string[] }> = [];
  const run = vi.fn((_command: string, args: string[]) => {
    if (args[1] === "list") return JSON.stringify(issues);
    if (args[1] !== "create") throw new Error(`Unexpected operation: ${args.slice(0, 2)}`);
    issues.push({ number: 77, state: "OPEN", body: args[args.indexOf("--body") + 1],
      labels: args.flatMap((arg, index) => arg === "--label" ? [args[index + 1]] : []) });
    return "https://github.com/Cabeda/Convocados/issues/77";
  });
  const options = { run, date: "2026-12-05", state: { filed: [] } };
  const result = fileFinding(finding, options);
  return { issues, run, options, result };
}

describe("documented daily finding to ready queue", () => {
  it("publishes the documented evidence, deduplicates it and admits it until a Change exists", () => {
    const finding = example();
    expect(validateFinding(finding)).toEqual({ ok: true, errors: [] });
    expect(finding.autonomy).toMatchObject({ door: "two-way", effects: "none", decisions: [] });
    const published = publish(finding);
    expect(published.result.status).toBe("filed");
    expect(published.issues[0].labels).toEqual(["factory:explored", "ready-for-agent"]);
    const issues: IssueRef[] = published.issues.filter(issue => issue.labels.includes("ready-for-agent"))
      .map(issue => ({ ...issue, createdAt: "2026-12-05T07:20:00Z" }));
    const input = { candidate: 77, issues, openChanges: [], maxInFlight: 4, activeHours: 2,
      now: "2026-12-05T07:21:00Z" };
    expect(decideAdmission(input).run).toBe(true);
    expect(fileFinding(finding, published.options).status).toBe("duplicate");
    expect(published.run.mock.calls.filter(([, args]) => args[1] === "create")).toHaveLength(1);
    expect(decideAdmission({ ...input, openChanges: [{ number: 88, headRefName: "factory/77-fix",
      labels: [], isDraft: false, updatedAt: input.now }] })).toEqual({
      run: false, reason: "already has Change #88",
    });
  });

  it.each([
    ["missing reversibility", { autonomy: undefined }],
    ["missing rollback", { autonomy: { door: "two-way", rollback: "", effects: "none", decisions: [] } }],
    ["one-way", { autonomy: { door: "one-way", rollback: "Needs a data restore", effects: "stored data", decisions: [] } }],
    ["owner decision", { autonomy: { door: "two-way", rollback: "Revert the PR", effects: "none", decisions: ["Choose the behavior"] } }],
    ["protected path", { files: ["prisma/schema.prisma"] }],
    ["missing reproduction", { role: "architecture", fingerprint: "architecture:src/lib/calendar.ts:example", repro: [] }],
  ])("files %s evidence without queuing it", (_reason, change) => {
    const published = publish({ ...example(), ...change });
    expect(published.result.status).toBe("filed");
    expect(published.issues[0].labels).toEqual(["factory:explored"]);
  });
});
