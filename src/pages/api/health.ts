import type { APIRoute } from "astro";
import { promises as fs } from "node:fs";
import { prisma, prismaReady } from "../../lib/db.server";
import { SCHEDULER_HEARTBEAT_ID, countFailedJobs, countNotificationDeadLetters } from "../../lib/scheduler.server";
import { createLogger } from "../../lib/logger.server";

const log = createLogger("health");

/** Health is polled every few seconds; an unreadable migration shape is worth
 * reporting once per episode, not on every poll. */
let loggedUnreadableMigration = false;

/** Test-only hook: the once-per-episode flag survives between cases in a file. */
export function resetHealthProvenanceLog(): void {
  loggedUnreadableMigration = false;
}

/** Scheduler polls every 5–30s; anything older than 3min means it's down.
 * (3min tolerates maintenance timeouts + rotating deploys without false alarms.) */
const SCHEDULER_STALE_MS = 3 * 60 * 1000;

/** Litestream only syncs when the WAL changes, so a quiet night is not a
 * failure. A full day without a successful sync is: the R2 outage in #1487
 * went unnoticed for ~95h because health only checked the supervisor process. */
const LITESTREAM_STALE_SECONDS = 24 * 60 * 60;
const LITESTREAM_SOCKET = "/var/run/litestream.sock";

/** A migration applied this recently, with no events, is the shape a DB
 * recreated by `migrate deploy` leaves behind. Widen only with evidence. */
const FRESH_DB_WINDOW_MS = 60 * 60 * 1000;

/** Fly probes every few seconds; one DB pass per window answers the platform's
 * liveness question. Keep this at 5s or less so a cached body is never older
 * than a single probe timeout (fly.toml). */
const HEALTH_CACHE_TTL_MS = 5_000;

let cachedHealth: { body: Record<string, unknown>; expiresAt: number } | null = null;
let inFlightHealth: Promise<Response> | null = null;

/** Test-only hook: the module-level cache survives between cases in a file. */
export function resetHealthCache(): void {
  cachedHealth = null;
  inFlightHealth = null;
}

function resolveDbPath(): string {
  const url = process.env.DATABASE_URL || "file:./prisma/dev.db";
  return url.replace(/^file:/, "");
}

/** start.sh exports APP_BOOT_AT as epoch seconds; tests and other callers may
 * pass milliseconds. Fall back to this process's start when it is absent. */
function resolveBootAt(): number {
  const raw = process.env.APP_BOOT_AT;
  const parsed = raw ? Number(raw) : NaN;
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed < 1e12 ? parsed * 1000 : parsed;
  }
  return Date.now() - process.uptime() * 1000;
}

/** `_prisma_migrations` timestamps are ISO text from Prisma, but raw SQLite
 * writers can leave a space-separated UTC string. */
