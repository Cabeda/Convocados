/**
 * History reads serve `teams`/`payments` arrays built from the Game rows
 * (GameParticipant in slot order, the GamePayment settlement projection) for
 * live and backfilled historical games alike, while the legacy snapshot
 * strings stay served unchanged and PATCH keeps dual-writing both.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn(),
  checkOwnership: vi.fn(),
  checkEventAdmin: vi.fn().mockResolvedValue(false),
}));

import { checkOwnership, getSession } from "~/lib/auth.helpers.server";
const mockGetSession = vi.mocked(getSession);
const mockCheckOwnership = vi.mocked(checkOwnership);

import { GET as getDetail, PATCH } from "~/pages/api/events/[id]/history/[historyId]";
import { GET as getList } from "~/pages/api/events/[id]/history/index";
import { paymentsFromSnapshot, teamsFromSnapshot } from "~/lib/gameRoster.server";
import { syncGamePayments } from "~/lib/settlement.server";
import { hashPassword } from "~/lib/eventAccess";

function detailCtx(eventId: string, historyId: string, cookie?: string) {
  return {
    request: new Request(`http://localhost/api/events/${eventId}/history/${historyId}`, {
      headers: cookie ? { cookie } : undefined,
    }),
    params: { id: eventId, historyId },
  } as any;
}

function listCtx(eventId: string, cookie?: string) {
  return {
    request: new Request(`http://localhost/api/events/${eventId}/history?limit=10`, {
      headers: cookie ? { cookie } : undefined,
    }),
    params: { id: eventId },
  } as any;
}

function patchCtx(params: Record<string, string>, body: unknown) {
  return {
    request: new Request("http://localhost/api/test", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params,
  } as any;
}

/** Slot order deliberately disagrees with join order for the Ninjas (Bruno slots first). */
const ROSTER = [
  { name: "Ana", team: "Ninjas", slot: 1, order: 0 },
  { name: "Bruno", team: "Ninjas", slot: 0, order: 1 },
  { name: "Cara", team: "Gunas", slot: 0, order: 2 },
  { name: "Dan", team: "Gunas", slot: 1, order: 3 },
] as const;

const EXPECTED_TEAMS = [
  { name: "Ninjas", players: ["Bruno", "Ana"] },
  { name: "Gunas", players: ["Cara", "Dan"] },
];

/**
 * A settled occurrence with durable Game rows plus stale frozen blobs planted
 * in its GameHistory copy: the arrays must come from the Game, never the blob.
 */
async function seedSettledGame(source: "live" | "historical") {
  const dateTime = new Date("2026-09-07T18:00:00Z");
  const event = await prisma.event.create({
    data: {
      title: "History Arrays Event",
      location: "Pitch",
      dateTime,
      maxPlayers: 10,
      showCompetitiveData: true,
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
    },
  });
  const game = await prisma.game.create({
    data: {
      eventId: event.id,
      dateTime,
      status: "played",
      source,
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      scoreOne: 2,
      scoreTwo: 1,
    },
  });
  for (const row of ROSTER) {
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: row.name } });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: ep.id, team: row.team, slot: row.slot, order: row.order },
    });
  }
  await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 40, currency: "EUR" } });
  await syncGamePayments(game.id, event.id);

  const gh = await prisma.gameHistory.create({
    data: {
      eventId: event.id,
      dateTime,
      status: "played",
      source,
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      scoreOne: 2,
      scoreTwo: 1,
      teamsSnapshot: JSON.stringify([
        { team: "Ninjas", players: [{ name: "Ghost Gary", order: 0 }] },
        { team: "Gunas", players: [{ name: "Ghost Gary", order: 0 }] },
      ]),
      paymentsSnapshot: JSON.stringify([{ playerName: "Ghost Gary", amount: 999, status: "paid" }]),
    },
  });
  return { event, game, gh };
}

