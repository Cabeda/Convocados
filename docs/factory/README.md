# The Delivery Factory

Automation that turns Issues into ready-to-prod Changes, and watches for work nobody has
asked for. It merges only a **two-way door** — a Change whose undo is one revert, Reviewed and
green — and nothing else. See *Merging* below.

The contract lives in [`AGENTS.md`](../../AGENTS.md) (Mission, Core Principles, Merge
Authority, The Delivery Factory). The vocabulary lives in
[`CONTEXT.md`](./CONTEXT.md). Decisions live in `docs/adr/0042`–`0048`.

## The loop

```
factory:explored Issue (an Explorer or the daily review filed it)
  → Fixer: queue, oldest first, one at a time; branch from origin/main
  → reproduce: a test that fails for the reason the Issue describes
  → Gate 1 (local) → commit + handoff → deliver job (fresh token): push factory/<issue>,
                     open the Change with `Closes #<issue>`
  → Reviewer: independent review against Mission + Core Principles
  → findings → Fixer again on the same branch (≤3 rounds), then Cabeda decides
  → Merge gate: green · Reviewer approved · **two-way door** → merged
  → CABEDA for a one-way door. Always Cabeda.

ready-for-agent Issue (Cabeda's label)
  → Factory: the same Gate 1 and the same delivery, without the reproduction contract
  → Gate 2 (GitHub CI)         → red: a fix-loop round (the Fixer, repair mode), same branch
  → Reviewer: independent review against Mission + Core Principles
  → Handoff: label factory:review, comment the summary and transcript
  → the Merge gate for a two-way door; CABEDA for a one-way door.
```

Nothing above is "done". Every path ends at a human, at **Blocked**, or — for a two-way door that
is green and approved — at the Merge gate, which is still a human's policy expressed as code.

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

A Change over **400 changed lines or 20 files** fails GATE 1 and must **split and hand back**
— never silently truncate. The one exception a Change may claim without being split: a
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

## Roles

Each role is a **primary agent** in `.opencode/agents/` — primary, because the action's
`agent:` input only accepts primary agents — selected per workflow.

| Agent | Trigger | May | May not |
|---|---|---|---|
| `fixer` | `schedule` (30 min): the oldest `factory:explored` Issue with no open Change, no `factory:blocked` and no live Claim — or a review that carries findings | reproduce, edit, commit, gate, write the handoff; in repair mode push to that `factory/*` branch | push in Issue mode, open a Change, merge, label, touch a human branch or a second Issue |
| `factory` | Issue labelled `ready-for-agent` | edit, commit, write the handoff artifact | push, open a Change, merge, release, label, touch a human branch (the `deliver` job pushes and opens the Change with a token minted after the run) |
| `reviewer` | `pull_request`, `schedule` | comment, mark findings for the Fixer, write its verdict | approve; push; edit anything but the verdict; review a Change it cannot reach |
| `explorer-performance` | schedule (nightly) | read, run committed benchmarks, file Issues | edit code, label Issues |
| `explorer-bugs` | schedule (weekly) | read, file Issues | edit code, label Issues |
| `explorer-security` | dependency event + schedule | read, file Issues | edit code, label Issues |
| `explorer-design` | schedule (monthly) | read, screenshot, file Issues | edit code, label Issues |
| `sweeper` | schedule (30 min) | read the open Change list, file one evidenced Issue per stuck Change, comment once | edit code, push, adopt work, queue anything |
| `sentinel` | schedule (15 min) | read Fly + `/api/health`, file incident, page | **change anything in production** |

There is no Repairer. A red Gate on a factory Change is answered by a round of the Fixer in repair
mode (`factory-fix-loop.yml`, three rounds per Change): `next-fix.ts` counts a failing required
check as a reason for a round, and a failed `check_suite` on a `factory/*` branch kicks one. The
separate `factory-repairer.yml` never ran — its filter compared the PR number with the Issue
number in `factory/<issue>-work`, so it was false for every suite — and it was removed rather	han fixed, because two workflows for one job is how the first went unnoticed.

The **Merge gate** is not an agent and has no row above: it is `factory-merge.yml` plus
`scripts/factory/factory-merge-run.ts`, because a merge decision must be reproducible. It merges
what `decideFactoryMerge` allows and nothing else.

`sweeper` is the inverse of the fix loop: it finds broken Changes instead of fixing them, and its
authority stops at an Issue. It runs on a schedule rather than a `pull_request` trigger on purpose —
a run started by a Dependabot PR receives no repository secrets, so the App token could not be
minted and the role would fail on precisely the machine-authored Changes it exists to notice. It
labels what it finds `factory:explored` like any Explorer, so the Fixer reads those Issues too — but
a stuck Change's remedy lives on the Change, so the Fixer reports Blocked and points there instead
of opening a second Change for the same work. Promotion to `ready-for-agent` stays Cabeda's
decision.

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
| `ready-for-agent` | Queued. **Only Cabeda applies it.** |
| `factory:review` | Awaiting Cabeda. The Factory's only success state. |
| `factory:blocked` | Budget spent or target unreachable. Waits for a human. |
| `factory:explored` | Filed by an Explorer, and **queued for the Fixer**. `factory:blocked` takes it out again. |
| `wayfinder:grilling` | Spec not yet implementable — needs a grilling session first. **Not** queued. |

Queue order: `dex:priority-1` → `-2` → `-3`, oldest first within each. A Claim is a comment
on the Issue; the next run reads claims before selecting, and a stale claim is reclaimed
after its run's own timeout.

Budgets: 3 Attempts per Gate, 6 per Issue, 500k tokens per Issue, 5M per day. `steps` in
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
7. **Baselines** — commit k6 scenarios and thresholds, Lighthouse budgets. No agent touches
   a metric until this lands. ADR 0047.
8. **Explorers** — Performance first (it is the only one with a Baseline), then Bugs,
   Security, Design.
9. **Sentinel** — last. It is the only role that looks at production, and until steps 1–8
   work it would only be generating noise.

Steps 2 and 3 are where the risk is, and they are deliberately cheap.

## What this deliberately does not do

- No resident daemon. Every role is an event or a cron, and GitHub holds all the state.
- No remediation. The Sentinel tells a human; it never scales, restarts, or rolls back.
  ADR 0045.
- No machine-written dex tasks. dex is a local CLI, absent from the runner. ADR 0043.
- No metric work before a committed Baseline. ADR 0047.

## Roles, reach, budgets, and the automerge exception


| Role | Trigger | Does | Never |
|---|---|---|---|
| **Fixer** | Schedule (30 min), or a review that carries findings | Works the oldest Explorer-filed Issue into a Change; answers the Reviewer on the same `factory/*` branch, three rounds at most | Merge, label, promote an Issue, pull work no Explorer offered |
| **Factory** | Issue labelled `ready-for-agent` | Implements, gates, opens the Change, iterates on red | Merge, release, self-label |
| **Reviewer** | Any non-draft PR whose run can mint its App token (not Dependabot, not a fork) | Independent review; pushes fixes to `factory/*` | Approve, touch a human branch |
| **Sweeper** | Schedule (30 min) | Files one evidenced Issue per stuck open Change; comments once | Edit code, push, adopt work, queue anything |
| **Explorer** | Schedule / dependency event | Files well-evidenced Issues (Design, Bugs, Security, Performance) | Write code, self-label |
| **Sentinel** | Unhealthy production signals | Files the incident, drafts the postmortem, pages the human | Remediate anything |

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

A **factory Change is read from the schedule**, not from its `pull_request` event. The agent action
asserts the repo permission of the event's *actor*, and a branch the App pushed has the App as
actor, whose collaborator permission is `none` — the minted token's scopes do not change that. A
scheduled run's actor is the human who last touched the workflow, so both machine roles pick their
next Change from `scripts/factory/next-review.ts` and `next-fix.ts`. The cost is latency: a Change
waits one tick, not one event.

**Budgets.** 3 Attempts per gate, 6 per Issue, 500k tokens per Issue, 5M per day. Exceeding
any budget ends the run as **Blocked**, with the evidence attached.

**Handoff.** The Factory's terminal state is **awaiting-human**, never "done". It labels
the Change `factory:review` and comments a summary: what changed, linked Issue, gates
passed, coverage delta, and the full transcript. Blocking state is `factory:blocked`; a
Blocked Issue stays out of the queue until a human clears it.
