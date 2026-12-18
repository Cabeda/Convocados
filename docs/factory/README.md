# The Delivery Factory

Automation that turns Issues into ready-to-prod Changes, and watches for work nobody has
asked for. It merges only a **two-way door** — a Change whose undo is one revert, Reviewed and
green — and nothing else. See *Merging* below.

The contract lives in [`AGENTS.md`](../../AGENTS.md) (Mission, Core Principles, Merge
Authority, The Delivery Factory). The vocabulary lives in
[`CONTEXT.md`](./CONTEXT.md). Decisions live in `docs/adr/`.

When adapting the factory to another codebase or preparing a shared runtime, read
[the extraction interface](portability.md) for configuration and repository-specific adapters.

## Master identity rollout

`factory.json` defines identities, role permission profiles, concurrency and autonomous scope.
The [master bot setup guide](master-bot.md) covers GitHub App registration, required review
checks, activation, recovery and migration to separate role identities. Daily expert artifacts
are validated before issue publication. Delivery drains the ready queue and the integrator
repairs conflicts under the same attempt budget. Owner decisions resume through `/factory resume`.
The owner-approved authority and the superseded manual-only policies are recorded in
[ADR 0057](../adr/0057-owner-approved-bounded-factory-autonomy.md).

Operations verifies health with up to six probes, ten seconds apart, including after deployment.
It defers incident notifications during active deployment jobs; a genuine outage still opens an
incident while paused. Before restarting, it checks both service credentials and `flyctl`, then
reserves one attempt immediately before the first restart. A failed preflight consumes no restart
attempt. Failures are recorded with credentials redacted and require an owner decision before
retrying; an authenticated `/factory resume` renews the budget and notification.

## The loop

```
factory:explored Issue (evidence only; not queued)
  → trusted publisher validates promotion, or Cabeda triages
  → ready-for-agent Issue
  → Factory: reproduce, implement, Gate 1, fresh delivery token, open Change
  → Gate 2 (GitHub CI) and independent Reviewer
  → findings or red CI: Fixer on the same branch (≤3 rounds), then owner decision
  → Merge gate: green + exact-head approval + two-way door → merged
  → Cabeda merges a one-way door
```

Nothing above is "done". Every path ends at a human, at **Blocked**, or — for a two-way door that
is green and approved — at the Merge gate, which is still a human's policy expressed as code.

