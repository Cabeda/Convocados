import { readFileSync } from "node:fs";
import { parse } from "yaml";
import {
  HARNESSES,
  PROVIDERS,
  type AgentSpec,
  type ConfigIssue,
  type GateCondition,
  type GateStep,
  type PipelineConfig,
} from "./types.ts";

/** Every problem found while loading a config, so one run reports them all. */
export class ConfigError extends Error {
  readonly issues: ConfigIssue[];
  constructor(issues: ConfigIssue[]) {
    super(issues.map((i) => `${i.path}: ${i.message}`).join("\n"));
    this.name = "ConfigError";
    this.issues = issues;
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const at = (path: string, key: string): string => (path ? `${path}.${key}` : key);

class Collector {
  readonly issues: ConfigIssue[] = [];
  add(path: string, message: string): void {
    this.issues.push({ path, message });
  }
  string(obj: Obj, key: string, path: string, fallback?: string): string {
    const value = obj[key];
    if (typeof value === "string" && value.trim() !== "") return value;
    if (fallback !== undefined && value === undefined) return fallback;
    this.add(at(path, key), "required non-empty string");
    return fallback ?? "";
  }
  int(obj: Obj, key: string, path: string, fallback: number, min = 1): number {
    const value = obj[key];
    if (value === undefined) return fallback;
    if (typeof value === "number" && Number.isInteger(value) && value >= min) return value;
    this.add(at(path, key), `expected an integer >= ${min}`);
    return fallback;
  }
  bool(obj: Obj, key: string, path: string, fallback: boolean): boolean {
    const value = obj[key];
    if (value === undefined) return fallback;
    if (typeof value === "boolean") return value;
    // `no`, `off` and a quoted "false" are strings: treating them as truthy
    // would silently invert a setting the author disabled.
    this.add(at(path, key), "expected true or false (a quoted or YAML-1.1 value is a string)");
    return fallback;
  }
  object(obj: Obj, key: string, path: string): Obj {
    const value = obj[key];
    if (isObj(value)) return value;
    this.add(at(path, key), "required object");
    return {};
  }
}

function oneOf<T extends string>(value: string, allowed: readonly T[], path: string, c: Collector): T {
  if ((allowed as readonly string[]).includes(value)) return value as T;
  // An empty value already produced "required non-empty string" at this path.
  if (value !== "") c.add(path, `unknown value "${value}" (allowed: ${allowed.join(", ")})`);
  return allowed[0];
}

function condition(raw: unknown, path: string, c: Collector): GateCondition {
  if (raw === undefined || raw === "always") return { kind: "always" };
  if (typeof raw === "string" && raw.startsWith("diff:")) {
    const pattern = raw.slice(5);
    if (!pattern) {
      c.add(path, 'expected a regex after "diff:"');
      return { kind: "always" };
    }
    try {
      new RegExp(pattern);
      return { kind: "diff", pattern };
    } catch {
      c.add(path, `invalid regex in "${raw}"`);
      return { kind: "always" };
    }
  }
  if (typeof raw === "string" && raw.startsWith("dir:")) {
    const prefix = raw.slice(4);
    if (!prefix) {
      c.add(path, 'expected a path prefix after "dir:"');
      return { kind: "always" };
    }
    return { kind: "dir", prefix };
  }
  c.add(path, `unknown condition ${JSON.stringify(raw)} (allowed: "always", "diff:<regex>", "dir:<prefix>")`);
  return { kind: "always" };
}

function agent(raw: Obj, path: string, c: Collector): AgentSpec {
  closed(raw, ["harness", "harnessCommand", "provider", "model", "apiKeySecret", "maxSteps"], path, c);
  const harness = oneOf(c.string(raw, "harness", path), HARNESSES, at(path, "harness"), c);
  const spec: AgentSpec = {
    harness,
    provider: oneOf(c.string(raw, "provider", path), PROVIDERS, at(path, "provider"), c),
    model: c.string(raw, "model", path),
    apiKeySecret: c.string(raw, "apiKeySecret", path),
    maxSteps: c.int(raw, "maxSteps", path, 60),
  };
  if (raw.harnessCommand !== undefined) spec.harnessCommand = c.string(raw, "harnessCommand", path);
  if (harness === "custom" && !spec.harnessCommand) {
    c.add(at(path, "harnessCommand"), 'required when harness is "custom"');
  }
  return spec;
}

function gateSteps(raw: unknown, path: string, c: Collector): GateStep[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    c.add(path, "at least one gate is required");
    return [];
  }
  const seen = new Set<string>();
  return raw.map((entry, index) => {
    const here = `${path}[${index}]`;
    if (!isObj(entry)) {
      c.add(here, "expected an object with name and run");
      return { name: "", run: "", when: { kind: "always" } };
    }
    closed(entry, ["name", "run", "when"], here, c);
    const name = c.string(entry, "name", here);
    if (seen.has(name)) c.add(at(here, "name"), `duplicate gate name "${name}"`);
    seen.add(name);
    return { name, run: c.string(entry, "run", here), when: condition(entry.when, at(here, "when"), c) };
  });
}

/**
 * Parse and validate one config. Pure over text so a test never touches the
 * filesystem, and every problem is reported in one pass.
 */
export function loadConfig(text: string): PipelineConfig {
  const c = new Collector();
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ConfigError([{ path: "<yaml>", message: detail }]);
  }
  if (!isObj(raw)) throw new ConfigError([{ path: "<root>", message: "expected a YAML mapping" }]);

