import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn(),
  checkOwnership: vi.fn(),
}));

import { getSession, checkOwnership } from "~/lib/auth.helpers.server";
import { PATCH } from "~/pages/api/events/[id]/history/[historyId]";
import { POST } from "~/pages/api/events/[id]/history/index";

const mockGetSession = vi.mocked(getSession);
const mockCheckOwnership = vi.mocked(checkOwnership);

function ctx(params: Record<string, string>, body: unknown, method = "PATCH") {
  return {
    request: new Request("http://localhost/api/test", {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params,
  } as any;
}

const SENTINEL_TEAMS = JSON.stringify([{ team: "Sentinel One", players: [{ name: "Ghost", order: 0 }] }]);
const SENTINEL_PAYMENTS = JSON.stringify([{ playerName: "Ghost", amount: 99, status: "paid" }]);

const teams = [
  { team: "Reds", formation: "4-4-2", players: [{ name: "Alice", order: 0, slot: 1 }, { name: "Bob", order: 1, slot: null }] },
  { team: "Blues", formation: "3-5-2", players: [{ name: "Cara", order: 0, slot: 0 }, { name: "Dan", order: 1, slot: 2 }] },
];
const payments = [
  { playerName: "Alice", amount: 12.5, status: "paid", method: "cash" },
  { playerName: "Bob", amount: 12.5, status: "pending" },
];

async function seedEvent() {
  const user = await prisma.user.create({
    data: {
      id: `u-${Math.random().toString(36).slice(2)}`,
      name: "Owner",
      email: `owner-${Math.random().toString(36).slice(2)}@t.com`,
      emailVerified: true,
    },
  });
  return prisma.event.create({
    data: {
      title: "History game write",
      location: "Pitch",
      dateTime: new Date(Date.now() - 3600_000),
      durationMinutes: 90,
      sport: "football",
      maxPlayers: 11,
      teamOneName: "Reds",
      teamTwoName: "Blues",
      ownerId: user.id,
    },
  });
}

async function seedRoster(eventId: string, gameId: string) {
  for (const name of ["Alice", "Bob", "Cara", "Dan"]) {
    const ep = await prisma.eventPlayer.upsert({
      where: { eventId_name: { eventId, name } },
      create: { eventId, name },
      update: {},
    });
    await prisma.gameParticipant.upsert({
      where: { gameId_eventPlayerId: { gameId, eventPlayerId: ep.id } },
      create: { gameId, eventPlayerId: ep.id, order: 0, status: "active" },
      update: {},
    });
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
  await prisma.mvpVote.deleteMany();
  await prisma.matchEvent.deleteMany();
  await prisma.game.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.walletTransaction.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("history teams/payments PATCH writes the durable Game roll", () => {
  it("updates GameParticipant/GamePayment and leaves GameHistory's blobs unchanged", async () => {
    const event = await seedEvent();
    const when = new Date(Date.now() - 3600_000);
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: when, status: "played", teamOneName: "Reds", teamTwoName: "Blues" },
    });
    await seedRoster(event.id, game.id);
    const history = await prisma.gameHistory.create({
      data: {
        id: game.id,
        eventId: event.id,
        dateTime: when,
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        scoreOne: 1,
        scoreTwo: 0,
        eloProcessed: true,
        teamsSnapshot: SENTINEL_TEAMS,
        paymentsSnapshot: SENTINEL_PAYMENTS,
      },
    });

    const res = await PATCH(ctx({ id: event.id, historyId: history.id }, { teams, payments }));
    expect(res.status).toBe(200);

    const alice = await prisma.gameParticipant.findFirst({
      where: { gameId: game.id, eventPlayer: { name: "Alice" } },
      include: { eventPlayer: true },
    });
    expect(alice!.team).toBe("Reds");
    expect(alice!.slot).toBe(1);
    const cara = await prisma.gameParticipant.findFirst({
      where: { gameId: game.id, eventPlayer: { name: "Cara" } },
      include: { eventPlayer: true },
    });
    expect(cara!.team).toBe("Blues");
    expect(cara!.slot).toBe(0);

    const alicePay = await prisma.gamePayment.findFirst({
      where: { gameId: game.id, eventPlayer: { name: "Alice" } },
    });
    expect(alicePay).not.toBeNull();
    expect(alicePay!.amount).toBe(12.5);
    expect(alicePay!.status).toBe("paid");
    expect(alicePay!.method).toBe("cash");

    const unchanged = await prisma.gameHistory.findUnique({ where: { id: history.id } });
    expect(unchanged!.teamsSnapshot).toBe(SENTINEL_TEAMS);
    expect(unchanged!.paymentsSnapshot).toBe(SENTINEL_PAYMENTS);
    expect(unchanged!.scoreOne).toBe(1);
    expect(unchanged!.scoreTwo).toBe(0);

    // The response still carries the parsed wire fields.
    const body = await res.json();
    expect(body.teams[0].team).toBe("Reds");
    expect(body.payments[0].playerName).toBe("Alice");
  });

  it("clears assignments for players dropped from the teams", async () => {
    const event = await seedEvent();
    const when = new Date(Date.now() - 3600_000);
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: when, status: "played", teamOneName: "Reds", teamTwoName: "Blues" },
    });
    await seedRoster(event.id, game.id);
    const history = await prisma.gameHistory.create({
      data: {
        id: game.id, eventId: event.id, dateTime: when, status: "played",
        teamOneName: "Reds", teamTwoName: "Blues", scoreOne: 1, scoreTwo: 0, eloProcessed: true,
        teamsSnapshot: SENTINEL_TEAMS,
      },
    });

    const reduced = [teams[0], { team: "Blues", players: [{ name: "Cara", order: 0, slot: 0 }] }];
    const res = await PATCH(ctx({ id: event.id, historyId: history.id }, { teams: reduced }));
    expect(res.status).toBe(200);

    const dan = await prisma.gameParticipant.findFirst({
      where: { gameId: game.id, eventPlayer: { name: "Dan" } },
      include: { eventPlayer: true },
    });
    expect(dan!.team).toBeNull();
    expect(dan!.slot).toBeNull();
  });

  it("materialises the Game for a pre-Game legacy history row on its first teams edit", async () => {
    const event = await seedEvent();
    const when = new Date(Date.now() - 3600_000);
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: when, status: "played",
        teamOneName: "Reds", teamTwoName: "Blues", scoreOne: 1, scoreTwo: 0, eloProcessed: true,
        teamsSnapshot: SENTINEL_TEAMS,
      },
    });
    const res = await PATCH(ctx({ id: event.id, historyId: history.id }, { teams }));
    expect(res.status).toBe(200);

    const game = await prisma.game.findFirst({ where: { eventId: event.id, dateTime: when } });
    expect(game).not.toBeNull();
    const alice = await prisma.gameParticipant.findFirst({
      where: { gameId: game!.id, eventPlayer: { name: "Alice" } },
      include: { eventPlayer: true },
    });
    expect(alice!.team).toBe("Reds");
    const unchanged = await prisma.gameHistory.findUnique({ where: { id: history.id } });
    expect(unchanged!.teamsSnapshot).toBe(SENTINEL_TEAMS);
  });

  it("accepts the legacy body aliases but still writes no blobs", async () => {
    const event = await seedEvent();
    const when = new Date(Date.now() - 3600_000);
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: when, status: "played", teamOneName: "Reds", teamTwoName: "Blues" },
    });
    await seedRoster(event.id, game.id);
    const history = await prisma.gameHistory.create({
      data: {
        id: game.id, eventId: event.id, dateTime: when, status: "played",
        teamOneName: "Reds", teamTwoName: "Blues", scoreOne: 1, scoreTwo: 0, eloProcessed: true,
        teamsSnapshot: SENTINEL_TEAMS, paymentsSnapshot: SENTINEL_PAYMENTS,
      },
    });

    const res = await PATCH(ctx({ id: event.id, historyId: history.id }, { teamsSnapshot: teams, paymentsSnapshot: payments }));
    expect(res.status).toBe(200);
    const alicePay = await prisma.gamePayment.findFirst({
      where: { gameId: game.id, eventPlayer: { name: "Alice" } },
    });
    expect(alicePay!.status).toBe("paid");
    const unchanged = await prisma.gameHistory.findUnique({ where: { id: history.id } });
    expect(unchanged!.teamsSnapshot).toBe(SENTINEL_TEAMS);
    expect(unchanged!.paymentsSnapshot).toBe(SENTINEL_PAYMENTS);
  });

  it("rejects a teams payload that is not two teams", async () => {
    const event = await seedEvent();
    const when = new Date(Date.now() - 3600_000);
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: when, status: "played" },
    });
    const history = await prisma.gameHistory.create({
      data: { id: game.id, eventId: event.id, dateTime: when, status: "played", teamOneName: "A", teamTwoName: "B", scoreOne: 1, scoreTwo: 0 },
    });
    const res = await PATCH(ctx({ id: event.id, historyId: history.id }, { teams: [] }));
    expect(res.status).toBe(400);
  });
});

