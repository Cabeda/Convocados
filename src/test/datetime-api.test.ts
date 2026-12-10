import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

import { PUT as updateDateTime } from "~/pages/api/events/[id]/datetime";
import { POST as createEvent } from "~/pages/api/events/index";
import { computeHomeActions } from "~/lib/homeActions.server";

// Mock geocoding — event creation calls resolveLocation() for the location
// text, which would otherwise make a real network request to Nominatim on
// every handler call. Tests must be offline and deterministic.
vi.mock("~/lib/geocode", () => ({
  resolveLocation: vi.fn().mockResolvedValue(null),
}));

function putCtx(params: Record<string, string>, body: unknown, _userId?: string) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const request = new Request("http://localhost/api/test", {
    method: "PUT",
    headers,
    body: JSON.stringify(body),
  });
  return { request, params } as any;
}

function postCtx(body: unknown) {
  const request = new Request("http://localhost/api/events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { request, params: {} } as any;
}

async function seedEvent(overrides: Partial<{ timezone: string; ownerId: string | null }> = {}) {
  return prisma.event.create({
    data: {
      title: "Test Event",
      location: "Pitch A",
      dateTime: new Date(Date.now() + 86400_000),
      timezone: overrides.timezone ?? "UTC",
      ownerId: overrides.ownerId ?? null,
    },
  });
}

beforeEach(async () => {
  await resetApiRateLimitStore();
  await prisma.eventLog.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();
});

// ── POST /api/events — timezone ───────────────────────────────────────────────

describe("POST /api/events — timezone", () => {
  const future = new Date(Date.now() + 86400_000).toISOString();

  it("stores the provided timezone on creation", async () => {
    const res = await createEvent(postCtx({
      title: "TZ Test",
      dateTime: future,
      timezone: "Europe/Lisbon",
    }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.timezone).toBe("Europe/Lisbon");
  });

  it("defaults to UTC when no timezone provided", async () => {
    const res = await createEvent(postCtx({ title: "No TZ", dateTime: future }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.timezone).toBe("UTC");
  });

  it("falls back to UTC for an invalid timezone", async () => {
    const res = await createEvent(postCtx({
      title: "Bad TZ",
      dateTime: future,
      timezone: "Not/ATimezone",
    }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.timezone).toBe("UTC");
  });
});

// ── PUT /api/events/[id]/datetime ─────────────────────────────────────────────

describe("PUT /api/events/[id]/datetime", () => {
  it("updates dateTime on an ownerless event", async () => {
    const event = await seedEvent();
    const newDate = new Date(Date.now() + 2 * 86400_000).toISOString();
    const res = await updateDateTime(putCtx({ id: event.id }, { dateTime: newDate }));
    expect(res.status).toBe(200);
    const updated = await prisma.event.findUnique({ where: { id: event.id } });
    expect(updated?.dateTime.toISOString()).toBe(new Date(newDate).toISOString());
  });

  it("updates timezone on an ownerless event", async () => {
    const event = await seedEvent();
    const res = await updateDateTime(putCtx({ id: event.id }, { timezone: "Europe/Madrid" }));
    expect(res.status).toBe(200);
    const updated = await prisma.event.findUnique({ where: { id: event.id } });
    expect(updated?.timezone).toBe("Europe/Madrid");
  });

  it("updates both dateTime and timezone together", async () => {
    const event = await seedEvent();
    const newDate = new Date(Date.now() + 3 * 86400_000).toISOString();
    const res = await updateDateTime(putCtx({ id: event.id }, { dateTime: newDate, timezone: "America/New_York" }));
    expect(res.status).toBe(200);
    const updated = await prisma.event.findUnique({ where: { id: event.id } });
    expect(updated?.timezone).toBe("America/New_York");
    expect(updated?.dateTime.toISOString()).toBe(new Date(newDate).toISOString());
  });

  it("returns 400 for invalid dateTime", async () => {
    const event = await seedEvent();
    const res = await updateDateTime(putCtx({ id: event.id }, { dateTime: "not-a-date" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/invalid date/i);
  });

  it("returns 400 for invalid timezone", async () => {
    const event = await seedEvent();
    const res = await updateDateTime(putCtx({ id: event.id }, { timezone: "Fake/Zone" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/invalid timezone/i);
  });

  it("returns 400 when nothing to update", async () => {
    const event = await seedEvent();
    const res = await updateDateTime(putCtx({ id: event.id }, {}));
    expect(res.status).toBe(400);
  });

  it("returns 404 for unknown event", async () => {
    const res = await updateDateTime(putCtx({ id: "nonexistent" }, { timezone: "UTC" }));
    expect(res.status).toBe(404);
  });

  it("re-anchors a monthly series when its occurrence is rescheduled", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Monthly",
        location: "Pitch A",
        dateTime: new Date("2027-01-15T19:00:00Z"),
        timezone: "UTC",
        isRecurring: true,
        recurrenceRule: JSON.stringify({ freq: "monthly", interval: 1, anchorDay: 15 }),
      },
    });

    const res = await updateDateTime(
      putCtx({ id: event.id }, { dateTime: "2027-01-20T19:00:00Z" }),
    );
    expect(res.status).toBe(200);

    const after = await prisma.event.findUnique({ where: { id: event.id } });
    expect(JSON.parse(after!.recurrenceRule!)).toMatchObject({
      freq: "monthly",
      anchorDay: 20,
    });
  });

  it("keeps the anchor on a time-only edit of a clamped occurrence", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Monthly",
        location: "Pitch A",
        dateTime: new Date("2027-02-28T19:00:00Z"),
        timezone: "UTC",
        isRecurring: true,
        recurrenceRule: JSON.stringify({ freq: "monthly", interval: 1, anchorDay: 31 }),
      },
    });

    const res = await updateDateTime(
      putCtx({ id: event.id }, { dateTime: "2027-02-28T20:30:00Z" }),
    );
    expect(res.status).toBe(200);

    const after = await prisma.event.findUnique({ where: { id: event.id } });
    // The occurrence is clamped to Feb 28, but the series is still a 31st.
    expect(JSON.parse(after!.recurrenceRule!).anchorDay).toBe(31);
  });

  it("returns 403 when non-owner tries to update an owned event", async () => {
    const owner = await prisma.user.create({
      data: { id: "owner-1", name: "Owner", email: "owner@test.com", emailVerified: false },
    });
    const event = await seedEvent({ ownerId: owner.id });
    // No session cookie → treated as anonymous
    const res = await updateDateTime(putCtx({ id: event.id }, { timezone: "Europe/Paris" }));
    expect(res.status).toBe(403);
  });

  it("reports spots left from the current game's roster on a recurring Event past its first Game (ADR 0016)", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Weekly Futsal",
        location: "Pitch A",
        dateTime: new Date(Date.now() + 7 * 86400_000),
        maxPlayers: 8,
        isRecurring: true,
      },
    });
    // The Event has already played one Game and rolled on to the next one.
    await prisma.game.create({ data: { eventId: event.id, dateTime: new Date(Date.now() - 7 * 86400_000) } });
    const currentGame = await prisma.game.create({ data: { eventId: event.id, dateTime: event.dateTime } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: currentGame.id } });

    // Legacy Player rows accumulate across the Event's past Games (ADR 0016):
    // 10 rows for an Event whose current Game has only two players on it.
    await prisma.player.createMany({
      data: Array.from({ length: 10 }, (_, i) => ({ eventId: event.id, name: `Churn ${i}`, order: i })),
    });
    const ana = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana" } });
    const bruno = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bruno" } });
    await prisma.gameParticipant.createMany({
      data: [
        { gameId: currentGame.id, eventPlayerId: ana.id, order: 0 },
        { gameId: currentGame.id, eventPlayerId: bruno.id, order: 1 },
      ],
    });

    const newDate = new Date(Date.now() + 8 * 86400_000).toISOString();
    const res = await updateDateTime(putCtx({ id: event.id }, { dateTime: newDate }));
    expect(res.status).toBe(200);

    const jobs = await prisma.notificationJob.findMany({
      where: { eventId: event.id, type: "event_details" },
    });
    expect(jobs).toHaveLength(1);
    // 8 spots, 2 on the current Game's roster → 6 left. The accumulated legacy
    // rows would report 0.
    expect(JSON.parse(jobs[0].payload).spotsLeft).toBe(6);
  });

  it("creates an event log entry when dateTime is updated", async () => {
    const event = await seedEvent();
    const newDate = new Date(Date.now() + 4 * 86400_000).toISOString();
    await updateDateTime(putCtx({ id: event.id }, { dateTime: newDate }));
    const logs = await prisma.eventLog.findMany({ where: { eventId: event.id } });
    expect(logs.length).toBeGreaterThan(0);
    expect(logs[0].action).toBe("event_updated");
  });

  it("mirrors a reschedule onto the current Game", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Weekly Game",
        location: "Pitch A",
        dateTime: new Date(Date.now() + 86400_000),
        isRecurring: true,
      },
    });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: event.dateTime },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });

    const newDate = new Date(Date.now() + 5 * 86400_000).toISOString();
    const res = await updateDateTime(putCtx({ id: event.id }, { dateTime: newDate }));
    expect(res.status).toBe(200);

    const mirrored = await prisma.game.findUnique({ where: { id: game.id } });
    expect(mirrored?.dateTime.toISOString()).toBe(new Date(newDate).toISOString());
  });

  it("does not re-time a cancelled current Game or its cancelled history", async () => {
    // #2002 keeps the played-current-game revival: an explicit edit re-times a
    // played Game and derives its phase from the new clock. A cancellation is
    // terminal, though — the cancelled Game and the GameHistory snapshot taken
    // at cancel time record an occurrence that was skipped, so moving either
    // date would break the history mirror match.
    const event = await prisma.event.create({
      data: {
        title: "Cancelled Game",
        location: "Pitch A",
        dateTime: new Date(Date.now() + 86400_000),
        isRecurring: true,
      },
    });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: event.dateTime, status: "cancelled" },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: event.dateTime,
        status: "cancelled",
        teamOneName: "A",
        teamTwoName: "B",
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });

    const newDate = new Date(Date.now() + 9 * 86400_000).toISOString();
    const res = await updateDateTime(putCtx({ id: event.id }, { dateTime: newDate }));
    expect(res.status).toBe(200);

    const untouchedGame = await prisma.game.findUnique({ where: { id: game.id } });
    expect(untouchedGame?.dateTime.toISOString()).toBe(game.dateTime.toISOString());
    expect(untouchedGame?.status).toBe("cancelled");
    const untouchedHistory = await prisma.gameHistory.findUnique({ where: { id: history.id } });
    expect(untouchedHistory?.dateTime.toISOString()).toBe(history.dateTime.toISOString());
  });

  it("drops a pay_share before the new kickoff after a move-later reschedule", async () => {
    const user = await prisma.user.create({
      data: { id: "moved-payer", name: "Payer", email: "payer@test.com", emailVerified: false },
    });
    const event = await prisma.event.create({
      data: {
        title: "Moved Game",
        location: "Pitch A",
        dateTime: new Date(Date.now() - 3_600_000),
        durationMinutes: 60,
      },
    });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: event.dateTime, status: "upcoming" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const ep = await prisma.eventPlayer.create({
      data: { eventId: event.id, name: "Payer", userId: user.id },
    });
    await prisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: ep.id, playerName: "Payer", amount: 15, status: "pending" },
    });

    expect((await computeHomeActions(user.id)).some((a) => a.type === "pay_share")).toBe(true);

    const newDate = new Date(Date.now() + 2 * 86400_000).toISOString();
    const res = await updateDateTime(putCtx({ id: event.id }, { dateTime: newDate }));
    expect(res.status).toBe(200);

    expect((await computeHomeActions(user.id)).some((a) => a.type === "pay_share")).toBe(false);
  });
});
