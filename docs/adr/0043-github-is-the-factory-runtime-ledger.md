# GitHub is the factory's runtime ledger; dex stays the planning ledger

> **Superseded in part (2026-12-05):** [ADR 0057](0057-owner-approved-bounded-factory-autonomy.md)
> replaces the human-only promotion rule below with owner-approved, validated expert
> publication. GitHub remains the sole tracker and runtime ledger.

> **Superseded in part (2026-12-01, #1994):** there is no planning ledger any more. The dex CLI
> and `.dex/tasks.jsonl` were removed, so GitHub Issues is the only tracker and the "two
> ledgers, one owner each" split below no longer exists — it could not be kept honest, because
> the CLI is not installed on any machine that writes. What still holds: the factory's runtime
> state (queue, Claim, Handoff, Blocked) lives in GitHub labels and comments, and promotion to
> `ready-for-agent` remained a human action at that point (later revised by ADR 0057).

The factory keeps all of its runtime state in GitHub — labels, claim comments, transcripts
— rather than in the repository's dex task file. dex is authoritative for human planning
(`.dex/tasks.jsonl`, synced to GitHub Issues); GitHub labels are authoritative for the
queue, the Claim, the Handoff, and Blocked.

The deciding factor is that the factory cannot write to dex. `dex` is a local CLI and is not
installed on the GitHub runner, so a machine-written issue could never be a dex task. Since
the ledger has to be something a stateless event-triggered run can read and write, and
since GitHub is also the only surface that emits the webhooks the factory reacts to, GitHub
wins. Two ledgers with one owner each is manageable; two writers on one ledger is not.

The cost is a documented exception to the "use dex for ALL task tracking" rule: Explorers
and the Sentinel file GitHub issues labelled `factory:explored`, and humans keep dex.
Promotion to `ready-for-agent` is always a human action, so the planning ledger stays under
human control even though the runtime ledger does not.
