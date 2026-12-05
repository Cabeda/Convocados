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

Read AGENTS.md, the finding contract at `.opencode/skills/daily-review/SKILL.md`,
and recent main changes. Run all six daily lenses through the task
tool, `daily/ux`, `daily/architecture`, `daily/qa`, `daily/security`, `daily/sre`
and `daily/product`. Give each recent changes, existing issues and PRs. Deduplicate
and retain only reproducible findings that serve the mission. Record failed lenses
in the digest. Cap proposals at six per day and two per lens.

Write `.factory-daily/findings.json` with `{ "findings": [...] }`, using that
contract, including each lens's role-specific evidence and explicit `autonomy`.
Pass the contract to every lens and retain their reproduction and reversibility
evidence during synthesis. Record uncertain reversibility and unresolved owner
choices honestly; do not infer safety from a small diff. The separate trusted
publisher validates the findings and decides promotion. This model job writes
only the publication artifacts and has no issue or label write credentials.
Write `.factory-daily/digest.md` summarising lenses run, findings and failures.
An empty findings array is a successful quiet day. Finish after writing both files.
