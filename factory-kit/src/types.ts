/**
 * The config contract for the agentic pipeline.
 *
 * Terms follow software engineering, not the factory's house vocabulary:
 * a pull request, a review round, a retry, a quality gate, an actor.
 */

/** A model provider the kit can talk to. `local` means an OpenAI-compatible endpoint. */
export const PROVIDERS = ["anthropic", "openai", "google", "openrouter", "local"] as const;
export type Provider = (typeof PROVIDERS)[number];

/** The CLI that runs the agent. `custom` means an executable named in `harnessCommand`. */
export const HARNESSES = ["opencode", "claude-code", "codex", "custom"] as const;
export type Harness = (typeof HARNESSES)[number];

export interface AgentSpec {
  harness: Harness;
  /** Only meaningful with `harness: custom`; the executable to run. */
  harnessCommand?: string;
  provider: Provider;
  model: string;
  /** Name of the env var (or Actions secret) holding the API key. */
  apiKeySecret: string;
  /** Iteration cap inside one run. */
  maxSteps: number;
}

/**
 * One identity that acts on the pull request. GitHub refuses an approval from
 * the pull request's author, so `implementer` and `reviewer` must be different
 * Apps — that is why actors are modelled separately from the repo.
 */
export interface ActorSpec {
  appIdSecret: string;
  appKeySecret: string;
}

export interface ActorsSpec {
  implementer: ActorSpec;
  reviewer: ActorSpec;
}

export interface VcsSpec {
  host: "github";
  /** owner/name */
  repo: string;
  actors: ActorsSpec;
}

/** `always`, `diff:<regex>` (matches any changed path) or `dir:<prefix>`. */
export type GateCondition =
  | { kind: "always" }
  | { kind: "diff"; pattern: string }
  | { kind: "dir"; prefix: string };

export interface GateStep {
  name: string;
  run: string;
  when: GateCondition;
}

export interface AdmissionSpec {
  /** Changes that may be actively worked at once. */
  maxActive: number;
  /** A Change untouched for longer is stuck and stops counting. */
  activeHours: number;
}

export interface ReconcileSpec {
  /** Close a sweeper evidence Issue once its pull request has resolved. */
  closeStaleSweeperIssues: boolean;
}

export interface PipelineSpec {
  branchPrefix: string;
  scope: { maxLines: number; maxFiles: number };
  admission: AdmissionSpec;
  rebase: "auto" | "off";
  reconcile: ReconcileSpec;
  /** Paths that always need a human, never auto-merged. */
  gatedPaths: string[];
  gates: GateStep[];
}

export interface ReviewSpec {
  maxRounds: number;
  requireBodyMatchesDiff: boolean;
  approveAs: "reviewer";
  /** Submit the verdict as a GitHub review, not a comment. */
  submit: "review" | "comment";
  /** What a Change becomes when every round is spent. */
  onExhausted: "needs-human" | "stop";
}

export interface IssuesSpec {
  tracker: "github";
  labels: { ready: string; blocked: string; inReview: string };
}

export interface PipelineConfig {
  version: 1;
  /** Repo file describing the goal; the pipeline refuses without it. */
  goal: string;
  agents: { implementer: AgentSpec; reviewer: AgentSpec };
  vcs: VcsSpec;
  pipeline: PipelineSpec;
  review: ReviewSpec;
  issues: IssuesSpec;
}

export interface ConfigIssue {
  /** Dotted path into the config, e.g. `agents.reviewer.provider`. */
  path: string;
  message: string;
}
