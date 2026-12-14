/**
 * ADR 0018 — auto-confirm must never rewrite a player's own answer.
 *
 * Enabling auto-confirm arms a T-48h tick that computes a streak from *past*
 * games and then upserts `status: "yes"` on the current game. The upsert had no
 * guard on an existing answer, so a regular who had already answered "no" was
 * flipped to "yes" while keeping their own `respondedAt` — the roster read as an
 * explicit yes — and the RSVP ping was skipped for exactly that player, so they
 * were never told. The organizer then stopped recruiting for a game that player
 * had declined.
 *
 * The ADR asks for auto-confirmations to be distinguishable, so an auto row
 * carries no responder. The assertions observe the row and the push transport:
 * the row's status and responder, and whether the ping was sent.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";

const mockSendPushToUser = vi.fn().mockResolvedValue(undefined);

vi.mock("~/lib/push.server", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    sendPushToUser: (...args: unknown[]) => mockSendPushToUser(...args),
    cleanupStalePushTokens: vi.fn().mockResolvedValue({ appTokens: 0, webSubs: 0 }),
  };
});

vi.mock("~/lib/email.server", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    sendReminder: vi.fn().mockResolvedValue(undefined),
    sendPaymentReminder: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("~/lib/logger.server", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { POST } from "~/pages/api/cron/reminders";

const SECRET = "test-cron-secret";
const HOUR = 3600_000;
const WEEK = 7 * 24 * HOUR;

function cronCtx() {
  return {
    request: new Request("http://localhost/api/cron/reminders", {
      method: "POST",
      headers: { authorization: `Bearer ${SECRET}` },
    }),
    params: {},
  } as never;
}

async function seedUser(id: string) {
  return prisma.user.create({
    data: { id, name: id, email: `${id}@test.com`, emailVerified: true },
  });
}

/**
 * A recurring event inside the T-48h ping window whose roster holds one regular
 * who played the last two games — enough for a threshold of 2.
 */
async function seedEventWithRegular() {
  const owner = await seedUser("owner-ac");
  const regular = await seedUser("regular-ac");
  const event = await prisma.event.create({
    data: {
      id: "e-auto-confirm",
      title: "Regulars Game",
      location: "Pitch",
      dateTime: new Date(Date.now() + 48 * HOUR),
      maxPlayers: 10,
      ownerId: owner.id,
      isRecurring: true,
      autoConfirmEnabled: true,
      autoConfirmThreshold: 2,
    },
  });
  const game = await prisma.game.create({ data: { eventId: event.id, dateTime: event.dateTime } });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });

  const ep = await prisma.eventPlayer.create({
    data: { eventId: event.id, name: "Regular", userId: regular.id },
  });
  // Legacy roster row — this is what getRsvpRecipients reads.
  await prisma.player.create({ data: { eventId: event.id, name: "Regular", userId: regular.id } });

  for (let i = 0; i < 2; i++) {
    const past = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() - (i + 1) * WEEK), status: "played" },
    });
    await prisma.gameParticipant.create({
      data: { gameId: past.id, eventPlayerId: ep.id, order: 0 },
    });
  }

  return { owner, regular, event, game, ep };
}

/** The RSVP ping the cron fans out at T-48h. */
function rsvpPingsFor(userId: string) {
  return mockSendPushToUser.mock.calls.filter(
    (call) => call[0] === userId && String(call[3]).includes("action=rsvp"),
  );
}

beforeEach(async () => {
  process.env.CRON_SECRET = SECRET;
  mockSendPushToUser.mockClear();
  await prisma.rsvp.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.notificationJob.deleteMany().catch(() => undefined);
  await prisma.inAppNotification.deleteMany().catch(() => undefined);
  await prisma.eventFollow.deleteMany();
  await prisma.player.deleteMany();
  await prisma.reminderLog.deleteMany();
  await prisma.scheduledJob.deleteMany();
  await prisma.notificationPreferences.deleteMany();
  await prisma.game.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

afterEach(() => {
  delete process.env.CRON_SECRET;
});

describe("ADR 0018 auto-confirm — an existing answer wins", () => {
  it("leaves a regular's explicit decline untouched instead of rewriting it to yes", async () => {
    const { regular, game, ep } = await seedEventWithRegular();
    const answeredAt = new Date(Date.now() - HOUR);
    await prisma.rsvp.create({
      data: {
        eventPlayerId: ep.id,
        gameId: game.id,
        status: "no",
        respondedAt: answeredAt,
        respondedByUserId: regular.id,
      },
    });

    const res = await POST(cronCtx());
    expect(res.status).toBe(200);

    const row = await prisma.rsvp.findUnique({
      where: { eventPlayerId_gameId: { eventPlayerId: ep.id, gameId: game.id } },
    });
    expect(row?.status).toBe("no");
    expect(row?.respondedAt?.toISOString()).toBe(answeredAt.toISOString());
    expect(row?.respondedByUserId).toBe(regular.id);
    // A decline already suppresses the T-48h ping (getPingSuppressedUserIds),
    // so the player keeps their answer and their quiet.
    expect(rsvpPingsFor(regular.id)).toHaveLength(0);
  });

  it("leaves an explicit yes and its responder attribution intact", async () => {
    const { regular, game, ep } = await seedEventWithRegular();
    const answeredAt = new Date(Date.now() - HOUR);
    await prisma.rsvp.create({
      data: {
        eventPlayerId: ep.id,
        gameId: game.id,
        status: "yes",
        respondedAt: answeredAt,
        respondedByUserId: regular.id,
      },
    });

    await POST(cronCtx());

    const row = await prisma.rsvp.findUnique({
      where: { eventPlayerId_gameId: { eventPlayerId: ep.id, gameId: game.id } },
    });
    expect(row?.status).toBe("yes");
    expect(row?.respondedAt?.toISOString()).toBe(answeredAt.toISOString());
    expect(row?.respondedByUserId).toBe(regular.id);
  });

  it("auto-confirms a regular who has not answered, carrying no responder", async () => {
    const { regular, game, ep } = await seedEventWithRegular();

    const res = await POST(cronCtx());
    expect(res.status).toBe(200);

    const row = await prisma.rsvp.findUnique({
      where: { eventPlayerId_gameId: { eventPlayerId: ep.id, gameId: game.id } },
    });
    expect(row?.status).toBe("yes");
    // ADR 0018: an auto confirmation is distinguishable from an explicit yes.
    expect(row?.respondedAt).toBeNull();
    expect(row?.respondedByUserId).toBeNull();
    // The auto-confirmed regular is not nudged again.
    expect(rsvpPingsFor(regular.id)).toHaveLength(0);
  });
});
