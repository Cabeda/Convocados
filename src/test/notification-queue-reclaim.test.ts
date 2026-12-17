/**
 * GH-1735 — a notification claimed by a worker that dies before delivery must
 * be rediscovered, not silently lost.
 *
 * The outbox stamps `processedAt` inside the claim transaction, before any send
 * runs, and the drain only looks for `processedAt: null`. A restart between
 * claim and send therefore removes up to BATCH_SIZE notifications from every
 * later pass. This test simulates that exact death: the claim transaction
 * commits, then the process "dies" before `sendPushToEvent` is called.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";

const sendPushToEvent = vi.fn().mockResolvedValue(undefined);
vi.mock("~/lib/push.server", () => ({
  sendPushToEvent: (...args: unknown[]) => sendPushToEvent(...args),
  getPushTimeoutCount: () => 0,
}));

import { drainNotificationQueue } from "~/lib/notificationQueue.server";

const EVENT_ID = "evt-1735";
const USER_ID = "user-1735";
const JOB_ID = "job-1735";

/** Comfortably beyond the queue's claim lease (5 minutes). */
const LEASE_ADVANCE_MS = 11 * 60 * 1000;

async function seedClaimedJob() {
  await prisma.user.create({
    data: { id: USER_ID, name: "Claim User", email: `${USER_ID}@test.com`, emailVerified: true },
  });
  await prisma.event.create({
    data: {
      id: EVENT_ID,
      title: "Reclaim",
      location: "Pitch",
      dateTime: new Date(Date.now() + 86_400_000),
    },
  });
  await prisma.notificationJob.create({
    data: {
      id: JOB_ID,
      eventId: EVENT_ID,
      type: "event_details",
      payload: JSON.stringify({
        title: "Reclaim",
        key: "notifyEventDetailsChanged",
        params: { title: "Reclaim" },
        url: `/events/${EVENT_ID}`,
        spotsLeft: 3,
        recipientUserIds: [USER_ID],
      }),
    },
  });
}

beforeEach(async () => {
  sendPushToEvent.mockClear();
  sendPushToEvent.mockResolvedValue(undefined);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-26T12:00:00Z"));

  await prisma.notificationJob.deleteMany();
  await prisma.inAppNotification.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("notification claim lease (#1735)", () => {
  it("redelivers a job whose worker died between claim and send", async () => {
    await seedClaimedJob();

    // The claim commits, then the process dies before the send: exactly the
    // window the Issue describes.
    const realTransaction = prisma.$transaction.bind(prisma);
    const txSpy = vi.spyOn(prisma, "$transaction").mockImplementationOnce((async (
      ...args: unknown[]
    ) => {
      await (realTransaction as (...a: unknown[]) => Promise<unknown>)(...args);
      throw new Error("simulated process death after the claim committed");
    }) as never);

    await expect(drainNotificationQueue()).rejects.toThrow("simulated process death");
    expect(sendPushToEvent).not.toHaveBeenCalled();
    txSpy.mockRestore();

    const stalled = await prisma.notificationJob.findUniqueOrThrow({ where: { id: JOB_ID } });
    expect(stalled.failedAt).toBeNull();

    // The dead worker's claim is still inside its lease: no duplicate send.
    // Advance partway through the lease so claimedAt is in the past: the
    // backoff branch must not swallow this token-bearing live claim, which
    // would duplicate the send and stamp a phantom reclaim on admin stats.
    vi.setSystemTime(new Date(Date.now() + 60_000));
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    expect(sendPushToEvent).not.toHaveBeenCalled();

    // Once the lease lapses, the next pass reclaims and delivers it.
    vi.setSystemTime(new Date(Date.now() + LEASE_ADVANCE_MS));
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 1, deadLettered: 0 });
    expect(sendPushToEvent).toHaveBeenCalledTimes(1);

    const delivered = await prisma.notificationJob.findUniqueOrThrow({ where: { id: JOB_ID } });
    expect(delivered.processedAt).not.toBeNull();
    expect(delivered.failedAt).toBeNull();
  });

  it("accepts a duplicate when a worker outlives its lease, but never lets it undo the reclaimer's delivery", async () => {
    await seedClaimedJob();

    let rejectFirstSend!: (err: Error) => void;
    const firstSend = new Promise<void>((_resolve, reject) => {
      rejectFirstSend = reject;
    });
    let call = 0;
    sendPushToEvent.mockImplementation(() => {
      call += 1;
      return call === 1 ? firstSend : Promise.resolve();
    });

    // Worker A claims, renews and starts a send that hangs past the lease.
    const workerA = drainNotificationQueue();
    await vi.waitFor(() => expect(sendPushToEvent).toHaveBeenCalledTimes(1));

    // Worker B is a second process: a fresh module avoids the in-process
    // singleton and reclaims A's stale claim, then delivers the job.
    vi.setSystemTime(new Date(Date.now() + LEASE_ADVANCE_MS));
    vi.resetModules();
    const { drainNotificationQueue: drainWorkerB } = await import("~/lib/notificationQueue.server");
    await expect(drainWorkerB()).resolves.toEqual({ delivered: 1, deadLettered: 0 });
    // Delivery is at-least-once: B cannot know A's in-flight send still lives,
    // so it redelivers the reclaimed job. The token guard is what must hold.
    expect(sendPushToEvent).toHaveBeenCalledTimes(2);

    const delivered = await prisma.notificationJob.findUniqueOrThrow({ where: { id: JOB_ID } });
    expect(delivered.processedAt).not.toBeNull();

    // A finally fails. Its failure path must no-op: B already delivered.
    rejectFirstSend(new Error("stale send failed after the reclaim"));
    await expect(workerA).resolves.toEqual({ delivered: 0, deadLettered: 0 });

    const after = await prisma.notificationJob.findUniqueOrThrow({ where: { id: JOB_ID } });
    expect(after.processedAt).not.toBeNull();
    expect(after.failedAt).toBeNull();
    expect(after.retryCount).toBe(0);
  });

  it("reports reclaimed-then-delivered jobs on admin stats", async () => {
    await seedClaimedJob();
    const now = new Date();
    await prisma.notificationJob.update({
      where: { id: JOB_ID },
      data: {
        claimedAt: new Date(now.getTime() - 1000),
        claimedBy: "dead-worker",
        reclaimedAt: now,
        processedAt: now,
      },
    });

    const { getAdminStats } = await import("~/lib/admin.server");
    const stats = await getAdminStats();
    expect(stats.reclaimedNotifications).toBe(1);
  });
});
