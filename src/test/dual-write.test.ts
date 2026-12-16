import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn(),
  checkOwnership: vi.fn(),
}));

import { getSession, checkOwnership } from "~/lib/auth.helpers.server";
const mockGetSession = vi.mocked(getSession);
const mockCheckOwnership = vi.mocked(checkOwnership);

import { PATCH } from "~/pages/api/events/[id]/history/[historyId]";
import { settleShare, syncGamePayments } from "~/lib/settlement.server";
import { getOutstandingBalance, getGateBalance } from "~/lib/balance.server";
import { POST as POST_HISTORY } from "~/pages/api/events/[id]/history/index";
import { PUT as PUT_TEAMS } from "~/pages/api/events/[id]/teams";
import { POST as POST_RANDOMIZE } from "~/pages/api/events/[id]/randomize";
import { POST as POST_APPROVE_ELO } from "~/pages/api/events/[id]/history/[historyId]/approve-elo";

function ctx(params: Record<string, string>, body?: unknown, method = "PATCH") {
  const request = new Request("http://localhost/api/test", {
    method,
    headers: { "content-type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { request, params } as any;
}

async function seedUser(name = "Owner") {
  return prisma.user.create({
    data: { id: `u-${name}-${Math.random().toString(36).slice(2, 8)}`, name, email: `${name.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}@t.com`, emailVerified: true },
  });
}

async function seedEvent(overrides: Record<string, unknown> = {}) {
  const owner = await seedUser();
  return prisma.event.create({
    data: {
      title: "Dual Write",
      location: "Pitch",
      dateTime: new Date(Date.now() - 3600_000),
      durationMinutes: 90,
      sport: "Soccer",
      maxPlayers: 10,
      teamOneName: "Reds",
      teamTwoName: "Blues",
      ownerId: owner.id,
      ...overrides,
    },
  });
}

async function seedGame(eventId: string, overrides: Record<string, unknown> = {}) {
  return prisma.game.create({
    data: {
      eventId,
      dateTime: new Date(Date.now() - 3600_000),
      status: "played",
      teamOneName: "Reds",
      teamTwoName: "Blues",
      ...overrides,
    },
  });
}

async function seedHistory(eventId: string, overrides: Record<string, unknown> = {}) {
  return prisma.gameHistory.create({
    data: {
      eventId,
      dateTime: new Date(Date.now() - 3600_000),
      status: "played",
      teamOneName: "Reds",
      teamTwoName: "Blues",
      teamsSnapshot: JSON.stringify([
        { team: "Reds", players: [{ name: "Alice", order: 0, slot: 0 }, { name: "Bob", order: 1, slot: 1 }] },
        { team: "Blues", players: [{ name: "Cara", order: 0, slot: 0 }, { name: "Dan", order: 1, slot: 1 }] },
      ]),
      ...overrides,
    },
  });
}

async function seedRoster(eventId: string, gameId: string, names: string[]) {
  const rows: string[] = [];
  for (const name of names) {
    const ep = await prisma.eventPlayer.upsert({
      where: { eventId_name: { eventId, name } },
      create: { eventId, name },
      update: {},
    });
    await prisma.gameParticipant.upsert({
      where: { gameId_eventPlayerId: { gameId, eventPlayerId: ep.id } },
      create: { gameId, eventPlayerId: ep.id, order: rows.length, status: "active" },
      update: {},
    });
    rows.push(ep.id);
  }
  return rows;
}

async function linkUsers(entries: Array<[string, string]>) {
  for (const [name, epId] of entries) {
    await prisma.eventPlayer.update({ where: { id: epId }, data: { userId: (await seedUser(name)).id } });
  }
}

beforeEach(async () => {
  vi.clearAllMocks();
  const owner = { id: "owner-1", name: "Owner", email: "owner@t.com" };
  mockGetSession.mockResolvedValue({ user: owner } as any);
  mockCheckOwnership.mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: owner } } as any);
  await resetApiRateLimitStore();
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.mvpVote.deleteMany();
  await prisma.matchEvent.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.walletTransaction.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.teamMember.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

// ── score/status/isFriendly PATCH → Game ────────────────────────────────────

describe("history PATCH dual-write to Game", () => {
  it("mirrors scoreOne/scoreTwo to the Game row", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id);

    const res = await PATCH(ctx({ id: event.id, historyId: game.id }, { scoreOne: 3, scoreTwo: 1 }));
    expect(res.status).toBe(200);

    const updated = await prisma.game.findUnique({ where: { id: game.id } });
    expect(updated!.scoreOne).toBe(3);
    expect(updated!.scoreTwo).toBe(1);
  });

  it("mirrors status=cancelled to the Game row resolved by occurrence dateTime", async () => {
    const event = await seedEvent();
    const history = await seedHistory(event.id);
    const game = await seedGame(event.id, { dateTime: history.dateTime });

    const res = await PATCH(ctx({ id: event.id, historyId: history.id }, { status: "cancelled" }));
    expect(res.status).toBe(200);

    const updated = await prisma.game.findUnique({ where: { id: game.id } });
    expect(updated!.status).toBe("cancelled");
  });

  it("mirrors scoreSets to the Game row for tennis events", async () => {
    const event = await seedEvent({ sport: "Tennis" });
    const history = await seedHistory(event.id);
    const game = await seedGame(event.id, { dateTime: history.dateTime });
    const sets = [
      { teamOne: 6, teamTwo: 4 },
      { teamOne: 3, teamTwo: 6 },
      { teamOne: 7, teamTwo: 6 },
    ];

    const res = await PATCH(ctx({ id: event.id, historyId: history.id }, { scoreSets: sets }));
    expect(res.status).toBe(200);

    const updated = await prisma.game.findUnique({ where: { id: game.id } });
    expect(updated!.scoreSets).toBe(JSON.stringify(sets));
    expect(updated!.scoreOne).toBe(2);
    expect(updated!.scoreTwo).toBe(1);
  });

  it("mirrors isFriendly toggle to the Game row", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id);

    const res = await PATCH(ctx({ id: event.id, historyId: game.id }, { isFriendly: true }));
    expect(res.status).toBe(200);

    const updated = await prisma.game.findUnique({ where: { id: game.id } });
    expect(updated!.isFriendly).toBe(true);
  });

  it("syncs GameParticipant team/slot and Game team names + formations from teamsSnapshot edit", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id);
    await seedRoster(event.id, game.id, ["Alice", "Bob", "Cara", "Dan"]);

    const snapshot = [
      { team: "Crimson", formation: "4-4-2", players: [{ name: "Alice", order: 0, slot: 1 }, { name: "Dan", order: 1, slot: null }] },
      { team: "Azure", formation: "3-5-2", players: [{ name: "Bob", order: 0, slot: 0 }, { name: "Cara", order: 1, slot: 2 }] },
    ];

    const res = await PATCH(ctx({ id: event.id, historyId: game.id }, { teamsSnapshot: snapshot }));
    expect(res.status).toBe(200);

    const updated = await prisma.game.findUnique({ where: { id: game.id } });
    expect(updated!.teamOneName).toBe("Crimson");
    expect(updated!.teamTwoName).toBe("Azure");
    expect(updated!.teamOneFormation).toBe("4-4-2");
    expect(updated!.teamTwoFormation).toBe("3-5-2");

    const alice = await prisma.gameParticipant.findFirst({
      where: { gameId: game.id, eventPlayer: { name: "Alice" } },
    });
    expect(alice!.team).toBe("Crimson");
    expect(alice!.slot).toBe(1);

    const cara = await prisma.gameParticipant.findFirst({
      where: { gameId: game.id, eventPlayer: { name: "Cara" } },
    });
    expect(cara!.team).toBe("Azure");
    expect(cara!.slot).toBe(2);
  });

  it("mirrors paymentsSnapshot edits to GamePayment rows", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id);
    await seedRoster(event.id, game.id, ["Alice", "Bob"]);
    const history = await seedHistory(event.id, { id: game.id, dateTime: game.dateTime });

    const payments = [
      { playerName: "Alice", amount: 12.5, status: "paid", method: "cash" },
      { playerName: "Bob", amount: 12.5, status: "pending" },
    ];

    const res = await PATCH(ctx({ id: event.id, historyId: history.id }, { paymentsSnapshot: payments }));
    expect(res.status).toBe(200);

    const alicePay = await prisma.gamePayment.findFirst({
      where: { gameId: game.id, eventPlayer: { name: "Alice" } },
    });
    expect(alicePay).not.toBeNull();
    expect(alicePay!.amount).toBe(12.5);
    expect(alicePay!.status).toBe("paid");
    expect(alicePay!.method).toBe("cash");

    const bobPay = await prisma.gamePayment.findFirst({
      where: { gameId: game.id, eventPlayer: { name: "Bob" } },
    });
    expect(bobPay).not.toBeNull();
    expect(bobPay!.status).toBe("pending");
  });

  it("re-syncs GamePayment after a teamsSnapshot edit, reviving players a stale sync archived", async () => {
    // A team move used to append players after the bench and archive their
    // GamePayment rows. Editing the teams on the history page must reconcile
    // the payment roll with the lineup the edit just wrote.
    const event = await seedEvent({ maxPlayers: 4 });
    const game = await seedGame(event.id, { status: "played" });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await seedRoster(event.id, game.id, ["Alice", "Bob", "Cara", "Dan"]);
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 20, currency: "EUR" } });
    const snapshot = [
      { team: "Reds", players: [{ name: "Alice", order: 0 }, { name: "Bob", order: 1 }] },
      { team: "Blues", players: [{ name: "Cara", order: 0 }, { name: "Dan", order: 1 }] },
    ];
    const history = await seedHistory(event.id, {
      id: game.id,
      dateTime: game.dateTime,
      teamsSnapshot: JSON.stringify(snapshot),
    });
    await syncGamePayments(game.id, event.id);
    // The bug: two lineup players were archived even though they played.
    await prisma.gamePayment.updateMany({
      where: { gameId: game.id, playerName: { in: ["Cara", "Dan"] } },
      data: { archivedAt: new Date() },
    });
    expect(await prisma.gamePayment.count({ where: { gameId: game.id, archivedAt: null } })).toBe(2);

    const res = await PATCH(ctx({ id: event.id, historyId: history.id }, { teamsSnapshot: snapshot }));
    expect(res.status).toBe(200);

    const active = await prisma.gamePayment.findMany({
      where: { gameId: game.id, archivedAt: null },
      orderBy: { playerName: "asc" },
    });
    expect(active.map((r) => r.playerName)).toEqual(["Alice", "Bob", "Cara", "Dan"]);
  });

  it("a teams edit lands only on the Game and clears the frozen snapshot residue (#2341)", async () => {
    const event = await seedEvent({ maxPlayers: 4 });
    const game = await seedGame(event.id, { status: "played" });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await seedRoster(event.id, game.id, ["Alice", "Bob", "Cara", "Dan"]);
    const opening = [
      { team: "Reds", players: [{ name: "Alice", order: 0 }, { name: "Bob", order: 1 }] },
      { team: "Blues", players: [{ name: "Cara", order: 0 }, { name: "Dan", order: 1 }] },
    ];
    const history = await seedHistory(event.id, {
      id: game.id,
      dateTime: game.dateTime,
      teamsSnapshot: JSON.stringify(opening),
    });

    const swapped = [
      { team: "Reds", players: [{ name: "Alice", order: 0 }, { name: "Cara", order: 1 }] },
      { team: "Blues", players: [{ name: "Bob", order: 0 }, { name: "Dan", order: 1 }] },
    ];
    const res = await PATCH(ctx({ id: event.id, historyId: history.id }, { teamsSnapshot: swapped }));
    expect(res.status).toBe(200);

    // The stored snapshot is gone (served reads derive it from the Game)…
    const stored = await prisma.gameHistory.findUniqueOrThrow({ where: { id: history.id } });
    expect(stored.teamsSnapshot).toBeNull();
    // …the Game carries the edit…
    const cara = await prisma.gameParticipant.findFirst({
      where: { gameId: game.id, eventPlayer: { name: "Cara" } },
    });
    expect(cara!.team).toBe("Reds");
    // …and the response serves the new sides without resurrecting the residue.
    const body = await res.json();
    const served = JSON.parse(body.teamsSnapshot) as Array<{ players: Array<{ name: string }> }>;
    expect(served[0].players.map((p) => p.name)).toEqual(["Alice", "Cara"]);
  });

  it("posts a per_game_share debit when a teams edit revives a player on a played game", async () => {
    // #1724: a played game re-syncs GamePayment rows on a teams edit, but the
    // ledger charge was skipped for played games. A revived/added player then
    // showed a roll row while Home, the balance summary and the join gate read
    // zero from the ledger. The debit must be posted at the frozen row amount,
    // idempotently, without rewriting an already-charged player's debit.
    const event = await seedEvent({ maxPlayers: 4 });
    const game = await seedGame(event.id, { status: "upcoming" });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [aliceId, bobId, caraId, danId] = await seedRoster(event.id, game.id, ["Alice", "Bob", "Cara", "Dan"]);
    await linkUsers([["Alice", aliceId], ["Bob", bobId], ["Cara", caraId], ["Dan", danId]]);
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 20, currency: "EUR" } });

    const opening = [
      { team: "Reds", players: [{ name: "Alice", order: 0 }, { name: "Bob", order: 1 }] },
      { team: "Blues", players: [] as { name: string; order: number }[] },
    ];
    const history = await seedHistory(event.id, {
      id: game.id,
      dateTime: game.dateTime,
      teamsSnapshot: JSON.stringify(opening),
    });
    await syncGamePayments(game.id, event.id);
    // The played game already charged the opening lineup.
    await prisma.game.update({ where: { id: game.id }, data: { status: "played" } });
    // Cara's row was archived by an earlier sync while the game was played, so
    // she never received a debit; Dan was never in the opening lineup.
    await prisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: caraId, playerName: "Cara", amount: 5, status: "pending", archivedAt: new Date() },
    });
    const aliceDebitsBefore = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, reason: "per_game_share", direction: "debit", eventInstanceId: game.id, userId: (await prisma.eventPlayer.findUniqueOrThrow({ where: { id: aliceId } })).userId! },
    });
    expect(aliceDebitsBefore).toHaveLength(1);

    // Bob already settled his share on this played game.
    await settleShare(event.id, game.id, bobId, "owner-1");
    const bobUserId = (await prisma.eventPlayer.findUniqueOrThrow({ where: { id: bobId } })).userId!;
    const bobDebitsBefore = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, reason: "per_game_share", direction: "debit", eventInstanceId: game.id, userId: bobUserId },
    });
    expect(bobDebitsBefore).toHaveLength(1);

    const restored = [
      { team: "Reds", players: [{ name: "Alice", order: 0 }, { name: "Bob", order: 1 }] },
      { team: "Blues", players: [{ name: "Cara", order: 0 }, { name: "Dan", order: 1 }] },
    ];
    const res = await PATCH(ctx({ id: event.id, historyId: history.id }, { teamsSnapshot: restored }));
    expect(res.status).toBe(200);

    const caraRow = await prisma.gamePayment.findMany({ where: { gameId: game.id, eventPlayerId: caraId, archivedAt: null } });
    expect(caraRow).toHaveLength(1);
    const caraUserId = (await prisma.eventPlayer.findUniqueOrThrow({ where: { id: caraId } })).userId!;
    const caraDebits = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, reason: "per_game_share", direction: "debit", eventInstanceId: game.id, userId: caraUserId },
    });
    expect(caraDebits).toHaveLength(1);
    expect(caraDebits[0].amountCents).toBe(500);

    // Already-charged player untouched: one debit, same amount.
    const aliceDebitsAfter = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, reason: "per_game_share", direction: "debit", eventInstanceId: game.id, userId: (await prisma.eventPlayer.findUniqueOrThrow({ where: { id: aliceId } })).userId! },
    });
    expect(aliceDebitsAfter).toHaveLength(1);
    expect(aliceDebitsAfter[0].amountCents).toBe(aliceDebitsBefore[0].amountCents);

    // Dan is newly added, not revived, and owes the same frozen share.
    const danUserId = (await prisma.eventPlayer.findUniqueOrThrow({ where: { id: danId } })).userId!;
    expect(await prisma.gamePayment.count({ where: { gameId: game.id, eventPlayerId: danId, archivedAt: null } })).toBe(1);
    const danDebits = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, reason: "per_game_share", direction: "debit", eventInstanceId: game.id, userId: danUserId },
    });
    expect(danDebits).toHaveLength(1);
    expect(danDebits[0].amountCents).toBe(500);

    // A paid player's debit is not posted again: same count and amount, and the
    // payment still clears the balance.
    const bobDebitsAfter = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, reason: "per_game_share", direction: "debit", eventInstanceId: game.id, userId: bobUserId },
    });
    expect(bobDebitsAfter).toHaveLength(1);
    expect(bobDebitsAfter[0].amountCents).toBe(bobDebitsBefore[0].amountCents);
    expect((await getOutstandingBalance(event.id, "Bob")).amount).toBe(0);

    // The ledger-backed reads now agree with the revived roll row.
    expect((await getOutstandingBalance(event.id, "Cara")).amount).toBe(5);
    expect(await getGateBalance(event.id, "Cara")).toBe(5);

    // A second edit re-posts nothing: the ledgerKey keeps the debit idempotent.
    const again = await PATCH(ctx({ id: event.id, historyId: history.id }, { teamsSnapshot: restored }));
    expect(again.status).toBe(200);
    expect(await prisma.walletTransaction.count({
      where: { eventId: event.id, reason: "per_game_share", direction: "debit", eventInstanceId: game.id, userId: caraUserId },
    })).toBe(1);
  });

  it("does not invent ledger debt for a legacy played game with only GamePayment rows", async () => {
    // ADR 0019 §6: a game whose shares predate the ledger is corrected on its
    // GamePayment roll only. A teams edit must not post per_game_share debits
    // that turn an already-paid legacy player into a debtor.
    const event = await seedEvent({ maxPlayers: 4 });
    const game = await seedGame(event.id, { status: "played" });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [aliceId, bobId] = await seedRoster(event.id, game.id, ["Alice", "Bob"]);
    await linkUsers([["Alice", aliceId], ["Bob", bobId]]);
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 20, currency: "EUR" } });

    const snapshot = [
      { team: "Reds", players: [{ name: "Alice", order: 0 }, { name: "Bob", order: 1 }] },
    ];
    const history = await seedHistory(event.id, {
      id: game.id,
      dateTime: game.dateTime,
      teamsSnapshot: JSON.stringify(snapshot),
    });
    await prisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: aliceId, playerName: "Alice", amount: 5, status: "paid" },
    });
    await prisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: bobId, playerName: "Bob", amount: 5, status: "pending" },
    });

    const res = await PATCH(ctx({ id: event.id, historyId: history.id }, { teamsSnapshot: snapshot }));
    expect(res.status).toBe(200);

    expect(await prisma.walletTransaction.count({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "per_game_share" },
    })).toBe(0);
    expect((await getOutstandingBalance(event.id, "Alice")).amount).toBe(0);
    expect(await getGateBalance(event.id, "Alice")).toBe(0);
    expect((await getOutstandingBalance(event.id, "Bob")).amount).toBe(5);
  });

  it("reconciles a legacy game once a cost edit has put it on the ledger", async () => {
    // Editing the cost of a past game posts cost_adjustment rows without any
    // per_game_share one. That game is no longer legacy: the next teams edit
    // must charge a player who joined later on the ledger too, or Home reads 0.
    const event = await seedEvent({ maxPlayers: 4 });
    const game = await seedGame(event.id, { status: "played" });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [aliceId, bobId] = await seedRoster(event.id, game.id, ["Alice", "Bob"]);
    await linkUsers([["Alice", aliceId], ["Bob", bobId]]);
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 20, currency: "EUR" } });

    const opening = [
      { team: "Reds", players: [{ name: "Alice", order: 0 }, { name: "Bob", order: 1 }] },
      { team: "Blues", players: [] as { name: string; order: number }[] },
    ];
    const history = await seedHistory(event.id, {
      id: game.id,
      dateTime: game.dateTime,
      teamsSnapshot: JSON.stringify(opening),
    });
    for (const id of [aliceId, bobId]) {
      await prisma.gamePayment.create({
        data: { gameId: game.id, eventPlayerId: id, playerName: id === aliceId ? "Alice" : "Bob", amount: 5, status: "pending" },
      });
    }

    const cost = await PATCH(ctx({ id: event.id, historyId: history.id }, { costTotalAmount: 24 }));
    expect(cost.status).toBe(200);
    expect(await prisma.walletTransaction.count({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "cost_adjustment" },
    })).toBeGreaterThan(0);
    expect(await prisma.walletTransaction.count({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "per_game_share" },
    })).toBe(0);

    // Cara joins the roster only after the cost edit, so the ledger has no row
    // for her when the lineup gains her name.
    const caraUser = await seedUser("Cara");
    const cara = await prisma.eventPlayer.create({
      data: { eventId: event.id, name: "Cara", userId: caraUser.id },
    });
    const withCara = [
      { team: "Reds", players: [{ name: "Alice", order: 0 }, { name: "Bob", order: 1 }] },
      { team: "Blues", players: [{ name: "Cara", order: 0 }] },
    ];
    const res = await PATCH(ctx({ id: event.id, historyId: history.id }, { teamsSnapshot: withCara }));
    expect(res.status).toBe(200);

    expect(await prisma.walletTransaction.count({
      where: { eventId: event.id, reason: "per_game_share", direction: "debit", eventInstanceId: game.id, userId: caraUser.id },
    })).toBe(1);
    expect((await getOutstandingBalance(event.id, "Cara")).amount).toBe(6);
    expect(await getGateBalance(event.id, "Cara")).toBe(6);
    expect(cara.id).toBeTruthy();

    // The same cost edit again changes nothing: the correction is a delta, so
    // repeating it must not double anyone's debt.
    const rowsBefore = await prisma.walletTransaction.count({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "cost_adjustment" },
    });
    const again = await PATCH(ctx({ id: event.id, historyId: history.id }, { costTotalAmount: 24 }));
    expect(again.status).toBe(200);
    expect(await prisma.walletTransaction.count({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "cost_adjustment" },
    })).toBe(rowsBefore);
    for (const name of ["Alice", "Bob", "Cara"]) {
      expect((await getOutstandingBalance(event.id, name)).amount, name).toBe(6);
    }
  });

  it("posts an idempotent correction credit when a played-game edit removes a charged player", async () => {
    // Removing a player must cancel their settled share with a cost_adjustment
    // credit, never by deleting the original debit. Re-adding them must post
    // the opposite correction so the restored share is owed again.
    const event = await seedEvent({ maxPlayers: 4 });
    const game = await seedGame(event.id, { status: "upcoming" });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [aliceId, bobId, caraId] = await seedRoster(event.id, game.id, ["Alice", "Bob", "Cara"]);
    await linkUsers([["Alice", aliceId], ["Bob", bobId], ["Cara", caraId]]);
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 20, currency: "EUR" } });

    const opening = [
      { team: "Reds", players: [{ name: "Alice", order: 0 }, { name: "Bob", order: 1 }] },
      { team: "Blues", players: [{ name: "Cara", order: 0 }] },
    ];
    const history = await seedHistory(event.id, {
      id: game.id,
      dateTime: game.dateTime,
      teamsSnapshot: JSON.stringify(opening),
    });
    await syncGamePayments(game.id, event.id);
    await prisma.game.update({ where: { id: game.id }, data: { status: "played" } });

    const caraUserId = (await prisma.eventPlayer.findUniqueOrThrow({ where: { id: caraId } })).userId!;
    expect(await prisma.walletTransaction.count({
      where: { eventId: event.id, reason: "per_game_share", direction: "debit", eventInstanceId: game.id, userId: caraUserId },
    })).toBe(1);

    const withoutCara = [
      { team: "Reds", players: [{ name: "Alice", order: 0 }, { name: "Bob", order: 1 }] },
      { team: "Blues", players: [] as { name: string; order: number }[] },
    ];
    const res = await PATCH(ctx({ id: event.id, historyId: history.id }, { teamsSnapshot: withoutCara }));
    expect(res.status).toBe(200);

    expect(await prisma.gamePayment.count({ where: { gameId: game.id, eventPlayerId: caraId, archivedAt: null } })).toBe(0);
    // The original debit stays; a correction credit cancels the charge.
    expect(await prisma.walletTransaction.count({
      where: { eventId: event.id, reason: "per_game_share", direction: "debit", eventInstanceId: game.id, userId: caraUserId },
    })).toBe(1);
    const corrections = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "cost_adjustment", userId: caraUserId },
    });
    expect(corrections).toHaveLength(1);
    expect(corrections[0]).toMatchObject({ direction: "credit", amountCents: 500 });
    expect((await getOutstandingBalance(event.id, "Cara")).amount).toBe(0);
    expect(await getGateBalance(event.id, "Cara")).toBe(0);
    // The original debit stays, so a cost edit must read the net charge and
    // leave the removed player alone rather than re-charging their share.
    const cost = await PATCH(ctx({ id: event.id, historyId: history.id }, { costTotalAmount: 24 }));
    expect(cost.status).toBe(200);
    expect((await getOutstandingBalance(event.id, "Cara")).amount).toBe(0);
    expect(await getGateBalance(event.id, "Cara")).toBe(0);

    // A repeated edit changes nothing: the reconciliation sees a zero net charge.
    const again = await PATCH(ctx({ id: event.id, historyId: history.id }, { teamsSnapshot: withoutCara }));
    expect(again.status).toBe(200);
    expect(await prisma.walletTransaction.count({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "cost_adjustment", userId: caraUserId },
    })).toBe(1);
    // Re-adding the player reverses the credit, so the share is owed again.
    const restored = await PATCH(ctx({ id: event.id, historyId: history.id }, { teamsSnapshot: opening }));
    expect(restored.status).toBe(200);
    expect(await prisma.walletTransaction.count({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "cost_adjustment", userId: caraUserId },
    })).toBe(2);
    expect((await getOutstandingBalance(event.id, "Cara")).amount).toBe(6);
    expect(await getGateBalance(event.id, "Cara")).toBe(6);
  });
});

