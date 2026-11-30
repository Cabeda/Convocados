/**
 * The chain behind "set who collects for the COMING game, and when it ends the reminder to pay carries the right
 * person and link": payer set before kickoff → game ends → each debtor's push → the occurrence's post-game job
 * runs the same escalation at once instead of waiting for the five-minute maintenance tick.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";

const mockSendPush = vi.fn().mockResolvedValue(undefined);
vi.mock("~/lib/push.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/push.server")>();
  return {
    ...actual,
    sendPushToUser: (...args: unknown[]) => mockSendPush(...args),
    sendPushToEvent: vi.fn().mockResolvedValue(undefined),
  };
});
vi.mock("~/lib/logger.server", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock("~/lib/webhook.server", () => ({ fireWebhooks: vi.fn().mockResolvedValue(undefined) }));
const mockWantsPush = vi.fn().mockReturnValue(true);
vi.mock("~/lib/notificationPrefs.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/notificationPrefs.server")>();
  return {
    ...actual,
    getNotificationPrefs: vi.fn().mockResolvedValue({ pushEnabled: true, paymentReminderPush: true }),
    wantsPaymentReminderPush: (...a: unknown[]) => mockWantsPush(...a),
  };
});

import { processPaymentEscalation } from "~/lib/paymentNudgeEscalation.server";
import { processJob } from "~/lib/scheduler.server";
import { setPaymentConfig } from "~/lib/settlement.server";

const rid = () => Math.random().toString(36).slice(2, 8);

async function seedUser(name: string) {
  return prisma.user.create({ data: { id: `u-${rid()}`, name, email: `${rid()}@t.com`, emailVerified: true } });
}

/** An event whose game ended `hoursAgo` hours ago, with a current Game and a €50 cost. */
async function seedEndedEvent(hoursAgo = 0.01) {
  const owner = await seedUser("Owner");
  const durationMinutes = 90;
  const end = new Date(Date.now() - hoursAgo * 3_600_000);
  const dateTime = new Date(end.getTime() - durationMinutes * 60_000);
  const event = await prisma.event.create({
    data: { id: `e-${rid()}`, title: "Thursday", location: "Pitch", dateTime, durationMinutes, maxPlayers: 10, ownerId: owner.id },
  });
  const game = await prisma.game.create({ data: { eventId: event.id, dateTime, status: "upcoming", paymentMode: "tracked" } });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
  await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 50, currency: "EUR" } });
  return { event, game, owner };
}

async function seedRosterPlayer(eventId: string, gameId: string, name: string, userId: string | null, order: number) {
  const player = await prisma.eventPlayer.create({ data: { eventId, name, userId } });
  await prisma.gameParticipant.create({ data: { gameId, eventPlayerId: player.id, order } });
  return player;
}

async function owe(gameId: string, playerId: string, name: string, amount = 5, status = "pending") {
  // Setting a payer already rolls the lineup into GamePayment rows; either way the debtor ends up owing `amount`.
  return prisma.gamePayment.upsert({
    where: { gameId_eventPlayerId: { gameId, eventPlayerId: playerId } },
    create: { gameId, eventPlayerId: playerId, playerName: name, amount, status },
    update: { amount, status },
  });
}

