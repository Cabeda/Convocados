/**
 * #2173 — a current-Game Event keeps one live payment record: the Game's
 * `GamePayment` roll. `recordPerGameShare` writes that row and returns its id.
 * Pre-Game Events keep the legacy `PlayerPayment` row until #1987 drops it.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { recordPerGameShare } from "~/lib/payments.server";

const PLAYED_AT = new Date("2026-06-15T20:00:00Z");

async function seedCurrentGameEvent(opts: {
  cost?: number;
  surchargeCents?: number;
  monthly?: boolean;
} = {}) {
  const event = await prisma.event.create({
    data: {
      title: "Roll-backed payments",
      location: "Pitch",
      dateTime: PLAYED_AT,
      timezone: "UTC",
      maxPlayers: 10,
      isPublic: false,
    },
  });
  const game = await prisma.game.create({
    data: { eventId: event.id, dateTime: new Date(Date.now() + 86_400_000), status: "upcoming" },
  });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
  const eventCost = await prisma.eventCost.create({
    data: {
      eventId: event.id,
      totalAmount: opts.cost ?? 50,
      currency: "EUR",
      dropInSurchargeCents: opts.surchargeCents ?? 0,
      ...(opts.monthly && {
        monthlyEnabled: true,
        monthlyFeeCents: 2000,
        monthlyGamesCovered: 5,
      }),
    },
  });
  return { event, game, eventCost };
}

async function roster(eventId: string, gameId: string, name: string, userId: string | null = null) {
  const eventPlayer = await prisma.eventPlayer.create({ data: { eventId, name, userId } });
  await prisma.gameParticipant.create({ data: { gameId, eventPlayerId: eventPlayer.id, order: 0 } });
  return eventPlayer;
}

async function seedUser(id: string) {
  return prisma.user.create({
    data: { id, name: id, email: `${id}@test.com`, emailVerified: true },
  });
}

beforeEach(async () => {
  await prisma.walletTransaction.deleteMany();
  await prisma.monthlySubscription.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.playerPayment.deleteMany();
  await prisma.game.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("recordPerGameShare on the GamePayment roll", () => {
  it("writes the current Game's row, returns its id and creates no legacy row", async () => {
    const { event, game, eventCost } = await seedCurrentGameEvent();
    const eventPlayer = await roster(event.id, game.id, "Alice");

    const result = await recordPerGameShare({
      eventId: event.id,
      playerName: "Alice",
      userId: null,
      eventInstanceDate: PLAYED_AT,
    });

    expect(result).toMatchObject({
      mode: "per_game",
      amountCents: 500,
      netPlayerPaymentCents: 500,
      creditRedeemed: 0,
    });
    expect(result.gamePaymentId).not.toBeNull();
    const row = await prisma.gamePayment.findUniqueOrThrow({
      where: { id: result.gamePaymentId! },
    });
    expect(row).toMatchObject({
      gameId: game.id,
      eventPlayerId: eventPlayer.id,
      playerName: "Alice",
      amount: 5,
      status: "pending",
      paidAt: null,
    });
    expect(await prisma.playerPayment.count({ where: { eventCostId: eventCost.id } })).toBe(0);
    const debit = await prisma.walletTransaction.findFirstOrThrow({
      where: { eventId: event.id, reason: "per_game_share" },
    });
    expect(debit).toMatchObject({ amountCents: 500, direction: "debit", eventInstanceId: game.id });
  });

  it("upserts the same roll row on a repeat share with the drop-in surcharge", async () => {
    const { event, game } = await seedCurrentGameEvent({ surchargeCents: 50 });
    await roster(event.id, game.id, "Alice");
    const args = {
      eventId: event.id,
      playerName: "Alice",
      userId: null,
      eventInstanceDate: PLAYED_AT,
    };

    const first = await recordPerGameShare(args);
    const second = await recordPerGameShare(args);

    expect(second.gamePaymentId).toBe(first.gamePaymentId);
    expect(second.amountCents).toBe(550);
    const rows = await prisma.gamePayment.findMany({ where: { gameId: game.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: 5.5, status: "pending" });
  });

  it("writes a zero-amount paid row and no ledger row for a monthly-covered player", async () => {
    const { event, game } = await seedCurrentGameEvent({ monthly: true });
    const u = await seedUser("roll-u1");
    await roster(event.id, game.id, "Alice", u.id);
    await prisma.monthlySubscription.create({
      data: {
        eventId: event.id,
        userId: u.id,
        mode: "monthly",
        windowStart: new Date("2026-06-01T00:00:00Z"),
        windowEnd: new Date("2026-07-01T00:00:00Z"),
        feeCents: 2000,
        gamesCovered: 5,
        status: "active",
      },
    });

    const result = await recordPerGameShare({
      eventId: event.id,
      playerName: "Alice",
      userId: u.id,
      eventInstanceDate: PLAYED_AT,
    });

    expect(result).toMatchObject({
      mode: "monthly",
      amountCents: 0,
      netPlayerPaymentCents: 0,
      creditRedeemed: 0,
    });
    const row = await prisma.gamePayment.findUniqueOrThrow({
      where: { id: result.gamePaymentId! },
    });
    expect(row).toMatchObject({ gameId: game.id, amount: 0, status: "paid" });
    expect(row.paidAt).not.toBeNull();
    expect(await prisma.walletTransaction.count({ where: { eventId: event.id } })).toBe(0);
  });

  it("writes a zero-amount paid row when a credit redeems the share", async () => {
    const { event, game } = await seedCurrentGameEvent();
    const u = await seedUser("roll-u2");
    await roster(event.id, game.id, "Alice", u.id);
    await prisma.walletTransaction.create({
      data: {
        eventId: event.id,
        userId: u.id,
        amountCents: 500,
        currency: "EUR",
        direction: "credit",
        gameUnits: 1,
        reason: "missed_game_credit",
        eventInstanceId: "prior-game",
        idempotencyKey: "roll-credit-1",
      },
    });

    const result = await recordPerGameShare({
      eventId: event.id,
      playerName: "Alice",
      userId: u.id,
      eventInstanceDate: PLAYED_AT,
    });

    expect(result).toMatchObject({
      mode: "per_game",
      amountCents: 500,
      netPlayerPaymentCents: 0,
      creditRedeemed: 1,
    });
    const row = await prisma.gamePayment.findUniqueOrThrow({
      where: { id: result.gamePaymentId! },
    });
    expect(row).toMatchObject({ gameId: game.id, amount: 0, status: "paid" });
    expect(row.paidAt).not.toBeNull();
    const redeemed = await prisma.walletTransaction.findFirstOrThrow({
      where: { eventId: event.id, reason: "credit_redeemed" },
    });
    expect(redeemed).toMatchObject({ gameUnits: -1, eventInstanceId: game.id });
  });

  it("fails before any ledger write when the current Game has no roster row", async () => {
    const { event } = await seedCurrentGameEvent();

    await expect(
      recordPerGameShare({
        eventId: event.id,
        playerName: "Ghost",
        userId: null,
        eventInstanceDate: PLAYED_AT,
      }),
    ).rejects.toThrow(/No EventPlayer named Ghost/);
    expect(await prisma.walletTransaction.count({ where: { eventId: event.id } })).toBe(0);
    expect(await prisma.gamePayment.count()).toBe(0);
  });

  it("keeps the legacy row and returns a null id for a pre-Game Event", async () => {
    const event = await prisma.event.create({
      data: { title: "Pre-game", location: "Pitch", dateTime: PLAYED_AT, timezone: "UTC", maxPlayers: 10 },
    });
    const eventCost = await prisma.eventCost.create({
      data: { eventId: event.id, totalAmount: 50, currency: "EUR" },
    });
    await prisma.player.create({ data: { eventId: event.id, name: "Alice", order: 0 } });

    const result = await recordPerGameShare({
      eventId: event.id,
      playerName: "Alice",
      userId: null,
      eventInstanceDate: PLAYED_AT,
    });

    expect(result.gamePaymentId).toBeNull();
    expect(result).toMatchObject({ mode: "per_game", amountCents: 500 });
    const legacy = await prisma.playerPayment.findUniqueOrThrow({
      where: {
        eventCostId_playerName: { eventCostId: eventCost.id, playerName: "Alice" },
      },
    });
    expect(legacy).toMatchObject({ amount: 5, status: "pending" });
    expect(await prisma.gamePayment.count()).toBe(0);
  });
});
