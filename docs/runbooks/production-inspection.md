# Inspecting Production

How to answer "what is production actually doing?" without guessing. Covers the
database, the job queue, the scheduler, and logs. Two traps cost a debugging
session: the production image has **no `sqlite3` CLI**, and **`fly logs` only
returns a recent buffer**. Historical log
search is a separate interface with seven-day retention.

## Where things run

| Process | Fly app | Owns |
|---|---|---|
| Web app | `convocados` | the SQLite database at `/data/db.sqlite`, Litestream, and **all** job execution |
| Scheduler worker | `convocados-scheduler` | nothing but the poll loop — it calls the web app |

The scheduler is a **dumb poller**: it fetches due jobs and asks the web app to
process them (`scheduler/index.ts` → `POST /api/internal/jobs/:id/process`).
Job side effects therefore run **inside the web app**, so job errors appear in
the **web app's** logs, not the scheduler's. Looking at `convocados-scheduler`
logs for a job failure is a dead end.

## Read-only database queries

Use the wrapper — it opens `better-sqlite3` in readonly mode over `fly ssh`, and
refuses anything that is not `SELECT` / `PRAGMA` / `WITH`:

```bash
scripts/prod-query.sh "SELECT type, count(*) c FROM ScheduledJob GROUP BY type"
scripts/prod-query.sh "SELECT id, type, failedAt, lastError FROM ScheduledJob WHERE failedAt IS NOT NULL ORDER BY failedAt DESC"
```

Do **not** run bare `sqlite3` over `fly ssh console` — the binary is not in the
image (`executable file not found`); that is the trap the wrapper exists to
avoid. Never copy `/data/db.sqlite` to your machine to "just query it" — it
holds user emails and other PII; query it where it lives, read-only.

## The scheduled-job queue

`ScheduledJob` rows carry the queue. Key fields and semantics:

- `type` — `reminder_24h` / `reminder_2h` / `reminder_1h` / `post_game` / `backfill_merged_identity`.
- `runAt` — when it becomes due (backoff pushes this forward on retry).
- `retryCount` — attempts so far; the 3rd failure dead-letters the job.
- `failedAt` — set on dead-letter. `lastError` carries the (truncated) reason and is
  written on **every** failed attempt (cleared on success), so both a retrying and a
  dead-lettered job are diagnosable from the row. Before `lastError` existed, the reason
  lived only in stdout — whose searchable history expires after seven days.

Note that `countFailedJobs()` / `/api/health`'s `failedJobs` is **cumulative**: a
dead-letter row is never pruned, so the count includes fixes from long ago. Check
`lastError` and `failedAt` before treating any of it as live.

```bash
# Any job with a recorded failure (retrying or dead-lettered), newest first:
scripts/prod-query.sh "SELECT type, lastError, datetime(failedAt/1000,'unixepoch') AS dead_at FROM ScheduledJob WHERE lastError IS NOT NULL ORDER BY failedAt DESC"
```

Admin users also see this list rendered on `/admin` (a "Scheduler job failures" table) and
via `GET /api/admin/stats` (`jobFailures`, each flagged `deadLettered`); the public
`/api/health` shows only the count and never echoes internal error text.

## Logs

```bash
fly logs -a convocados           # live tail / recent buffer
fly logs -a convocados-scheduler # the poll loop; rarely what you want
```

Fly retains searchable stdout/stderr for **seven days**, separately from the
recent 100-event buffer returned by `fly logs --no-tail`. Use **Search logs in
Grafana** in the app dashboard for historical queries. Do not infer that older
logs are unavailable from an empty CLI buffer.

For programmatic access, the [Fly logs API guide](https://docs.fly.io/monitoring/logs-api-options)
documents `GET https://api.fly.io/api/v1/apps/:app/logs`. Pass `next_token` as a
nanosecond Unix timestamp to start at the desired time, then page forward using
`meta.next_token` until the audit cutoff. The response contains a `data` array;
log fields are under each entry’s `attributes`. Recent `fly auth token` output
uses the `Authorization: FlyV1 <token>` scheme. Keep credentials in memory or
environment variables and never print them or save them in reports.

[Log search](https://docs.fly.io/monitoring/search-logs) is currently a free beta,
not a long-term error archive. A query may start later than the requested cutoff
when older entries have expired. Report the actual earliest/latest timestamps
and collection gaps. `ScheduledJob.lastError` persists the reason **on the row**
after the log window expires.

The other queue is different: `NotificationJob` (the notification outbox) stores only
`failedAt` for a dead-letter, **not** a reason, and prunes dead-letters after 30 days
(`DEAD_LETTER_TTL_DAYS`). To chase a notification failure, read the notification job's
`failedAt` and correlate with logs while they are still live.

## Did the merge actually deploy?

Merging to `main` is the deploy, but a green merge is not proof one happened. `release.yml`
triggers on `CI` completing, so **a CI run that never completes leaves the Release `skipped`**
and nothing reaches production — twice in one session this was mistaken for a deploy until the
workflow history was read.

```bash
gh run list --branch main --workflow Release --limit 3 \
  --json displayTitle,conclusion,createdAt,headSha
```

Read the row for your merge commit:

- `success` — version bumped, tagged, Fly deployed, Play internal track published, scheduler
  worker deployed.
- `skipped` — **nothing shipped.** Either CI had not completed when the Release was evaluated,
  or it was cancelled by a newer push superseding the run.
- absent — the Release never triggered; check the `CI` run for that sha first.

Confirm from the other end too: `package.json`'s `version` on `main` should have moved, and the
health endpoint below reports the running scheduler.

## Health

```bash
curl -s https://convocados.cabeda.dev/api/health | jq
```

Reports DB mode/size, Litestream status, and `scheduler: { running, failedJobs }`.
`litestream.enabled` is false when `BACKUPS_ENABLED=false`; that is an explicit
no-off-host-backup posture, not a replication failure, and health does not mark it
degraded for it. The app reads the normalized `BACKUPS_ENABLED_NORMALIZED` /
`BACKUPS_ACTIVE` flags that `start.sh` exports, so the two cannot disagree.

`db.createdThisBoot` is true when the schema was applied after this boot started,
and `db.oldestMigrationAt` is the earliest `_prisma_migrations` timestamp.
`db.provenance` is `known` when that timestamp parses and `unknown` when the
history is missing or its raw value cannot be read; the raw value is logged once
so the production shape can be identified. Health sets `degraded: true` when the
database was created this boot, when it has no Events and its oldest migration is
under an hour old, or when it has no Events and its migration history is missing —
the shape a lost volume leaves after `prisma migrate deploy` recreates an empty
schema. The status stays `ok` on purpose: a 503 would remove the instance from
Fly's load balancer and the scheduler polls through that URL.

External monitors should probe `/api/health/strict` instead. It returns the same
body but a 503 while `degraded` is true, so a stale scheduler heartbeat, a lost
volume or a failing replica raises an alarm within the monitor's interval. Fly's
own `[http_service]` check keeps using `/api/health`; switching it to the strict
route would recreate the deadlock the public status code avoids.

## Related

- [Disaster recovery](../disaster-recovery.md) — restoring the database.
- [Point-in-time recovery](./point-in-time-recovery.md), [full recovery from zero](./full-recovery-from-zero.md).
