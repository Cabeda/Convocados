import { prisma } from "./db.server";
import { createLogger } from "./logger.server";
import { resolveJobAudience, type JobAudience } from "./eventAudience.server";
import type { TranslationKey } from "./i18n";
import pLimit from "p-limit";

const log = createLogger("notification-queue");

const BATCH_SIZE = 100;
const MAX_RETRIES = 3;
/** Max concurrent job processing to avoid overwhelming the DB connection pool */
const JOB_CONCURRENCY = 10;
/** Dead-letter jobs older than this are pruned on each drain run */
const DEAD_LETTER_TTL_DAYS = 30;
/**
 * A claim older than this belongs to a dead worker and is reclaimable. Wider
 * than a usual send so a healthy worker is rarely raced, but a fan-out larger
 * than the lease can still be claimed by a second worker: delivery is
 * at-least-once, and the token-guarded writes below only keep a stale worker
 * from overwriting the reclaimer's database state (#1735).
 */
export const CLAIM_LEASE_MS = 5 * 60 * 1000;
/**
 * Delay before a failed send may be claimed again: 30s after the first
 * failure, 60s after the second. Drains fire on every roster change, not only
 * on the five-minute cron, so the delay must outlast a busy burst of drains —
 * three roster changes in seconds must not spend the whole retry budget while
 * the provider is briefly down (#2281).
 */
export const NOTIFICATION_RETRY_BACKOFF_BASE_MS = 30_000;

/** Backoff after the n-th failed attempt (n starting at 1), doubling. */
export function notificationRetryBackoffMs(nextRetryCount: number): number {
  return NOTIFICATION_RETRY_BACKOFF_BASE_MS * 2 ** Math.max(0, nextRetryCount - 1);
}

/** /api/admin/stats counts reclaimed-then-delivered jobs in this window. */
export const RECLAIM_WINDOW_HOURS = 24;

export type NotificationJobType =
  | "player_joined"
  | "player_left"
  | "player_joined_bench"
  | "player_left_bench"
  | "player_left_promoted"
  | "event_details"
  | "reminder"
  | "post_game"
  | "game_full"
  | "spot_available"
  | "rsvp_request"
  | "game_cancelled"
  | "game_invite"
  | "bench_promoted_capacity"
  | "payment_confirmed"
  | "payment_self_reported"
  | "payment_payer_check_in"
  | "payer_assigned"
  | "payer_changed"
  | "payer_collecting"
  | "payer_vacant"
  | "recruitment"
  | "few_spots_left"
  | "player_invited"
  | "crew_captain_nominated"
  | "crew_captain_accepted"
  | "season_prep"
  | "know_player";

export interface NotificationJobPayload {
  title: string;
  key: TranslationKey;
  params: Record<string, string>;
  url: string;
  spotsLeft: number;
  /** Only set for "reminder" jobs — used to check per-timing push prefs */
  reminderType?: "24h" | "2h" | "1h";
  /**
   * The exact people this fact concerns (#1558). A crew captain change is not
   * "who follows the event", so the drain must not re-derive its audience.
   */
  recipientUserIds?: string[];
  /** With `recipientUserIds`: apply each person's mutes and the Event's defaults instead of delivering to all of them. */
  applyMutes?: boolean;
  /** Recruitment pings: deliver only to users off the current Game's Roster (#1750). */
  nonPlayingOnly?: boolean;
  /** Remove the owner even when they follow; a companion push covers them (#1750). */
  excludeOwner?: boolean;
}

/**
 * Enqueue a notification job.
 *
 * Returns a Promise so callers can await it when they need delivery guarantees
 * (e.g. tests). Fire-and-forget callers can ignore the return value — errors
 * are logged and never propagate to the caller.
 */
export function enqueueNotification(
  eventId: string,
  type: NotificationJobType,
  payload: NotificationJobPayload,
  senderClientId?: string,
): Promise<void> {
  return prisma.notificationJob
    .create({
      data: {
        eventId,
        type,
        payload: JSON.stringify(payload),
        senderClientId: senderClientId ?? null,
      },
    })
    .then(() => undefined)
    .catch((err: unknown) => {
      log.error({ eventId, type, err }, "Failed to enqueue notification job");
    });
}

