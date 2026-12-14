# AGENTS.md - Development Guidelines

## Project Overview

**Convocados** is a sports event management application with a web app and a native Android app.

### Web App (root `/`)
- **Framework**: Astro 6.x with React 19
- **Database**: Prisma with SQLite (WAL mode, Litestream backups in production)
- **Styling**: Material-UI (MUI)
- **Testing**: Vitest
- **Language**: TypeScript

### Android App (`android-app/`)
Gradle multi-module project — `:app` (phone/tablet) and `:wear` (Wear OS).
- **Language**: Kotlin
- **UI**: Jetpack Compose with Material 3
- **DI**: Hilt (Dagger)
- **Networking**: Ktor client
- **Build**: Gradle with KSP, targetSdk 35

**`:app` (phone)**
- **Auth**: OAuth 2.1 via Custom Tabs (redirect scheme: `convocados://auth`)
- **Push**: Firebase Cloud Messaging (FCM) via `firebase-messaging-ktx`
- **Build**: minSdk 26
- **Package**: `com.cabeda.convocados` / namespace `dev.convocados`

**`:wear` (Wear OS)**
- **UI**: Wear Compose (Material 3)
- **Type**: Standalone app (`android.hardware.type.watch`, `wearable.standalone=true`)
- **Auth**: Sign in with Google via Credential Manager (standalone; needs Wear OS API 35+) + token sync from phone via Wearable Data Layer + on-watch email/password
- **Offline**: Room DB + WorkManager sync queue
- **Build**: minSdk 35 (Wear OS 5.1+) — Credential Manager's Google provider is unavailable below API 35
- **Package**: `com.cabeda.Convocados` / namespace `dev.convocados.wear`
- **Distribution**: dedicated Wear OS track in Play Console (form-factor opt-in required)
- **Verification**: a Wear UI change ships only after it is checked on **both** a round
  and a square display (`RoundSafeLayout.kt` has a round branch and a square `else`, so a
  fix written against one shape silently no-ops on the other). Procedure:
  [`CODING_STANDARDS.md`](CODING_STANDARDS.md) → *Wear UI: verify on round and square*.

## Mission

**Convocados exists so a group of friends can actually play the game.**

Three pillars, in priority order:

- **Simple to run** — the organizer needs almost no head-knowledge. No setup guide, no
  admin ritual, no "it depends on the app" instructions.
- **Fun and engaging** — people want to come back. Showing up should feel good.
- **Management-free** — whatever an organizer has to think about must **shrink**, never
  grow, as the group gets busier. Every feature that adds ceremony is a bug.

One question judges every change, at every altitude:

> **Does this let people play more, with less administration?**

If a proposal cannot answer that question in one sentence, it does not ship — no matter how
good the code is. The three pillars are the terms a reviewer cites when it blocks a Change,
and the terms an Explorer must name when it files an issue. An issue that serves no pillar
is not filed.

**Where we strive**: every change lands as a *ready-to-prod* Change — green CI, independently
reviewed, evidence attached, one human click from merging. A machine merges only a **two-way
door**: a Change whose undo is one revert, Reviewed and green. Everything else reaches `main` by
hand.

## Core Principles

### 1. Test-Driven Development (TDD)
All features **must** follow TDD approach:
1. **Write failing tests first** - Define expected behavior before implementation
2. **Implement minimum code** - Write just enough to pass the test
3. **Refactor** - Clean up while keeping tests green

### 2. Code Quality
- Keep code **simple and readable**
- Use meaningful variable/function names
- Prefer small, focused functions over large ones
- Avoid premature optimization
- Comment complex logic, not obvious code

### 3. All Changes Require Tests
Every change must include tests that prove the functionality works:
- New features → New test coverage
- Bug fixes → Regression tests
- Refactoring → Ensure existing tests still pass

### 4. Platform Parity
Web and the Android apps (`:app`, `:wear`) stay in sync for user-facing features. A feature
that ships on one platform ships on the others in the **same PR** or an explicitly linked
follow-up ticket (Wear included where the affordance exists). No "web-only" or "app-only"
UI drift.

### 5 & 6. Thresholds are a ratchet; metrics are never gamed

Thresholds move **up** only, and no measured number — coverage, k6 latency, Lighthouse
budget, bundle size, PR diff size — may pass by changing the measurement instead of the
code. The full rule, with the proxy cheats enumerated (deleting tests, `exclude` entries,
`/* c8 ignore */`, weaker assertions, warmer caches, smaller inputs), is in
[`CODING_STANDARDS.md`](CODING_STANDARDS.md) under **Never cheat a gate**, which the
reviewer applies at review time. If coverage drops, write the test that covers the gap
and raise the threshold to the new measured value.

