import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { signOwnerMergeNotice } from "../../scripts/factory/owner-merge.ts";
import { loadConfig, roleLogin } from "../../scripts/factory/config.mjs";
import { blockKind, blockNotice, failureFingerprint, technicalBlockNotice } from "../../scripts/factory/block-report.ts";
import { activeAttempts, netAttempts, refundCount } from "../../scripts/factory/decisions.ts";

const root = process.cwd();
const controller = path.join(root, "scripts/factory/decisions.ts");

function fixture(author = loadConfig().owner, body = "/factory resume", options: { createdAt?: string; notified?: boolean; state?: string; failAck?: boolean; decisionAuthor?: string; parked?: "closed" | "open" | "stale"; blockerIssueState?: "closed" | "open" | "deleted"; escalated?: boolean; parkLabel?: string; presetLabels?: string[]; presetEvents?: Array<{ id: number; event: string; label?: { name: string }; created_at: string }>; blockerLabels?: string[]; envBlockedLabel?: string; envReadyLabel?: string; extraComments?: Array<{ body: string; login: string; created_at: string; id?: number }>; runtimeSha?: string; attemptsPerTask?: number; pullRequest?: boolean; failPulls?: boolean; ownerMerge?: { head?: string; author?: string; key?: string; unsigned?: boolean; resumes?: Array<{ createdAt: string }> } } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "factory-decisions-"));
  mkdirSync(path.join(dir, "bin"));
  const data = path.join(dir, "state.json");
  const calls = path.join(dir, "calls");
  const output = path.join(dir, "output");
  writeFileSync(data, JSON.stringify({
    failAck: options.failAck,
    labelRegistry: ["factory:blocked", "needs-human", "scope:keep", "no-issue", "ready-for-agent"],
    issues: [
      ...[7, 8].map(number => ({
        number, state: options.state ?? "open", pull_request: options.ownerMerge || options.pullRequest ? {} : undefined,
        labels: options.presetLabels && number === 7
          ? options.presetLabels.map(name => ({ name }))
          : options.parked && number === 7
            ? [{ name: options.parkLabel ?? "factory:blocked" }, ...(options.escalated ? [{ name: "needs-human" }, { name: "scope:keep" }] : [])]
            : [{ name: "needs-human" }],
      })),
      ...((options.parked || options.blockerIssueState) && options.blockerIssueState !== "deleted"
        ? [{
            number: 44,
            state: options.blockerIssueState ?? (options.parked === "open" ? "open" : "closed"),
            labels: (options.blockerLabels ?? []).map(name => ({ name })),
          }]
        : []),
    ],
    comments: Object.fromEntries([7, 8].map(number => [number, [
      ...(options.parked && number === 7 ? [{ body: "<!-- factory:blocked-by:#44 -->", user: { login: "convocarados-factory[bot]" }, created_at: options.parked === "stale" ? "2026-12-05T09:01:00Z" : "2026-12-05T09:59:58Z" }] : []),
      ...(options.notified === false ? [] : [{ body: "<!-- factory:decision:501 -->", user: { login: options.decisionAuthor ?? "github-actions[bot]" }, created_at: "2026-12-05T10:01:00Z" }]),
      ...(options.ownerMerge?.resumes ?? []).map(resume => ({
        body: "/factory resume", user: { login: loadConfig().owner }, created_at: resume.createdAt,
      })),
      ...(options.ownerMerge ? [{
        body: `${options.ownerMerge.unsigned ? `<!-- factory:owner-merge:${"a".repeat(40)} -->` : signOwnerMergeNotice(
          options.ownerMerge.head ?? "a".repeat(40),
          (options.ownerMerge.resumes ?? []).map(resume => ({ author: loadConfig().owner, body: "/factory resume", createdAt: resume.createdAt })),
          loadConfig().owner,
          { repo: process.env.GITHUB_REPOSITORY ?? "Cabeda/Convocados", number, key: options.ownerMerge.key ?? "notice-fixture" },
        )}\nOwner merge required`,
        user: { login: options.ownerMerge.author ?? roleLogin("merger") }, created_at: "2026-12-05T09:58:00Z",
      }] : []),
      { body, user: { login: author }, created_at: options.createdAt ?? "2026-12-05T10:02:00Z" },
      ...(number === 7 ? (options.extraComments ?? []).map(comment => ({ body: comment.body, user: { login: comment.login }, created_at: comment.created_at, ...(comment.id !== undefined ? { id: comment.id } : {}) })) : []),
    ]])),
  }));
  // Production order for a park: marker comment first, factory:blocked label
  // second (factory-fix-loop.yml). A stale marker sits inside an earlier
  // park that ended with a label removal before the current hold began.
  const events = options.presetEvents ?? (options.parked === "stale"
    ? [
        { id: 500, event: "labeled", label: { name: "factory:blocked" }, created_at: "2026-12-05T09:00:00Z" },
        { id: 502, event: "unlabeled", label: { name: "factory:blocked" }, created_at: "2026-12-05T09:30:00Z" },
        { id: 501, event: "labeled", label: { name: "needs-human" }, created_at: "2026-12-05T10:00:00Z" },
      ]
    : options.parked
      ? [
          { id: 501, event: "labeled", label: { name: "factory:blocked" }, created_at: options.escalated ? "2026-12-05T09:00:00Z" : "2026-12-05T10:00:00Z" },
          ...(options.escalated ? [{ id: 503, event: "labeled", label: { name: "needs-human" }, created_at: "2026-12-05T10:00:00Z" }] : []),
        ]
      : [{ id: 501, event: "labeled", label: { name: "needs-human" }, created_at: "2026-12-05T10:00:00Z" }]);
  writeFileSync(path.join(dir, "bin/gh"), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2), state = JSON.parse(fs.readFileSync(process.env.STATE, 'utf8'));