The legacy `factory-fix.yml` explored-Issue worker is retired from scheduling and the
heartbeat. Its old definition remains disabled during rollout. A finding that fails promotion
stays in the backlog; `factory:explored` alone starts no implementation. Review repairs still
run through `factory-fix-loop.yml`. The separate authority update is [#2090](https://github.com/Cabeda/Convocados/pull/2090).

## Gates

**GATE 1 is the pre-push hook, and it is web-only.** It runs the cheap checks first —
`pnpm lint` (errors **and** the warning cap, which lives on the script so CI enforces the
same number), `pnpm test:route-coverage` (fails on any untested route),
`pnpm check:feature-parity`, `pnpm check:play-listing`, `pnpm check:play-screenshots`,
`pnpm audit --audit-level high`, gitleaks over the pushed commits, and semgrep (warn-only) —
then `pnpm typecheck` and the suite with coverage. `src/test/gate-parity.test.ts` fails if
that hook and `scripts/factory/gate.sh` disagree about the cheap set, so "GATE 1 passed" has
one meaning. The slow gates stay out of the hook: run `pnpm test:e2e` and the Gradle
`:app`/`:wear` builds yourself before handing a Change back. GATE 2 is GitHub CI, which
repeats GATE 1 and adds Playwright, the Android builds and Lighthouse.

A Change over **400 changed lines or 20 files** is **approved as-is over the advisory cap**
(GATE 1 warns and proceeds; owner, 2026-12-10). The factory splits when splitting is coherent
and approves as-is otherwise — size is never an owner decision, not least because the cap
counts the repair fixes and tests a review demanded on top of the original slice. Never
silently truncate. The one exception a Change may claim without being split: a
change and the test harness that re-encodes its invariant are one unit, because neither half
is correct alone. Claim it in the PR body rather than silently exceeding. The cap governs a
**factory Change** (one ticket); a human-driven integration wave PR may exceed it only when
every ticket merged into it individually stayed under the cap — and the wave PR description
must **list the merged ticket PR numbers**, so the claim is checkable rather than prose. On a
wave: run targeted tests after each merge and the full suite **once** at the end of the
wave — re-running everything per merge re-pays for merging, not for the work, and CI is the
backstop.

`pnpm audit` sits in GATE 1 deliberately: a fresh CVE in a transitive dependency is not
repairable by editing our code, so it must fail fast as Blocked instead of burning the CI
loop.

## Models: provider-agnostic fallback chain

`runtime.modelChain` in `factory.json` is the factory's ordered `provider/model`
list (currently OpenCode Go's Muse Ember, then DeepSeek V4.1 Flash). It is
provider-agnostic by construction: an entry is whatever `/models` shows after
connecting a provider — OpenCode Go, a ChatGPT Plus/Pro sign-in (the Codex
sign-in methods count against the plan, no API key), or Claude Agent on top of
a local Claude Code login (`claude auth login` first). Moving the factory to
another subscription is reordering this list and pointing the `FACTORY_MODEL`
repo variable at the new head — workflows pass it as `--model`, and it must
name the chain head.

`.opencode/plugins/model-fallback.js` enforces the chain in every session
started from this checkout (project plugins load automatically; the pure
rules live in `scripts/factory/model-chain.mjs` and are unit-tested). On an
availability failure (429/408/5xx/overload/timeout) it cools the model down
for five minutes and switches the session to the next healthy entry — any
provider. Per-request routing back to the head happens only within one
provider (the resolve hook cannot cross providers), so a cross-provider
fallback stays selected for that session; the next run starts at the head
again. A model missing from the catalog fails before any request and cannot
be rescued by the chain — entries must be models `/models` actually lists.

Configuration precedence, highest first (see `scripts/factory/config.mjs`):

1. **`FACTORY_*` env vars** — includes GitHub repository variables, which
   workflows bind into the job env (`vars.FACTORY_MODEL` → `FACTORY_MODEL`).
   Empty values count as unset. Mapped keys: `FACTORY_MODEL_CHAIN` (whole
   chain, comma-separated), `FACTORY_MODEL` (replaces only the chain head,
   keeping committed fallbacks), `FACTORY_CONCURRENT_CHANGES`,
   `FACTORY_ATTEMPTS_PER_TASK`, `FACTORY_ISSUES_PER_DAY`, `FACTORY_OWNER`.
   Admission knobs (`FACTORY_MAX_IN_FLIGHT`, `FACTORY_ACTIVE_HOURS`, label
   overrides) and the `FACTORY_PAUSED` kill switch are env-only by design.
2. **`factory.yaml`** at the project root — the canonical committed policy,
   parsed by a dependency-free subset parser (`scripts/factory/factory-yaml.mjs`)
   because several jobs run with no install step.
3. **`factory.json`** — legacy fallback when no yaml exists, and for
   `FACTORY_CONFIG` targets that still speak JSON.

## Roles

Each role is a **primary agent** in `.opencode/agents/` — primary, because the action's
`agent:` input only accepts primary agents — selected per workflow.

| Agent | Trigger | May | May not |
|---|---|---|---|
| `fixer` | Review findings or a red required check on an existing `factory/*` Change (`factory-fix-loop.yml`) | reproduce, edit, commit, gate and push to that branch within the repair budget | open a second Change, implement unpromoted findings, merge, label, touch a human branch |
| `factory` | Issue labelled `ready-for-agent` | edit, commit, write the handoff artifact | push, open a Change, merge, release, label, touch a human branch (the `deliver` job pushes and opens the Change with a token minted after the run) |
| `reviewer` | `pull_request` (a person's), `schedule`, `workflow_dispatch` (the `relay` job starts one when the App pushes a new head) | comment, mark findings for the Fixer, write its verdict | approve; push; edit anything but the verdict; review a Change it cannot reach |
| `explorer-performance`, `explorer-bugs`, `explorer-security`, `explorer-design` | **No workflow runs them.** The agent files exist (`.opencode/agents/explorer-*.md`) and describe what they may do; nothing schedules them. The `factory:explored` Issues the Fixer drains come from `sweeper` and from the daily review (`.opencode/commands/daily-review.md`), which a person starts | read, file Issues | edit code, label Issues |
| `sweeper` | `schedule` (`factory-sweep.yml`) | read the open Change list, file one evidenced Issue per stuck Change, comment once | edit code, push, adopt work, queue anything |
| `janitor` | `schedule` (housekeeping) and the heartbeat (`wake`, no agent) | reclaim stale Claims, delete `factory/*` branches whose Change is gone, comment on stale `factory:review` Changes; `blocked-nudge.ts` asks once about a Blocked Issue after seven quiet days | edit code, merge, open Issues, touch a human branch |
| `sentinel` | **No agent workflow.** `.opencode/agents/sentinel.md` describes the advisory role; the separate operator controller monitors production | read Fly + `/api/health`, file incident, page | **change anything in production** |
| `operator` | Five-minute operations schedule, completed Release or manual dispatch | verify health, defer during deployment, execute one preflighted restart batch, report redacted failures and ask Cabeda when blocked (ADR 0057) | repeat a reserved attempt without owner resume, remediate while paused, roll back, scale, migrate |

There is no Repairer. A red Gate on a factory Change is answered by a round of the Fixer in repair
mode (`factory-fix-loop.yml`, ten rounds per Change): `next-fix.ts` counts a failing required
check as a reason for a round, and a failed `check_suite` on a `factory/*` branch kicks one. The
separate `factory-repairer.yml` never ran — its filter compared the PR number with the Issue
number in `factory/<issue>-work`, so it was false for every suite — and it was removed rather than fixed, because two workflows for one job is how the first went unnoticed.

The **Merge gate** is not an agent and has no row above: it is `factory-merge.yml` plus
`scripts/factory/factory-merge-run.ts`, because a merge decision must be reproducible. It merges
what `decideFactoryMerge` allows and nothing else.

`sweeper` is the inverse of the fix loop: it finds broken Changes instead of fixing them, and its
authority stops at an Issue. It runs on a schedule rather than a `pull_request` trigger on purpose —
a run started by a Dependabot PR receives no repository secrets, so the App token could not be
minted and the role would fail on precisely the machine-authored Changes it exists to notice. It
labels what it finds `factory:explored` like any Explorer. A stuck Change's remedy stays on
that Change. Findings remain evidence-only until Cabeda queues them or the trusted expert
publisher validates promotion under `factory.json`; the implementing model cannot promote itself.

## Operator status

Run `pnpm factory:status` from the checkout with a signed-in GitHub CLI. It
lists open PRs by review state, ready issues that can enter admission, ready
issues already held or linked to a Factory PR, and the oldest waiting item.
It reads the configured reviewer's check on the current PR head; an approval
in this view is not merge eligibility. The command does not start workflows,
edit GitHub, or require a model or the Factory App signing key.

## Files

```
.opencode/agents/*.md          # roles: frontmatter = model, steps, permission
.opencode/prompts/*.txt        # system prompts, referenced by {file:...}
.opencode/skills/*/SKILL.md    # gates, metric integrity, issue contract
.github/workflows/factory-*.yml
scripts/factory/gate.sh        # Gate 1, sequential, the single source of truth
scripts/factory/attempt.ts     # Attempt counter, read from labels/comments
docs/explorations/<focus>/     # Explorer memory
```

The gate lives in a script, not in a prompt. A prompt can be ignored; a script that exits
non-zero cannot. Every rule about measurements lives in `AGENTS.md` and is enforced by that
script, and the two must be changed in the same PR.

## Merging: the two-way door

A machine merges only what a human could undo by reverting one commit. That is the whole rule, and
it is a list of paths, not a judgement: `scripts/factory/automerge-eligibility.ts` names every
**one-way door** — migrations, schema, auth and token handling, workflows, `AGENTS.md`,
dependencies, the Android build, deploy config, the scheduler, the measurement — and
`factory-merge.yml` merges nothing that contains one.

Three conditions, all required:

- **the required Checks are green on the head** (`CI` and its members, `Analyze
  (javascript-typescript)`, `PR Links Issue` — a missing check is not a pass);
- **the Reviewer's verdict is `approve` and names that exact head** — the merge reads the marker,
  not the job status, because a scheduled review's check attaches to the default branch, not the PR;
- **the Change is not behind its base and not a draft** — a green run on a stale base proves
  nothing about the base it lands on (#1256).

The merge uses `--match-head-commit`, so a push between the decision and the merge cannot land
untested code.

**Single-App cutover requires owner setup.** Delivery creates Changes with the configured
installation token. GitHub refuses a formal review by that same App. The dependent
[review publisher PR #2086](https://github.com/Cabeda/Convocados/pull/2086) supplies the signed,
source-bound `Factory Review` check. Keep delivery paused until that publisher is installed
and the owner completes the rule cutover, preserving CI and security checks while disabling
native self-approval requirements for shared-App operation.

The corresponding `AGENTS.md` authority update ships separately in
[PR #2090](https://github.com/Cabeda/Convocados/pull/2090). The setup guide is supplied by
[PR #2089](https://github.com/Cabeda/Convocados/pull/2089).

## Enforcement

Permissions are `deny`-first, last-match-wins, in the agent frontmatter. See
ADR 0046 for the reasoning and ADR 0048 for the token.

```yaml
permission:
  question: deny              # no human is attached; asking stalls until timeout
  external_directory: deny    # stay inside this checkout
  doom_loop: deny             # 3 identical tool calls = stuck; this is the loop guard
  task: { "*": deny }         # no delegation, so read-only really is read-only
  edit:
    "*": allow
    ".github/workflows/**": deny
    ".github/CODEOWNERS": deny
  bash:
    "*": allow
    "gh pr merge*": deny
    "git push --no-verify*": deny
    "git push origin main*": deny
    "git push origin factory/*": allow
```

Non-negotiable workflow settings: `share: false` (defaults to `true` on public repos),
`use_github_token: true`, and on every `schedule` workflow an explicit
`contents: write` + `pull-requests: write` + `issues: write`.

## States

Three labels, no hidden memory. A process may die between any two of these and the next run
reads the truth from GitHub.

| Label | Meaning |
|---|---|
| `ready-for-agent` | Queued by Cabeda, owner issue intake, or the validated expert publisher. |
| `factory:review` | Awaiting Cabeda. The Factory's only success state. |
| `factory:blocked` | Budget spent or target unreachable. Waits for a human. |
| `factory:explored` | Evidenced finding, awaiting triage or validated promotion; implementation requires `ready-for-agent`. |
| `wayfinder:grilling` | Spec not yet implementable — needs a grilling session first. **Not** queued. |

A hold records its kind in the notice: `technical` (a failed round, including a
rejected Gate 1), `decision` (a bounded owner question), or `factory:blocked-by:#n`
(an unrelated blocker). Only `decision` asks the owner; a technical hold is
retried by the decisions sweep within the existing attempt budget and escalates
with evidence when that budget is spent. A successful blocked handoff with no
owner question is technical — an unclassified hold is only a legacy notice.

New owner-authored issues with an Acceptance Criteria, Testing Decisions, or
Verification section containing a substantive line (10+ characters) are queued
on opening. Public submissions, existing human
holds, and expert findings do not get implementation rights from intake. An approved
maintainer can still add `ready-for-agent` after triage. The label is the durable queue
entry; only an admitted issue starts implementation, at the existing FIFO and capacity
limits. Pause and merge authority are unchanged.

Queue order: oldest first. The `dex:priority-1` → `-2` → `-3` labels still sitting on older
Issues are legacy and ignored. A Claim is a comment
on the Issue; the next run reads claims before selecting, and a stale claim is reclaimed
after its run's own timeout.

Budgets: 10 Attempts per Gate, 6 per Issue, 500k tokens per Issue, 5M per day. `steps` in
the agent frontmatter caps in-run iteration; `scripts/factory/attempt.ts` caps it across
runs. Spending a Budget ends the run as **Blocked** with evidence, never as a shrug.

`FACTORY_PAUSED=true` as a repository variable stops every entry point. No machine sets or
clears it.

## Build order

Each step is independently shippable and ends with something you can watch work.

1. **Constitution** — done: `AGENTS.md` Mission + Core Principle 6 + Merge Authority +
   factory contract, `CONTEXT-MAP.md`, `docs/factory/CONTEXT.md`, ADRs 0042–0048.
2. **Identity and labels** — create the `convocados-factory[bot]` App with least privilege
   (no approve, no merge, no workflows) and store its token as a secret; create the four
   labels; split `CODEOWNERS` so ownership and the preview allowlist are separate. Nothing
   runs yet. *First thing to verify: a fresh checkout with no global config discovers
   `.opencode/agents/` and honours its `permission` block.*
3. **One manual Change** — `workflow_dispatch`, `agent: factory`, on a deliberately
   worthless `docs:` Issue. Watch the whole run. This is where the dumb bugs surface.
4. **Gate 1 for real** — `scripts/factory/gate.sh`, sequential, with the 400-line/20-file
   cap wired to split-and-hand-back.
5. **Triggers** — `issues: [labeled]` gated on the label, `pull_request` for the Reviewer,
   `check_suite: completed` kicking a fix-loop round, and a 15-minute janitor for stale claims,
   orphan worktrees and stale states.
6. **Reviewer** — the step that turns green into ready: Mission and Core Principles as
   criteria, Hard Block categories that only report, findings marked for the Fixer rather than fixed.
   The diff's changed paths deterministically pick at most two `daily/*` expert lenses
   (`scripts/factory/pick-lenses.mjs`: UI → ux, auth/server → security, API → qa, …); the Reviewer
   may consult exactly those, attributed by lens, and remains sole judge — the signed verdict
   path is unchanged. A UI-heavy Change no longer gets only a generalist read.
7. **Baselines** — commit k6 scenarios and thresholds, Lighthouse budgets. No agent touches
   a metric until this lands. ADR 0047.
8. **Explorers** — Performance first (it is the only one with a Baseline), then Bugs,
   Security, Design.
9. **Sentinel** — last. It is the only role that looks at production, and until steps 1–8
   work it would only be generating noise.

Steps 2 and 3 are where the risk is, and they are deliberately cheap.

## What this deliberately does not do

- No resident daemon. Every role is an event or a cron, and GitHub holds all the state.
- The Sentinel reports signals. The operations controller executes the bounded recovery
  runbook in `factory.json` and escalates after its attempt is spent.
- No machine-written ledger entries: a machine files GitHub Issues only, so the queue it
  writes and the tracker a human reads are the same list. ADR 0043.
- No metric work before a committed Baseline. ADR 0047.

## Roles, reach, budgets, and the automerge exception


| Role | Trigger | Does | Never |
|---|---|---|---|
| **Fixer** | Review findings or a red required check | Repairs the existing `factory/*` Change, ten rounds at most | Merge, label, promote an Issue, implement unpromoted findings |
| **Factory** | Issue labelled `ready-for-agent` | Implements, gates, opens the Change, iterates on red | Merge, release, self-label |
| **Reviewer** | Any non-draft PR whose run can mint its App token (not Dependabot, not a fork) | Independent review; pushes fixes to `factory/*` | Approve, touch a human branch |
| **Sweeper** | Schedule (30 min) | Files one evidenced Issue per stuck open Change; comments once | Edit code, push, adopt work, queue anything |
| **Explorer** | *Not wired.* Agent files only; no workflow schedules them | Files well-evidenced Issues (Design, Bugs, Security, Performance) | Write code, self-label |
| **Sentinel** | *Not wired.* Agent file and ADR 0045 only | Files the incident, drafts the postmortem, pages the human | Remediate anything |

**Reach, and the gaps in it.** These limits are structural rather than matters of policy, so
they are recorded here rather than discovered later:

- A `pull_request` workflow runs the workflow files **on the Change's own branch**, so a Change
  opened before a workflow existed never triggers it.
- A run started by **Dependabot**, or by a **fork**, receives no repository secrets and a
  read-only `GITHUB_TOKEN`, so no role that mints an App token can run on it. `factory-reviewer.yml`
  **skips** those runs instead of failing them: a check that can never go green teaches nobody
  anything. The skip means the Review is *absent*, never *passed* — the reverse is what a green
  check would claim.
- A **draft** is skipped until `ready_for_review`. `opened` fires on drafts too, so an unfinished
  Change paid for a full review and then paid again for the same answer.

Together those mean the Reviewer does **not** reach every open Change: it misses machine-authored
and forked ones, drafts, and any Change predating a workflow. The Sweeper exists for that ground —
it runs on a schedule, where secrets are available, and reports what it finds as Issues rather
than reviews — but it flags a Change only once it is stuck (red, or untouched for a day), so an
**active, green fork PR gets no factory attention at all**.

### What starts a run, and what the agent action can run

The agent action (`anomalyco/opencode/github`, `opencode github run`) supports exactly six events:
`issue_comment`, `pull_request_review_comment`, `issues`, `pull_request`, `schedule` and
`workflow_dispatch`. Two consequences shape every trigger in `factory-*.yml`:

- **`repository_dispatch`, `pull_request_review` and `check_suite` can never run an agent.**
  The action exits with `Unsupported event type`. The janitor used to wake the Fixer and the
  Reviewer with `repository_dispatch`; every such run claimed an Issue (or spent an Attempt) and
  then died in the agent step, which `continue-on-error` hid. Nine Issues were Blocked with "run
  ended without a deliverable Change" this way.
- **For the four user events the action asserts the *actor's* repo permission**, and a branch the
  App pushed has the App as actor, whose collaborator permission is `none`. A scheduled run's actor
  is the human who last touched the workflow, and a `workflow_dispatch` is not asserted at all.

So an event is never the round; it is a **relay** that starts a `workflow_dispatch` for the right
Change. A relay job holds `actions: write` on **its own run's `GITHUB_TOKEN`** — not the App's, which
the installation does not grant it — and nothing else: no checkout, no secret, no agent.

| Event | Relay | Starts |
|---|---|---|
| a Reviewer comment or review with `<!-- factory:findings -->` on a PR; a failed `check_suite` on a `factory/*` head | `factory-fix-loop.yml` → `kick` | `factory-fix-loop.yml -f pr=N -f kick=true` — a round only if the Change still needs one |
| the App pushes a head to a same-repo, non-draft PR | `factory-reviewer.yml` → `relay` | `factory-reviewer.yml -f pr=N` |
| a `CI` run completes; an Issue is labelled `factory:explored`; a same-repo Change closes | `factory-janitor.yml` → `wake` (`scripts/factory/wake.sh`) | the next validated ready Issue, the Reviewer, the fix loop, the merge gate |
| the clock (`schedule`) | each workflow's own cron | the same pick, as a backup |

GitHub fires this repository's crons about three times a day (a `*/15` janitor ran 21 times in
seven days), so the clock is the backup and the events are the driver.

**A heartbeat is safe to fire twenty times an hour.** `wake.sh` only dispatches — it edits,
comments on and labels nothing; it names four workflows and not itself; it skips a workflow that
already has a run waiting; each dispatched workflow picks its own work and exits when there is none;
and `FACTORY_PAUSED=true` stops it. `src/test/factory-heartbeat.test.ts` runs it against a fake `gh`
and walks the dispatch graph of every workflow to prove no job can start the event that starts it.

**A round lands on the Change's branch.** The action never commits on the branch it was started on:
on `schedule` and `workflow_dispatch` it checks out `opencode/<dispatch|schedule>-…`, the agent
commits there, and the action pushes it and opens its own pull request. It has no input to turn that
off. The packaging step therefore fast-forwards `factory/<n>-work` to `HEAD`
(`sync-round-branch.sh`, which never moves a branch that is not an ancestor of `HEAD`), and after
the push the stray PR and branch are closed (`retire-stray-round-prs.sh`) — only the App's own
`opencode/(dispatch|schedule)-*` PRs, and only when every commit of them is already on the pushed
branch.

**Repairs publish their description as well as their code.** The Fixer writes a complete
`.factory-handoff/pr-body.md` alongside its reply. The read-only round validates its sections
and closing Issue references; the trusted writer checks the captured head again and publishes
the Markdown before pushing the new head. A description-only repair publishes against the head
the ledger captured and moves nothing: no CI run is spent on prose. The writer starts one review
of that same head, because the description is what the reviewer judges for honesty; it judges
the new body against the diff it already read. No candidate hook runs with the write token.

Consumers list tracked generated cache files in `factory.json` → `workspace.generatedPaths`
(Convocados lists `.astro/types.d.ts`). That list is captured from the trusted base before
checkout. Packaging restores only those literal files from `origin/main`, after validation,
so a generator cannot silently reintroduce an unrelated hunk. Paths must name regular tracked
base files; directories, symlinks and traversal are rejected. The helper has no Astro-specific
paths. Neither publication nor cleanup resets the three-attempt repair budget.

**Locks.** A run that is not a round or a kick takes a group of its own (`noise-<run id>`), so an
unrelated comment or check suite can no longer take the single pending slot of a Change, and a
unrelated label can no longer take an Issue's slot and cancel the `ready-for-agent` run waiting there. The
legacy explored-Issue worker has no automatic trigger and its queue is disabled.
The heartbeat dispatches implementation only through `factory-issue.yml`.

**A full queue waits.** `admission.ts` enforces the configured concurrent-Change cap and
reports why a ready Issue waits. Unpromoted findings never enter this queue.

**A Blocked comment says how the agent step ended** (`failure`, `cancelled`, `skipped`, or "finished
but left no handoff"), read from the step's own `outcome` because `continue-on-error` rewrites its
conclusion. It points at the run log; the action's error text is not available to a later job.

**Budgets.** 10 Attempts per gate, 6 per Issue, 500k tokens per Issue, 5M per day. Exceeding
any budget ends the run as **Blocked**, with the evidence attached.

A check buys a repair Attempt only when it is a current finished failure. The picker reads
the captured head's complete check history, separating publishers and workflows before
comparing run generations (or job starts within a rerun). A newer passing or queued replacement
supersedes an older failure; missing or ambiguous identity/timing never erases one. The event
relay revalidates that reason under the PR lock, and the Attempt comment records the current
check and URL, signed review head, conflict, or explicit repair dispatch. Merge checks and
the three-Attempt limit are unchanged.

**Handoff.** The Factory's terminal state is **awaiting-human**, never "done". It labels
the Change `factory:review` and comments a summary: what changed, linked Issue, gates
passed, coverage delta, and the full transcript. Blocking state is `factory:blocked`; a
Blocked Issue stays out of the queue until a human clears it.
