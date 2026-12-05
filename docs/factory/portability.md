# Extracting the factory

Convocados is the first consumer and live test repository. The intended distribution
is a versioned factory runtime with a GitHub integration; a consumer supplies policy,
agent instructions and validation commands. A separate factory repository is not
required to test these interfaces here.

The current configuration entry point is `factory.json`. `FACTORY_CONFIG` can point
to another JSON policy file, including from a consuming checkout after extraction.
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
