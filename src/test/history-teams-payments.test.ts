/**
 * Read-side contract for history teams/payments (part 1 of #2174, closes #2353).
 *
 * The GET detail and GET list endpoints must serve `teams` and `payments`
 * arrays built from the same durable Game rows the legacy blobs are projected
 * from, with one shape for a live Game and a backfilled historical Game. PATCH
 * keeps its dual-write; the last group of tests proves that did not change.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn().mockResolvedValue(null),
  checkOwnership: vi.fn().mockResolvedValue({ isOwner: true, isAdmin: false }),
  checkEventAdmin: vi.fn().mockResolvedValue(false),
}));

import { getSession, checkOwnership } from "~/lib/auth.helpers.server";
const mockGetSession = vi.mocked(getSession);
const mockCheckOwnership = vi.mocked(checkOwnership);

import { GET as getHistoryEntry, PATCH as patchHistoryEntry } from "~/pages/api/events/[id]/history/[historyId]";
import { GET as getHistoryList } from "~/pages/api/events/[id]/history/index";
import {
  teamsFromServedSnapshot,
  paymentsFromServedSnapshot,
} from "~/lib/gameRoster.server";
import { parseTeamsSnapshot } from "~/lib/gameSnapshot";

const WHEN = new Date("2026-09-07T18:00:00Z");

function detailCtx(eventId: string, historyId: string) {
  return {
    request: new Request(`http://localhost/api/events/${eventId}/history/${historyId}`, { method: "GET" }),
    params: { id: eventId, historyId },
  } as any;
}

function listCtx(eventId: string) {
  return {
    request: new Request(`http://localhost/api/events/${eventId}/history?limit=10`, { method: "GET" }),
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

async function seedEvent(overrides: Record<string, unknown> = {}) {
  return prisma.event.create({
    data: {
      title: "History Contract",
      location: "Pitch",
      dateTime: WHEN,
      durationMinutes: 90,
      sport: "football-5v5",
      maxPlayers: 10,
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      showCompetitiveData: true,
      // Ownerless + unlisted lets an anonymous caller read finances, matching
      // the no-account management flow the read gate already allows.
      ownerId: null,
      isPublic: false,
      ...overrides,
    },
  });
}

const ROSTER = [
  { name: "Alice", team: "Ninjas", order: 0, slot: 0 },
  { name: "Bob", team: "Ninjas", order: 1, slot: 1 },
  { name: "Cara", team: "Gunas", order: 0, slot: 0 },
  { name: "Dan", team: "Gunas", order: 1, slot: 1 },
] as const;

/** A played Game with its durable participant and payment roll. */
async function seedGame(eventId: string, source: "live" | "historical" = "live") {
  const game = await prisma.game.create({
    data: {
      eventId,
      dateTime: WHEN,
      status: "played",
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      source,
      scoreOne: 3,
      scoreTwo: 2,
    },
  });
  await prisma.event.update({ where: { id: eventId }, data: { currentGameId: game.id } });
  for (const row of ROSTER) {
    const ep = await prisma.eventPlayer.create({ data: { eventId, name: row.name } });
    await prisma.gameParticipant.create({
      data: {
        gameId: game.id,
        eventPlayerId: ep.id,
        team: row.team,
        order: row.order,
        slot: row.slot,
        status: "active",
      },
    });
    await prisma.gamePayment.create({
      data: {
        gameId: game.id,
        eventPlayerId: ep.id,
        playerName: row.name,
        amount: 6,
        status: row.name === "Alice" ? "paid" : "pending",
      },
    });
  }
  return game;
}

