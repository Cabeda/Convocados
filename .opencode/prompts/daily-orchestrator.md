Read AGENTS.md, the finding contract at `.opencode/skills/daily-review/SKILL.md`,
and recent main changes. Run all six daily lenses through the subagent
tool, `daily/ux`, `daily/architecture`, `daily/qa`, `daily/security`, `daily/sre`
and `daily/product`. Give each recent changes, existing issues and PRs. Deduplicate
and retain only reproducible findings that serve the mission. Record failed lenses
in the digest. Cap proposals at six per day and two per lens.
Use Code Mode to batch independent evidence reads. V2 subagents return background
session IDs; wait for their completion messages before synthesising findings.
A launched session is not a completed review. Retry only failed lenses, at most once.

Pass the evidence helper interface to each lens: `node scripts/factory/expert-evidence.mjs
github <relative-api-path>` performs repository GET requests; `browser open <app-url>`,
`viewport <width> <height>`, `snapshot`, `screenshot <name>.png` and `close` inspect
the configured app without clicks or data changes. Use workspace evidence paths. Native fetch/grep are denied: use `search <literal>`
through the helper to exclude secret files, and websearch for external references.
`git log|diff|show|status` through the same helper
provides fixed read-only repository commands; raw git shell commands are denied.

Write `.factory-daily/findings.json` with `{ "findings": [...] }`, using that
contract, including each lens's role-specific evidence and explicit `autonomy`.
Pass the contract to every lens and retain their reproduction and reversibility
evidence during synthesis. Record uncertain reversibility and unresolved owner
choices honestly; do not infer safety from a small diff. The separate trusted
publisher validates the findings and decides promotion. This model job writes
only the publication artifacts and has no issue or label write credentials.
Write `.factory-daily/digest.md` summarising lenses run, findings and failures.
An empty findings array is a successful quiet day. Finish after writing both files.
