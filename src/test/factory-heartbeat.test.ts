/**
 * The heartbeat must be harmless to fire twenty times an hour, and no workflow
 * may be able to start itself.
 *
 * GitHub fires this repository's crons about three times a day, so the janitor
 * also answers events (a CI run finished, an Issue was queued, a Change closed).
 * An event-driven trigger that dispatches workflows is one bad edge away from a
 * loop, so the safety here is checked, not argued: `wake.sh` is run against a
 * fake `gh`, and the dispatch graph of every workflow file is built and walked.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = path.resolve(__dirname, "../..");
const workflowsDir = path.join(root, ".github/workflows");
const WAKE = path.join(root, "scripts/factory/wake.sh");

type Job = {
  if?: string;
  needs?: string | string[];
  permissions?: Record<string, string>;
  steps?: Array<{ name?: string; uses?: string; run?: string; with?: Record<string, unknown> }>;
};
type Doc = { on?: Record<string, unknown>; jobs?: Record<string, Job> } & Record<string, unknown>;

const load = (file: string) => parse(readFileSync(path.join(workflowsDir, file), "utf8")) as Doc;
const squash = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const triggers = (doc: Doc) => Object.keys((doc.on ?? (doc as Record<string, unknown>)["true"]) as object);

let dir: string;
let log: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "factory-wake-"));
  log = path.join(dir, "gh.log");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/**
 * A `gh` that answers the three calls `wake.sh` makes and records every
 * dispatch. `waiting` is how many runs each workflow file already has queued.
 */
function run(opts: { queued?: number; readyJson?: string; claimedJson?: string; waiting?: Record<string, number>; paused?: boolean; failPrList?: boolean; maxInFlight?: number } = {}) {
  const bin = path.join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const waiting = opts.waiting ?? {};
  writeFileSync(
    path.join(bin, "gh"),
    [
      "#!/usr/bin/env bash",
      `echo "$*" >> "${log}"`,
      'case "$1 $2" in',
      `  "issue list") case "$*" in *ready-for-agent*) printf '%s' ${JSON.stringify(opts.readyJson ?? "[]")} ;; *) echo ${opts.queued ?? 0} ;; esac ;;`,
      `  "pr list") ${opts.failPrList ? 'echo "rate limited" >&2; exit 1' : `printf '%s' ${JSON.stringify(opts.claimedJson ?? "[]")}`} ;;`,
      '  "run list")',
      '    wf=""; while [ $# -gt 0 ]; do [ "$1" = "--workflow" ] && wf="$2"; shift; done',
      `    case "$wf" in ${Object.entries(waiting)
        .map(([file, n]) => `${file}) echo ${n} ;;`)
        .join(" ")} *) echo 0 ;; esac ;;`,
      "esac",
      "exit 0",
    ].join("\n"),
  );
  chmodSync(path.join(bin, "gh"), 0o755);
  const out = spawnSync("bash", [WAKE], {
    encoding: "utf8",
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      GITHUB_REPOSITORY: "Cabeda/Convocados",
      GITHUB_STEP_SUMMARY: path.join(dir, "summary.md"),
      ...(opts.paused ? { FACTORY_PAUSED: "true" } : {}),
      ...(opts.maxInFlight ? { FACTORY_MAX_IN_FLIGHT: String(opts.maxInFlight) } : {}),
    },
  });
  let calls: string[] = [];
  try {
    calls = readFileSync(log, "utf8").trim().split("\n");
  } catch {
    // no calls at all
  }
  const dispatched = calls
    .filter((c) => c.startsWith("workflow run "))
    .map((c) => c.split(" ")[2]);
  return { out, calls, dispatched };
}