/** A GameHistory row pointing at the same occurrence, with a deliberately stale blob. */
async function seedHistory(eventId: string, gameId: string, source: "live" | "historical" = "live") {
  return prisma.gameHistory.create({
    data: {
      id: gameId, // shared id, as POST backfill creates them
      eventId,
      dateTime: WHEN,
      status: "played",
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      source,
      scoreOne: 3,
      scoreTwo: 2,
      // Frozen blobs name a purged player "Ghost" — the read must use Game rows.
      teamsSnapshot: JSON.stringify([
        { team: "Ninjas", players: [{ name: "Ghost", order: 0 }, { name: "Bob", order: 1 }] },
        { team: "Gunas", players: [{ name: "Cara", order: 0 }, { name: "Dan", order: 1 }] },
      ]),
      paymentsSnapshot: JSON.stringify([{ playerName: "Ghost", amount: 6, status: "paid" }]),
    },
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  mockGetSession.mockResolvedValue(null);
  mockCheckOwnership.mockResolvedValue({ isOwner: true, isAdmin: false } as any);
  await resetApiRateLimitStore();
  await prisma.matchEvent.deleteMany();
  await prisma.mvpVote.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.teamMember.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

const expectedTeams = [
  { name: "Ninjas", players: ["Alice", "Bob"] },
  { name: "Gunas", players: ["Cara", "Dan"] },
];

describe("GET history detail — teams/payments from Game rows", () => {
  it("serves the same shape for a backfilled historical Game and a live one", async () => {
    const liveEvent = await seedEvent();
    const liveGame = await seedGame(liveEvent.id, "live");
    await seedHistory(liveEvent.id, liveGame.id, "live");

    const historicalEvent = await seedEvent();
    const historicalGame = await seedGame(historicalEvent.id, "historical");
    await seedHistory(historicalEvent.id, historicalGame.id, "historical");

    const liveBody = await (await getHistoryEntry(detailCtx(liveEvent.id, liveGame.id))).json();
    const historicalBody = await (await getHistoryEntry(detailCtx(historicalEvent.id, historicalGame.id))).json();

    expect(liveBody.teams).toEqual(expectedTeams);
    expect(historicalBody.teams).toEqual(expectedTeams);
    expect(historicalBody.teams).toEqual(liveBody.teams);
    expect(historicalBody.source).toBe("historical");
    // Both arrays come from the durable roll, not the stale frozen "Ghost" name.
    expect(JSON.stringify(historicalBody.teams)).not.toContain("Ghost");
    const payments = historicalBody.payments as Array<{ playerName: string; status: string }>;
    expect(payments.map((p) => p.playerName).sort()).toEqual(["Alice", "Bob", "Cara", "Dan"]);
    expect(payments.find((p) => p.playerName === "Alice")?.status).toBe("paid");
    expect(payments.find((p) => p.playerName === "Bob")?.status).toBe("pending");
    expect(JSON.stringify(payments)).not.toContain("Ghost");

    // Renders identically before/after: the arrays are exactly what the old
    // renderer got by parsing the served blobs. This is the handler-level proof
    // paired with the component test that plants stale snapshots.
    expect(historicalBody.teams).toEqual(parseTeamsSnapshot(historicalBody.teamsSnapshot));
    expect(historicalBody.payments).toEqual(JSON.parse(historicalBody.paymentsSnapshot));
  });

  it("answers a bare live Game id with the same arrays as a history id", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id, "live");

    const byGame = await (await getHistoryEntry(detailCtx(event.id, game.id))).json();
    expect(byGame.teams).toEqual(expectedTeams);
    expect((byGame.payments as Array<{ playerName: string }>).map((p) => p.playerName).sort())
      .toEqual(["Alice", "Bob", "Cara", "Dan"]);
  });

  it("keeps the frozen copy only for a pre-Game occurrence", async () => {
    const event = await seedEvent();
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: WHEN,
        status: "played",
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        source: "historical",
        teamsSnapshot: JSON.stringify([
          { team: "Ninjas", players: [{ name: "Solo", order: 0 }, { name: "Ghost", order: 1 }] },
          { team: "Gunas", players: [{ name: "Cara", order: 0 }, { name: "Dan", order: 1 }] },
        ]),
      },
    });

    const body = await (await getHistoryEntry(detailCtx(event.id, history.id))).json();
    expect(body.teams).toEqual([
      { name: "Ninjas", players: ["Solo", "Ghost"] },
      { name: "Gunas", players: ["Cara", "Dan"] },
    ]);
    expect(body.payments).toBeNull();
  });

  it("finance-gates payments but not teams", async () => {
    const owner = await prisma.user.create({
      data: { id: "owner-contract", name: "Owner", email: "owner@contract.test", emailVerified: true },
    });
    const event = await seedEvent({ ownerId: owner.id, isPublic: true });
    const game = await seedGame(event.id, "live");
    await seedHistory(event.id, game.id, "live");

    // Anonymous on an owned public event cannot read the ledger.
    const body = await (await getHistoryEntry(detailCtx(event.id, game.id))).json();
    expect(body.teams).toEqual(expectedTeams);
    expect(body.payments).toBeNull();
    expect(body.paymentsSnapshot).toBeNull();
  });

  it("returns 404 for a foreign or missing id", async () => {
    const event = await seedEvent();
    expect((await getHistoryEntry(detailCtx(event.id, "missing"))).status).toBe(404);
  });
});