beforeEach(async () => {
  vi.clearAllMocks();
  mockGetSession.mockResolvedValue(null);
  mockCheckOwnership.mockResolvedValue({ isOwner: true, isAdmin: false, session: null } as any);
  await resetRateLimitStore();
  await resetApiRateLimitStore();
  await prisma.gamePayment.deleteMany();
  await prisma.walletTransaction.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.matchEvent.deleteMany();
  await prisma.mvpVote.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.teamMember.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("teamsFromSnapshot / paymentsFromSnapshot", () => {
  it("maps a snapshot to plain team names in stored order", () => {
    expect(teamsFromSnapshot(JSON.stringify([
      { team: "Ninjas", players: [{ name: "Bruno", order: 0 }, { name: "Ana", order: 1 }] },
      { team: "Gunas", players: [{ name: "Cara", order: 0 }] },
    ]))).toEqual([
      { name: "Ninjas", players: ["Bruno", "Ana"] },
      { name: "Gunas", players: ["Cara"] },
    ]);
  });

  it("serves no lineup for null or malformed snapshots", () => {
    expect(teamsFromSnapshot(null)).toEqual([]);
    expect(teamsFromSnapshot("not json")).toEqual([]);
    expect(teamsFromSnapshot(JSON.stringify({ team: "Ninjas" }))).toEqual([]);
  });

  it("keeps payments null for null and parses rows (with method) otherwise", () => {
    expect(paymentsFromSnapshot(null)).toBeNull();
    expect(paymentsFromSnapshot(JSON.stringify([
      { playerName: "Ana", amount: 5, status: "paid", method: "cash" },
      { playerName: "Bruno", amount: 5, status: "pending" },
    ]))).toEqual([
      { playerName: "Ana", amount: 5, status: "paid", method: "cash" },
      { playerName: "Bruno", amount: 5, status: "pending" },
    ]);
    expect(paymentsFromSnapshot("not json")).toEqual([]);
  });
});

describe("GET history detail — teams/payments from Game rows", () => {
  it("serves the backfilled historical game's teams/payments from its Game rows, not the stale blobs", async () => {
    const { event, gh } = await seedSettledGame("historical");

    const res = await getDetail(detailCtx(event.id, gh.id));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.source).toBe("historical");
    expect(body.teams).toEqual(EXPECTED_TEAMS);
    expect([...body.payments.map((p: { playerName: string }) => p.playerName)].sort())
      .toEqual(["Ana", "Bruno", "Cara", "Dan"]);
    expect(body.payments.every((p: { status: string; amount: number }) => p.status === "pending" && p.amount > 0)).toBe(true);
    // Identical rendering: the arrays are exactly the parsed legacy served strings.
    expect(body.teams).toEqual(teamsFromSnapshot(body.teamsSnapshot));
    expect(body.payments).toEqual(paymentsFromSnapshot(body.paymentsSnapshot));
    expect(JSON.stringify(body.teams)).not.toContain("Ghost");
    expect(JSON.stringify(body.payments)).not.toContain("Ghost");
  });

  it("serves the same shape for a live game, addressed by GameHistory id and by bare Game id", async () => {
    const { event, game, gh } = await seedSettledGame("live");

    const byHistory = await (await getDetail(detailCtx(event.id, gh.id))).json();
    expect(byHistory.teams).toEqual(EXPECTED_TEAMS);
    expect([...byHistory.payments.map((p: { playerName: string }) => p.playerName)].sort())
      .toEqual(["Ana", "Bruno", "Cara", "Dan"]);

    const byGame = await (await getDetail(detailCtx(event.id, game.id))).json();
    expect(byGame.teams).toEqual(byHistory.teams);
    expect(byGame.payments).toEqual(byHistory.payments);
  });

  it("serves the same arrays on the list as on the detail", async () => {
    const { event, gh } = await seedSettledGame("historical");

    const detail = await (await getDetail(detailCtx(event.id, gh.id))).json();
    const list = await (await getList(listCtx(event.id))).json();
    const entry = list.data.find((e: { id: string }) => e.id === gh.id);
    expect(entry).toBeDefined();
    expect(entry.teams).toEqual(detail.teams);
    expect(entry.payments).toEqual(detail.payments);
  });

  it("falls back to the frozen copy, parsed server-side, for a pre-Game row", async () => {
    const event = await prisma.event.create({
      data: { title: "Pre-Game", location: "Pitch", dateTime: new Date("2025-01-01T18:00:00Z"), showCompetitiveData: true, teamOneName: "Ninjas", teamTwoName: "Gunas" },
    });
    const gh = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date("2025-01-01T18:00:00Z"),
        status: "played",
        source: "historical",
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        teamsSnapshot: JSON.stringify([
          { team: "Ninjas", players: [{ name: "Alice", order: 0 }] },
          { team: "Gunas", players: [{ name: "Bob", order: 0 }] },
        ]),
        paymentsSnapshot: JSON.stringify([{ playerName: "Alice", amount: 5, status: "paid", method: "cash" }]),
      },
    });

    const body = await (await getDetail(detailCtx(event.id, gh.id))).json();
    expect(body.teams).toEqual([
      { name: "Ninjas", players: ["Alice"] },
      { name: "Gunas", players: ["Bob"] },
    ]);
    expect(body.payments).toEqual([{ playerName: "Alice", amount: 5, status: "paid", method: "cash" }]);
  });

  it("gates payments to null on a password-locked event while teams stay served", async () => {
    const { event, gh } = await seedSettledGame("historical");
    const hashed = hashPassword("secret");
    await prisma.event.update({ where: { id: event.id }, data: { accessPassword: hashed } });

    const detail = await (await getDetail(detailCtx(event.id, gh.id))).json();
    expect(detail.teams).toEqual(EXPECTED_TEAMS);
    expect(detail.payments).toBeNull();
    expect(detail.paymentsSnapshot).toBeNull();

    const list = await (await getList(listCtx(event.id))).json();
    const entry = list.data.find((e: { id: string }) => e.id === gh.id);
    expect(entry.teams).toEqual(EXPECTED_TEAMS);
    expect(entry.payments).toBeNull();
  });

  it("serves empty teams and null payments for a game with no recorded lineup", async () => {
    const event = await prisma.event.create({
      data: { title: "Empty", location: "Pitch", dateTime: new Date("2026-09-07T18:00:00Z"), showCompetitiveData: true },
    });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: event.dateTime, status: "played", teamOneName: "Ninjas", teamTwoName: "Gunas" },
    });

    const res = await getDetail(detailCtx(event.id, game.id));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.teams).toEqual([]);
    expect(body.payments).toBeNull();
  });

  it("still 404s for an unknown event or history id", async () => {
    const { event } = await seedSettledGame("live");
    expect((await getDetail(detailCtx(event.id, "missing"))).status).toBe(404);
    expect((await getDetail(detailCtx("missing", "missing"))).status).toBe(404);
    expect((await getList(listCtx("missing"))).status).toBe(404);
  });
});