const PLAYER_ACTIVITY_TYPES = new Set<string>([
  "player_joined", "player_left", "player_joined_bench", "player_left_bench", "player_left_promoted",
]);

/**
 * Group player-activity jobs for the same event within the grouping window.
 * Returns grouped jobs (collapsed) + non-activity jobs (passthrough).
 */
function groupPlayerActivityJobs(jobs: Array<{ id: string; eventId: string; type: string; payload: string; senderClientId: string | null; createdAt: Date; retryCount: number; claimedBy: string | null }>) {
  const activityByEvent = new Map<string, typeof jobs>();
  const other: typeof jobs = [];

  for (const job of jobs) {
    if (PLAYER_ACTIVITY_TYPES.has(job.type)) {
      const group = activityByEvent.get(job.eventId) ?? [];
      group.push(job);
      activityByEvent.set(job.eventId, group);
    } else {
      other.push(job);
    }
  }

  const grouped: Array<{ jobs: typeof jobs; eventId: string; payload: NotificationJobPayload; senderClientId: string | null; type: NotificationJobType }> = [];

  for (const [eventId, eventJobs] of activityByEvent) {
    if (eventJobs.length === 1) {
      // Single job — process normally
      other.push(eventJobs[0]);
      continue;
    }

    // Multiple player activity for same event — collapse
    const names: string[] = [];
    let latestPayload: NotificationJobPayload | null = null;
    for (const j of eventJobs) {
      const p = JSON.parse(j.payload) as NotificationJobPayload;
      latestPayload = p;
      if (p.params.name) names.push(p.params.name);
      else if (p.params.left) names.push(p.params.left);
    }

    const joinedCount = eventJobs.filter((j) => j.type.includes("joined")).length;
    const leftCount = eventJobs.filter((j) => j.type.includes("left")).length;

    let key: TranslationKey = "notifyPlayerActivityGrouped";
    const params: Record<string, string> = { count: String(names.length), names: names.slice(0, 3).join(", ") };
    if (joinedCount > 0 && leftCount === 0) {
      key = "notifyPlayersJoined";
      params.count = String(joinedCount);
    } else if (leftCount > 0 && joinedCount === 0) {
      key = "notifyPlayersLeft";
      params.count = String(leftCount);
    }

    grouped.push({
      jobs: eventJobs,
      eventId,
      payload: { ...(latestPayload as NotificationJobPayload), key, params },
      senderClientId: eventJobs[0].senderClientId,
      type: "player_joined" as NotificationJobType, // uses playerActivity prefs
    });
  }

  return { grouped, individual: other };
}

/**
 * Singleton guard: if a drain is already in progress, new callers piggyback
 * on the running drain instead of starting a concurrent one. This avoids
 * SQLite BUSY errors and the race where concurrent drains both see 0 pending
 * jobs because the first one already claimed them.
 *
 * After the running drain finishes, we do one more pass to pick up any jobs
 * that were enqueued while the drain was in progress.
 */
let _drainInFlight: Promise<DrainResult> | null = null;
let _drainAgain = false;

/** What one drain did, split so a dead-lettered batch cannot read as clean (#1775). */
export interface DrainResult {
  delivered: number;
  deadLettered: number;
}

export function drainNotificationQueue(): Promise<DrainResult> {
  if (_drainInFlight) {
    // A drain is already running — flag that we need another pass when it finishes
    _drainAgain = true;
    return _drainInFlight;
  }

  _drainInFlight = _doDrain()
    .then(async (count) => {
      // If new jobs were enqueued while we were draining, do one more pass
      if (_drainAgain) {
        _drainAgain = false;
        const extra = await _doDrain();
        return {
          delivered: count.delivered + extra.delivered,
          deadLettered: count.deadLettered + extra.deadLettered,
        };
      }
      return count;
    })
    .finally(() => {
      _drainInFlight = null;
      _drainAgain = false;
    });

  return _drainInFlight;
}

/**
 * Internal drain implementation.
 *
 * Claims each batch atomically via a transaction (SQLite-safe).
 * NOTE(postgres #236): Replace the $transaction claim with
 * `SELECT ... FOR UPDATE SKIP LOCKED` when migrating to Postgres to get
 * true atomic claiming under READ COMMITTED isolation.
 *
 * Failed jobs are retried up to MAX_RETRIES times, paced by
 * {@link notificationRetryBackoffMs} so a burst of drains cannot spend the
 * budget inside one provider outage (#2281); after that they are moved to
 * dead-letter state (failedAt set). Dead-letter jobs older than
 * DEAD_LETTER_TTL_DAYS are pruned on each run.
 */
