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
it("stores a valid set list for a set sport and derives the scalar only for a complete match", async () => {
  await seed("tennis");
  const sets = [{ teamOne: 6, teamTwo: 4 }, { teamOne: 7, teamTwo: 6, tiebreakTeamOne: 8, tiebreakTeamTwo: 6 }];
  const res = await POST(ctx({ scoreSets: sets }));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ scoreOne: 2, scoreTwo: 0, scoreSets: sets });
  const game = await prisma.game.findFirstOrThrow({ where: { eventId: "e1" } });
  expect(JSON.parse(game.scoreSets!)).toEqual(sets);
  expect([game.scoreOne, game.scoreTwo]).toEqual([2, 0]);
  // A third set still in play is not a final match: the derived scalar clears.
  const partial = [...sets, { teamOne: 1, teamTwo: 0 }];
  const partialRes = await POST(ctx({ scoreSets: partial }));
  expect([partialRes.status, await partialRes.json()]).toEqual([200, { scoreOne: null, scoreTwo: null, scoreSets: partial }]);
  const updated = await prisma.game.findFirstOrThrow({ where: { eventId: "e1" } });
  expect(JSON.parse(updated.scoreSets!)).toEqual(partial);
  expect([updated.scoreOne, updated.scoreTwo]).toEqual([null, null]);
  // An event player (not just the owner) keeps #1480's write authority on set sports.
  await prisma.user.create({ data: { id: "player-1", name: "Player", email: "setplayer@test.com", emailVerified: true } });
  await prisma.player.create({ data: { eventId: "e1", name: "Player", userId: "player-1" } });
  asUser("player-1");
  const asPlayer = await POST(ctx({ scoreSets: sets }));
  expect([asPlayer.status, (await asPlayer.json() as { scoreOne: number }).scoreOne]).toEqual([200, 2]);
});
it("rejects an invalid set-list matrix and set/scalar writes on the wrong sport", async () => {
  await seed("padel");
  const bad = [
    { scoreSets: "not an array" },
    { scoreSets: [{ teamOne: -1, teamTwo: 4 }] },
    { scoreSets: Array.from({ length: 6 }, () => ({ teamOne: 1, teamTwo: 0 })) },
    { scoreSets: [{ teamOne: 6, teamTwo: 6, tiebreakTeamOne: 7 }] },
    { scoreSets: [{ teamOne: 0, teamTwo: 0, pointTeamOne: 2 }] },
    { side: "one", delta: 1 },
  ];
  for (const body of bad) expect((await POST(ctx(body))).status).toBe(400);
  expect((await prisma.game.findFirstOrThrow({ where: { eventId: "e1" } })).scoreSets).toBeNull();
  await prisma.event.update({ where: { id: "e1" }, data: { sport: "football-5v5" } });
  expect((await POST(ctx({ scoreSets: [] }))).status).toBe(400);
});
it("clears sets, exposes them on GET, and keeps the auth and game-state guards on set writes", async () => {
  await seed("tennis");
  const empty = await POST(ctx({ scoreSets: [] }));
  expect([empty.status, await empty.json()]).toEqual([200, { scoreOne: null, scoreTwo: null, scoreSets: [] }]);
  const sets = [{ teamOne: 6, teamTwo: 4 }];
  await POST(ctx({ scoreSets: sets }));
  asUser(null);
  expect(await (await GET(getCtx)).json()).toEqual({ scoreOne: 1, scoreTwo: 0, scoreSets: sets });
  asUser("owner-1", true);
  const cleared = await POST(ctx({ scoreSets: null }));
  expect([cleared.status, await cleared.json()]).toEqual([200, { scoreOne: null, scoreTwo: null, scoreSets: null }]);
  const game = await prisma.game.findFirstOrThrow({ where: { eventId: "e1" } });
  expect([game.scoreSets, game.scoreOne, game.scoreTwo]).toEqual([null, null, null]);
  asUser(null); expect((await POST(ctx({ scoreSets: [] }))).status).toBe(401);
  asUser("x"); expect((await POST(ctx({ scoreSets: [] }))).status).toBe(403);
  asUser("owner-1", true);
  await prisma.game.updateMany({ data: { status: "cancelled" } }); expect((await POST(ctx({ scoreSets: [] }))).status).toBe(409);
  await prisma.game.updateMany({ data: { status: "played" } }); expect((await POST(ctx({ scoreSets: [] }))).status).toBe(409);
  await prisma.game.updateMany({ data: { status: "upcoming" } });
  await prisma.event.update({ where: { id: "e1" }, data: { currentGameId: null } }); expect((await POST(ctx({ scoreSets: [] }))).status).toBe(409);
});