describe("PATCH history — dual-write unchanged, arrays served", () => {
  it("still updates both the Game rows and the blobs, and answers with the new arrays", async () => {
    const owner = await prisma.user.create({
      data: { id: "owner-1", name: "Owner", email: "owner@test.com", emailVerified: true },
    });
    mockGetSession.mockResolvedValue({ user: { id: owner.id, name: "Owner" } } as any);
    const event = await prisma.event.create({
      data: {
        title: "Patch Event",
        location: "Pitch",
        dateTime: new Date("2026-09-07T18:00:00Z"),
        maxPlayers: 10,
        ownerId: owner.id,
        teamOneName: "Reds",
        teamTwoName: "Blues",
      },
    });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: event.dateTime, status: "played", teamOneName: "Reds", teamTwoName: "Blues", scoreOne: 1, scoreTwo: 0 },
    });
    for (const [i, name] of ["Alice", "Bob", "Cara", "Dan"].entries()) {
      const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name } });
      await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ep.id, order: i } });
    }
    const gh = await prisma.gameHistory.create({
      data: {
        id: game.id,
        eventId: event.id,
        dateTime: game.dateTime,
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        teamsSnapshot: JSON.stringify([
          { team: "Reds", players: [{ name: "Alice", order: 0 }] },
          { team: "Blues", players: [{ name: "Bob", order: 0 }] },
        ]),
      },
    });

    const teamsSnapshot = [
      { team: "Crimson", players: [{ name: "Alice", order: 0 }, { name: "Dan", order: 1 }] },
      { team: "Azure", players: [{ name: "Bob", order: 0 }, { name: "Cara", order: 1 }] },
    ];
    const paymentsSnapshot = [
      { playerName: "Alice", amount: 12.5, status: "paid", method: "cash" },
      { playerName: "Bob", amount: 12.5, status: "pending" },
    ];
    const res = await PATCH(patchCtx({ id: event.id, historyId: gh.id }, { teamsSnapshot, paymentsSnapshot }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.teams).toEqual([
      { name: "Crimson", players: ["Alice", "Dan"] },
      { name: "Azure", players: ["Bob", "Cara"] },
    ]);
    const alicePayment = body.payments.find((p: { playerName: string }) => p.playerName === "Alice");
    expect(alicePayment).toMatchObject({ amount: 12.5, status: "paid" });

    // Dual-write in this change: the blob moves ...
    const updatedHistory = await prisma.gameHistory.findUniqueOrThrow({ where: { id: gh.id } });
    expect(updatedHistory.teamsSnapshot).toBe(JSON.stringify(teamsSnapshot));
    expect(JSON.parse(updatedHistory.paymentsSnapshot ?? "[]")).toEqual(paymentsSnapshot);
    // ... and so do the Game rows.
    const alice = await prisma.gameParticipant.findFirstOrThrow({
      where: { gameId: game.id, eventPlayer: { name: "Alice" } },
    });
    expect(alice.team).toBe("Crimson");
    const alicePay = await prisma.gamePayment.findFirstOrThrow({
      where: { gameId: game.id, eventPlayer: { name: "Alice" } },
    });
    expect(alicePay.amount).toBe(12.5);
    expect(alicePay.status).toBe("paid");
    expect(alicePay.method).toBe("cash");
  });
});
