import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { GET, resetHealthCache, resetHealthProvenanceLog } from "~/pages/api/health";
import { drainNotificationQueue, notificationRetryBackoffMs } from "~/lib/notificationQueue.server";
import { getAdminStats } from "~/lib/admin.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

const logWarn = vi.hoisted(() => vi.fn());
vi.mock("~/lib/logger.server", () => ({
  logger: { info: vi.fn(), warn: logWarn, error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({ info: vi.fn(), warn: logWarn, error: vi.fn(), debug: vi.fn() }),
}));

beforeEach(async () => {
  logWarn.mockClear();
  // start.sh exports the normalized switch that health reads; tests do not run
  // start.sh, so simulate a production boot with replication available.
  delete process.env.BACKUPS_ENABLED;
  delete process.env.APP_BOOT_AT;
  process.env.BACKUPS_ENABLED_NORMALIZED = "true";
  process.env.BACKUPS_ACTIVE = "true";
  // Treat the worker DB as an established install by default: the shared test
  // DB is migrated moments before each run, which is the fresh-install shape.
  // The fresh-database cases below reset these timestamps deliberately.
  await prisma.$executeRawUnsafe(
    "UPDATE _prisma_migrations SET started_at = ?",
    new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
  );
  await prisma.schedulerHeartbeat.deleteMany();
  await prisma.scheduledJob.deleteMany();
  await prisma.notificationJob.deleteMany();
  await prisma.inAppNotification.deleteMany();
  await prisma.appPushToken.deleteMany();
  await prisma.eventFollow.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();
  resetRateLimitStore();
  resetApiRateLimitStore();
  resetHealthCache();
  resetHealthProvenanceLog();
});

function ctx() {
  return {
    request: new Request("http://localhost/api/health", { method: "GET" }),
    params: {},
    url: new URL("http://localhost/api/health"),
  } as any;
}

describe("GET /api/health", () => {
  it("returns ok status with db info", async () => {
    const res = await GET(ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.db).toBeDefined();
    expect(body.db.journalMode).toBe("wal");
    expect(body.db.writable).toBe(true);
    expect(body.db.provenance).toBe("known");
  });

  it("includes SQLite page/freelist counts and WAL size", async () => {
    const res = await GET(ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(typeof body.db.pageCount).toBe("number");
    expect(typeof body.db.freelistCount).toBe("number");
    expect(typeof body.db.walSizeBytes).toBe("number");
  });

  it("degrades a freshly migrated database and reports boot metadata", async () => {
    // The schema was applied after this boot started, and there are no events:
    // this is the shape a recreated volume leaves behind.
    const startedAt = new Date().toISOString();
    process.env.APP_BOOT_AT = String(Date.now() - 60_000);
    await prisma.$executeRawUnsafe(
      "UPDATE _prisma_migrations SET started_at = ?",
      startedAt,
    );

    const res = await GET(ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.db.createdThisBoot).toBe(true);
    expect(typeof body.db.oldestMigrationAt).toBe("string");
    expect(new Date(body.db.oldestMigrationAt).getTime()).toBe(new Date(startedAt).getTime());
    expect(body.degraded).toBe(true);
  });

  it("parses a space-separated migration timestamp and a seconds boot marker", async () => {
    // Raw SQLite writers can leave `started_at` as "YYYY-MM-DD HH:MM:SS", and
    // start.sh exports APP_BOOT_AT in epoch seconds.
    process.env.APP_BOOT_AT = String(Math.floor(Date.now() / 1000));
    await prisma.$executeRawUnsafe(
      "UPDATE _prisma_migrations SET started_at = '2020-01-01 00:00:00'",
    );

    const res = await GET(ctx());
    const body = await res.json();
    expect(body.db.oldestMigrationAt).toBe("2020-01-01T00:00:00.000Z");
    expect(body.db.createdThisBoot).toBe(false);
    expect(body.degraded).toBeUndefined();
  });

  it("treats an unreadable migration timestamp as unknown rather than fresh", async () => {
    await prisma.$executeRawUnsafe(
      "UPDATE _prisma_migrations SET started_at = 'not-a-timestamp'",
    );

    const res = await GET(ctx());
    const body = await res.json();
    expect(body.db.oldestMigrationAt).toBeNull();
    expect(body.db.createdThisBoot).toBe(false);
    expect(body.degraded).toBeUndefined();
    // An unreadable shape is not proof of a fresh database, but it is not a
    // healthy reading either: name the provenance unknown and log the raw value
    // so production's shape can be identified instead of guessed.
    expect(body.db.provenance).toBe("unknown");
    expect(logWarn).toHaveBeenCalledTimes(1);
    expect(logWarn).toHaveBeenCalledWith(
      expect.objectContaining({ rawOldestMigrationAt: "not-a-timestamp" }),
      expect.stringContaining("_prisma_migrations"),
    );

    // Health is polled every few seconds; the unknown shape is logged once.
    await GET(ctx());
    expect(logWarn).toHaveBeenCalledTimes(1);
  });

  it("treats a null migration timestamp as unknown provenance, not healthy", async () => {
    // Production reports MIN(started_at) = NULL: an empty _prisma_migrations
    // history is the shape a lost volume leaves, and the column itself is NOT
    // NULL so there is no row to seed. The Events-free database must be
    // distinguishable from a healthy one, or the recreated-database alarm stays
    // unreachable in the only case it exists for.
    const realQuery = prisma.$queryRawUnsafe.bind(prisma);
    const querySpy = vi.spyOn(prisma, "$queryRawUnsafe").mockImplementation(((
      query: string,
      ...args: unknown[]
    ) =>
      typeof query === "string" && query.includes("MIN(started_at)")
        ? Promise.resolve([{ oldestMigrationAt: null }])
        : realQuery(query, ...args)) as typeof prisma.$queryRawUnsafe);

    try {
      const res = await GET(ctx());
      const body = await res.json();
      expect(body.db.oldestMigrationAt).toBeNull();
      expect(body.db.createdThisBoot).toBe(false);
      expect(body.db.provenance).toBe("unknown");
      expect(body.degraded).toBe(true);
      expect(logWarn).toHaveBeenCalledWith(
        expect.objectContaining({ rawOldestMigrationAt: null }),
        expect.stringContaining("_prisma_migrations"),
      );

      // Health is polled every few seconds; the null shape is logged once.
      await GET(ctx());
      expect(logWarn).toHaveBeenCalledTimes(1);
    } finally {
      querySpy.mockRestore();
    }
  });

  it("degrades an empty database whose migration is under an hour old", async () => {
    // Boot started after the migration ran (release_command ordering), so the
    // created-this-boot flag is false and the empty-Event / young-migration
    // rule is the only signal left.
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    process.env.APP_BOOT_AT = String(Date.now());
    await prisma.$executeRawUnsafe(
      "UPDATE _prisma_migrations SET started_at = ?",
      startedAt,
    );

    const res = await GET(ctx());
    const body = await res.json();
    expect(body.db.createdThisBoot).toBe(false);
    expect(body.degraded).toBe(true);
  });

  it("stays healthy when a young migration still has events", async () => {
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    process.env.APP_BOOT_AT = String(Date.now());
    await prisma.$executeRawUnsafe(
      "UPDATE _prisma_migrations SET started_at = ?",
      startedAt,
    );
    await prisma.event.create({
      data: { title: "Still here", location: "Lisbon", dateTime: new Date() },
    });

    const res = await GET(ctx());
    const body = await res.json();
    expect(body.db.createdThisBoot).toBe(false);
    expect(body.degraded).toBeUndefined();
  });

  it("does not include litestream in non-production env", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    try {
      const res = await GET(ctx());
      const body = await res.json();
      expect(body.litestream).toBeUndefined();
    } finally {
      process.env.NODE_ENV = oldNodeEnv;
    }
  });

  it("includes litestream running=false when pgrep fails", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const res = await GET(ctx());
      const body = await res.json();
      expect(body.litestream).toBeDefined();
      expect(body.litestream.running).toBe(false);
    } finally {
      process.env.NODE_ENV = oldNodeEnv;
    }
  });

  it("includes litestream running=true when pgrep succeeds", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    const { execSync } = await import("node:child_process");
    vi.spyOn(execSync as any, "constructor").mockImplementation(() => {});
    // Actually, execSync is a function. We need to mock the module import.
    // Let's use vi.doMock instead, but it's tricky with dynamic import.
    // Alternative: mock the module before importing health.
    vi.doMock("node:child_process", () => ({
      execSync: vi.fn(() => Buffer.from("1234")),
    }));
    try {
      // Re-import health to pick up the mock
      const { GET: getHealth } = await import("~/pages/api/health");
      const res = await getHealth(ctx());
      const body = await res.json();
      expect(body.litestream).toBeDefined();
      expect(body.litestream.running).toBe(true);
    } finally {
      process.env.NODE_ENV = oldNodeEnv;
      vi.doUnmock("node:child_process");
    }
  });

  it("omits scheduler field in non-production env", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    try {
      const res = await GET(ctx());
      const body = await res.json();
      expect(body.scheduler).toBeUndefined();
    } finally {
      process.env.NODE_ENV = oldNodeEnv;
    }
  });

  it("reports the last successful sync and stays healthy when it is fresh", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    await prisma.schedulerHeartbeat.upsert({
      where: { id: "scheduler" },
      create: { id: "scheduler", lastSeenAt: new Date() },
      update: { lastSeenAt: new Date() },
    });
    const nowIso = new Date().toISOString();
    vi.doMock("node:child_process", () => ({
      execSync: vi.fn((cmd: string) => {
        if (cmd.startsWith("pgrep")) return Buffer.from("1234");
        return JSON.stringify({
          databases: [{ path: "/data/db.sqlite", status: "replicating", last_sync_at: nowIso }],
        });
      }),
    }));
    try {
      vi.resetModules();
      const { GET: getHealth } = await import("~/pages/api/health");
      const res = await getHealth(ctx());
      const body = await res.json();
      expect(body.litestream).toEqual({
        enabled: true,
        running: true,
        status: "replicating",
        lastSyncAt: nowIso,
        syncAgeSeconds: expect.any(Number),
      });
      expect(body.litestream.syncAgeSeconds).toBeLessThan(60);
      expect(body.degraded).toBeUndefined();
    } finally {
      process.env.NODE_ENV = oldNodeEnv;
      vi.doUnmock("node:child_process");
    }
  });

  it("degrades when the daemon is up but the last sync is stale", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    await prisma.schedulerHeartbeat.upsert({
      where: { id: "scheduler" },
      create: { id: "scheduler", lastSeenAt: new Date() },
      update: { lastSeenAt: new Date() },
    });
    const staleIso = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    vi.doMock("node:child_process", () => ({
      execSync: vi.fn((cmd: string) => {
        if (cmd.startsWith("pgrep")) return Buffer.from("1234");
        return JSON.stringify({
          databases: [{ path: "/data/db.sqlite", status: "replicating", last_sync_at: staleIso }],
        });
      }),
    }));
    try {
      vi.resetModules();
      const { GET: getHealth } = await import("~/pages/api/health");
      const res = await getHealth(ctx());
      const body = await res.json();
      expect(body.litestream.running).toBe(true);
      expect(body.litestream.status).toBe("replicating");
      expect(body.litestream.syncAgeSeconds).toBeGreaterThan(24 * 60 * 60);
      expect(body.degraded).toBe(true);
    } finally {
      process.env.NODE_ENV = oldNodeEnv;
      vi.doUnmock("node:child_process");
    }
  });

  it("degrades when replication is stopped even with a fresh sync", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    await prisma.schedulerHeartbeat.upsert({
      where: { id: "scheduler" },
      create: { id: "scheduler", lastSeenAt: new Date() },
      update: { lastSeenAt: new Date() },
    });
    vi.doMock("node:child_process", () => ({
      execSync: vi.fn((cmd: string) => {
        if (cmd.startsWith("pgrep")) return Buffer.from("1234");
        return JSON.stringify({
          databases: [{ path: "/data/db.sqlite", status: "stopped", last_sync_at: new Date().toISOString() }],
        });
      }),
    }));
    try {
      vi.resetModules();
      const { GET: getHealth } = await import("~/pages/api/health");
      const res = await getHealth(ctx());
      const body = await res.json();
      expect(body.litestream.status).toBe("stopped");
      expect(body.degraded).toBe(true);
    } finally {
      process.env.NODE_ENV = oldNodeEnv;
      vi.doUnmock("node:child_process");
    }
  });

  it("degrades when a replicating daemon has no successful sync after a day", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    await prisma.schedulerHeartbeat.upsert({
      where: { id: "scheduler" },
      create: { id: "scheduler", lastSeenAt: new Date() },
      update: { lastSeenAt: new Date() },
    });
    vi.doMock("node:child_process", () => ({
      execSync: vi.fn((cmd: string) => {
        if (cmd.startsWith("pgrep")) return Buffer.from("1234");
        return JSON.stringify({ databases: [{ path: "/data/db.sqlite", status: "replicating" }] });
      }),
    }));
    const uptime = vi.spyOn(process, "uptime").mockReturnValue(25 * 60 * 60);
    try {
      vi.resetModules();
      const { GET: getHealth } = await import("~/pages/api/health");
      const res = await getHealth(ctx());
      const body = await res.json();
      expect(body.litestream.status).toBe("replicating");
      expect(body.litestream.lastSyncAt).toBeNull();
      expect(body.degraded).toBe(true);
    } finally {
      uptime.mockRestore();
      process.env.NODE_ENV = oldNodeEnv;
      vi.doUnmock("node:child_process");
    }
  });

  it("reports backups explicitly disabled without degrading", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    process.env.BACKUPS_ENABLED_NORMALIZED = "false";
    process.env.BACKUPS_ACTIVE = "false";
    await prisma.schedulerHeartbeat.upsert({
      where: { id: "scheduler" },
      create: { id: "scheduler", lastSeenAt: new Date() },
      update: { lastSeenAt: new Date() },
    });
    try {
      const res = await GET(ctx());
      const body = await res.json();
      expect(body.litestream).toEqual({
        enabled: false,
        running: false,
        status: null,
        lastSyncAt: null,
        syncAgeSeconds: null,
      });
      expect(body.degraded).toBeUndefined();
    } finally {
      delete process.env.BACKUPS_ENABLED;
      process.env.BACKUPS_ENABLED_NORMALIZED = "true";
      process.env.BACKUPS_ACTIVE = "true";
      process.env.NODE_ENV = oldNodeEnv;
    }
  });

  it("follows the normalized flags, not the raw BACKUPS_ENABLED", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    // start.sh normalizes the switch; health must not re-parse the raw value
    // with a different rule and report replication that is not running.
    process.env.BACKUPS_ENABLED_NORMALIZED = "false";
    process.env.BACKUPS_ACTIVE = "false";
    process.env.BACKUPS_ENABLED = "true";
    await prisma.schedulerHeartbeat.upsert({
      where: { id: "scheduler" },
      create: { id: "scheduler", lastSeenAt: new Date() },
      update: { lastSeenAt: new Date() },
    });
    try {
      const res = await GET(ctx());
      const body = await res.json();
      expect(body.litestream.enabled).toBe(false);
      expect(body.degraded).toBeUndefined();
    } finally {
      delete process.env.BACKUPS_ENABLED;
      process.env.BACKUPS_ENABLED_NORMALIZED = "true";
      process.env.BACKUPS_ACTIVE = "true";
      process.env.NODE_ENV = oldNodeEnv;
    }
  });

  it("degrades when backups are requested but the replica bucket is missing", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    // start.sh exports BACKUPS_ACTIVE=false when LITESTREAM_REPLICA_BUCKET is
    // absent; that is a misconfiguration, not the explicit kill switch.
    process.env.BACKUPS_ENABLED_NORMALIZED = "true";
    process.env.BACKUPS_ACTIVE = "false";
    await prisma.schedulerHeartbeat.upsert({
      where: { id: "scheduler" },
      create: { id: "scheduler", lastSeenAt: new Date() },
      update: { lastSeenAt: new Date() },
    });
    try {
      const res = await GET(ctx());
      const body = await res.json();
      expect(body.litestream.enabled).toBe(false);
      expect(body.degraded).toBe(true);
    } finally {
      process.env.BACKUPS_ENABLED_NORMALIZED = "true";
      process.env.BACKUPS_ACTIVE = "true";
      process.env.NODE_ENV = oldNodeEnv;
    }
  });

  it("reports scheduler running=true when heartbeat is fresh in production", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await prisma.schedulerHeartbeat.upsert({
        where: { id: "scheduler" },
        create: { id: "scheduler", lastSeenAt: new Date() },
        update: { lastSeenAt: new Date() },
      });
      const res = await GET(ctx());
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.scheduler).toEqual({ running: true, failedJobs: 0, notificationDeadLetters: 0 });
    } finally {
      process.env.NODE_ENV = oldNodeEnv;
    }
  });

  it("reports dead-lettered scheduled jobs in production", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await prisma.schedulerHeartbeat.upsert({
        where: { id: "scheduler" },
        create: { id: "scheduler", lastSeenAt: new Date() },
        update: { lastSeenAt: new Date() },
      });
      await prisma.scheduledJob.create({
        data: {
          type: "reminder_24h",
          runAt: new Date(Date.now() - 3600_000),
          failedAt: new Date(),
          retryCount: 2,
        },
      });
      const res = await GET(ctx());
      expect(res.status).toBe(200);
      const body = await res.json();
      // Dead letters don't fail the health check, but they must be visible.
      expect(body.scheduler).toEqual({ running: true, failedJobs: 1, notificationDeadLetters: 0 });
      expect(body.status).toBe("ok");
      // This test runs without a Litestream daemon, so `degraded` is set for
      // that separate reason; dead letters themselves never degrade health.
    } finally {
      process.env.NODE_ENV = oldNodeEnv;
    }
  });

  it("reports scheduler running=false but stays healthy when heartbeat is stale (deadlock prevention)", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await prisma.schedulerHeartbeat.upsert({
        where: { id: "scheduler" },
        create: { id: "scheduler", lastSeenAt: new Date(Date.now() - 10 * 60 * 1000) },
        update: { lastSeenAt: new Date(Date.now() - 10 * 60 * 1000) },
      });
      const res = await GET(ctx());
      // 200 (not 503): a 503 would remove the instance from the load balancer,
      // and the scheduler — which polls via the public URL — could never reach
      // it again to refresh the heartbeat, deadlocking the app.
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.status).toBe("ok");
      expect(body.scheduler).toEqual({ running: false, failedJobs: 0, notificationDeadLetters: 0 });
      expect(body.degraded).toBe(true);
    } finally {
      process.env.NODE_ENV = oldNodeEnv;
    }
  });

  it("reports scheduler running=false but stays healthy when no heartbeat exists", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await prisma.schedulerHeartbeat.deleteMany();
      const res = await GET(ctx());
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.scheduler).toEqual({ running: false, failedJobs: 0, notificationDeadLetters: 0 });
      expect(body.degraded).toBe(true);
    } finally {
      process.env.NODE_ENV = oldNodeEnv;
    }
  });

  it("returns 503 without leaking the internal error text", async () => {
    // Spy on $queryRaw to throw
    const spy = vi.spyOn(prisma, "$queryRaw").mockRejectedValueOnce(new Error("DB down at /data/secret.db"));
    try {
      const res = await GET(ctx());
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.status).toBe("error");
      expect(body.message).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it("returns 503 with no message when the error has none", async () => {
    const spy = vi.spyOn(prisma, "$queryRaw").mockRejectedValueOnce(null);
    try {
      const res = await GET(ctx());
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.status).toBe("error");
      expect(body.message).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it("strict route returns 503 when the scheduler heartbeat is stale", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    const staleAt = new Date(Date.now() - 10 * 60 * 1000);
    await prisma.schedulerHeartbeat.upsert({
      where: { id: "scheduler" },
      create: { id: "scheduler", lastSeenAt: staleAt },
      update: { lastSeenAt: staleAt },
    });
    // Keep replication healthy so the stale heartbeat is the only degraded
    // cause; otherwise pgrep's failure on the runner returns 503 by itself.
    vi.doMock("node:child_process", () => ({
      execSync: vi.fn((cmd: string) => {
        if (cmd.startsWith("pgrep")) return Buffer.from("1234");
        return JSON.stringify({
          databases: [{ path: "/data/db.sqlite", status: "replicating", last_sync_at: new Date().toISOString() }],
        });
      }),
    }));
    try {
      vi.resetModules();
      const { GET: getStrict } = await import("~/pages/api/health/strict");
      const res = await getStrict(ctx());
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.degraded).toBe(true);
      expect(body.scheduler).toEqual({ running: false, failedJobs: 0, notificationDeadLetters: 0 });
    } finally {
      process.env.NODE_ENV = oldNodeEnv;
      vi.doUnmock("node:child_process");
    }
  });

  it("strict route returns 200 when the scheduler heartbeat is fresh", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    await prisma.schedulerHeartbeat.upsert({
      where: { id: "scheduler" },
      create: { id: "scheduler", lastSeenAt: new Date() },
      update: { lastSeenAt: new Date() },
    });
    vi.doMock("node:child_process", () => ({
      execSync: vi.fn((cmd: string) => {
        if (cmd.startsWith("pgrep")) return Buffer.from("1234");
        return JSON.stringify({
          databases: [{ path: "/data/db.sqlite", status: "replicating", last_sync_at: new Date().toISOString() }],
        });
      }),
    }));
    try {
      vi.resetModules();
      const { GET: getStrict } = await import("~/pages/api/health/strict");
      const res = await getStrict(ctx());
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.degraded).toBeUndefined();
      expect(body.scheduler).toEqual({ running: true, failedJobs: 0, notificationDeadLetters: 0 });
    } finally {
      process.env.NODE_ENV = oldNodeEnv;
      vi.doUnmock("node:child_process");
    }
  });
});

