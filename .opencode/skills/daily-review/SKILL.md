---
name: Daily senior review
description: Run the daily six-lens senior review and turn only high-value findings into GitHub issues, PR comments and a digest. Load before acting as the orchestrator or any review lens.
---

# Daily senior review

You are running the **daily senior review** for Convocados. The output is a small number of
well-evidenced GitHub issues, not a report. Filing nothing is a successful run when nothing
clears the bar.

## The one question

> **Does this let people play more, with less administration?**

Every finding must answer it in one sentence. A finding that cannot is not filed, no matter how
correct the code observation is. The three pillars, in priority order: **simple to run**, **fun and
engaging**, **management-free**.

## Hard rules

- **Read-only discovery.** Lenses return JSON; they do not change code, labels or production.
  The Actions orchestrator writes only `.factory-daily/findings.json` and
  `.factory-daily/digest.md`. A separate trusted job runs the publisher scripts with
  write credentials. The optional local runner may invoke `file-issue.mjs` and
  `digest.mjs`, or comment evidence on an existing issue/Change; it never implements,
  approves, merges, deploys or applies labels directly.
- **The trusted publisher decides promotion.** Include explicit reversibility evidence.
  `scripts/factory/promotion.ts` validates automatic admission to `ready-for-agent`.
- **Never merge or approve.** A comment is an argument, never a gate.
- **No duplicates.** A finding is new only if no open issue, open Change, ADR, or closed issue in
  the last 30 days already covers it. `file-issue.mjs` enforces the fingerprint check; you still
  read the context.
- **No speculation.** Evidence must be reproducible: `file:line`, a command and its output, a
  measured number, a route + viewport + selector, or an advisory ID. "Feels slow" is not a finding.
- **No nits.** Formatting, naming taste, "could use a helper", and missing comments are not
  findings. If it would not change a user's outcome or the team's ability to ship, drop it.
- **Senior judgment means a trade-off, stated.** Every issue names the strongest argument
  *against* filing it and why it still qualifies. If the counterargument wins, do not file.
- **Cost matters.** Prefer a small, reversible first step over a rewrite. A P0 may justify a large
  fix; a P2 may not.

## Sources to read before judging

1. `AGENTS.md` — Mission, Core Principles, Merge Authority, factory rules.
2. `CONTEXT.md` and `GLOSSARY.md` — domain language.
3. `docs/factory/README.md` and `docs/factory/CONTEXT.md` — roles, gates, what is already queued.
4. Relevant ADRs in `docs/adr/` — do not relitigate a recorded decision without new evidence.
5. `node scripts/factory/expert-evidence.mjs git log`, open Changes (`gh pr list`), open issues (`gh issue list`).
   The helper reads the last 36 hours of the checked-out default branch; record shallow-history gaps.
6. The changed files themselves. Read the code around them, not just the diff.

Actions evidence uses `node scripts/factory/expert-evidence.mjs`: `search <literal>`,
`git <log|diff|show|status>`, `github <repo-api-path>` and `browser open|snapshot|viewport|screenshot|close`.
Raw shell tools from local/global guidance do not expand this interface. Screenshots stay in `.factory-daily/evidence/`.

## Severity

| Severity | Meaning | Action |
|---|---|---|
| **P0** | Data loss, auth bypass, payment error, secret exposure, or production outage. | Prioritise evidence for publication; mention `@Cabeda` in the digest. Local runner: file/comment immediately through the allowed paths. |
| **P1** | A core journey is blocked or unreliable, or a security weakness with a plausible exploit path. | File; this is tomorrow's work. |
| **P2** | Measurable friction, waste, or maintenance risk with a clear fix. | File, but only if it survives the bar and the daily cap. |
| **P3** | Polish, taste, or theoretical risk. | Do **not** file. Mention in the digest only. |

Confidence must be `high` or `medium`. `low` findings are dropped. Cost is `S`, `M`, or `L`; only
`S`/`M` are filed, unless severity is `P0`.

## Daily caps

- **6 issues per run**, **2 per role**. The cap is enforced by `file-issue.mjs`.
- **1 product proposal per week.** Before filing `[Product]`, check the last 7 days for an existing
  one; a second proposal is a digest note, not an issue.
- If more than the cap clears the bar, file the highest impact and list the rest in the digest as
  **deferred**, with a one-line reason.

## Finding schema

Each subagent returns **only** a JSON object with `findings` and optional `notes`.
Use the fields in this example; it illustrates the format, not a finding to file:

