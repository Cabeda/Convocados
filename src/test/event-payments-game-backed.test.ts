/**
 * #2173 — an Event with a current Game keeps ONE live payment record, the
 * `GamePayment` roll. The event-scoped payment surfaces (cost, the legacy
 * `/payments` API and roster sync) read and write that roll, not the
 * event-scoped `PlayerPayment` ledger that used to drift from it.
 */
import { it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { GET as getPayments, PUT as updatePayment } from "~/pages/api/events/[id]/payments";
import { PUT as bulkUpdatePayments } from "~/pages/api/events/[id]/payments/bulk";
import { GET as getCost, DELETE as deleteCost } from "~/pages/api/events/[id]/cost";
import { setEventCost } from "~/lib/eventCost.server";
import { recordPerGameShare, syncPaymentsForEvent } from "~/lib/payments.server";
import { syncGamePayments } from "~/lib/settlement.server";
import { cancelCurrentGame } from "~/lib/cancelEvent.server";
import { getGateBalance } from "~/lib/balance.server";
import { computeAvailableUnits, type WalletTx } from "~/lib/wallet";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
const DATE = new Date("2026-06-15T20:00:00Z");
/** The seeded Game is still ahead of the clock, so its roll is the live one. */
const GAME_DATE = new Date(Date.now() + 86_400_000);
function ctx(eventId: string, method = "GET", body?: unknown) {
  return {
    request: new Request(`http://localhost/api/events/${eventId}/payments`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    params: { id: eventId },
    url: new URL(`http://localhost/api/events/${eventId}/payments`),
  } as any;
}
/** An ownerless, unlisted Event with a current Game and an EventCost. */
async function seed(cost = 50) {
  const event = await prisma.event.create({
    data: { title: "Game-backed payments", location: "Pitch", dateTime: DATE, maxPlayers: 10, isPublic: false },
  });
  const game = await prisma.game.create({ data: { eventId: event.id, dateTime: GAME_DATE, status: "upcoming" } });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
  const eventCost = await prisma.eventCost.create({
    data: { eventId: event.id, totalAmount: cost, currency: "EUR" },
  });
  return { event, game, eventCost };
}
async function row(eventId: string, gameId: string, name: string, status = "pending", amount = 5) {
  const eventPlayer = await prisma.eventPlayer.create({ data: { eventId, name } });
  await prisma.gameParticipant.create({ data: { gameId, eventPlayerId: eventPlayer.id, order: 0 } });
  return prisma.gamePayment.create({
    data: { gameId, eventPlayerId: eventPlayer.id, playerName: name, amount, status, paidAt: status === "paid" ? DATE : null },
  });
}
beforeEach(async () => {
  resetApiRateLimitStore();
  await prisma.monthlySubscription.deleteMany();
  await prisma.walletTransaction.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.game.deleteMany();
  await prisma.playerPayment.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.player.deleteMany();
  await prisma.oauthAccessToken.deleteMany();
  await prisma.oauthClient.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});
it("GET /payments returns GamePayment rows and ignores a stale PlayerPayment row", async () => {
  const { event, game, eventCost } = await seed();
  await row(event.id, game.id, "Alice", "paid", 8);
  await row(event.id, game.id, "Bob", "pending", 8);
  await prisma.playerPayment.create({ data: { eventCostId: eventCost.id, playerName: "Legacy", amount: 8, status: "paid" } });
  const body = await (await getPayments(ctx(event.id))).json();
  expect(body.payments.map((p: { playerName: string }) => p.playerName).sort()).toEqual(["Alice", "Bob"]);
  expect(body.summary).toMatchObject({ paidCount: 1, pendingCount: 1, totalCount: 2, paidAmount: 8 });
});
it("PUT /payments updates the GamePayment row and leaves the legacy row untouched", async () => {
  const { event, game, eventCost } = await seed();
  const gamePayment = await row(event.id, game.id, "Alice");
  const legacy = await prisma.playerPayment.create({
    data: { eventCostId: eventCost.id, playerName: "Alice", amount: 5, status: "pending" },
  });
  expect((await updatePayment(ctx(event.id, "PUT", { playerName: "Alice", status: "paid", method: "cash" }))).status).toBe(200);
  const updated = await prisma.gamePayment.findUniqueOrThrow({ where: { id: gamePayment.id } });
  expect(updated).toMatchObject({ status: "paid", method: "cash" });
  expect(updated.paidAt).not.toBeNull();
  expect(await prisma.playerPayment.findUniqueOrThrow({ where: { id: legacy.id } })).toMatchObject({ status: "pending", method: null });
  expect((await updatePayment(ctx(event.id, "PUT", { playerName: "Nobody", status: "paid" }))).status).toBe(404);
});
it("PUT /payments/bulk settles the current Game's roll only", async () => {
  const { event, game, eventCost } = await seed();
  await row(event.id, game.id, "A", "pending");
  await row(event.id, game.id, "B", "sent");
  await row(event.id, game.id, "C", "paid");
  await prisma.playerPayment.create({ data: { eventCostId: eventCost.id, playerName: "Legacy", amount: 5 } });
  const res = await bulkUpdatePayments(ctx(event.id, "PUT"));
  expect((await res.json()).updated).toBe(2);
  const rows = await prisma.gamePayment.findMany({ where: { gameId: game.id } });
  expect(rows.every((r) => r.status === "paid" && r.paidAt !== null)).toBe(true);
  expect((await prisma.playerPayment.findFirstOrThrow({ where: { eventCostId: eventCost.id } })).status).toBe("pending");
});
/** One linked player on the current Game, priced by a "this game only" override. */
async function seedLinkedPlayer(eventId: string, gameId: string, cost: number) {
  const user = await prisma.user.create({ data: { id: "gate-user", name: "Alice", email: "alice@example.com" } });
  const alice = await prisma.eventPlayer.create({ data: { eventId, name: "Alice", userId: user.id } });
  await prisma.gameParticipant.create({ data: { gameId, eventPlayerId: alice.id, order: 0 } });
  // 200 for the ten slots is 20 each; the EventCost template still says 5.
  await prisma.game.update({ where: { id: gameId }, data: { costTotalAmount: cost, costCurrency: "EUR" } });
  await syncGamePayments(gameId, eventId);
  return user;
}
it("PUT /payments/bulk credits the Game roll's share when the game override differs from the template", async () => {
  const { event, game } = await seed(50);
  const user = await seedLinkedPlayer(event.id, game.id, 200);
  expect((await prisma.gamePayment.findFirstOrThrow({ where: { gameId: game.id, playerName: "Alice" } })).amount).toBe(20);

  await bulkUpdatePayments(ctx(event.id, "PUT"));

  const credit = await prisma.walletTransaction.findFirstOrThrow({
    where: { eventId: event.id, userId: user.id, eventInstanceId: game.id, reason: "payment_received" },
  });
  expect(credit.amountCents).toBe(2000);
  expect(await getGateBalance(event.id, "Alice")).toBe(0);
});
it("PUT /payments credits the Game roll's share when the game override differs from the template", async () => {
  const { event, game } = await seed(50);
  const user = await seedLinkedPlayer(event.id, game.id, 200);

  const res = await updatePayment(ctx(event.id, "PUT", { playerName: "Alice", status: "paid" }));
  expect(res.status).toBe(200);

  const credit = await prisma.walletTransaction.findFirstOrThrow({
    where: { eventId: event.id, userId: user.id, eventInstanceId: game.id, reason: "payment_received" },
  });
  expect(credit.amountCents).toBe(2000);
  expect(await getGateBalance(event.id, "Alice")).toBe(0);
});
async function tokenFor(userId: string) {
  const clientId = `client-${userId}-${Math.random().toString(36).slice(2, 7)}`;
  await prisma.oauthClient.create({
    data: { id: clientId, clientId, redirectUris: "https://example.com/callback" },
  });
  const token = `tok-${clientId}`;
  await prisma.oauthAccessToken.create({
    data: {
      id: `at-${clientId}`,
      token,
      clientId,
      userId,
      scopes: "manage:payments",
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  return token;
}
function ctxAs(eventId: string, token: string, body: unknown) {
  return {
    request: new Request(`http://localhost/api/events/${eventId}/payments`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }),
    params: { id: eventId },
    url: new URL(`http://localhost/api/events/${eventId}/payments`),
  } as any;
}
it("PUT /payments self-report credits the Game roll's share when the game override differs from the template", async () => {
  const { event, game } = await seed(50);
  const user = await seedLinkedPlayer(event.id, game.id, 200);
  await prisma.player.create({ data: { eventId: event.id, name: "Alice", userId: user.id, order: 0 } });
  const token = await tokenFor(user.id);

  const res = await updatePayment(ctxAs(event.id, token, { playerName: "Alice", status: "sent" }));
  expect(res.status).toBe(200);

  const credit = await prisma.walletTransaction.findFirstOrThrow({
    where: { eventId: event.id, userId: user.id, eventInstanceId: game.id, reason: "payment_self_reported" },
  });
  expect(credit.amountCents).toBe(2000);
  expect(await getGateBalance(event.id, "Alice")).toBe(0);
});
it("setEventCost writes no PlayerPayment rows and returns the Game roll", async () => {
  const { event, game } = await seed(1);
  await row(event.id, game.id, "Alice", "pending", 0);
  await row(event.id, game.id, "Bob", "pending", 0);
  const result = await setEventCost(event.id, { totalAmount: 80 });
  expect(result.payments.map((p) => p.playerName).sort()).toEqual(["Alice", "Bob"]);
  expect(result.payments.map((p) => p.amount)).toEqual([8, 8]);
  expect(await prisma.playerPayment.count({ where: { eventCost: { eventId: event.id } } })).toBe(0);
  const rows = await prisma.gamePayment.findMany({ where: { gameId: game.id, archivedAt: null } });
  expect(rows.map((r) => r.amount)).toEqual([8, 8]);
});
it("GET /cost serves the current Game's roll", async () => {
  const { event, game } = await seed();
  await row(event.id, game.id, "Alice", "paid");
  await row(event.id, game.id, "Bob");
  const body = await (await getCost(ctx(event.id))).json();
  expect(body.payments.map((p: { playerName: string }) => p.playerName).sort()).toEqual(["Alice", "Bob"]);
  expect(body.summary).toMatchObject({ paidCount: 1, totalCount: 2, paidAmount: 5 });
});
it("DELETE /cost removes the cost and clears the Game roll it stood for", async () => {
  const { event, game } = await seed();
  await row(event.id, game.id, "Alice", "paid");
  const request = new Request(`http://localhost/api/events/${event.id}/cost`, { method: "DELETE" });
  const res = await deleteCost({ request, params: { id: event.id }, url: new URL(request.url) } as any);
  expect(res.status).toBe(200);
  expect(await prisma.gamePayment.count({ where: { game: { eventId: event.id } } })).toBe(0);
});
it("setEventCost leaves an existing legacy PlayerPayment row untouched for a current-Game Event", async () => {
  const { event, eventCost } = await seed();
  const legacy = await prisma.playerPayment.create({
    data: { eventCostId: eventCost.id, playerName: "Legacy", amount: 5, status: "paid" },
  });
  for (const scope of ["this_game", "all_future"] as const) {
    await setEventCost(event.id, { totalAmount: 80, scope });
    expect(await prisma.playerPayment.findUniqueOrThrow({ where: { id: legacy.id } })).toMatchObject({ status: "paid" });
  }
});
it("DELETE /cost clears the current Game's roll and ledger but never a played Game's frozen history", async () => {
  const { event, game } = await seed();
  const played = await prisma.game.create({ data: { eventId: event.id, dateTime: DATE, status: "played" } });
  const user = await prisma.user.create({ data: { id: "user1", name: "Payer", email: "payer@example.com" } });
  await prisma.game.update({ where: { id: game.id }, data: { costTotalAmount: 80, costCurrency: "EUR" } });
  await row(event.id, game.id, "Now");
  const frozen = await row(event.id, played.id, "Then", "paid", 5);
  const ledger = (gameId: string) => [
    prisma.walletTransaction.create({
      data: {
        eventId: event.id, userId: user.id, amountCents: 500, currency: "EUR",
        direction: "debit", reason: "per_game_share", eventInstanceId: gameId,
      },
    }),
    prisma.walletTransaction.create({
      data: {
        eventId: event.id, userId: user.id, amountCents: 500, currency: "EUR",
        direction: "credit", reason: "payment_received", statusAfter: "paid",
        markedById: "payer-auto", eventInstanceId: gameId,
      },
    }),
  ];
  await prisma.$transaction(ledger(game.id));
  await prisma.$transaction(ledger(played.id));
  const request = new Request(`http://localhost/api/events/${event.id}/cost`, { method: "DELETE" });
  const res = await deleteCost({ request, params: { id: event.id }, url: new URL(request.url) } as any);
  expect(res.status).toBe(200);
  expect(await prisma.eventCost.count({ where: { eventId: event.id } })).toBe(0);
  // A played Game's rows and ledger are frozen history the history surface reads.
  expect(await prisma.gamePayment.count({ where: { id: frozen.id } })).toBe(1);
  expect(await prisma.walletTransaction.count({ where: { eventInstanceId: played.id } })).toBe(2);
  // The live current Game's roll, its ledger and its cost override are gone.
  expect(await prisma.gamePayment.count({ where: { gameId: game.id } })).toBe(0);
  expect(await prisma.walletTransaction.count({ where: { eventInstanceId: game.id } })).toBe(0);
  expect((await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).costTotalAmount).toBeNull();
});
it("DELETE /cost returns a Game Unit redeemed to cover the live Game's charge", async () => {
  const { event, game } = await seed();
  const user = await prisma.user.create({ data: { id: "unit-user", name: "Ana", email: "ana@example.com" } });
  // One unit earned on an earlier game, spent on this Game's share.
  await prisma.walletTransaction.create({
    data: { eventId: event.id, userId: user.id, amountCents: 0, currency: "EUR", direction: "credit", gameUnits: 1, reason: "missed_game_credit" },
  });
  await prisma.walletTransaction.create({
    data: { eventId: event.id, userId: user.id, amountCents: 500, currency: "EUR", direction: "debit", reason: "per_game_share", eventInstanceId: game.id },
  });
  await prisma.walletTransaction.create({
    data: { eventId: event.id, userId: user.id, amountCents: 0, currency: "EUR", direction: "credit", gameUnits: -1, reason: "credit_redeemed", eventInstanceId: game.id },
  });
  // A payment the payer confirmed by hand: the money did arrive, so it is not
  // part of the automatic charge reversal.
  await prisma.walletTransaction.create({
    data: { eventId: event.id, userId: user.id, amountCents: 500, currency: "EUR", direction: "credit", reason: "payment_received", eventInstanceId: game.id },
  });
  const availableUnits = async () => {
    const txs = await prisma.walletTransaction.findMany({ where: { eventId: event.id, userId: user.id } });
    return computeAvailableUnits(txs as unknown as WalletTx[]);
  };
  expect(await availableUnits()).toBe(0); // the earned unit is tied up in this Game's share

  const request = new Request(`http://localhost/api/events/${event.id}/cost`, { method: "DELETE" });
  const res = await deleteCost({ request, params: { id: event.id }, url: new URL(request.url) } as any);
  expect(res.status).toBe(200);

  // The charge the unit covered is gone, so the unit is available again.
  expect(await availableUnits()).toBe(1);
  // Append-only ledger: the redemption stays, the return is a compensating row.
  expect(await prisma.walletTransaction.count({ where: { eventInstanceId: game.id, reason: "credit_redeemed" } })).toBe(1);
  // A human-recorded payment survives; only the automatic charge is reversed.
  expect(await prisma.walletTransaction.count({ where: { eventInstanceId: game.id, reason: "payment_received", markedById: null } })).toBe(1);
});
it("DELETE /cost reverses the self-reported credit along with the charge it answered", async () => {
  const { event, game } = await seed(50);
  const user = await seedLinkedPlayer(event.id, game.id, 200);
  // The player self-reports the 20.00 roll share, which clears the gate (ADR 0006).
  await prisma.walletTransaction.create({
    data: {
      eventId: event.id, userId: user.id, amountCents: 2000, currency: "EUR",
      direction: "credit", reason: "payment_self_reported", statusAfter: "sent",
      eventInstanceId: game.id,
      idempotencyKey: `selfreported:${event.id}:${user.id}:${game.id}`,
    },
  });
  expect(await getGateBalance(event.id, "Alice")).toBe(0);

  const request = new Request(`http://localhost/api/events/${event.id}/cost`, { method: "DELETE" });
  const res = await deleteCost({ request, params: { id: event.id }, url: new URL(request.url) } as any);
  expect(res.status).toBe(200);

  // Re-setting the cost charges the roll again: a credit left behind by the
  // delete would clear that new share without money arriving.
  await setEventCost(event.id, { totalAmount: 200 });
  expect(await getGateBalance(event.id, "Alice")).toBe(20);

  // The claim goes with the roll it was made against.
  expect(await prisma.walletTransaction.count({
    where: { eventInstanceId: game.id, reason: "payment_self_reported" },
  })).toBe(0);
});
it("DELETE /cost keeps a Game whose kickoff has passed even when its stored status is still upcoming", async () => {
  const { event, game } = await seed();
  // The Game finished, but nothing synced the stored status past `upcoming`.
  await prisma.game.update({
    where: { id: game.id },
    data: { dateTime: new Date(Date.now() - 3 * 3_600_000), costTotalAmount: 80, costCurrency: "EUR" },
  });
  const frozen = await row(event.id, game.id, "Then", "paid", 5);
  const user = await prisma.user.create({ data: { id: "past-user", name: "Payer", email: "payer-past@example.com" } });
  const debit = await prisma.walletTransaction.create({
    data: {
      eventId: event.id, userId: user.id, amountCents: 500, currency: "EUR",
      direction: "debit", reason: "per_game_share", eventInstanceId: game.id,
    },
  });

  const request = new Request(`http://localhost/api/events/${event.id}/cost`, { method: "DELETE" });
  const res = await deleteCost({ request, params: { id: event.id }, url: new URL(request.url) } as any);
  expect(res.status).toBe(200);

  // A played Game's roll, charge and cost override are frozen history.
  expect(await prisma.gamePayment.count({ where: { id: frozen.id } })).toBe(1);
  expect(await prisma.walletTransaction.count({ where: { id: debit.id } })).toBe(1);
  expect((await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).costTotalAmount).toBe(80);
});
it("DELETE /cost after cancelling the current Game does not return its Game Unit a second time", async () => {
  const { event, game } = await seed();
  const startsAt = new Date(Date.now() + 86_400_000);
  await prisma.event.update({ where: { id: event.id }, data: { dateTime: startsAt } });
  await prisma.game.update({ where: { id: game.id }, data: { dateTime: startsAt } });
  const user = await prisma.user.create({ data: { id: "unit-user", name: "Ana", email: "ana@example.com" } });
  await row(event.id, game.id, "Ana");
  // One earned unit, spent on the current Game's share.
  await prisma.walletTransaction.create({
    data: { eventId: event.id, userId: user.id, amountCents: 0, currency: "EUR", direction: "credit", gameUnits: 1, reason: "missed_game_credit" },
  });
  await prisma.walletTransaction.create({
    data: { eventId: event.id, userId: user.id, amountCents: 500, currency: "EUR", direction: "debit", reason: "per_game_share", eventInstanceId: game.id },
  });
  await prisma.walletTransaction.create({
    data: { eventId: event.id, userId: user.id, amountCents: 0, currency: "EUR", direction: "credit", gameUnits: -1, reason: "credit_redeemed", eventInstanceId: game.id },
  });
  const availableUnits = async () => {
    const txs = await prisma.walletTransaction.findMany({ where: { eventId: event.id, userId: user.id } });
    return computeAvailableUnits(txs as unknown as WalletTx[]);
  };
  expect(await availableUnits()).toBe(0);

  // Cancelling already returned the unit under the cancel branch's own key.
  await cancelCurrentGame(event.id, { id: null, name: null });
  expect(await availableUnits()).toBe(1);

  const request = new Request(`http://localhost/api/events/${event.id}/cost`, { method: "DELETE" });
  const res = await deleteCost({ request, params: { id: event.id }, url: new URL(request.url) } as any);
  expect(res.status).toBe(200);

  // Removing the cost must not return the same unit again: one earned unit
  // cannot cover two games.
  expect(await availableUnits()).toBe(1);
});
it("cancelling after DELETE /cost does not return the same Game Unit a second time", async () => {
  const { event, game } = await seed();
  const startsAt = new Date(Date.now() + 86_400_000);
  await prisma.event.update({ where: { id: event.id }, data: { dateTime: startsAt } });
  await prisma.game.update({ where: { id: game.id }, data: { dateTime: startsAt } });
  const user = await prisma.user.create({ data: { id: "unit-user-mirror", name: "Ana", email: "ana-mirror@example.com" } });
  await row(event.id, game.id, "Ana");
  // One earned unit, spent on the current Game's share.
  await prisma.walletTransaction.create({
    data: { eventId: event.id, userId: user.id, amountCents: 0, currency: "EUR", direction: "credit", gameUnits: 1, reason: "missed_game_credit" },
  });
  await prisma.walletTransaction.create({
    data: { eventId: event.id, userId: user.id, amountCents: 500, currency: "EUR", direction: "debit", reason: "per_game_share", eventInstanceId: game.id },
  });
  await prisma.walletTransaction.create({
    data: { eventId: event.id, userId: user.id, amountCents: 0, currency: "EUR", direction: "credit", gameUnits: -1, reason: "credit_redeemed", eventInstanceId: game.id },
  });
  const availableUnits = async () => {
    const txs = await prisma.walletTransaction.findMany({ where: { eventId: event.id, userId: user.id } });
    return computeAvailableUnits(txs as unknown as WalletTx[]);
  };
  expect(await availableUnits()).toBe(0);

  // DELETE returns the unit while the Game is still live; the Game itself is
  // not cancelled, so the owner can still cancel it afterwards.
  const request = new Request(`http://localhost/api/events/${event.id}/cost`, { method: "DELETE" });
  const res = await deleteCost({ request, params: { id: event.id }, url: new URL(request.url) } as any);
  expect(res.status).toBe(200);
  expect(await availableUnits()).toBe(1);

  await cancelCurrentGame(event.id, { id: null, name: null });

  // The mirror order must not return the same unit again: one earned unit
  // cannot cover two games.
  expect(await availableUnits()).toBe(1);
  expect(await prisma.walletTransaction.count({
    where: { eventId: event.id, eventInstanceId: game.id, reason: "credit_restored" },
  })).toBe(1);
});
it("syncPaymentsForEvent reconciles the Game roll and writes no PlayerPayment rows", async () => {
  const { event, game } = await seed();
  await row(event.id, game.id, "Alice");
  await row(event.id, game.id, "Bob");
  await prisma.gamePayment.deleteMany({ where: { gameId: game.id } });
  await syncPaymentsForEvent(event.id);
  const rows = await prisma.gamePayment.findMany({ where: { gameId: game.id }, orderBy: { playerName: "asc" } });
  expect(rows.map((r) => r.playerName)).toEqual(["Alice", "Bob"]);
  expect(rows.every((r) => r.amount === 5)).toBe(true);
  expect(await prisma.playerPayment.count({ where: { eventCost: { eventId: event.id } } })).toBe(0);
});
/** A roster identity on the current Game with no payment row yet. */
async function roster(eventId: string, gameId: string, name: string, userId: string | null = null) {
  const ep = await prisma.eventPlayer.create({ data: { eventId, name, userId } });
  await prisma.gameParticipant.create({ data: { gameId, eventPlayerId: ep.id, order: 0 } });
  return ep;
}
it("recordPerGameShare writes the current Game's GamePayment and returns its id", async () => {
  const { event, game } = await seed();
  const alice = await roster(event.id, game.id, "Alice");
  const result = await recordPerGameShare({ eventId: event.id, playerName: "Alice", userId: null, eventInstanceDate: GAME_DATE });
  expect(result).toMatchObject({ mode: "per_game", amountCents: 500, netPlayerPaymentCents: 500, creditRedeemed: 0 });
  const rollRow = await prisma.gamePayment.findFirstOrThrow({ where: { gameId: game.id, eventPlayerId: alice.id } });
  expect(result.gamePaymentId).toBe(rollRow.id);
  expect(rollRow).toMatchObject({ playerName: "Alice", amount: 5, status: "pending" });
  expect(await prisma.walletTransaction.count({ where: { eventId: event.id, eventInstanceId: game.id, reason: "per_game_share" } })).toBe(1);
  expect(await prisma.playerPayment.count({ where: { eventCost: { eventId: event.id } } })).toBe(0);
});
it("recordPerGameShare monthly-covered writes a zero paid GamePayment row and no ledger rows", async () => {
  const { event, game } = await seed();
  const user = await prisma.user.create({ data: { id: "monthly-user", name: "Alice", email: "monthly-alice@example.com" } });
  const alice = await roster(event.id, game.id, "Alice", user.id);
  await prisma.monthlySubscription.create({
    data: {
      eventId: event.id, userId: user.id, mode: "monthly",
      windowStart: new Date("2026-06-01T00:00:00Z"), windowEnd: new Date("2026-07-01T00:00:00Z"),
      feeCents: 2000, gamesCovered: 5, status: "active",
    },
  });
  const result = await recordPerGameShare({ eventId: event.id, playerName: "Alice", userId: user.id, eventInstanceDate: DATE });
  expect(result).toMatchObject({ mode: "monthly", amountCents: 0, creditRedeemed: 0 });
  const rollRow = await prisma.gamePayment.findFirstOrThrow({ where: { gameId: game.id, eventPlayerId: alice.id } });
  expect(result.gamePaymentId).toBe(rollRow.id);
  expect(rollRow).toMatchObject({ amount: 0, status: "paid" });
  expect(rollRow.paidAt).not.toBeNull();
  expect(await prisma.walletTransaction.count({ where: { eventId: event.id } })).toBe(0);
  expect(await prisma.playerPayment.count({ where: { eventCost: { eventId: event.id } } })).toBe(0);
});
it("recordPerGameShare credit-redeemed writes a zero paid GamePayment row", async () => {
  const { event, game } = await seed();
  const user = await prisma.user.create({ data: { id: "credit-user", name: "Alice", email: "credit-alice@example.com" } });
  const alice = await roster(event.id, game.id, "Alice", user.id);
  await prisma.walletTransaction.create({
    data: {
      eventId: event.id, userId: user.id, amountCents: 500, currency: "EUR",
      direction: "credit", gameUnits: 1, reason: "missed_game_credit", eventInstanceId: "prior-game", idempotencyKey: "credit-k1",
    },
  });
  const result = await recordPerGameShare({ eventId: event.id, playerName: "Alice", userId: user.id, eventInstanceDate: GAME_DATE });
  expect(result).toMatchObject({ mode: "per_game", amountCents: 500, netPlayerPaymentCents: 0, creditRedeemed: 1 });
  const rollRow = await prisma.gamePayment.findFirstOrThrow({ where: { gameId: game.id, eventPlayerId: alice.id } });
  expect(result.gamePaymentId).toBe(rollRow.id);
  expect(rollRow).toMatchObject({ amount: 0, status: "paid" });
  expect(await prisma.walletTransaction.count({ where: { eventId: event.id, reason: "credit_redeemed", eventInstanceId: game.id } })).toBe(1);
  expect(await prisma.playerPayment.count({ where: { eventCost: { eventId: event.id } } })).toBe(0);
});
it("recordPerGameShare on a current-Game Event with no roster player fails before any money moves", async () => {
  const { event, game } = await seed();
  await expect(recordPerGameShare({ eventId: event.id, playerName: "Ghost", userId: null, eventInstanceDate: GAME_DATE })).rejects.toThrow(/No roster player "Ghost"/);
  expect(await prisma.walletTransaction.count({ where: { eventId: event.id } })).toBe(0);
  expect(await prisma.gamePayment.count({ where: { gameId: game.id } })).toBe(0);
  expect(await prisma.playerPayment.count({ where: { eventCost: { eventId: event.id } } })).toBe(0);
});
it("recordPerGameShare on a pre-Game Event keeps the legacy PlayerPayment row and returns no GamePayment id", async () => {
  const event = await prisma.event.create({ data: { title: "Pre-game", location: "Pitch", dateTime: DATE, maxPlayers: 10, isPublic: false } });
  const eventCost = await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 50, currency: "EUR" } });
  await prisma.player.create({ data: { eventId: event.id, name: "Alice", order: 0 } });
  const result = await recordPerGameShare({ eventId: event.id, playerName: "Alice", userId: null, eventInstanceDate: DATE });
  expect(result.gamePaymentId).toBeNull();
  expect(await prisma.playerPayment.findUniqueOrThrow({ where: { eventCostId_playerName: { eventCostId: eventCost.id, playerName: "Alice" } } }))
    .toMatchObject({ amount: 5, status: "pending" });
});
