import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { auth } from "~/lib/auth.server";

const prisma = new PrismaClient();

import { PUT as updateShowCompetitiveData } from "~/pages/api/events/[id]/show-competitive-data";
import { GET as getRatings } from "~/pages/api/events/[id]/ratings/index";
import { GET as getHistory } from "~/pages/api/events/[id]/history/index";
import { GET as getHistoryEntry } from "~/pages/api/events/[id]/history/[historyId]";
import { GET as getMatchStats } from "~/pages/api/events/[id]/match-stats";
import { GET as getMatchEvents } from "~/pages/api/events/[id]/history/[historyId]/match-events";

function ctx(params: Record<string, string>, body?: unknown, method = "GET") {
  const request = new Request("http://localhost/api/test", {
    method: body !== undefined ? (method === "GET" ? "POST" : method) : method,
    headers: { "content-type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { request, params, url: new URL(request.url) } as any;
}

function putCtx(params: Record<string, string>, body: unknown) {
  return ctx(params, body, "PUT");
}

async function seedEvent(overrides: Record<string, unknown> = {}) {
  return (await prisma.event.create({
    data: {
      title: "Test Event",
      location: "Pitch A",
      dateTime: new Date(Date.now() + 86400_000),
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      ...overrides,
    },
  })).id;
}

async function seedUser(overrides: Record<string, unknown> = {}) {
  const id = `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await prisma.user.create({
    data: { id, name: "Test User", email: `${id}@test.com`, emailVerified: false, ...overrides },
  });
  return id;
}

beforeEach(async () => {
  await resetRateLimitStore();
  await resetApiRateLimitStore();
  await prisma.playerRating.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.player.deleteMany();
  await prisma.eventAdmin.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ─── PUT /api/events/[id]/show-competitive-data ──────────────────────────────

describe("PUT /api/events/[id]/show-competitive-data", () => {
  it("toggles showCompetitiveData", async () => {
    const id = await seedEvent();
    const res = await updateShowCompetitiveData(putCtx({ id }, { showCompetitiveData: false }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.showCompetitiveData).toBe(false);
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event!.showCompetitiveData).toBe(false);
  });

  it("returns 404 for unknown event", async () => {
    const res = await updateShowCompetitiveData(putCtx({ id: "nonexistent" }, { showCompetitiveData: false }));
    expect(res.status).toBe(404);
  });

  it("returns 403 when owned event and request is not from owner", async () => {
    const userId = await seedUser();
    const id = await seedEvent({ ownerId: userId });
    const res = await updateShowCompetitiveData(putCtx({ id }, { showCompetitiveData: false }));
    expect(res.status).toBe(403);
  });
});

// ─── GET /api/events/[id]/ratings — respects showCompetitiveData ─────────────

describe("GET /api/events/[id]/ratings with showCompetitiveData", () => {
  it("returns ratings to the owner when showCompetitiveData is true", async () => {
    const ownerId = await seedUser();
    const id = await seedEvent({ showCompetitiveData: true, ownerId });
    await prisma.playerRating.create({ data: { eventId: id, name: "Alice", rating: 1100, gamesPlayed: 3, wins: 2, draws: 0, losses: 1 } });
    vi.spyOn(auth.api, "getSession").mockResolvedValue({ user: { id: ownerId, name: "Test User" } } as any);
    const res = await getRatings(ctx({ id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.length).toBe(1);
    expect(body.data[0].name).toBe("Alice");
  });

  it("returns 403 for non-admins when showCompetitiveData is false on owned event", async () => {
    const userId = await seedUser();
    const id = await seedEvent({ ownerId: userId, showCompetitiveData: false });
    await prisma.playerRating.create({ data: { eventId: id, name: "Alice", rating: 1100, gamesPlayed: 3, wins: 2, draws: 0, losses: 1 } });
    const res = await getRatings(ctx({ id }));
    expect(res.status).toBe(403);
  });

  it("returns 403 for a non-admin even when showCompetitiveData is true on an owned event", async () => {
    const userId = await seedUser();
    const id = await seedEvent({ ownerId: userId, showCompetitiveData: true });
    await prisma.playerRating.create({ data: { eventId: id, name: "Alice", rating: 1100 } });
    const res = await getRatings(ctx({ id }));
    expect(res.status).toBe(403);
  });

  it("returns ratings to the owner when showCompetitiveData is false", async () => {
    const ownerId = await seedUser();
    const id = await seedEvent({ ownerId, showCompetitiveData: false });
    await prisma.playerRating.create({ data: { eventId: id, name: "Alice", rating: 1100 } });
    vi.spyOn(auth.api, "getSession").mockResolvedValue({ user: { id: ownerId, name: "Test User" } } as any);
    const res = await getRatings(ctx({ id }));
    expect(res.status).toBe(200);
  });

  it("returns ratings to an event admin when showCompetitiveData is false", async () => {
    const ownerId = await seedUser();
    const adminId = await seedUser({ name: "Admin" });
    const id = await seedEvent({ ownerId, showCompetitiveData: false });
    await prisma.playerRating.create({ data: { eventId: id, name: "Alice", rating: 1100 } });
    await prisma.eventAdmin.create({ data: { eventId: id, userId: adminId } });
    vi.spyOn(auth.api, "getSession").mockResolvedValue({ user: { id: adminId, name: "Admin" } } as any);
    const res = await getRatings(ctx({ id }));
    expect(res.status).toBe(200);
  });

  it("returns 403 for an ownerless event (no owner/admin)", async () => {
    const id = await seedEvent({ ownerId: null, showCompetitiveData: false });
    await prisma.playerRating.create({ data: { eventId: id, name: "Bob", rating: 1050, gamesPlayed: 1, wins: 1, draws: 0, losses: 0 } });
    const res = await getRatings(ctx({ id }));
    expect(res.status).toBe(403);
  });
});

// ─── GET /api/events/[id]/history — respects showCompetitiveData ─────────────

describe("GET /api/events/[id]/history with showCompetitiveData", () => {
  it("returns scores when showCompetitiveData is true", async () => {
    const id = await seedEvent({ showCompetitiveData: true });
    await prisma.gameHistory.create({
      data: { eventId: id, dateTime: new Date(), teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1 },
    });
    const res = await getHistory(ctx({ id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data[0].scoreOne).toBe(3);
    expect(body.data[0].scoreTwo).toBe(1);
  });

  it("hides scores for non-admins when showCompetitiveData is false", async () => {
    const userId = await seedUser();
    const id = await seedEvent({ ownerId: userId, showCompetitiveData: false });
    await prisma.gameHistory.create({
      data: { eventId: id, dateTime: new Date(), teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1 },
    });
    const res = await getHistory(ctx({ id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data[0].scoreOne).toBeNull();
    expect(body.data[0].scoreTwo).toBeNull();
    expect(body.data[0].eloUpdates).toBeNull();
  });

  it("still returns team info when scores are hidden", async () => {
    const userId = await seedUser();
    const id = await seedEvent({ ownerId: userId, showCompetitiveData: false });
    await prisma.gameHistory.create({
      data: { eventId: id, dateTime: new Date(), teamOneName: "Tigers", teamTwoName: "Bears", scoreOne: 2, scoreTwo: 2 },
    });
    const res = await getHistory(ctx({ id }));
    const body = await res.json();
    expect(body.data[0].teamOneName).toBe("Tigers");
    expect(body.data[0].teamTwoName).toBe("Bears");
  });
});

// ─── Every competitive-data route shares one visibility verdict ─────────────

// #2220: showCompetitiveData hid scores on /history, but the goal timeline
// (scorer, assist, team, minute) still shipped to every viewer, and
// /match-events only ever let the owner through. These four viewers must now
// get the same verdict from every route that reads the same MatchEvent rows.
const COMPETITIVE_DATA_VIEWERS = [
  { viewer: "owner", seesCompetitiveData: true },
  { viewer: "admin", seesCompetitiveData: true },
  { viewer: "player", seesCompetitiveData: false },
  { viewer: "anonymous", seesCompetitiveData: false },
] as const;

type CompetitiveDataViewer = (typeof COMPETITIVE_DATA_VIEWERS)[number]["viewer"];

async function seedCompetitiveDataEvent() {
  const ownerId = await seedUser();
  const adminId = await seedUser();
  const playerId = await seedUser();
  const eventId = await seedEvent({ ownerId, showCompetitiveData: false });
  await prisma.eventAdmin.create({ data: { eventId, userId: adminId } });
  // A linked roster player: having played the game is not a licence to read
  // what the owner hid.
  await prisma.eventPlayer.create({ data: { eventId, name: "Alice", userId: playerId } });
  const history = await prisma.gameHistory.create({
    data: {
      eventId,
      dateTime: new Date(),
      status: "played",
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      scoreOne: 1,
      scoreTwo: 1,
    },
  });
  await prisma.matchEvent.create({
    data: { gameHistoryId: history.id, type: "goal", team: "one", scorerName: "Alice" },
  });
  await prisma.matchEvent.create({
    data: { gameHistoryId: history.id, type: "goal", team: "two", scorerName: "Bob" },
  });
  return { eventId, historyId: history.id, ownerId, adminId, playerId };
}

async function actAsCompetitiveViewer(
  viewer: CompetitiveDataViewer,
  ids: { ownerId: string; adminId: string; playerId: string },
) {
  const userId = viewer === "owner"
    ? ids.ownerId
    : viewer === "admin"
      ? ids.adminId
      : viewer === "player"
        ? ids.playerId
        : null;
  vi.spyOn(auth.api, "getSession").mockResolvedValue(
    userId ? ({ user: { id: userId, name: viewer } } as any) : null,
  );
}

describe.each(COMPETITIVE_DATA_VIEWERS)(
  "showCompetitiveData=false — $viewer",
  ({ viewer, seesCompetitiveData }) => {
    it(`${seesCompetitiveData ? "keeps" : "hides"} scores and the goal timeline on /history`, async () => {
      const ids = await seedCompetitiveDataEvent();
      await actAsCompetitiveViewer(viewer, ids);

      const res = await getHistory(ctx({ id: ids.eventId }));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data[0].scoreOne).toBe(seesCompetitiveData ? 1 : null);
      expect(body.data[0].matchEvents).toHaveLength(seesCompetitiveData ? 2 : 0);
    });

    it(`${seesCompetitiveData ? "keeps" : "hides"} scores and the goal timeline on /history/[historyId]`, async () => {
      const ids = await seedCompetitiveDataEvent();
      await actAsCompetitiveViewer(viewer, ids);

      const res = await getHistoryEntry(ctx({ id: ids.eventId, historyId: ids.historyId }));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.scoreOne).toBe(seesCompetitiveData ? 1 : null);
      expect(body.matchEvents).toHaveLength(seesCompetitiveData ? 2 : 0);
    });

    it(`${seesCompetitiveData ? "keeps" : "hides"} the scorer table on /match-stats`, async () => {
      const ids = await seedCompetitiveDataEvent();
      await actAsCompetitiveViewer(viewer, ids);

      const res = await getMatchStats(ctx({ id: ids.eventId }));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.scorers).toHaveLength(seesCompetitiveData ? 2 : 0);
    });

    it(`${seesCompetitiveData ? "serves" : "refuses"} the timeline on /history/[historyId]/match-events`, async () => {
      const ids = await seedCompetitiveDataEvent();
      await actAsCompetitiveViewer(viewer, ids);

      const res = await getMatchEvents(ctx({ id: ids.eventId, historyId: ids.historyId }));
      if (seesCompetitiveData) {
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.events).toHaveLength(2);
      } else {
        expect(res.status).toBe(403);
      }
    });
  },
);