describe("wake.sh: a heartbeat that fires twenty times an hour is harmless", () => {
  it("dispatches the reviewer, the loop, the merge gate, the next ready Issue through the validated ready queue", () => {
    const { out, dispatched } = run({ queued: 1, readyJson: JSON.stringify([{ number: 7, createdAt: "2026-12-01T00:00:00Z", labels: [] }]) });
    expect(out.status).toBe(0);
    expect(dispatched.sort()).toEqual(
      [
        "factory-fix-loop.yml",
        "factory-issue.yml",
        "factory-merge.yml",
        "factory-reviewer.yml",
      ].sort(),
    );
  });

  it("offers the oldest ready Issue that has no Change yet", () => {
    // The label is never removed, so the globally oldest labelled Issue is
    // usually already in flight. Offering it forever starves every younger one.
    const { calls } = run({
      queued: 0,
      readyJson: JSON.stringify([
        { number: 9, createdAt: "2026-12-01T00:00:00Z", labels: [] },
        { number: 11, createdAt: "2026-12-02T00:00:00Z", labels: [] },
      ]),
      claimedJson: JSON.stringify([
        { headRefName: "factory/9-fix", labels: [], isDraft: false, updatedAt: "2026-12-01T00:00:00Z" },
      ]),
    });
    const dispatch = calls.find((c) => c.includes("factory-issue.yml") && c.startsWith("workflow run"));
    expect(dispatch).toContain("issue=11");
  });

  const threeReady = () => JSON.stringify([
    { number: 10, createdAt: "2026-12-01T00:00:00Z", labels: [], comments: [] },
    { number: 11, createdAt: "2026-12-02T00:00:00Z", labels: [], comments: [] },
    { number: 12, createdAt: "2026-12-03T00:00:00Z", labels: [], comments: [] },
  ]);
  const issueDispatches = (calls: string[]) =>
    calls.filter((c) => c.startsWith("workflow run factory-issue.yml"))
      .map((c) => /issue=(\d+)/.exec(c)?.[1]).sort();

  it("dispatches each picked ready Issue once", () => {
    const full = run({ queued: 0, readyJson: threeReady() });
    expect(full.out.status).toBe(0);
    expect(issueDispatches(full.calls)).toEqual(["10", "11", "12"]);
  });

  it("dispatches only up to the admission cap", () => {
    const capped = run({ queued: 0, readyJson: threeReady(), maxInFlight: 2 });
    expect(capped.out.status).toBe(0);
    expect(issueDispatches(capped.calls)).toEqual(["10", "11"]);
  });

  it("does not re-dispatch issues whose runs are already waiting", () => {
    // 2 factory-issue runs already queued: a 3-pick batch has room for
    // exactly 1 new dispatch (the oldest pick), never a re-dispatch.
    const waiting = run({
      queued: 0, readyJson: threeReady(), waiting: { "factory-issue.yml": 2 },
    });
    expect(waiting.out.status).toBe(0);
    expect(issueDispatches(waiting.calls)).toEqual(["10"]);
  });

  it("surfaces a picker failure instead of calling the queue empty", () => {
    const { out } = run({ queued: 0, failPrList: true });
    expect(out.status).not.toBe(0);
    expect(`${out.stdout}${out.stderr}`).toContain("the picker failed");
  });

  it("does not offer an older Issue that is waiting on a human", () => {
    const { calls } = run({
      queued: 0,
      readyJson: JSON.stringify([
        { number: 9, createdAt: "2026-12-01T00:00:00Z", labels: [{ name: "factory:blocked" }] },
        { number: 11, createdAt: "2026-12-02T00:00:00Z", labels: [] },
      ]),
    });
    const dispatch = calls.find((c) => c.includes("factory-issue.yml") && c.startsWith("workflow run"));
    expect(dispatch).toContain("issue=11");
  });

  it("leaves unpromoted Explorer findings in the backlog while other roles continue", () => {
    const { dispatched } = run({ queued: 1, readyJson: "[]" });
    expect(dispatched.sort()).toEqual(["factory-fix-loop.yml", "factory-merge.yml", "factory-reviewer.yml"]);
  });

  it("dispatches nothing at all while a run of that workflow is already waiting", () => {
    // Twenty events in an hour: the first dispatch leaves a run waiting, and
    // each later wake sees it and adds nothing.
    const { dispatched } = run({
      queued: 1,
      readyJson: JSON.stringify([{ number: 7, createdAt: "2026-12-01T00:00:00Z", labels: [] }]),
      waiting: {
        "factory-fix.yml": 3,
        "factory-reviewer.yml": 1,
        "factory-fix-loop.yml": 1,
        "factory-merge.yml": 1,
        "factory-issue.yml": 1,
      },
    });
    expect(dispatched).toEqual([]);
  });

  it("is bounded: one pass dispatches at most one run per role and one per lane", () => {
    const { dispatched } = run({ queued: 1, readyJson: JSON.stringify([{ number: 7, createdAt: "2026-12-01T00:00:00Z", labels: [] }]) });
    expect(dispatched.length).toBeLessThanOrEqual(3 + 3 + 1);
  });

  it("dispatches nothing while the factory is paused", () => {
    const { out, calls, dispatched } = run({ queued: 1, paused: true });
    expect(out.status).toBe(0);
    expect(dispatched).toEqual([]);
    expect(calls, "not even a read").toEqual([]);
  });

  it("only dispatches: it never comments, labels, closes or merges", () => {
    const { calls } = run({ queued: 1 });
    for (const call of calls) {
      expect(call, call).toMatch(/^(workflow run|run list|issue list|pr list) /);
    }
    const script = readFileSync(WAKE, "utf8");
    expect(script).not.toMatch(/gh (pr|issue) (comment|edit|close|merge|review|create)/);
  });

  it("asks for the real merge, not the dry run a dispatch defaults to", () => {
    const { calls } = run({ queued: 0 });
    const merge = calls.find((c) => c.includes("factory-merge.yml") && c.startsWith("workflow run"));
    expect(merge).toContain("dry-run=false");
  });

  it("only ever names the five roles it exists to wake", () => {
    const script = readFileSync(WAKE, "utf8");
    const named = [...script.matchAll(/factory-[a-z-]+\.yml/g)].map((m) => m[0]);
    expect(new Set(named)).toEqual(
      new Set([
        "factory-issue.yml", "factory-reviewer.yml", "factory-fix-loop.yml", "factory-merge.yml",
      ]),
    );
  });
});

