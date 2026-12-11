# Extracting the factory

Convocados is the first consumer and live test repository. The intended distribution
is a versioned factory runtime with a GitHub integration; a consumer supplies policy,
agent instructions and validation commands. A separate factory repository is not
required to test these interfaces here.

The current configuration entry point is `factory.yaml` at the project root
(legacy `factory.json` still loads when no yaml exists). Precedence, highest
first: `FACTORY_*` env vars — GitHub repository variables bound into the job
env by the workflows, which is how deployment overrides arrive — then the
committed yaml. `FACTORY_CONFIG` can point the loader at another policy file
(yaml or JSON), including from a consuming checkout after extraction.
GitHub operations use `GITHUB_REPOSITORY`; the Attempt CLI can also resolve the local
repository through `gh repo view`. Bot roles remain mapped in that policy file.

Repair coordination has two parts:

- The GitHub workflow selects a PR and redispatches with its explicit number. Its
  per-PR lock spans the ledger, model, validation and trusted publication jobs.
- `repair-state.ts` checks the captured repository, PR, branch, head, owner-resume
  generation and source run before publication. The generation comparison is pure;
  the GitHub adapter reads metadata and the repository's configured owner/identities.
  A stale result stays an artifact and cannot push, label or comment.

Regression fixtures exercise this with `example/sports` and another owner and bot.
This establishes a configuration seam, not a claim that the whole factory is already
a drop-in plugin. Extraction must also separate the application-specific gate
(Prisma, web and Android), deployment/health adapter, one-way-door policy and agent
mission from the shared orchestration. Consumers should pin a runtime version and
keep credentials in their own repository; models must not acquire publication keys.

The launcher landed in #2138; workflow/expert integration is the rollout in #2136.
Check those PRs for activation state. `runtime.opencode` selects one exact stable OpenCode 2 release for implementation, repair, review and daily experts;
`scripts/factory/opencode.mjs` resolves it from consumer configuration. The repair
job selects its package before checking out a Change, so old branches need no new
launcher file and cannot choose the package used to start their repair.
The V2 distribution is `@opencode/cli`; `opencode-ai` is the separate V1 line.
The launcher rejects V1 and mutable tags. Each invocation uses `--standalone`.
Land the shared launcher in a small prerequisite PR reviewed by the existing
trusted-main workflow before changing that workflow to invoke it. A PR reviewer
cannot load a new launcher from a trusted checkout that does not contain it yet.

`experts` selects lenses and the consumer's orchestration prompt. The generated
native V2 permission list is loaded from the pinned CLI before model calls. The shared
`opencode-permissions.mjs` checker uses documented whole-value matching (`*` includes `/`),
checks nested secret paths, and also checks factory/fixer/reviewer token and edit guards.
This validates loaded rules and their expected semantics, not live tool execution. Temporary/cache/state files stay in `.factory-daily/`; only named publication
files, preflight results and PNG evidence are uploaded. The read-only evidence adapter
confines API reads to the current repository and browser navigation to the configured
app origin. Native fetch/grep are denied; bounded Git source search respects ignore rules and excludes env/PEM files without requiring ripgrep on runners. Complete/degraded lens reporting and retries are the next part of #2117;
passing this policy preflight alone does not establish that six lenses completed.
The older Sweeper and Janitor still use the GitHub action; their migration and
removal of the dormant legacy Fixer action are tracked in #2135.

OpenCode 2 adoption is tracked by capability, with execution evidence per slice:

| Capability | Factory use and status |
| --- | --- |
| Code Mode | #2136 enables expert batching; nested tools retain their permissions. |
| Native permissions and hard policies | #2136 generates expert rules; effective profiles and loaded policy configuration verified before inference. |
| Private CI servers | `--standalone` prevents attaching to another run's server. |
| Context compaction | Shared launcher retains 16,000 recent tokens and reserves 15% for compaction. |
| Background subagents | Prompt waits for completion; durable completion checks, failed-lens retries and degraded notifications remain #2117. |
| Session events and continuation | Bound artifact/validation recovery remains #2116; no blind continuation across changed heads. |
| Structured review decisions | Mandatory evidence and owner-decision handling remain #2110. |
| V2 plugin API | Shared runtime/consumer adapter extraction remains #2132. |

Provider-native compaction and warming require model/runner support and measured
benefit before adoption. The desktop-attached native browser does not serve headless
GitHub runners, so the pinned evidence browser remains the CI adapter. Existing
workflow workspaces and PR locks retain ownership of checkout isolation.
Sources: [tools](https://opencode.ai/docs/tools/),
[policies](https://opencode.ai/docs/policies/),
[compaction](https://opencode.ai/docs/compaction/).

A green, exact-head approved one-way Change is handed to the configured owner
and labelled `needs-human`, so it releases the consumer's active admission slot.
The merger reuses its other eligibility checks for this notification; it never
merges through that classification. A receipt signed with the existing review key binds the repository, PR number,
head, configured owner and authenticated resume generation. Trusted default-branch
pick/decision jobs verify it; the dispatch-only wake job receives no signing key.
This prevents the shared implementer identity forging or replaying a handoff,
and makes notification/label retries idempotent. Dry-run writes neither. Existing PR-write permission covers
PR comments and labels; no additional App scope is required.