/** #1775 — an exhausted notification must leave a readout, not vanish. */
describe("notification dead-letter visibility (#1775)", () => {
  const EVENT_ID = "evt-dead-letter-visibility";
  const USER_ID = "u-dead-letter";
  async function seedEvent(withDevice: boolean) {
    await prisma.event.create({
      data: { id: EVENT_ID, title: "Dead Letter", location: "Pitch", dateTime: new Date(Date.now() + 86_400_000), maxPlayers: 10 },
    });
    await prisma.user.create({ data: { id: USER_ID, name: "Ana", email: "ana@test.com", emailVerified: true } });
    await prisma.player.create({ data: { eventId: EVENT_ID, name: "Ana", userId: USER_ID, order: 0 } });
    await prisma.eventFollow.create({ data: { eventId: EVENT_ID, userId: USER_ID } });
    if (withDevice) await prisma.appPushToken.create({ data: { userId: USER_ID, token: "device-token", platform: "android" } });
  }
  function seedJob(retryCount = 0, failedAt?: Date) {
    const payload = JSON.stringify({ title: "Dead Letter", key: "notifyPlayerJoined", params: { name: "Ana" }, url: `/events/${EVENT_ID}`, spotsLeft: 3 });
    return prisma.notificationJob.create({ data: { eventId: EVENT_ID, type: "player_joined", payload, retryCount, ...(failedAt ? { failedAt } : {}) } });
  }
  function seedFewSpotsJob(createdAt?: Date) {
    const payload = { title: "Dead Letter", key: "notifyFewSpotsLeft", params: { title: "Dead Letter", n: "3" }, url: `/events/${EVENT_ID}?action=join`, spotsLeft: 3 };
    return prisma.notificationJob.create({ data: { eventId: EVENT_ID, type: "few_spots_left", payload: JSON.stringify(payload), ...(createdAt ? { createdAt } : {}) } });
  }
  beforeEach(() => {
    delete process.env.FCM_SERVICE_ACCOUNT_JSON;
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
  });
  it("does not count a provider failure as delivered, and dead-letters at the retry budget", async () => {
    await seedEvent(true);
    const job = await seedJob(2);
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 1 });
    const failed = await prisma.notificationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(failed.failedAt).not.toBeNull();
    expect(failed.processedAt).toBeNull();
  });

  it("counts every job in a collapsed player-activity batch", async () => {
    await seedEvent(false);
    await seedJob();
    await seedJob();
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 2, deadLettered: 0 });
  });

  it("dead-letters every job in a collapsed batch when the provider fails", async () => {
    await seedEvent(true);
    await seedJob(2);
    await seedJob(2);
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 2 });
  });

  it("keeps the in-app notification when the provider cannot send the push", async () => {
    await seedEvent(true);
    await seedJob();
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    // Push cannot land, so the inbox is the only channel left.
    const inbox = await prisma.inAppNotification.findMany({ where: { userId: USER_ID, eventId: EVENT_ID } });
    expect(inbox.map((n) => n.type)).toEqual(["player_joined"]);
  });
  it.each<[string, number[]]>([["a job already retrying, exactly once", [1]], ["a fresh job grouped with a retrying one", [0, 1]]])("creates the inbox row for %s", async (_label, retries) => {
    await seedEvent(true);
    for (const retryCount of retries) await seedJob(retryCount);
    // A retry must write a row it never wrote, and not duplicate one it did (#1775).
    // The second attempt is paced by the retry backoff (#2281), so move the
    // clock past the longest backoff in the batch before draining again.
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    try {
      await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
      vi.setSystemTime(now + notificationRetryBackoffMs(2) + 1000);
      await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 1 });
    } finally {
      vi.useRealTimers();
    }
    const inbox = await prisma.inAppNotification.findMany({ where: { userId: USER_ID, eventId: EVENT_ID } });
    expect(inbox.map((n) => n.type)).toEqual(["player_joined"]);
  });

  it("writes a second inbox row for a later notification with the same content", async () => {
    await seedEvent(false);
    await seedFewSpotsJob();
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 1, deadLettered: 0 });
    const first = await prisma.inAppNotification.findFirstOrThrow({ where: { userId: USER_ID, eventId: EVENT_ID } });
    // ADR 0017 refires few_spots_left with the same title and count: a new notification, not a retry (#1775).
    await seedFewSpotsJob(new Date(first.createdAt.getTime() + 1000));
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 1, deadLettered: 0 });
    const inbox = await prisma.inAppNotification.findMany({ where: { userId: USER_ID, eventId: EVENT_ID }, orderBy: { createdAt: "asc" } });
    expect(inbox.map((n) => n.type)).toEqual(["few_spots_left", "few_spots_left"]);
  });

  it("reports 24h NotificationJob dead-letters beside scheduler.failedJobs", async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await seedEvent(false);
      await seedJob(2, new Date());
      await prisma.schedulerHeartbeat.upsert({ where: { id: "scheduler" }, create: { id: "scheduler", lastSeenAt: new Date() }, update: { lastSeenAt: new Date() } });
      const res = await GET(ctx());
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.scheduler.failedJobs).toBe(0);
      expect(body.scheduler.notificationDeadLetters).toBe(1);
    } finally {
      process.env.NODE_ENV = oldNodeEnv;
    }
  });

  it("lists notification dead-letters with type, event and failedAt in admin", async () => {
    await seedEvent(false);
    const failedAt = new Date();
    const job = await seedJob(2, failedAt);
    const stats = await getAdminStats();
    const row = stats.jobFailures.find((failure) => failure.id === job.id);
    expect(row).toBeDefined();
    expect(row?.type).toBe("player_joined");
    expect(row?.eventId).toBe(EVENT_ID);
    expect(row?.failedAt?.getTime()).toBe(failedAt.getTime());
    expect(row?.deadLettered).toBe(true);
    expect(row?.source).toBe("notification");
  });

  it("counts a provider-accepted device send as delivered, not dead-lettered", async () => {
    const { generateKeyPairSync } = await import("crypto");
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify({ project_id: "test-project", client_email: "sa@test.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "tok", expires_in: 3600 }) }).mockResolvedValueOnce({ ok: true, json: async () => ({ name: "projects/test/messages/1" }) });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await seedEvent(true);
      await seedJob();
      await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 1, deadLettered: 0 });
      expect(fetchMock.mock.calls.some(([url]) => new URL(String(url)).hostname === "fcm.googleapis.com")).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      delete process.env.FCM_SERVICE_ACCOUNT_JSON;
    }
  });
});
