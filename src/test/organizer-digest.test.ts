import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";

const mockSendPush = vi.fn().mockResolvedValue(undefined);
vi.mock("~/lib/push.server", () => ({ sendPushToUser: (...args: unknown[]) => mockSendPush(...args) }));

vi.mock("~/lib/logger.server", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { processOrganizerDigests, digestWindow } from "~/lib/organizerDigest.server";

function uid() { return `u-${Math.random().toString(36).slice(2, 8)}`; }
function eid() { return `e-${Math.random().toString(36).slice(2, 8)}`; }

async function seedUser(overrides: Record<string, unknown> = {}) {
  return prisma.user.create({
    data: { id: uid(), name: "Owner", email: `${uid()}@t.com`, emailVerified: true, ...overrides },
  });
}

async function seedEvent(ownerId: string | null, overrides: Record<string, unknown> = {}) {
  return prisma.event.create({
    data: {
      id: eid(),
      title: "Friday Game",
      location: "Pitch",
      dateTime: new Date(Date.now() + 7 * 86400_000),
      maxPlayers: 10,
      ownerId,
      ...overrides,
    },
  });
}

beforeEach(async () => {
  mockSendPush.mockClear();
  await prisma.playerPayment.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.eventAdmin.deleteMany();
  await prisma.player.deleteMany();
  await prisma.notificationPreferences.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

afterEach(() => vi.useRealTimers());

describe("processOrganizerDigests", () => {
  it("sends digest to a user within the time window", async () => {
    const user = await seedUser();
    const now = new Date();
    const digestTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    await prisma.notificationPreferences.create({
      data: { userId: user.id, digestMode: true, digestTime },
    });
    const event = await seedEvent(user.id);
    await prisma.player.createMany({
      data: [
        { eventId: event.id, name: "P1", order: 0 },
        { eventId: event.id, name: "P2", order: 1 },
      ],
    });

    const result = await processOrganizerDigests();

    expect(result.sent).toContain(user.id);
    expect(mockSendPush).toHaveBeenCalledTimes(1);
    const [userId, title, body, url] = mockSendPush.mock.calls[0];
    expect(userId).toBe(user.id);
    expect(title).toContain("Daily summary");
    expect(body).toContain("Friday Game");
    expect(body).toContain("2/10");
    expect(body).toContain("8 open");
    expect(url).toBe("/dashboard");
  });

  it("never sends to a user who muted push, even with digest mode on", async () => {
    const user = await seedUser();
    const now = new Date();
    const digestTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    await prisma.notificationPreferences.create({
      data: { userId: user.id, digestMode: true, pushEnabled: false, digestTime },
    });
    await seedEvent(user.id);

    const result = await processOrganizerDigests();

    expect(result.sent).toHaveLength(0);
    expect(mockSendPush).not.toHaveBeenCalled();
  });

  it("sends at most one digest per day when several cron ticks land in the window", async () => {
    const user = await seedUser();
    const now = new Date();
    const digestTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    await prisma.notificationPreferences.create({
      data: { userId: user.id, digestMode: true, digestTime },
    });
    await seedEvent(user.id);

    const firstTick = await processOrganizerDigests();
    // The maintenance cron ticks every 5 minutes; the window spans thirteen ticks.
    const secondTick = await processOrganizerDigests();

    expect(firstTick.sent).toContain(user.id);
    expect(secondTick.sent).not.toContain(user.id);
    expect(mockSendPush).toHaveBeenCalledTimes(1);
  });

  it("sends again once the previous digest was not sent today", async () => {
    const user = await seedUser();
    const now = new Date();
    const digestTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    await prisma.notificationPreferences.create({
      data: { userId: user.id, digestMode: true, digestTime },
    });
    await seedEvent(user.id);

    await processOrganizerDigests();
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    await prisma.notificationPreferences.update({
      where: { userId: user.id },
      data: { digestLastSentAt: yesterday },
    });

    const nextDay = await processOrganizerDigests();

    expect(nextDay.sent).toContain(user.id);
    expect(mockSendPush).toHaveBeenCalledTimes(2);
  });

  it("skips users outside the 30-min window", async () => {
    const user = await seedUser();
    const now = new Date();
    // Set digestTime 2 hours away
    const offsetHour = (now.getHours() + 2) % 24;
    const digestTime = `${String(offsetHour).padStart(2, "0")}:00`;

    await prisma.notificationPreferences.create({
      data: { userId: user.id, digestMode: true, digestTime },
    });
    await seedEvent(user.id);

    const result = await processOrganizerDigests();

    expect(result.sent).toHaveLength(0);
    expect(mockSendPush).not.toHaveBeenCalled();
  });

  it("skips users with no upcoming events", async () => {
    const user = await seedUser();
    const now = new Date();
    const digestTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    await prisma.notificationPreferences.create({
      data: { userId: user.id, digestMode: true, digestTime },
    });
    // Create only a past event
    await seedEvent(user.id, { dateTime: new Date(Date.now() - 86400_000) });

    const result = await processOrganizerDigests();

    expect(result.sent).toHaveLength(0);
    expect(mockSendPush).not.toHaveBeenCalled();
  });

  it("includes events where user is admin (not owner)", async () => {
    const admin = await seedUser();
    const owner = await seedUser();
    const now = new Date();
    const digestTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    await prisma.notificationPreferences.create({
      data: { userId: admin.id, digestMode: true, digestTime },
    });
    const event = await seedEvent(owner.id, { title: "Admin Event" });
    await prisma.eventAdmin.create({ data: { eventId: event.id, userId: admin.id } });

    const result = await processOrganizerDigests();

    expect(result.sent).toContain(admin.id);
    expect(mockSendPush.mock.calls[0][2]).toContain("Admin Event");
  });

  it("includes pending and sent payment counts in digest body", async () => {
    const user = await seedUser();
    const now = new Date();
    const digestTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    await prisma.notificationPreferences.create({
      data: { userId: user.id, digestMode: true, digestTime },
    });
    const event = await seedEvent(user.id, { title: "Paid Game" });
    const game = await prisma.game.create({ data: { eventId: event.id, dateTime: event.dateTime } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    for (const [name, status] of [["A", "pending"], ["B", "pending"], ["C", "sent"]] as const) {
      const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name } });
      await prisma.gamePayment.create({
        data: { gameId: game.id, eventPlayerId: ep.id, playerName: name, amount: 5, status },
      });
    }

    const result = await processOrganizerDigests();

    expect(result.sent).toContain(user.id);
    const body: string = mockSendPush.mock.calls[0][2];
    expect(body).toContain("2 payments pending");
    expect(body).toContain("1 payment to confirm");
  });

  it("does not count a cancelled game's pending rows as outstanding", async () => {
    const user = await seedUser();
    const now = new Date();
    const digestTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    await prisma.notificationPreferences.create({
      data: { userId: user.id, digestMode: true, digestTime },
    });
    const event = await seedEvent(user.id, { title: "Cancelled Game" });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: event.dateTime, status: "cancelled" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "A" } });
    await prisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: ep.id, playerName: "A", amount: 5, status: "pending" },
    });

    const result = await processOrganizerDigests();

    expect(result.sent).toContain(user.id);
    const body: string = mockSendPush.mock.calls[0][2];
    expect(body).not.toContain("pending");
  });

  it("deduplicates events that are both owned and admin'd", async () => {
    const user = await seedUser();
    const now = new Date();
    const digestTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    await prisma.notificationPreferences.create({
      data: { userId: user.id, digestMode: true, digestTime },
    });
    const event = await seedEvent(user.id, { title: "Duped Event" });
    // Also make user an admin of same event
    await prisma.eventAdmin.create({ data: { eventId: event.id, userId: user.id } });

    const result = await processOrganizerDigests();

    expect(result.sent).toContain(user.id);
    const body: string = mockSendPush.mock.calls[0][2];
    // Should appear only once
    expect(body.split("Duped Event").length - 1).toBe(1);
  });

  it("handles sendPushToUser failure gracefully", async () => {
    mockSendPush.mockRejectedValueOnce(new Error("push failed"));
    const user = await seedUser();
    const now = new Date();
    const digestTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    await prisma.notificationPreferences.create({
      data: { userId: user.id, digestMode: true, digestTime },
    });
    await seedEvent(user.id);

    const result = await processOrganizerDigests();

    // Not in sent because push threw
    expect(result.sent).not.toContain(user.id);
    expect(mockSendPush).toHaveBeenCalledTimes(1);

    // A failed send must not consume the day: the next tick in the window retries.
    const retry = await processOrganizerDigests();
    expect(retry.sent).toContain(user.id);
  });
});