## Development Workflow

### First-time setup
After cloning, install the git hooks to catch CI failures before they reach the pipeline:
```bash
pnpm setup-hooks
```
This installs:
- a **pre-commit** hook that runs `gitleaks` over staged changes and blocks the commit if a
  secret is found (`scripts/secret-scan.sh staged`), and
- a **pre-push** hook that runs every cheap gate — `lint`, `typecheck`, `route-coverage`,
  `check:feature-parity`, `check:play-listing`, `check:play-screenshots`, `audit` — then the
  suite with coverage. The cheap checks run first so a fast failure does not wait four minutes
  for the answer.

Never re-point the pre-push scan at the git index (`gitleaks ... --staged`): at push time the
index is empty, so it checks nothing while reporting success. Push scanning must use the
`--log-opts` range supplied on stdin.

A suite that reports **all tests passed and still exits non-zero** has an unhandled error: read
the `Errors` line, not the totals. It aborted two pushes on 2026-10-27 while the totals said green.

**NEVER use `git push --no-verify`**. If the pre-push hook fails, fix the underlying issue (lint errors, type errors, failing tests) rather than bypassing the hook. The hook exists to prevent broken code from reaching the remote.

### Destructive commands

One path per `rm -rf`, and never a tracked directory: `rm -rf node_modules/.vite android-app`
deleted the whole Android module (recovered with `git restore`, but the gitignored build files
were gone). `git checkout -- .` and `git restore .` discard uncommitted work — use `git stash`.
And do not chain a branch switch: `git switch -c x origin/main || …` followed by `git commit`
lands the commit on whichever branch you were already on.

### Branch Naming
```
feat/short-description    # New features
fix/short-description     # Bug fixes
refactor/short-description # Code improvements
```

### Commit Messages
Follow conventional commits:
```
feat: add user authentication
fix: resolve login redirect issue
refactor: simplify event creation logic
test: add tests for player claiming
docs: update AGENTS.md
```

### Pull Request Process
1. Create feature branch from `main`
2. Write failing tests
3. Implement feature
4. Ensure all tests pass (`pnpm test`)
5. Run type checking (`pnpm typecheck`)
6. Read CI from the **head SHA's** run. A push cancels the previous run's jobs, so the
   superseded run reports a red `CI` ("Required job(s) were cancelled") while the current one
   is still running — that red belongs to a commit that is no longer the head, not to your
   Change. `gh pr checks <n>` shows the latest run per check; the head SHA's run is the one
   that decides.
7. Write the PR body with the **`pr` skill when the session has it** (invoke the skill; it
   supplies the Summary / Evidence / Merge Danger template). Read the diff first so the
   Summary carries the smallest view that makes the change legible.
8. **A UI change shows before and after.** Any diff that changes what a user sees — web
   screens or the Android apps (`:app`, `:wear`) — embeds a **before/after screenshot pair**
   in the PR body's Evidence. Host the images on a `pr-assets/<pr-number>-<slug>` branch so
   they stay out of the Change's diff, and reference them by raw URL. An after-only
   screenshot does not prove the change; the reviewer needs the pair.
9. Before `gh pr create`, run `pnpm check:pr-body <body.md>` against the body file. It is
   the same script the `PR Links Issue` job runs, reached from the command line, and it is
   the only place the rule is checkable in time: CI sees the body after the PR exists, so a
   failure there always costs a second trip. It passes only on a closing keyword
   (`Closes #<n>`, `Fixes #<n>`, `Resolves #<n>`), which is what makes GitHub close the
   linked issue on merge and what stops the next agent reading a solved bug as live work. A
   PR that closes nothing passes with `pnpm check:pr-body <body.md> --no-issue`.
10. **NEVER merge PRs unless the user explicitly asks to merge** — always wait for explicit confirmation before merging
11. **Before merging**, always run the full test suite (`pnpm test`) and type checking (`pnpm typecheck`) to ensure the build will succeed in CI/CD

**CRITICAL: ALL changes MUST go through PRs.** Never push directly to `main`. This includes:
- Bug fixes (even one-liners)
- Config changes
- Documentation updates
- Hotfixes

The only exception is the automated version bump commit from the release workflow (`[skip ci]`).

**Workflow:**
```
main (protected) ← PR ← feat/branch
```
Never `git push origin main` directly. Always:
1. Create a branch
2. Push the branch
3. Open a PR
4. Wait for CI
5. Merge only when user confirms

### Merge Authority

`.github/CODEOWNERS` is `* @Cabeda`, so GitHub requests Cabeda's review on every Change. Two
layers stop a machine from merging, and they answer different failures:

