/**
 * #2173 — `recordPerGameShare` writes the current Game's `GamePayment` roll
 * and returns its id. A pre-Game Event keeps the legacy event-scoped
 * `PlayerPayment` row (and returns a null id) until the model drop (#1987).
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { recordPerGameShare } from "~/lib/payments.server";

const DATE = new Date("2026-06-15T20:00:00Z");

async function seedEvent(opts: { cost?: number; dropIn?: number; monthly?: boolean } = {}) {
  const event = await prisma.event.create({
    data: {
      title: "Roll",
      location: "Pitch",
      dateTime: DATE,
      timezone: "UTC",
      maxPlayers: 10,
      eventCost: {
        create: {
          totalAmount: opts.cost ?? 50,
          currency: "EUR",
          dropInSurchargeCents: opts.dropIn ?? 0,
          monthlyEnabled: opts.monthly ?? false,
          monthlyFeeCents: opts.monthly ? 2000 : null,
          monthlyGamesCovered: 5,
        },
      },
    },
    include: { eventCost: true },
  });
  return { event, eventCost: event.eventCost! };
}

async function seedGame(eventId: string) {
  const game = await prisma.game.create({
    data: { eventId, dateTime: DATE, status: "upcoming" },
  });
  await prisma.event.update({ where: { id: eventId }, data: { currentGameId: game.id } });
  return game;
}

async function addRosterPlayer(eventId: string, gameId: string | null, name: string, userId: string | null = null) {
  const eventPlayer = await prisma.eventPlayer.create({
    data: { eventId, name, userId },
  });
  if (gameId) {
    await prisma.gameParticipant.create({
      data: { gameId, eventPlayerId: eventPlayer.id, order: 0 },
    });
  }
  return eventPlayer;
}

beforeEach(async () => {
  await prisma.walletTransaction.deleteMany();
  await prisma.monthlySubscription.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.game.deleteMany();
  await prisma.playerPayment.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("recordPerGameShare — current Game roll", () => {
  it("writes the current Game's GamePayment row and returns its id", async () => {
    const { event, eventCost } = await seedEvent();
    const game = await seedGame(event.id);
    const user = await prisma.user.create({
      data: { id: "u-alice", name: "Alice", email: "alice@roll.test", emailVerified: true },
    });
    const ep = await addRosterPlayer(event.id, game.id, "Alice", user.id);

    const result = await recordPerGameShare({
      eventId: event.id,
      playerName: "Alice",
      userId: user.id,
      eventInstanceDate: DATE,
    });

    expect(result.mode).toBe("per_game");
    expect(result.amountCents).toBe(500);
    expect(result.gamePaymentId).toBeTruthy();
    const row = await prisma.gamePayment.findUniqueOrThrow({ where: { id: result.gamePaymentId! } });
    expect(row).toMatchObject({
      gameId: game.id,
      eventPlayerId: ep.id,
      playerName: "Alice",
      amount: 5,
      status: "pending",
      paidAt: null,
      archivedAt: null,
    });
    expect(await prisma.playerPayment.count({ where: { eventCostId: eventCost.id } })).toBe(0);

    const txs = await prisma.walletTransaction.findMany({ where: { eventId: event.id } });
    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({
      userId: user.id,
      amountCents: 500,
      direction: "debit",
      reason: "per_game_share",
      eventInstanceId: game.id,
    });
  });

  it("adds the drop-in surcharge and updates the same roll row on a repeat share", async () => {
    const { event, eventCost } = await seedEvent({ dropIn: 50 });
    const game = await seedGame(event.id);
    await addRosterPlayer(event.id, game.id, "Alice");

    const first = await recordPerGameShare({
      eventId: event.id,
      playerName: "Alice",
      userId: null,
      eventInstanceDate: DATE,
    });
    const second = await recordPerGameShare({
      eventId: event.id,
      playerName: "Alice",
      userId: null,
      eventInstanceDate: DATE,
    });

    expect(first.amountCents).toBe(550);
    expect(second.amountCents).toBe(550);
    expect(second.gamePaymentId).toBe(first.gamePaymentId);
    const rows = await prisma.gamePayment.findMany({ where: { gameId: game.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].amount).toBeCloseTo(5.5);
    expect(await prisma.playerPayment.count({ where: { eventCostId: eventCost.id } })).toBe(0);
  });

  it("monthly-covered share writes a zero-amount paid roll row and no ledger rows", async () => {
    const { event, eventCost } = await seedEvent({ monthly: true });
    const game = await seedGame(event.id);
    const user = await prisma.user.create({
      data: { id: "u-m", name: "Alice", email: "alice@monthly.test", emailVerified: true },
    });
    const ep = await addRosterPlayer(event.id, game.id, "Alice", user.id);
    await prisma.monthlySubscription.create({
      data: {
        eventId: event.id,
        userId: user.id,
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
      userId: user.id,
      eventInstanceDate: DATE,
    });

    expect(result.mode).toBe("monthly");
    expect(result.amountCents).toBe(0);
    expect(result.gamePaymentId).toBeTruthy();
    const row = await prisma.gamePayment.findUniqueOrThrow({ where: { id: result.gamePaymentId! } });
    expect(row).toMatchObject({
      gameId: game.id,
      eventPlayerId: ep.id,
      amount: 0,
      status: "paid",
    });
    expect(row.paidAt).not.toBeNull();
    expect(await prisma.walletTransaction.count({ where: { eventId: event.id } })).toBe(0);
    expect(await prisma.playerPayment.count({ where: { eventCostId: eventCost.id } })).toBe(0);
  });

  it("credit-redeemed share writes a zero-amount paid roll row while keeping the gross debit", async () => {
    const { event, eventCost } = await seedEvent();
    const game = await seedGame(event.id);
    const user = await prisma.user.create({
      data: { id: "u-credit", name: "Alice", email: "alice@credit.test", emailVerified: true },
    });
    await addRosterPlayer(event.id, game.id, "Alice", user.id);
    await prisma.walletTransaction.create({
      data: {
        eventId: event.id,
        userId: user.id,
        amountCents: 500,
        currency: "EUR",
        direction: "credit",
        gameUnits: 1,
        reason: "missed_game_credit",
        eventInstanceId: "prior-game",
        idempotencyKey: "prior-credit",
      },
    });

    const result = await recordPerGameShare({
      eventId: event.id,
      playerName: "Alice",
      userId: user.id,
      eventInstanceDate: DATE,
    });

    expect(result.mode).toBe("per_game");
    expect(result.creditRedeemed).toBe(1);
    expect(result.amountCents).toBe(500);
    expect(result.netPlayerPaymentCents).toBe(0);
    expect(result.gamePaymentId).toBeTruthy();
    const row = await prisma.gamePayment.findUniqueOrThrow({ where: { id: result.gamePaymentId! } });
    expect(row).toMatchObject({ amount: 0, status: "paid" });
    expect(row.paidAt).not.toBeNull();
    expect(await prisma.playerPayment.count({ where: { eventCostId: eventCost.id } })).toBe(0);

    const debit = await prisma.walletTransaction.findFirstOrThrow({
      where: { eventId: event.id, reason: "per_game_share" },
    });
    expect(debit.eventInstanceId).toBe(game.id);
    const redeemed = await prisma.walletTransaction.findFirstOrThrow({
      where: { eventId: event.id, reason: "credit_redeemed" },
    });
    expect(redeemed.eventInstanceId).toBe(game.id);
    expect(redeemed.gameUnits).toBe(-1);
  });

  it("fails before any ledger or payment write when no roster player matches", async () => {
    const { event } = await seedEvent();
    await seedGame(event.id);

    await expect(
      recordPerGameShare({
        eventId: event.id,
        playerName: "Ghost",
        userId: null,
        eventInstanceDate: DATE,
      }),
    ).rejects.toThrow(/No roster player/);

    expect(await prisma.walletTransaction.count({ where: { eventId: event.id } })).toBe(0);
    expect(await prisma.gamePayment.count({ where: { game: { eventId: event.id } } })).toBe(0);
    expect(await prisma.playerPayment.count({ where: { eventCost: { eventId: event.id } } })).toBe(0);
  });
});

describe("recordPerGameShare — pre-Game fallback", () => {
  it("keeps the legacy PlayerPayment row and returns a null gamePaymentId", async () => {
    const { event, eventCost } = await seedEvent();
    await prisma.player.create({ data: { eventId: event.id, name: "Alice", order: 0 } });

    const result = await recordPerGameShare({
      eventId: event.id,
      playerName: "Alice",
      userId: null,
      eventInstanceDate: DATE,
    });

    expect(result.gamePaymentId).toBeNull();
    const legacy = await prisma.playerPayment.findUniqueOrThrow({
      where: { eventCostId_playerName: { eventCostId: eventCost.id, playerName: "Alice" } },
    });
    expect(legacy).toMatchObject({ amount: 5, status: "pending" });
    expect(await prisma.gamePayment.count()).toBe(0);
  });
});
