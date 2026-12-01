import { it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
const mockGetSession = vi.fn();
const mockCheckOwnership = vi.fn();
vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: (...args: unknown[]) => mockGetSession(...args),
  checkOwnership: (...args: unknown[]) => mockCheckOwnership(...args),
  checkEventAdmin: vi.fn().mockResolvedValue(false),
}));
const { POST, GET } = await import("~/pages/api/events/[id]/live-score");
const ctx = (body?: unknown) => ({ request: new Request("http://localhost/api/events/e1/live-score", { method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? "{bad" : JSON.stringify(body) }), params: { id: "e1" } }) as never;
async function seed(opts: { sport?: string } = {}) {
  const user = await prisma.user.create({ data: { id: "owner-1", name: "Owner", email: "owner@test.com", emailVerified: true } });
  const event = await prisma.event.create({ data: { id: "e1", title: "Live Game", location: "Pitch", dateTime: new Date(), maxPlayers: 10, ownerId: user.id, sport: opts.sport ?? "football-5v5" } });
  const game = await prisma.game.create({ data: { eventId: event.id, dateTime: event.dateTime, status: "upcoming" } });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
}
beforeEach(async () => {
  vi.clearAllMocks();
  await resetApiRateLimitStore();
  await resetRateLimitStore();
  for (const m of ["gamePayment", "gameParticipant", "game", "gameHistory", "player", "eventPlayer", "event", "user"] as const) await (prisma[m] as never as { deleteMany: () => Promise<unknown> }).deleteMany();
  mockGetSession.mockResolvedValue({ user: { id: "owner-1", name: "Owner" } });
  mockCheckOwnership.mockResolvedValue({ isOwner: true, isAdmin: false });
});
  it("increments on the server for a player, so two taps at once both count", async () => {
    await seed();
    await prisma.user.create({ data: { id: "player-1", name: "Player", email: "p@test.com", emailVerified: true } });
    await prisma.player.create({ data: { eventId: "e1", name: "Player", userId: "player-1" } });
    mockGetSession.mockResolvedValue({ user: { id: "player-1", name: "Player" } });
    mockCheckOwnership.mockResolvedValue({ isOwner: false, isAdmin: false });
    await Promise.all([POST(ctx({ side: "one", delta: 1 })), POST(ctx({ side: "one", delta: 1 }))]);
    expect((await prisma.game.findFirstOrThrow({ where: { eventId: "e1" } })).scoreOne).toBe(2);
    await prisma.game.updateMany({ data: { scoreOne: 4, scoreTwo: 2 } });
    expect(await (await POST(ctx({ side: "one", score: 3 }))).json()).toEqual({ scoreOne: 3, scoreTwo: 2 });
    const getCtx = { request: new Request("http://localhost/api/events/e1/live-score"), params: { id: "e1" } } as never;
    mockGetSession.mockResolvedValue(null);
    const anon = await GET(getCtx);
    expect([anon.status, await anon.json()]).toEqual([200, { scoreOne: 3, scoreTwo: 2 }]);
  });
  it("refuses unauthenticated and unknown callers, and rejects invalid input", async () => {
    await seed();
    mockGetSession.mockResolvedValueOnce(null);
    expect((await POST(ctx({ side: "one", delta: 1 }))).status).toBe(401);
    mockGetSession.mockResolvedValue({ user: { id: "x" } });
    mockCheckOwnership.mockResolvedValue({ isOwner: false, isAdmin: false });
    expect((await POST(ctx({ side: "one", delta: 1 }))).status).toBe(403);
    mockGetSession.mockResolvedValue({ user: { id: "owner-1" } });
    mockCheckOwnership.mockResolvedValue({ isOwner: true, isAdmin: false });
    for (const body of [undefined, { side: "sideways" }, { side: "one", score: -1 }, { side: "one", delta: 0 }]) expect((await POST(ctx(body))).status).toBe(400);
    expect((await prisma.game.findFirstOrThrow({ where: { eventId: "e1" } })).scoreOne).toBeNull();
  });
  it("refuses set sports, a game that is not in progress, and a missing current game", async () => {
    await seed({ sport: "tennis" });
    expect((await POST(ctx({ side: "one", delta: 1 }))).status).toBe(400);
    await prisma.event.update({ where: { id: "e1" }, data: { sport: "football-5v5" } });
    await prisma.game.updateMany({ data: { status: "cancelled" } });
    expect((await POST(ctx({ side: "one", delta: 1 }))).status).toBe(409);
    await prisma.game.updateMany({ data: { status: "played" } });
    expect((await POST(ctx({ side: "one", delta: 1 }))).status).toBe(409);
    await prisma.event.update({ where: { id: "e1" }, data: { currentGameId: null } });
    expect((await POST(ctx({ side: "one", delta: 1 }))).status).toBe(409);
    await prisma.event.deleteMany();
    expect((await POST(ctx({ side: "one", delta: 1 }))).status).toBe(404);
  });
