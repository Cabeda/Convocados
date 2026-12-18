# Master bot setup

Pause the factory before merging the rollout or changing its credentials.

```sh
gh variable set FACTORY_PAUSED --body true
```

The Factory starts with one GitHub App. Logical roles use the default identity in
`factory.yaml`. An individual role can select another identity later.
The CLA workflow resolves active App accounts from that same registry. Changing
a role's identity needs no separate CLA allowlist entry or signature by the bot.

## Register or reuse the App

1. Open https://github.com/settings/apps/new. You can also edit the existing Factory App.
2. Choose a unique name and use the repository URL as its homepage.
3. Disable Active under Webhook. Actions schedules and dispatches drive the Factory.
4. Install on only this account and select only Convocados during installation.
5. Grant repository permissions from this table. Metadata read access is automatic.

| Permission | Access |
|---|---|
| Contents | Read and write |
| Pull requests | Read and write |
| Issues | Read and write |
| Actions | Read |
| Checks | Read and write |
| Discussions | Read and write, for the existing daily digest |

Checks write publishes the review result on the PR commit. Code scanning and
Dependabot alerts read access can be added when those experts need private findings.
The App uses repository-scoped installation tokens with a permission subset per job.

6. When reusing an App, approve the new permissions on its installation as well as saving the registration.
7. Copy the App's client ID and generate a private key on its settings page.
8. Set `identities.master.login` in `factory.yaml` to the App slug followed by `[bot]`.
9. For the existing single App, store its ID and key using the compatibility settings.

```sh
gh variable set FACTORY_APP_ID --body '<client ID>'
gh secret set FACTORY_APP_KEY < /absolute/path/to/downloaded-private-key.pem
```

Generate a separate random review signing key and store it as `FACTORY_REVIEW_KEY`.
Keep it stable when rotating App credentials. Existing signatures are reissued by
fresh reviews after switching the signing key.

```sh
openssl rand -hex 32 | gh secret set FACTORY_REVIEW_KEY
```

Set `FACTORY_MODEL` and the matching provider secret, such as `OPENCODE_API_KEY`.
`FACTORY_PAUSED=true` stops delivery actions. Finish setup and the dry runs before
setting it to `false`.

## Single bot review protection

Merge the configuration and delivery layers while paused, retaining existing CI, security
checks and owner-only writes. Merge the review publisher layer before requiring its new check.
Finish the remaining layers and run setup validation before unpausing.

A GitHub App cannot approve its own PR. The trusted reviewer publishes a signed
verdict and a `Factory Review` check for the exact head SHA. In every ruleset that
applies to main, require that check from the configured Reviewer App, preserve CI,
PR Links Issue and CodeQL, and set the native approval count to zero and disable required last-push approval for single-App
operation. Preserve the PR requirement and prevent direct writes to main.

If a writer restriction excludes the App, allow it through that restriction only.
Granting a bypass on a ruleset containing checks would also bypass those checks.
Test a deliberately refused PR and a successful PR before enabling automatic merges.
The factory configuration and workflow changes themselves require owner review.

The runtime opens PRs as the App. Keep the `FACTORY_PAT` secret (repository administration read) for the owner-dispatched `factory: setup check`: its rules API read requires Administration, which the App intentionally lacks.
GitHub mobile mention notifications deliver decision requests to the configured owner.
Enable them in GitHub and on the phone, then verify delivery with a test incident.

## Trusted pull request events

GitHub's [public-repository event policy](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target)
blocks `pull_request_target` unless an applicable event policy allows it. From a
reviewed checkout of `main`, use the owner's administrative `gh` session:

```sh
node scripts/factory/actions-policy.mjs
node scripts/factory/actions-policy.mjs --apply
```

The first command only plans. The second creates or updates the named repository
policy and verifies its read-back. The declared configuration is
`.github/factory-actions-policy.json`; it targets only CLA and owner decisions,
retaining their comment, issue, schedule and manual events. Additional restrictions
or inherited policies require manual review. Keep Administration off the App.
Adding a role bot needs no event-policy entry. Preview cleanup needs its own review
and scoped policy; this setup does not enable privileged events repository-wide.

## Role permissions

The master installation grants the union below. Each job receives its role's subset.
Workflow dispatch uses the workflow's own Actions write permission.

| Role | Repository permissions |
|---|---|
| Orchestrator and expert publisher | Issues write, Discussions write |
| Implementer | Contents write, Pull requests write, Issues write |
| Repairer | Contents write, Pull requests write, Issues write, Actions read |
| Conflict integrator | Contents write, Pull requests write, Issues write, Actions read |
| Reviewer and trusted publisher | Contents read, Pull requests write, Issues read, Checks write |
| Merger | Contents write, Pull requests write, Issues read |
| Janitor and owner escalation | Contents write, Pull requests write, Issues write |
| Operator | Issues write, Actions read, separate app-scoped Fly credentials |
| Sweeper | Contents read, Pull requests write, Issues write |

## Split a role into its own bot

Register and install the new App with the permissions its jobs request. Store all
identity credentials in one Actions secret named `FACTORY_IDENTITIES`. Its JSON shape is

```json
{
  "master": { "clientId": "Iv1.example", "privateKey": "<PEM file contents with escaped newlines>" },
  "reviewer": { "clientId": "Iv1.other", "privateKey": "<PEM file contents with escaped newlines>" }
}
```

Prepare this file locally with restricted permissions and import it through stdin.

```sh
gh secret set FACTORY_IDENTITIES < /absolute/path/to/identities.json
```

Add `identities.reviewer.login` and set `roles.reviewer.identity` to `reviewer` in
`factory.yaml`. Other roles inherit the master identity. Re-run setup validation and
change the required check's source App. Native approvals can then be required too.
Keep role attribution in workflow logs even while several roles share one App.

## Verify activation

Run the `factory: setup check` workflow. It validates the App credentials, requested
installation permissions, registered login and main review requirements. Fix every
reported problem before unpausing delivery.

Run the factory workflows manually on a disposable two-way-door issue. Confirm issue
promotion, one implementation, a current-head review, CI, merge and public health.
Exercise conflict repair and a blocked decision before relying on unattended work.
Check the daily expert workflow's successful run and digest each day during rollout.

App registration reference
https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app

## Operations and owner decisions

`factory: operations` checks public health every five minutes and after a Release
run. Recovery waits while the web or scheduler deployment job is running; Play Store
publication can continue independently. Release also verifies public health after deploying the web image. Scheduled
Actions can be delayed. An external uptime service can invoke the operations
workflow through an authenticated workflow dispatch and independently notify you.

The initial recovery runbook restarts each configured Fly service once per incident.
Set `FLY_DEPLOY_TOKEN` for the web app and `FLY_SCHEDULER_TOKEN` for the scheduler.
The incident records the attempt before restarting. Persistent health failure
mentions the owner and applies `needs-human`. Check incident links and workflow
logs for the failure, then supply the decision. Automatic image rollback requires
a separately approved compatibility-aware runbook.

The owner-decision workflow mentions the owner when an Issue or PR becomes blocked. Record the
needed decision and comment `/factory resume` from the account in `owner`.
This deterministic controller runs independently of advisory housekeeping. Event
and scheduled passes share a lock per Issue or PR, recheck its current hold,
clear the blocking labels, and wake the dispatcher only after a valid resume.
The `factory:resume-pending` handoff remains until dispatch succeeds, so a failed
acknowledgement or wake is retried by the backup sweep. Resume commands must be
later than the latest block; if both timestamps share a second, send the command again.
That exact owner command renews the bounded repair budget. Other commenters cannot
renew it. The pause switch stops remediation while monitoring continues.
