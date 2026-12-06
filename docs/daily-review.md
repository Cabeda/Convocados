# Daily senior review

A daily, unattended OpenCode session that reviews Convocados through six senior lenses and files
only the findings that clear the bar. Validated reversible findings enter the factory's
ready queue automatically; findings needing a decision remain available for owner triage.

```
factory-daily.yml (scheduled Actions or manual dispatch)
  → discover: read-only orchestrator
      → six read-only subagents (UX, architecture, QA, security, SRE, product)
      → orchestrator applies the bar, dedupes, caps
      → findings.json + digest.md artifacts
  → publish: trusted code with the configured orchestrator App identity
      → file-issue.mjs → GitHub issues (factory:explored; ready-for-agent if eligible)
      → digest.mjs     → rolling "Daily reviews" Discussion
  → factory dispatcher admits ready issues within its concurrency cap
```

The model prepares evidence and artifacts. The separate publisher applies labels under
`factory.json` policy; implementation and merging stay with the
[Delivery Factory](./factory/README.md). Identity setup and optional per-role bots use the
single registry described in [master-bot.md](./factory/master-bot.md).

## Scheduled Actions

The schedule and required configuration live in
[factory-daily.yml](../.github/workflows/factory-daily.yml). A paused factory or missing
model prevents discovery. The discover job has read-only GitHub access and provider
credentials; only the trusted publish job receives the orchestrator App's issue and
discussion write token. Model output never supplies an executable publication command.

Run once or inspect recent runs:

```bash
gh workflow run factory-daily.yml --ref main
gh run list --workflow factory-daily.yml --limit 5
```

Inspect discover, publish, the retained artifacts and the digest separately. A published
digest does not establish that all six lenses completed. Confirm that coverage in the
digest before treating the run as complete. Provider permissions and degraded-lens
reporting are tracked separately in #2117.

## Roles

| Agent | Lens | Returns |
|---|---|---|
| `daily/ux` | Senior product designer: journeys, mobile, states, accessibility, parity | Findings with a repro and a viewport |
| `daily/architecture` | Smallest structural change that removes a class of bugs | Findings with call paths and a first test |
| `daily/qa` | Inputs, races, missing tests, CI flakes | Findings with a failing command or a precise repro |
| `daily/security` | Reachable authz, tokens, injection, supply chain | Findings with an impact and a request sequence |
| `daily/sre` | Reliability, resilience, cost | Findings with a measurement |
| `daily/product` | Existing feature value, researched proposals | Findings with research + prototype + success signal |

The shared contract lives in [`.opencode/skills/daily-review/SKILL.md`](../.opencode/skills/daily-review/SKILL.md);
the role playbooks are in `references/`.

## Optional local runner

The older Pi timer and local command remain available for an operator-run session.
They use that machine's `gh` identity, provider authentication and installed skills.
Disable a duplicate timer when Actions is the daily scheduler; dedupe and caps still
apply, but duplicate discovery wastes model time. To install locally:

```bash
scripts/daily-review/install.sh
```

This renders `systemd/user/convocados-daily-review.{service,timer}` into
`~/.config/systemd/user/`, creates `~/.config/convocados/daily-review.env` on first run, and enables
the timer. It also checks `loginctl` lingering; if it is off, the timer will not run while you are
logged out:

```bash
sudo loginctl enable-linger "$USER"
```

Remove it with:

```bash
scripts/daily-review/install.sh --uninstall
```

The units, the env file and the logs are left in place on uninstall.

### Run locally

```bash
scripts/daily-review/run.sh            # one full run
scripts/daily-review/run.sh --dry-run  # preflight + command, no model call
```

The runner is `flock`-guarded, so a manual run and the timer cannot overlap. It logs to
`~/.local/state/convocados/daily-review/<date>.log`, writes `last-run.txt` / `last-failure.txt`,
and keeps 30 days of logs. The digest is the durable record.

### Local configuration

`~/.config/convocados/daily-review.env`:

| Variable | Default | Meaning |
|---|---|---|
| `DAILY_REVIEW_MODEL` | `opencode-go/deepseek-v4.1-flash` | Model for the session (subagents inherit). Use a stronger model for deeper judgment; the caps bound the cost. |
| `DAILY_REVIEW_MAX_ISSUES` | `6` | Hard cap per run, enforced by `file-issue.mjs`. |
| `DAILY_REVIEW_MAX_PER_ROLE` | `2` | Hard cap per lens per run. |
| `DAILY_REVIEW_DIGEST` | `discussion` | `discussion` or `off`. |
| `DAILY_REVIEW_DISCUSSION_CATEGORY` | `General` | Discussion category for the rolling log. |
| `DAILY_REVIEW_OWNER` / `DAILY_REVIEW_REPO` | `Cabeda` / `Convocados` | Repository for the digest. |