  closed(raw, ["version", "goal", "agents", "vcs", "pipeline", "review", "issues"], "", c);
  if (raw.version !== 1) c.add("version", "expected 1");
  const goal = c.string(raw, "goal", "");

  const agentsRaw = c.object(raw, "agents", "");
  closed(agentsRaw, ["implementer", "reviewer"], "agents", c);
  const agents = {
    implementer: agent(c.object(agentsRaw, "implementer", "agents"), "agents.implementer", c),
    reviewer: agent(c.object(agentsRaw, "reviewer", "agents"), "agents.reviewer", c),
  };

  const vcsRaw = c.object(raw, "vcs", "");
  closed(vcsRaw, ["host", "repo", "actors"], "vcs", c);
  const host = oneOf(c.string(vcsRaw, "host", "vcs"), ["github"] as const, "vcs.host", c);
  const repo = c.string(vcsRaw, "repo", "vcs");
  if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) c.add("vcs.repo", 'expected "owner/name"');

  const actorsRaw = c.object(vcsRaw, "actors", "vcs");
  closed(actorsRaw, ["implementer", "reviewer"], "vcs.actors", c);
  const actor = (key: "implementer" | "reviewer") => {
    const path = `vcs.actors.${key}`;
    const o = c.object(actorsRaw, key, "vcs.actors");
    closed(o, ["appIdSecret", "appKeySecret"], path, c);
    return {
      appIdSecret: c.string(o, "appIdSecret", path),
      appKeySecret: c.string(o, "appKeySecret", path),
    };
  };
  const implementer = actor("implementer");
  const actors = { implementer, reviewer: actorsRaw.reviewer === undefined ? { ...implementer } : actor("reviewer") };

  const pipelineRaw = c.object(raw, "pipeline", "");
  closed(pipelineRaw, ["branchPrefix", "scope", "admission", "rebase", "reconcile", "gatedPaths", "gates"], "pipeline", c);

  // Everything is validated before the throw below: a field read inside the
  // returned object would append its issue after the check and be discarded.
  const branchPrefix = c.string(pipelineRaw, "branchPrefix", "pipeline", "feat/agent-");
  const scopeRaw = optionalObject(pipelineRaw, "scope", "pipeline", c);
  closed(scopeRaw, ["maxLines", "maxFiles"], "pipeline.scope", c);
  const scope = {
    maxLines: c.int(scopeRaw, "maxLines", "pipeline.scope", 400),
    maxFiles: c.int(scopeRaw, "maxFiles", "pipeline.scope", 20),
  };
  const admissionRaw = optionalObject(pipelineRaw, "admission", "pipeline", c);
  closed(admissionRaw, ["maxActive", "activeHours"], "pipeline.admission", c);
  const admission = {
    maxActive: c.int(admissionRaw, "maxActive", "pipeline.admission", 4),
    activeHours: c.int(admissionRaw, "activeHours", "pipeline.admission", 2),
  };
  const reconcileRaw = optionalObject(pipelineRaw, "reconcile", "pipeline", c);
  closed(reconcileRaw, ["closeStaleSweeperIssues"], "pipeline.reconcile", c);
  const closeStaleSweeperIssues = c.bool(reconcileRaw, "closeStaleSweeperIssues", "pipeline.reconcile", true);
  const rebase = oneOf(
    c.string(pipelineRaw, "rebase", "pipeline", "auto"),
    ["auto", "off"] as const,
    "pipeline.rebase",
    c,
  );
  const gates = gateSteps(pipelineRaw.gates, "pipeline.gates", c);
  const gatedPaths = pathList(pipelineRaw.gatedPaths, "pipeline.gatedPaths", c);

  const reviewRaw = c.object(raw, "review", "");
  closed(reviewRaw, ["maxRounds", "requireBodyMatchesDiff", "approveAs", "submit", "onExhausted"], "review", c);
  const maxRounds = c.int(reviewRaw, "maxRounds", "review", 3);
  const requireBodyMatchesDiff = c.bool(reviewRaw, "requireBodyMatchesDiff", "review", true);
  if (maxRounds > 10) c.add("review.maxRounds", "expected <= 10");
  const submit = oneOf(c.string(reviewRaw, "submit", "review", "review"), ["review", "comment"] as const, "review.submit", c);
  if (submit === "review" && (actors.implementer.appIdSecret === actors.reviewer.appIdSecret ||
    actors.implementer.appKeySecret === actors.reviewer.appKeySecret)) {
    c.add("vcs.actors.reviewer.appIdSecret", "native review approval needs a different GitHub App; a shared App requires review.submit: comment and a trusted required review check");
  }
  const onExhausted = oneOf(
    c.string(reviewRaw, "onExhausted", "review", "needs-human"),
    ["needs-human", "stop"] as const,
    "review.onExhausted",
    c,
  );
  oneOf(c.string(reviewRaw, "approveAs", "review", "reviewer"), ["reviewer"] as const, "review.approveAs", c);

  const issuesRaw = c.object(raw, "issues", "");
  closed(issuesRaw, ["tracker", "labels"], "issues", c);
  const tracker = oneOf(c.string(issuesRaw, "tracker", "issues"), ["github"] as const, "issues.tracker", c);
  const labelsRaw = c.object(issuesRaw, "labels", "issues");
  closed(labelsRaw, ["ready", "blocked", "inReview"], "issues.labels", c);
  const labels = {
    ready: c.string(labelsRaw, "ready", "issues.labels"),
    blocked: c.string(labelsRaw, "blocked", "issues.labels"),
    inReview: c.string(labelsRaw, "inReview", "issues.labels"),
  };
  const labelValues = Object.values(labels).filter(Boolean);
  if (new Set(labelValues).size !== labelValues.length) c.add("issues.labels", "labels must be distinct");

  if (c.issues.length > 0) throw new ConfigError(c.issues);

  return {
    version: 1,
    goal,
    agents,
    vcs: { host, repo, actors },
    pipeline: {
      branchPrefix,
      scope,
      admission,
      rebase,
      reconcile: { closeStaleSweeperIssues },
      gatedPaths,
      gates,
    },
    review: {
      maxRounds,
      requireBodyMatchesDiff,
      approveAs: "reviewer",
      submit,
      onExhausted,
    },
    issues: { tracker, labels },
  };
}

/** Reject keys the schema does not define, so a typo cannot silently default. */
function closed(obj: Obj, allowed: readonly string[], path: string, c: Collector): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) c.add(at(path, key), "unknown key");
  }
}

function optionalObject(obj: Obj, key: string, path: string, c: Collector): Obj {
  const value = obj[key];
  if (value === undefined) return {};
  if (isObj(value)) return value;
  c.add(at(path, key), "expected an object");
  return {};
}

/**
 * A list of paths. A single string is a natural YAML slip that would silently
 * empty the human gate, so it is an error instead of a quiet `[]`.
 */
function pathList(raw: unknown, path: string, c: Collector): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    c.add(path, "expected a list of paths (a single string would silently disable the human gate)");
    return [];
  }
  const out: string[] = [];
  raw.forEach((entry, index) => {
    if (typeof entry === "string" && entry !== "") out.push(entry);
    else c.add(`${path}[${index}]`, "expected a non-empty string");
  });
  return out;
}

/** Read and validate a file. */
export function readConfig(path: string): PipelineConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new ConfigError([{ path, message: "cannot read the file" }]);
  }
  return loadConfig(text);
}
