import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";

vi.mock("~/lib/authenticate.server", () => ({
  authenticateRequest: vi.fn(),
  requireScope: vi.fn((ctx: any, scope: string) => {
    if (ctx.scopes.includes("*")) return true;
    return ctx.scopes.includes(scope);
  }),
}));
vi.mock("~/lib/apiRateLimit.server", async (importOriginal) => {
  const orig = (await importOriginal()) as any;
  return {
    ...orig,
    checkApiRateLimit: vi.fn(async () => ({ allowed: true, retryAfterMs: 0 })),
    extractIp: () => "127.0.0.1",
  };
});
vi.mock("~/lib/webhook.server", () => ({
  fireWebhooks: vi.fn().mockResolvedValue(undefined),
}));

import { authenticateRequest } from "~/lib/authenticate.server";
import { fireWebhooks } from "~/lib/webhook.server";
import { PUT as updateDuration } from "~/pages/api/events/[id]/duration";
const { POST } = await import("~/pages/api/mcp");

const mockAuth = vi.mocked(authenticateRequest);
const mockFireWebhooks = vi.mocked(fireWebhooks);
const PROTOCOL = "2026-07-28";

function putCtx(id: string, body: unknown) {
  return {
    request: new Request(`http://localhost/api/events/${id}/duration`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: { id },
  } as any;
}

function callTool(name: string, args: Record<string, unknown>) {
  return {
    request: new Request("http://localhost:4321/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "MCP-Protocol-Version": PROTOCOL,
        "Mcp-Method": "tools/call",
        "Mcp-Name": name,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  } as any;
}

async function seedEvent(ownerId: string | null, overrides: Record<string, unknown> = {}) {
  return prisma.event.create({
    data: {
      title: "Announcement Event",
      location: "Pitch A",
      dateTime: new Date(Date.now() + 86400_000),
      maxPlayers: 10,
      ownerId,
      ...overrides,
    },
  });
}

beforeEach(async () => {
  await prisma.notificationJob.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.eventLog.deleteMany();
  await prisma.game.deleteMany();
  await prisma.event.deleteMany();
  await prisma.$executeRawUnsafe("DELETE FROM oauthAccessToken");
  await prisma.user.deleteMany();
  vi.clearAllMocks();
});

describe("event detail change announcements", () => {
  it("announces a duration change with one event_details job and a reschedule webhook", async () => {
    const event = await seedEvent(null);

    const res = await updateDuration(putCtx(event.id, { durationMinutes: 90 }));
    expect(res.status).toBe(200);

    const jobs = await prisma.notificationJob.findMany({
      where: { eventId: event.id, type: "event_details" },
    });
    expect(jobs).toHaveLength(1);
    expect(mockFireWebhooks).toHaveBeenCalledWith(event.id, "game_rescheduled", {});
  });

  it("announces a reschedule through the update_event MCP tool", async () => {
    const owner = await prisma.user.create({
      data: {
        id: "announce-owner",
        name: "Owner",
        email: "announce-owner@test.com",
        emailVerified: true,
      },
    });
    const event = await seedEvent(owner.id);
    const game = await prisma.game.create({ data: { eventId: event.id, dateTime: event.dateTime } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    mockAuth.mockResolvedValue({
      userId: owner.id,
      scopes: ["write:events"],
      authMethod: "oauth",
      clientId: "c1",
    });

    const moved = new Date(Date.now() + 2 * 86400_000).toISOString();
    const res = await POST(
      callTool("convocados_update_event", { eventId: event.id, dateTime: moved }),
    );
    expect(res.status).toBe(200);

    const jobs = await prisma.notificationJob.findMany({
      where: { eventId: event.id, type: "event_details" },
    });
    expect(jobs).toHaveLength(1);
    expect(mockFireWebhooks).toHaveBeenCalledWith(event.id, "game_rescheduled", {});
  });

  it("announces a combined reschedule + rename/capacity edit with the written values", async () => {
    const owner = await prisma.user.create({
      data: {
        id: "combined-owner",
        name: "Owner",
        email: "combined-owner@test.com",
        emailVerified: true,
      },
    });
    const event = await seedEvent(owner.id, { title: "Old Title" });
    const game = await prisma.game.create({ data: { eventId: event.id, dateTime: event.dateTime } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    for (let i = 0; i < 10; i++) {
      const player = await prisma.eventPlayer.create({
        data: { eventId: event.id, name: `Player ${i + 1}` },
      });
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: player.id },
      });
    }
    mockAuth.mockResolvedValue({
      userId: owner.id,
      scopes: ["write:events"],
      authMethod: "oauth",
      clientId: "c1",
    });

    const moved = new Date(Date.now() + 2 * 86400_000).toISOString();
    const res = await POST(
      callTool("convocados_update_event", {
        eventId: event.id,
        dateTime: moved,
        maxPlayers: 12,
        title: "New Title",
      }),
    );
    expect(res.status).toBe(200);

    const jobs = await prisma.notificationJob.findMany({
      where: { eventId: event.id, type: "event_details" },
    });
    expect(jobs).toHaveLength(1);
    const payload = JSON.parse(jobs[0].payload);
    expect(payload.title).toBe("New Title");
    expect(payload.params.title).toBe("New Title");
    expect(payload.spotsLeft).toBe(2);
  });
});
