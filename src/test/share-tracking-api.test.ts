import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { POST } from "~/pages/api/events/[id]/share";
import { getSession } from "~/lib/auth.helpers.server";
import { authenticateRequest } from "~/lib/authenticate.server";
import { getAdminStats } from "~/lib/admin.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/auth.helpers.server")>()),
  getSession: vi.fn(),
}));
vi.mock("~/lib/authenticate.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/authenticate.server")>()),
  authenticateRequest: vi.fn(),
}));
const mockGetSession = vi.mocked(getSession);
const mockAuthenticateRequest = vi.mocked(authenticateRequest);

function ctx(id: string) {
  return { params: { id }, request: new Request("http://localhost/api/events/x/share", { method: "POST" }) } as any;
}

beforeEach(async () => {
  await prisma.eventLog.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
  resetApiRateLimitStore();
  vi.clearAllMocks();
  mockGetSession.mockResolvedValue(null);
  mockAuthenticateRequest.mockResolvedValue(null);
});

async function seed() {
  await prisma.user.create({ data: { id: "u1", name: "Ana", email: "ana@t.com", emailVerified: true } });
  await prisma.user.create({ data: { id: "u2", name: "Stranger", email: "stranger@t.com", emailVerified: true } });
  await prisma.event.create({
    data: { id: "e1", title: "Game", location: "Court", dateTime: new Date(), maxPlayers: 10, ownerId: "u1" },
  });
  // u1 is a roster player (eligible); u2 has no link to the event.
  await prisma.eventPlayer.create({ data: { eventId: "e1", name: "Ana", userId: "u1" } });
}

describe("POST /api/events/[id]/share", () => {
  it("records one result_shared row for an eligible signed-in viewer", async () => {
    await seed();
    mockGetSession.mockResolvedValue({ user: { id: "u1", name: "Ana" } } as any);

    const res = await POST(ctx("e1"));
    expect(res.status).toBe(204);
    const rows = await prisma.eventLog.findMany({ where: { eventId: "e1" } });
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("result_shared");
    expect(rows[0].actorId).toBe("u1");
  });

  it("dedupes repeat taps the same day", async () => {
    await seed();
    mockGetSession.mockResolvedValue({ user: { id: "u1", name: "Ana" } } as any);

    await POST(ctx("e1"));
    await POST(ctx("e1"));
    expect(await prisma.eventLog.count({ where: { eventId: "e1", action: "result_shared" } })).toBe(1);
  });

  it("rejects a signed-in stranger with no link to the event", async () => {
    await seed();
    mockGetSession.mockResolvedValue({ user: { id: "u2", name: "Stranger" } } as any);

    const res = await POST(ctx("e1"));
    expect(res.status).toBe(403);
    expect(await prisma.eventLog.count()).toBe(0);
  });

  it("still rejects a stranger who minted a follow first (the follow-then-share forge)", async () => {
    await seed();
    // The exact state POST /follow leaves behind for any signed-in stranger:
    // a self-created EventFollow row, no other link to the game.
    await prisma.eventFollow.create({ data: { eventId: "e1", userId: "u2" } });
    mockGetSession.mockResolvedValue({ user: { id: "u2", name: "Stranger" } } as any);

    const res = await POST(ctx("e1"));
    expect(res.status).toBe(403);
    expect(await prisma.eventLog.count()).toBe(0);
  });

  it("keeps the password gate: a roster player locked out of a locked event cannot mint a share", async () => {
    await seed();
    await prisma.event.update({ where: { id: "e1" }, data: { accessPassword: "$2b$10$hash" } });
    await prisma.event.update({ where: { id: "e1" }, data: { ownerId: "u2" } });
    mockGetSession.mockResolvedValue({ user: { id: "u1", name: "Ana" } } as any);

    const res = await POST(ctx("e1"));
    expect(res.status).toBe(403);
    expect(await prisma.eventLog.count()).toBe(0);
  });

  it("still counts a roster player of a locked event who holds an invite", async () => {
    await seed();
    await prisma.event.update({ where: { id: "e1" }, data: { accessPassword: "$2b$10$hash", ownerId: "u2" } });
    await prisma.eventInvite.create({ data: { eventId: "e1", userId: "u1" } });
    mockGetSession.mockResolvedValue({ user: { id: "u1", name: "Ana" } } as any);

    const res = await POST(ctx("e1"));
    expect(res.status).toBe(204);
    expect(await prisma.eventLog.count({ where: { action: "result_shared" } })).toBe(1);
  });

  it("rejects a read-only token even for an eligible viewer", async () => {
    await seed();
    mockGetSession.mockResolvedValue({ user: { id: "u1", name: "Ana" } } as any);
    mockAuthenticateRequest.mockResolvedValue({ userId: "u1", scopes: ["read"], authMethod: "oauth" } as any);

    const res = await POST(ctx("e1"));
    expect(res.status).toBe(403);
    expect(await prisma.eventLog.count()).toBe(0);
  });

  it("counts concurrent duplicate POSTs as exactly one share", async () => {
    await seed();
    mockGetSession.mockResolvedValue({ user: { id: "u1", name: "Ana" } } as any);

    const results = await Promise.all([POST(ctx("e1")), POST(ctx("e1")), POST(ctx("e1"))]);
    expect(results.map((r) => r.status)).toEqual([204, 204, 204]);

    const stats = await getAdminStats();
    expect(stats.loop.resultShares).toBe(1);
  });

  it("rejects anonymous shares (the client still shares; only counting is skipped)", async () => {
    await seed();
    const res = await POST(ctx("e1"));
    expect(res.status).toBe(401);
    expect(await prisma.eventLog.count()).toBe(0);
  });

  it("404s for an unknown event", async () => {
    mockGetSession.mockResolvedValue({ user: { id: "u1", name: "Ana" } } as any);
    expect((await POST(ctx("nope"))).status).toBe(404);
  });
});