/**
 * SQLITE_BUSY / "database is locked": another writer held the lock longer than
 * the busy timeout. It says nothing about the rows, only about timing.
 */
function isBusyError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /SQLITE_BUSY|database is locked/i.test(message);
}

/**
 * Claim up to BATCH_SIZE pending jobs in one transaction.
 *
 * Returns null instead of throwing when the lock was busy (#1346): the rows are
 * still pending, so the next drain — every enqueue schedules one, and the cron
 * runs on a timer — picks them up. A throw here propagated into whichever job
 * triggered the drain and dead-lettered it.
 */
async function claimBatchOrNull() {
  const now = new Date();
  const leaseCutoff = new Date(now.getTime() - CLAIM_LEASE_MS);
  const token = `${process.pid}:${now.getTime()}:${Math.random().toString(36).slice(2, 10)}`;
  try {
    return await prisma.$transaction(async (tx) => {
      const claimable = {
        processedAt: null,
        failedAt: null,
        OR: [{ claimedAt: null }, { claimedAt: { lt: leaseCutoff } }],
      };
      const pending = await tx.notificationJob.findMany({
        where: claimable,
        orderBy: { createdAt: "asc" },
        take: BATCH_SIZE,
        select: { id: true, claimedAt: true, claimedBy: true },
      });
      if (pending.length === 0) return [];
      const ids = pending.map((j) => j.id);
      // A reclaim is a dead worker's abandoned claim token. A row waiting out
      // its retry backoff has a claimedAt but no token (#2281) — claiming it
      // again when the backoff expires is a paced retry, not a crash loop.
      const reclaimedIds = pending
        .filter((j) => j.claimedAt !== null && j.claimedBy !== null)
        .map((j) => j.id);
      await tx.notificationJob.updateMany({
        where: { id: { in: ids }, ...claimable },
        data: { claimedAt: now, claimedBy: token },
      });
      if (reclaimedIds.length > 0) {
        await tx.notificationJob.updateMany({
          where: { id: { in: reclaimedIds }, claimedBy: token },
          data: { reclaimedAt: now },
        });
      }
      return tx.notificationJob.findMany({ where: { id: { in: ids }, claimedBy: token } });
    });
  } catch (err) {
    if (!isBusyError(err)) throw err;
    log.info({ err }, "Notification claim hit SQLITE_BUSY; leaving the batch to the next drain");
    return null;
  }
}

type ClaimedJob = { id: string; claimedBy: string | null };

/**
 * Refresh the lease on the rows this worker still holds, right before its send.
 * A batch can take longer than one lease at concurrency 10, so the claim is
 * renewed per job rather than once for the whole batch. Returns false when
 * another worker has taken the row: this worker must not send it again.
 */
async function renewClaim(jobs: ClaimedJob[]): Promise<boolean> {
  if (jobs.length === 0) return true;
  const token = jobs[0].claimedBy;
  if (!token || jobs.some((job) => job.claimedBy !== token)) return false;
  const renewed = await prisma.notificationJob.updateMany({
    where: {
      id: { in: jobs.map((job) => job.id) },
      processedAt: null,
      failedAt: null,
      claimedBy: token,
    },
    data: { claimedAt: new Date() },
  });
  return renewed.count === jobs.length;
}

/**
 * Mark a job delivered once its send finished. Guarded on the claim token: a
 * worker whose lease expired must not overwrite the verdict of the worker that
 * reclaimed the row. It cannot un-send a delivery that already went out, so a
 * completed send that raced the reclaim is accepted as a duplicate.
 */
async function markDelivered(job: ClaimedJob) {
  await prisma.notificationJob
    .updateMany({
      where: { id: job.id, claimedBy: job.claimedBy },
      data: { processedAt: new Date(), claimedAt: null, claimedBy: null },
    })
    .catch((err: unknown) => log.error({ jobId: job.id, err }, "Failed to mark notification delivered"));
}

