/**
 * Regression coverage for issue #2353 (read side only).
 *
 * The history detail and list GET endpoints must serve `teams` and `payments`
 * arrays built from the durable Game rows, with the same shape for a backfilled
 * historical Game as for a live one. The legacy snapshot strings stay (the
 * writers keep dual-writing until part 2), so "renders identically" is asserted
 * directly: each array equals what parsing the served snapshot produced. PATCH
 * must still dual-write Game rows *and* blobs.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn(),
  checkOwnership: vi.fn(),
  checkEventAdmin: vi.fn().mockResolvedValue(false),
}));

vi.mock("~/lib/eventLog.server", () => ({
  logEvent: vi.fn().mockResolvedValue(undefined),
}));

import { getSession, checkOwnership } from "~/lib/auth.helpers.server";
const mockGetSession = vi.mocked(getSession);
const mockCheckOwnership = vi.mocked(checkOwnership);

import { GET as getDetail, PATCH } from "~/pages/api/events/[id]/history/[historyId]";
import { GET as getList } from "~/pages/api/events/[id]/history/index";
import { teamsFromServedSnapshot } from "~/lib/gameRoster.server";
import { paymentsFromServedSnapshot } from "~/lib/settlement.server";

const DATE = new Date("2026-03-13T19:00:00.000Z");

function detailCtx(eventId: string, historyId: string) {
  return {
    request: new Request(`http://localhost/api/events/${eventId}/history/${historyId}`),
    params: { id: eventId, historyId },
  } as any;
}

function listCtx(eventId: string) {
  return {
    request: new Request(`http://localhost/api/events/${eventId}/history?limit=10`),
    params: { id: eventId },
  } as any;
}

function patchCtx(eventId: string, historyId: string, body: unknown) {
  return {
    request: new Request(`http://localhost/api/events/${eventId}/history/${historyId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: { id: eventId, historyId },
  } as any;
}

/** An ownerless UNLISTED event so the finance gate allows an anonymous GET. */
async function seedEvent(overrides: Record<string, unknown> = {}) {
  return prisma.event.create({
    data: {
      title: "History arrays",
      location: "Pitch",
      dateTime: DATE,
      durationMinutes: 90,
      maxPlayers: 10,
      sport: "football-5v5",
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      ...overrides,
    },
  });
}

/**
 * One played occurrence with a durable Game roll and payment rows. `source`
 * is the only difference between a live game and a backfilled historical one.
 */
async function seedOccurrence(source: "live" | "historical") {
  const event = await seedEvent();
  const game = await prisma.game.create({
    data: {
      eventId: event.id,
      dateTime: DATE,
      status: "played",
      source,
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      scoreOne: 3,
      scoreTwo: 1,
    },
  });
  const history = await prisma.gameHistory.create({
    data: {
      eventId: event.id,
      dateTime: DATE,
      status: "played",
      source,
      scoreOne: 3,
      scoreTwo: 1,
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      // Deliberately stale: the arrays must come from the Game rows, not this.
      teamsSnapshot: JSON.stringify([
        { team: "Ninjas", players: [{ name: "Stale", order: 0 }] },
        { team: "Gunas", players: [{ name: "Ghost", order: 0 }] },
      ]),
      paymentsSnapshot: JSON.stringify([{ playerName: "Stale", amount: 99, status: "paid" }]),
    },
  });
  const players = ["Alice", "Bob", "Cara", "Dan"] as const;
  for (let i = 0; i < players.length; i++) {
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: players[i] } });
    await prisma.gameParticipant.create({
      data: {
        gameId: game.id,
        eventPlayerId: ep.id,
        order: i % 2,
        slot: i % 2,
        team: i < 2 ? "Ninjas" : "Gunas",
      },
    });
    await prisma.gamePayment.create({
      data: {
        gameId: game.id,
        eventPlayerId: ep.id,
        playerName: players[i],
        amount: 5,
        status: i === 0 ? "paid" : "pending",
      },
    });
  }
  await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 20, currency: "EUR" } });
  return { event, game, history };
}