describe("history POST creates Game rows without a blob", () => {
  it("writes Game + GameHistory + GameParticipant from teams", async () => {
    const event = await seedEvent();
    const when = new Date(Date.now() - 3600_000).toISOString();
    const res = await POST(ctx(
      { id: event.id },
      { dateTime: when, teamOneName: "Reds", teamTwoName: "Blues", scoreOne: 2, scoreTwo: 1, teams },
      "POST",
    ));
    expect(res.status).toBe(201);
    const body = await res.json();
    const history = await prisma.gameHistory.findUnique({ where: { id: body.id } });
    expect(history!.teamsSnapshot).toBeNull();
    expect(history!.paymentsSnapshot).toBeNull();
    const game = await prisma.game.findUnique({ where: { id: body.id } });
    expect(game!.teamOneName).toBe("Reds");
    expect(game!.teamTwoName).toBe("Blues");
    const alice = await prisma.gameParticipant.findFirst({
      where: { gameId: game!.id, eventPlayer: { name: "Alice" } },
      include: { eventPlayer: true },
    });
    expect(alice!.team).toBe("Reds");
    expect(alice!.slot).toBe(1);
    expect(body.teams[0].team).toBe("Reds");
  });

  it("rejects a POST with no teams", async () => {
    const event = await seedEvent();
    const res = await POST(ctx(
      { id: event.id },
      { dateTime: new Date().toISOString(), teamOneName: "Reds", teamTwoName: "Blues", scoreOne: 1, scoreTwo: 0 },
      "POST",
    ));
    expect(res.status).toBe(400);
  });
});
