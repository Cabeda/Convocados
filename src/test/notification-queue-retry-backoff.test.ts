/**
 * #2281 — a failed send must pace its retries.
 *
 * `releaseClaim` used to clear the claim outright, so the very next drain —
 * and roster changes drain on every change, not only on the five-minute cron —
 * could reclaim the row instantly. Three failures inside one busy second spent
 * the whole retry budget and dead-lettered the job, and a one-shot
 * `spot_available` push has no later trigger to fire again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "~/lib/db.server";

const sendPushToEvent = vi.fn().mockRejectedValue(new Error("fcm down"));
vi.mock("~/lib/push.server", () => ({
  sendPushToEvent: (...args: unknown[]) => sendPushToEvent(...args),
  getPushTimeoutCount: () => 0,
}));

import {
  CLAIM_LEASE_MS,
  countReclaimedDeliveredNotifications,
  drainNotificationQueue,
  notificationRetryBackoffMs,
} from "~/lib/notificationQueue.server";
import { enqueueRsvpAnswerNotification } from "~/lib/rsvp-notifications.server";

const EVENT_ID = "evt-2281";
const USER_ID = "user-2281";
const JOB_ID = "job-2281";
const T0 = new Date("2026-12-15T12:00:00Z");

async function seedEvent() {
  await prisma.event.create({
    data: {
      id: EVENT_ID,
      title: "Backoff",
      location: "Pitch",
      dateTime: new Date(T0.getTime() + 86_400_000),
    },
  });
}

async function seedJob(type = "spot_available", extra: Record<string, unknown> = {}) {
  await prisma.notificationJob.create({
    data: {
      id: JOB_ID,
      eventId: EVENT_ID,
      type,
      payload: JSON.stringify({
        title: "Backoff",
        key: "notifySpotAvailable",
        params: { name: "Ana" },
        url: `/events/${EVENT_ID}`,
        spotsLeft: 1,
        ...extra,
      }),
    },
  });
}

function findJob() {
  return prisma.notificationJob.findUniqueOrThrow({ where: { id: JOB_ID } });
}

function advanceBy(ms: number) {
  vi.setSystemTime(new Date(Date.now() + ms));
}

beforeEach(async () => {
  sendPushToEvent.mockClear();
  sendPushToEvent.mockRejectedValue(new Error("fcm down"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  await prisma.inAppNotification.deleteMany();
  await prisma.notificationJob.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("notification retry backoff (#2281)", () => {
  it("does not let three drains inside one second dead-letter a spot_available job", async () => {
    await seedEvent();
    await seedJob();

    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    expect(sendPushToEvent).toHaveBeenCalledTimes(1);

    const afterFirst = await findJob();
    expect(afterFirst.retryCount).toBe(1);
    expect(afterFirst.failedAt).toBeNull();
    expect(afterFirst.processedAt).toBeNull();
    // The token is released, so the paced retry is not a dead worker's claim…
    expect(afterFirst.claimedBy).toBeNull();
    // …but the row stays unclaimable until the backoff elapses: claimedAt is
    // set one lease before the retry is due.
    expect(afterFirst.claimedAt).not.toBeNull();
    const retryAt = afterFirst.claimedAt!.getTime() + CLAIM_LEASE_MS;
    expect(retryAt).toBeGreaterThan(T0.getTime());
    expect(retryAt).toBeLessThanOrEqual(T0.getTime() + notificationRetryBackoffMs(1));

    // Two more drains in the same second: no new attempt, no dead-letter.
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    expect(sendPushToEvent).toHaveBeenCalledTimes(1);

    const stillPending = await findJob();
    expect(stillPending.retryCount).toBe(1);
    expect(stillPending.failedAt).toBeNull();
    expect(stillPending.processedAt).toBeNull();
  });

  it("delivers exactly once when the provider recovers after the backoff, with no reclaim on admin stats", async () => {
    await seedEvent();
    await seedJob();

    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });

    // Past the first backoff the retry is claimable — and fails again.
    advanceBy(notificationRetryBackoffMs(1) + 1000);
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    expect(sendPushToEvent).toHaveBeenCalledTimes(2);
    expect((await findJob()).retryCount).toBe(2);
    expect((await findJob()).failedAt).toBeNull();

    // Still inside the second backoff: a drain must not spend the last attempt.
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    expect(sendPushToEvent).toHaveBeenCalledTimes(2);

    // The provider recovers; past the second backoff the job delivers once.
    sendPushToEvent.mockResolvedValue(undefined);
    advanceBy(notificationRetryBackoffMs(2) + 1000);
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 1, deadLettered: 0 });
    expect(sendPushToEvent).toHaveBeenCalledTimes(3);

    // A further drain cannot redeliver a processed row.
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    expect(sendPushToEvent).toHaveBeenCalledTimes(3);

    const delivered = await findJob();
    expect(delivered.processedAt).not.toBeNull();
    expect(delivered.failedAt).toBeNull();
    // A paced retry is not a crash-loop reclaim: stats must not count it.
    expect(delivered.reclaimedAt).toBeNull();
    expect(await countReclaimedDeliveredNotifications(new Date())).toBe(0);

    const { getAdminStats } = await import("~/lib/admin.server");
    expect((await getAdminStats()).reclaimedNotifications).toBe(0);
  });

  it("paces a provider that rejects every send ({ok:false}) the same way", async () => {
    await seedEvent();
    await seedJob();
    sendPushToEvent.mockResolvedValue({ ok: false });

    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });

    expect(sendPushToEvent).toHaveBeenCalledTimes(1);
    const pending = await findJob();
    expect(pending.retryCount).toBe(1);
    expect(pending.failedAt).toBeNull();
  });

  it("still lets an RSVP answer edit a job that is waiting out its backoff", async () => {
    await prisma.user.create({
      data: { id: USER_ID, name: "Ana", email: `${USER_ID}@test.com`, emailVerified: true },
    });
    await seedEvent();
    await seedJob("rsvp_request", {
      key: "notifyRsvpAnswerYes",
      params: { title: "Backoff", name: "Ana" },
      spotsLeft: 0,
      actorKey: `user:${USER_ID}`,
    });

    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    const backingOff = await findJob();
    expect(backingOff.claimedBy).toBeNull();
    expect(backingOff.claimedAt).not.toBeNull();

    // No worker holds the row during its backoff, so the latest answer edits
    // it in place instead of queuing a second job.
    await enqueueRsvpAnswerNotification({
      eventId: EVENT_ID,
      eventTitle: "Backoff",
      status: "no",
      actorUserId: USER_ID,
      actorName: "Ana",
      actorIsLogged: true,
    });

    const jobs = await prisma.notificationJob.findMany({ where: { eventId: EVENT_ID } });
    expect(jobs).toHaveLength(1);
    expect((JSON.parse(jobs[0].payload) as { key: string }).key).toBe("notifyRsvpAnswerNo");
  });
});