- **Branch protection.** Single-App operation requires the source-bound `Factory Review`
  check on the exact head, alongside CI and security checks. Native approval count and required
  last-push approval are disabled during owner-approved setup because an App cannot approve its
  own PR. A separate reviewer identity can support native approval requirements later.
- **The Merge gate.** A named list of one-way doors in
  `scripts/factory/automerge-eligibility.ts`, the Reviewer's verdict signed over the exact head,
  and the required Checks green on that head. One-way changes remain Cabeda's merge decision.

Delivery opens Changes with the configured App identity. The read-only model review and trusted
signing/publication jobs are separate. The required check is bound to the Reviewer App; the
implementer cannot publish its own verdict. Setup and the staged rule cutover are documented in
[`docs/factory/master-bot.md`](docs/factory/master-bot.md).

**Two active rulesets protect `main`.** The factory may merge an eligible two-way-door
Change only after the required checks and signed review approve its exact head.

| Ruleset | What it enforces |
|---|---|
| `main` (13717171) | `CI`, `Analyze (javascript-typescript)`, `PR Links Issue`, and source-bound `Factory Review` from App **6072992** green on the head; no deletion, no force-push, and **no open CodeQL security alert at high or higher** |
| `main-2` (20842995) | `CI`, `PR Links Issue`, and source-bound `Factory Review` from App **6072992** green on the head |

Both active rulesets allow the base branch to advance without requiring checks to rerun
on the latest `main`. The historical `main: only the owner and the release deploy key may
write` ruleset (24234683) is **disabled** and provides no enforcement. These settings were
verified against GitHub on 2026-12-05.

The `code_scanning` rule is the one that bites. It reads the **base branch's** open alerts, so
a single high-severity alert left on `main` — from a file no PR touched — blocks every merge
in the repo. Read the blocker before reaching for an override:
`gh api repos/:owner/:repo/rules/branches/main` names the rules, and
`gh api repos/:owner/:repo/code-scanning/alerts?state=open` names the alerts. Close the cause
— fix the code, or dismiss the alert with a written justification — and the merge unblocks. A
dismissal takes minutes to reach the ruleset evaluation, so give it time instead of
re-trying.

A `RepositoryRole: Admin` bypass (`bypass_mode: pull_request`) lets the owner merge a pull
request they authored without the required checks. It is the exception, not the merge path: a
green PR merges on its own, and a merge taken through the bypass ships untested. Nothing
else bypasses the rules — a direct push to `main` must pass the same checks.

> **Fixed 2026-10-16.** The ruleset also carried `code_quality: { severity: "errors" }` while
> the repo had no Code Quality analysis at all, so *no* PR was ever mergeable without that
> admin override — and the override disables every other rule in the set, including the
> required checks. Protection looked present and was in fact always bypassed. The rule is
> removed; verify a green PR merges with no `--admin` if you change this block.

> **Fixed 2026-10-21.** The same hole one rule over: `code_scanning` with
> `security_alerts_threshold: high_or_higher` and ten pre-existing alerts on `main` — so no PR
> could merge without the override, for exactly the reason above. The alerts are closed (eight
> dismissed with a justification, two fixed in code) and `main-2`'s strict status-check policy
> is off, so the required checks are enforced again. Verify it the same way: merge a green PR
> **without** `--admin`. The mechanics live in
> [`docs/development-guide.md`](docs/development-guide.md) → *Merging*.