describe("GET history list — one array per card", () => {
  it("serves arrays identical to the detail response for the same occurrence", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id, "historical");
    await seedHistory(event.id, game.id, "historical");

    const list = await (await getHistoryList(listCtx(event.id))).json();
    expect(list.data).toHaveLength(1);
    const card = list.data[0];
    expect(card.teams).toEqual(expectedTeams);
    expect((card.payments as Array<{ playerName: string }>).map((p) => p.playerName).sort())
      .toEqual(["Alice", "Bob", "Cara", "Dan"]);
    expect(JSON.stringify(card.teams)).not.toContain("Ghost");
  });

  it("returns an empty page cleanly for an event with no history", async () => {
    const event = await seedEvent();
    const list = await (await getHistoryList(listCtx(event.id))).json();
    expect(list.data).toEqual([]);
  });
});

describe("PATCH keeps its dual-write (part 2 is out of scope)", () => {
  it("updates both the GameHistory blob and the GameParticipant rows", async () => {
    const owner = await prisma.user.create({
      data: { id: "owner-patch", name: "Owner", email: "owner@patch.test", emailVerified: true },
    });
    mockGetSession.mockResolvedValue({ user: { id: owner.id, name: "Owner" } } as any);
    const event = await seedEvent({ ownerId: owner.id });
    const game = await seedGame(event.id, "live");
    await seedHistory(event.id, game.id, "live");

    const body = {
      teamsSnapshot: [
        { team: "Ninjas", players: [{ name: "Bob", order: 0 }, { name: "Alice", order: 1 }] },
        { team: "Gunas", players: [{ name: "Dan", order: 0 }, { name: "Cara", order: 1 }] },
      ],
    };
    const res = await patchHistoryEntry(patchCtx(event.id, game.id, body));
    expect(res.status).toBe(200);
    const json = await res.json();

    // The legacy blob still moves — part 1 only stops reading it.
    const historyRow = await prisma.gameHistory.findUniqueOrThrow({ where: { id: game.id } });
    expect(JSON.parse(historyRow.teamsSnapshot!)[0].players[0].name).toBe("Bob");

    // The durable roll mirrors the same edit (dual-write, unchanged).
    const participants = await prisma.gameParticipant.findMany({
      where: { gameId: game.id },
      include: { eventPlayer: { select: { name: true } } },
    });
    expect(participants).toHaveLength(4);
    expect(participants.every((p) => p.team !== null)).toBe(true);

    // PATCH responses carry the arrays too, from the same served snapshots.
    expect(json.teams).toHaveLength(2);
    expect(json.teams.map((t: { name: string }) => t.name).sort()).toEqual(["Gunas", "Ninjas"]);
    expect(json.teams.flatMap((t: { players: string[] }) => t.players).sort())
      .toEqual(["Alice", "Bob", "Cara", "Dan"]);
  });
});

describe("shared parser pair", () => {
  it("teamsFromServedSnapshot mirrors parseTeamsSnapshot but never invents a name", () => {
    expect(teamsFromServedSnapshot(null)).toBeNull();
    expect(teamsFromServedSnapshot("not json")).toBeNull();
    expect(teamsFromServedSnapshot(JSON.stringify([{ team: "A", players: [{ name: "X" }] }]))).toBeNull();
    expect(teamsFromServedSnapshot(JSON.stringify([
      { team: "A", players: [{ name: "X" }] },
      { team: "B", players: [{ name: "Y" }] },
    ]))).toEqual([{ name: "A", players: ["X"] }, { name: "B", players: ["Y"] }]);
  });

  it("paymentsFromServedSnapshot preserves null and drops malformed rows", () => {
    expect(paymentsFromServedSnapshot(null)).toBeNull();
    expect(paymentsFromServedSnapshot(undefined)).toBeNull();
    expect(paymentsFromServedSnapshot("not json")).toBeNull();
    expect(paymentsFromServedSnapshot("{}")).toBeNull();
    expect(paymentsFromServedSnapshot(JSON.stringify([
      { playerName: "A", amount: 6, status: "paid" },
      { amount: 6, status: "paid" },
    ]))).toEqual([{ playerName: "A", amount: 6, status: "paid" }]);
  });
});
