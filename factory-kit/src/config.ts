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
    try {
      new RegExp(pattern);
      return { kind: "diff", pattern };
    } catch {
      c.add(path, `invalid regex in "${raw}"`);
      return { kind: "always" };
    }
  }
  if (typeof raw === "string" && raw.startsWith("dir:")) {
    return { kind: "dir", prefix: raw.slice(4) };
  }
  c.add(path, `unknown condition ${JSON.stringify(raw)} (allowed: "always", "diff:<regex>", "dir:<prefix>")`);
  return { kind: "always" };
}

function agent(raw: Obj, path: string, c: Collector): AgentSpec {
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

  if (raw.version !== 1) c.add("version", "expected 1");
  const goal = c.string(raw, "goal", "");

  const agentsRaw = c.object(raw, "agents", "");
  const agents = {
    implementer: agent(c.object(agentsRaw, "implementer", "agents"), "agents.implementer", c),
    reviewer: agent(c.object(agentsRaw, "reviewer", "agents"), "agents.reviewer", c),
  };

  const vcsRaw = c.object(raw, "vcs", "");
  const host = oneOf(c.string(vcsRaw, "host", "vcs"), ["github"] as const, "vcs.host", c);
  const repo = c.string(vcsRaw, "repo", "vcs");
  if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) c.add("vcs.repo", 'expected "owner/name"');

  const actorsRaw = c.object(vcsRaw, "actors", "vcs");
  const actor = (key: "implementer" | "reviewer") => {
    const path = `vcs.actors.${key}`;
    const o = c.object(actorsRaw, key, "vcs.actors");
    return {
      appIdSecret: c.string(o, "appIdSecret", path),
      appKeySecret: c.string(o, "appKeySecret", path),
    };
  };
  const actors = { implementer: actor("implementer"), reviewer: actor("reviewer") };
  if (actors.implementer.appIdSecret && actors.implementer.appIdSecret === actors.reviewer.appIdSecret) {
    c.add(
      "vcs.actors.reviewer.appIdSecret",
      "the reviewer must be a different GitHub App from the implementer: GitHub refuses an approval from the pull request's author",
    );
  }

  const pipelineRaw = c.object(raw, "pipeline", "");
  const scopeRaw = isObj(pipelineRaw.scope) ? pipelineRaw.scope : {};
  const gates = gateSteps(pipelineRaw.gates, "pipeline.gates", c);
  const admissionRaw = isObj(pipelineRaw.admission) ? pipelineRaw.admission : {};
  const reconcileRaw = isObj(pipelineRaw.reconcile) ? pipelineRaw.reconcile : {};
  const gatedPaths = Array.isArray(pipelineRaw.gatedPaths)
    ? pipelineRaw.gatedPaths.filter((p): p is string => typeof p === "string" && p !== "")
    : [];

  const reviewRaw = isObj(raw.review) ? raw.review : {};
  const maxRounds = c.int(reviewRaw, "maxRounds", "review", 3);
  if (maxRounds > 10) c.add("review.maxRounds", "expected <= 10");

  const issuesRaw = c.object(raw, "issues", "");
  const labelsRaw = isObj(issuesRaw.labels) ? issuesRaw.labels : {};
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
      branchPrefix: c.string(pipelineRaw, "branchPrefix", "pipeline", "feat/agent-"),
      scope: {
        maxLines: c.int(scopeRaw, "maxLines", "pipeline.scope", 400),
        maxFiles: c.int(scopeRaw, "maxFiles", "pipeline.scope", 20),
      },
      admission: {
        maxActive: c.int(admissionRaw, "maxActive", "pipeline.admission", 4),
        activeHours: c.int(admissionRaw, "activeHours", "pipeline.admission", 2),
      },
      rebase: pipelineRaw.rebase === "off" ? "off" : "auto",
      reconcile: {
        closeStaleSweeperIssues: reconcileRaw.closeStaleSweeperIssues !== false,
      },
      gatedPaths,
      gates,
    },
    review: {
      maxRounds,
      requireBodyMatchesDiff: reviewRaw.requireBodyMatchesDiff !== false,
      approveAs: "reviewer",
      submit: reviewRaw.submit === "comment" ? "comment" : "review",
      onExhausted: reviewRaw.onExhausted === "stop" ? "stop" : "needs-human",
    },
    issues: {
      tracker: oneOf(c.string(issuesRaw, "tracker", "issues"), ["github"] as const, "issues.tracker", c),
      labels,
    },
  };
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
