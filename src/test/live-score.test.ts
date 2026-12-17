import { it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
const mockGetSession = vi.fn(), mockCheckOwnership = vi.fn();
vi.mock("~/lib/auth.helpers.server", () => ({ getSession: (...a: unknown[]) => mockGetSession(...a), checkOwnership: (...a: unknown[]) => mockCheckOwnership(...a), checkEventAdmin: vi.fn().mockResolvedValue(false) }));
const { POST, GET } = await import("~/pages/api/events/[id]/live-score");
const url = "http://localhost/api/events/e1/live-score";
const ctx = (body?: unknown) => ({ request: new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? "{bad" : JSON.stringify(body) }), params: { id: "e1" } }) as never;
const getCtx = { request: new Request(url), params: { id: "e1" } } as never;
const asUser = (id: string | null, owner = false) => { mockGetSession.mockResolvedValue(id ? { user: { id, name: id } } : null); mockCheckOwnership.mockResolvedValue({ isOwner: owner, isAdmin: false }); };
async function seed(sport = "football-5v5") {
  const user = await prisma.user.create({ data: { id: "owner-1", name: "Owner", email: "owner@test.com", emailVerified: true } });
  const event = await prisma.event.create({ data: { id: "e1", title: "Live Game", location: "Pitch", dateTime: new Date(), maxPlayers: 10, ownerId: user.id, sport } });
  const game = await prisma.game.create({ data: { eventId: event.id, dateTime: event.dateTime, status: "upcoming" } });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
}
beforeEach(async () => {
  vi.clearAllMocks(); await Promise.all([resetApiRateLimitStore(), resetRateLimitStore()]);
  for (const m of ["gamePayment", "gameParticipant", "game", "gameHistory", "player", "eventPlayer", "event", "user"] as const) await (prisma[m] as never as { deleteMany: () => Promise<unknown> }).deleteMany();
  asUser("owner-1", true);
});
it("increments on the server for a player, so two taps at once both count", async () => {
  await seed();
  await prisma.user.create({ data: { id: "player-1", name: "Player", email: "p@test.com", emailVerified: true } });
  await prisma.player.create({ data: { eventId: "e1", name: "Player", userId: "player-1" } });
  asUser("player-1");
  await Promise.all([POST(ctx({ side: "one", delta: 1 })), POST(ctx({ side: "one", delta: 1 }))]);
  expect((await prisma.game.findFirstOrThrow({ where: { eventId: "e1" } })).scoreOne).toBe(2);
  await prisma.game.updateMany({ data: { scoreOne: 4, scoreTwo: 2 } });
  expect(await (await POST(ctx({ side: "one", score: 3 }))).json()).toEqual({ scoreOne: 3, scoreTwo: 2 });
  asUser(null); const anon = await GET(getCtx);
  expect([anon.status, await anon.json()]).toEqual([200, { scoreOne: 3, scoreTwo: 2 }]);
});
it("refuses the public read on a password-locked event", async () => {
  await seed();
  await prisma.game.updateMany({ data: { scoreOne: 3, scoreTwo: 2 } });
  await prisma.event.update({ where: { id: "e1" }, data: { accessPassword: "$2b$10$notarealhash" } });
  asUser(null);
  expect((await GET(getCtx)).status).toBe(403);
  asUser("owner-1", true);
  const ownerRes = await GET(getCtx);
  expect([ownerRes.status, await ownerRes.json()]).toEqual([200, { scoreOne: 3, scoreTwo: 2 }]);
});
it("refuses unauthenticated and unknown callers, and rejects invalid input", async () => {
  await seed();
  mockGetSession.mockResolvedValueOnce(null);
  expect((await POST(ctx({ side: "one", delta: 1 }))).status).toBe(401);
  asUser("x"); expect((await POST(ctx({ side: "one", delta: 1 }))).status).toBe(403);
  asUser("owner-1", true);
  for (const body of [undefined, { side: "sideways" }, { side: "one", score: -1 }, { side: "one", delta: 0 }]) expect((await POST(ctx(body))).status).toBe(400);
  expect((await prisma.game.findFirstOrThrow({ where: { eventId: "e1" } })).scoreOne).toBeNull();
});
it("refuses set sports, a game that is not in progress, and a missing current game", async () => {
  await seed("tennis"); expect((await POST(ctx({ side: "one", delta: 1 }))).status).toBe(400);
  await prisma.event.update({ where: { id: "e1" }, data: { sport: "football-5v5" } });
  await prisma.game.updateMany({ data: { status: "cancelled" } }); expect((await POST(ctx({ side: "one", delta: 1 }))).status).toBe(409);
  await prisma.game.updateMany({ data: { status: "played" } }); expect((await POST(ctx({ side: "one", delta: 1 }))).status).toBe(409);
  await prisma.event.update({ where: { id: "e1" }, data: { currentGameId: null } }); expect((await POST(ctx({ side: "one", delta: 1 }))).status).toBe(409);
  await prisma.event.deleteMany(); expect((await POST(ctx({ side: "one", delta: 1 }))).status).toBe(404);
});
it("stores a whole set list and derives the scalar only once every set is won, including tiebreaks", async () => {
  await seed("tennis");
  const inProgress = [{ teamOne: 6, teamTwo: 4 }, { teamOne: 3, teamTwo: 2 }];
  expect(await (await POST(ctx({ scoreSets: inProgress }))).json()).toEqual({ scoreOne: null, scoreTwo: null, scoreSets: inProgress });
  const complete = [{ teamOne: 6, teamTwo: 4 }, { teamOne: 6, teamTwo: 3 }];
  expect(await (await POST(ctx({ scoreSets: complete }))).json()).toEqual({ scoreOne: 2, scoreTwo: 0, scoreSets: complete });
  const tiebreak = [{ teamOne: 6, teamTwo: 6, tiebreakTeamOne: 7, tiebreakTeamTwo: 5 }, { teamOne: 0, teamTwo: 6 }];
  expect(await (await POST(ctx({ scoreSets: tiebreak }))).json()).toEqual({ scoreOne: 1, scoreTwo: 1, scoreSets: tiebreak });
  expect(JSON.parse((await prisma.game.findFirstOrThrow({ where: { eventId: "e1" } })).scoreSets!)).toEqual(tiebreak);
  asUser(null);
  expect(await (await GET(getCtx)).json()).toEqual({ scoreOne: 1, scoreTwo: 1, scoreSets: tiebreak });
});
it("rejects invalid set payloads and a set list on a standard sport", async () => {
  await seed("tennis");
  for (const scoreSets of ["not-an-array", [{ teamOne: -1, teamTwo: 4 }], Array.from({ length: 6 }, () => ({ teamOne: 1, teamTwo: 0 })), [{ teamOne: 6, teamTwo: 6, tiebreakTeamOne: 7 }], [{ teamOne: 3, teamTwo: 2, pointTeamOne: 2, pointTeamTwo: 3 }]]) {
    expect((await POST(ctx({ scoreSets }))).status).toBe(400);
  }
  expect((await prisma.game.findFirstOrThrow({ where: { eventId: "e1" } })).scoreSets).toBeNull();
  await prisma.event.update({ where: { id: "e1" }, data: { sport: "football-5v5" } });
  expect((await POST(ctx({ scoreSets: [{ teamOne: 6, teamTwo: 4 }] }))).status).toBe(400);
});
it("applies the owner/admin/player gate and the in-progress gate to set writes", async () => {
  await seed("tennis");
  const sets = [{ teamOne: 1, teamTwo: 0 }];
  mockGetSession.mockResolvedValueOnce(null);
  expect((await POST(ctx({ scoreSets: sets }))).status).toBe(401);
  asUser("x"); expect((await POST(ctx({ scoreSets: sets }))).status).toBe(403);
  await prisma.user.create({ data: { id: "player-1", name: "Player", email: "p@test.com", emailVerified: true } });
  await prisma.player.create({ data: { eventId: "e1", name: "Player", userId: "player-1" } });
  asUser("player-1"); expect((await POST(ctx({ scoreSets: sets }))).status).toBe(200);
  await prisma.game.updateMany({ data: { status: "cancelled" } });
  expect((await POST(ctx({ scoreSets: sets }))).status).toBe(409);
  await prisma.game.updateMany({ data: { status: "played" } });
  expect((await POST(ctx({ scoreSets: sets }))).status).toBe(409);
  await prisma.event.update({ where: { id: "e1" }, data: { currentGameId: null } });
  expect((await POST(ctx({ scoreSets: sets }))).status).toBe(409);
  await prisma.event.deleteMany();
  expect((await POST(ctx({ scoreSets: sets }))).status).toBe(404);
});
it("clears a set score and its derived scalar with scoreSets: null", async () => {
  await seed("tennis");
  await POST(ctx({ scoreSets: [{ teamOne: 6, teamTwo: 4 }] }));
  expect(await (await POST(ctx({ scoreSets: null }))).json()).toEqual({ scoreOne: null, scoreTwo: null, scoreSets: null });
  const game = await prisma.game.findFirstOrThrow({ where: { eventId: "e1" } });
  expect([game.scoreOne, game.scoreTwo, game.scoreSets]).toEqual([null, null, null]);
});