function parseMigrationTimestamp(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const ms = value < 1e12 ? value * 1000 : value;
    const parsed = new Date(ms);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (typeof value !== "string" || value.length === 0) return null;
  // Prisma 7 may store epoch ms as text; parse it as a number first.
  if (/^\d+$/.test(value.trim())) {
    const num = Number(value.trim());
    if (Number.isFinite(num) && num > 0) {
      const ms = num < 1e12 ? num * 1000 : num;
      const parsed = new Date(ms);
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
  }
  const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

async function probeHealth(): Promise<Response> {
  try {
    // Surface startup-pragma failures instead of silently swallowing them:
    // if WAL/optimize/etc. couldn't be applied, the DB is not healthy.
    await prismaReady;
    // Verify both read and write capability
    await prisma.$queryRaw`SELECT 1`;
    // Write check: SQLite-specific — verify WAL mode is active
    const pragmaResult = await prisma.$queryRawUnsafe(
      "PRAGMA journal_mode"
    ) as { journal_mode: string }[];
    const journalMode = pragmaResult[0]?.journal_mode ?? "unknown";

    // Size/drift metrics: page_count is the total file size in pages,
    // freelist_count is pages freed by deletes that were never reclaimed —
    // a large ratio here means VACUUM/incremental_vacuum is overdue.
    const pageCountResult = await prisma.$queryRawUnsafe("PRAGMA page_count") as Record<string, bigint>[];
    const freelistResult = await prisma.$queryRawUnsafe("PRAGMA freelist_count") as Record<string, bigint>[];
    let walSizeBytes = 0;
    try {
      walSizeBytes = (await fs.stat(`${resolveDbPath()}-wal`)).size;
    } catch {
      // WAL file may not exist yet (no writes since open); 0 is accurate then
    }

    // Provenance: a migrated-schema-but-empty database is what a lost volume
    // looks like. `oldestMigrationAt` proves when the schema was first applied;
    // comparing it with the boot marker start.sh exports distinguishes a fresh
    // database from an established one that merely got a new migration.
    const oldestResult = await prisma.$queryRawUnsafe(
      "SELECT MIN(started_at) AS oldestMigrationAt FROM _prisma_migrations",
    ) as { oldestMigrationAt: string | null }[];
    const rawOldestMigrationAt = oldestResult[0]?.oldestMigrationAt ?? null;
    const oldestMigrationAt = parseMigrationTimestamp(rawOldestMigrationAt);
    // No readable timestamp is not proof of a fresh database, but it is not a
    // healthy reading either. A missing value (an empty/lost migration history)
    // or a shape the parser cannot read both leave provenance unknown; log the
    // raw value once so production's shape is identified, not guessed.
    const provenanceUnknown = oldestMigrationAt === null;
    if (!provenanceUnknown) {
      // A second unreadable episode (restore, another lost volume) must log.
      loggedUnreadableMigration = false;
    } else if (!loggedUnreadableMigration) {
      loggedUnreadableMigration = true;
      log.warn(
        { rawOldestMigrationAt },
        "unreadable or missing _prisma_migrations.started_at; database provenance unknown",
      );
    }
    const eventCount = await prisma.event.count();
    const createdThisBoot =
      oldestMigrationAt !== null && oldestMigrationAt.getTime() >= resolveBootAt();
    const migrationAgeMs =
      oldestMigrationAt === null ? null : Date.now() - oldestMigrationAt.getTime();
    // A null history on an empty database is the recreated-volume shape: with no
    // timestamp nothing proves the database predates this boot, so surface it.
    // A non-null unparseable value stays undegraded so a routine migration
    // deploy cannot raise a false alarm.
    const missingMigrationHistory = rawOldestMigrationAt === null;
    const freshDatabase =
      createdThisBoot ||
      (eventCount === 0 &&
        (missingMigrationHistory ||
          (migrationAgeMs !== null && migrationAgeMs < FRESH_DB_WINDOW_MS)));

    const response: Record<string, unknown> = {
      status: "ok",
      db: {
        journalMode,
        writable: true,
        pageCount: Number(Object.values(pageCountResult[0] ?? {})[0] ?? 0),
        freelistCount: Number(Object.values(freelistResult[0] ?? {})[0] ?? 0),
        walSizeBytes,
        createdThisBoot,
        provenance: provenanceUnknown ? "unknown" : "known",
        oldestMigrationAt: oldestMigrationAt?.toISOString() ?? null,
      },
    };

    // Body-only: a 503 removes the instance from Fly's load balancer, and the
    // scheduler polls through that URL. An empty-but-migrated DB is a signal
    // for a human, not a reason to take the app out of rotation.
    if (freshDatabase) {
      response.degraded = true;
    }

    // In production, check Litestream. Process-up is not replication-current:
    // `litestream list` reads the daemon's last successful sync from the
    // control socket (enabled in litestream.yml).
    if (process.env.NODE_ENV === "production") {
      // start.sh normalizes BACKUPS_ENABLED and also folds in whether a
      // replica bucket exists. Read its flags instead of re-parsing the raw
      // switch, so the two can never disagree.
      const backupsRequested = process.env.BACKUPS_ENABLED_NORMALIZED === "true";
      const backupsActive = process.env.BACKUPS_ACTIVE === "true";
      if (!backupsRequested) {
        // A known-disabled backup path is not a degraded one: the operator set
        // this explicitly (fly.toml) while R2 is unavailable.
        response.litestream = { enabled: false, running: false, status: null, lastSyncAt: null, syncAgeSeconds: null };
      } else if (!backupsActive) {
        // Requested but impossible: start.sh warns and boots without a replica
        // because LITESTREAM_REPLICA_BUCKET is missing. That is a
        // misconfiguration, not an intentional disable.
        response.litestream = { enabled: false, running: false, status: null, lastSyncAt: null, syncAgeSeconds: null };
        response.degraded = true;
      } else {
        let running = false;
        const { execSync } = await import("node:child_process");
        try {
          execSync("pgrep -x litestream", { timeout: 1000, stdio: "ignore" });
          running = true;
        } catch {
          // pgrep exits non-zero when no process matches
        }

        let status: string | null = null;
        let lastSyncAt: string | null = null;
        let syncAgeSeconds: number | null = null;
        try {
          const output = execSync(`litestream list -json -socket ${LITESTREAM_SOCKET}`, {
            timeout: 1500,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
          });
          const parsed = JSON.parse(output) as {
            databases?: Array<{ path?: string; status?: string; last_sync_at?: string }>;
          };
          const databases = Array.isArray(parsed.databases) ? parsed.databases : [];
          const database = databases.find((row) => row.path === resolveDbPath()) ?? databases[0];
          if (database) {
            status = typeof database.status === "string" ? database.status : null;
            lastSyncAt = typeof database.last_sync_at === "string" ? database.last_sync_at : null;
            if (lastSyncAt) {
              const ageMs = Date.now() - new Date(lastSyncAt).getTime();
              if (Number.isFinite(ageMs)) syncAgeSeconds = Math.max(0, Math.floor(ageMs / 1000));
            }
          }
        } catch {
          // Socket not enabled yet (old deploy) or daemon still starting; the
          // process check above still reports what it can.
        }
        response.litestream = { enabled: true, running, status, lastSyncAt, syncAgeSeconds };
        // A replica that has never recorded a successful sync after a full day of
        // uptime is a failing replica, not a quiet one. The R2 outage in #1487
        // keeps `status: replicating` with no `last_sync_at`.
        const neverSynced =
          running &&
          status === "replicating" &&
          lastSyncAt === null &&
          process.uptime() > LITESTREAM_STALE_SECONDS;
        if (
          !running ||
          (status !== null && status !== "replicating") ||
          (syncAgeSeconds !== null && syncAgeSeconds > LITESTREAM_STALE_SECONDS) ||
          neverSynced
        ) {
          response.degraded = true;
        }

      }

      // Check the scheduler heartbeat — a stale one means reminders are stuck.
      // Report it as degraded but DON'T fail the check: the scheduler polls the
      // app via its public URL, so a 503 here removes the instance from the load
      // balancer, which the scheduler can then never reach to refresh the
      // heartbeat — the app stays down until manual DB intervention (deadlock).
      const heartbeat = await prisma.schedulerHeartbeat.findUnique({
        where: { id: SCHEDULER_HEARTBEAT_ID },
      });
      const schedulerRunning =
        !!heartbeat && Date.now() - heartbeat.lastSeenAt.getTime() < SCHEDULER_STALE_MS;
      // Dead-lettered jobs (retry exhausted) are reported for visibility but
      // don't degrade health: they need human attention, not an instance kill.
      // NotificationJob has its own outbox and its own dead-letter counter, so
      // a push that exhausted retries cannot hide behind failedJobs = 0.
      const [failedJobs, notificationDeadLetters] = await Promise.all([
        countFailedJobs(),
        countNotificationDeadLetters(),
      ]);
      response.scheduler = { running: schedulerRunning, failedJobs, notificationDeadLetters };
      if (!schedulerRunning) {
        response.degraded = true;
      }
    }

    return Response.json(response);
  } catch (err) {
    // Log the detail server-side; never echo internal error text publicly.
    log.error({ err }, "health check failed");
    return Response.json({ status: "error" }, { status: 503 });
  }
}

async function respond(strict: boolean): Promise<Response> {
  const cached = cachedHealth;
  if (cached && Date.now() < cached.expiresAt) {
    return Response.json(cached.body);
  }

  // Share one live computation between concurrent probes: a burst must not
  // queue N DB passes behind an empty cache. This is the same in-flight
  // result, not a stored body, so a degraded answer is never retained.
  const pending = inFlightHealth ?? probeHealth();
  inFlightHealth = pending;
  try {
    const res = await pending;
    const body = (await res.clone().json()) as Record<string, unknown>;
    // Cache only a healthy body. A degraded scheduler or replica must be
    // re-checked on the next probe, never hidden behind the TTL.
    if (res.status === 200 && !body.degraded) {
      cachedHealth = { body, expiresAt: Date.now() + HEALTH_CACHE_TTL_MS };
    }
    // The public route stays 200 when degraded: a 503 takes the instance out
    // of Fly's rotation and the scheduler polls through that URL, so it could
    // never refresh the heartbeat. The strict route is the monitor's signal.
    if (strict && res.status === 200 && body.degraded) {
      return Response.json(body, { status: 503 });
    }
    return res;
  } finally {
    if (inFlightHealth === pending) inFlightHealth = null;
  }
}

export const GET: APIRoute = async () => respond(false);

/** Strict monitor probe: the same body, but 503 while degraded. */
export const GET_STRICT: APIRoute = async () => respond(true);
