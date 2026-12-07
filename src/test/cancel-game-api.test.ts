import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/notificationQueue.server", () => ({
  enqueueNotification: vi.fn().mockResolvedValue(undefined),
  drainNotificationQueue: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/lib/scheduler.server", () => ({
  cancelEventJobs: vi.fn().mockResolvedValue(undefined),
  scheduleEventReminders: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/lib/webhook.server", () => ({
  fireWebhooks: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/lib/priority.server", () => ({
  autoPriorityEnroll: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/lib/autoConfirm.server", () => ({
  applyAutoConfirm: vi.fn().mockResolvedValue(undefined),
}));

const mockGetSession = vi.fn().mockResolvedValue(null);
vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: (...args: any[]) => mockGetSession(...args),
  checkOwnership: vi.fn(),
  checkEventAdmin: vi.fn(),
}));

import { checkOwnership, checkEventAdmin } from "~/lib/auth.helpers.server";
const mockCheckOwnership = vi.mocked(checkOwnership);
const mockCheckEventAdmin = vi.mocked(checkEventAdmin);

import { enqueueNotification } from "~/lib/notificationQueue.server";
const mockEnqueueNotification = vi.mocked(enqueueNotification);

import { fireWebhooks } from "~/lib/webhook.server";
const mockFireWebhooks = vi.mocked(fireWebhooks);

import { cancelEventJobs } from "~/lib/scheduler.server";
const mockCancelEventJobs = vi.mocked(cancelEventJobs);

import { applyAutoConfirm } from "~/lib/autoConfirm.server";
const mockApplyAutoConfirm = vi.mocked(applyAutoConfirm);

import { PUT as cancelGame } from "~/pages/api/events/[id]/cancel";

function putCtx(params: Record<string, string>) {
  const request = new Request("http://localhost/api/test", {
    method: "PUT",
    headers: { "content-type": "application/json" },
  });
  return { request, params } as any;
}

async function seedUser() {
  await prisma.user.upsert({
    where: { id: "user1" },
    create: { id: "user1", name: "Owner", email: "owner@test.com", emailVerified: true },
    update: {},
  });
}

async function seedEvent(overrides: Partial<{
  ownerId: string | null;
  isRecurring: boolean;
  recurrenceRule: string | null;
  dateTime: Date;
  defaultPayerEventPlayerId: string | null;
  defaultPayerExternalName: string | null;
}> = {}) {
  const data: any = {
    title: "Test Game",
    location: "Pitch A",
    dateTime: overrides.dateTime ?? new Date(Date.now() + 86400_000),
    durationMinutes: 60,
    ownerId: overrides.ownerId ?? "user1",
    isRecurring: overrides.isRecurring ?? false,
    recurrenceRule: overrides.recurrenceRule ?? null,
    defaultPayerEventPlayerId: overrides.defaultPayerEventPlayerId ?? null,
    defaultPayerExternalName: overrides.defaultPayerExternalName ?? null,
  };
  return prisma.event.create({ data });
}

async function seedGame(eventId: string, status = "upcoming") {
  const event = await prisma.event.findUniqueOrThrow({ where: { id: eventId } });
  const game = await prisma.game.create({
    data: { eventId, dateTime: event.dateTime, status },
  });
  await prisma.event.update({
    where: { id: eventId },
    data: { currentGameId: game.id },
  });
  return game;
}