beforeEach(async () => {
  vi.clearAllMocks();
  mockGetSession.mockResolvedValue(null);
  mockCheckOwnership.mockResolvedValue({ isOwner: false, isAdmin: false, session: null });
  await resetApiRateLimitStore();
  await prisma.matchEvent.deleteMany();
  await prisma.mvpVote.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.walletTransaction.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("the shared snapshot parsers", () => {
  it("maps served teams to { name, players: string[] } in order", () => {
    const snapshot = JSON.stringify([
      { team: "Ninjas", players: [{ name: "Alice", order: 0, slot: 0 }, { name: "Bob", order: 1, slot: 1 }] },
      { team: "Gunas", players: [{ name: "Cara", order: 0, slot: 0 }] },
    ]);
    expect(teamsFromServedSnapshot(snapshot)).toEqual([
      { name: "Ninjas", players: ["Alice", "Bob"] },
      { name: "Gunas", players: ["Cara"] },
    ]);
  });

  it("handles null, malformed and non-array team snapshots as empty", () => {
    expect(teamsFromServedSnapshot(null)).toEqual([]);
    expect(teamsFromServedSnapshot("not json")).toEqual([]);
    expect(teamsFromServedSnapshot("{}")).toEqual([]);
    expect(teamsFromServedSnapshot(JSON.stringify([{ team: 7, players: "no" }]))).toEqual([
      { name: "", players: [] },
    ]);
    expect(teamsFromServedSnapshot(JSON.stringify([{ team: "A", players: [{}, { name: "B" }] }]))).toEqual([
      { name: "A", players: ["B"] },
    ]);
  });

  it("preserves a null payments snapshot and parses a served one", () => {
    expect(paymentsFromServedSnapshot(null)).toBeNull();
    expect(
      paymentsFromServedSnapshot(
        JSON.stringify([{ playerName: "Alice", amount: 5, status: "paid", method: "cash" }]),
      ),
    ).toEqual([{ playerName: "Alice", amount: 5, status: "paid", method: "cash" }]);
  });

  it("handles malformed and non-array payment snapshots as empty, never as gated null", () => {
    expect(paymentsFromServedSnapshot("not json")).toEqual([]);
    expect(paymentsFromServedSnapshot("{}")).toEqual([]);
    expect(paymentsFromServedSnapshot(JSON.stringify([{ amount: 5 }]))).toEqual([]);
  });
});

describe("GET /api/events/[id]/history/[historyId] — teams and payments arrays", () => {
  for (const source of ["live", "historical"] as const) {
    it(`serves Game-backed arrays for a ${source} Game, identical to the parsed snapshots`, async () => {
      const { event, history } = await seedOccurrence(source);
      const res = await getDetail(detailCtx(event.id, history.id));
      expect(res.status).toBe(200);
      const body = await res.json();

      const servedTeams = JSON.parse(body.teamsSnapshot) as Array<{
        team: string;
        players: Array<{ name: string }>;
      }>;
      expect(body.teams).toEqual(
        servedTeams.map((team) => ({ name: team.team, players: team.players.map((p) => p.name) })),
      );
      expect(body.teams).toEqual([
        { name: "Ninjas", players: ["Alice", "Bob"] },
        { name: "Gunas", players: ["Cara", "Dan"] },
      ]);
      expect(body.payments).toEqual(JSON.parse(body.paymentsSnapshot));
      expect(body.payments).toHaveLength(4);
      expect(body.payments[0]).toMatchObject({ playerName: "Alice", amount: 5, status: "paid" });
      // The stale snapshot names never surface through the array.
      expect(JSON.stringify(body.teams)).not.toContain("Stale");
      expect(JSON.stringify(body.teams)).not.toContain("Ghost");
    });
  }

  it("serves the arrays for a bare live Game addressed by its Game id", async () => {
    const event = await seedEvent();
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: DATE, status: "played", teamOneName: "Ninjas", teamTwoName: "Gunas" },
    });
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice" } });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: ep.id, order: 0, slot: 0, team: "Ninjas" },
    });
    const body = await (await getDetail(detailCtx(event.id, game.id))).json();
    expect(body.source).toBe("live");
    expect(body.teams).toEqual([{ name: "Ninjas", players: ["Alice"] }]);
    expect(body.payments).toBeNull();
  });

  it("serves the same shape for a backfilled historical Game as for a live one", async () => {
    const live = await seedOccurrence("live");
    const liveBody = await (await getDetail(detailCtx(live.event.id, live.history.id))).json();
    // A second event cannot share the dateTime column values, but the shape is
    // what matters: same keys, same array element keys.
    const historical = await seedOccurrence("historical");
    const histBody = await (await getDetail(detailCtx(historical.event.id, historical.history.id))).json();
    expect(Object.keys(histBody)).toEqual(Object.keys(liveBody));
    expect(histBody.teams).toEqual(liveBody.teams);
    expect(histBody.payments).toEqual(liveBody.payments);
  });

  it("gates payments to null (matching the snapshot) when finances cannot be read", async () => {
    const { event, history } = await seedOccurrence("live");
    // A signed-in non-owner on an owned, unlocked event has no finance grant.
    const owned = await seedEvent({ ownerId: "owner-1", isPublic: false });
    const ownedHistory = await prisma.gameHistory.create({
      data: { eventId: owned.id, dateTime: DATE, status: "played", teamOneName: "A", teamTwoName: "B" },
    });
    mockGetSession.mockResolvedValue({ user: { id: "stranger", name: "Stranger" } } as any);
    const body = await (await getDetail(detailCtx(owned.id, ownedHistory.id))).json();
    expect(body.payments).toBeNull();
    expect(body.paymentsSnapshot).toBeNull();
    // The un-gated ownerless event still answers both.
    const open = await (await getDetail(detailCtx(event.id, history.id))).json();
    expect(open.payments).not.toBeNull();
  });

  it("falls back to the frozen copy for a pre-Game occurrence", async () => {
    const event = await seedEvent();
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: DATE,
        status: "played",
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        teamsSnapshot: JSON.stringify([
          { team: "Ninjas", players: [{ name: "Frozen", order: 0 }] },
          { team: "Gunas", players: [{ name: "Old", order: 0 }] },
        ]),
      },
    });
    const body = await (await getDetail(detailCtx(event.id, history.id))).json();
    expect(body.teams).toEqual([
      { name: "Ninjas", players: ["Frozen"] },
      { name: "Gunas", players: ["Old"] },
    ]);
    expect(body.payments).toBeNull();
  });

  it("returns 404 for an unknown entry", async () => {
    const event = await seedEvent();
    const res = await getDetail(detailCtx(event.id, "missing"));
    expect(res.status).toBe(404);
  });
});