describe("digestWindow — the wall-clock seam", () => {
  const at = (iso: string) => new Date(iso);

  it("interprets the chosen time in the browser's zone, not the server's", () => {
    // 23:50 UTC is 08:50 the next day in Tokyo. A UTC user with the same
    // HH:MM is nowhere near its window, but the Tokyo user is inside it.
    const now = at("2026-12-17T23:50:00Z");
    const tokyo = digestWindow(now, "08:50", "Asia/Tokyo");
    expect(tokyo.inWindow).toBe(true);
    expect(tokyo.opensAt.toISOString()).toBe("2026-12-17T23:50:00.000Z");
  });

  it("opens at the chosen time instead of firing 30 minutes early", () => {
    const now = at("2026-12-17T08:40:00Z");
    // Legacy ±30min would have fired here; a zoned row must not.
    expect(digestWindow(now, "09:00", "UTC").inWindow).toBe(false);
    expect(digestWindow(now, "09:00", null).inWindow).toBe(true);
    expect(digestWindow(at("2026-12-17T09:05:00Z"), "09:00", "UTC").opensAt.toISOString())
      .toBe("2026-12-17T09:00:00.000Z");
  });

  it("wraps a late window past midnight and opens an early one on its day", () => {
    // A 23:50 choice is still in its window 20 minutes after midnight.
    const afterMidnight = digestWindow(at("2026-12-18T00:10:00Z"), "23:50", "UTC");
    expect(afterMidnight.inWindow).toBe(true);
    expect(afterMidnight.opensAt.toISOString()).toBe("2026-12-17T23:50:00.000Z");

    // A 00:10 choice opens at 00:10 on its own day, not 23:55 the day before.
    const early = digestWindow(at("2026-12-18T00:25:00Z"), "00:10", "UTC");
    expect(early.inWindow).toBe(true);
    expect(early.opensAt.toISOString()).toBe("2026-12-18T00:10:00.000Z");
  });

  it("falls back to the legacy reading for a corrupt zone", () => {
    const now = at("2026-12-17T09:05:00Z");
    expect(digestWindow(now, "09:00", "Mars/Olympus").inWindow)
      .toBe(digestWindow(now, "09:00", null).inWindow);
  });

  it("keeps a stable claim boundary across a DST fall-back", () => {
    // 01:30 reads twice on fall-back day in New York (EDT then EST). The claim
    // must anchor to the first occurrence so the second tick cannot re-claim it.
    const first = digestWindow(at("2026-11-01T05:30:00Z"), "01:30", "America/New_York");
    const second = digestWindow(at("2026-11-01T06:30:00Z"), "01:30", "America/New_York");
    expect(first.inWindow).toBe(true);
    expect(second.inWindow).toBe(true);
    expect(first.opensAt.toISOString()).toBe("2026-11-01T05:30:00.000Z");
    expect(second.opensAt.toISOString()).toBe("2026-11-01T05:30:00.000Z");
  });
});

