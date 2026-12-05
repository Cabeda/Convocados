# Owner-approved bounded factory autonomy

**Status:** Accepted, 2026-12-05. **Decision owner:** Cabeda.
**Supersedes in part:** [ADR 0043](0043-github-is-the-factory-runtime-ledger.md)'s
human-only promotion rule and [ADR 0045](0045-sentinel-advises-it-never-remediates.md)'s
blanket prohibition on automatic restarts. GitHub remains the runtime ledger, and the
Sentinel remains advisory.

Cabeda requested daily experts, automatic admission of reversible findings, conflict repair,
bounded outage recovery and owner escalation, starting with one App and allowing separate
role identities later. On 2026-12-05 he explicitly approved the staged bootstrap, rule
cutover and first reversible task: “Approve bootstrap, cutover and first task”. This records
that decision; it does not delegate future policy changes to a model. Constitution wording
ships separately in #2090 as the next bootstrap layer.

The trusted expert publisher may promote a finding to `ready-for-agent` only after validating
the evidence, reversibility, scope and budgets in `factory.json`. Cabeda may also queue work.
The implementing model cannot promote its own Issue. Delivery implements only that ready
queue. Reviewed Changes with green required checks on the exact head may merge automatically
only inside the two-way-door policy; changes to workflows, credentials, data or factory
authority remain owner merge decisions.

A deterministic operations controller may reserve one batch of restarts for the configured
web and scheduler services after bounded unhealthy probes and credential/executable preflight.
It preserves storage, defers during deployment and verifies health afterwards. While paused,
health monitoring and genuine outage notifications continue, but remediation stops. The
operator App's authenticated comments record its attempt; public comments cannot consume
that budget or suppress escalation. A blocked or ineffective recovery reports redacted
evidence and asks Cabeda for a decision. Only his exact `/factory resume` command renews the
attempt budget. Automatic rollback, scaling, deployment and migration are outside this runbook.

The trade-off is faster recovery and less owner administration in exchange for narrowly
bounded production authority. A second restart requires an owner decision, and a model never
receives the production write credentials. `factory.json` maps roles to one master identity
or separate Apps without changing these boundaries. The source-bound `Factory Review` check
and trusted signing/publication jobs provide independent review in single-App operation.
