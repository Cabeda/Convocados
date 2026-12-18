import { describe, expect, it } from "vitest";
import { intakeDecision } from "../../scripts/factory/intake.ts";

const ready = "ready-for-agent";
const blocked = "factory:blocked";
const owner = "Cabeda";
const original = {
  state: "open",
  user: { login: "cabeda", type: "User" },
  body: "## Summary\nFix the app.\n\n## Acceptance criteria\n- A test confirms the footer shows both version values.\n",
};
const decide = (issue = original) => intakeDecision(issue, owner, ready, blocked);

describe("owner issue intake", () => {
  it("queues a new owner issue with a checkable section", () => {
    expect(decide()).toBe("queue");
    expect(decide({ ...original, body: "## Testing Decisions\n- Verify the display on a round device." })).toBe("queue");
  });

  it("does not grant contributors, other bots, closed issues or PRs admission", () => {
    expect(decide({ ...original, user: { login: "contributor", type: "User" } })).toBe("untrusted");
    expect(decide({ ...original, user: { login: "cabeda", type: "Bot" } })).toBe("untrusted");
    expect(decide({ ...original, state: "closed" })).toBe("untrusted");
    expect(intakeDecision({ ...original, pull_request: {} }, owner, ready, blocked)).toBe("untrusted");
  });

  it("leaves human holds, sensitive work and explored findings alone", () => {
    for (const name of ["needs-human", "ready-for-human", "wayfinder:grilling", "wayfinder:map",
      "factory:explored", "security", "github_actions", blocked]) {
      expect(intakeDecision({ ...original, labels: [{ name }, { name: ready }] }, owner, ready, blocked)).toBe("held");
    }
  });

  it("does not queue a ready issue twice or mistake placeholders for a spec", () => {
    expect(intakeDecision({ ...original, labels: [{ name: ready }] }, owner, ready, blocked)).toBe("already-ready");
    expect(decide({ ...original, body: "## Acceptance criteria\n<!-- Add acceptance criteria here -->\n## Notes\nThis text is not a criterion." })).toBe("needs-spec");
    // Fixed-point stripping is load-bearing (CodeQL `<!--` residue): one pass
    // over this nested comment leaves `<!--zABCDEFGHIJ-->`, whose tail reads
    // as a substantive line and would queue a comment-only spec. Only the
    // loop reaches the empty, correctly declined body.
    expect(decide({ ...original, body: "## Acceptance criteria\n<!-<!--a-->-zABCDEFGHIJ-->\n" })).toBe("needs-spec");
    expect(decide({ ...original, body: "Just fix this." })).toBe("needs-spec");
  });
});

it("reads live GitHub state before labeling and does not admit a failed write", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "factory-intake-"));
  const event = join(dir, "event.json");
  const output = join(dir, "output");
  const log = join(dir, "gh.log");
  try {
    writeFileSync(event, JSON.stringify({
      action: "opened", sender: original.user, issue: { number: 2271 },
    }));
    writeFileSync(join(dir, "gh"), [
      "#!/usr/bin/env bash",
      'printf "%s\\n" "$*" >> "$CALLS"',
      'if [[ "$*" != *"--method POST"* ]]; then printf "%s" "$LIVE_ISSUE"; exit 0; fi',
      'exit "${WRITE_EXIT:-0}"',
    ].join("\n"), { mode: 0o755 });
    const run = (issue: object, extra: Record<string, string> = {}) => {
      writeFileSync(output, "");
      writeFileSync(log, "");
      const result = spawnSync(process.execPath, ["scripts/factory/intake.ts"], {
        encoding: "utf8",
        env: {
          ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_EVENT_PATH: event,
          GITHUB_REPOSITORY: "Cabeda/Convocados", GITHUB_OUTPUT: output, CALLS: log,
          LIVE_ISSUE: JSON.stringify(issue), FACTORY_PAUSED: "false",
          FACTORY_READY_LABEL: ready, FACTORY_BLOCKED_LABEL: blocked, ...extra,
        },
      });
      return { result, output: readFileSync(output, "utf8"), calls: readFileSync(log, "utf8") };
    };

    const accepted = run(original);
    expect(accepted.result.status).toBe(0);
    expect(accepted.output).toBe("queued=true\n");
    expect(accepted.calls.split("\n").slice(0, 2)).toEqual([
      "api repos/Cabeda/Convocados/issues/2271",
      "api repos/Cabeda/Convocados/issues/2271/labels --method POST -f labels[]=ready-for-agent --silent",
    ]);
    const held = run({ ...original, labels: [{ name: blocked }] });
    expect(held.output).toBe("");
    expect(held.calls).not.toContain("POST");
    // Padded custom ready var: intake resolves it through readyLabel()
    // (trim-then-default). An env-or-default revert would POST the padded
    // name and re-queue an already custom-ready issue.
    const padded = run(original, { FACTORY_READY_LABEL: " custom-ready " });
    expect(padded.output).toBe("queued=true\n");
    expect(padded.calls).toContain("labels[]=custom-ready");
    expect(padded.calls).not.toContain("labels[]= custom-ready ");
    const paddedHeld = run(
      { ...original, labels: [{ name: "custom-ready" }] },
      { FACTORY_READY_LABEL: " custom-ready " },
    );
    expect(paddedHeld.output).toBe("");
    expect(paddedHeld.calls).not.toContain("POST");
    // Whitespace-only: readyLabel() falls back to the default instead of
    // resolving to "" (an empty labels[]= would queue nothing).
    const whitespace = run(original, { FACTORY_READY_LABEL: "   " });
    expect(whitespace.output).toBe("queued=true\n");
    expect(whitespace.calls).toContain("labels[]=ready-for-agent");
    const whitespaceHeld = run(
      { ...original, labels: [{ name: ready }] },
      { FACTORY_READY_LABEL: "   " },
    );
    expect(whitespaceHeld.output).toBe("");
    expect(whitespaceHeld.calls).not.toContain("POST");
    // Blocked label resolves through blockedLabel() too: a padded custom
    // value must still hold, and whitespace-only must fall back to default.
    const paddedBlockedHeld = run(
      { ...original, labels: [{ name: "custom:blocked" }] },
      { FACTORY_READY_LABEL: " custom-ready ", FACTORY_BLOCKED_LABEL: " custom:blocked " },
    );
    expect(paddedBlockedHeld.output).toBe("");
    expect(paddedBlockedHeld.calls).not.toContain("POST");
    const whitespaceBlockedHeld = run(
      { ...original, labels: [{ name: blocked }] },
      { FACTORY_BLOCKED_LABEL: "   " },
    );
    expect(whitespaceBlockedHeld.output).toBe("");
    expect(whitespaceBlockedHeld.calls).not.toContain("POST");
    expect(run(original, { FACTORY_PAUSED: "true" }).calls).toBe("");
    const failed = run(original, { WRITE_EXIT: "1" });
    expect(failed.result.status).not.toBe(0);
    expect(failed.output).toBe("");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