// ── historical POST → Game + GameParticipant ────────────────────────────────

describe("historical POST dual-write to Game", () => {
  it("creates a Game (source=historical) sharing the history id", async () => {
    const event = await seedEvent();
    const teamsSnapshot = [
      { team: "Reds", formation: "4-4-2", players: [{ name: "Alice", order: 0 }, { name: "Bob", order: 1 }] },
      { team: "Blues", formation: "4-4-2", players: [{ name: "Cara", order: 0 }, { name: "Dan", order: 1 }] },
    ];

    const res = await POST_HISTORY(
      ctx(
        { id: event.id },
        {
          dateTime: new Date(Date.now() - 86400_000).toISOString(),
          teamOneName: "Reds",
          teamTwoName: "Blues",
          scoreOne: 2,
          scoreTwo: 2,
          teamsSnapshot,
        },
        "POST",
      ),
    );
    expect(res.status).toBe(201);
    const body = await res.json();

    const history = await prisma.gameHistory.findUnique({ where: { id: body.id } });
    expect(history).not.toBeNull();

    const game = await prisma.game.findUnique({ where: { id: body.id } });
    expect(game).not.toBeNull();
    expect(game!.source).toBe("historical");
    expect(game!.status).toBe("played");
    expect(game!.scoreOne).toBe(2);
    expect(game!.scoreTwo).toBe(2);
    expect(game!.teamOneName).toBe("Reds");
    expect(game!.teamTwoName).toBe("Blues");
    expect(game!.teamOneFormation).toBe("4-4-2");
  });

  it("creates GameParticipant rows from teamsSnapshot", async () => {
    const event = await seedEvent();
    const teamsSnapshot = [
      { team: "Reds", players: [{ name: "Alice", order: 0, slot: 0 }, { name: "Bob", order: 1, slot: 1 }] },
      { team: "Blues", players: [{ name: "Cara", order: 0, slot: 0 }, { name: "Dan", order: 1, slot: 1 }] },
    ];

    const res = await POST_HISTORY(
      ctx(
        { id: event.id },
        {
          dateTime: new Date(Date.now() - 86400_000).toISOString(),
          teamOneName: "Reds",
          teamTwoName: "Blues",
          scoreOne: 1,
          scoreTwo: 0,
          teamsSnapshot,
        },
        "POST",
      ),
    );
    const body = await res.json();

    const participants = await prisma.gameParticipant.findMany({
      where: { gameId: body.id },
      include: { eventPlayer: true },
      orderBy: { order: "asc" },
    });
    expect(participants).toHaveLength(4);
    const alice = participants.find((p) => p.eventPlayer.name === "Alice");
    expect(alice!.team).toBe("Reds");
    expect(alice!.slot).toBe(0);
    const cara = participants.find((p) => p.eventPlayer.name === "Cara");
    expect(cara!.team).toBe("Blues");
    expect(cara!.slot).toBe(0);
  });
});