> **Fixed 2026-10-21 (bypass).** The admin bypass was `bypass_mode: always`: an admin merge
> skipped the required checks with it, and a direct push to `main` went through unchecked. It
> is now `bypass_mode: pull_request` — an admin may merge a pull request they authored, and
> nothing else bypasses the rules (#1222). The residual is deliberate and is the line above:
> a merge taken through the bypass ships untested, so do not take it.

Consequence worth internalising: **merging a Change deploys it — if the
post-merge run is green.** `release.yml` fires on the CI run for `main`; a red run skips it
silently (`conclusion == 'success'` is the gate), so a merged Change can sit undeployed for hours
— it happened to the captain feature on 2026-10-27. After a merge: check that run, then verify the
artifact (the new route answers, the version bumped), never "merged, therefore live". A green
run then bumps the version, tags, releases, deploys Fly, publishes Android to the Play internal
track, and deploys the scheduler. One click is production.

## The Delivery Factory

The factory runs daily experts, promotes eligible Issues, implements and reviews Changes,
integrates conflicts, and merges two-way doors under the owner-approved `factory.json` policy.
Setup and role identity overrides live in [`docs/factory/master-bot.md`](docs/factory/master-bot.md).

**Gates (how GATE 1 actually runs), roles, reach, budgets, handoff and the automerge
exception** are documented in [`docs/factory/README.md`](docs/factory/README.md); the
vocabulary in [`docs/factory/CONTEXT.md`](docs/factory/CONTEXT.md), and how the two contexts
relate in [`CONTEXT-MAP.md`](CONTEXT-MAP.md). Reach for them when writing or reviewing a
factory Change, or when a label, a gate or a budget is in question. The rules every session
obeys without reaching for anything:

- **The trusted expert publisher may apply `ready-for-agent`** when the validated finding
  satisfies the promotion policy. Cabeda may also queue work. The implementer cannot queue itself.
- **A machine merges only a two-way door.** The Merge gate may merge a `factory/*` Change when it
  is green on its head, the Reviewer approved that exact head, and the diff touches no one-way
  door: migrations, schema, auth and token handling, dependencies, workflows, `AGENTS.md`, the
  Android build, deploy config, the scheduler, or the measurement itself. Those are merged by
  Cabeda, always — the code reverts, the data, tokens and pipeline do not. The list is code, in
  `scripts/factory/automerge-eligibility.ts`, so adding a door is a reviewed change to a tested
  predicate rather than a sentence someone remembers. This binds an assistant acting on Cabeda's
  behalf too: a reviewer's approve is not the owner's approval, and an admin merge is not a
  shortcut. Ask in the pull request thread and wait for Cabeda's own yes.
- **Only the validated ready queue is automatically implemented.** Discovery files evidence
  first. The dispatcher admits `ready-for-agent` Issues within the configured concurrency cap.
- **The Fixer answers the Reviewer, and stops after ten rounds.** A review that carries
  findings restarts the Fixer on the same branch; past the tenth round it hands the remaining
  disagreement to Cabeda. Two machines arguing is not convergence. The number is
  `limits.attemptsPerTask` in `factory.json`.
- **`wayfinder:grilling` marks an Issue whose spec is not yet implementable** — it needs a
  grilling session first. Both the Fixer and the Factory ignore it; promotion to
  `ready-for-agent` is Cabeda's call.
- **`FACTORY_AUTOMERGE=true` (a repo variable) arms auto-merge for machine-authored
  Dependabot bumps only**, off by default; a human-authored Change is never auto-merged at
  any gate state. Its four narrowing properties are in
  [`scripts/factory/automerge-run.ts`](scripts/factory/automerge-run.ts).
- **`FACTORY_PAUSED=true` stops delivery and remediation.** Read-only health monitoring and
  incident notifications continue. Only Cabeda changes the pause switch.
- **The factory branches from `origin/main` only**, so no Change inherits half-finished work.
- **Agents may edit this file, but the edit ships as its own PR**, flagged in the
  description. A machine that edits its own constitution is unauditable.

## Testing Guidelines

### Test File Location
- Unit tests: `src/test/*.test.ts` or `src/**/__tests__/*.test.ts`
- Integration tests: `src/test/*.test.ts` (for API routes)

### Test Structure
```typescript
describe("Feature/Component", () => {
  beforeEach(async () => {
    // Reset state, clear database
  });

  it("should do something specific", async () => {
    // Arrange - Set up test data
    // Act - Execute the code under test
    // Assert - Verify expected outcomes
  });
});
```

### Database Tests
- Use the test database (`test.db`)
- Clean up in `beforeEach`:
```typescript
beforeEach(async () => {
  await prisma.model.deleteMany();
  // Reset rate limiters
  resetRateLimitStore();
  resetApiRateLimitStore();
});
```

### Mocking
- Use `vi.fn()` for function mocks
- Use `vi.stubGlobal()` for global mocks
- Always cleanup: `vi.restoreAllMocks()` and `vi.unstubAllGlobals()`

## Code Style

**Wear layout?** Read [`CODING_STANDARDS.md`](CODING_STANDARDS.md) → *Wear OS: round vs square*
and *Wear UI: verify on round **and** square* — they are authoring rules, not review-only
ones. The rest of that file (test-scaffolding extraction, fixture placement) is review-time.

### TypeScript
- Strict mode enabled
- Avoid `any` - use proper types
- Use discriminated unions for state
- Prefer interfaces for object shapes

### React Components
- Functional components with hooks
- Keep components focused on single responsibility
- Extract reusable logic to custom hooks
- Use MUI components for consistency

### API Routes
- Validate input early
- Return proper HTTP status codes
- Use descriptive error messages
- Apply rate limiting for mutations

### Database
- Use Prisma client (`prisma` from `~/lib/db.server`)
- Transactions for related operations
- Index frequently queried fields

## Project Structure

Full tree, per-screen layout, tests, and screenshots:
[`docs/development-guide.md`](docs/development-guide.md).

### Searching

Use `rg` — or the harness's `grep` tool, which is ripgrep-backed — for every search. Both
honour `.gitignore`; a shell `grep -rn` does not, and `src/lib/__generated__/` is a
gitignored 6.2 MB generated Prisma client sitting inside `src/`. On one query
(`accessPassword`) `rg` returned 7 KB across 26 files and a shell grep returned 190 KB
across 30, with 133 of its hits inside the generated client.

## Reference guides

Run `scripts/worktree-bootstrap.sh` before any gate — it repairs the half-installed
`node_modules`/`.bin` links, the gitignored Android env files, and the Prisma client, and
is idempotent. Reach for it on two triggers: a worktree that has just been created, and a
compile or typecheck error naming a symbol the schema or a generated client should already
have (a stale Prisma client is the usual cause, and regenerating by hand is the slow path). Worked detail that only some tasks need lives in
[`docs/development-guide.md`](docs/development-guide.md): dev-server/worktree management,
event lifecycle & game phases, and the **shared seams** — the one module that
answers each recurring question (authorization, money, roster capacity, notification audience,
locale dates), and the traps that come with them. To inspect
production — read-only DB queries, the job queue, the scheduler — see
[`docs/runbooks/production-inspection.md`](docs/runbooks/production-inspection.md).

## Reviewing Checklist

Before submitting a PR:
- [ ] Answers the mission question: does this let people play more, with less administration?
- [ ] Lint passes (`pnpm lint --max-warnings 259`)
- [ ] All tests pass (`pnpm test`)
- [ ] Type checking passes (`pnpm typecheck`)
- [ ] Coverage thresholds only raised, never lowered (see Core Principle 5, detail in [`CODING_STANDARDS.md`](CODING_STANDARDS.md))
- [ ] No metric gamed to pass — thresholds, loads, budgets and assertions unchanged (see [`CODING_STANDARDS.md`](CODING_STANDARDS.md))
- [ ] Within 400 changed lines and 20 files, or the issue was split — or the factory approved it as-is over the advisory cap (Gate 1 warns and proceeds; size is never escalated to the owner as a decision, owner 2026-12-10)
- [ ] i18n strings added to all 6 locales
- [ ] Platform parity considered (web ↔ Android apps)
- [ ] PR body written with the `pr` skill when the session has it
- [ ] UI change → PR body embeds a **before/after screenshot pair** (hosted on a `pr-assets/<n>-<slug>` branch)
- [ ] Wear UI change verified on **both** round and square goldens, if Wear UI changed (see `CODING_STANDARDS.md`)
- [ ] Database migrations included (if schema changed)
- [ ] Documentation updated (if API changed)
- [ ] No console errors in browser
- [ ] Rate limiting applied to mutations
- [ ] Error responses use appropriate status codes

## Issue Tracker

Issues live in **GitHub Issues**. `gh issue list` for the backlog, `gh issue create` to file
one, `gh issue view <n>` for the detail. There is one tracker: the list a human edits and the
list the Factory reads cannot drift apart, and no local ledger has to be reconciled.

## Session Completion

**When ending a work session**, you MUST complete ALL steps below. Work is NOT complete until the PR is created and pushed.

**MANDATORY WORKFLOW:**

1. **File issues for remaining work** - `gh issue create` for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - the PR body's `Closes #<n>` closes the finished issue on merge;
   `gh issue close <n>` for anything finished outside a PR
4. **Create PR and push branch** - This is MANDATORY:
   ```bash
   # Create branch if on main
   git checkout -b feat/description-of-work  # or fix/ refactor/ etc.
   git add <files>
   git commit -m "feat: description"
   git push -u origin feat/description-of-work
   gh pr create --title "feat: description" --body "Summary of changes"
   ```
5. **Wait for CI** - Check `gh pr checks <number>` passes
6. **Clean up** - Clear stashes, prune remote branches
7. **Verify** - Branch pushed, PR created, CI green
8. **Hand off** - Provide context for next session

**CRITICAL RULES:**
- NEVER push directly to `main` — always use a PR
- Work is NOT complete until the PR is created and pushed to the remote
- NEVER stop before pushing the branch — that leaves work stranded locally
- NEVER say "ready to push when you are" — YOU must push the branch and create the PR
- If push fails, resolve and retry until it succeeds
- Only merge when the user explicitly asks to merge
- If CI fails on the PR, fix the issue on the same branch and push again
