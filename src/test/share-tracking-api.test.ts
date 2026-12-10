import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { POST } from "~/pages/api/events/[id]/share";
import { getSession } from "~/lib/auth.helpers.server";

vi.mock("~/lib/auth.helpers.server", () => ({ getSession: vi.fn() }));
const mockGetSession = vi.mocked(getSession);

function ctx(id: string) {
  return { params: { id }, request: new Request("http://localhost/api/events/x/share", { method: "POST" }) } as any;
}

beforeEach(async () => {
  await prisma.eventLog.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
  vi.clearAllMocks();
  mockGetSession.mockResolvedValue(null);
});

async function seed() {
  await prisma.user.create({ data: { id: "u1", name: "Ana", email: "ana@t.com", emailVerified: true } });
  await prisma.event.create({
    data: { id: "e1", title: "Game", location: "Court", dateTime: new Date(), maxPlayers: 10, ownerId: "u1" },
  });
}

describe("POST /api/events/[id]/share", () => {
  it("records one result_shared row for a signed-in viewer", async () => {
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
