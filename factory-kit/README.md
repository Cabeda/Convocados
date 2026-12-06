# Agentic pipeline (kit)

The reusable half of this repo's delivery loop: a config contract, a quality-gate
runner, and later the reusable workflows that implement, review and merge pull
requests with agents.

**Status:** first slice — config contract, validator and JSON Schema. The gate
runner, `doctor`, the composite action and the reusable workflow land next.
The running Convocados factory still reads `factory.json`; this experimental
`factory.yaml` contract has no runtime consumer yet. Extraction and the adapter
belong to #2132; merging this slice does not switch the running factory's config.

## Why a config file

Every project-specific decision lives in one `factory.yaml`:

- which agent harness and model implement, and which one reviews;
- which GitHub App acts by default, with an optional reviewer override;
- the quality gates and where they apply;
- the scope cap and the paths that always need a human;
- the issue labels that start and stop the loop.

The kit itself reads the file and never hardcodes a repo, a vendor or a label.

## One App first, separate role identities later

The example defines credentials once under `vcs.actors.implementer`; an omitted
`vcs.actors.reviewer` inherits them. Add that override to move the reviewer to a
separate App without changing agent models or other settings.

A shared App requires `review.submit: comment`, because GitHub refuses native
self-approval. A comment alone grants no merge authority: the future adapter must
keep the model read-only and publish a source-bound required review check from a
separate trusted job, as Convocados already does. Native `submit: review` requires
separate credential references; the future doctor must verify the resolved App IDs.
This slice parses configuration only and does not install or activate that adapter.

## Validate

```bash
node factory-kit/src/cli.ts validate --config factory.yaml
```

Exit codes: `0` valid · `3` invalid (every problem printed, one per line) ·
`64` bad usage.

Omitting `--config` selects `factory.yaml`. A missing value, unknown flag,
duplicate flag or trailing argument returns `64`, even if the default file is valid.

The JSON Schema (`config.schema.json`) gives editors completion and inline
errors; the loader is the authority at runtime.

## Vocabulary

This kit uses software-engineering terms, not the factory's house names:

| House name | Term here |
|---|---|
| Change | pull request |
| Gate 1 / Gate 2 | pre-push checks / CI |
| Attempt | retry |
| Round | review round |
| Blocked | needs-human |
| Fixer / Factory | implementer |
| Explorer | scanner |
| Sweeper / Janitor / Sentinel | triage / scheduler / health monitor |

Label `agent:*` replaces `factory:*`; the config names its own labels, so a repo
can migrate one label at a time.

## Roadmap

1. **Config + schema** (this slice): the contract every later piece reads.
2. `doctor`: credentials, App permissions, review mode/protection, goal file, gate commands.
3. `gate`: the config-driven quality gate (scope cap, conditional steps).
4. Composite action + reusable workflow: deliver, review, sweep.
5. `init`: write the config, the caller workflow, and the App/ruleset checklist.
