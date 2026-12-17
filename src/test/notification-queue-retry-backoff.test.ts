/**
 * GH-2281 — a failed send must not be claimable by the very next drain.
 * Roster changes drain on every edit, so three rapid drains could spend all
 * MAX_RETRIES attempts inside one second and dead-letter a one-shot
 * `spot_available` push during a brief provider outage.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";

const sendPushToEvent = vi.fn();
vi.mock("~/lib/push.server", () => ({
  sendPushToEvent: (...args: unknown[]) => sendPushToEvent(...args),
  getPushTimeoutCount: () => 0,
}));

import {
  drainNotificationQueue,
  countReclaimedDeliveredNotifications,
  RETRY_BACKOFF_BASE_MS,
} from "~/lib/notificationQueue.server";
import { enqueueRsvpAnswerNotification } from "~/lib/rsvp-notifications.server";

const EVENT_ID = "evt-2281-backoff";
const USER_ID = "user-2281-backoff";
const START = new Date("2026-12-17T12:00:00Z");

async function seedBase() {
  await prisma.user.create({
    data: { id: USER_ID, name: "Ana", email: `${USER_ID}@test.com`, emailVerified: true },
  });
  await prisma.event.create({
    data: {
      id: EVENT_ID,
      title: "Backoff",
      location: "Pitch",
      dateTime: new Date(START.getTime() + 86_400_000),
    },
  });
}

function spotPayload() {
  return JSON.stringify({
    title: "Backoff",
    key: "notifySpotAvailable",
    params: { name: "Ana" },
    url: `/events/${EVENT_ID}?action=join`,
    spotsLeft: 1,
    recipientUserIds: [USER_ID],
  });
}

async function seedSpotJob() {
  return prisma.notificationJob.create({
    data: { eventId: EVENT_ID, type: "spot_available", payload: spotPayload() },
  });
}

beforeEach(async () => {
  sendPushToEvent.mockReset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  await prisma.notificationJob.deleteMany();
  await prisma.inAppNotification.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("notification retry backoff (#2281)", () => {
  it("keeps three failing drains inside one second from dead-lettering", async () => {
    await seedBase();
    const job = await seedSpotJob();
    sendPushToEvent.mockRejectedValue(new Error("fcm down"));

    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    vi.setSystemTime(new Date(START.getTime() + 100));
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    vi.setSystemTime(new Date(START.getTime() + 900));
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });

    const row = await prisma.notificationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.failedAt).toBeNull();
    expect(row.processedAt).toBeNull();
    expect(row.retryCount).toBe(1);
    expect(row.claimedBy).toBeNull();
    expect(row.claimedAt?.getTime()).toBe(START.getTime() + RETRY_BACKOFF_BASE_MS);
    expect(sendPushToEvent).toHaveBeenCalledTimes(1);
  });

  it("paces a provider that rejects the send ({ok:false}) the same way", async () => {
    await seedBase();
    const job = await seedSpotJob();
    sendPushToEvent.mockResolvedValueOnce({ ok: false });

    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    vi.setSystemTime(new Date(START.getTime() + 100));
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });

    const row = await prisma.notificationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.retryCount).toBe(1);
    expect(row.failedAt).toBeNull();
    expect(row.claimedBy).toBeNull();
    expect(row.claimedAt?.getTime()).toBe(START.getTime() + RETRY_BACKOFF_BASE_MS);
  });

  it("delivers exactly once after the provider recovers, with no crash-loop reclaim", async () => {
    await seedBase();
    const job = await seedSpotJob();
    sendPushToEvent.mockRejectedValueOnce(new Error("fcm down")).mockResolvedValue(undefined);

    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    // One millisecond before the window opens the row is still unclaimable.
    vi.setSystemTime(new Date(START.getTime() + RETRY_BACKOFF_BASE_MS - 1));
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });
    expect(sendPushToEvent).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date(START.getTime() + RETRY_BACKOFF_BASE_MS + 1));
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 1, deadLettered: 0 });
    expect(sendPushToEvent).toHaveBeenCalledTimes(2);

    const row = await prisma.notificationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.processedAt).not.toBeNull();
    expect(row.failedAt).toBeNull();
    expect(row.retryCount).toBe(1);
    expect(row.reclaimedAt).toBeNull();
    expect(await countReclaimedDeliveredNotifications()).toBe(0);
  });

  it("still edits an RSVP job waiting out its backoff in place", async () => {
    await seedBase();
    const actorKey = `user:${USER_ID}`;
    const job = await prisma.notificationJob.create({
      data: {
        eventId: EVENT_ID,
        type: "rsvp_request",
        payload: JSON.stringify({
          title: "Backoff",
          key: "notifyRsvpAnswerYes",
          params: { title: "Backoff", name: "Ana" },
          url: `/events/${EVENT_ID}`,
          spotsLeft: 0,
          actorKey,
        }),
        senderClientId: USER_ID,
      },
    });
    sendPushToEvent.mockRejectedValue(new Error("fcm down"));
    await expect(drainNotificationQueue()).resolves.toEqual({ delivered: 0, deadLettered: 0 });

    const parked = await prisma.notificationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(parked.claimedBy).toBeNull();
    expect(parked.claimedAt?.getTime()).toBe(START.getTime() + RETRY_BACKOFF_BASE_MS);

    await enqueueRsvpAnswerNotification({
      eventId: EVENT_ID,
      eventTitle: "Backoff",
      status: "no",
      actorUserId: USER_ID,
      actorName: "Ana",
      actorIsLogged: true,
    });

    const jobs = await prisma.notificationJob.findMany({ where: { eventId: EVENT_ID, type: "rsvp_request" } });
    expect(jobs).toHaveLength(1);
    expect((JSON.parse(jobs[0].payload) as { key: string }).key).toBe("notifyRsvpAnswerNo");
    expect(jobs[0].retryCount).toBe(1);
  });

  it("does not let a stale worker reset the reclaimer's backoff", async () => {
    await seedBase();
    const job = await seedSpotJob();

    let rejectStaleSend!: (err: Error) => void;
    const staleSend = new Promise<void>((_resolve, reject) => { rejectStaleSend = reject; });
    let call = 0;
    sendPushToEvent.mockImplementation(() => {
      call += 1;
      return call === 1 ? staleSend : Promise.reject(new Error("fcm down from reclaimer"));
    });

    // Worker A claims, renews and hangs in its send past the lease.
    const workerA = drainNotificationQueue();
    await vi.waitFor(() => expect(sendPushToEvent).toHaveBeenCalledTimes(1));

    vi.setSystemTime(new Date(START.getTime() + 11 * 60 * 1000));
    vi.resetModules();
    const { drainNotificationQueue: drainWorkerB } = await import("~/lib/notificationQueue.server");
    await expect(drainWorkerB()).resolves.toEqual({ delivered: 0, deadLettered: 0 });

    const parked = await prisma.notificationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(parked.retryCount).toBe(1);
    expect(parked.claimedBy).toBeNull();
    const backoffAt = parked.claimedAt!.getTime();
    expect(backoffAt).toBe(START.getTime() + 11 * 60 * 1000 + RETRY_BACKOFF_BASE_MS);

    // A's late failure must no-op against the token B wrote.
    rejectStaleSend(new Error("stale send failed after the reclaim"));
    await expect(workerA).resolves.toEqual({ delivered: 0, deadLettered: 0 });

    const after = await prisma.notificationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(after.retryCount).toBe(1);
    expect(after.claimedAt!.getTime()).toBe(backoffAt);
    expect(after.claimedBy).toBeNull();
  });
});
