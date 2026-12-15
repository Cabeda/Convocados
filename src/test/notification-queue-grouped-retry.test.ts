import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "~/lib/db.server";

const sendPushToEvent = vi.fn().mockRejectedValue(new Error("fcm down"));
vi.mock("~/lib/push.server", () => ({
  sendPushToEvent: (...args: unknown[]) => sendPushToEvent(...args),
}));

import { drainNotificationQueue, notificationRetryBackoffMs } from "~/lib/notificationQueue.server";

const EVENT_ID = "grouped-retry-event";

async function seedJoinedJobs() {
  await prisma.event.create({
    data: {
      id: EVENT_ID,
      title: "Grouped Retry",
      location: "Pitch",
      dateTime: new Date(Date.now() + 86_400_000),
    },
  });
  for (const name of ["Ana", "Bob"]) {
    await prisma.notificationJob.create({
      data: {
        eventId: EVENT_ID,
        type: "player_joined",
        payload: JSON.stringify({
          title: "Grouped Retry",
          key: "notifyPlayerJoined",
          params: { name },
          url: `/events/${EVENT_ID}`,
          spotsLeft: 3,
        }),
      },
    });
  }
}

beforeEach(async () => {
  sendPushToEvent.mockClear();
  sendPushToEvent.mockRejectedValue(new Error("fcm down"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  await prisma.notificationJob.deleteMany({ where: { eventId: EVENT_ID } });
  await prisma.event.deleteMany({ where: { id: EVENT_ID } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("grouped notification retry", () => {
  it("resets the whole collapsed batch and retries until dead-letter", async () => {
    await seedJoinedJobs();

    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });

    const afterFirst = await prisma.notificationJob.findMany({ where: { eventId: EVENT_ID } });
    expect(afterFirst).toHaveLength(2);
    expect(afterFirst.every((job) => job.retryCount === 1)).toBe(true);
    expect(afterFirst.every((job) => job.processedAt === null)).toBe(true);
    expect(afterFirst.every((job) => job.failedAt === null)).toBe(true);
    // The token is released but the row is paced: no worker holds it, and it
    // cannot be claimed again until the backoff elapses (#2281).
    expect(afterFirst.every((job) => job.claimedBy === null)).toBe(true);
    expect(afterFirst.every((job) => job.claimedAt !== null)).toBe(true);

    // Immediate drains find the batch still backing off — the grouped send is
    // not retried, and the budget is not spent, inside the same burst.
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    expect(sendPushToEvent).toHaveBeenCalledTimes(1);
    const stillPending = await prisma.notificationJob.findMany({ where: { eventId: EVENT_ID } });
    expect(stillPending.every((job) => job.retryCount === 1)).toBe(true);
    expect(stillPending.every((job) => job.failedAt === null)).toBe(true);

    // Past the first backoff the collapsed batch retries as a group…
    vi.setSystemTime(new Date(Date.now() + notificationRetryBackoffMs(1) + 1000));
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    expect(sendPushToEvent).toHaveBeenCalledTimes(2);

    // …and past the second, the spent budget dead-letters every job in it.
    vi.setSystemTime(new Date(Date.now() + notificationRetryBackoffMs(2) + 1000));
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 2 });

    const dead = await prisma.notificationJob.findMany({ where: { eventId: EVENT_ID } });
    expect(dead.every((job) => job.failedAt !== null)).toBe(true);
    expect(dead.every((job) => job.processedAt === null)).toBe(true);
    expect(dead.every((job) => job.claimedAt === null)).toBe(true);
    expect(dead.every((job) => job.claimedBy === null)).toBe(true);
  });

  it("paces a collapsed batch when the provider rejects every send ({ok:false})", async () => {
    await seedJoinedJobs();
    sendPushToEvent.mockResolvedValue({ ok: false });

    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });

    expect(sendPushToEvent).toHaveBeenCalledTimes(1);
    const pending = await prisma.notificationJob.findMany({ where: { eventId: EVENT_ID } });
    expect(pending.every((job) => job.retryCount === 1)).toBe(true);
    expect(pending.every((job) => job.failedAt === null)).toBe(true);
    expect(pending.every((job) => job.claimedAt !== null)).toBe(true);
  });

  it("counts every job in a collapsed batch as delivered", async () => {
    await seedJoinedJobs();
    sendPushToEvent.mockResolvedValue(undefined);

    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 2, deadLettered: 0 });

    const delivered = await prisma.notificationJob.findMany({ where: { eventId: EVENT_ID } });
    expect(delivered).toHaveLength(2);
    expect(delivered.every((job) => job.processedAt !== null)).toBe(true);
    expect(delivered.every((job) => job.failedAt === null)).toBe(true);
  });
});
