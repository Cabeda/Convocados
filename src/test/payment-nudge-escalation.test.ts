import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";

const mockSendPush = vi.fn().mockResolvedValue(undefined);
vi.mock("~/lib/push.server", () => ({ sendPushToUser: (...args: unknown[]) => mockSendPush(...args) }));

const mockFireWebhooks = vi.fn().mockResolvedValue(undefined);
vi.mock("~/lib/webhook.server", () => ({
  fireWebhooks: (...args: unknown[]) => mockFireWebhooks(...args),
}));

vi.mock("~/lib/logger.server", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const mockGetPrefs = vi.fn().mockResolvedValue({ pushEnabled: true, paymentReminderPush: true });
const mockWantsReminder = vi.fn().mockReturnValue(true);
vi.mock("~/lib/notificationPrefs.server", () => ({
  getNotificationPrefs: (...args: unknown[]) => mockGetPrefs(...args),
  wantsPaymentReminderPush: (...args: unknown[]) => mockWantsReminder(...args),
}));

import { processPaymentEscalation } from "~/lib/paymentNudgeEscalation.server";
import { getPlayersWithPendingPayments } from "~/lib/paymentReminders.server";

function uid() { return `u-${Math.random().toString(36).slice(2, 8)}`; }
function eid() { return `e-${Math.random().toString(36).slice(2, 8)}`; }

async function seedUser(overrides: Record<string, unknown> = {}) {
  return prisma.user.create({
    data: { id: uid(), name: "Player", email: `${uid()}@t.com`, emailVerified: true, ...overrides },
  });
}

/** Create an event that ended `hoursAgo` hours in the past */
async function seedPastEvent(ownerId: string | null, hoursAgo: number) {
  const durationMinutes = 90;
  // gameEnd = dateTime + durationMinutes. We want gameEnd to be `hoursAgo` in the past.
  const gameEnd = new Date(Date.now() - hoursAgo * 60 * 60 * 1000);
  const dateTime = new Date(gameEnd.getTime() - durationMinutes * 60_000);
  return prisma.event.create({
    data: { id: eid(), title: "Past Game", location: "Pitch", dateTime, durationMinutes, maxPlayers: 10, ownerId },
  });
}

/**
 * Occurrence Game + EventPlayer + GamePayment (ADR 0016 debt source).
 * Returns the GamePayment row.
 */
async function seedOwedPayment(
  eventId: string,
  name: string,
  amount: number,
  status: string,
  userId: string | null,
) {
  const event = await prisma.event.findUniqueOrThrow({ where: { id: eventId } });
  let game = await prisma.game.findFirst({ where: { eventId } });
  if (!game) {
    game = await prisma.game.create({
      data: { eventId, dateTime: event.dateTime, status: "played" },
    });
    await prisma.event.update({ where: { id: eventId }, data: { currentGameId: game.id } });
  }
  const eventPlayer = await prisma.eventPlayer.upsert({
    where: { eventId_name: { eventId, name } },
    create: { eventId, name, userId },
    update: userId ? { userId } : {},
  });
  return prisma.gamePayment.upsert({
    where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: eventPlayer.id } },
    create: { gameId: game.id, eventPlayerId: eventPlayer.id, playerName: name, amount, status },
    update: { amount, status },
  });
}