describe("the janitor's heartbeat jobs", () => {
  const janitor = () => load("factory-janitor.yml");

  it("answers the events that mean something changed, and keeps the cron", () => {
    expect(triggers(janitor()).sort()).toEqual(
      ["issues", "pull_request", "schedule", "workflow_dispatch", "workflow_run"].sort(),
    );
    const on = janitor().on as Record<string, { types?: string[]; workflows?: string[] }>;
    expect(on.workflow_run?.workflows).toEqual(["CI"]);
    expect(on.workflow_run?.types).toEqual(["completed"]);
    expect(on.issues?.types).toEqual(["labeled"]);
    expect(on.pull_request?.types).toEqual(["closed"]);
  });

  it("gives `wake` exactly three scopes and no secret, token mint or agent", () => {
    const wake = janitor().jobs?.wake;
    // `pull-requests: read` is the picker's `gh pr list`; without it the
    // heartbeat 403s and no ready Issue is dispatched.
    expect(wake?.permissions).toEqual({ actions: "write", issues: "read", "pull-requests": "read" });
    const uses = (wake?.steps ?? []).map((s) => s.uses ?? "");
    expect(uses.filter((u) => /create-github-app-token|opencode/.test(u))).toEqual([]);
    expect(JSON.stringify(wake)).not.toContain("secrets.");
  });

  it("checks out the default branch, never the ref of the event", () => {
    // On `pull_request: closed` the default checkout is the PR's merge commit,
    // and its own script would run holding `actions: write`.
    const checkout = (janitor().jobs?.wake?.steps ?? []).find((s) => s.uses?.startsWith("actions/checkout"));
    expect(checkout?.with?.ref).toBe("${{ github.event.repository.default_branch }}");
  });

  it("keeps the same activation and secretless-run guards as every role", () => {
    const cond = squash(janitor().jobs?.wake?.if);
    expect(cond).toContain("vars.FACTORY_PAUSED != 'true'");
    expect(cond).toContain("vars.FACTORY_APP_ID != ''");
    expect(cond).toContain("vars.FACTORY_MODEL != ''");
    // A fork's or Dependabot's pull_request token is read-only: skip, do not fail.
    expect(cond).toContain("github.event.pull_request.head.repo.full_name == github.repository");
    expect(cond).toContain("github.event.pull_request.user.login != 'dependabot[bot]'");
    // Triage labels must not each start a run.
    expect(cond).toContain("github.event.label.name == 'factory:explored'");
  });

  it("serialises the wakes without ever cancelling one", () => {
    const wake = janitor().jobs?.wake as Job & { concurrency?: { group?: string; "cancel-in-progress"?: boolean } };
    expect(wake.concurrency).toEqual({ group: "factory-janitor-wake", "cancel-in-progress": false });
  });

  it("keeps the housekeeping agent on the clock: the action cannot run on the heartbeat events", () => {
    const job = janitor().jobs?.janitor as Job & { concurrency?: { group?: string; "cancel-in-progress"?: boolean } };
    const cond = squash(job.if);
    expect(cond).toContain("(github.event_name == 'schedule' || github.event_name == 'workflow_dispatch')");
    expect(cond).not.toMatch(/workflow_run|issues|pull_request/);
    expect(job.concurrency?.["cancel-in-progress"]).toBe(false);
    expect(squash(job.concurrency?.group)).toBe(
      "${{ (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') && 'factory-janitor' || format('noise-{0}', github.run_id) }}",
    );
  });
});