beforeEach(async () => {
  mockGetSession.mockResolvedValue(null);
  mockCheckOwnership.mockReset();
  mockCheckEventAdmin.mockReset();
  mockEnqueueNotification.mockReset();
  mockFireWebhooks.mockReset();
  mockFireWebhooks.mockResolvedValue(undefined);
  mockCancelEventJobs.mockClear();
  mockApplyAutoConfirm.mockClear();
  await resetApiRateLimitStore();
  await prisma.walletTransaction.deleteMany();
  await prisma.eventLog.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("PUT /api/events/[id]/cancel", () => {
  it("returns 404 for non-existent event", async () => {
    const res = await cancelGame(putCtx({ id: "nonexistent" }));
    expect(res.status).toBe(404);
  });

  it("returns 403 when not owner or admin", async () => {
    await seedUser();
    const event = await seedEvent({ ownerId: "user1" });

    mockGetSession.mockResolvedValue({ user: { id: "other" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    const res = await cancelGame(putCtx({ id: event.id }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/admin|owner/i);
  });

  it("allows owner to cancel a non-recurring game", async () => {
    await seedUser();
    const event = await seedEvent({ ownerId: "user1" });
    await seedGame(event.id);

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    const res = await cancelGame(putCtx({ id: event.id }));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.ok).toBe(true);

    const game = await prisma.game.findFirst({ where: { eventId: event.id } });
    expect(game?.status).toBe("cancelled");

    const history = await prisma.gameHistory.findFirst({ where: { eventId: event.id } });
    expect(history).not.toBeNull();
    expect(history!.status).toBe("cancelled");

    const eventAfter = await prisma.event.findUnique({ where: { id: event.id } });
    expect(eventAfter?.currentGameId).toBe(game!.id);
  });

  it("allows admin to cancel a game", async () => {
    await seedUser();
    const event = await seedEvent({ ownerId: "user1" });
    await seedGame(event.id);

    mockGetSession.mockResolvedValue({ user: { id: "admin1", name: "Admin" } });
    mockCheckEventAdmin.mockResolvedValue(true);

    const res = await cancelGame(putCtx({ id: event.id }));
    expect(res.status).toBe(200);
  });

  it("cancels current game and advances to next occurrence for recurring events", async () => {
    await seedUser();
    const future = new Date(Date.now() + 86400_000);
    const event = await seedEvent({
      ownerId: "user1",
      isRecurring: true,
      recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1, byDay: "FR" }),
      dateTime: future,
    });
    await seedGame(event.id);
    // The previous fill cycle already nudged; the advance must re-arm the dedupe.
    await prisma.event.update({
      where: { id: event.id },
      data: { fewSpotsLeftNotified: true },
    });

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    const res = await cancelGame(putCtx({ id: event.id }));
    expect(res.status).toBe(200);

    const game = await prisma.game.findFirst({
      where: { eventId: event.id, dateTime: future },
    });
    expect(game?.status).toBe("cancelled");

    const newGame = await prisma.game.findFirst({
      where: { eventId: event.id, status: "upcoming" },
    });
    expect(newGame).not.toBeNull();
    expect(newGame!.dateTime.getTime()).toBeGreaterThan(future.getTime());

    const eventAfter = await prisma.event.findUnique({ where: { id: event.id } });
    expect(eventAfter?.currentGameId).toBe(newGame!.id);
    expect(eventAfter?.fewSpotsLeftNotified).toBe(false);

    const cancelledHistory = await prisma.gameHistory.findFirst({
      where: { eventId: event.id, status: "cancelled" },
    });
    expect(cancelledHistory).not.toBeNull();
  });

  it("keeps a legacy month-end series anchored across the cancellation advance", async () => {
    await seedUser();
    const jan31 = new Date("2027-01-31T19:00:00Z");
    const event = await seedEvent({
      ownerId: "user1",
      isRecurring: true,
      // Pre-#1788 rule: no anchorDay.
      recurrenceRule: JSON.stringify({ freq: "monthly", interval: 1 }),
      dateTime: jan31,
    });
    await seedGame(event.id);

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    const res = await cancelGame(putCtx({ id: event.id }));
    expect(res.status).toBe(200);

    const after = await prisma.event.findUnique({ where: { id: event.id } });
    // February clamps, but the series must still remember the 31st.
    expect(after!.dateTime.toISOString().slice(0, 10)).toBe("2027-02-28");
    expect(JSON.parse(after!.recurrenceRule!).anchorDay).toBe(31);
  });

  it("seeds the replacement game with the Event default payer", async () => {
    await seedUser();
    const future = new Date(Date.now() + 86400_000);
    const event = await seedEvent({
      ownerId: "user1",
      isRecurring: true,
      recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1, byDay: "FR" }),
      dateTime: future,
    });
    const ana = await prisma.eventPlayer.create({
      data: { eventId: event.id, name: "Ana" },
    });
    await prisma.event.update({
      where: { id: event.id },
      data: { defaultPayerEventPlayerId: ana.id },
    });
    await seedGame(event.id);

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    const res = await cancelGame(putCtx({ id: event.id }));
    expect(res.status).toBe(200);

    const newGame = await prisma.game.findFirstOrThrow({
      where: { eventId: event.id, status: "upcoming" },
    });
    expect(newGame.payerEventPlayerId).toBe(ana.id);
    expect(newGame.payerExternalName).toBeNull();
  });

  it("carries an external Event default with the previous Game's paymentMode", async () => {
    await seedUser();
    const future = new Date(Date.now() + 86400_000);
    const event = await seedEvent({
      ownerId: "user1",
      isRecurring: true,
      recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1, byDay: "FR" }),
      dateTime: future,
      defaultPayerExternalName: "Venue staff",
    });
    const game = await seedGame(event.id);
    await prisma.game.update({
      where: { id: game.id },
      data: { paymentMode: "untracked" },
    });

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    const res = await cancelGame(putCtx({ id: event.id }));
    expect(res.status).toBe(200);

    const newGame = await prisma.game.findFirstOrThrow({
      where: { eventId: event.id, status: "upcoming" },
    });
    expect(newGame.payerExternalName).toBe("Venue staff");
    expect(newGame.payerEventPlayerId).toBeNull();
    expect(newGame.paymentMode).toBe("untracked");
  });

  it("keeps the previous Game's active payer ahead of the Event default", async () => {
    await seedUser();
    const future = new Date(Date.now() + 86400_000);
    const event = await seedEvent({
      ownerId: "user1",
      isRecurring: true,
      recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1, byDay: "FR" }),
      dateTime: future,
    });
    const ana = await prisma.eventPlayer.create({
      data: { eventId: event.id, name: "Ana" },
    });
    const bruno = await prisma.eventPlayer.create({
      data: { eventId: event.id, name: "Bruno" },
    });
    await prisma.event.update({
      where: { id: event.id },
      data: { defaultPayerEventPlayerId: ana.id },
    });
    const game = await seedGame(event.id);
    await prisma.game.update({
      where: { id: game.id },
      data: { payerEventPlayerId: bruno.id },
    });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: bruno.id, order: 0 },
    });

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    const res = await cancelGame(putCtx({ id: event.id }));
    expect(res.status).toBe(200);

    const newGame = await prisma.game.findFirstOrThrow({
      where: { eventId: event.id, status: "upcoming" },
    });
    expect(newGame.payerEventPlayerId).toBe(bruno.id);
  });

  it("returns error when game is already past", async () => {
    await seedUser();
    const past = new Date(Date.now() - 3600_000);
    const event = await seedEvent({ ownerId: "user1", dateTime: past });
    await seedGame(event.id);

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    const res = await cancelGame(putCtx({ id: event.id }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBeTruthy();
  });

  it("returns error when game is already cancelled", async () => {
    await seedUser();
    const event = await seedEvent({ ownerId: "user1" });
    await seedGame(event.id, "cancelled");

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    const res = await cancelGame(putCtx({ id: event.id }));
    expect(res.status).toBe(400);
  });

  it("returns error when event has no current game", async () => {
    await seedUser();
    const event = await seedEvent({ ownerId: "user1" });

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    const res = await cancelGame(putCtx({ id: event.id }));
    expect(res.status).toBe(400);
  });

  it("archives payment rows and reverses the ledger for a cancelled game", async () => {
    await seedUser();
    const event = await seedEvent({ ownerId: "user1" });
    const game = await seedGame(event.id);

    // A participant with a linked user + an outstanding per_game_share debit
    // (mirrors what recordPerGameShare writes when a player joins).
    const ep = await prisma.eventPlayer.create({
      data: { eventId: event.id, name: "Ana", userId: "user1" },
    });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ep.id, order: 0 } });
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 60, currency: "EUR" } });
    await prisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: ep.id, playerName: "Ana", amount: 6, status: "pending" },
    });
    await prisma.walletTransaction.create({
      data: {
        eventId: event.id,
        userId: "user1",
        amountCents: 600,
        currency: "EUR",
        direction: "debit",
        gameUnits: 0,
        reason: "per_game_share",
        eventInstanceId: game.id,
      },
    });

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    const res = await cancelGame(putCtx({ id: event.id }));
    expect(res.status).toBe(200);

    // GamePayment rows are archived so they never surface on the settlement page.
    const payment = await prisma.gamePayment.findFirst({ where: { gameId: game.id } });
    expect(payment?.archivedAt).not.toBeNull();

    // The ledger is reversed with a game_cancelled_credit that zeroes the debt.
    const txs = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, eventInstanceId: game.id },
    });
    expect(txs).toHaveLength(2);
    const credit = txs.find((t) => t.reason === "game_cancelled_credit");
    expect(credit).toBeTruthy();
    expect(credit?.direction).toBe("credit");
    expect(credit?.amountCents).toBe(600);
  });

  it("logs the cancellation event", async () => {
    await seedUser();
    const event = await seedEvent({ ownerId: "user1" });
    await seedGame(event.id);

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    await cancelGame(putCtx({ id: event.id }));

    const logs = await prisma.eventLog.findMany({ where: { eventId: event.id } });
    expect(logs).toHaveLength(1);
    expect(logs[0].action).toBe("game_cancelled");
  });

  it("does NOT send a game_cancelled notification for a non-recurring event", async () => {
    await seedUser();
    const event = await seedEvent({ ownerId: "user1" });
    await seedGame(event.id);

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    await cancelGame(putCtx({ id: event.id }));

    expect(mockEnqueueNotification).not.toHaveBeenCalled();
  });

  it("does NOT send a game_cancelled notification for a recurring event", async () => {
    await seedUser();
    const future = new Date(Date.now() + 86400_000);
    const event = await seedEvent({
      ownerId: "user1",
      isRecurring: true,
      recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1, byDay: "FR" }),
      dateTime: future,
    });
    await seedGame(event.id);

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    await cancelGame(putCtx({ id: event.id }));

    expect(mockEnqueueNotification).not.toHaveBeenCalled();
  });

  it("fires the game_cancelled webhook for a non-recurring event", async () => {
    await seedUser();
    const event = await seedEvent({ ownerId: "user1" });
    await seedGame(event.id);

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    await cancelGame(putCtx({ id: event.id }));

    expect(mockFireWebhooks).toHaveBeenCalledWith(
      event.id,
      "game_cancelled",
      expect.objectContaining({ isRecurring: false, gameId: expect.any(String) }),
    );
  });

  it("fires the game_cancelled webhook for a recurring event alongside game_reset", async () => {
    await seedUser();
    const future = new Date(Date.now() + 86400_000);
    const event = await seedEvent({
      ownerId: "user1",
      isRecurring: true,
      recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1, byDay: "FR" }),
      dateTime: future,
    });
    await seedGame(event.id);

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    await cancelGame(putCtx({ id: event.id }));

    const types = mockFireWebhooks.mock.calls.map((c) => c[1]);
    expect(types).toContain("game_cancelled");
    expect(types).toContain("game_reset");
    expect(mockFireWebhooks).toHaveBeenCalledWith(
      event.id,
      "game_cancelled",
      expect.objectContaining({ isRecurring: true }),
    );
  });

  it("does NOT fire the game_cancelled webhook when the cancel is rejected", async () => {
    await seedUser();
    const event = await seedEvent({ ownerId: "user1" });
    await seedGame(event.id, "cancelled");

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    await cancelGame(putCtx({ id: event.id }));

    expect(mockFireWebhooks).not.toHaveBeenCalled();
  });

  it("resets recruitment dedup flags for the next occurrence on recurring cancel", async () => {
    await seedUser();
    const future = new Date(Date.now() + 86400_000);
    const event = await seedEvent({
      ownerId: "user1",
      isRecurring: true,
      recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1, byDay: "FR" }),
      dateTime: future,
    });
    await seedGame(event.id);

    await prisma.event.update({
      where: { id: event.id },
      data: { recruitment48hSent: true, recruitment24hSent: true, rsvpCutoffSent: true },
    });

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    await cancelGame(putCtx({ id: event.id }));

    const eventAfter = await prisma.event.findUnique({ where: { id: event.id } });
    expect(eventAfter?.rsvpCutoffSent).toBe(false);
    expect(eventAfter?.recruitment48hSent).toBe(false);
    expect(eventAfter?.recruitment24hSent).toBe(false);
  });

  it("rolls back the cancellation when the recurring advance fails, so a retry advances (#1759)", async () => {
    const TRIGGER = "test_fail_game_insert_cancel_1759";
    await seedUser();
    const future = new Date(Date.now() + 86400_000);
    const event = await seedEvent({
      ownerId: "user1",
      isRecurring: true,
      recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1, byDay: "FR" }),
      dateTime: future,
    });
    const oldGame = await seedGame(event.id);
    const nextResetAt = new Date(future.getTime() + 3600_000);
    await prisma.event.update({ where: { id: event.id }, data: { nextResetAt } });
    const before = await prisma.event.findUniqueOrThrow({ where: { id: event.id } });

    mockGetSession.mockResolvedValue({ user: { id: "user1", name: "Owner" } });
    mockCheckEventAdmin.mockResolvedValue(false);

    // The replacement Game insert fails inside the recurring advance, after
    // the old Game was marked cancelled and the reset was claimed.
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER ${TRIGGER} BEFORE INSERT ON Game BEGIN SELECT RAISE(ABORT, 'injected game.create failure'); END;`,
    );
    try {
      // The adapter relabels a trigger's RAISE, so match the failing call.
      await expect(cancelGame(putCtx({ id: event.id }))).rejects.toThrow(/game\.create/);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${TRIGGER}`);
    }

    // Nothing from the failed cancel survives, so the next call is not 400.
    const afterFailure = await prisma.event.findUniqueOrThrow({ where: { id: event.id } });
    expect(afterFailure.currentGameId).toBe(oldGame.id);
    expect(afterFailure.nextResetAt!.getTime()).toBe(before.nextResetAt!.getTime());
    expect((await prisma.game.findUniqueOrThrow({ where: { id: oldGame.id } })).status).toBe(
      "upcoming",
    );
    // Side effects fire only after commit, never from the rolled-back cancel.
    expect(mockFireWebhooks).not.toHaveBeenCalled();
    expect(mockCancelEventJobs).not.toHaveBeenCalled();
    expect(mockApplyAutoConfirm).not.toHaveBeenCalled();

    const retry = await cancelGame(putCtx({ id: event.id }));
    expect(retry.status).toBe(200);

    const afterRetry = await prisma.event.findUniqueOrThrow({ where: { id: event.id } });
    expect(afterRetry.currentGameId).not.toBe(oldGame.id);
  });
});
