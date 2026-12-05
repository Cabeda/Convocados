import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const policyPath = ".github/factory-actions-policy.json";
const scriptPath = "scripts/factory/actions-policy.mjs";
const desired = () => JSON.parse(readFileSync(policyPath, "utf8"));
function fixture(existing?: object, transform = (value: ReturnType<typeof desired>) => value) {
  const dir = mkdtempSync(join(tmpdir(), "factory-policy-"));
  for (const path of ["bin", ".github", "scripts/factory"]) mkdirSync(join(dir, path), { recursive: true });
  writeFileSync(join(dir, scriptPath), readFileSync(scriptPath));
  writeFileSync(join(dir, policyPath), JSON.stringify(transform(desired())));
  const statePath = join(dir, "state.json"), callsPath = join(dir, "calls");
  writeFileSync(statePath, JSON.stringify(existing ?? null));
  writeFileSync(join(dir, "bin/gh"), `#!/usr/bin/env node
const fs = require('node:fs'), args = process.argv.slice(2);
fs.appendFileSync(process.env.CALLS, JSON.stringify(args) + '\\n');
let policy = JSON.parse(fs.readFileSync(process.env.STATE, 'utf8'));
const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET';
const endpoint = args.find(arg => arg.startsWith('repos/'));
if (method !== 'GET') {
  policy = { ...JSON.parse(fs.readFileSync(0, 'utf8')), id: 42, source_type: 'Repository' };
  fs.writeFileSync(process.env.STATE, JSON.stringify(policy));
}
const result = method === 'GET' && endpoint.endsWith('/policies') ? { policies: policy ? [policy] : [] } : policy;
console.log(JSON.stringify(args.includes('--slurp') ? [result] : result));
`, { mode: 0o700 });
  return {
    run: (...args: string[]) => spawnSync(process.execPath, [join(dir, scriptPath), ...args], { cwd: dir, encoding: "utf8",
      env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, STATE: statePath, CALLS: callsPath, GITHUB_REPOSITORY: "Cabeda/Convocados" } }),
    calls: () => existsSync(callsPath)
      ? readFileSync(callsPath, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]) : [],
    state: () => JSON.parse(readFileSync(statePath, "utf8")),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("scoped privileged event setup", () => {
  it("targets only the audited workflows and retains their declared events", () => {
    const policy = desired();
    expect(policy.conditions.workflow_path).toEqual({ include: [".github/workflows/cla.yml", ".github/workflows/factory-decisions.yml"], exclude: [] });
    expect(policy.enforcement).toBe("active");
    expect(policy.rules).toHaveLength(1);
    expect(policy.rules[0].type).toBe("restrict_action_events");
    const events = new Set<string>();
    for (const file of policy.conditions.workflow_path.include) {
      const workflow = parse(readFileSync(file, "utf8"));
      Object.keys(workflow.on).forEach(event => events.add(event));
      for (const job of Object.values(workflow.jobs) as Array<{ steps: Array<{ uses?: string; with?: Record<string, unknown> }> }>) {
        for (const step of job.steps.filter(item => item.uses?.startsWith("actions/checkout@"))) {
          expect(step.with?.ref).toBe("${{ github.event.repository.default_branch }}");
        }
      }
    }
    expect([...policy.rules[0].parameters.allowed_events].sort()).toEqual([...events].sort());
  });
  it("plans without writing, applies once, then remains unchanged", () => {
    const f = fixture();
    try {
      expect(f.run().status).toBe(0);
      expect(f.calls().every(args => !args.includes("--method"))).toBe(true);
      expect(f.state()).toBeNull();
      expect(f.run("--apply").status).toBe(0);
      expect(f.state()).toMatchObject(desired());
      expect(f.run("--apply").stdout).toContain('"action":"unchanged"');
      expect(f.calls().filter(args => args.includes("--method"))).toHaveLength(1);
    } finally { f.cleanup(); }
  });
  it("updates only the named repository policy and reads it back", () => {
    const f = fixture({ ...desired(), id: 42, source_type: "Repository", enforcement: "disabled" });
    try {
      expect(f.run("--apply").status).toBe(0);
      const writes = f.calls().filter(args => args.includes("--method"));
      expect(writes).toEqual([expect.arrayContaining(["PUT", "repos/Cabeda/Convocados/actions/policies/42", "--input", "-"])]);
      expect(f.state().enforcement).toBe("active");
      expect(f.calls().at(-1)).toContain("repos/Cabeda/Convocados/actions/policies/42");
    } finally { f.cleanup(); }
  });
  it("rejects wildcard workflow targeting before making API calls", () => {
    const f = fixture(undefined, policy => ({ ...policy, conditions: { workflow_path: { include: ["~ALL"], exclude: [] } } }));
    try {
      expect(f.run("--apply").status).not.toBe(0);
      expect(f.calls()).toEqual([]);
    } finally { f.cleanup(); }
  });
  it.each(["Organization", "extra-rule"])("does not replace inherited or separately hardened policy %s", variant => {
    const policy = desired();
    const f = fixture({ ...policy, id: 42, source_type: variant === "Organization" ? variant : "Repository",
      rules: variant === "extra-rule" ? [...policy.rules, { type: "restrict_actions_actors", parameters: { allowed_actors: [] } }] : policy.rules });
    try {
      expect(f.run("--apply").status).not.toBe(0);
      expect(f.calls().every(args => !args.includes("--method"))).toBe(true);
    } finally { f.cleanup(); }
  });
});