describe("processOrganizerDigests — zone and wrap regressions", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  it("delivers inside a non-UTC browser's own window", async () => {
    vi.setSystemTime(new Date("2026-12-17T23:50:00Z")); // 08:50 in Tokyo
    const zonedUser = await seedUser();
    const legacyUser = await seedUser();
    await prisma.notificationPreferences.create({
      data: { userId: zonedUser.id, digestMode: true, digestTime: "08:50", digestTimezone: "Asia/Tokyo" },
    });
    // Same wall-clock HH:MM but no saved zone: server-local 23:50 is not 08:50.
    await prisma.notificationPreferences.create({
      data: { userId: legacyUser.id, digestMode: true, digestTime: "08:50" },
    });
    await seedEvent(zonedUser.id);
    await seedEvent(legacyUser.id);

    const result = await processOrganizerDigests();

    expect(result.sent).toContain(zonedUser.id);
    expect(result.sent).not.toContain(legacyUser.id);
  });

  it("does not resend a 23:50 summary on the 00:10 tick after midnight", async () => {
    vi.setSystemTime(new Date("2026-12-17T23:50:00Z"));
    const user = await seedUser();
    await prisma.notificationPreferences.create({
      data: { userId: user.id, digestMode: true, digestTime: "23:50", digestTimezone: "UTC" },
    });
    await seedEvent(user.id);

    expect((await processOrganizerDigests()).sent).toContain(user.id);
    vi.setSystemTime(new Date("2026-12-18T00:10:00Z"));
    expect((await processOrganizerDigests()).sent).not.toContain(user.id);
    expect(mockSendPush).toHaveBeenCalledTimes(1);
  });

  it("fires a 23:50 and a 00:10 choice inside the wrap", async () => {
    vi.setSystemTime(new Date("2026-12-17T23:50:00Z"));
    const late = await seedUser();
    await prisma.notificationPreferences.create({
      data: { userId: late.id, digestMode: true, digestTime: "23:50", digestTimezone: "UTC" },
    });
    await seedEvent(late.id);
    expect((await processOrganizerDigests()).sent).toContain(late.id);

    vi.setSystemTime(new Date("2026-12-18T00:10:00Z"));
    const early = await seedUser();
    await prisma.notificationPreferences.create({
      data: { userId: early.id, digestMode: true, digestTime: "00:10", digestTimezone: "UTC" },
    });
    await seedEvent(early.id);

    // The late user already claimed at 23:50; its 00:10 tick must skip.
    // The early user chose 00:10, so the same tick delivers its summary.
    const result = await processOrganizerDigests();
    expect(result.sent).toContain(early.id);
    expect(result.sent).not.toContain(late.id);
    expect(mockSendPush).toHaveBeenCalledTimes(2);
  });

  it("sends only once when a fall-back repeats the chosen wall-clock hour", async () => {
    vi.setSystemTime(new Date("2026-11-01T05:30:00Z")); // 01:30 EDT in New York
    const user = await seedUser();
    await prisma.notificationPreferences.create({
      data: { userId: user.id, digestMode: true, digestTime: "01:30", digestTimezone: "America/New_York" },
    });
    await seedEvent(user.id);

    expect((await processOrganizerDigests()).sent).toContain(user.id);

    vi.setSystemTime(new Date("2026-11-01T06:30:00Z")); // 01:30 EST — same wall clock again
    expect((await processOrganizerDigests()).sent).not.toContain(user.id);
    expect(mockSendPush).toHaveBeenCalledTimes(1);
  });
});
