/**
 * #2354: history PATCH/POST write the durable Game rows and never rewrite the
 * legacy GameHistory snapshot columns; a pre-Game legacy edit materialises its
 * occurrence Game instead of writing a blob.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn(),
  checkOwnership: vi.fn(),
}));

import { getSession, checkOwnership } from "~/lib/auth.helpers.server";
import { PATCH } from "~/pages/api/events/[id]/history/[historyId]";
import { POST as POST_HISTORY } from "~/pages/api/events/[id]/history/index";

const mockGetSession = vi.mocked(getSession);
const mockCheckOwnership = vi.mocked(checkOwnership);

const owner = { id: "owner-2354", name: "Owner", email: "owner2354@test.com" };

function ctx(params: Record<string, string>, body: unknown, method = "PATCH") {
  const request = new Request("http://localhost/api/test", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { request, params } as any;
}

async function seedEvent() {
  await prisma.user.upsert({
    where: { id: owner.id },
    create: { id: owner.id, name: owner.name, email: owner.email, emailVerified: true },
    update: {},
  });
  return prisma.event.create({
    data: {
      title: "History write seam",
      location: "Pitch",
      dateTime: new Date(Date.now() - 7200_000),
      durationMinutes: 90,
      sport: "Soccer",
      maxPlayers: 10,
      teamOneName: "Reds",
      teamTwoName: "Blues",
      ownerId: owner.id,
    },
  });
}

const sentinelTeams = JSON.stringify([
  { team: "Old A", players: [{ name: "Sentinel Sam", order: 0 }] },
  { team: "Old B", players: [{ name: "Sentinel Sue", order: 0 }] },
]);
const sentinelPayments = JSON.stringify([
  { playerName: "Sentinel Sam", amount: 99, status: "paid", method: "cash" },
]);

beforeEach(async () => {
  vi.clearAllMocks();
  await resetRateLimitStore();
  await resetApiRateLimitStore();
  mockGetSession.mockResolvedValue({ user: owner } as any);
  mockCheckOwnership.mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: owner } } as any);
  for (const m of [
    "matchEvent", "mvpVote", "gamePayment", "gameParticipant", "game", "eventPlayer",
    "playerPayment", "eventCost", "gameHistory", "teamMember", "teamResult",
    "playerRating", "player", "event", "user",
  ] as const) {
    await (prisma[m] as any).deleteMany();
  }
});

describe("history PATCH writes the Game rows, never the GameHistory blobs", () => {
  it("updates GameParticipant and GamePayment and leaves the GameHistory row unchanged", async () => {
    const event = await seedEvent();
    const game = await prisma.game.create({
      data: {
        eventId: event.id,
        dateTime: event.dateTime,
        status: "played",
        scoreOne: 2,
        scoreTwo: 1,
        teamOneName: "Reds",
        teamTwoName: "Blues",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        id: game.id,
        eventId: event.id,
        dateTime: game.dateTime,
        status: "played",
        scoreOne: 2,
        scoreTwo: 1,
        teamOneName: "Reds",
        teamTwoName: "Blues",
        teamsSnapshot: sentinelTeams,
        paymentsSnapshot: sentinelPayments,
      },
    });
    const before = await prisma.gameHistory.findUniqueOrThrow({ where: { id: history.id } });

    const teams = [
      { team: "Reds", formation: "4-4-2", players: [{ name: "Alice", order: 0, slot: 1 }, { name: "Bob", order: 1, slot: 2 }] },
      { team: "Blues", formation: "3-5-2", players: [{ name: "Cara", order: 0, slot: 0 }, { name: "Dan", order: 1, slot: null }] },
    ];
    const payments = [
      { playerName: "Alice", amount: 12.5, status: "paid", method: "cash" },
      { playerName: "Bob", amount: 12.5, status: "pending" },
    ];

    const res = await PATCH(ctx({ id: event.id, historyId: game.id }, { teams, payments }));
    expect(res.status).toBe(200);

    const updatedGame = await prisma.game.findUniqueOrThrow({ where: { id: game.id } });
    expect(updatedGame.teamOneName).toBe("Reds");
    expect(updatedGame.teamTwoName).toBe("Blues");
    expect(updatedGame.teamOneFormation).toBe("4-4-2");
    expect(updatedGame.teamTwoFormation).toBe("3-5-2");

    const alice = await prisma.gameParticipant.findFirstOrThrow({
      where: { gameId: game.id, eventPlayer: { name: "Alice" } },
    });
    expect(alice).toMatchObject({ team: "Reds", slot: 1 });
    const dan = await prisma.gameParticipant.findFirstOrThrow({
      where: { gameId: game.id, eventPlayer: { name: "Dan" } },
    });
    expect(dan).toMatchObject({ team: "Blues", slot: null });

    const alicePay = await prisma.gamePayment.findFirstOrThrow({
      where: { gameId: game.id, eventPlayer: { name: "Alice" } },
    });
    expect(alicePay).toMatchObject({ amount: 12.5, status: "paid", method: "cash" });
    const bobPay = await prisma.gamePayment.findFirstOrThrow({
      where: { gameId: game.id, eventPlayer: { name: "Bob" } },
    });
    expect(bobPay).toMatchObject({ amount: 12.5, status: "pending" });

    const after = await prisma.gameHistory.findUniqueOrThrow({ where: { id: history.id } });
    expect(after).toEqual(before);

    const body = await res.json();
    expect(Array.isArray(body.teams)).toBe(true);
    expect(Array.isArray(body.payments)).toBe(true);
  });

  it("materialises the occurrence Game for a pre-Game legacy row without touching its blobs", async () => {
    const event = await seedEvent();
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: event.dateTime,
        status: "played",
        scoreOne: 1,
        scoreTwo: 0,
        teamOneName: "Reds",
        teamTwoName: "Blues",
        teamsSnapshot: sentinelTeams,
        paymentsSnapshot: sentinelPayments,
      },
    });
    const before = await prisma.gameHistory.findUniqueOrThrow({ where: { id: history.id } });
    const teams = [
      { team: "Reds", players: [{ name: "Alice", order: 0 }] },
      { team: "Blues", players: [{ name: "Bob", order: 0 }] },
    ];

    const res = await PATCH(ctx({ id: event.id, historyId: history.id }, { teams }));
    expect(res.status).toBe(200);

    const materialised = await prisma.game.findFirstOrThrow({
      where: { eventId: event.id, dateTime: history.dateTime },
    });
    expect(materialised.scoreOne).toBe(1);
    expect(materialised.scoreTwo).toBe(0);
    const alice = await prisma.gameParticipant.findFirstOrThrow({
      where: { gameId: materialised.id, eventPlayer: { name: "Alice" } },
    });
    expect(alice.team).toBe("Reds");
    const after = await prisma.gameHistory.findUniqueOrThrow({ where: { id: history.id } });
    expect(after).toEqual(before);
  });
});

describe("historical POST creates durable rows without snapshot blobs", () => {
  it("creates Game + GameParticipant and leaves both snapshot columns null", async () => {
    const event = await seedEvent();
    const teams = [
      { team: "Reds", formation: "4-4-2", players: [{ name: "Alice", order: 0, slot: 1 }, { name: "Bob", order: 1, slot: 2 }] },
      { team: "Blues", formation: "3-5-2", players: [{ name: "Cara", order: 0, slot: 0 }] },
    ];

    const res = await POST_HISTORY(
      ctx(
        { id: event.id },
        {
          dateTime: new Date(Date.now() - 86400_000).toISOString(),
          teamOneName: "Reds",
          teamTwoName: "Blues",
          scoreOne: 2,
          scoreTwo: 1,
          teams,
        },
        "POST",
      ),
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(Array.isArray(body.teams)).toBe(true);

    const history = await prisma.gameHistory.findUniqueOrThrow({ where: { id: body.id } });
    expect(history.teamsSnapshot).toBeNull();
    expect(history.paymentsSnapshot).toBeNull();

    const game = await prisma.game.findUniqueOrThrow({ where: { id: body.id } });
    expect(game.source).toBe("historical");
    expect(game.teamOneFormation).toBe("4-4-2");
    expect(game.teamTwoFormation).toBe("3-5-2");
    const alice = await prisma.gameParticipant.findFirstOrThrow({
      where: { gameId: game.id, eventPlayer: { name: "Alice" } },
    });
    expect(alice).toMatchObject({ team: "Reds", slot: 1 });
    const cara = await prisma.gameParticipant.findFirstOrThrow({
      where: { gameId: game.id, eventPlayer: { name: "Cara" } },
    });
    expect(cara).toMatchObject({ team: "Blues", slot: 0 });
  });
});
