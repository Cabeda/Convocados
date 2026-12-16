/**
 * Eager occurrence advance (issue #1176): the lazy reset extracted from the
 * event GET handler into a shared module, plus a cron sweep so recurring
 * events advance (and re-arm reminders/webhooks) without waiting for a visit.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { advanceDueRecurringEvent } from "~/lib/advanceOccurrence.server";
import { persistGamePhase } from "~/lib/gameStatus.server";
import { applyRosterChange } from "~/lib/applyRosterChange.server";
import { POST as cronAdvance } from "~/pages/api/cron/advance-recurring";
import { deliverReminder, markReminderSent } from "~/lib/reminders.server";
import { fireWebhooks } from "~/lib/webhook.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/webhook.server", () => ({
  fireWebhooks: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("~/lib/priority.server", () => ({
  autoPriorityEnroll: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("~/lib/autoConfirm.server", () => ({
  applyAutoConfirm: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("~/lib/settlement.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/settlement.server")>();
  return {
    ...actual,
    syncGamePayments: vi.fn().mockResolvedValue(undefined),
  };
});

const EVENT_INCLUDE = {
  teamResults: { include: { members: { orderBy: { order: "asc" as const } } } },
} as const;

let seq = 0;
const uid = (p: string) => `${p}-${++seq}-${Date.now()}`;

async function seedRecurring(
  opts: { due?: boolean; archived?: boolean } = {},
) {
  const user = await prisma.user.create({
    data: {
      id: uid("user"),
      name: "Sweep User",
      email: `${uid("mail")}@test.com`,
      emailVerified: true,
    },
  });
  const event = await prisma.event.create({
    data: {
      id: uid("evt"),
      title: "Recurring Game",
      location: "Field",
      dateTime: new Date(Date.now() - 3 * 3600_000),
      maxPlayers: 10,
      ownerId: user.id,
      durationMinutes: 60,
      isRecurring: true,
      recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1 }),
      nextResetAt:
        opts.due === false
          ? new Date(Date.now() + 3600_000)
          : new Date(Date.now() - 3600_000),
      archivedAt: opts.archived ? new Date() : null,
      rsvpCutoffSent: true,
      recruitment48hSent: true,
      recruitment24hSent: true,
      fewSpotsLeftNotified: true,
    },
  });
  const game = await prisma.game.create({
    data: { eventId: event.id, dateTime: event.dateTime, status: "upcoming" },
  });
  await prisma.event.update({
    where: { id: event.id },
    data: { currentGameId: game.id },
  });
  return { user, event, game };
}

async function load(eventId: string) {
  return prisma.event.findUnique({
    where: { id: eventId },
    include: EVENT_INCLUDE,
  });
}

beforeEach(async () => {
  await prisma.notificationJob.deleteMany();
  await prisma.scheduledJob.deleteMany();
  await prisma.reminderLog.deleteMany();
  await prisma.player.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.teamMember.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.game.deleteMany();
  await prisma.event.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();
  resetRateLimitStore();
  resetApiRateLimitStore();
  vi.clearAllMocks();
});

describe("advanceDueRecurringEvent", () => {
  it("advances a due occurrence: date, game pointer, snapshots, flags, re-armed reminders, webhook", async () => {
    const { event: seeded, game } = await seedRecurring();
    await prisma.reminderLog.create({ data: { eventId: seeded.id, type: "24h" } });
    const event = (await load(seeded.id))!;

    const result = await advanceDueRecurringEvent(event);

    expect(result).toBe("advanced");
    const fresh = await prisma.event.findUnique({ where: { id: seeded.id } });
    expect(fresh!.dateTime.getTime()).toBeGreaterThan(Date.now());
    expect(fresh!.nextResetAt!.getTime()).toBeGreaterThan(Date.now());
    expect(fresh!.currentGameId).not.toBe(game.id);
    expect(fresh!.rsvpCutoffSent).toBe(false);
    expect(fresh!.recruitment48hSent).toBe(false);
    expect(fresh!.recruitment24hSent).toBe(false);
    expect(fresh!.fewSpotsLeftNotified).toBe(false);

    const oldGame = await prisma.game.findUnique({ where: { id: game.id } });
    expect(oldGame!.status).toBe("played");
    expect(await prisma.gameHistory.count({ where: { eventId: seeded.id } })).toBe(1);

    // Reminders re-armed for the new occurrence (cancel old + schedule new)
    const jobs = await prisma.scheduledJob.findMany({ where: { eventId: seeded.id } });
    expect(jobs.length).toBeGreaterThanOrEqual(3);
    expect(jobs.every((j) => j.runAt.getTime() > Date.now())).toBe(true);

    expect(fireWebhooks).toHaveBeenCalledWith(
      seeded.id,
      "game_reset",
      expect.objectContaining({ newDateTime: expect.any(String) }),
    );

    // The new occurrence starts with no sent reminders and can deliver.
    expect(await prisma.reminderLog.count({ where: { eventId: seeded.id } })).toBe(0);
    await expect(deliverReminder(seeded.id, "24h")).resolves.toBe("delivered");
    await markReminderSent(seeded.id, "24h");
    expect(await prisma.reminderLog.count({ where: { eventId: seeded.id, type: "24h" } })).toBe(1);
  });

  it.each([{ existing: false }, { existing: true }, { existing: true, saved: { scoreOne: 2, scoreTwo: 2 } }])("freezes the live score into the occurrence's history snapshot (%o)", async ({ existing, saved }) => {
    const { event: seeded, game } = await seedRecurring();
    await prisma.game.update({ where: { id: game.id }, data: { scoreOne: 4, scoreTwo: 1 } });
    if (existing) await prisma.gameHistory.create({ data: { eventId: seeded.id, dateTime: seeded.dateTime, teamOneName: "A", teamTwoName: "B", ...saved } });
    expect(await advanceDueRecurringEvent((await load(seeded.id))!)).toBe("advanced");
    const history = await prisma.gameHistory.findFirstOrThrow({ where: { eventId: seeded.id } });
    expect(history).toMatchObject(saved ?? { scoreOne: 4, scoreTwo: 1 });
    expect(await prisma.gameHistory.count({ where: { eventId: seeded.id } })).toBe(1);
  });

  it("lands the draw on the outgoing Game and stores no teams snapshot on the history row (#2341)", async () => {
    const { event: seeded, game } = await seedRecurring();
    const red = await prisma.teamResult.create({ data: { name: "Reds", eventId: seeded.id } });
    await prisma.teamMember.create({ data: { name: "Alice", order: 0, teamResultId: red.id } });
    const blue = await prisma.teamResult.create({ data: { name: "Blues", eventId: seeded.id } });
    await prisma.teamMember.create({ data: { name: "Bob", order: 0, teamResultId: blue.id } });

    expect(await advanceDueRecurringEvent((await load(seeded.id))!)).toBe("advanced");

    const history = await prisma.gameHistory.findFirstOrThrow({ where: { eventId: seeded.id } });
    expect(history.teamsSnapshot).toBeNull();
    const participants = await prisma.gameParticipant.findMany({
      where: { gameId: game.id, team: { not: null } },
      include: { eventPlayer: true },
      orderBy: { order: "asc" },
    });
    expect(participants.map((p) => `${p.team}:${p.eventPlayer.name}`)).toEqual([
      "Reds:Alice", "Blues:Bob",
    ]);
    const oldGame = await prisma.game.findUniqueOrThrow({ where: { id: game.id } });
    expect(oldGame.teamOneName).toBe("Reds");
    expect(oldGame.teamTwoName).toBe("Blues");
  });

  it("clears a first-save frozen snapshot on the existing history row once the Game owns the lineup (#2341)", async () => {
    const { event: seeded, game } = await seedRecurring();
    const red = await prisma.teamResult.create({ data: { name: "Reds", eventId: seeded.id } });
    await prisma.teamMember.create({ data: { name: "Alice", order: 0, teamResultId: red.id } });
    const blue = await prisma.teamResult.create({ data: { name: "Blues", eventId: seeded.id } });
    await prisma.teamMember.create({ data: { name: "Bob", order: 0, teamResultId: blue.id } });
    const existing = await prisma.gameHistory.create({
      data: {
        eventId: seeded.id, dateTime: seeded.dateTime, teamOneName: "Reds", teamTwoName: "Blues",
        teamsSnapshot: JSON.stringify([{ team: "Reds", players: [{ name: "Stale", order: 0 }] }, { team: "Blues", players: [{ name: "Bob", order: 0 }] }]),
      },
    });

    expect(await advanceDueRecurringEvent((await load(seeded.id))!)).toBe("advanced");

    const history = await prisma.gameHistory.findUniqueOrThrow({ where: { id: existing.id } });
    expect(history.teamsSnapshot).toBeNull();
    expect(await prisma.gameHistory.count({ where: { eventId: seeded.id } })).toBe(1);
    expect(await prisma.gameParticipant.count({ where: { gameId: game.id, team: { not: null } } })).toBe(2);
  });

  it("re-arms the few-spots nudge on the new occurrence", async () => {
    const { event: seeded } = await seedRecurring();
    expect(await advanceDueRecurringEvent((await load(seeded.id))!)).toBe("advanced");

    // Fill the new occurrence to the recruitment threshold (max 10, default
    // threshold 3): the seventh join leaves three spots and must enqueue the
    // nudge — a stale fewSpotsLeftNotified from the previous occurrence would
    // silently suppress it for the rest of the series.
    for (let i = 0; i < 7; i++) {
      const current = (await load(seeded.id))!;
      const result = await applyRosterChange({
        eventId: current.id,
        origin: "http://localhost",
        session: null,
        body: { name: `Player ${i}` },
        event: current,
      });
      expect(result.status).toBe(200);
    }

    const jobs = await prisma.notificationJob.findMany({
      where: { eventId: seeded.id, type: "few_spots_left" },
    });
    expect(jobs).toHaveLength(1);
  });

  it("seeds the new occurrence from the Event default payer", async () => {
    const { event: seeded, game } = await seedRecurring();
    const ana = await prisma.eventPlayer.create({
      data: { eventId: seeded.id, name: "Ana" },
    });
    await prisma.event.update({
      where: { id: seeded.id },
      data: { defaultPayerEventPlayerId: ana.id },
    });
    const event = (await load(seeded.id))!;

    expect(await advanceDueRecurringEvent(event)).toBe("advanced");

    const fresh = await prisma.event.findUniqueOrThrow({ where: { id: seeded.id } });
    const newGame = await prisma.game.findUniqueOrThrow({ where: { id: fresh.currentGameId! } });
    expect(newGame.id).not.toBe(game.id);
    expect(newGame.payerEventPlayerId).toBe(ana.id);
    expect(newGame.payerExternalName).toBeNull();
  });

  it("carries an external Event default with the previous occurrence's paymentMode", async () => {
    const { event: seeded, game } = await seedRecurring();
    await prisma.game.update({
      where: { id: game.id },
      data: { paymentMode: "untracked" },
    });
    await prisma.event.update({
      where: { id: seeded.id },
      data: { defaultPayerExternalName: "Venue staff" },
    });
    const event = (await load(seeded.id))!;

    expect(await advanceDueRecurringEvent(event)).toBe("advanced");

    const fresh = await prisma.event.findUniqueOrThrow({ where: { id: seeded.id } });
    const newGame = await prisma.game.findUniqueOrThrow({ where: { id: fresh.currentGameId! } });
    expect(newGame.payerExternalName).toBe("Venue staff");
    expect(newGame.payerEventPlayerId).toBeNull();
    expect(newGame.paymentMode).toBe("untracked");
  });

  it("returns not-due for a future occurrence and leaves state untouched", async () => {
    const { event: seeded, game } = await seedRecurring({ due: false });
    const event = (await load(seeded.id))!;

    expect(await advanceDueRecurringEvent(event)).toBe("not-due");

    const fresh = await prisma.event.findUnique({ where: { id: seeded.id } });
    expect(fresh!.dateTime.getTime()).toBe(seeded.dateTime.getTime());
    expect(fresh!.currentGameId).toBe(game.id);
    expect(await prisma.gameHistory.count({ where: { eventId: seeded.id } })).toBe(0);
  });

  it("never advances an archived occurrence", async () => {
    const { event: seeded } = await seedRecurring({ archived: true });
    const event = (await load(seeded.id))!;

    expect(await advanceDueRecurringEvent(event)).toBe("not-due");
    const fresh = await prisma.event.findUnique({ where: { id: seeded.id } });
    expect(fresh!.dateTime.getTime()).toBe(seeded.dateTime.getTime());
  });

  it("returns not-due when the recurrence rule is missing", async () => {
    const { event: seeded } = await seedRecurring();
    await prisma.event.update({
      where: { id: seeded.id },
      data: { recurrenceRule: null },
    });
    const event = (await load(seeded.id))!;

    expect(await advanceDueRecurringEvent(event)).toBe("not-due");
    expect(await prisma.gameHistory.count({ where: { eventId: seeded.id } })).toBe(0);
  });

  it("concurrent callers advance exactly once (CAS)", async () => {
    const { event: seeded } = await seedRecurring();
    // Both callers hold the same pre-advance snapshot — the CAS must let
    // exactly one through even though both see the occurrence as due.
    const snapshot = (await load(seeded.id))!;
    const [a, b] = await Promise.all([
      advanceDueRecurringEvent(snapshot),
      advanceDueRecurringEvent(snapshot),
    ]);

    expect([a, b].sort()).toEqual(["advanced", "concurrent"]);
    expect(await prisma.gameHistory.count({ where: { eventId: seeded.id } })).toBe(1);
    expect(await prisma.game.count({ where: { eventId: seeded.id } })).toBe(2);
  });
});

describe("advanceDueRecurringEvent — lazy phase persist", () => {
  it("persists a stale Game forward from the occurrence clock", async () => {
    const live = await seedRecurring({ due: false });
    const liveAt = new Date(Date.now() - 10 * 60_000);
    await prisma.event.update({ where: { id: live.event.id }, data: { dateTime: liveAt } });
    await prisma.game.update({ where: { id: live.game.id }, data: { dateTime: liveAt } });
    expect(await advanceDueRecurringEvent((await load(live.event.id))!)).toBe("not-due");
    expect((await prisma.game.findUniqueOrThrow({ where: { id: live.game.id } })).status).toBe("in_progress");

    const past = await seedRecurring();
    await prisma.event.update({ where: { id: past.event.id }, data: { isRecurring: false } });
    expect(await advanceDueRecurringEvent((await load(past.event.id))!)).toBe("not-due");
    expect((await prisma.game.findUniqueOrThrow({ where: { id: past.game.id } })).status).toBe("played");
  });
});

describe("persistGamePhase guards", () => {
  it("leaves cancelled alone and never rewinds played", async () => {
    const { game } = await seedRecurring();
    await prisma.game.update({ where: { id: game.id }, data: { status: "cancelled" } });
    await persistGamePhase(game.id, "cancelled", "played");
    expect((await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe("cancelled");
    await prisma.game.update({ where: { id: game.id }, data: { status: "played" } });
    await persistGamePhase(game.id, "played", "in_progress");
    expect((await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe("played");
  });
});

describe("advanceDueRecurringEvent — atomic occurrence advance (#1759)", () => {
  const TRIGGER = "test_fail_game_insert_1759";

  afterEach(async () => {
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${TRIGGER}`);
  });

  it("rolls back the claim when game.create throws, so a retry advances", async () => {
    const { event: seeded, game } = await seedRecurring();
    // A live occurrence, so syncCurrentGamePhase leaves the Game alone and the
    // only status write under test is the advance's "played".
    const startedAt = new Date(Date.now() - 10 * 60_000);
    await prisma.event.update({
      where: { id: seeded.id },
      data: { dateTime: startedAt, nextResetAt: new Date(Date.now() - 5 * 60_000) },
    });
    await prisma.game.update({
      where: { id: game.id },
      data: { dateTime: startedAt, status: "in_progress" },
    });
    const before = (await load(seeded.id))!;
    const resetBefore = before.nextResetAt!.getTime();

    // A real DB-level failure at game.create, not a mocked client.
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER ${TRIGGER} BEFORE INSERT ON Game BEGIN SELECT RAISE(ABORT, 'injected game.create failure'); END;`,
    );

    // The adapter relabels a trigger's RAISE, so match the failing call.
    await expect(advanceDueRecurringEvent(before)).rejects.toThrow(/game\.create/);

    const afterFailure = await prisma.event.findUniqueOrThrow({ where: { id: seeded.id } });
    expect(afterFailure.nextResetAt!.getTime()).toBe(resetBefore);
    expect(afterFailure.currentGameId).toBe(game.id);
    expect((await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe(
      "in_progress",
    );
    // Webhooks fire only after commit, never from a rolled-back advance.
    expect(fireWebhooks).not.toHaveBeenCalledWith(seeded.id, "game_reset", expect.anything());

    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${TRIGGER}`);

    const retry = (await load(seeded.id))!;
    expect(await advanceDueRecurringEvent(retry)).toBe("advanced");
  });
});

describe("POST /api/cron/advance-recurring", () => {
  function ctx(secret?: string) {
    return {
      request: new Request("http://localhost/api/cron/advance-recurring", {
        method: "POST",
        headers: secret ? { authorization: `Bearer ${secret}` } : {},
      }),
    } as any;
  }

  it("rejects 401 when CRON_SECRET is unset (fail-closed)", async () => {
    const res = await cronAdvance(ctx());
    expect(res.status).toBe(401);
  });

  it("rejects 401 on wrong secret", async () => {
    vi.stubEnv("CRON_SECRET", "secret123");
    try {
      const res = await cronAdvance(ctx("wrong"));
      expect(res.status).toBe(401);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("advances due recurring events and skips future and archived ones", async () => {
    vi.stubEnv("CRON_SECRET", "secret123");
    try {
      const due = await seedRecurring();
      const future = await seedRecurring({ due: false });
      const archived = await seedRecurring({ archived: true });

      const res = await cronAdvance(ctx("secret123"));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.advanced).toBe(1);

      const dueFresh = await prisma.event.findUnique({ where: { id: due.event.id } });
      expect(dueFresh!.dateTime.getTime()).toBeGreaterThan(Date.now());
      const futureFresh = await prisma.event.findUnique({ where: { id: future.event.id } });
      expect(futureFresh!.dateTime.getTime()).toBe(future.event.dateTime.getTime());
      const archivedFresh = await prisma.event.findUnique({ where: { id: archived.event.id } });
      expect(archivedFresh!.dateTime.getTime()).toBe(archived.event.dateTime.getTime());
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("advanceDueRecurringEvent — month-end anchor (#1788)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("clamps February but keeps the 31st for March", async () => {
    vi.setSystemTime(new Date("2026-02-01T00:00:00Z"));
    const user = await prisma.user.create({
      data: {
        id: uid("user"),
        name: "Month End",
        email: `${uid("mail")}@test.com`,
        emailVerified: true,
      },
    });
    // Legacy rule without anchorDay, as every row created before #1788.
    const seeded = await prisma.event.create({
      data: {
        id: uid("evt"),
        title: "Monthly Game",
        location: "Field",
        dateTime: new Date("2026-01-31T19:00:00Z"),
        timezone: "UTC",
        maxPlayers: 10,
        ownerId: user.id,
        durationMinutes: 60,
        isRecurring: true,
        recurrenceRule: JSON.stringify({ freq: "monthly", interval: 1 }),
        nextResetAt: new Date("2026-01-31T20:00:00Z"),
      },
    });
    const game = await prisma.game.create({
      data: { eventId: seeded.id, dateTime: seeded.dateTime, status: "upcoming" },
    });
    await prisma.event.update({
      where: { id: seeded.id },
      data: { currentGameId: game.id },
    });

    const first = (await load(seeded.id))!;
    expect(await advanceDueRecurringEvent(first)).toBe("advanced");
    const february = (await load(seeded.id))!;
    expect(february.dateTime.toISOString().slice(0, 10)).toBe("2026-02-28");
    expect(JSON.parse(february.recurrenceRule!).anchorDay).toBe(31);

    vi.setSystemTime(new Date("2026-02-28T21:00:00Z"));
    await prisma.event.update({
      where: { id: seeded.id },
      data: { nextResetAt: new Date("2026-02-28T20:00:00Z") },
    });
    const second = (await load(seeded.id))!;
    expect(await advanceDueRecurringEvent(second)).toBe("advanced");
    const march = (await load(seeded.id))!;
    expect(march.dateTime.toISOString().slice(0, 10)).toBe("2026-03-31");
  });
});