// ── teams PUT / randomize → GameParticipant + Game ──────────────────────────

describe("teams assignment dual-write to Game", () => {
  it("PUT teams syncs GameParticipant team/slot and Game formations — and writes no GameHistory snapshot (#2341)", async () => {
    const event = await seedEvent({ maxPlayers: 4, sport: "football-11v11" });
    const game = await seedGame(event.id, { status: "upcoming" });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await seedRoster(event.id, game.id, ["Alice", "Bob", "Cara", "Dan"]);
    await seedHistory(event.id, { id: game.id, dateTime: game.dateTime, status: "played" });

    const res = await PUT_TEAMS(
      ctx(
        { id: event.id },
        {
          matches: [
            { team: "Lions", formation: "4-3-3", players: [{ name: "Alice", order: 0, slot: 0 }, { name: "Bob", order: 1, slot: 1 }] },
            { team: "Tigers", formation: "4-4-2", players: [{ name: "Cara", order: 0, slot: 0 }, { name: "Dan", order: 1, slot: 1 }] },
          ],
        },
        "PUT",
      ),
    );
    expect(res.status).toBe(200);

    const updated = await prisma.game.findUnique({ where: { id: game.id } });
    expect(updated!.teamOneName).toBe("Lions");
    expect(updated!.teamTwoName).toBe("Tigers");
    expect(updated!.teamOneFormation).toBe("4-3-3");
    expect(updated!.teamTwoFormation).toBe("4-4-2");

    const alice = await prisma.gameParticipant.findFirst({
      where: { gameId: game.id, eventPlayer: { name: "Alice" } },
    });
    expect(alice!.team).toBe("Lions");
    expect(alice!.slot).toBe(0);

    const history = await prisma.gameHistory.findUnique({ where: { id: game.id } });
    expect(history).not.toBeNull();
    // The seeded frozen snapshot is residue the draw no longer writes: it must
    // stay exactly as seeded (served lineups derive from the Game above).
    expect(history!.teamsSnapshot).not.toContain("Lions");
    expect(history!.teamsSnapshot).toContain("Reds");
  });

  it("keeps the GameParticipant queue order when a teams snapshot carries per-team orders", async () => {
    const event = await seedEvent({ maxPlayers: 4 });
    const game = await seedGame(event.id, { status: "upcoming" });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await seedRoster(event.id, game.id, ["Alice", "Bob", "Cara", "Dan"]);

    // Per-team order (what a team edit writes): 0,1 within each team.
    const res = await PUT_TEAMS(
      ctx(
        { id: event.id },
        {
          matches: [
            { team: "Lions", players: [{ name: "Alice", order: 0, slot: 0 }, { name: "Dan", order: 1, slot: 1 }] },
            { team: "Tigers", players: [{ name: "Bob", order: 0, slot: 0 }, { name: "Cara", order: 1, slot: 1 }] },
          ],
        },
        "PUT",
      ),
    );
    expect(res.status).toBe(200);

    const rows = await prisma.gameParticipant.findMany({
      where: { gameId: game.id },
      include: { eventPlayer: true },
      orderBy: { order: "asc" },
    });
    // Writing the snapshot order used to collapse this to 0,0,1,1 — ties that
    // the API returned in physical row order, reshuffling the roster.
    expect(rows.map((r) => `${r.order}:${r.eventPlayer.name}`)).toEqual([
      "0:Alice",
      "1:Bob",
      "2:Cara",
      "3:Dan",
    ]);
  });

  it("randomize syncs GameParticipant team and Game formations", async () => {
    const event = await seedEvent({ maxPlayers: 4 });
    const game = await seedGame(event.id, { status: "upcoming" });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await seedRoster(event.id, game.id, ["Alice", "Bob", "Cara", "Dan"]);

    const reqCtx = {
      params: { id: event.id },
      url: new URL("http://localhost/api/test"),
      request: new Request("http://localhost/api/test", { method: "POST" }),
    } as any;
    const res = await POST_RANDOMIZE(reqCtx);
    expect(res.status).toBe(200);

    const updated = await prisma.game.findUnique({ where: { id: game.id } });
    expect(updated!.teamOneFormation).toBeTruthy();
    expect(updated!.teamOneName).toBeTruthy();

    const withTeam = await prisma.gameParticipant.count({
      where: { gameId: game.id, team: { not: null } },
    });
    expect(withTeam).toBe(4);
  });
});