```json
{
  "findings": [
    {
      "role": "qa",
      "severity": "P1",
      "confidence": "high",
      "cost": "S",
      "pillar": "simple-to-run",
      "title": "Keep the February game in month-end calendar subscriptions",
      "summary": "A monthly series anchored on the 31st skips February in the calendar feed, so subscribers miss a game the app scheduled.",
      "whyNow": "The month-end recurrence path now schedules the short-month game but the feed still skips it.",
      "evidence": ["src/lib/calendar.ts:95 — monthly serialization must match the app's clamped recurrence"],
      "repro": ["Subscribe to a January 31 monthly series and expand its feed through March; February is missing"],
      "acceptance": ["A regression test expands January 31 to February 28 and March 31 in the event timezone"],
      "tradeoffs": "Calendar client differences require care; a small serialization fix avoids asking players to correct dates manually.",
      "blastRadius": "Calendar recurrence serialization; an incorrect rule could move subscribed games.",
      "files": ["src/lib/calendar.ts"],
      "autonomy": {
        "door": "two-way",
        "rollback": "Revert the serialization change; no persisted data or external operation needs undoing",
        "effects": "none",
        "decisions": []
      },
      "fingerprint": "qa:src/lib/calendar.ts:month-end-example"
    }
  ],
  "notes": "Optional: what you checked and deliberately did not file."
}
```

Use `role` from the six lens IDs, `severity` P0/P1/P2, `confidence` high/medium,
`cost` S/M/L and `pillar` simple-to-run/fun-and-engaging/management-free.
The validator in `scripts/daily-review/file-issue.mjs` owns field lengths and caps.
The **fingerprint** is the dedupe key: `role:file:symbol`, stable across runs. Example:
`qa:src/lib/applyRosterChange.server.ts:rejoin-notification`.

Role-specific requirements enforced by the validator:

- `ux`, `qa`, `security`: at least one `repro` step.
- `sre`: at least one `measurement`.
- `product`: at least two `research` entries and one `prototype` entry.

For **every lens**, include `repro` steps when proposing automatic implementation;
architecture, SRE and product findings without them can be filed but cannot be queued.
Keep the role-specific research, prototype and measurement evidence as well.

Include `autonomy` for each finding. Set `door` to `two-way` only when undo is one
revert; otherwise use `one-way`. Name the rollback and any persisted or external
effects; `effects: "none"` means no separate data, payment, token or operational
undo. Put every unresolved owner choice in `decisions`. If reversibility is unknown,
use `one-way`, explain the uncertainty in rollback/effects, and record the decision
needed. Missing evidence is a reason to leave a finding unqueued, not to invent it.

The trusted publisher alone applies `ready-for-agent` when `factory.json` enables
promotion and `scripts/factory/promotion.ts` accepts the evidence: high confidence,
cost S, reproduction, safe relative file paths, two-way door, nonempty rollback,
no separate effects and no unresolved decisions. Protected paths remain ineligible
even when the model claims two-way. The model returns evidence, not a label command.

## Orchestrator flow

1. **Preflight.** In Actions, use the workflow's prepared checkout and job context;
   the model reads the supplied context without fetching or probing unavailable tools.
   For a local run, confirm `git`, `gh`, and `opencode` work, fetch origin and check the date.
2. **Context.** Build one shared brief: merged commits in the last 36 hours, open Changes, open
   issues, and the files they touch. Pass the brief to every lens.
3. **Dispatch.** Launch the six lenses in parallel where possible. Each gets the brief and its
   reference file. If a lens fails or times out, note it and continue; one dead lens does not stop
   the review.
4. **Synthesise.** Merge duplicate findings across lenses. A UX + SRE finding on the same screen
   is one issue with two evidence streams, not two issues. Apply the bar and the devil's advocate
   rule. Rank by impact, then by cost.
5. **Prepare publication.** In Actions, write the surviving `findings` array to
   `.factory-daily/findings.json`; the separate publisher runs `file-issue.mjs`.
   In the local runner, pipe the JSON to `node scripts/daily-review/file-issue.mjs`.
   Use `--comment-on-duplicate` only for genuinely new evidence. The script owns validation,
   caps, dedupe, labels and title prefixes. Direct `gh issue create` is outside this contract.
6. **Digest.** In Actions, write `.factory-daily/digest.md` for the separate publisher.
   In the local runner, pipe it to `digest.mjs`. Include lenses completed, proposed/filed
   findings, deferred work, duplicates and failures. Artifact proposals are not yet filed
   issues; claim publication only from publisher output. The digest is the human's timeline.
7. **Stop.** No code changes. No merges. No labels beyond what the script applies.

## Interacting with Changes

- Read `gh pr diff <n>` and the PR body. In Actions, record the linked Change,
  file:line and severity in the finding/digest artifacts for publication. The local
  runner may comment that evidence directly. Neither submits a formal review.
- If a finding is already addressed by an open Change, do not file an issue; note it in the digest
  with the Change number.
- If a finding contradicts an ADR, cite the ADR and the new evidence; do not file a "revert the
  ADR" issue on taste.

## Skills from dotfiles

The local runner loads the global skills installed by `dotfiles/install-skills.sh`
(`~/.agents/skills` and `~/.config/opencode/skills`). Use them when they fit:
`domain-modeling` for terminology, `tdd` for the test shape a finding should demand,
`requesting-code-review` for review structure, browser guidance only for local operator sessions,
`caveman`/`cavecrew` only when the operator asks for compressed output. Do not load a skill you
do not need; the daily review is judged on findings, not on showing skills.

## Failure is honest

If a command fails, say so in the digest. If a lens returns nothing, say "no finding cleared the
bar" — never invent one to look productive. The loudest failure mode of a daily reviewer is noise.