beforeEach(async () => {
  mockSendPush.mockClear();
  mockWantsPush.mockReturnValue(true);
  await prisma.notificationJob.deleteMany();
  await prisma.scheduledJob.deleteMany();
  await prisma.reminderLog.deleteMany();
  await prisma.paymentNudgeStage.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.event.updateMany({ data: { currentGameId: null } });
  await prisma.game.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("stage 1 names who to pay", () => {
  it("a payer set before the game is named in each debtor's push, with the pay link", async () => {
    const { event, game } = await seedEndedEvent();
    const josieUser = await seedUser("Josie");
    const debtorUser = await seedUser("Debtor");
    const josie = await seedRosterPlayer(event.id, game.id, "Josie", josieUser.id, 0);
    const debtor = await seedRosterPlayer(event.id, game.id, "Debtor", debtorUser.id, 1);
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: josie.id });
    await owe(game.id, debtor.id, "Debtor");

    const result = await processPaymentEscalation();

    expect(result.stage1Sent).toEqual([`${debtorUser.id}:${event.id}`]);
    expect(mockSendPush).toHaveBeenCalledTimes(1);
    const [to, title, body, url, , i18n] = mockSendPush.mock.calls[0];
    expect(to).toBe(debtorUser.id);
    expect(title).toBe("Thursday");
    expect(body).toBe("💸 You owe 5.00€ to Josie — tap to pay");
    expect(url).toBe(`/events/${event.id}?action=pay`);
    expect(i18n).toEqual({ key: "payNudgeStage1Payer", params: { amount: "5.00€", payer: "Josie" } });
  });

  it("names an external payer typed by the organizer", async () => {
    const { event, game } = await seedEndedEvent();
    const debtorUser = await seedUser("Debtor");
    const debtor = await seedRosterPlayer(event.id, game.id, "Debtor", debtorUser.id, 0);
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerExternalName: "The pitch owner" });
    await owe(game.id, debtor.id, "Debtor");

    await processPaymentEscalation();

    expect(mockSendPush.mock.calls[0][2]).toBe("💸 You owe 5.00€ to The pitch owner — tap to pay");
  });

  it("keeps today's text when nobody is collecting", async () => {
    const { event, game } = await seedEndedEvent();
    const debtorUser = await seedUser("Debtor");
    const debtor = await seedRosterPlayer(event.id, game.id, "Debtor", debtorUser.id, 0);
    await owe(game.id, debtor.id, "Debtor");

    await processPaymentEscalation();

    const [, , body, url, , i18n] = mockSendPush.mock.calls[0];
    expect(body).toBe("💸 You owe 5.00€ — tap to pay");
    expect(url).toBe(`/events/${event.id}?action=pay`);
    expect(i18n).toEqual({ key: "payNudgeStage1", params: { amount: "5.00€" } });
  });

  it("does not name a payer who stood down (the role is vacant)", async () => {
    const { event, game } = await seedEndedEvent();
    const josieUser = await seedUser("Josie");
    const debtorUser = await seedUser("Debtor");
    const josie = await seedRosterPlayer(event.id, game.id, "Josie", josieUser.id, 0);
    const debtor = await seedRosterPlayer(event.id, game.id, "Debtor", debtorUser.id, 1);
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: josie.id });
    await prisma.game.update({ where: { id: game.id }, data: { payerStoodDownAt: new Date() } });
    await owe(game.id, debtor.id, "Debtor");

    await processPaymentEscalation();

    expect(mockSendPush.mock.calls[0][2]).toBe("💸 You owe 5.00€ — tap to pay");
  });

  it("names the payer whether or not they have shared how to pay (the page says the rest)", async () => {
    const { event, game } = await seedEndedEvent();
    const josieUser = await seedUser("Josie"); // no payment details, no consent
    const debtorUser = await seedUser("Debtor");
    const josie = await seedRosterPlayer(event.id, game.id, "Josie", josieUser.id, 0);
    const debtor = await seedRosterPlayer(event.id, game.id, "Debtor", debtorUser.id, 1);
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: josie.id });
    await owe(game.id, debtor.id, "Debtor");

    await processPaymentEscalation();

    expect(mockSendPush.mock.calls[0][2]).toContain("to Josie");
  });

  it("never nudges the payer for their own share (it is settled)", async () => {
    const { event, game } = await seedEndedEvent();
    const josieUser = await seedUser("Josie");
    const josie = await seedRosterPlayer(event.id, game.id, "Josie", josieUser.id, 0);
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: josie.id });

    const result = await processPaymentEscalation();

    expect(result.stage1Sent).toEqual([]);
    expect(mockSendPush).not.toHaveBeenCalled();
  });

  it("stage 2 names the payer too", async () => {
    const { event, game } = await seedEndedEvent(50);
    const josieUser = await seedUser("Josie");
    const debtorUser = await seedUser("Debtor");
    const josie = await seedRosterPlayer(event.id, game.id, "Josie", josieUser.id, 0);
    const debtor = await seedRosterPlayer(event.id, game.id, "Debtor", debtorUser.id, 1);
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: josie.id });
    await owe(game.id, debtor.id, "Debtor");
    await prisma.paymentNudgeStage.create({ data: { eventId: event.id, userId: debtorUser.id, stage: 1 } });

    await processPaymentEscalation();

    expect(mockSendPush.mock.calls[0][2]).toBe("⏰ Still pending — 5.00€ to Josie for Thursday");
    expect(mockSendPush.mock.calls[0][5]).toEqual({
      key: "payNudgeStage2Payer", params: { amount: "5.00€", payer: "Josie", title: "Thursday" },
    });
  });

  it("respects the debtor's push preference but still advances the stage", async () => {
    const { event, game } = await seedEndedEvent();
    const debtorUser = await seedUser("Debtor");
    const debtor = await seedRosterPlayer(event.id, game.id, "Debtor", debtorUser.id, 0);
    await owe(game.id, debtor.id, "Debtor");
    mockWantsPush.mockReturnValue(false);

    await processPaymentEscalation();

    expect(mockSendPush).not.toHaveBeenCalled();
    const tracker = await prisma.paymentNudgeStage.findFirstOrThrow({ where: { eventId: event.id } });
    expect(tracker.stage).toBe(1);
  });
});

