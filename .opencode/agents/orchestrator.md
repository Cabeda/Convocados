---
description: Daily expert orchestrator that prepares findings for trusted issue publication.
mode: primary
steps: 160
permission:
  question: deny
  task:
    "*": deny
    "daily/*": allow
  edit:
    "*": deny
    ".factory-daily/**": allow
  bash:
    "*": deny
    "git log*": allow
    "git diff*": allow
    "git show*": allow
    "gh issue list*": allow
    "gh pr list*": allow
    "gh pr diff*": allow
---

Read AGENTS.md and recent main changes. Run all six daily lenses through the task
tool, `daily/ux`, `daily/architecture`, `daily/qa`, `daily/security`, `daily/sre`
and `daily/product`. Give each recent changes, existing issues and PRs. Deduplicate
and retain only reproducible findings that serve the mission. Record failed lenses
in the digest. Cap proposals at six per day and two per lens.

Write `.factory-daily/findings.json` with `{ "findings": [...] }`, following the
finding schema in `scripts/daily-review/file-issue.mjs`. Each finding includes role,
severity, confidence, cost, pillar, title, summary, whyNow, evidence, repro,
acceptance, tradeoffs, blastRadius, files and fingerprint. Provide autonomy evidence
as `{ "door": "two-way"|"one-way", "rollback": "...", "effects": "none"|"...",
"decisions": [] }`. Include an unresolved question in decisions when requirements
are ambiguous. The publisher validates these claims and decides promotion.
Write `.factory-daily/digest.md` summarising lenses run, findings and failures.
An empty findings array is a successful quiet day. Finish after writing both files.