beforeEach(async () => {
  mockSendPush.mockClear();
  mockFireWebhooks.mockClear();
  mockWantsReminder.mockReturnValue(true);
  await prisma.paymentNudgeStage.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.game.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.playerPayment.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("processPaymentEscalation", () => {
  it("returns empty result when no pending payments exist", async () => {
    const result = await processPaymentEscalation();
    expect(result.stage1Sent).toHaveLength(0);
    expect(result.stage2Sent).toHaveLength(0);
    expect(result.stage3Sent).toHaveLength(0);
    expect(result.organizerAlerts).toHaveLength(0);
  });

  it("sends stage 1 nudge immediately after game ends", async () => {
    const owner = await seedUser({ name: "Owner" });
    const debtor = await seedUser({ name: "Debtor" });
    const event = await seedPastEvent(owner.id, 1); // ended 1h ago
    await seedOwedPayment(event.id, "Debtor", 5, "pending", debtor.id);

    const result = await processPaymentEscalation();

    expect(result.stage1Sent).toHaveLength(1);
    expect(mockSendPush).toHaveBeenCalledWith(
      debtor.id,
      "Past Game",
      expect.stringContaining("5.00€"),
      expect.stringContaining("action=pay"),
      undefined,
      expect.objectContaining({ key: "payNudgeStage1" }),
    );
  });

  it("fires one payment_nudge webhook per event stage, not one per debtor", async () => {
    const owner = await seedUser({ name: "Owner" });
    const event = await seedPastEvent(owner.id, 1);
    const debtors = await Promise.all(
      Array.from({ length: 9 }, (_, i) => seedUser({ name: `Debtor ${i}` })),
    );
    for (let i = 0; i < debtors.length; i++) {
      await seedOwedPayment(event.id, `Debtor ${i}`, 5, "pending", debtors[i].id);
    }

    const result = await processPaymentEscalation();

    expect(result.stage1Sent).toHaveLength(9);
    expect(mockSendPush).toHaveBeenCalledTimes(9);
    const nudges = mockFireWebhooks.mock.calls.filter((call) => call[1] === "payment_nudge");
    expect(nudges).toHaveLength(1);
    expect(nudges[0][2]).toMatchObject({ stage: 1, amountCents: 4500, currency: "EUR" });
    expect(nudges[0][2]).not.toHaveProperty("playerName");
  });

  it("lists all nudged debtors once when showDebtorNames is enabled", async () => {
    const owner = await seedUser({ name: "Owner" });
    const debtorA = await seedUser({ name: "Debtor A" });
    const debtorB = await seedUser({ name: "Debtor B" });
    const event = await seedPastEvent(owner.id, 1);
    await prisma.event.update({ where: { id: event.id }, data: { showDebtorNames: true } });
    await seedOwedPayment(event.id, "Debtor A", 5, "pending", debtorA.id);
    await seedOwedPayment(event.id, "Debtor B", 5, "pending", debtorB.id);

    await processPaymentEscalation();

    const nudges = mockFireWebhooks.mock.calls.filter((call) => call[1] === "payment_nudge");
    expect(nudges).toHaveLength(1);
    expect(nudges[0][2]).toMatchObject({ amountCents: 1000, playerNames: ["Debtor A", "Debtor B"] });
    expect(nudges[0][2]).not.toHaveProperty("playerName");
  });

  it("flushes already-nudged debtors' webhook when a later debtor errors", async () => {
    const owner = await seedUser({ name: "Owner" });
    const debtorA = await seedUser({ name: "Debtor A" });
    const debtorB = await seedUser({ name: "Debtor B" });
    const event = await seedPastEvent(owner.id, 1);
    await seedOwedPayment(event.id, "Debtor A", 5, "pending", debtorA.id);
    await seedOwedPayment(event.id, "Debtor B", 5, "pending", debtorB.id);
    mockSendPush.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("push failed"));

    await expect(processPaymentEscalation()).rejects.toThrow("push failed");

    const nudges = mockFireWebhooks.mock.calls.filter((call) => call[1] === "payment_nudge");
    expect(nudges).toHaveLength(1);
    expect(nudges[0][2]).toMatchObject({ stage: 1, amountCents: 500 });
  });

  it("batches only genuine pending debtors when another has self-reported", async () => {
    const owner = await seedUser({ name: "Owner" });
    const pendingDebtor = await seedUser({ name: "Pending" });
    const sentDebtor = await seedUser({ name: "Sent" });
    const event = await seedPastEvent(owner.id, 1);
    await prisma.event.update({ where: { id: event.id }, data: { showDebtorNames: true } });
    await seedOwedPayment(event.id, "Pending", 5, "pending", pendingDebtor.id);
    await seedOwedPayment(event.id, "Sent", 5, "sent", sentDebtor.id);

    await processPaymentEscalation();

    const nudges = mockFireWebhooks.mock.calls.filter((call) => call[1] === "payment_nudge");
    expect(nudges).toHaveLength(1);
    expect(nudges[0][2]).toMatchObject({ amountCents: 500, playerName: "Pending" });
    expect(JSON.stringify(nudges[0][2])).not.toContain("Sent");
  });

  it("groups mixed stages into one webhook per stage", async () => {
    const owner = await seedUser({ name: "Owner" });
    const stage1Debtor = await seedUser({ name: "Stage1" });
    const stage2Debtor = await seedUser({ name: "Stage2" });
    const event = await seedPastEvent(owner.id, 50);
    await seedOwedPayment(event.id, "Stage1", 5, "pending", stage1Debtor.id);
    await seedOwedPayment(event.id, "Stage2", 5, "pending", stage2Debtor.id);
    await prisma.paymentNudgeStage.create({
      data: { eventId: event.id, userId: stage2Debtor.id, stage: 1, lastSentAt: new Date(Date.now() - 49 * 3600_000) },
    });

    await processPaymentEscalation();

    const nudges = mockFireWebhooks.mock.calls.filter((call) => call[1] === "payment_nudge");
    expect(nudges.map((call) => call[2].stage).sort()).toEqual([1, 2]);
  });

  it("sends stage 2 follow-up after 48h", async () => {
    const owner = await seedUser({ name: "Owner" });
    const debtor = await seedUser({ name: "Debtor" });
    const event = await seedPastEvent(owner.id, 50); // ended 50h ago
    await seedOwedPayment(event.id, "Debtor", 5, "pending", debtor.id);
    // Already at stage 1
    await prisma.paymentNudgeStage.create({
      data: { eventId: event.id, userId: debtor.id, stage: 1, lastSentAt: new Date(Date.now() - 49 * 3600_000) },
    });

    const result = await processPaymentEscalation();

    expect(result.stage2Sent).toHaveLength(1);
    expect(mockSendPush.mock.calls[0][2]).toContain("Still pending");
  });

  it("sends stage 3 social proof after 5 days", async () => {
    const owner = await seedUser({ name: "Owner" });
    const debtor = await seedUser({ name: "Debtor" });
    const event = await seedPastEvent(owner.id, 130); // ended 130h ago (>5 days)
    await seedOwedPayment(event.id, "Debtor", 5, "pending", debtor.id);
    await seedOwedPayment(event.id, "Paid1", 5, "paid", null);
    await seedOwedPayment(event.id, "Paid2", 5, "paid", null);
    await prisma.paymentNudgeStage.create({
      data: { eventId: event.id, userId: debtor.id, stage: 2 },
    });

    const result = await processPaymentEscalation();

    expect(result.stage3Sent).toHaveLength(1);
    expect(mockSendPush.mock.calls[0][2]).toContain("2/3 players have paid");
  });

  it("stage 3 does not accuse a self-reported payer", async () => {
    const owner = await seedUser({ name: "Owner" });
    const sentDebtor = await seedUser({ name: "SentDebtor" });
    const pendingDebtor = await seedUser({ name: "PendingDebtor" });
    const event = await seedPastEvent(owner.id, 130);
    await seedOwedPayment(event.id, "Paid", 5, "paid", null);
    await seedOwedPayment(event.id, "SentDebtor", 5, "sent", sentDebtor.id);
    await seedOwedPayment(event.id, "PendingDebtor", 5, "pending", pendingDebtor.id);
    await prisma.paymentNudgeStage.createMany({
      data: [
        { eventId: event.id, userId: sentDebtor.id, stage: 2 },
        { eventId: event.id, userId: pendingDebtor.id, stage: 2 },
      ],
    });

    const result = await processPaymentEscalation();

    // Only `paid` settles a row (paymentSummary's definition); `sent` is the
    // payer's courtesy signal, so the group-facing rate stays 1/3. The sent
    // payer must not be pushed as delinquent even though the tracker advances.
    expect(result.stage3Sent).toEqual(
      expect.arrayContaining([`${sentDebtor.id}:${event.id}`, `${pendingDebtor.id}:${event.id}`]),
    );
    expect(mockSendPush.mock.calls.some((call) => call[0] === sentDebtor.id)).toBe(false);
    expect(mockSendPush).toHaveBeenCalledWith(
      pendingDebtor.id,
      "Past Game",
      expect.stringContaining("1/3 players have paid. You're one of 2 who haven't."),
      expect.stringContaining("action=pay"),
      undefined,
      expect.objectContaining({ key: "payNudgeStage3" }),
    );
  });

  it("does not send a stage 1 or 2 nudge to a self-reported payment", async () => {
    const owner = await seedUser({ name: "Owner" });
    const sentDebtor = await seedUser({ name: "SentDebtor" });
    const event = await seedPastEvent(owner.id, 1);
    await seedOwedPayment(event.id, "SentDebtor", 5, "sent", sentDebtor.id);

    await processPaymentEscalation();

    expect(mockSendPush).not.toHaveBeenCalled();
    const tracker = await prisma.paymentNudgeStage.findFirst({ where: { eventId: event.id } });
    expect(tracker?.stage).toBe(1);
    // The webhook carries no status, so a subscriber could only relay the
    // accusation: no payment_nudge fact either.
    expect(mockFireWebhooks.mock.calls.filter((call) => call[1] === "payment_nudge")).toHaveLength(0);
  });

  it("still fires the organizer webhook for a self-reported-only event", async () => {
    const owner = await seedUser({ name: "Owner" });
    const sentDebtor = await seedUser({ name: "SentDebtor" });
    const event = await seedPastEvent(owner.id, 170);
    await seedOwedPayment(event.id, "SentDebtor", 5, "sent", sentDebtor.id);
    await prisma.paymentNudgeStage.create({
      data: { eventId: event.id, userId: sentDebtor.id, stage: 3 },
    });

    await processPaymentEscalation();

    const alert = mockFireWebhooks.mock.calls.find((call) => call[1] === "payment_organizer_alert");
    expect(alert).toBeDefined();
    expect(alert![2]).toMatchObject({ unpaidCount: 0, selfReportedCount: 1 });
  });

  it("sends organizer alert after 7 days and stops nudging debtor", async () => {
    const owner = await seedUser({ name: "Owner" });
    const debtor = await seedUser({ name: "Debtor" });
    const event = await seedPastEvent(owner.id, 170); // ended 170h ago (>7 days)
    await seedOwedPayment(event.id, "Debtor", 5, "pending", debtor.id);
    await prisma.paymentNudgeStage.create({
      data: { eventId: event.id, userId: debtor.id, stage: 3 },
    });

    const result = await processPaymentEscalation();

    expect(result.organizerAlerts).toHaveLength(1);
    // Organizer gets notified
    expect(mockSendPush).toHaveBeenCalledWith(
      owner.id,
      "Past Game",
      expect.stringContaining("still haven't paid"),
      expect.stringContaining("action=confirm-payment"),
    );
  });

  it("does not name a self-reported payer as unpaid in the organizer alert", async () => {
    const owner = await seedUser({ name: "Owner" });
    const sentDebtor = await seedUser({ name: "SentDebtor" });
    const event = await seedPastEvent(owner.id, 170); // ended 170h ago (>7 days)
    await seedOwedPayment(event.id, "SentDebtor", 5, "sent", sentDebtor.id);
    await prisma.paymentNudgeStage.create({
      data: { eventId: event.id, userId: sentDebtor.id, stage: 3 },
    });

    const result = await processPaymentEscalation();

    expect(result.organizerAlerts).toHaveLength(1);
    // The outstanding step is the organizer's own confirmation, so the alert
    // must ask for that instead of describing the payer as delinquent.
    const organizerPush = mockSendPush.mock.calls.find((call) => call[0] === owner.id);
    expect(organizerPush).toBeDefined();
    const body = organizerPush![2] as string;
    expect(body).not.toContain("haven't paid");
    expect(body).toContain("confirm receipt");
  });

  it("escalates opted-out players without pushing them (push pref gates delivery only)", async () => {
    mockWantsReminder.mockReturnValue(false);
    const owner = await seedUser({ name: "Owner" });
    const debtor = await seedUser({ name: "Debtor" });
    const event = await seedPastEvent(owner.id, 1);
    await seedOwedPayment(event.id, "Debtor", 5, "pending", debtor.id);

    const result = await processPaymentEscalation();

    // The stage transition is a domain fact (webhooks, organizer alert) — it
    // must not stall behind the debtor's push preferences. Only the push is
    // suppressed.
    expect(result.stage1Sent).toHaveLength(1);
    expect(mockSendPush).not.toHaveBeenCalled();
  });

  it("skips players not linked to a user account", async () => {
    const owner = await seedUser({ name: "Owner" });
    const event = await seedPastEvent(owner.id, 1);
    // EventPlayer without userId
    await seedOwedPayment(event.id, "Guest", 5, "pending", null);

    const result = await processPaymentEscalation();

    expect(result.stage1Sent).toHaveLength(0);
    expect(mockSendPush).not.toHaveBeenCalled();
  });

  it("does not re-nudge after organiser alert is set", async () => {
    const owner = await seedUser({ name: "Owner" });
    const debtor = await seedUser({ name: "Debtor" });
    const event = await seedPastEvent(owner.id, 200);
    await seedOwedPayment(event.id, "Debtor", 5, "pending", debtor.id);
    await prisma.paymentNudgeStage.create({
      data: { eventId: event.id, userId: debtor.id, stage: 3, organiserAlert: true },
    });

    const result = await processPaymentEscalation();

    expect(result.stage1Sent).toHaveLength(0);
    expect(result.stage2Sent).toHaveLength(0);
    expect(result.stage3Sent).toHaveLength(0);
    expect(result.organizerAlerts).toHaveLength(0);
    expect(mockSendPush).not.toHaveBeenCalled();
  });

  it("sends stage 1 exactly once across repeated cron ticks", async () => {
    const owner = await seedUser({ name: "Owner" });
    const debtor = await seedUser({ name: "Debtor" });
    const event = await seedPastEvent(owner.id, 1); // ended 1h ago
    await seedOwedPayment(event.id, "Debtor", 5, "pending", debtor.id);

    // Simulate 3 consecutive cron ticks: the nudge must fire on tick 1 only.
    await processPaymentEscalation();

    // Dedup state survives the tick (cleanup must not wipe active trackers).
    const trackers = await prisma.paymentNudgeStage.findMany({ where: { eventId: event.id } });
    expect(trackers.map((t) => t.stage)).toEqual([1]);

    await processPaymentEscalation();
    await processPaymentEscalation();

    expect(mockSendPush.mock.calls.length).toBe(1);
  });

  it("clears the tracker once the debt is settled", async () => {
    const owner = await seedUser({ name: "Owner" });
    const debtor = await seedUser({ name: "Debtor" });
    const event = await seedPastEvent(owner.id, 1);
    const payment = await seedOwedPayment(event.id, "Debtor", 5, "pending", debtor.id);

    await processPaymentEscalation();
    expect(mockSendPush.mock.calls.length).toBe(1);

    // Debtor pays: next tick sends nothing and drops the stale tracker.
    await prisma.gamePayment.update({ where: { id: payment.id }, data: { status: "paid" } });
    mockSendPush.mockClear();
    await processPaymentEscalation();

    expect(mockSendPush).not.toHaveBeenCalled();
    const trackers = await prisma.paymentNudgeStage.findMany({ where: { eventId: event.id } });
    expect(trackers).toHaveLength(0);
  });

  it("a run scoped to one event leaves every other event's trackers alone", async () => {
    const owner = await seedUser({ name: "Owner" });
    const debtorA = await seedUser({ name: "DebtorA" });
    const settledB = await seedUser({ name: "SettledB" });
    const eventA = await seedPastEvent(owner.id, 1);
    const eventB = await seedPastEvent(owner.id, 1);
    await seedOwedPayment(eventA.id, "DebtorA", 5, "pending", debtorA.id);
    await seedOwedPayment(eventB.id, "SettledB", 5, "paid", settledB.id);
    await prisma.paymentNudgeStage.create({ data: { eventId: eventB.id, userId: settledB.id, stage: 1 } });

    await processPaymentEscalation({ eventId: eventA.id });

    // The post-game job of event A must not do the maintenance tick's sweep of event B.
    expect(await prisma.paymentNudgeStage.count({ where: { eventId: eventB.id } })).toBe(1);
    expect(mockSendPush.mock.calls.map((c) => c[0])).toEqual([debtorA.id]);

    await processPaymentEscalation();
    expect(await prisma.paymentNudgeStage.count({ where: { eventId: eventB.id } })).toBe(0);
  });
});

async function advanceRecurringEvent(eventId: string) {
  const next = new Date(Date.now() + 7 * 24 * 60 * 60_000);
  const game = await prisma.game.create({ data: { eventId, dateTime: next, status: "upcoming" } });
  await prisma.event.update({ where: { id: eventId }, data: { dateTime: next, currentGameId: game.id } });
  return game;
}

async function seedOccurrenceDebt(eventId: string, hoursAgo: number, name: string, amount: number, status: string, userId: string | null) {
  const end = Date.now() - hoursAgo * 3_600_000;
  const game = await prisma.game.create({ data: { eventId, dateTime: new Date(end - 90 * 60_000), status: "played" } });
  const ep = await prisma.eventPlayer.upsert({
    where: { eventId_name: { eventId, name } },
    create: { eventId, name, userId },
    update: { userId },
  });
  await prisma.gamePayment.create({ data: { gameId: game.id, eventPlayerId: ep.id, playerName: name, amount, status } });
  return game;
}

describe("payment chase after a recurring reset (#1767)", () => {
  it("sends stage 1 for the played occurrence even though the Event moved forward", async () => {
    const owner = await seedUser({ name: "Owner" });
    const debtor = await seedUser({ name: "Debtor" });
    const event = await seedPastEvent(owner.id, 1);
    await seedOccurrenceDebt(event.id, 1, "Debtor", 5, "pending", debtor.id);
    await advanceRecurringEvent(event.id);
    expect((await processPaymentEscalation()).stage1Sent).toEqual([`${debtor.id}:${event.id}`]);
  });

  it("names the ended occurrence on the nudge after the Event rolls forward (#1771)", async () => {
    const owner = await seedUser({ name: "Owner" });
    const debtor = await seedUser({ name: "Debtor" });
    const event = await seedPastEvent(owner.id, 1);
    const ended = await seedOccurrenceDebt(event.id, 1, "Debtor", 5, "pending", debtor.id);
    const next = await advanceRecurringEvent(event.id);

    await processPaymentEscalation();

    const nudge = mockFireWebhooks.mock.calls.find((call) => call[1] === "payment_nudge");
    expect(nudge).toBeDefined();
    expect(nudge![2]).toMatchObject({
      gameId: ended.id,
      dateTime: ended.dateTime.toISOString(),
    });
    expect(nudge![2].gameId).not.toBe(next.id);
  });

  it("names the ended occurrence on the organizer alert after the Event rolls forward (#1771)", async () => {
    const owner = await seedUser({ name: "Owner" });
    const debtor = await seedUser({ name: "Debtor" });
    const event = await seedPastEvent(owner.id, 170);
    const ended = await seedOccurrenceDebt(event.id, 170, "Debtor", 5, "pending", debtor.id);
    const next = await advanceRecurringEvent(event.id);
    await prisma.paymentNudgeStage.create({
      data: { eventId: event.id, userId: debtor.id, stage: 3 },
    });

    await processPaymentEscalation();

    const alert = mockFireWebhooks.mock.calls.find((call) => call[1] === "payment_organizer_alert");
    expect(alert).toBeDefined();
    expect(alert![2]).toMatchObject({
      gameId: ended.id,
      dateTime: ended.dateTime.toISOString(),
    });
    expect(alert![2].gameId).not.toBe(next.id);
  });

  it("does not fast-forward a fresh debt on the old occurrence's clock", async () => {
    const owner = await seedUser({ name: "Owner" });
    const oldDebtor = await seedUser({ name: "Old Debtor" });
    const freshDebtor = await seedUser({ name: "Fresh Debtor" });
    const event = await seedPastEvent(owner.id, 200);
    await seedOccurrenceDebt(event.id, 200, "Old Debtor", 5, "pending", oldDebtor.id);
    await seedOccurrenceDebt(event.id, 2, "Fresh Debtor", 5, "pending", freshDebtor.id);
    await advanceRecurringEvent(event.id);

    expect((await processPaymentEscalation()).stage1Sent).toHaveLength(2);
    const second = await processPaymentEscalation();
    expect(second.stage1Sent).toHaveLength(0);
    expect(second.stage2Sent).toHaveLength(0);
    expect(second.stage3Sent).toHaveLength(0);
    expect(second.organizerAlerts).toHaveLength(0);
  });

  it("advances stages 2/3 and the organizer alert on the normal schedule after a reset", async () => {
    const owner = await seedUser({ name: "Owner" });
    const debtor = await seedUser({ name: "Debtor" });
    const event = await seedPastEvent(owner.id, 170);
    await seedOccurrenceDebt(event.id, 170, "Debtor", 5, "pending", debtor.id);
    await advanceRecurringEvent(event.id);
    const tracker = { eventId_userId: { eventId: event.id, userId: debtor.id } };
    await prisma.paymentNudgeStage.create({
      data: { eventId: event.id, userId: debtor.id, stage: 1, lastSentAt: new Date(Date.now() - 49 * 3_600_000) },
    });
    expect((await processPaymentEscalation()).stage2Sent).toEqual([`${debtor.id}:${event.id}`]);
    await prisma.paymentNudgeStage.update({ where: tracker, data: { lastSentAt: new Date(Date.now() - 73 * 3_600_000) } });
    expect((await processPaymentEscalation()).stage3Sent).toEqual([`${debtor.id}:${event.id}`]);
    await prisma.paymentNudgeStage.update({ where: tracker, data: { lastSentAt: new Date(Date.now() - 49 * 3_600_000) } });
    expect((await processPaymentEscalation()).organizerAlerts).toEqual([`${debtor.id}:${event.id}`]);
  });

  it("quotes the whole debt when one player owes on two occurrences of the same Event", async () => {
    const owner = await seedUser({ name: "Owner" });
    const debtor = await seedUser({ name: "Debtor" });
    const event = await seedPastEvent(owner.id, 170);
    await seedOccurrenceDebt(event.id, 170, "Debtor", 5, "pending", debtor.id);
    await seedOccurrenceDebt(event.id, 169, "Debtor", 5, "pending", debtor.id);
    await advanceRecurringEvent(event.id);

    await processPaymentEscalation();

    // 5 + 5 in the same currency: the nudge must not quote one occurrence only.
    const push = mockSendPush.mock.calls.find((call) => call[0] === debtor.id);
    expect(push?.[2]).toContain("10.00");
  });

  it("reads a played occurrence per currency for the payment email after a reset", async () => {    const owner = await seedUser({ name: "Owner" });
    const debtor = await seedUser({ name: "Debtor" });
    const event = await seedPastEvent(owner.id, 24);
    const eur = await seedOccurrenceDebt(event.id, 24, "Debtor", 5, "pending", debtor.id);
    await prisma.game.update({ where: { id: eur.id }, data: { costCurrency: "EUR" } });
    const usd = await seedOccurrenceDebt(event.id, 23, "Debtor", 6, "pending", debtor.id);
    await prisma.game.update({ where: { id: usd.id }, data: { costCurrency: "USD" } });
    await advanceRecurringEvent(event.id);
    const pending = await getPlayersWithPendingPayments();
    expect(pending).toHaveLength(2);
    expect(pending.find((p) => p.currency === "EUR")?.amount).toBe(5);
    expect(pending.find((p) => p.currency === "USD")?.amount).toBe(6);
  });
});