describe("GET /api/events/[id]/history — arrays on every card", () => {
  it("serves each card the same arrays the detail endpoint serves", async () => {
    const { event, history } = await seedOccurrence("historical");
    const detail = await (await getDetail(detailCtx(event.id, history.id))).json();
    const body = await (await getList(listCtx(event.id))).json();
    const card = body.data.find((entry: { id: string }) => entry.id === history.id);
    expect(card).toBeDefined();
    expect(card.teams).toEqual(detail.teams);
    expect(card.payments).toEqual(detail.payments);
    expect(card.teamsSnapshot).toEqual(detail.teamsSnapshot);
  });

  it("serves arrays on a bare live Game card too", async () => {
    const event = await seedEvent();
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: DATE, status: "played", teamOneName: "Ninjas", teamTwoName: "Gunas" },
    });
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice" } });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: ep.id, order: 0, slot: 0, team: "Ninjas" },
    });
    const body = await (await getList(listCtx(event.id))).json();
    const card = body.data.find((entry: { id: string }) => entry.id === game.id);
    expect(card.teams).toEqual([{ name: "Ninjas", players: ["Alice"] }]);
    expect(card.payments).toBeNull();
  });
});

describe("PATCH /api/events/[id]/history/[historyId] — dual-write is unchanged", () => {
  it("still updates both the Game rows and the legacy blob", async () => {
    const { event, history, game } = await seedOccurrence("historical");
    const owner = { id: "owner-1", name: "Owner", email: "owner@t.com" };
    mockGetSession.mockResolvedValue({ user: owner } as any);
    mockCheckOwnership.mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: owner } } as any);

    const nextTeams = [
      { team: "Ninjas", players: [{ name: "Alice", order: 0, slot: 0 }] },
      { team: "Gunas", players: [{ name: "Cara", order: 0, slot: 0 }, { name: "Bob", order: 1, slot: 1 }] },
    ];
    const res = await PATCH(patchCtx(event.id, history.id, { teamsSnapshot: nextTeams }));
    expect(res.status).toBe(200);

    const blob = await prisma.gameHistory.findUniqueOrThrow({ where: { id: history.id } });
    expect(JSON.parse(blob.teamsSnapshot!)).toEqual(nextTeams);
    const participants = await prisma.gameParticipant.findMany({
      where: { gameId: game.id },
      orderBy: [{ slot: "asc" }, { order: "asc" }],
      include: { eventPlayer: { select: { name: true } } },
    });
    expect(participants.map((p) => ({ name: p.eventPlayer.name, team: p.team }))).toEqual([
      { name: "Alice", team: "Ninjas" },
      { name: "Cara", team: "Gunas" },
      { name: "Bob", team: "Gunas" },
    ]);
    // The PATCH response still carries the blob-only contract for released clients.
    const body = await res.json();
    expect(JSON.parse(body.teamsSnapshot)).toEqual(nextTeams);
  });
});