`opencode run --standalone` is used so the daily session does not share a server with the TUI.

## What it files

- Title prefix: `[UX]`, `[Architecture]`, `[QA]`, `[Security]`, `[SRE]`, `[Product]`.
- Label: `factory:explored` — the same label the read-only Explorers use. The trusted
  publisher also applies `ready-for-agent` when promotion policy and evidence permit it.
- Body: pillar, severity, confidence, cost, what, why now, evidence, reproduction (where relevant),
  research/prototype (product), acceptance criterion, trade-offs, blast radius, files, fingerprint.
- The fingerprint (`role:path:symbol`) is the dedupe key. `file-issue.mjs` checks open and closed
  issues; a duplicate with genuinely new evidence can comment instead of filing.

Severity:

- **P0** — data loss, auth bypass, payment error, secret exposure, outage: prioritise the
  evidence for trusted publication and mention `@Cabeda` in the digest. The local runner
  may file/comment immediately; the Actions model records evidence in artifacts.
- **P1** — a core journey blocked/unreliable, or a plausible security exploit: file.
- **P2** — measured friction, waste, or maintenance risk: file within the cap.
- **P3** — polish/taste: digest only, no issue.

Confidence must be high or medium; cost must be S or M unless P0. The orchestrator must state the
strongest argument **against** filing and why the finding still wins.

For automatic promotion, every lens supplies a reproduction plus the shared contract's
`autonomy` evidence: door, rollback, external/persisted effects and unresolved decisions.
`scripts/factory/promotion.ts` is the authoritative predicate; claims of safety do not
override protected paths. Missing evidence, one-way doors and unresolved choices leave
the issue unqueued. Cabeda can also queue work explicitly. No live finding should be
invented or relabelled merely to demonstrate admission.

## Skills

On a local machine, OpenCode discovers skills from `~/.agents/skills` and `~/.config/opencode/skills`, so the
skills installed by `dotfiles/install-skills.sh` are available to every lens. The runner writes a
preflight to `~/.local/state/convocados/daily-review/preflight.txt` listing the roots, the count,
and any lock-file skill that is missing. A missing skill degrades the run; the digest says so.

The repo also carries the review contract at `.opencode/skills/daily-review/`, so the agents work
even on a machine without the personal skills.

## Logs and troubleshooting

For Actions, read the workflow jobs and downloaded `factory-daily` artifact. For a local timer:

```bash
systemctl --user list-timers convocados-daily-review.timer
systemctl --user status convocados-daily-review.service
journalctl --user -u convocados-daily-review.service -n 100
cat ~/.local/state/convocados/daily-review/last-failure.txt
```

Common causes:

- **`gh auth` failed** — re-run `gh auth login`; the runner records `gh_auth=FAILED` in preflight.
- **Fly token expired** — the SRE lens falls back to `/api/health` and the code; the digest notes it.
- **No issues filed** — a successful run when nothing cleared the bar. Read the digest for what was
  checked and deferred.
- **Timer did not fire** — check lingering, `systemctl --user status`, and the timer's `Persistent`
  catch-up after boot.

## Cost

One session per day: six read-only lenses plus a synthesis. The caps bound the **output**, not the
token spend; a stronger model or a broad repo read costs more. Start with the default flash model,
read a week of digests, then move to a stronger model only if the findings are too shallow.

## Adding a lens

1. Add `.opencode/agents/daily/<name>.md` with `mode: subagent`, read-only permissions, and a
   reference file under `.opencode/skills/daily-review/references/`.
2. Check the Actions orchestrator's `permission.task` scope and the local orchestrator's allow list.
3. Add the role to `ROLES`/`ROLE_TITLES` in `scripts/daily-review/file-issue.mjs` and the schema's
   role-specific requirements.
4. Add it to the dispatch list in `.opencode/agents/daily-review.md` and the digest template.
5. Add a test fixture for the new role in `src/test/daily-review.test.ts`.

## Relationship to the Delivery Factory

The daily review is upstream of implementation: the model produces evidence, the trusted
publisher promotes eligible issues, and the factory turns the ready queue into Changes.
The owner handles decisions and one-way doors. The factory's own explorers retain their
scheduled focuses alongside this cross-lens pass.