/**
 * Release a claim after a failed send, guarded on the same token. A stale
 * worker whose row was reclaimed must leave the reclaimer's state alone.
 *
 * A row that will retry keeps a `claimedAt` but no token (#2281): claiming is
 * lease-based, so the timestamp is set one lease before the backoff expires,
 * which leaves the row unclaimable until then. Clearing the token keeps the
 * paced retry from reading as a stale worker's reclaim on /api/admin/stats,
 * and keeps a worker that lost its claim from overwriting the new state.
 * A dead-lettered row clears both.
 */
async function releaseClaim(job: ClaimedJob, data: { failedAt?: Date; retryCount?: number }) {
  const backoffClaimedAt =
    data.failedAt !== undefined
      ? null
      : new Date(Date.now() + notificationRetryBackoffMs(data.retryCount ?? 1) - CLAIM_LEASE_MS);
  await prisma.notificationJob
    .updateMany({
      where: { id: job.id, claimedBy: job.claimedBy },
      data: { processedAt: null, claimedAt: backoffClaimedAt, claimedBy: null, ...data },
    })
    .catch((err: unknown) => log.error({ jobId: job.id, err }, "Failed to release notification claim"));
}

async function _doDrain(): Promise<DrainResult> {
  // Lazy import to avoid circular dependency
  const { sendPushToEvent } = await import("./push.server");

  // Prune stale dead-letter jobs first
  const cutoff = new Date(Date.now() - DEAD_LETTER_TTL_DAYS * 24 * 60 * 60 * 1000);
  await prisma.notificationJob
    .deleteMany({ where: { failedAt: { lt: cutoff } } })
    .catch((err: unknown) => log.error({ err }, "Failed to prune dead-letter jobs"));

  const limit = pLimit(JOB_CONCURRENCY);
  let delivered = 0;
  let deadLettered = 0;

  while (true) {
    // Atomically claim a batch inside a transaction.
    // NOTE(postgres #236): swap this block for SELECT FOR UPDATE SKIP LOCKED.
    const jobs = await claimBatchOrNull();

    // A busy database means another writer held the lock past the busy
    // timeout. Nothing was claimed, nothing is lost: the rows are still
    // pending, and the next drain takes them. Throwing here instead failed the
    // *caller's* job — a reminder dead-lettered because a concurrent drain was
    // writing (#1346). Ending the pass is the whole recovery.
    if (jobs === null) return { delivered, deadLettered };
    if (jobs.length === 0) break;

    const { grouped, individual } = groupPlayerActivityJobs(jobs);

    // Process grouped notifications (collapsed player activity)
    await Promise.allSettled(
      grouped.map((group) =>
        limit(async () => {
          try {
            if (!(await renewClaim(group.jobs))) {
              log.info({ eventId: group.eventId }, "Notification group claim lost; skipping duplicate delivery");
              return;
            }
            const audience = await resolveJobAudience(group.eventId, group.type, {
              excludeUserIds: group.senderClientId ? [group.senderClientId] : [],
            });
            // Idempotent: write the inbox before the sent verdict (#1775); the
            // group's own enqueue time bounds dedupe so later identical content still writes.
            const enqueuedAt = new Date(Math.min(...group.jobs.map((job) => job.createdAt.getTime())));
            await createInAppNotifications(audience, group.type, group.payload, enqueuedAt);
            const pushResult = await sendPushToEvent(
              group.eventId,
              group.payload.title,
              group.payload.key,
              group.payload.params,
              group.payload.url,
              group.payload.spotsLeft,
              group.senderClientId ?? undefined,
              group.type,
              undefined,
              audience,
            );
            if (pushResult?.ok === false) throw new Error("push provider rejected every attempted send");
            for (const job of group.jobs) {
              await markDelivered(job);
            }
            delivered += group.jobs.length;
          } catch (err: unknown) {
            log.error({ eventId: group.eventId, err }, "Failed to process grouped notification");
            // Spend the same retry budget as the individual branch: a failed
            // collapsed send otherwise leaves processedAt stamped, failedAt
            // null and no retry — a whole drain's joins silently lost.
            for (const job of group.jobs) {
              const nextRetry = job.retryCount + 1;
              if (nextRetry >= MAX_RETRIES) {
                await releaseClaim(job, { failedAt: new Date() });
                deadLettered += 1;
              } else {
                await releaseClaim(job, { retryCount: nextRetry });
              }
            }
          }
        }),
      ),
    );

    // Process individual (non-grouped) notifications
    await Promise.allSettled(
      individual.map((job) =>
        limit(async () => {
          try {
            if (!(await renewClaim([job]))) {
              log.info({ jobId: job.id }, "Notification claim lost; skipping duplicate delivery");
              return;
            }
            const payload = JSON.parse(job.payload) as NotificationJobPayload;
            const type = job.type as NotificationJobType;
            // One resolution per job: push, mobile push and the in-app feed all
            // read this one list, so a channel cannot reach a different answer.
            const audience = await resolveJobAudience(job.eventId, type, {
              excludeUserIds: job.senderClientId ? [job.senderClientId] : [],
              ...(payload.recipientUserIds ? { onlyUserIds: payload.recipientUserIds } : {}),
              ...(payload.applyMutes ? { applyMutes: true } : {}),
              ...(payload.nonPlayingOnly ? { nonPlayingOnly: true } : {}),
              ...(payload.excludeOwner ? { excludeOwner: true } : {}),
            });
            // Idempotent: write the inbox before the sent verdict (#1775).
            await createInAppNotifications(audience, type, payload, job.createdAt);
            const pushResult = await sendPushToEvent(
              job.eventId,
              payload.title,
              payload.key,
              payload.params,
              payload.url,
              payload.spotsLeft,
              job.senderClientId ?? undefined,
              type,
              payload.reminderType,
              audience,
            );
            if (pushResult?.ok === false) throw new Error("push provider rejected every attempted send");
            await markDelivered(job);
            delivered += 1;
          } catch (err: unknown) {
            log.error({ jobId: job.id, eventId: job.eventId, type: job.type, err }, "Failed to process notification job");
            const nextRetry = job.retryCount + 1;
            if (nextRetry >= MAX_RETRIES) {
              await releaseClaim(job, { failedAt: new Date() });
              deadLettered += 1;
              log.error({ jobId: job.id }, "Notification job moved to dead-letter after max retries");
            } else {
              await releaseClaim(job, { retryCount: nextRetry });
            }
          }
        }),
      ),
    );

    if (jobs.length < BATCH_SIZE) break;
  }

  return { delivered, deadLettered };
}