// ── approve-elo → Game.eloProcessed ─────────────────────────────────────────

describe("ELO approval dual-write to Game", () => {
  it("sets Game.eloProcessed alongside the history row", async () => {
    const event = await seedEvent();
    const history = await seedHistory(event.id, { source: "historical", eloProcessed: false, scoreOne: 3, scoreTwo: 1 });
    const game = await seedGame(event.id, { id: history.id, source: "historical", eloProcessed: false, scoreOne: 3, scoreTwo: 1 });
    // The occurrence carries its durable lineup: approval reads that roll.
    for (const [name, team, order] of [
      ["Alice", "Reds", 0], ["Bob", "Reds", 1], ["Cara", "Blues", 0], ["Dan", "Blues", 1],
    ] as const) {
      const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name } });
      await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ep.id, team, order } });
    }

    const res = await POST_APPROVE_ELO(ctx({ id: event.id, historyId: history.id }, {}, "POST"));
    expect(res.status).toBe(200);

    const updatedGame = await prisma.game.findUnique({ where: { id: game.id } });
    expect(updatedGame!.eloProcessed).toBe(true);
    const updatedHistory = await prisma.gameHistory.findUnique({ where: { id: history.id } });
    expect(updatedHistory!.eloProcessed).toBe(true);
  });
});