describe("a factory Change's new head starts its own review", () => {
  // The `reviewer` job skips a push by the App by design (the action's actor
  // check), which left every new head waiting for a cron that fires three times
  // a day. `relay` turns that same event into a dispatch for that one Change.
  const reviewer = () => load("factory-reviewer.yml");

  it("relays only the App's pull_request on a same-repo, non-draft Change", () => {
    const relay = reviewer().jobs?.relay;
    const cond = squash(relay?.if);
    expect(cond).toContain("github.event_name == 'pull_request'");
    expect(cond).toContain("github.actor == 'convocarados-factory[bot]'");
    expect(cond).toContain("github.event.pull_request.head.repo.full_name == github.repository");
    expect(cond).toContain("!github.event.pull_request.draft");
    expect(relay?.permissions).toEqual({ actions: "write" });
    expect((relay?.steps ?? []).some((s) => s.uses)).toBe(false);
    expect((relay?.steps ?? []).map((s) => s.run).join("\n")).toContain(
      'gh workflow run factory-reviewer.yml --repo "$GITHUB_REPOSITORY" --ref "$REF" -f pr="$PR"',
    );
  });

  it("is the exact complement of the job that skips that event", () => {
    // Between them every same-repo, non-draft pull_request is read by one path.
    const reviewerIf = squash(reviewer().jobs?.reviewer?.if);
    expect(reviewerIf).toContain("github.actor != 'convocarados-factory[bot]'");
  });

  it("no longer listens for a repository_dispatch the action cannot run", () => {
    expect(triggers(reviewer())).not.toContain("repository_dispatch");
  });
});

/**
 * The dispatch graph: workflow A -> workflow B when A can run `gh workflow run B`.
 * A job's dispatches are read from its steps' `run:` and from the scripts it
 * calls, so `wake.sh` counts as the janitor dispatching its four targets.
 */
function dispatchEdges(): Array<{ from: string; to: string; job: string; cond: string }> {
  const edges: Array<{ from: string; to: string; job: string; cond: string }> = [];
  for (const file of readdirSync(workflowsDir).filter((f) => f.endsWith(".yml"))) {
    const doc = load(file);
    for (const [jobName, job] of Object.entries(doc.jobs ?? {})) {
      let text = (job.steps ?? []).map((s) => s.run ?? "").join("\n");
      if (text.includes("scripts/factory/wake.sh")) {
        text += `\n${readFileSync(WAKE, "utf8")}`;
      }
      const targets = new Set<string>();
      for (const m of text.matchAll(/gh workflow run ([\w.-]+\.yml)/g)) targets.add(m[1]);
      for (const m of text.matchAll(/^\s*dispatch ([\w.-]+\.yml)/gm)) targets.add(m[1]);
      for (const to of targets) edges.push({ from: file, to, job: jobName, cond: squash(job.if) });
    }
  }
  return edges;
}

