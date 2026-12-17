import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "~/lib/db.server";

const sendPushToEvent = vi.fn().mockRejectedValue(new Error("fcm down"));
vi.mock("~/lib/push.server", () => ({
  sendPushToEvent: (...args: unknown[]) => sendPushToEvent(...args),
}));

import { drainNotificationQueue, RETRY_BACKOFF_BASE_MS } from "~/lib/notificationQueue.server";

const EVENT_ID = "grouped-retry-event";
const START = new Date("2026-12-17T12:00:00Z");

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
  vi.setSystemTime(START);
  await prisma.notificationJob.deleteMany({ where: { eventId: EVENT_ID } });
  await prisma.event.deleteMany({ where: { id: EVENT_ID } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("grouped notification retry", () => {
  it("resets the whole collapsed batch and paces retries until dead-letter", async () => {
    await seedJoinedJobs();

    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });

    const afterFirst = await prisma.notificationJob.findMany({ where: { eventId: EVENT_ID } });
    expect(afterFirst).toHaveLength(2);
    expect(afterFirst.every((job) => job.retryCount === 1)).toBe(true);
    expect(afterFirst.every((job) => job.processedAt === null)).toBe(true);
    expect(afterFirst.every((job) => job.failedAt === null)).toBe(true);
    // A burst of drains inside the backoff cannot spend the second attempt.
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });

    // First backoff is 30s; the second is 60s. Advance past each window.
    vi.setSystemTime(new Date(START.getTime() + RETRY_BACKOFF_BASE_MS + 1));
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    vi.setSystemTime(new Date(START.getTime() + RETRY_BACKOFF_BASE_MS * 3 + 2));
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 2 });

    const dead = await prisma.notificationJob.findMany({ where: { eventId: EVENT_ID } });
    expect(dead.every((job) => job.failedAt !== null)).toBe(true);
    expect(dead.every((job) => job.processedAt === null)).toBe(true);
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