/**
 * Reclaimed-then-delivered jobs inside the window — surfaced via
 * /api/admin/stats. A stale claim is normally a restart; a number that keeps
 * climbing means a worker is crashing mid-drain, and the notifications are
 * being delayed rather than lost, which is the whole point of the lease.
 */
export async function countReclaimedDeliveredNotifications(now: Date = new Date()): Promise<number> {
  const since = new Date(now.getTime() - RECLAIM_WINDOW_HOURS * 3_600_000);
  return prisma.notificationJob.count({
    where: { reclaimedAt: { gte: since }, processedAt: { not: null } },
  });
}

/**
 * Create in-app notification records for the job's already-resolved audience.
 * These persist so users can see missed notifications in their feed.
 *
 * The feed reads the same mute + role-tier verdict push read off the same
 * {@link JobAudience}, applied once per job. What it does not read is push's
 * transport preference: a row here is how a Follower reads back a notification
 * they were never pushed, so `pushEnabled` must not gate it.
 */
async function createInAppNotifications(
  audience: JobAudience,
  type: NotificationJobType,
  payload: NotificationJobPayload,
  enqueuedAt: Date,
) {
  const { eventId } = audience;
  try {
    const recipients = audience.userIds.filter((userId) => audience.decisions.get(userId) !== "vetoed");
    if (recipients.length === 0) return;

    const body = `${payload.key}:${JSON.stringify(payload.params)}`;
    // Idempotent on a retry: only rows this job's own attempts could have written count (#1775).
    const existing = await prisma.inAppNotification.findMany({
      where: { eventId, type, userId: { in: recipients }, createdAt: { gte: enqueuedAt } },
      select: { userId: true, body: true },
    });
    const written = new Set(existing.map((row) => `${row.userId}\u0000${row.body}`));
    const data = recipients
      .filter((userId) => !written.has(`${userId}\u0000${body}`))
      .map((userId) => ({ userId, eventId, type, title: payload.title, body, url: payload.url }));
    if (data.length > 0) await prisma.inAppNotification.createMany({ data });
  } catch (err) {
    log.error({ eventId, type, err }, "Failed to create in-app notifications");
  }
}