fs.appendFileSync(process.env.CALLS, JSON.stringify(args) + '\\n');
const endpoint = args.find(arg => arg.startsWith('repos/')) || '';
const number = Number(endpoint.match(/issues\\/(\\d+)/)?.[1]);
let result;
if (args.includes('DELETE')) {
  const label = decodeURIComponent(endpoint.split('/').at(-1));
  const issue = state.issues.find(issue => issue.number === number);
  if (!issue.labels.some(item => item.name === label)) {
    fs.writeFileSync(process.env.STATE, JSON.stringify(state));
    throw new Error('404 Unknown label on issue: ' + label);
  }
  issue.labels = issue.labels.filter(item => item.name !== label);
} else if (args[0] === 'api') {
  if (!args.includes('--method') && !(args.includes('--paginate') && args.includes('--slurp'))) {
    process.stderr.write('HTTP 400 missing --paginate --slurp\\n'); process.exit(1);
  }
  if (endpoint.includes('/pulls/')) {
    if (process.env.FAIL_PULLS) { process.stderr.write('HTTP 500 pulls unavailable\\n'); process.exit(1); }
    const prNumber = Number(endpoint.match(/pulls\\/(\\d+)/)?.[1]);
    const prIssue = state.issues.find(issue => issue.number === prNumber);
    if (!prIssue?.pull_request) { process.stderr.write('HTTP 404 not a pull request\\n'); process.exit(1); }
    result = { head: { sha: 'a'.repeat(40) }, base: { ref: 'main' }, mergeable: 'MERGEABLE' };
  } else if (endpoint.includes('issues?')) {
    if (!endpoint.includes('state=open')) { process.stderr.write('400 missing state=open\\n'); process.exit(1); }
    const label = decodeURIComponent(endpoint.match(/labels=([^&]+)/)[1]);
    result = state.issues.filter(issue => issue.state === 'open' && issue.labels.some(item => item.name === label));
  } else if (endpoint.includes('/comments?')) result = state.comments[number];
  else if (endpoint.includes('/events?')) result = ${JSON.stringify(events)};
  else {
    result = state.issues.find(issue => issue.number === number);
    if (result === undefined) { process.stderr.write('HTTP 404\\n'); process.exit(1); }
  }
} else if (args[0] === 'issue' && args[1] === 'comment') {
  if (state.failAck) {
    state.failAck = false;
    fs.writeFileSync(process.env.STATE, JSON.stringify(state));
    throw new Error('Simulated acknowledgement API failure');
  }
  state.comments[Number(args[2])].push({ body: args[args.indexOf('--body') + 1], user: { login: '${roleLogin("janitor")}' }, created_at: '2026-12-05T10:03:00Z' });
} else if (args[0] === 'label' && args[1] === 'create') {
  if (!state.labelRegistry.includes(args[2])) state.labelRegistry.push(args[2]);
} else if (args[0] === 'issue' && args[1] === 'edit') {
  const label = args[args.indexOf('--add-label') + 1];
  if (!state.labelRegistry.includes(label)) throw new Error('Unknown label: ' + label);
  state.issues.find(issue => issue.number === Number(args[2])).labels.push({ name: label });
} else throw new Error('Unexpected gh call: ' + args.join(' '));
fs.writeFileSync(process.env.STATE, JSON.stringify(state));
if (result !== undefined) console.log(JSON.stringify([result]));
`, { mode: 0o700 });
  return {
    run: (target: string, mode: boolean | "complete" | "pending" = false) => {
      writeFileSync(output, "");
      execFileSync(process.execPath, [controller, ...(mode ? [typeof mode === "string" ? `--${mode}` : "--pick"] : [])], {
        cwd: root, stdio: "pipe",
        env: { ...process.env, PATH: `${path.join(dir, "bin")}:${process.env.PATH}`,
          STATE: data, CALLS: calls, FACTORY_APP_KEY: "notice-fixture", GITHUB_OUTPUT: output, FACTORY_DECISION_TARGET: target,
          FACTORY_BLOCKED_LABEL: options.envBlockedLabel ?? "", FACTORY_READY_LABEL: options.envReadyLabel ?? "",
          FACTORY_RUNTIME_SHA: options.runtimeSha ?? "",
          FACTORY_ATTEMPTS_PER_TASK: options.attemptsPerTask === undefined ? "" : String(options.attemptsPerTask),
          FAIL_PULLS: options.failPulls ? "1" : "" },
      });
      return readFileSync(output, "utf8");
    },
    state: () => JSON.parse(readFileSync(data, "utf8")) as { issues: Array<{ number: number; labels: Array<{ name: string }> }>; comments: Record<string, Array<{ body: string }>> },
    calls: () => readFileSync(calls, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("owner decision controller CLI", () => {
  it("resumes only the event's target and reports that work must be woken", () => {
    const f = fixture();
    try {
      expect(f.run("7")).toContain("resumed=true");
      expect(f.state().issues.map(issue => issue.labels.map(label => label.name))).toEqual([["factory:resume-pending"], ["needs-human"]]);
    } finally { f.cleanup(); }
  });

  it.each([["stranger", "/factory resume"], [loadConfig().owner, "Please /factory resume"]])(
    "does not resume for %s / %s", (author, body) => {
      const f = fixture(author, body);
      try {
        expect(f.run("7")).toContain("resumed=false");
        expect(f.state().issues.map(issue => issue.labels.length)).toEqual([1, 1]);
        expect(f.calls().some(args => args.includes("DELETE"))).toBe(false);
      } finally { f.cleanup(); }
    },
  );

  it("discovers pending decisions without writing, then makes repeat processing harmless", () => {
    const f = fixture();
    try {
      expect(f.run("", true)).toContain("targets=[7,8]");
      expect(f.state().issues.map(issue => issue.labels.length)).toEqual([1, 1]);
      expect(f.calls().some(args => args.includes("DELETE") || args[0] === "issue")).toBe(false);
      f.run("7");
      const count = f.state().comments["7"].length;
      expect(f.run("7", true)).toContain("targets=[7]");
      expect(f.run("7", "pending")).toContain("resumed=true");
      expect(f.run("7")).toContain("resumed=true"); // Dispatch failure remains retryable.
      expect(f.state().comments["7"]).toHaveLength(count);
      f.run("7", "complete");
      expect(f.run("7", "pending")).toContain("resumed=false");
      expect(f.run("7")).toContain("resumed=false");
      expect(f.state().comments["7"]).toHaveLength(count);
    } finally { f.cleanup(); }
  });

  it.each(["2026-12-05T09:59:59Z", "2026-12-05T10:00:00Z"])("does not reuse a resume at %s before or within the block's second", (createdAt) => {
    const f = fixture(undefined, undefined, { createdAt });
    try {
      expect(f.run("", true)).toContain("targets=[]");
      expect(f.run("7")).toContain("resumed=false");
      expect(f.calls().some(args => args.includes("DELETE") || args[0] === "issue")).toBe(false);
    } finally { f.cleanup(); }
  });

  it("treats a foreign decision marker as not notified (target still picked, notice posted)", () => {
    // No owner decision in the fixture: a stranger's undecided comment only.
    // If the visitor marker counted as notified, no decision notice would post.
    const f = fixture("visitor-person", "this work is undecided", { decisionAuthor: "bot" });
    try {
      expect(f.run("", true)).toContain("targets=[7,8]");
      const before = f.state().comments["7"].length;
      f.run("7");
      const posted = f.state().comments["7"].slice(before);
      expect(posted).toHaveLength(1);
      expect(posted[0].body).toContain("<!-- factory:decision:501 -->");
      expect(posted[0].body).not.toContain("factory:resuming");
    } finally { f.cleanup(); }
  });

  it("keeps acknowledgement failures discoverable for retry", () => {
    const f = fixture(undefined, undefined, { failAck: true });
    try {
      expect(() => f.run("7")).toThrow();
      // Pending is persisted BEFORE the ack comment and hold removals: midway
      // labels must carry both the pending label and the surviving hold.
      expect((f.state().issues[0].labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:resume-pending", "needs-human"]);
      const creates = f.calls().filter(args => args[0] === "label" && args[1] === "create");
      expect(creates).toHaveLength(1);
      expect(creates[0]).toContain("--force");
      expect(f.run("7", true)).toContain("targets=[7]");
      expect(f.run("7")).toContain("resumed=true");
      expect(f.state().issues[0].labels.map(label => label.name)).toEqual(["factory:resume-pending"]);
    } finally { f.cleanup(); }
  });

  it("notifies once per block without treating its own instruction as a resume", () => {
    const f = fixture("stranger", "No decision yet", { notified: false });
    try {
      expect(f.run("7", true)).toContain("targets=[7]");
      expect(f.calls().some(args => args[0] === "issue")).toBe(false);
      expect(f.run("7")).toContain("resumed=false");
      expect(f.state().comments["7"].at(-1)?.body).toContain("<!-- factory:decision:501 -->");
      expect(f.state().comments["7"].at(-1)?.body).not.toContain("needs your decision");
      expect(f.state().comments["7"].at(-1)?.body).toContain("not been classified");
      const count = f.state().comments["7"].length;
      expect(f.run("7", true)).toContain("targets=[]");
      f.run("7");
      expect(f.state().comments["7"]).toHaveLength(count);
    } finally { f.cleanup(); }
  });

  it.each(["technical", "decision"] as const)("reports a registered publisher's %s hold without changing its budget", kind => {
    const f = fixture(roleLogin("repairer"), blockNotice(kind, loadConfig().owner), { notified: false });
    try {
      expect(f.run("7")).toContain("resumed=false");
      expect(f.state().comments["7"].at(-1)?.body).toContain(`<!-- factory:block:${kind} -->`);
      expect(f.state().issues[0].labels).toEqual([{ name: "needs-human" }]);
      expect(f.calls().some(args => args.includes("DELETE"))).toBe(false);
    } finally { f.cleanup(); }
  });

  it("keeps the blocked hold when the technical-retry comment fails, then completes on rerun", () => {
    const f = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["custom-ready", "factory:blocked"], envReadyLabel: " custom-ready ", failAck: true,
    });
    try {
      expect(() => f.run("7")).toThrow();
      // Pending is persisted before the comment; the blocked hold must still
      // be there too, or the rerun cannot recognise the technical hold.
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["custom-ready", "factory:blocked", "factory:resume-pending"]);
      expect(f.run("7")).toContain("resumed=true");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["custom-ready", "factory:resume-pending"]);
      expect(f.state().comments["7"].some(c => c.body.includes("factory:technical-retry:501:"))).toBe(true);
    } finally { f.cleanup(); }
  });

  it("retries a technical hold under a whitespace-only ready label (default)", () => {
    const f = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"], envReadyLabel: "   ",
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:resume-pending", "ready-for-agent"]);
    } finally { f.cleanup(); }
  });

  it("retries a technical hold under a padded custom ready label", () => {
    const f = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["custom-ready", "factory:blocked"], envReadyLabel: " custom-ready ",
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["custom-ready", "factory:resume-pending"]);
      expect(f.state().comments["7"].some(c => c.body.includes("factory:technical-retry:501:"))).toBe(true);
    } finally { f.cleanup(); }
  });

  it("targets a technical hold in read-only pick without writing", () => {
    const f = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
    });
    try {
      const before = f.state().comments["7"].map(c => c.body);
      expect(f.run("7", true)).toContain("targets=[7]");
      expect(f.calls().some(args => args[0] === "issue")).toBe(false);
      expect(f.state().comments["7"].map(c => c.body)).toEqual(before);
    } finally { f.cleanup(); }
  });

  it("escalates an exhausted technical hold once and targets it in pick", () => {
    const attempts = Array.from({ length: 10 }, (_, index) => ({
      body: `<!-- factory:issue-attempt:7:1:${index + 1} -->`,
      login: "github-actions[bot]", created_at: "2026-12-05T10:03:00Z", id: 100 + index,
    }));
    const f = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      presetLabels: ["ready-for-agent", "factory:blocked"], extraComments: attempts,
    });
    try {
      expect(f.run("7", true)).toContain("targets=[7]");
      expect(f.run("7")).toContain("resumed=false");
      const escalations = () => f.state().comments["7"].filter(c => c.body.includes("factory:technical-escalation:501:unknown"));
      expect(escalations()).toHaveLength(1);
      f.run("7");
      expect(escalations()).toHaveLength(1);
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "ready-for-agent"]);
    } finally { f.cleanup(); }
  });

  it("retries a matching technical hold after an owner resume even when a pre-reset retry exists", () => {
    const report = technicalBlockNotice(loadConfig().owner, "Delivery failed.", "unknown");
    const fingerprint = failureFingerprint("Delivery failed.");
    const f = fixture(roleLogin("repairer"), report, {
      notified: false,
      presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: [
        {
          body: `<!-- factory:technical-retry:400:unknown:${fingerprint} -->\nRetrying technical failure ${fingerprint} on runtime unknown. 1/10 attempts used.`,
          login: roleLogin("janitor"), created_at: "2026-12-05T09:50:00Z", id: 150,
        },
        {
          body: "/factory resume", login: loadConfig().owner,
          created_at: "2026-12-05T09:58:00Z", id: 200,
        },
      ],
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.some(body => body.includes(`factory:technical-retry:501:unknown:${fingerprint} -->`)),
        "the renewed budget schedules a new retry").toBe(true);
      expect(bodies.some(body => body.includes("factory:technical-escalation:501:")),
        "a pre-resume retry does not escalate the renewed window").toBe(false);
    } finally { f.cleanup(); }
  });
  it("does not duplicate the technical-retry comment when one is already scheduled", () => {
    const fingerprint = failureFingerprint(blockNotice("technical", loadConfig().owner));
    const f = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false,
      presetLabels: ["ready-for-agent", "factory:blocked", "factory:resume-pending"],
      extraComments: [{
        body: `<!-- factory:technical-retry:501:unknown:${fingerprint} -->\nRetrying technical failure ${fingerprint} on runtime unknown. 1/10 attempts used.`,
        login: roleLogin("janitor"), created_at: "2026-12-05T10:03:00Z", id: 900,
      }],
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      expect(f.state().comments["7"].filter(c => c.body.includes("factory:technical-retry:501:"))).toHaveLength(1);
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:resume-pending", "ready-for-agent"]);
    } finally { f.cleanup(); }
  });

  it("picks a pending-only durable handoff and a notified retryable technical hold", () => {
    const pendingOnly = fixture("stranger", "No decision", {
      notified: false, presetLabels: ["factory:resume-pending", "scope:keep"],
    });
    try {
      expect(pendingOnly.run("7", true)).toContain("targets=[7]");
      expect(pendingOnly.calls().some(args => args.includes("DELETE")
        || (args[0] === "issue" && (args[1] === "comment" || args[1] === "edit")))).toBe(false);
    } finally { pendingOnly.cleanup(); }

    const notifiedRetry = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      presetLabels: ["ready-for-agent", "factory:blocked"],
    });
    try {
      expect(notifiedRetry.run("7", true)).toContain("targets=[7]");
      expect(notifiedRetry.calls().some(args => args[0] === "issue" && (args[1] === "comment" || args[1] === "edit"))).toBe(false);
    } finally { notifiedRetry.cleanup(); }
  });

  it("does not renew an exhausted diagnosis on the same runtime pin", () => {
    const pin = "c".repeat(40);
    const attempts = Array.from({ length: 10 }, (_, index) => ({
      body: `<!-- factory:issue-attempt:7:1:${index + 1} -->`,
      login: "github-actions[bot]", created_at: "2026-12-05T10:03:00Z", id: 100 + index,
    }));
    const f = fixture(roleLogin("repairer"), technicalBlockNotice(loadConfig().owner, "Delivery failed.", pin), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"], extraComments: attempts, runtimeSha: pin,
    });
    try {
      expect(f.run("7")).toContain("resumed=false");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.some(body => body.includes("factory:budget-build:"))).toBe(false);
      expect(bodies.some(body => body.includes("factory:technical-escalation:501:"))).toBe(true);
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "ready-for-agent"]);
    } finally { f.cleanup(); }
  });

  it("counts attempts from the budget-build renewal window", () => {
    const pin = "c".repeat(40);
    const before = Array.from({ length: 10 }, (_, index) => ({
      body: `<!-- factory:issue-attempt:7:1:${index + 1} -->`,
      login: "github-actions[bot]", created_at: "2026-12-05T10:03:00Z", id: 100 + index,
    }));
    const renewal = {
      body: `<!-- factory:technical-retry:400:${pin}:${"f".repeat(16)} -->\n<!-- factory:budget-build:${pin} -->\nRetrying technical failure ${"f".repeat(16)} on runtime ${pin}. 10/10 attempts used.`,
      login: roleLogin("janitor"), created_at: "2026-12-05T10:04:00Z", id: 150,
    };
    const after = [0, 1].map(index => ({
      body: `<!-- factory:issue-attempt:7:1:${index + 11} -->`,
      login: "github-actions[bot]", created_at: "2026-12-05T10:05:00Z", id: 160 + index,
    }));
    const f = fixture(roleLogin("repairer"), technicalBlockNotice(loadConfig().owner, "Delivery failed.", pin), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: [...before, renewal, ...after], runtimeSha: pin,
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.some(body => body.includes("Retrying technical failure"))).toBe(true);
      expect(bodies.filter(body => body.includes(`factory:budget-build:${pin}`))).toHaveLength(1);
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:resume-pending", "ready-for-agent"]);
    } finally { f.cleanup(); }
  });

  it("retries a distinct technical failure on the same runtime", () => {
    const f = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: [{
        body: `<!-- factory:technical-retry:400:unknown:${"0".repeat(16)} -->\nRetrying technical failure ${"0".repeat(16)} on runtime unknown. 1/10 attempts used.`,
        login: roleLogin("janitor"), created_at: "2026-12-05T10:03:00Z", id: 900,
      }],
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.some(body => body.includes("Retrying technical failure"))).toBe(true);
      expect(bodies.some(body => body.includes("factory:technical-escalation:501:unknown"))).toBe(false);
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:resume-pending", "ready-for-agent"]);
    } finally { f.cleanup(); }
  });

  it("--pending on a fresh state performs no writes", () => {
    const cases = [
      fixture("convocarados-factory[bot]", "parked", { parked: "closed", notified: false }),
      fixture("convocarados-factory[bot]", "parked", {
        parked: "open", notified: false, blockerLabels: ["ready-for-agent", "needs-human"],
      }),
      fixture(loadConfig().owner, "/factory resume", { notified: false }),
    ];
    try {
      for (const f of cases) {
        expect(f.run("7", "pending"), "--pending on a fresh handoff reports no resume").toContain("resumed=false");
        expect(f.calls().some(args => args.includes("DELETE")
          || (args[0] === "issue" && (args[1] === "comment" || args[1] === "edit"))
          || (args[0] === "label" && args[1] === "create")), "--pending is read-only").toBe(false);
      }
    } finally { for (const f of cases) f.cleanup(); }
  });

  it("--pending leaves a held Change carrying a stale pending label untouched", () => {
    const f = fixture("stranger", "Not a resume", {
      notified: false, presetLabels: ["factory:blocked", "factory:resume-pending"],
    });
    try {
      expect(f.run("7", "pending")).toContain("resumed=false");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "factory:resume-pending"]);
      expect(f.calls().some(args => args.includes("DELETE")
        || (args[0] === "issue" && (args[1] === "comment" || args[1] === "edit"))
        || (args[0] === "label" && args[1] === "create"))).toBe(false);
    } finally { f.cleanup(); }
  });

  it("encodes custom labels containing slashes in sweep queries and DELETEs", () => {
    const f = fixture(loadConfig().owner, "/factory resume", {
      notified: false, presetLabels: ["custom/blocked"], envBlockedLabel: " custom/blocked ",
    });
    try {
      f.run("");
      expect(f.calls().some(args => args.some(arg => arg.includes("labels=custom%2Fblocked")))).toBe(true);
      expect(f.calls().some(args => args.includes("DELETE") && args.some(arg => arg.includes("custom%2Fblocked")))).toBe(true);
    } finally { f.cleanup(); }
  });

  it("deduplicates an Issue carrying both held labels during a multi-label sweep", () => {
    const f = fixture("stranger", "Not a resume", {
      notified: false, presetLabels: ["factory:blocked", "needs-human"],
    });
    try {
      expect(f.run("", true)).toContain("targets=[7,8]");
    } finally { f.cleanup(); }
  });

  it("refuses a pending-mode resume while a hold remains despite a publisher ack", () => {
    const f = fixture("stranger", "Not a resume", {
      notified: false, presetLabels: ["factory:blocked", "needs-human", "factory:resume-pending"],
      extraComments: [{
        body: "<!-- factory:unblocked:44 -->\nBlocker closed.", login: "github-actions[bot]", created_at: "2026-12-05T10:01:00Z",
      }],
    });
    try {
      expect(f.run("7", "pending")).toContain("resumed=false");
    } finally { f.cleanup(); }
  });

  it("does not fetch pulls for an already-notified needs-human PR", () => {
    const f = fixture("stranger", "No decision yet", {
      failPulls: true, pullRequest: true, presetLabels: ["needs-human"],
    });
    try {
      expect(f.run("7", true)).toContain("targets=[]");
      f.run("7");
      expect(f.calls().some(args => args.some(arg => arg.includes("/pulls/")))).toBe(false);
    } finally { f.cleanup(); }
  });

  it("ignores a stranger-authored blocker marker and unblocked ack for auto-resume", () => {
    const strangerMarker = fixture("stranger", "Not a resume", {
      notified: false, presetLabels: ["factory:blocked"], blockerIssueState: "closed",
      extraComments: [{
        body: "<!-- factory:blocked-by:#44 -->\nForged park.",
        login: "outside-contributor", created_at: "2026-12-05T09:59:58Z",
      }],
    });
    try {
      strangerMarker.run("7");
      expect((strangerMarker.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []))
        .toEqual(["factory:blocked"]);
      expect(strangerMarker.state().comments["7"].some(c => c.body.includes("factory:unblocked"))).toBe(false);
    } finally { strangerMarker.cleanup(); }

    const strangerAck = fixture("stranger", "Not a resume", {
      presetLabels: ["factory:blocked"], blockerIssueState: "closed",
      extraComments: [{
        body: "<!-- factory:unblocked:44 -->\nForged ack.",
        login: "outside-contributor", created_at: "2026-12-05T10:01:00Z",
      }],
    });
    try {
      strangerAck.run("7");
      expect((strangerAck.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []))
        .toEqual(["factory:blocked"]);
      expect(strangerAck.state().comments["7"].filter(c => c.body.includes("factory:unblocked:44"))).toHaveLength(1);
    } finally { strangerAck.cleanup(); }
  });

  it("does not treat a stranger unblocked ack on a pending-only Change as a resume", () => {
    const f = fixture("stranger", "Not a resume", {
      notified: false, presetLabels: ["factory:resume-pending"],
      extraComments: [{
        body: "<!-- factory:unblocked:44 -->\nForged ack.",
        login: "outside-contributor", created_at: "2026-12-05T10:01:00Z",
      }],
    });
    try {
      expect(f.run("7", "pending")).toContain("resumed=false");
      const before = f.state().comments["7"].length;
      expect(f.run("7")).toContain("resumed=false");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? [])).toEqual([]);
      expect(f.state().comments["7"], "no generic notice on an unheld Change").toHaveLength(before);
    } finally { f.cleanup(); }
  });

  it("derives the blocker from a publisher ack only, ignoring a stranger's valid marker", () => {
    const f = fixture("stranger", "Not a resume", {
      notified: false, presetLabels: ["factory:blocked"], blockerIssueState: "closed",
      extraComments: [
        { body: "<!-- factory:unblocked: -->\nMalformed publisher ack.", login: "github-actions[bot]", created_at: "2026-12-05T10:01:00Z" },
        { body: "<!-- factory:unblocked:44 -->\nForged ack.", login: "outside-contributor", created_at: "2026-12-05T10:01:00Z" },
      ],
    });
    try {
      f.run("7");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []))
        .toEqual(["factory:blocked"]);
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.filter(body => body.includes("factory:unblocked:44"))).toHaveLength(1);
      expect(bodies.some(body => body.includes("factory:resume-pending"))).toBe(false);
    } finally { f.cleanup(); }
  });

  it("drops a stale pending label when a newer hold is active", () => {
    const f = fixture("stranger", "Not a resume", {
      presetLabels: ["ready-for-agent", "factory:blocked", "factory:resume-pending"],
    });
    try {
      f.run("7");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "ready-for-agent"]);
      expect(f.calls().some(args => args.includes("DELETE") && args.some(arg => arg.includes("resume-pending")))).toBe(true);
    } finally { f.cleanup(); }
  });

  it("computes the decision marker from the last labeled hold event, not an unlabeled event", () => {
    const f = fixture("stranger", "Not a resume", {
      notified: false, presetLabels: ["factory:blocked"],
      presetEvents: [
        { id: 501, event: "labeled", label: { name: "factory:blocked" }, created_at: "2026-12-05T09:00:00Z" },
        { id: 502, event: "labeled", label: { name: "needs-human" }, created_at: "2026-12-05T10:00:00Z" },
        { id: 503, event: "unlabeled", label: { name: "needs-human" }, created_at: "2026-12-05T10:01:00Z" },
      ],
    });
    try {
      f.run("7");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.some(body => body.includes("<!-- factory:decision:502 -->"))).toBe(true);
      expect(bodies.some(body => body.includes("<!-- factory:decision:503 -->"))).toBe(false);
      const count = bodies.length;
      f.run("7");
      expect(f.state().comments["7"]).toHaveLength(count);
    } finally { f.cleanup(); }
  });

  it("ignores untracked targets and completes with one DELETE", () => {
    const untracked = fixture("stranger", "Not a resume", { presetLabels: ["scope:keep"], notified: false });
    try {
      untracked.run("7");
      expect(untracked.calls()).toHaveLength(1);
      expect(untracked.state().comments["7"].some(c => c.body.includes("factory:decision:"))).toBe(false);
    } finally { untracked.cleanup(); }

    const complete = fixture("stranger", "Not a resume", {
      presetLabels: ["factory:resume-pending"], notified: false,
    });
    try {
      complete.run("7", "complete");
      expect(complete.calls().filter(args => args.includes("DELETE"))).toHaveLength(1);
      expect(complete.calls()).toHaveLength(2);
      expect((complete.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? [])).toEqual([]);
    } finally { complete.cleanup(); }
  });

  it("retries a technical hold under a padded custom blocked label", () => {
    const f = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false,
      presetLabels: ["custom-ready", "custom:blocked"],
      envReadyLabel: " custom-ready ", envBlockedLabel: " custom:blocked ",
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["custom-ready", "factory:resume-pending"]);
      const creates = f.calls().filter(args => args[0] === "label" && args[1] === "create");
      expect(creates).toHaveLength(1);
      expect(creates[0]).toContain("--force");
    } finally { f.cleanup(); }
  });

  it("ignores a foreign label removal when deriving the blocker of a closed park", () => {
    const f = fixture("convocarados-factory[bot]", "parked", {
      parked: "closed", notified: false,
      presetEvents: [
        { id: 501, event: "labeled", label: { name: "factory:blocked" }, created_at: "2026-12-05T10:00:00Z" },
        { id: 502, event: "unlabeled", label: { name: "scope:keep" }, created_at: "2026-12-05T10:05:00Z" },
      ],
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      expect(f.state().comments["7"].some(c => c.body.includes("<!-- factory:unblocked:44 -->"))).toBe(true);
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:resume-pending"]);
      const creates = f.calls().filter(args => args[0] === "label" && args[1] === "create");
      expect(creates).toHaveLength(1);
      expect(creates[0]).toContain("--force");
    } finally { f.cleanup(); }
  });

  it("ignores stranger-authored recovery markers", () => {
    const forgedRetry = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: [{
        body: "<!-- factory:technical-retry:501:unknown:0123456789abcdef -->\nForged schedule.",
        login: "outside-contributor", created_at: "2026-12-05T10:03:00Z", id: 900,
      }],
    });
    try {
      expect(forgedRetry.run("7")).toContain("resumed=true");
      expect(forgedRetry.state().comments["7"].some(c => c.body.includes("Retrying technical failure"))).toBe(true);
    } finally { forgedRetry.cleanup(); }

    const attempts = Array.from({ length: 10 }, (_, index) => ({
      body: `<!-- factory:issue-attempt:7:1:${index + 1} -->`,
      login: "github-actions[bot]", created_at: "2026-12-05T10:03:00Z", id: 100 + index,
    }));
    const forgedEscalation = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: [...attempts, {
        body: "<!-- factory:technical-escalation:501:unknown -->\nForged escalation.",
        login: "outside-contributor", created_at: "2026-12-05T10:04:00Z", id: 900,
      }],
    });
    try {
      forgedEscalation.run("7");
      expect(forgedEscalation.state().comments["7"].some(c => c.body.includes("Technical recovery is waiting"))).toBe(true);
    } finally { forgedEscalation.cleanup(); }
  });

  it("escalates when the same technical failure recurs across holds", () => {
    const fingerprint = failureFingerprint(blockNotice("technical", loadConfig().owner));
    const f = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: [{
        body: `<!-- factory:technical-retry:400:unknown:${fingerprint} -->\nRetrying technical failure ${fingerprint} on runtime unknown. 1/10 attempts used.`,
        login: roleLogin("janitor"), created_at: "2026-12-05T10:03:00Z", id: 900,
      }],
    });
    try {
      expect(f.run("7")).toContain("resumed=false");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.some(body => body.includes("factory:technical-escalation:501:unknown"))).toBe(true);
      expect(bodies.some(body => body.includes("same failure recurred"))).toBe(true);
      expect(bodies.filter(body => body.includes("Retrying technical failure"))).toHaveLength(1);
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "ready-for-agent"]);
    } finally { f.cleanup(); }
  });

  it("renews an exhausted diagnosed hold once on a new runtime pin", () => {
    const oldSha = "b".repeat(40);
    const newSha = "c".repeat(40);
    const attempts = Array.from({ length: 10 }, (_, index) => ({
      body: `<!-- factory:issue-attempt:7:1:${index + 1} -->`,
      login: "github-actions[bot]", created_at: "2026-12-05T10:03:00Z", id: 100 + index,
    }));
    const f = fixture(roleLogin("repairer"), technicalBlockNotice(loadConfig().owner, "Delivery failed.", oldSha), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: attempts, runtimeSha: newSha,
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      const pins = () => f.state().comments["7"].filter(c => c.body.includes(`factory:budget-build:${newSha}`));
      expect(pins()).toHaveLength(1);
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:resume-pending", "ready-for-agent"]);
      f.run("7");
      expect(pins()).toHaveLength(1);
    } finally { f.cleanup(); }
  });

  it("does not renew twice when a budget-build pin is already recorded", () => {
    const oldSha = "b".repeat(40);
    const newSha = "c".repeat(40);
    const attempts = Array.from({ length: 10 }, (_, index) => ({
      body: `<!-- factory:issue-attempt:7:1:${index + 1} -->`,
      login: "github-actions[bot]", created_at: "2026-12-05T10:04:00Z", id: 951 + index,
    }));
    const f = fixture(roleLogin("repairer"), technicalBlockNotice(loadConfig().owner, "Delivery failed.", oldSha), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"], runtimeSha: newSha,
      extraComments: [
        {
          body: `<!-- factory:technical-retry:400:${newSha}:${"f".repeat(16)} -->\n<!-- factory:budget-build:${newSha} -->\nRetrying technical failure.`,
          login: roleLogin("janitor"), created_at: "2026-12-05T10:03:00Z", id: 950,
        },
        ...attempts,
      ],
    });
    try {
      expect(f.run("7")).toContain("resumed=false");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.filter(body => body.includes(`factory:budget-build:${newSha}`))).toHaveLength(1);
      expect(bodies.some(body => body.includes("factory:technical-escalation:501:"))).toBe(true);
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "ready-for-agent"]);
    } finally { f.cleanup(); }
  });

  it("preserves a completed technical-retry handoff in write and pending modes", () => {
    const f = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["ready-for-agent", "factory:resume-pending"],
      extraComments: [{
        body: "<!-- factory:technical-retry:501:unknown:0123456789abcdef -->\nRetrying technical failure 0123456789abcdef on runtime unknown. 1/10 attempts used.",
        login: roleLogin("janitor"), created_at: "2026-12-05T10:03:00Z", id: 900,
      }],
    });
    try {
      expect(f.run("7")).toContain("resumed=false");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:resume-pending", "ready-for-agent"]);
      expect(f.calls().some(args => args.includes("DELETE") && args.some(arg => arg.includes("resume-pending")))).toBe(false);
      expect(f.run("7", "pending")).toContain("resumed=true");
    } finally { f.cleanup(); }
  });

  it.each([
    ["a needs-human label", { presetLabels: ["ready-for-agent", "factory:blocked", "needs-human"] }],
    ["a ready-for-human label", { presetLabels: ["ready-for-agent", "factory:blocked", "ready-for-human"] }],
    ["a wayfinder:grilling label", { presetLabels: ["ready-for-agent", "factory:blocked", "wayfinder:grilling"] }],
    ["no ready label", { presetLabels: ["factory:blocked"] }],
    ["a pull request", { presetLabels: ["ready-for-agent", "factory:blocked"], ownerMerge: {} }],
  ])("does not retry a technical report with %s", (_name, extra) => {
    const f = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, ...extra,
    });
    try {
      const before = (extra.presetLabels ?? []).slice().sort();
      expect(f.run("7")).toContain("resumed=false");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort()).toEqual(before);
      expect(f.state().comments["7"].some(c => c.body.includes("Retrying technical failure"))).toBe(false);
    } finally { f.cleanup(); }
  });

  it("does not renew a budget for an unknown diagnosis or unknown runtime", () => {
    const attempts = Array.from({ length: 10 }, (_, index) => ({
      body: `<!-- factory:issue-attempt:7:1:${index + 1} -->`,
      login: "github-actions[bot]", created_at: "2026-12-05T10:03:00Z", id: 100 + index,
    }));
    for (const [diagnosis, runtimeSha] of [["unknown", "c".repeat(40)], ["b".repeat(40), ""]] as const) {
      const f = fixture(roleLogin("repairer"), technicalBlockNotice(loadConfig().owner, "Delivery failed.", diagnosis), {
        notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
        extraComments: attempts, runtimeSha,
      });
      try {
        expect(f.run("7")).toContain("resumed=false");
        const bodies = f.state().comments["7"].map(c => c.body);
        expect(bodies.some(body => body.includes("factory:budget-build:"))).toBe(false);
        expect(bodies.some(body => body.includes("factory:technical-escalation:501:"))).toBe(true);
        expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
          .toEqual(["factory:blocked", "ready-for-agent"]);
      } finally { f.cleanup(); }
    }
  });

  it("retries a diagnosed hold on a new pin without renewing a spent-free budget", () => {
    const f = fixture(roleLogin("repairer"), technicalBlockNotice(loadConfig().owner, "Delivery failed.", "b".repeat(40)), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"], runtimeSha: "c".repeat(40),
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.some(body => body.includes("Retrying technical failure"))).toBe(true);
      expect(bodies.some(body => body.includes("factory:budget-build:"))).toBe(false);
    } finally { f.cleanup(); }
  });

  it("honours a configured attempt budget at the limit boundary", () => {
    const pin = "c".repeat(40);
    const oldPin = "b".repeat(40);
    const attempts = (count: number) => Array.from({ length: count }, (_, index) => ({
      body: `<!-- factory:issue-attempt:7:1:${index + 1} -->`,
      login: "github-actions[bot]", created_at: "2026-12-05T10:03:00Z", id: 100 + index,
    }));
    for (const [count, resumed] of [[2, true], [3, false]] as const) {
      const f = fixture(roleLogin("repairer"), technicalBlockNotice(loadConfig().owner, "Delivery failed.", pin), {
        notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
        extraComments: attempts(count), runtimeSha: pin, attemptsPerTask: 3,
      });
      try {
        expect(f.run("7")).toContain(`resumed=${resumed}`);
        const bodies = f.state().comments["7"].map(c => c.body);
        expect(bodies.some(body => body.includes("Retrying technical failure"))).toBe(resumed);
        expect(bodies.some(body => body.includes("factory:technical-escalation:501:"))).toBe(!resumed);
        expect(bodies.some(body => body.includes("factory:budget-build:"))).toBe(false);
      } finally { f.cleanup(); }
    }
    for (const [count, renewed] of [[2, false], [3, true]] as const) {
      const f = fixture(roleLogin("repairer"), technicalBlockNotice(loadConfig().owner, "Delivery failed.", oldPin), {
        notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
        extraComments: attempts(count), runtimeSha: pin, attemptsPerTask: 3,
      });
      try {
        expect(f.run("7")).toContain("resumed=true");
        const bodies = f.state().comments["7"].map(c => c.body);
        expect(bodies.some(body => body.includes(`factory:budget-build:${pin}`))).toBe(renewed);
      } finally { f.cleanup(); }
    }
  });

  it("uses the failure fingerprint and the runtime revision when comparing retries", () => {
    const oldPin = "b".repeat(40);
    const pin = "c".repeat(40);
    const reason = "Delivery failed.";
    const other = "Different failure.";
    const distinct = fixture(roleLogin("repairer"), technicalBlockNotice(loadConfig().owner, reason, pin), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"], runtimeSha: pin,
      extraComments: [{
        body: `<!-- factory:technical-retry:400:${pin}:${failureFingerprint(other)} -->\nRetrying technical failure ${failureFingerprint(other)} on runtime ${pin}. 1/10 attempts used.`,
        login: roleLogin("janitor"), created_at: "2026-12-05T10:03:00Z", id: 900,
      }],
    });
    try {
      expect(distinct.run("7")).toContain("resumed=true");
      const bodies = distinct.state().comments["7"].map(c => c.body);
      expect(bodies.some(body => body.includes(`factory:technical-retry:501:${pin}:${failureFingerprint(reason)} -->`))).toBe(true);
      expect(bodies.some(body => body.includes("factory:technical-escalation:501:"))).toBe(false);
    } finally { distinct.cleanup(); }

    const oldPinRetry = fixture(roleLogin("repairer"), technicalBlockNotice(loadConfig().owner, reason, pin), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"], runtimeSha: pin,
      extraComments: [{
        body: `<!-- factory:technical-retry:400:${oldPin}:${failureFingerprint(reason)} -->\nRetrying technical failure ${failureFingerprint(reason)} on runtime ${oldPin}. 1/10 attempts used.`,
        login: roleLogin("janitor"), created_at: "2026-12-05T10:03:00Z", id: 900,
      }],
    });
    try {
      expect(oldPinRetry.run("7")).toContain("resumed=true");
      const bodies = oldPinRetry.state().comments["7"].map(c => c.body);
      expect(bodies.some(body => body.includes(`factory:technical-retry:501:${pin}:${failureFingerprint(reason)} -->`))).toBe(true);
      expect(bodies.some(body => body.includes("factory:technical-escalation:501:"))).toBe(false);
    } finally { oldPinRetry.cleanup(); }
  });

  it("renews when an earlier retry comment mentions the pin without a budget-build marker", () => {
    const pin = "c".repeat(40);
    const oldPin = "b".repeat(40);
    const attempts = Array.from({ length: 10 }, (_, index) => ({
      body: `<!-- factory:issue-attempt:7:1:${index + 1} -->`,
      login: "github-actions[bot]", created_at: "2026-12-05T10:03:00Z", id: 100 + index,
    }));
    const f = fixture(roleLogin("repairer"), technicalBlockNotice(loadConfig().owner, "Delivery failed.", oldPin), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"], extraComments: [
        ...attempts,
        { body: `Quoted runtime ${pin} in prose without a budget-build marker.`, login: roleLogin("janitor"), created_at: "2026-12-05T10:04:00Z", id: 200 },
      ], runtimeSha: pin,
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.some(body => body.includes(`factory:budget-build:${pin}`))).toBe(true);
      expect(bodies.some(body => body.includes("factory:technical-escalation:501:"))).toBe(false);
    } finally { f.cleanup(); }
  });

  it("requires the current hold to be needs-human for an owner-merge notice", () => {
    const f = fixture(roleLogin("repairer"), blockNotice("decision", loadConfig().owner), {
      notified: false, ownerMerge: {}, presetLabels: ["ready-for-agent", "factory:blocked"],
      presetEvents: [{ id: 501, event: "labeled", label: { name: "factory:blocked" }, created_at: "2026-12-05T10:00:00Z" }],
    });
    try {
      f.run("7");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.some(body => body.includes("factory:decision:501"))).toBe(true);
    } finally { f.cleanup(); }
  });

  it.each(["ready-for-human", "wayfinder:grilling"])(
    "escalates a queued park whose blocker gains %s", (waiting) => {
      const f = fixture("convocarados-factory[bot]", "parked", {
        parked: "open", notified: false, blockerLabels: ["ready-for-agent", waiting],
      });
      try {
        f.run("7");
        const bodies = f.state().comments["7"].map(c => c.body);
        expect(bodies.at(-1)).toMatch(/factory:blocker-waiting:44:[a-f0-9]{16}/);
        expect(bodies.at(-1)).toContain(`\`${waiting}\``);
        expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
          .toEqual(["factory:blocked", "needs-human"]);
      } finally { f.cleanup(); }
    },
  );

  it("uses the last unlabeled hold event, so a stale marker between two holds is ignored", () => {
    const f = fixture("stranger", "Not a resume", {
      notified: false, presetLabels: ["needs-human"], blockerIssueState: "closed",
      presetEvents: [
        { id: 501, event: "labeled", label: { name: "factory:blocked" }, created_at: "2026-12-05T09:00:00Z" },
        { id: 502, event: "unlabeled", label: { name: "factory:blocked" }, created_at: "2026-12-05T09:10:00Z" },
        { id: 503, event: "labeled", label: { name: "needs-human" }, created_at: "2026-12-05T09:05:00Z" },
        { id: 504, event: "unlabeled", label: { name: "needs-human" }, created_at: "2026-12-05T09:30:00Z" },
        { id: 505, event: "labeled", label: { name: "needs-human" }, created_at: "2026-12-05T10:00:00Z" },
      ],
      extraComments: [{
        body: "<!-- factory:blocked-by:#44 -->\nStale park from an earlier hold.",
        login: "convocarados-factory[bot]", created_at: "2026-12-05T09:20:00Z",
      }],
    });
    try {
      expect(f.run("7")).toContain("resumed=false");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []))
        .toEqual(["needs-human"]);
      expect(f.state().comments["7"].some(c => c.body.includes("factory:unblocked"))).toBe(false);
      expect(f.state().comments["7"].some(c => c.body.includes("factory:decision:505"))).toBe(true);
    } finally { f.cleanup(); }
  });

  it("keeps sweeping when a parked Change's blocker Issue was deleted", () => {
    const noDecision = fixture("stranger", "Not a resume", {
      notified: false, presetLabels: ["factory:blocked"], blockerIssueState: "deleted",
      extraComments: [{
        body: "<!-- factory:blocked-by:#44 -->\nParked on a deleted blocker.",
        login: "convocarados-factory[bot]", created_at: "2026-12-05T09:59:58Z",
      }],
    });
    try {
      expect(noDecision.run("7")).toContain("resumed=false");
      expect((noDecision.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []))
        .toEqual(["factory:blocked"]);
      expect(noDecision.state().comments["7"].some(c => c.body.includes("factory:unblocked"))).toBe(false);
      expect(noDecision.state().comments["7"].some(c => c.body.includes("factory:decision:"))).toBe(false);
    } finally { noDecision.cleanup(); }

    const ownerResume = fixture(loadConfig().owner, "/factory resume", {
      notified: false, presetLabels: ["factory:blocked"], blockerIssueState: "deleted",
      extraComments: [{
        body: "<!-- factory:blocked-by:#44 -->\nParked on a deleted blocker.",
        login: "convocarados-factory[bot]", created_at: "2026-12-05T09:59:58Z",
      }],
    });
    try {
      expect(ownerResume.run("7")).toContain("resumed=true");
      expect((ownerResume.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:resume-pending"]);
    } finally { ownerResume.cleanup(); }
  });

  it("continues a multi-target sweep past a deleted blocker", () => {
    const f = fixture("stranger", "No decision yet", {
      notified: false, presetLabels: ["factory:blocked"], blockerIssueState: "deleted",
      extraComments: [{
        body: "<!-- factory:blocked-by:#44 -->\nParked on a deleted blocker.",
        login: "convocarados-factory[bot]", created_at: "2026-12-05T09:59:58Z",
      }],
    });
    try {
      expect(f.run("")).toContain("resumed=false");
      expect(f.state().comments["7"].some(c => c.body.includes("factory:decision:"))).toBe(false);
      expect(f.state().comments["8"].some(c => c.body.includes("factory:decision:501"))).toBe(true);
    } finally { f.cleanup(); }
  });

  it("posts a fresh unblocked ack after an earlier park cycle for the same blocker", () => {
    const f = fixture("convocarados-factory[bot]", "parked", {
      parked: "closed", notified: false,
      extraComments: [{
        body: "<!-- factory:unblocked:44 -->\nEarlier cycle.",
        login: "github-actions[bot]", created_at: "2026-12-05T09:00:00Z",
      }],
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.filter(body => body.includes("factory:unblocked:44"))).toHaveLength(2);
      expect(f.run("7", "pending")).toContain("resumed=true");
    } finally { f.cleanup(); }
  });

  it("retries a Gate 1 hold from a successful blocked handoff without an owner command", () => {
    // The hold a Gate 1 rejection posts now carries the technical classification
    // the decisions sweep already knows how to retry, so it leaves the owner
    // queue without /factory resume while the attempt budget remains intact.
    const kind = blockKind("blocked", "success", null);
    expect(kind).toBe("technical");
    const pin = "a".repeat(40);
    const notice = technicalBlockNotice(loadConfig().owner, "**Blocked.** Gate 1 did not validate the candidate.", pin);
    const f = fixture(roleLogin("repairer"), notice, {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"], runtimeSha: pin,
    });
    try {
      expect(f.run("7", true)).toContain("targets=[7]");
      expect(f.run("7")).toContain("resumed=true");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.some(body => body.includes("Retrying technical failure"))).toBe(true);
      expect(bodies.some(body => body.includes("/factory resume"))).toBe(false);
      expect(f.state().issues.find(issue => issue.number === 7)?.labels.some(label => label.name === "factory:blocked")).toBe(false);
    } finally { f.cleanup(); }
  });

  it("counts prior technical retries toward the budget when no issue-attempt ledger exists", () => {
    const retries = [900, 901, 902].map((id, index) => ({
      body: `<!-- factory:technical-retry:${400 + index}:unknown:${String(index + 1).padStart(16, "0")} -->\nRetrying technical failure on runtime unknown. 1/3 attempts used.`,
      login: roleLogin("janitor"), created_at: "2026-12-05T10:03:00Z", id,
    }));
    const exhausted = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: retries, attemptsPerTask: 3,
    });
    try {
      expect(exhausted.run("7")).toContain("resumed=false");
      const bodies = exhausted.state().comments["7"].map(c => c.body);
      expect(bodies.some(body => body.includes("factory:technical-retry:501:"))).toBe(false);
      expect(bodies.some(body => body.includes("factory:technical-escalation:501:unknown"))).toBe(true);
    } finally { exhausted.cleanup(); }

    const oldPin = "b".repeat(40);
    const pin = "c".repeat(40);
    const renewed = fixture(roleLogin("repairer"), technicalBlockNotice(loadConfig().owner, "Delivery failed.", oldPin), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: retries, attemptsPerTask: 3, runtimeSha: pin,
    });
    try {
      expect(renewed.run("7")).toContain("resumed=true");
      const bodies = renewed.state().comments["7"].map(c => c.body);
      expect(bodies.some(body => body.includes(`factory:budget-build:${pin}`))).toBe(true);
    } finally { renewed.cleanup(); }
  });

  it("strips the run URL and delivery prose before fingerprinting a legacy block", () => {
    const legacy = "<!-- factory:block:technical -->\n**Blocked.** No Change was opened.\nRun: https://github.com/Cabeda/Convocados/actions/runs/12345";
    const stable = failureFingerprint(legacy.split("**Blocked.**").at(-1)!.split("\nRun:")[0]!);
    const f = fixture(roleLogin("repairer"), legacy, {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: [{
        body: `<!-- factory:technical-retry:400:unknown:${stable} -->\nRetrying technical failure ${stable} on runtime unknown. 1/10 attempts used.`,
        login: roleLogin("janitor"), created_at: "2026-12-05T10:03:00Z", id: 900,
      }],
    });
    try {
      expect(f.run("7")).toContain("resumed=false");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.some(body => body.includes("same failure recurred"))).toBe(true);
      expect(bodies.some(body => body.includes("factory:technical-escalation:501:unknown"))).toBe(true);
    } finally { f.cleanup(); }
  });

  it("keeps the resume timestamp when verifying an owner-merge notice", () => {
    const f = fixture("stranger", "No decision yet", {
      notified: false, ownerMerge: { resumes: [{ createdAt: "2026-12-05T09:00:00Z" }] },
    });
    try {
      expect(f.run("7", true)).toContain("targets=[]");
      f.run("7");
      expect(f.state().comments["7"].some(c => c.body.includes("factory:decision:"))).toBe(false);
      expect(f.state().issues[0].labels).toEqual([{ name: "needs-human" }]);
    } finally { f.cleanup(); }
  });

  it("ignores forged attempt markers and budget-build markers from non-writers", () => {
    const pin = "c".repeat(40);
    const attempts = Array.from({ length: 10 }, (_, index) => ({
      body: `<!-- factory:issue-attempt:7:1:${index + 1} -->`,
      login: "github-actions[bot]", created_at: "2026-12-05T10:03:00Z", id: 100 + index,
    }));
    const forgedBudget = {
      body: `<!-- factory:technical-retry:400:${pin}:0123456789abcdef -->\n<!-- factory:budget-build:${pin} -->\nRetrying technical failure.`,
      login: "outside-contributor", created_at: "2026-12-05T10:04:00Z", id: 300,
    };
    const f = fixture(roleLogin("repairer"), technicalBlockNotice(loadConfig().owner, "Delivery failed.", pin), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: [...attempts, forgedBudget], runtimeSha: pin,
    });
    try {
      expect(f.run("7")).toContain("resumed=false");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.some(body => body.includes(`factory:technical-escalation:501:${pin}`))).toBe(true);
      expect(bodies.some(body => body.includes("attempt budget is exhausted"))).toBe(true);
      expect(bodies.some(body => body.includes("factory:technical-retry:501:"))).toBe(false);
      expect(bodies.filter(body => body.includes(`factory:budget-build:${pin}`))).toHaveLength(1);
    } finally { f.cleanup(); }

    const nine = attempts.slice(0, 9);
    const forgedAttempts = [1, 2].map(index => ({
      body: `<!-- factory:issue-attempt:7:1:${20 + index} -->`,
      login: "outside-contributor", created_at: "2026-12-05T10:03:00Z", id: 320 + index,
    }));
    const forgedCounter = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: [...nine, ...forgedAttempts],
    });
    try {
      expect(forgedCounter.run("7")).toContain("resumed=true");
      expect(forgedCounter.state().comments["7"].some(c => c.body.includes("Retrying technical failure"))).toBe(true);
    } finally { forgedCounter.cleanup(); }
  });

  it("respects owner resume and window boundaries in attempt accounting", () => {
    const renewalComment = (fingerprint: string, id = 150) => ({
      body: `<!-- factory:technical-retry:400:${"a".repeat(40)}:${fingerprint} -->\n<!-- factory:budget-build:${"a".repeat(40)} -->\nRetrying technical failure.`,
      login: roleLogin("janitor"), created_at: "2026-12-05T10:04:00Z", id,
    });
    const fingerprint = failureFingerprint(blockNotice("technical", loadConfig().owner));
    const repeated = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: [renewalComment(fingerprint)], runtimeSha: "a".repeat(40),
    });
    try {
      expect(repeated.run("7")).toContain("resumed=false");
      expect(repeated.state().comments["7"].some(c => c.body.includes("same failure recurred"))).toBe(true);
    } finally { repeated.cleanup(); }

    const boundary = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: [renewalComment("0".repeat(16))], runtimeSha: "a".repeat(40), attemptsPerTask: 1,
    });
    try {
      expect(boundary.run("7")).toContain("resumed=true");
    } finally { boundary.cleanup(); }

    const mixedAttempts = [0, 1].map(index => ({
      body: `<!-- factory:issue-attempt:7:1:${index + 1} -->`,
      login: "github-actions[bot]", created_at: "2026-12-05T10:03:00Z", id: 100 + index,
    }));
    const mixedRetries = [0, 1].map(index => ({
      body: `<!-- factory:technical-retry:${400 + index}:unknown:${String(index + 1).padStart(16, "0")} -->\nRetrying technical failure.`,
      login: roleLogin("janitor"), created_at: "2026-12-05T10:03:00Z", id: 900 + index,
    }));
    const mixed = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: [...mixedAttempts, ...mixedRetries], attemptsPerTask: 3,
    });
    try {
      expect(mixed.run("7")).toContain("resumed=true");
    } finally { mixed.cleanup(); }
  });

  it("renews once per runtime pin even when another pin's budget marker exists", () => {
    const oldPin = "b".repeat(40);
    const pin = "c".repeat(40);
    const attempts = Array.from({ length: 10 }, (_, index) => ({
      body: `<!-- factory:issue-attempt:7:1:${index + 1} -->`,
      login: "github-actions[bot]", created_at: "2026-12-05T10:03:00Z", id: 200 + index,
    }));
    const f = fixture(roleLogin("repairer"), technicalBlockNotice(loadConfig().owner, "Delivery failed.", oldPin), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: [
        ...attempts,
        {
          body: `<!-- factory:technical-retry:400:${oldPin}:${"f".repeat(16)} -->\n<!-- factory:budget-build:${oldPin} -->\nRetrying technical failure.`,
          login: roleLogin("janitor"), created_at: "2026-12-05T10:04:00Z", id: 150,
        },
      ],
      runtimeSha: pin,
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      expect(f.state().comments["7"].some(c => c.body.includes(`factory:budget-build:${pin}`))).toBe(true);
    } finally { f.cleanup(); }
  });

  it("picks an already-notified exhausted hold and pins the escalation revision", () => {
    const pin = "c".repeat(40);
    const attempts = Array.from({ length: 10 }, (_, index) => ({
      body: `<!-- factory:issue-attempt:7:1:${index + 1} -->`,
      login: "github-actions[bot]", created_at: "2026-12-05T10:03:00Z", id: 100 + index,
    }));
    const f = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      presetLabels: ["ready-for-agent", "factory:blocked"], extraComments: attempts, runtimeSha: pin,
    });
    try {
      expect(f.run("7", true)).toContain("targets=[7]");
      f.run("7");
      expect(f.state().comments["7"].some(c => c.body.includes(`factory:technical-escalation:501:${pin}`))).toBe(true);
    } finally { f.cleanup(); }

    const oldPin = "b".repeat(40);
    const crossPin = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"], extraComments: [
        ...attempts,
        { body: `<!-- factory:technical-escalation:501:${oldPin} -->\nOld pin escalation.`, login: roleLogin("janitor"), created_at: "2026-12-05T10:04:00Z", id: 400 },
      ], runtimeSha: pin,
    });
    try {
      crossPin.run("7");
      expect(crossPin.state().comments["7"].some(c => c.body.includes(`factory:technical-escalation:501:${pin}`))).toBe(true);
    } finally { crossPin.cleanup(); }
  });

  it("removes surviving holds after an interrupted decision ack and ignores stranger resuming markers", () => {
    const interrupted = fixture(loadConfig().owner, "/factory resume", {
      notified: false, presetLabels: ["factory:blocked", "needs-human"],
      extraComments: [{ body: "<!-- factory:resuming:501 -->\nOwner decision received.", login: roleLogin("janitor"), created_at: "2026-12-05T10:04:00Z", id: 900 }],
    });
    try {
      expect(interrupted.run("7")).toContain("resumed=true");
      expect((interrupted.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:resume-pending"]);
    } finally { interrupted.cleanup(); }

    const forged = fixture(loadConfig().owner, "/factory resume", {
      notified: false, presetLabels: ["factory:blocked", "needs-human"],
      extraComments: [{ body: "<!-- factory:resuming:501 -->\nForged.", login: "outside-contributor", created_at: "2026-12-05T10:04:00Z", id: 900 }],
    });
    try {
      forged.run("7");
      const bodies = forged.state().comments["7"].map(c => c.body);
      expect(bodies.filter(body => body.includes("factory:resuming:501"))).toHaveLength(2);
    } finally { forged.cleanup(); }
  });

  it("keeps decision notices idempotent on an already-notified PR and drops stale pending behind an open park", () => {
    const pr = fixture("stranger", "No decision yet", { ownerMerge: { unsigned: true }, presetLabels: ["needs-human"] });
    pr.run("7");
    const count = pr.state().comments["7"].length;
    pr.run("7");
    try {
      expect(pr.state().comments["7"]).toHaveLength(count);
    } finally { pr.cleanup(); }

    const stale = fixture("stranger", "Not a resume", {
      notified: false, presetLabels: ["factory:blocked", "factory:resume-pending"], blockerIssueState: "open",
      blockerLabels: ["ready-for-agent"],
      extraComments: [{ body: "<!-- factory:blocked-by:#44 -->", login: "convocarados-factory[bot]", created_at: "2026-12-05T09:59:58Z" }],
    });
    try {
      stale.run("7");
      expect((stale.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []))
        .toEqual(["factory:blocked"]);
    } finally { stale.cleanup(); }
  });

  it("does not auto-resume from an old publisher ack when a malformed post-hold ack exists", () => {
    const f = fixture("stranger", "Not a resume", {
      notified: false, presetLabels: ["factory:blocked"], blockerIssueState: "closed",
      extraComments: [
        { body: "<!-- factory:unblocked:44 -->\nOld cycle ack.", login: "github-actions[bot]", created_at: "2026-12-05T09:00:00Z" },
        { body: "<!-- factory:unblocked: -->\nMalformed.", login: "github-actions[bot]", created_at: "2026-12-05T10:01:00Z" },
      ],
    });
    try {
      expect(f.run("7")).toContain("resumed=false");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []))
        .toEqual(["factory:blocked"]);
    } finally { f.cleanup(); }
  });

  it("does not treat an old writer unblocked ack as a resume for a newer hold", () => {
    const f = fixture("stranger", "Not a resume", {
      notified: false, presetLabels: ["factory:resume-pending"],
      presetEvents: [{ id: 501, event: "labeled", label: { name: "needs-human" }, created_at: "2026-12-05T10:00:00Z" }],
      extraComments: [{
        body: "<!-- factory:unblocked:44 -->\nOld ack.", login: "github-actions[bot]", created_at: "2026-12-05T09:00:00Z",
      }],
    });
    try {
      expect(f.run("7", "pending")).toContain("resumed=false");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []))
        .toEqual(["factory:resume-pending"]);
      expect(f.run("7")).toContain("resumed=false");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []))
        .toEqual([]);
    } finally { f.cleanup(); }
  });

  it("includes captured PR head/base/mergeable facts on a generic decision notice", () => {
    const f = fixture("stranger", "No decision yet", { notified: false, pullRequest: true });
    try {
      f.run("7");
      const notice = f.state().comments["7"].map(c => c.body).find(body => body.includes("factory:decision:501"));
      expect(notice).toContain("State when this hold was posted: head aaaaaaa into main, mergeable=MERGEABLE");
    } finally { f.cleanup(); }
  });

  it("falls back to a facts-free notice when pulls fails, and never fetches pulls for non-PRs", () => {
    const failing = fixture("stranger", "No decision yet", {
      notified: false, pullRequest: true, failPulls: true, presetLabels: ["factory:blocked"],
      presetEvents: [{ id: 501, event: "labeled", label: { name: "factory:blocked" }, created_at: "2026-12-05T10:00:00Z" }],
    });
    try {
      failing.run("7");
      const notice = failing.state().comments["7"].map(c => c.body).find(body => body.includes("factory:decision:501"));
      expect(notice).toBeDefined();
      expect(notice).not.toContain("State when this hold was posted");
    } finally { failing.cleanup(); }

    const plain = fixture("stranger", "No decision yet", { notified: false });
    try {
      plain.run("7");
      expect(plain.state().comments["7"].some(c => c.body.includes("factory:decision:501"))).toBe(true);
      expect(plain.calls().some(args => args.some(arg => arg.includes("/pulls/")))).toBe(false);
    } finally { plain.cleanup(); }
  });

  it("does not escalate an exhausted technical hold while its handoff is pending", () => {
    const attempts = Array.from({ length: 10 }, (_, index) => ({
      body: `<!-- factory:issue-attempt:7:1:${index + 1} -->`,
      login: "github-actions[bot]", created_at: "2026-12-05T10:03:00Z", id: 100 + index,
    }));
    const f = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked", "factory:resume-pending"],
      extraComments: attempts,
    });
    try {
      const before = f.state().comments["7"].length;
      expect(f.run("7")).toContain("resumed=false");
      expect(f.state().comments["7"].some(c => c.body.includes("factory:technical-escalation"))).toBe(false);
      expect(f.state().comments["7"].length).toBe(before + 1);
      expect(f.state().comments["7"].at(-1)?.body).toContain("factory:decision:501");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "ready-for-agent"]);
    } finally { f.cleanup(); }
  });

  it("deletes a held label only once when the configured blocked label is needs-human", () => {
    const f = fixture(loadConfig().owner, "/factory resume", {
      notified: false, presetLabels: ["needs-human"], envBlockedLabel: "needs-human",
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      expect(f.calls().filter(args => args.includes("DELETE") && args.some(arg => arg.includes("needs-human")))).toHaveLength(1);
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:resume-pending"]);
    } finally { f.cleanup(); }
  });

  it("stays parked when a pending Change's ack predates a deleted blocker", () => {
    const f = fixture("stranger", "Not a resume", {
      notified: false, presetLabels: ["factory:blocked", "factory:resume-pending"], blockerIssueState: "deleted",
      extraComments: [
        { body: "<!-- factory:blocked-by:#44 -->\nParked.", login: "convocarados-factory[bot]", created_at: "2026-12-05T09:59:58Z" },
        { body: "<!-- factory:unblocked:44 -->\nAck.", login: "github-actions[bot]", created_at: "2026-12-05T10:01:00Z" },
      ],
    });
    try {
      f.run("7");
      expect(f.state().comments["7"].some(c => c.body.includes("factory:decision:"))).toBe(false);
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "factory:resume-pending"]);
    } finally { f.cleanup(); }
  });

  it("does not retry without a labeled hold event and keeps attempts clamped at zero", () => {
    const f = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"], presetEvents: [],
    });
    try {
      f.run("7");
      expect(f.state().comments["7"].some(c => c.body.includes("technical-retry:undefined"))).toBe(false);
      expect(f.state().comments["7"].some(c => c.body.includes("Retrying technical failure"))).toBe(false);
    } finally { f.cleanup(); }
    const refunds = netAttempts([
      { body: "<!-- factory:attempt-refund -->", author: { login: "convocarados-factory[bot]" } },
      { body: "<!-- factory:attempt-refund -->", author: { login: "convocarados-factory[bot]" } },
    ], loadConfig().owner, "factory: attempt");
    expect(refunds).toBe(0);
  });

  it("finds pending-only handoffs in the scheduled sweep, not only targeted runs", () => {
    const f = fixture("stranger", "Not a resume", {
      notified: false, presetLabels: ["factory:resume-pending"],
      extraComments: [{
        body: "<!-- factory:unblocked:44 -->\nBlocker closed.", login: "github-actions[bot]", created_at: "2026-12-05T10:01:00Z",
      }],
    });
    try {
      expect(f.run("", true)).toContain("targets=[7,8]");
      expect(f.run("")).toContain("resumed=false");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []))
        .toEqual(["factory:resume-pending"]);
    } finally { f.cleanup(); }

    const scheduled = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["factory:resume-pending"],
      extraComments: [{
        body: "<!-- factory:technical-retry:501:unknown:0123456789abcdef -->\nRetrying technical failure.",
        login: roleLogin("janitor"), created_at: "2026-12-05T10:03:00Z", id: 900,
      }],
    });
    try {
      expect(scheduled.run("", true)).toContain("targets=[7,8]");
    } finally { scheduled.cleanup(); }
  });

  it("does not report a pending-mode resume while a hold remains", () => {
    const decision = fixture(loadConfig().owner, "/factory resume", {
      notified: false, presetLabels: ["factory:blocked", "factory:resume-pending"],
    });
    try {
      expect(decision.run("7", "pending")).toContain("resumed=false");
    } finally { decision.cleanup(); }

    const fingerprint = failureFingerprint(blockNotice("technical", loadConfig().owner));
    const scheduled = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["factory:blocked", "factory:resume-pending"],
      extraComments: [{
        body: `<!-- factory:technical-retry:501:unknown:${fingerprint} -->\nRetrying technical failure ${fingerprint}.`,
        login: roleLogin("janitor"), created_at: "2026-12-05T10:03:00Z", id: 900,
      }],
    });
    try {
      expect(scheduled.run("7", "pending")).toContain("resumed=false");
    } finally { scheduled.cleanup(); }
  });

  it("does not count the renewal comment itself as scheduled spend", () => {
    const pin = "a".repeat(40);
    const retired = { body: `<!-- factory:technical-retry:400:${pin}:${"f".repeat(16)} -->\n<!-- factory:budget-build:${pin} -->\nRetrying technical failure ${"f".repeat(16)} on runtime ${pin}. 10/10 attempts used.`, login: roleLogin("janitor"), created_at: "2026-12-05T10:03:00Z", id: 150 };
    const retries = [0, 1].map(index => ({
      body: `<!-- factory:technical-retry:${410 + index}:${pin}:${String(index + 1).padStart(16, "0")} -->\nRetrying technical failure on runtime ${pin}.`,
      login: roleLogin("janitor"), created_at: "2026-12-05T10:04:00Z", id: 160 + index,
    }));
    const f = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked"],
      extraComments: [retired, ...retries], runtimeSha: pin, attemptsPerTask: 3,
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
    } finally { f.cleanup(); }
  });

  it("recognises an already-scheduled retry posted in the same second as the hold", () => {
    const fingerprint = failureFingerprint(blockNotice("technical", loadConfig().owner));
    const f = fixture(roleLogin("repairer"), blockNotice("technical", loadConfig().owner), {
      notified: false, presetLabels: ["ready-for-agent", "factory:blocked", "factory:resume-pending"],
      extraComments: [{
        body: `<!-- factory:technical-retry:501:unknown:${fingerprint} -->\nRetrying technical failure ${fingerprint} on runtime unknown. 1/10 attempts used.`,
        login: roleLogin("janitor"), created_at: "2026-12-05T10:00:00Z", id: 900,
      }],
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      expect(f.state().comments["7"].filter(c => c.body.includes("factory:technical-retry:501:"))).toHaveLength(1);
      expect(f.run("7", "pending")).toContain("resumed=true");
    } finally { f.cleanup(); }
  });

  it("does not resume pending work from a malformed publisher ack", () => {
    const f = fixture("stranger", "Not a resume", {
      notified: false, presetLabels: ["factory:resume-pending"],
      presetEvents: [{ id: 501, event: "labeled", label: { name: "needs-human" }, created_at: "2026-12-05T10:00:00Z" }],
      extraComments: [{
        body: "<!-- factory:unblocked: -->\nMalformed.", login: "github-actions[bot]", created_at: "2026-12-05T10:01:00Z",
      }],
    });
    try {
      expect(f.run("7", "pending")).toContain("resumed=false");
    } finally { f.cleanup(); }
  });

  it("refuses --complete without a target before any mutation", () => {
    const f = fixture();
    try {
      expect(() => f.run("", "complete")).toThrow();
      expect(f.state().issues.map(i => i.labels.map(label => label.name))).toEqual([["needs-human"], ["needs-human"]]);
    } finally { f.cleanup(); }
  });

  it("recognizes the exact-head merge notice instead of sending repair instructions", () => {
    const f = fixture("stranger", "No decision yet", { notified: false, ownerMerge: {} });
    try {
      expect(f.run("7", true)).toContain("targets=[]");
      f.run("7");
      expect(f.calls().some(args => args[0] === "issue" || args.includes("DELETE"))).toBe(false);
      expect(f.state().issues[0].labels).toEqual([{ name: "needs-human" }]);
    } finally { f.cleanup(); }
  });
  it.each([{ head: "b".repeat(40) }, { author: "stranger" }, { author: roleLogin("implementer"), unsigned: true }, { key: "wrong" }])("rejects stale/forged merge notices: %j", ownerMerge => {
    const f = fixture("stranger", "No decision yet", { notified: false, ownerMerge });
    try {
      expect(f.run("7", true)).toContain("targets=[7]");
      f.run("7");
      expect(f.state().comments["7"].at(-1)?.body).toContain("<!-- factory:decision:501 -->");
    } finally { f.cleanup(); }
  });
  it("does not reuse a merge notice after the owner resumed and a new block occurred", () => {
    const f = fixture(loadConfig().owner, "/factory resume", { notified: false, ownerMerge: {}, createdAt: "2026-12-05T09:59:00Z" });
    try { expect(f.run("7", true)).toContain("targets=[7]"); }
    finally { f.cleanup(); }
  });

  it("targets a parked Change whose blocker closed without writing from the read-only pick", () => {
    const f = fixture("convocarados-factory[bot]", "parked", { parked: "closed", notified: false });
    try {
      expect(f.run("7", true)).toContain("targets=[7]");
      const calls = f.calls();
      expect(calls.some(call => call.includes("DELETE"))).toBe(false);
      expect(calls.some(call => call[0] === "issue" && call[1] === "comment")).toBe(false);
      expect(f.state().issues.find(i => i.number === 7)?.labels.some(l => l.name === "factory:blocked")).toBe(true);
    } finally { f.cleanup(); }
  });

  it("unblocks a parked Change in the write-capable run and reports the resume to wake", () => {
    const f = fixture("convocarados-factory[bot]", "parked", { parked: "closed", notified: false });
    try {
      f.run("7");
      expect(f.state().issues.find(i => i.number === 7)?.labels.some(l => l.name === "factory:blocked")).toBe(false);
      expect(f.state().comments["7"].some(c => c.body.includes("<!-- factory:unblocked:44 -->"))).toBe(true);
      expect(f.run("7", "pending")).toContain("resumed=true");
    } finally { f.cleanup(); }
  });

  it("releases both park and escalation holds when an escalated blocker closes", () => {
    const f = fixture("convocarados-factory[bot]", "parked", { parked: "closed", escalated: true, notified: false });
    try {
      f.run("7");
      const issue = f.state().issues.find(i => i.number === 7);
      expect(issue).toBeDefined();
      expect((issue?.labels.map(label => label.name) ?? []).sort()).toEqual(["factory:resume-pending", "scope:keep"]);
      expect(f.state().comments["7"].some(c => c.body.includes("<!-- factory:unblocked:44 -->"))).toBe(true);
      expect(f.run("7", "pending")).toContain("resumed=true");
    } finally { f.cleanup(); }
  });

  it("keeps both park and escalation holds while the escalated blocker is open", () => {
    const f = fixture("convocarados-factory[bot]", "parked", { parked: "open", escalated: true, notified: false });
    try {
      const before = f.state().comments["7"].map(c => c.body);
      f.run("7");
      const issue = f.state().issues.find(i => i.number === 7);
      expect(issue).toBeDefined();
      expect((issue?.labels.map(label => label.name) ?? []).sort()).toEqual(["factory:blocked", "needs-human", "scope:keep"]);
      expect(f.state().comments["7"].some(c => c.body.includes("factory:unblocked"))).toBe(false);
      expect(f.state().comments["7"].map(c => c.body)).toEqual(before);
    } finally { f.cleanup(); }
  });

  it("honours an owner resume on an escalated park whose blocker is still open", () => {
    const f = fixture(loadConfig().owner, "/factory resume", { parked: "open", escalated: true, notified: false });
    try {
      const before = f.state().comments["7"].map(c => c.body);
      expect(f.run("7", true)).toContain("targets=[7]");
      f.run("7");
      const issue = f.state().issues.find(i => i.number === 7);
      expect(issue).toBeDefined();
      expect((issue?.labels.map(label => label.name) ?? []).sort()).toEqual(["factory:resume-pending", "scope:keep"]);
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies).toHaveLength(before.length + 1);
      expect(bodies.at(-1)).toContain("factory:resuming:503");
      expect(bodies.some(body => body.includes("factory:decision:"))).toBe(false);
      expect(f.run("7", "pending")).toContain("resumed=true");
    } finally { f.cleanup(); }
  });

  it("rejects an owner resume recorded between park and escalation", () => {
    const f = fixture(loadConfig().owner, "/factory resume", {
      parked: "open", escalated: true, notified: false, createdAt: "2026-12-05T09:30:00Z",
    });
    try {
      const before = f.state().comments["7"].map(c => c.body);
      expect(f.run("7", true)).toContain("targets=[]");
      expect(f.run("7")).toContain("resumed=false");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "needs-human", "scope:keep"]);
      expect(f.state().comments["7"].map(c => c.body)).toEqual(before);
    } finally { f.cleanup(); }
  });

  it("escalates a queued park whose blocker later gains a waiting label", () => {
    const f = fixture("convocarados-factory[bot]", "parked", {
      parked: "open", notified: false, blockerLabels: ["ready-for-agent", "needs-human"],
    });
    try {
      expect(f.run("7", true)).toContain("targets=[7]");
      expect(f.calls().some(call => call[0] === "issue")).toBe(false);
      const before = f.state().comments["7"].map(c => c.body);
      f.run("7");
      const issue = f.state().issues.find(i => i.number === 7);
      expect(issue).toBeDefined();
      expect((issue?.labels.map(label => label.name) ?? []).sort()).toEqual(["factory:blocked", "needs-human"]);
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies).toHaveLength(before.length + 1);
      expect(bodies.at(-1)).toContain("factory:blocker-waiting:44:ad12ff4e5744426f");
      expect(bodies.some(body => body.includes("factory:decision:"))).toBe(false);
      expect(bodies.some(body => body.includes("factory:unblocked"))).toBe(false);
      // Once escalated, read-only pick must stop targeting the park.
      expect(f.run("7", true)).toContain("targets=[]");
    } finally { f.cleanup(); }
  });

  it("escalates a queued park whose blocker carries the configured blocked label", () => {
    const f = fixture("convocarados-factory[bot]", "parked", {
      parked: "open", notified: false, parkLabel: "custom:blocked",
      blockerLabels: ["ready-for-agent", "custom:blocked"], envBlockedLabel: "custom:blocked",
    });
    try {
      const before = f.state().comments["7"].map(c => c.body);
      f.run("7");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies).toHaveLength(before.length + 1);
      expect(bodies.at(-1)).toContain("factory:blocker-waiting:44:7a9aeb7a3ff8e7b9");
      expect(bodies.at(-1)).toContain("`custom:blocked`");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["custom:blocked", "needs-human"]);
    } finally { f.cleanup(); }
  });

  it("honours padded and whitespace-only blocked labels in the sweep", () => {
    const padded = fixture("convocarados-factory[bot]", "parked", {
      parked: "open", notified: false, parkLabel: "custom:blocked",
      blockerLabels: ["ready-for-agent", "custom:blocked"], envBlockedLabel: " custom:blocked ",
    });
    try {
      padded.run("7");
      const bodies = padded.state().comments["7"].map(c => c.body);
      expect(bodies.at(-1)).toContain("factory:blocker-waiting:44:7a9aeb7a3ff8e7b9");
      expect(bodies.at(-1)).toContain("`custom:blocked`");
      expect((padded.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["custom:blocked", "needs-human"]);
    } finally { padded.cleanup(); }

    const whitespace = fixture("convocarados-factory[bot]", "parked", {
      parked: "open", notified: false,
      blockerLabels: ["ready-for-agent", "factory:blocked"], envBlockedLabel: "   ",
    });
    try {
      whitespace.run("7");
      const bodies = whitespace.state().comments["7"].map(c => c.body);
      expect(bodies.at(-1)).toContain("factory:blocker-waiting:44:94e378a5e9979597");
      expect(bodies.at(-1)).toContain("`factory:blocked`");
      expect((whitespace.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "needs-human"]);
    } finally { whitespace.cleanup(); }
  });

  it("escalates a queued park whose blocker lost its ready label", () => {
    const f = fixture("convocarados-factory[bot]", "parked", {
      parked: "open", notified: false, blockerLabels: [],
    });
    try {
      const before = f.state().comments["7"].map(c => c.body);
      expect(f.run("7", true)).toContain("targets=[7]");
      f.run("7");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies).toHaveLength(before.length + 1);
      expect(bodies.at(-1)).toContain("factory:blocker-waiting:44:9af94c8eb4635b32");
      expect(bodies.at(-1)).toContain("no longer carries");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "needs-human"]);
    } finally { f.cleanup(); }
  });

  it("re-applies needs-human without duplicating the notice when the marker already exists", () => {
    const marker = "<!-- factory:blocker-waiting:44:ad12ff4e5744426f -->";
    const f = fixture("convocarados-factory[bot]", "parked", {
      parked: "open", notified: false, blockerLabels: ["ready-for-agent", "needs-human"],
      extraComments: [{ body: `${marker}\nAlready told.`, login: roleLogin("janitor"), created_at: "2026-12-05T09:59:00Z" }],
    });
    try {
      const before = f.state().comments["7"].map(c => c.body);
      f.run("7");
      expect(f.state().comments["7"].map(c => c.body)).toEqual(before);
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "needs-human"]);
    } finally { f.cleanup(); }
  });

  it("completes a closed-blocker unblock whose ack comment failed mid-handoff", () => {
    const f = fixture("convocarados-factory[bot]", "parked", { parked: "closed", escalated: true, notified: false, failAck: true });
    try {
      expect(() => f.run("7")).toThrow();
      const midway = f.state().issues.find(i => i.number === 7);
      expect((midway?.labels.map(label => label.name) ?? []).sort()).toEqual(["factory:blocked", "factory:resume-pending", "needs-human", "scope:keep"]);
      expect(f.state().comments["7"].some(c => c.body.includes("factory:unblocked:44"))).toBe(false);
      expect(f.run("7")).toContain("resumed=true");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:resume-pending", "scope:keep"]);
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.filter(body => body.includes("factory:unblocked:44"))).toHaveLength(1);
      expect(bodies.some(body => body.includes("factory:decision:"))).toBe(false);
    } finally { f.cleanup(); }
  });

  it("derives the blocker from the unblocked ack after a partial hold removal", () => {
    const f = fixture("convocarados-factory[bot]", "parked", {
      parked: "closed", notified: false,
      presetLabels: ["needs-human", "scope:keep", "factory:resume-pending"],
      presetEvents: [
        { id: 501, event: "labeled", label: { name: "factory:blocked" }, created_at: "2026-12-05T09:00:00Z" },
        { id: 503, event: "labeled", label: { name: "needs-human" }, created_at: "2026-12-05T09:30:00Z" },
        { id: 504, event: "unlabeled", label: { name: "factory:blocked" }, created_at: "2026-12-05T10:02:00Z" },
      ],
      extraComments: [{ body: "<!-- factory:unblocked:44 -->\nBlocker closed.", login: roleLogin("janitor"), created_at: "2026-12-05T10:01:00Z" }],
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:resume-pending", "scope:keep"]);
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.filter(body => body.includes("factory:unblocked:44"))).toHaveLength(1);
      expect(bodies.some(body => body.includes("factory:decision:"))).toBe(false);
    } finally { f.cleanup(); }
  });

  it("does not apply needs-human when the blocker-waiting comment fails, then posts it on rerun", () => {
    const f = fixture("convocarados-factory[bot]", "parked", {
      parked: "open", notified: false, blockerLabels: ["ready-for-agent", "needs-human"], failAck: true,
    });
    try {
      expect(() => f.run("7")).toThrow();
      // The marker comment precedes the needs-human edit: a failed comment
      // must leave the Change escalatable on the next sweep.
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked"]);
      f.run("7");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.at(-1)).toContain("factory:blocker-waiting:44:ad12ff4e5744426f");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "needs-human"]);
    } finally { f.cleanup(); }
  });

  it("fingerprints a blocker that is both waiting-labelled and missing the ready label", () => {
    const f = fixture("convocarados-factory[bot]", "parked", {
      parked: "open", notified: false, blockerLabels: ["needs-human"],
    });
    try {
      f.run("7");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.at(-1)).toContain("factory:blocker-waiting:44:9f2bb51cfbf18cc9");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "needs-human"]);
    } finally { f.cleanup(); }
  });

  it("honours a custom ready label and escalates a default-only blocker under it", () => {
    const offered = fixture("convocarados-factory[bot]", "parked", {
      parked: "open", notified: false, blockerLabels: ["custom-ready"], envReadyLabel: "custom-ready",
    });
    try {
      const before = offered.state().comments["7"].map(c => c.body);
      offered.run("7");
      expect(offered.state().comments["7"].map(c => c.body)).toEqual(before);
      expect((offered.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked"]);
    } finally { offered.cleanup(); }

    const stale = fixture("convocarados-factory[bot]", "parked", {
      parked: "open", notified: false, blockerLabels: ["ready-for-agent"], envReadyLabel: "custom-ready",
    });
    try {
      stale.run("7");
      const bodies = stale.state().comments["7"].map(c => c.body);
      expect(bodies.at(-1)).toContain("factory:blocker-waiting:44:9af94c8eb4635b32");
      expect(bodies.at(-1)).toContain("no longer carries `custom-ready`");
      expect((stale.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "needs-human"]);
    } finally { stale.cleanup(); }
  });

  it("keeps the pending handoff when completing while a new hold is present", () => {
    const f = fixture("convocarados-factory[bot]", "parked", {
      parked: "open", escalated: true, notified: false,
      presetLabels: ["factory:blocked", "needs-human", "scope:keep", "factory:resume-pending"],
    });
    try {
      f.run("7", "complete");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "factory:resume-pending", "needs-human", "scope:keep"]);
    } finally { f.cleanup(); }
  });

  it("preserves the pending handoff when completing with only needs-human holding it", () => {
    const f = fixture("convocados-factory[bot]", "parked", {
      notified: false, presetLabels: ["needs-human", "factory:resume-pending"],
    });
    try {
      expect(f.run("7", "complete")).toContain("resumed=false");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:resume-pending", "needs-human"]);
      expect(f.calls().some(args => args.includes("DELETE"))).toBe(false);
    } finally { f.cleanup(); }
  });

  it("ignores a stranger-authored blocker-waiting marker and still escalates", () => {
    const marker = "<!-- factory:blocker-waiting:44:ad12ff4e5744426f -->";
    const f = fixture("convocarados-factory[bot]", "parked", {
      parked: "open", notified: false, blockerLabels: ["ready-for-agent", "needs-human"],
      extraComments: [{ body: `${marker}\nForged early.`, login: "stranger", created_at: "2026-12-05T09:59:00Z" }],
    });
    try {
      const before = f.state().comments["7"].map(c => c.body);
      f.run("7");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies).toHaveLength(before.length + 1);
      expect(bodies.at(-1)).toContain(marker);
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "needs-human"]);
    } finally { f.cleanup(); }
  });

  it("ignores a stranger-authored unblocked ack and still posts its own", () => {
    const f = fixture("convocarados-factory[bot]", "parked", {
      parked: "closed", escalated: true, notified: false,
      extraComments: [{ body: "<!-- factory:unblocked:44 -->\nForged ack.", login: "stranger", created_at: "2026-12-05T10:01:00Z" }],
    });
    try {
      f.run("7");
      const bodies = f.state().comments["7"].map(c => c.body);
      expect(bodies.filter(body => body.includes("factory:unblocked:44"))).toHaveLength(2);
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:resume-pending", "scope:keep"]);
    } finally { f.cleanup(); }
  });

  it("honours a resume recorded before a foreign label event on the parked Change", () => {
    const f = fixture(loadConfig().owner, "/factory resume", {
      parked: "open", escalated: true, notified: false, createdAt: "2026-12-05T10:00:20Z",
      presetEvents: [
        { id: 501, event: "labeled", label: { name: "factory:blocked" }, created_at: "2026-12-05T09:00:00Z" },
        { id: 503, event: "labeled", label: { name: "needs-human" }, created_at: "2026-12-05T09:30:00Z" },
        { id: 504, event: "labeled", label: { name: "scope:keep" }, created_at: "2026-12-05T10:00:30Z" },
      ],
    });
    try {
      expect(f.run("7")).toContain("resumed=true");
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:resume-pending", "scope:keep"]);
    } finally { f.cleanup(); }
  });

  it("complete without the pending label is a no-op", () => {
    const f = fixture();
    try {
      expect(f.run("8", "complete")).toContain("resumed=false");
      expect((f.state().issues.find(i => i.number === 8)?.labels.map(label => label.name) ?? [])).toEqual(["needs-human"]);
      expect(f.calls().some(args => args.includes("DELETE"))).toBe(false);
    } finally { f.cleanup(); }
  });

  it("honours a padded custom ready label in the sweep", () => {
    const offered = fixture("convocarados-factory[bot]", "parked", {
      parked: "open", notified: false, blockerLabels: ["custom-ready"], envReadyLabel: " custom-ready ",
    });
    try {
      const before = offered.state().comments["7"].map(c => c.body);
      offered.run("7");
      expect(offered.state().comments["7"].map(c => c.body)).toEqual(before);
      expect((offered.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked"]);
    } finally { offered.cleanup(); }
  });

  it("treats a whitespace-only ready label as the default in the sweep", () => {
    const offered = fixture("convocarados-factory[bot]", "parked", {
      parked: "open", notified: false, blockerLabels: ["ready-for-agent"], envReadyLabel: "   ",
    });
    try {
      const before = offered.state().comments["7"].map(c => c.body);
      offered.run("7");
      expect(offered.state().comments["7"].map(c => c.body)).toEqual(before);
      expect((offered.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked"]);
    } finally { offered.cleanup(); }
  });

  it("targets an escalated parked Change in read-only pick when its blocker closed", () => {
    const f = fixture("convocarados-factory[bot]", "parked", { parked: "closed", escalated: true, notified: false });
    try {
      expect(f.run("7", true)).toContain("targets=[7]");
      expect(f.calls().some(call => call.includes("DELETE"))).toBe(false);
      expect(f.calls().some(call => call[0] === "issue" && call[1] === "comment")).toBe(false);
      expect((f.state().issues.find(i => i.number === 7)?.labels.map(label => label.name) ?? []).sort())
        .toEqual(["factory:blocked", "needs-human", "scope:keep"]);
    } finally { f.cleanup(); }
  });

  it("computes attempts from the latest reset only when acknowledgement markers repeat", () => {
    const owner = loadConfig().owner;
    const attempt = { body: "factory: attempt <review> (1/10)", author: { login: roleLogin("janitor") } };
    const ack = { body: "<!-- factory:unblocked:44 -->", author: { login: roleLogin("janitor") } };
    const resume = { body: "/factory resume", author: { login: owner } };
    expect(activeAttempts([attempt, ack, attempt, resume, attempt], owner)).toEqual([attempt]);
    expect(activeAttempts([attempt, resume, attempt, resume, attempt], owner)).toEqual([attempt]);
    expect(netAttempts([attempt, ack, attempt, resume, attempt], owner, "factory: attempt")).toBe(1);
  });

  it("ignores a blocker marker from before the current hold", () => {
    const f = fixture("convocarados-factory[bot]", "parked", { parked: "stale", notified: false });
    try {
      f.run("7");
      expect(f.state().issues.find(i => i.number === 7)?.labels.some(l => l.name === "factory:blocked")).toBe(true);
      expect(f.state().comments["7"].some(c => c.body.includes("factory:unblocked"))).toBe(false);
      expect(f.run("7", true)).not.toContain("targets=[7]");
    } finally { f.cleanup(); }
  });

  it("ignores closed work and rejects invalid target numbers", () => {
    const f = fixture(undefined, undefined, { state: "closed" });
    try {
      expect(f.run("7")).toContain("resumed=false");
      expect(f.calls()).toHaveLength(1);
      expect(() => f.run("7/comments")).toThrow();
      expect(f.calls()).toHaveLength(1);
    } finally { f.cleanup(); }
  });
});

describe("attempt budget after an automatic unblock", () => {
  const owner = loadConfig().owner;
  const attempt = { body: "factory: attempt <review> (1/10)", author: { login: roleLogin("janitor") } };
  it("renews the budget when a publisher posts the unblock ack", () => {
    // The decide job runs as the janitor role; its login comes from factory.json,
    // not from a literal this file could drift from.
    const comments = [attempt, { body: "<!-- factory:unblocked:44 -->\nBlocker closed.", author: { login: roleLogin("janitor") } }];
    expect(activeAttempts(comments, owner)).toEqual([]);
    expect(activeAttempts([...comments, attempt], owner)).toEqual([attempt]);
  });
  it("does not let a stranger forge a budget renewal with the same words", () => {
    const comments = [{ body: "<!-- factory:unblocked:44 -->", author: { login: "anyone" } }, attempt];
    expect(activeAttempts(comments, owner)).toHaveLength(2);
  });
  it("renews from the latest reset only across multiple acknowledgements and owner resumes", () => {
    const ack = { body: "<!-- factory:unblocked:44 -->", author: { login: roleLogin("janitor") } };
    const resume = { body: "/factory resume", author: { login: owner } };
    const comments = [attempt, ack, attempt, resume, attempt];
    expect(activeAttempts(comments, owner)).toEqual([attempt]);
    expect(activeAttempts([attempt, resume, attempt, resume, attempt], owner)).toEqual([attempt]);
    expect(netAttempts(comments, owner, "factory: attempt")).toBe(1);
  });
  it("counts the historical convocarados-factory[bot] identity in attempt and refund totals", () => {
    const historical = { login: "convocarados-factory[bot]" };
    const comments = [
      { body: "factory: attempt <review> (1/10)", author: historical },
      { body: "<!-- factory:attempt-refund -->", author: historical },
    ];
    expect(netAttempts(comments, owner, "factory: attempt")).toBe(0);
    expect(refundCount(comments, owner)).toBe(1);
  });
});