describe("idempotent between the cron and the post-game job", () => {
  it("two passes send one push", async () => {
    const { event, game } = await seedEndedEvent();
    const debtorUser = await seedUser("Debtor");
    const debtor = await seedRosterPlayer(event.id, game.id, "Debtor", debtorUser.id, 0);
    await owe(game.id, debtor.id, "Debtor");

    await processPaymentEscalation({ eventId: event.id });
    await processPaymentEscalation();

    expect(mockSendPush).toHaveBeenCalledTimes(1);
  });

  it("two passes at the same moment still send one push", async () => {
    const { event, game } = await seedEndedEvent();
    const debtorUser = await seedUser("Debtor");
    const debtor = await seedRosterPlayer(event.id, game.id, "Debtor", debtorUser.id, 0);
    await owe(game.id, debtor.id, "Debtor");

    await Promise.all([processPaymentEscalation({ eventId: event.id }), processPaymentEscalation()]);

    expect(mockSendPush).toHaveBeenCalledTimes(1);
  });

  it("a scoped pass leaves other events alone", async () => {
    const a = await seedEndedEvent();
    const b = await seedEndedEvent();
    const ua = await seedUser("A");
    const ub = await seedUser("B");
    await owe(a.game.id, (await seedRosterPlayer(a.event.id, a.game.id, "A", ua.id, 0)).id, "A");
    await owe(b.game.id, (await seedRosterPlayer(b.event.id, b.game.id, "B", ub.id, 0)).id, "B");

    const result = await processPaymentEscalation({ eventId: a.event.id });

    expect(result.stage1Sent).toEqual([`${ua.id}:${a.event.id}`]);
  });
});

describe("the post-game job is the moment the game ends", () => {
  it("sends the debtor their nudge when the job runs, without waiting for the maintenance tick", async () => {
    const { event, game } = await seedEndedEvent();
    const josieUser = await seedUser("Josie");
    const debtorUser = await seedUser("Debtor");
    const josie = await seedRosterPlayer(event.id, game.id, "Josie", josieUser.id, 0);
    const debtor = await seedRosterPlayer(event.id, game.id, "Debtor", debtorUser.id, 1);
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: josie.id });
    await owe(game.id, debtor.id, "Debtor");
    const job = await prisma.scheduledJob.create({
      data: { eventId: event.id, type: "post_game", runAt: new Date(Date.now() - 1000), payload: "{}" },
    });

    expect(await processJob(job.id)).toBe("processed");

    expect(mockSendPush).toHaveBeenCalledTimes(1);
    expect(mockSendPush.mock.calls[0][2]).toContain("to Josie");
    // The maintenance tick that comes after finds nothing left to say.
    await processPaymentEscalation();
    expect(mockSendPush).toHaveBeenCalledTimes(1);
  });

  it("a failing escalation does not fail the post-game job (the cron will retry it)", async () => {
    const { event, game } = await seedEndedEvent();
    const debtorUser = await seedUser("Debtor");
    const debtor = await seedRosterPlayer(event.id, game.id, "Debtor", debtorUser.id, 0);
    await owe(game.id, debtor.id, "Debtor");
    mockSendPush.mockRejectedValueOnce(new Error("push down"));
    const job = await prisma.scheduledJob.create({
      data: { eventId: event.id, type: "post_game", runAt: new Date(Date.now() - 1000), payload: "{}" },
    });

    expect(await processJob(job.id)).toBe("processed");
  });
});

describe("payer_assigned for the coming game", () => {
  it("tells the newly assigned payer before kickoff, when someone else set it", async () => {
    const { event, game } = await seedEndedEvent(-48); // kicks off in two days
    await prisma.game.update({ where: { id: game.id }, data: { status: "upcoming" } });
    const josieUser = await seedUser("Josie");
    const actor = await seedUser("Organizer");
    const josie = await seedRosterPlayer(event.id, game.id, "Josie", josieUser.id, 0);

    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: josie.id }, { actorUserId: actor.id });

    const job = await prisma.notificationJob.findFirstOrThrow({ where: { eventId: event.id, type: "payer_assigned" } });
    expect(JSON.parse(job.payload).recipientUserIds).toEqual([josieUser.id]);
  });

  it("does not tell people they claimed it themselves", async () => {
    const { event, game } = await seedEndedEvent(-48);
    const josieUser = await seedUser("Josie");
    const josie = await seedRosterPlayer(event.id, game.id, "Josie", josieUser.id, 0);

    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: josie.id }, { actorUserId: josieUser.id });

    expect(await prisma.notificationJob.count({ where: { eventId: event.id, type: "payer_assigned" } })).toBe(0);
  });
});
