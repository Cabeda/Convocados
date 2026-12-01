/**
 * #1791 — a payment confirmation is addressed to the payer, not the roster.
 *
 * The route used to pass the payer's id in `enqueueNotification`'s sender slot,
 * which the drain turns into `excludeUserIds`. The payer was dropped from their
 * own confirmation while every other rostered player received the second-person
 * "Your payment ... has been confirmed" — a false claim about their balance.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

const mockSendNotification = vi.fn().mockResolvedValue({});
vi.mock("web-push", () => ({
  default: { setVapidDetails: vi.fn(), sendNotification: mockSendNotification },
  setVapidDetails: vi.fn(),
  sendNotification: mockSendNotification,
}));

import { drainNotificationQueue } from "~/lib/notificationQueue.server";
import { PUT as updatePayment } from "~/pages/api/events/[id]/payments";
import { PUT as bulkUpdatePayments } from "~/pages/api/events/[id]/payments/bulk";

function uid(prefix: string) {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
}

async function seedUser(name: string) {
  const id = uid(name);
  await prisma.user.create({
    data: { id, name, email: `${id}@t.com`, emailVerified: true },
  });
  return id;
}

interface SeedOptions {
  /** Player names with linked accounts, in roster order. */
  players: Array<{ name: string; userId: string }>;
  /** Additional followers who are not players. */
  watchers?: string[];
}

async function seedEvent({ players, watchers = [] }: SeedOptions) {
  const event = await prisma.event.create({
    data: {
      id: uid("evt"),
      title: "Saturday Game",
      location: "Pitch",
      dateTime: new Date(Date.now() + 86_400_000),
      maxPlayers: 10,
      ownerId: null,
      isPublic: false,
    },
  });

  for (const p of players) {
    await prisma.player.create({
      data: { eventId: event.id, name: p.name, userId: p.userId, order: 0 },
    });
  }
  for (const userId of [...players.map((p) => p.userId), ...watchers]) {
    await prisma.eventFollow.create({ data: { eventId: event.id, userId } });
  }

  const cost = await prisma.eventCost.create({
    data: { eventId: event.id, totalAmount: 10, currency: "EUR" },
  });
  for (const p of players) {
    await prisma.playerPayment.create({
      data: { eventCostId: cost.id, playerName: p.name, amount: 5, status: "pending" },
    });
  }

  return event;
}

function putCtx(eventId: string, body: unknown) {
  return {
    request: new Request(`http://localhost/api/events/${eventId}/payments`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: { id: eventId },
  } as any;
}

function bulkCtx(eventId: string) {
  return {
    request: new Request(`http://localhost/api/events/${eventId}/payments/bulk`, {
      method: "PUT",
    }),
    params: { id: eventId },
  } as any;
}

async function feedUserIds(eventId: string): Promise<string[]> {
  const rows = await prisma.inAppNotification.findMany({
    where: { eventId, type: "payment_confirmed" },
  });
  return rows.map((r) => r.userId).sort();
}

beforeEach(async () => {
  process.env.VAPID_PUBLIC_KEY = "test-public";
  process.env.VAPID_PRIVATE_KEY = "test-private";
  mockSendNotification.mockClear();

  await prisma.notificationJob.deleteMany();
  await prisma.inAppNotification.deleteMany();
  await prisma.pushSubscription.deleteMany();
  await prisma.eventFollow.deleteMany();
  await prisma.notificationPreferences.deleteMany();
  await prisma.playerPayment.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
  resetApiRateLimitStore();
});

describe("#1791 payment_confirmed is addressed to the payer", () => {
  it("enqueues recipientUserIds = [payer] from PUT /payments", async () => {
    const payer = await seedUser("payer");
    const other = await seedUser("other");
    const event = await seedEvent({
      players: [
        { name: "Alice", userId: payer },
        { name: "Bob", userId: other },
      ],
    });

    const res = await updatePayment(putCtx(event.id, { playerName: "Alice", status: "paid" }));
    expect(res.status).toBe(200);

    const job = await prisma.notificationJob.findFirstOrThrow({
      where: { eventId: event.id, type: "payment_confirmed" },
    });
    const payload = JSON.parse(job.payload) as { recipientUserIds?: string[] };
    expect(payload.recipientUserIds).toEqual([payer]);
  });

  it("delivers one in-app confirmation to the payer and none to other players", async () => {
    const payer = await seedUser("payer");
    const other = await seedUser("other");
    const event = await seedEvent({
      players: [
        { name: "Alice", userId: payer },
        { name: "Bob", userId: other },
      ],
    });

    const res = await updatePayment(putCtx(event.id, { playerName: "Alice", status: "paid" }));
    expect(res.status).toBe(200);

    await drainNotificationQueue();

    expect(await feedUserIds(event.id)).toEqual([payer]);
  });

  it("delivers to a payer who muted player activity on the event", async () => {
    const payer = await seedUser("payer");
    const event = await seedEvent({ players: [{ name: "Alice", userId: payer }] });
    await prisma.eventFollow.updateMany({
      where: { eventId: event.id, userId: payer },
      data: { mutePlayerActivity: true },
    });

    const res = await updatePayment(putCtx(event.id, { playerName: "Alice", status: "paid" }));
    expect(res.status).toBe(200);

    await drainNotificationQueue();

    expect(await feedUserIds(event.id)).toEqual([payer]);
  });

  it("delivers to a payer who unfollowed but kept their roster spot", async () => {
    const payer = await seedUser("payer");
    const event = await seedEvent({ players: [{ name: "Alice", userId: payer }] });
    await prisma.eventFollow.deleteMany({
      where: { eventId: event.id, userId: payer },
    });

    const res = await updatePayment(putCtx(event.id, { playerName: "Alice", status: "paid" }));
    expect(res.status).toBe(200);

    await drainNotificationQueue();

    expect(await feedUserIds(event.id)).toEqual([payer]);
  });

  it("enqueues one payer-only confirmation per confirmed player from PUT /payments/bulk", async () => {
    const aliceUser = await seedUser("alice");
    const bobUser = await seedUser("bob");
    const watcher = await seedUser("watcher");
    const event = await seedEvent({
      players: [
        { name: "Alice", userId: aliceUser },
        { name: "Bob", userId: bobUser },
      ],
      watchers: [watcher],
    });

    const res = await bulkUpdatePayments(bulkCtx(event.id));
    expect(res.status).toBe(200);

    const jobs = await prisma.notificationJob.findMany({
      where: { eventId: event.id, type: "payment_confirmed" },
    });
    const recipients = jobs
      .map((j) => (JSON.parse(j.payload) as { recipientUserIds?: string[] }).recipientUserIds)
      .sort();
    expect(recipients).toEqual([[aliceUser], [bobUser]].sort());

    await drainNotificationQueue();

    expect(await feedUserIds(event.id)).toEqual([aliceUser, bobUser].sort());
  });
});