describe("no workflow can start itself", () => {
  const edges = dispatchEdges();

  it("finds the relays this change adds, so the walk below checks something", () => {
    const pairs = edges.map((e) => `${e.from}>${e.to}`);
    expect(pairs).toContain("factory-fix-loop.yml>factory-fix-loop.yml");
    expect(pairs).toContain("factory-reviewer.yml>factory-reviewer.yml");
    expect(pairs).toContain("factory-janitor.yml>factory-issue.yml");
    expect(pairs).toContain("factory-janitor.yml>factory-merge.yml");
  });

  it("only dispatches a file that accepts a workflow_dispatch", () => {
    for (const e of edges) {
      expect(triggers(load(e.to)), `${e.from} dispatches ${e.to}`).toContain("workflow_dispatch");
    }
  });

  it("never dispatches from a job that the dispatch itself would run", () => {
    // A self-edge is a relay (fix-loop kick, reviewer relay). It is safe only
    // if the job that dispatches cannot run on the event it dispatches, which
    // is workflow_dispatch: so its condition names other events, positively.
    for (const e of edges.filter((x) => x.from === x.to)) {
      expect(e.cond, `${e.from}:${e.job} must be gated on events`).toMatch(/github\.event_name ==/);
      expect(e.cond, `${e.from}:${e.job} must not run on the event it starts`).not.toMatch(
        /workflow_dispatch|schedule/,
      );
      expect(e.cond).not.toMatch(/github\.event_name != /);
    }
  });

  it("has no cycle between different files that an event can sustain", () => {
    // Edge A->B (A != B) is a hand-off. Walk the graph: any cycle would let a
    // dispatch run produce another one with nothing but the dispatch in between.
    const graph = new Map<string, Set<string>>();
    for (const e of edges.filter((x) => x.from !== x.to)) {
      graph.set(e.from, (graph.get(e.from) ?? new Set()).add(e.to));
    }
    const state = new Map<string, "visiting" | "done">();
    const visit = (node: string, trail: string[]) => {
      if (state.get(node) === "done") return;
      expect(state.get(node), `dispatch cycle: ${[...trail, node].join(" -> ")}`).not.toBe("visiting");
      state.set(node, "visiting");
      for (const next of graph.get(node) ?? []) visit(next, [...trail, node]);
      state.set(node, "done");
    };
    for (const node of graph.keys()) visit(node, []);
  });

  it("dispatches nothing from a job that runs an agent or holds the App's key", () => {
    // A prompt-injected agent with `actions: write` could start anything.
    for (const e of edges) {
      const job = load(e.from).jobs?.[e.job];
      const text = JSON.stringify(job);
      expect(text, `${e.from}:${e.job}`).not.toContain("anomalyco/opencode");
      expect(text, `${e.from}:${e.job}`).not.toContain("FACTORY_APP_KEY");
    }
  });

  it("grants `actions: write` to the dispatching jobs and to nothing else", () => {
    const holders: string[] = [];
    for (const file of readdirSync(workflowsDir).filter((f) => f.endsWith(".yml"))) {
      const doc = load(file);
      for (const [name, job] of Object.entries(doc.jobs ?? {})) {
        if (job.permissions?.actions === "write") holders.push(`${file}:${name}`);
      }
      expect(JSON.stringify(doc.permissions ?? {}), `${file} must not hold actions: write at the top`).not.toContain(
        '"actions":"write"',
      );
    }
    expect(holders.sort()).toEqual(
      [
        "factory-fix-loop.yml:kick",
        // A description-only round moves no head, so this job starts the
        // review the missing push event would have started.
        "factory-fix-loop.yml:recheck",
        "factory-janitor.yml:wake",
        "factory-reviewer.yml:relay",
        "factory-decisions.yml:wake",
      ].sort(),
    );
    const dispatchers = new Set(edges.map((e) => `${e.from}:${e.job}`));
    for (const holder of holders) expect(dispatchers.has(holder), `${holder} holds the scope but dispatches nothing`).toBe(true);
  });
});
