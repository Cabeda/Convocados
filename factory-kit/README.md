# Agentic pipeline (kit)

The reusable half of this repo's delivery loop: a config contract, a quality-gate
runner, and later the reusable workflows that implement, review and merge pull
requests with agents.

**Status:** first slice — config contract, validator and JSON Schema. The gate
runner, `doctor`, the composite action and the reusable workflow land next.

## Why a config file

Every project-specific decision lives in one `factory.yaml`:

- which agent harness and model implement, and which one reviews;
- which GitHub Apps act (two, never one);
- the quality gates and where they apply;
- the scope cap and the paths that always need a human;
- the issue labels that start and stop the loop.

The kit itself reads the file and never hardcodes a repo, a vendor or a label.

## Two actors, always

GitHub refuses an approval from the pull request's author. The implementer and
the reviewer are therefore two Apps with their own installation tokens, and the
config refuses to load when both point at the same App ID. An agent that can
approve its own work is not a review.

## Validate

```bash
node factory-kit/src/cli.ts validate --config factory.yaml
```

Exit codes: `0` valid · `3` invalid (every problem printed, one per line) ·
`64` bad usage.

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
2. `doctor`: secrets, App permissions, distinct actors, goal file, gate commands.
3. `gate`: the config-driven quality gate (scope cap, conditional steps).
4. Composite action + reusable workflow: deliver, review, sweep.
5. `init`: write the config, the caller workflow, and the App/ruleset checklist.
