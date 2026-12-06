# Unattended delivery: remaining evidence, 6 December 2026

Research snapshot: 10:55–10:57 UTC; source is fetched `origin/main` at `62e8ceeaba562ddb0958605a48596bef17c5f6df`. Source line references below refer to that immutable commit. Live issue/PR/run states can advance. Scope is reversible work; owner-controlled infrastructure and dependency changes are identified separately.

## Conclusion and repair order

The master App supplies an identity and scoped access. It cannot supply missing orchestration or evidence contracts. Existing autonomous merges prove that the delivery lane works; operator rescues during this audit show that the whole lifecycle is not yet unattended.

| Order | Work | Why it blocks or slows delivery |
| --- | --- | --- |
| 1 | [#2110](https://github.com/Cabeda/Convocados/issues/2110), [#2168](https://github.com/Cabeda/Convocados/issues/2168) | Require complete acceptance evidence and execute phone unit tests before treating green as ready |
| 2 | [#2116](https://github.com/Cabeda/Convocados/issues/2116), [#2169](https://github.com/Cabeda/Convocados/issues/2169) | Recover completed work and publish its UI evidence without another implementation or manual reconstruction |
| 3 | [#2117](https://github.com/Cabeda/Convocados/issues/2117) | Prove all six daily experts completed with the evidence their lens requires |
| 4 | [#1717](https://github.com/Cabeda/Convocados/issues/1717) | Reconcile tested changes with releases, without duplicate Play publication |
| 5 | [#2152](https://github.com/Cabeda/Convocados/issues/2152), [#2049](https://github.com/Cabeda/Convocados/issues/2049), [#2052](https://github.com/Cabeda/Convocados/issues/2052) | Improve feedback, bounded worker throughput and a single operator view |
| 6 | [#2132](https://github.com/Cabeda/Convocados/issues/2132), [#2141](https://github.com/Cabeda/Convocados/issues/2141) | Extract the proven runtime and align legacy entrypoints after recovery is reliable |

These are implementation and verification tasks. They do not require another bot or blanket Administration permission. Owner merges for workflows, dependencies, authentication and other one-way doors remain intentional. Keep a single master identity, with scoped role tokens and separate unprivileged work/trusted publication, while making role overrides configurable.

## What this session established

- **Shipped: better diagnosis, not automatic recovery.** Merged [#2165](https://github.com/Cabeda/Convocados/pull/2165) distinguishes technical failures, concrete owner questions and unclassified holds. Classification cannot clear holds or renew budgets (`scripts/factory/block-report.ts:1–25`; `scripts/factory/decisions.ts:79–103`). The recorded audit covered 21 held issues, cleared stale technical/advisory holds, and closed obsolete/delivered [#1751](https://github.com/Cabeda/Convocados/issues/1751), [#1480](https://github.com/Cabeda/Convocados/issues/1480) and [#1388](https://github.com/Cabeda/Convocados/issues/1388) (`docs/factory/retros/2026-12-06-blocked-work.md:5–34`). Acceptance: replay failed-agent/partial-question handoffs and confirm technical notices, retained work and unchanged attempt/merge gates.
- **Shipped: actual queue admission and promotion.** The trusted publisher validates evidence, deduplicates fingerprints, recovers daily publication counters and promotes high-confidence, small, reproducible two-way work with no unresolved decisions (`scripts/daily-review/file-issue.mjs:213–249,277–330`; `scripts/factory/promotion.ts:11–19`). FIFO/duplicate-PR checks and an actionable-PR cap exist (`scripts/factory/admission.ts:76–122`). Acceptance: a valid fresh finding enters the queue once, while duplicate/one-way/unresolved-decision findings cannot acquire autonomous authority.
- **Shipped: repair serialization and freshness.** Selection redispatches a canonical PR before spending an attempt; repair runs hold a per-PR lock (`.github/workflows/factory-fix-loop.yml:53–82,89–116,206–260`). Publication rejects changed head, owner-resume generation, or latest attempt run (`scripts/factory/repair-state.ts:13–16,28–56`). Acceptance: race event/manual repair and move the head during validation; only the current generation may publish and stale work stays retained.
- **Shipped: exact-head independent review.** Reviewer publication re-reads head, drops superseded reviews, signs head plus verdict, and publishes the source-bound check (`.github/workflows/factory-reviewer.yml:315–403`). Merge verifies configured reviewer identity/signature, current head, checks and two-way paths (`scripts/factory/automerge-eligibility.ts:303–321,337–379`). Acceptance: new push, forged author, replayed refusal signature and absent check each block merging.
- **CodeQL is active cutover work, not an unimplemented replacement plan.** [#2166](https://github.com/Cabeda/Convocados/pull/2166) merged; [no-upload validation 47639297486](https://github.com/Cabeda/Convocados/actions/runs/47639297486) succeeded in JavaScript/TypeScript, Python and Actions. [#2159](https://github.com/Cabeda/Convocados/issues/2159) records separate owner cutover approval. Run [47640709187](https://github.com/Cabeda/Convocados/actions/runs/47640709187) was cancelled; replacement [47640930327](https://github.com/Cabeda/Convocados/actions/runs/47640930327) succeeded with real rendered `Analyze (...)` jobs for all three languages. Root verified production analyses 2327408254 (JavaScript/TypeScript), 2327405130 (Python) and 2327405010 (Actions), all bound to `62e8ceea`, with no processing errors. There are zero open alerts; the nine JavaScript findings correspond to existing dismissals, so this is not a claim of zero findings. Default setup is disabled, advanced activation is true, and branch rules compare unchanged. Remaining qualification: wrapper-only draft [#2167](https://github.com/Cabeda/Convocados/pull/2167) must receive its real required check and then close unmerged. Do not equate cancelled superseded execution with failed preparation.

## Prioritized remaining gaps

### P0 — Conditional approval still bypasses mandatory evidence (#2110, open)

Observed failure: [#2110](https://github.com/Cabeda/Convocados/issues/2110) records a signed approval on #2109 despite mandatory real-calendar imports remaining an owner pre-merge step; a manual hold prevented automatic acceptance. The owner later explicitly accepted alternative automated evidence. The missing contract is enforcing that decision, not requiring manual validation for every reversible change. Current trusted publisher accepts the model's `approve|refuse` file and nonempty prose without structured mandatory-criterion outcomes (`.github/workflows/factory-reviewer.yml:334–367,397–403`). The signature proves origin/freshness, not completion of acceptance evidence.

Acceptance: drive the real trusted publisher with `approve` plus one unverified mandatory criterion; it must produce a merge-blocking result and concrete owner notification, spend no code-repair attempts on human-only validation, and accept explicitly owner-approved alternative evidence. A complete two-way review must still merge normally ([#2110 acceptance](https://github.com/Cabeda/Convocados/issues/2110)).

### P1 — Retained repair validation cannot resume independently (#2116, open)

Observed failure: [#2116](https://github.com/Cabeda/Convocados/issues/2116) names run 47557393752/artifact 15949109986: implementation existed, but missing E2E infrastructure prevented publication. Current workflow retains the bundle yet gates publication on the original round result and labels unsuccessful rounds `needs-human`; its dispatch inputs provide PR/kick, not retained-artifact validation (`.github/workflows/factory-fix-loop.yml:41–51,404–415,457–490,507–531`). Fixed prerequisites and generation guards do not implement validation-only continuation.

Acceptance: inject a validation-infrastructure failure after a completed repair, fix infrastructure, and resume the exact retained bundle with zero model calls. Reject foreign/mismatched/stale artifacts, reconcile current main safely, rerun the unchanged full applicable gate, keep validation read-only and publication separately privileged, and bound durable validation retries ([#2116](https://github.com/Cabeda/Convocados/issues/2116)).

### P1 — Daily success does not prove complete evidence (#2117, open)

Primary retained evidence: [47589531518 / artifact 15962586984](https://github.com/Cabeda/Convocados/actions/runs/47589531518), `digest.md`, sections Lenses, Failures and evidence gaps, Counts. All six returned, Product was quiet, but four lacked repository/issue-helper evidence; UX lacked screenshots and SRE lacked live measurements. The run nevertheless succeeded. [#2117's later log correction](https://github.com/Cabeda/Convocados/issues/2117) identifies parent requests containing disallowed wrappers/pipes/redirections and `pwd`; it does not prove a bare allowed helper call fails in every child. QA/Product used the helper successfully.

Current preflight loads runtime rules and evaluates them with a local matcher; it does not invoke each permitted native tool path (`scripts/factory/expert-runtime.mjs:39–47,65–80`; `scripts/factory/opencode-permissions.mjs:7–21`). Failed-only retry is a prompt instruction, while the workflow requires only findings/digest files before trusted publication (`.opencode/prompts/daily-orchestrator.md:5–9,19–27`; `.github/workflows/factory-daily.yml:39–61,89–94`). No durable per-lens completion/degradation gate is enforced there.

Acceptance: exact bare helper calls execute through every real lens tool path under pinned V2; wrapper commands and secret/product/Git writes remain denied. Persist per-lens evidence/completion state, notify degraded coverage after partial publication, retry only failed lenses within a durable budget, and prove a live six-lens complete/no-findings run with dedupe/day caps preserved ([#2117](https://github.com/Cabeda/Convocados/issues/2117)).

Related concrete contract gap: dynamic-route brackets are rejected in `files`/fingerprints, and the retained digest records substituting supporting paths. Promotion checks the supplied path list, so it must retain the actual affected routes (`scripts/daily-review/file-issue.mjs:40–41,89–98`; `scripts/factory/promotion.ts:13–19`). Acceptance: `[id]` paths survive validation/rendering/deduplication and one-way classification examines the real changed surface ([#2117](https://github.com/Cabeda/Convocados/issues/2117)).

### P1 — Evidence publication still required operator completion (#2169, open)

[#2112](https://github.com/Cabeda/Convocados/pull/2112) is now **merged**, with 41 passing checks at inspection; its comments record a resumed repair and owner's later screenshot-publication handoff. This is a delivered feature, not a remaining feature defect. Generic body publication has shipped (`scripts/factory/round-publication.ts:24–39`), but that writer validates sections/closing references and publishes Markdown; it does not upload screenshot assets. Repair packaging retains only `.factory-handoff/` (`.github/workflows/factory-fix-loop.yml:457–464`).

Acceptance: a UI repair carries before/after images through retained artifacts, trusted asset publication and final PR URLs without operator reconstruction; verify those URLs resolve before final review. Re-running the trusted publisher must neither lose evidence nor duplicate assets. Tracked in [#2169](https://github.com/Cabeda/Convocados/issues/2169); no universal screenshot-publication implementation was found in the inspected writer/workflows ([#2112](https://github.com/Cabeda/Convocados/pull/2112)).

### P1 — Phone Android CI compiles tests without executing them (#2168, open)

Root verified `.github/workflows/test.yml:478–483` invokes `:app:compileDebugUnitTestKotlin`; it does not invoke `:app:testDebugUnitTest`. Wear explicitly executes unit and screenshot tests (`:525–531`). This is a validation gap, not evidence that current phone behavior is broken. Local targeted verification for the MockK repair executed 7 phone and 22 Wear tests successfully, but those local results do not replace a required CI execution contract.

Acceptance: execute the applicable phone suite in the required CI path, prove a failing assertion makes CI fail, then restore and verify passing reports. Stabilize the Compose/Robolectric harness without deleting assertions, excluding failures or weakening thresholds. Preserve Wear tests and report measured latency. Track implementation in [#2168](https://github.com/Cabeda/Convocados/issues/2168).

### P1 — Delivery recovery remains a separate missing step (#1717, open)

[#1717](https://github.com/Cabeda/Convocados/issues/1717) now has technical holds removed and an explicit owner-directed implementation plan. Current Release starts after successful main CI or manual dispatch, serializes `release-main`, but has no automatic recovery trigger and checkout does not explicitly bind `workflow_run.head_sha` (`.github/workflows/release.yml:3–25,37–41`). Tag reuse exists (`:134–145`). Latest five inspected Release runs succeeded; skipped historical runs alone do not prove a currently stranded commit ([latest inspected success](https://github.com/Cabeda/Convocados/actions/runs/47639923417)).

Acceptance: under the release lock, re-read current main/exact-SHA CI/tag/covering-release state; recover only an untagged, tested candidate lacking a successful/active covering release within 15 minutes. Duplicate events/tagged reruns must not issue another Android/Play publication. This workflow change requires owner merge; it is not an unanswered product choice or suitable for a role denied workflow edits ([#1717's current plan](https://github.com/Cabeda/Convocados/issues/1717)).

### P2 — GitOps has one real command, not a general feedback channel (#2152, open)

The current controller recognizes exact standalone `/factory resume` from the configured owner, only for tracked blocked/pending work. It durably acknowledges resume and preserves pending wake recovery (`scripts/factory/decisions.ts:9–13,30–41,58–95`; `.github/workflows/factory-decisions.yml:94–138`). Ordinary feedback, mentions, status/queue/hold/improve commands are not implemented by that parser ([#2152](https://github.com/Cabeda/Convocados/issues/2152)).

Acceptance: command ID/actor/target/state/run receipts survive duplicate delivery and dispatch failure; owner feedback reaches implementation and acceptance/review context; new feedback holds merging until resolved on a freshly checked/reviewed head. Unauthorized/malformed input and unsupported human/fork targets cannot acquire write/merge authority ([#2152](https://github.com/Cabeda/Convocados/issues/2152)).

### P2 — The configured cap is an admission snapshot, not a global worker reservation

`concurrentChanges=1` is configured, but admission counts recent actionable open PRs, excludes stale/held/draft PRs, and manual dispatch skips FIFO (`factory.json:limits`; `scripts/factory/admission.ts:63–73,104–122,150–151,179`). Issue workflow locks are per issue; repair locks are per PR; heartbeat suppresses waiting runs rather than reserving capacity for every running role (`.github/workflows/factory-issue.yml:25–32`; `.github/workflows/factory-fix-loop.yml:65–82`; `scripts/factory/wake.sh:35–51`). These are real controls, but do not establish a strict cap across unpublished implementations and concurrent repairs.

Acceptance: concurrently dispatch two issues before either opens a PR, alongside an existing repair; demonstrate the intended maximum concurrent model work and durable admission reservations. This is a source-derived proof gap, not an observed cap-overrun incident. Preserve FIFO, duplicate-PR avoidance and owner-only waiting release (`src/test/factory-admission.test.ts:25–133`).

### P2 — Dependabot repair remains outside the factory lane

[#2096](https://github.com/Cabeda/Convocados/pull/2096) required direct operator conflict repair after Dependabot refused rebase and recreation left the head unchanged. At inspection it is open at `c04f4967a546be56f3b0eb12fc979d7586ec5d5d`, no failed checks, two pending. Both repair selection and explicit workflow resolution accept only `factory/*` (`scripts/factory/next-fix.ts:48–54`; `.github/workflows/factory-fix-loop.yml:227–233`). `/factory resume` therefore cannot repair this branch.

Acceptance, if dependency maintenance is in unattended scope: an authorized dependency-only recovery preserves adjacent main versions, publishes on the existing PR and requires fresh checks/review; failed recreation has a bounded fallback and visible terminal status. Dependencies remain owner-merge changes, so this is not evidence that the reversible feature lane itself is absent (`scripts/factory/automerge-eligibility.ts:231`; [#2096](https://github.com/Cabeda/Convocados/pull/2096)).

### P3 — Portability and legacy host execution are unfinished, not prerequisites for today's hosted lane

[#2132](https://github.com/Cabeda/Convocados/issues/2132) remains open. `FACTORY_CONFIG` and master/per-role identity resolution exist (`scripts/factory/config.mjs:5–18`), but runtime still embeds main/factory paths and Convocados defaults (`scripts/factory/automerge-eligibility.ts:343–346`; `scripts/factory/next-review.ts:65`; `scripts/factory/wake.sh:25–27`). Acceptance: the same pinned runtime passes an independent fixture with different owner, bots, default branch and gates, plus inspectable upgrade/rollback; prioritize concrete recovery gaps before extraction.

[#2141](https://github.com/Cabeda/Convocados/issues/2141) remains open: local runner selects global `opencode`, legacy `daily-review`, `--auto`, and separate local state/lock (`scripts/daily-review/run.sh:14–25,33–36,83–95,110–119`). `--auto` is supported; runtime/policy divergence is the gap. Timer installation was not inspected. Acceptance: fake-command regression proves pinned shared execution or thin workflow dispatch, dry-run/error propagation and cross-entrypoint dedupe; inspect installed timers before claiming migration/retirement.

## Throughput and the one-minute objective

Repeated complete pre-push suites, base refreshes and duplicate reviews serialize delivery. The #2166 history includes two approvals on the same head, and a refusal that missed an already recorded owner decision. That supports better scheduling and complete decision context; it does not prove a stale approval was accepted. Exact-head signing and merge guards remain necessary.

Measure queue time, applicable-gate execution, model review time, repair rework and release delay separately. Keep a fast required result for provably unaffected changes, cache immutable inputs, cancel superseded work, and reuse evidence only when its input/provenance contract remains valid. Preserve security coverage and the measurement ratchet. A universal hard one-minute completion guarantee is not established by this audit; remote queues and full security/Android execution can exceed it. Use [#2049](https://github.com/Cabeda/Convocados/issues/2049) for review throughput and [#2052](https://github.com/Cabeda/Convocados/issues/2052) for operator visibility.

## Exit criteria for unattended two-way delivery

A complete trial must show daily finding → validated admission → implementation → applicable executed gates → independent exact-head review → bounded repair/conflict recovery → signed merge → release of the tested artifact → healthy service. Inject recoverable failures in fixtures or an isolated test repository and prove recovery without operator edits or fresh implementation when a validated retained patch exists. Do not induce a production outage merely to demonstrate the loop.

Record every intervention and its reason. Owner decisions must contain a concrete unresolved choice; technical recovery exhaustion must preserve work and explain the failed recovery. For portability, keep repository commands, paths, bot identities, gates, health/deploy adapters and limits in a validated consumer configuration, with the same trust boundaries tested against a second fixture repository. A new repository should import a pinned runtime and configure adapters, not copy a second evolving factory.

## Evidence limits

Read live issue bodies/comments, four PR snapshots, workflow run/job metadata, retained daily digest, and explicit source files on fetched main. No models, tests, production changes, workflow dispatches or GitHub mutations were performed; no credentials, stashes, private secret files or `docs/factory/master-bot.md` were read. Source/runtime analysis establishes implemented predicates, not successful end-to-end operation. The missing-control acceptance tests above are proposed falsifiable checks, not tests claimed to have passed.

Unattended reversible delivery therefore has real admission, repair and review machinery, but still depends on operator intervention at the evidenced recovery/coverage/evidence boundaries. The three production CodeQL scans have passed; the wrapper-only proof remains in progress and must be read back before claiming final qualification ([#2159](https://github.com/Cabeda/Convocados/issues/2159); [production run](https://github.com/Cabeda/Convocados/actions/runs/47640930327)).
