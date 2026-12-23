import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { getDefaultFormation } from "~/lib/formations";

vi.mock("~/lib/authenticate.server", () => ({
  authenticateRequest: vi.fn(),
  requireScope: vi.fn((ctx: any, scope: string) => {
    if (ctx.scopes.includes("*")) return true;
    return ctx.scopes.includes(scope);
  }),
}));
vi.mock("~/lib/apiRateLimit.server", async (importOriginal) => {
  const orig = (await importOriginal()) as any;
  return { ...orig, checkApiRateLimit: vi.fn(async () => ({ allowed: true, retryAfterMs: 0 })), extractIp: () => "127.0.0.1" };
});

import { authenticateRequest } from "~/lib/authenticate.server";
const { POST } = await import("~/pages/api/mcp");
const mockAuth = vi.mocked(authenticateRequest);
const PROTOCOL = "2026-07-28";

function makeRequest(body: any, headers: Record<string, string> = {}) {
  return new Request("http://localhost:4321/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}
function ctx(req: Request) {
  return { request: req } as any;
}
function callTool(name: string, args: Record<string, unknown>) {
  return makeRequest(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    { "MCP-Protocol-Version": PROTOCOL, "Mcp-Method": "tools/call", "Mcp-Name": name }
  );
}

async function createOwner() {
  return prisma.user.create({ data: { id: `mcpw-${crypto.randomUUID().slice(0, 8)}`, name: "Owner", email: `mcpw-${crypto.randomUUID().slice(0, 8)}@test.com`, emailVerified: true } });
}

async function createEvent(ownerId: string, overrides: Record<string, unknown> = {}) {
  const event = await prisma.event.create({
    data: {
      title: "Write Event",
      location: "Lisbon",
      dateTime: new Date(Date.now() + 86400_000),
      maxPlayers: 10,
      ownerId,
      ...overrides,
    },
  });
  const game = await prisma.game.create({ data: { eventId: event.id, dateTime: event.dateTime } });
  return prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
}

async function addActivePlayer(eventId: string, gameId: string, name: string, order = 0) {
  const ep = await prisma.eventPlayer.create({ data: { eventId, name } });
  await prisma.gameParticipant.create({ data: { gameId, eventPlayerId: ep.id, order } });
  return prisma.player.create({ data: { eventId, name, order } });
}

beforeEach(async () => {
  await prisma.gamePayment.deleteMany();
  await prisma.walletTransaction.deleteMany();
  await prisma.playerPayment.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.playerInvite.deleteMany();
  await prisma.rsvp.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.eventLog.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.eventFollow.deleteMany();
  await prisma.teamMember.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.player.deleteMany();
  await prisma.eventAdmin.deleteMany();
  await prisma.eventBan.deleteMany();
  await prisma.game.deleteMany();
  await prisma.event.deleteMany();
  await prisma.$executeRawUnsafe("DELETE FROM oauthAccessToken");
  await prisma.user.deleteMany();
  vi.clearAllMocks();
});

describe("MCP write tools — create_event", () => {
  it("creates an event with its first game when scoped create:events", async () => {
    const owner = await createOwner();
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["create:events"], authMethod: "oauth", clientId: "c1" });
    const future = new Date(Date.now() + 86400_000).toISOString();
    const res = await POST(ctx(callTool("convocados_create_event", { title: "Agent Game", dateTime: future, location: "Porto", maxPlayers: 8, sport: "padel" })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.id).toBeTruthy();
    const event = await prisma.event.findUnique({ where: { id: data.id } });
    expect(event?.title).toBe("Agent Game");
    expect(event?.currentGameId).toBeTruthy();
    expect(event?.ownerId).toBe(owner.id);
  });

  it("defaults an agent-created event to public (discoverable)", async () => {
    const owner = await createOwner();
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["create:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_create_event", {
      title: "Agent Public", dateTime: new Date(Date.now() + 86400_000).toISOString(),
    })));
    expect(res.status).toBe(200);
    const data = JSON.parse((await res.json()).result.content[0].text);
    const event = await prisma.event.findUnique({ where: { id: data.id } });
    expect(event?.isPublic).toBe(true);
  });

  it("honours an explicit isPublic: false from an agent", async () => {
    const owner = await createOwner();
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["create:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_create_event", {
      title: "Agent Private", dateTime: new Date(Date.now() + 86400_000).toISOString(), isPublic: false,
    })));
    expect(res.status).toBe(200);
    const data = JSON.parse((await res.json()).result.content[0].text);
    const event = await prisma.event.findUnique({ where: { id: data.id } });
    expect(event?.isPublic).toBe(false);
  });

  it("rejects create_event when scope is missing (403)", async () => {
    const owner = await createOwner();
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["read:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_create_event", { title: "X", dateTime: new Date(Date.now() + 86400_000).toISOString() })));
    expect(res.status).toBe(403);
  });

  it("creates a recurring event when isRecurring and recurrenceFreq are set", async () => {
    const owner = await createOwner();
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["create:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_create_event", {
      title: "Weekly", dateTime: new Date(Date.now() + 86400_000).toISOString(), isRecurring: true, recurrenceFreq: "weekly", recurrenceInterval: 2,
    })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    const event = await prisma.event.findUnique({ where: { id: data.id } });
    expect(event?.recurrenceRule).toContain("weekly");
    expect(event?.nextResetAt).toBeTruthy();
  });

  it("anchors a monthly create_event to its day-of-month", async () => {
    const owner = await createOwner();
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["create:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_create_event", {
      title: "Monthly Agent",
      dateTime: "2027-01-31T19:00:00Z",
      timezone: "UTC",
      isRecurring: true,
      recurrenceFreq: "monthly",
    })));
    expect(res.status).toBe(200);
    const data = JSON.parse((await res.json()).result.content[0].text);
    const event = await prisma.event.findUnique({ where: { id: data.id } });
    expect(JSON.parse(event!.recurrenceRule!).anchorDay).toBe(31);
  });

  it("rejects an invalid dateTime", async () => {
    const owner = await createOwner();
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["create:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_create_event", { title: "X", dateTime: "not-a-date" })));
    expect(res.status).toBe(400);
  });

  it("rejects a past dateTime", async () => {
    const owner = await createOwner();
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["create:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_create_event", { title: "X", dateTime: new Date(Date.now() - 86400_000).toISOString() })));
    expect(res.status).toBe(400);
  });

  it("rejects a missing title", async () => {
    const owner = await createOwner();
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["create:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_create_event", { dateTime: new Date(Date.now() + 86400_000).toISOString() })));
    expect(res.status).toBe(400);
  });
});

describe("MCP write tools — add_player", () => {
  it("adds a player to the active roster when actor owns the event", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, name: "Alice" })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.ok).toBe(true);
    expect(data.name).toBe("Alice");
    const gp = await prisma.gameParticipant.findFirst({
      where: { gameId: event.currentGameId!, eventPlayer: { name: "Alice" } },
    });
    expect(gp).toBeTruthy();
  });

  it("rejects add_player when actor is neither owner nor admin (403)", async () => {
    const owner = await createOwner();
    const outsider = await prisma.user.create({ data: { id: `mcpw-${crypto.randomUUID().slice(0, 8)}`, name: "Out", email: `mcpw-${crypto.randomUUID().slice(0, 8)}@test.com`, emailVerified: true } });
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: outsider.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, name: "Alice" })));
    expect(res.status).toBe(403);
  });

  it("allows an event admin to add a player", async () => {
    const owner = await createOwner();
    const admin = await prisma.user.create({ data: { id: `mcpw-${crypto.randomUUID().slice(0, 8)}`, name: "Adm", email: `mcpw-${crypto.randomUUID().slice(0, 8)}@test.com`, emailVerified: true } });
    const event = await createEvent(owner.id);
    await prisma.eventAdmin.create({ data: { eventId: event.id, userId: admin.id } });
    mockAuth.mockResolvedValue({ userId: admin.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, name: "Bob" })));
    expect(res.status).toBe(200);
  });

  it("errors when the event has no current game", async () => {
    const owner = await createOwner();
    const event = await prisma.event.create({ data: { title: "NoGame", location: "Lisbon", dateTime: new Date(Date.now() + 86400_000), maxPlayers: 10, ownerId: owner.id } });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, name: "Alice" })));
    expect(res.status).toBe(400);
  });

  it("errors when the eventId is missing", async () => {
    mockAuth.mockResolvedValue({ userId: "u1", scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_add_player", { name: "Alice" })));
    const body: any = await res.json();
    expect(body.error.code).toBe(-32602);
  });

  it("returns 404 when the event does not exist", async () => {
    mockAuth.mockResolvedValue({ userId: "u1", scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_add_player", { eventId: "missing", name: "Alice" })));
    expect(res.status).toBe(404);
  });

  it("rejects when the bench is full", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, { maxPlayers: 2 });
    for (const [i, name] of ["A", "B", "C", "D"].entries()) {
      await addActivePlayer(event.id, event.currentGameId!, name, i);
    }
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, name: "E" })));
    expect(res.status).toBe(400);
  });

  it("rejects when the game has already ended", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, { dateTime: new Date(Date.now() - 86400_000) });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, name: "Alice" })));
    expect(res.status).toBe(403);
  });

  it("adds a registered user by userId and auto-follows", async () => {
    const owner = await createOwner();
    const member = await prisma.user.create({ data: { id: `mcpw-${crypto.randomUUID().slice(0, 8)}`, name: "Member", email: `mcpw-${crypto.randomUUID().slice(0, 8)}@test.com`, emailVerified: true } });
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, userId: member.id })));
    expect(res.status).toBe(200);
    const follow = await prisma.eventFollow.findUnique({ where: { eventId_userId: { eventId: event.id, userId: member.id } } });
    expect(follow).toBeTruthy();
  });

  it("errors when no name, email or userId resolves a player", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id })));
    expect(res.status).toBe(400);
  });

  it("enqueues game_full when add_player fills the last spot", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, { maxPlayers: 1 });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, name: "Solo" })));
    expect(res.status).toBe(200);
    const job = await prisma.notificationJob.findFirst({
      where: { eventId: event.id, type: "game_full" },
    });
    expect(job).toBeTruthy();
  });

  it("rejects add_player with 409 when the current game is cancelled", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    await prisma.game.update({ where: { id: event.currentGameId! }, data: { status: "cancelled" } });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, name: "Alice" })));
    expect(res.status).toBe(409);
    const player = await prisma.eventPlayer.findFirst({ where: { eventId: event.id, name: "Alice" } });
    expect(player).toBeNull();
  });

  it("is idempotent for an invited participant with no Player row", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Invited" } });
    await prisma.gameParticipant.create({
      data: { gameId: event.currentGameId!, eventPlayerId: ep.id, status: "active", order: 0 },
    });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, name: "Invited" })));
    expect(res.status).toBe(200);
    // Idempotent means no second write, not a duplicate row.
    expect(await prisma.player.count({ where: { eventId: event.id, name: "Invited" } })).toBe(0);
  });

  it("does not re-announce a name-only duplicate that auto-links to an account", async () => {
    const owner = await createOwner();
    await prisma.user.create({
      data: {
        id: `mcpw-twin-${crypto.randomUUID().slice(0, 8)}`,
        name: "Twin",
        email: `mcpw-twin-${crypto.randomUUID().slice(0, 8)}@test.com`,
        emailVerified: true,
      },
    });
    const event = await createEvent(owner.id);
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Twin" } });
    await prisma.gameParticipant.create({
      data: { gameId: event.currentGameId!, eventPlayerId: ep.id, status: "active", order: 0 },
    });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, name: "Twin" })));
    expect(res.status).toBe(200);
    expect(await prisma.player.count({ where: { eventId: event.id, name: "Twin" } })).toBe(0);
    const joins = await prisma.notificationJob.findMany({
      where: { eventId: event.id, type: "player_joined" },
    });
    expect(joins).toHaveLength(0);
  });

  it("creates the follow and rating when promoting a pending invite", async () => {
    const owner = await createOwner();
    const member = await prisma.user.create({
      data: {
        id: `mcpw-promoted-${crypto.randomUUID().slice(0, 8)}`,
        name: "Promoted",
        email: `mcpw-promoted-${crypto.randomUUID().slice(0, 8)}@test.com`,
        emailVerified: true,
      },
    });
    const event = await createEvent(owner.id);
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Promoted" } });
    await prisma.gameParticipant.create({
      data: { gameId: event.currentGameId!, eventPlayerId: ep.id, status: "pending", order: 0 },
    });
    await prisma.player.create({ data: { eventId: event.id, name: "Promoted", order: 0 } });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, userId: member.id })));
    expect(res.status).toBe(200);
    const follow = await prisma.eventFollow.findUnique({
      where: { eventId_userId: { eventId: event.id, userId: member.id } },
    });
    expect(follow).toBeTruthy();
    const rating = await prisma.playerRating.findUnique({
      where: { eventId_name: { eventId: event.id, name: "Promoted" } },
    });
    expect(rating).toBeTruthy();
  });

  it("does not notify the actor about their own add", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, userId: owner.id })));
    expect(res.status).toBe(200);
    const invites = await prisma.notificationJob.findMany({
      where: { eventId: event.id, type: "game_invite" },
    });
    expect(invites).toHaveLength(0);
  });
});

describe("MCP write tools — remove_player", () => {
  it("removes a player (soft-archive) when actor owns the event", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    const player = await addActivePlayer(event.id, event.currentGameId!, "Alice");
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_remove_player", { eventId: event.id, playerId: player.id })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.ok).toBe(true);
    expect(data.name).toBe("Alice");
    const archived = await prisma.player.findUnique({ where: { id: player.id } });
    expect(archived?.archivedAt).toBeTruthy();
  });

  it("removes a player by name when playerId is omitted", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    await addActivePlayer(event.id, event.currentGameId!, "Carol");
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_remove_player", { eventId: event.id, name: "Carol" })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.name).toBe("Carol");
  });

  it("rejects remove_player for a non-owner/non-admin actor (403)", async () => {
    const owner = await createOwner();
    const outsider = await prisma.user.create({ data: { id: `mcpw-${crypto.randomUUID().slice(0, 8)}`, name: "Out2", email: `mcpw-${crypto.randomUUID().slice(0, 8)}@test.com`, emailVerified: true } });
    const event = await createEvent(owner.id);
    const player = await addActivePlayer(event.id, event.currentGameId!, "Dave");
    mockAuth.mockResolvedValue({ userId: outsider.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_remove_player", { eventId: event.id, playerId: player.id })));
    expect(res.status).toBe(403);
  });

  it("returns 404 for an unknown player", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_remove_player", { eventId: event.id, playerId: "nope" })));
    expect(res.status).toBe(404);
  });

  it("refuses to remove a player once the Game has ended", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, {
      dateTime: new Date(Date.now() - 3 * 3_600_000), durationMinutes: 60,
    });
    const player = await addActivePlayer(event.id, event.currentGameId!, "Alice");
    const played = await prisma.teamResult.create({ data: { eventId: event.id, name: "Ninjas" } });
    await prisma.teamMember.create({ data: { teamResultId: played.id, name: "Alice", order: 0 } });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_remove_player", { eventId: event.id, playerId: player.id })));

    expect(res.status).toBe(409);
    expect((await prisma.player.findUnique({ where: { id: player.id } }))?.archivedAt).toBeNull();
    const teams = await prisma.teamResult.findMany({ where: { eventId: event.id }, include: { members: true } });
    expect(teams).toHaveLength(1);
    expect(teams[0].id).toBe(played.id);
    expect(teams[0].members.map((m) => m.name)).toEqual(["Alice"]);
  });
});

describe("MCP write tools — randomize_teams", () => {
  it("creates two team results from active players", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, { maxPlayers: 4 });
    for (const [i, name] of ["Alice", "Bob", "Carol", "Dave"].entries()) {
      await addActivePlayer(event.id, event.currentGameId!, name, i);
    }
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:teams"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_randomize_teams", { eventId: event.id })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.ok).toBe(true);
    const teams = await prisma.teamResult.findMany({ where: { eventId: event.id }, include: { members: true } });
    expect(teams.length).toBe(2);
    expect(teams.flatMap((t) => t.members.map((m) => m.name))).toHaveLength(4);
  });

  it("rejects when fewer than 2 players", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    await addActivePlayer(event.id, event.currentGameId!, "Solo");
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:teams"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_randomize_teams", { eventId: event.id })));
    expect(res.status).toBe(400);
  });

  it("balances teams by ELO when balanced=true", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, { maxPlayers: 4 });
    for (const [i, name] of ["Alice", "Bob", "Carol", "Dave"].entries()) {
      await addActivePlayer(event.id, event.currentGameId!, name, i);
      await prisma.playerRating.create({ data: { eventId: event.id, name, rating: 1000 + i * 100 } });
    }
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:teams"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_randomize_teams", { eventId: event.id, balanced: true })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.balanced).toBe(true);
    expect(data.teams).toHaveLength(2);
  });

  it("uses the legacy player list when the event has no current game", async () => {
    const owner = await createOwner();
    const event = await prisma.event.create({ data: { title: "Legacy", location: "Lisbon", dateTime: new Date(Date.now() + 86400_000), maxPlayers: 4, ownerId: owner.id } });
    for (const [i, name] of ["A", "B", "C", "D"].entries()) {
      await prisma.player.create({ data: { eventId: event.id, name, order: i } });
    }
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:teams"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_randomize_teams", { eventId: event.id })));
    expect(res.status).toBe(200);
    const teams = await prisma.teamResult.count({ where: { eventId: event.id } });
    expect(teams).toBe(2);
  });

  it("stores the sport formation and slot layout on drawn teams (#1286)", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, { maxPlayers: 4, sport: "padel" });
    for (const [i, name] of ["Alice", "Bob", "Carol", "Dave"].entries()) {
      await addActivePlayer(event.id, event.currentGameId!, name, i);
    }
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:teams"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_randomize_teams", { eventId: event.id })));
    expect(res.status).toBe(200);
    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: { orderBy: { order: "asc" } } },
    });
    expect(teams).toHaveLength(2);
    for (const team of teams) {
      // Same stored rows as the organiser-driven web path: the draw's
      // formation is the sport default ("2" for padel) and every member is
      // placed on a distinct slot.
      expect(team.formation).toBe("2");
      expect(team.members.map((m) => m.name)).toHaveLength(2);
      expect(team.members.map((m) => m.slot)).toEqual([0, 1]);
    }
  });

  it("uses the event's sport default formation when none is requested (#1286)", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, { maxPlayers: 4 });
    for (const [i, name] of ["Alice", "Bob", "Carol", "Dave"].entries()) {
      await addActivePlayer(event.id, event.currentGameId!, name, i);
    }
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:teams"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_randomize_teams", { eventId: event.id })));
    expect(res.status).toBe(200);
    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: { orderBy: { order: "asc" } } },
    });
    expect(teams).toHaveLength(2);
    for (const team of teams) {
      // The event's sport (schema default when unset) picks the formation,
      // exactly as the organiser-driven web path resolves it.
      expect(team.formation).toBe(getDefaultFormation(event.sport).id);
      expect(team.members.map((m) => m.slot)).toEqual([0, 1]);
    }
  });

  it("mirrors the web draw's side effects: activity log, Game lineup and payments (#1286)", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, { maxPlayers: 4 });
    const game = await prisma.game.findUniqueOrThrow({ where: { id: event.currentGameId! } });
    for (const [i, name] of ["Alice", "Bob", "Carol", "Dave"].entries()) {
      await addActivePlayer(event.id, event.currentGameId!, name, i);
    }
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 50 } });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:teams"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_randomize_teams", { eventId: event.id })));
    expect(res.status).toBe(200);

    // The activity-log row the organiser-driven web draw writes.
    const logRow = await prisma.eventLog.findFirst({ where: { eventId: event.id, action: "teams_randomized" } });
    expect(logRow).not.toBeNull();
    expect(JSON.parse(logRow!.details)).toMatchObject({ balanced: false, playerCount: 4 });

    // Dual-write: the drawn teams land on the occurrence Game and on every
    // GameParticipant (team + slot), exactly as POST /randomize syncs them.
    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: { orderBy: { order: "asc" } } },
      orderBy: { id: "asc" },
    });
    expect(teams).toHaveLength(2);
    const gameRow = await prisma.game.findUniqueOrThrow({ where: { id: game.id } });
    expect(gameRow.teamOneName).toBe(teams[0].name);
    expect(gameRow.teamTwoName).toBe(teams[1].name);
    expect(gameRow.teamOneFormation).toBe(teams[0].formation);
    expect(gameRow.teamTwoFormation).toBe(teams[1].formation);
    for (const team of teams) {
      for (const m of team.members) {
        const gp = await prisma.gameParticipant.findFirstOrThrow({
          where: { gameId: game.id, eventPlayer: { name: m.name } },
        });
        expect(gp.team).toBe(team.name);
        expect(gp.slot).toBe(m.slot);
      }
    }
    expect(await prisma.gameParticipant.count({ where: { gameId: game.id, team: null } })).toBe(0);

    // Money side: every lineup player is charged their share and the ledger
    // holds the matching per_game_share debit.
    const payments = await prisma.gamePayment.findMany({ where: { gameId: game.id } });
    expect(payments).toHaveLength(4);
    expect(payments.every((p) => p.archivedAt === null && p.amount === 12.5)).toBe(true);
    const debits = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, reason: "per_game_share", direction: "debit" },
    });
    expect(debits).toHaveLength(4);
    expect(debits.every((d) => d.amountCents === 1250)).toBe(true);
  });

  it("refuses to redraw the lineup once the Game has ended", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, {
      maxPlayers: 4, dateTime: new Date(Date.now() - 3 * 3_600_000), durationMinutes: 60,
    });
    for (const [i, name] of ["Alice", "Bob", "Carol", "Dave"].entries()) {
      await addActivePlayer(event.id, event.currentGameId!, name, i);
    }
    const played = await prisma.teamResult.create({ data: { eventId: event.id, name: "Ninjas" } });
    await prisma.teamMember.create({ data: { teamResultId: played.id, name: "Alice", order: 0 } });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:teams"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_randomize_teams", { eventId: event.id })));

    expect(res.status).toBe(409);
    const teams = await prisma.teamResult.findMany({ where: { eventId: event.id }, include: { members: true } });
    expect(teams).toHaveLength(1);
    expect(teams[0].id).toBe(played.id);
    expect(teams[0].members.map((m) => m.name)).toEqual(["Alice"]);
  });
});

describe("MCP write tools — set_teams", () => {
  it("refuses to rewrite the lineup once the Game has ended", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, {
      maxPlayers: 4, dateTime: new Date(Date.now() - 3 * 3_600_000), durationMinutes: 60,
    });
    for (const [i, name] of ["Alice", "Bob"].entries()) {
      await addActivePlayer(event.id, event.currentGameId!, name, i);
    }
    const [alice, bob] = await prisma.eventPlayer.findMany({
      where: { eventId: event.id },
      orderBy: { name: "asc" },
    });
    const played = await prisma.teamResult.create({ data: { eventId: event.id, name: "Ninjas" } });
    await prisma.teamMember.create({ data: { teamResultId: played.id, name: "Alice", order: 0 } });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:teams"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_set_teams", {
      eventId: event.id,
      teamOnePlayerIds: [bob.id],
      teamTwoPlayerIds: [alice.id],
    })));

    expect(res.status).toBe(409);
    const teams = await prisma.teamResult.findMany({ where: { eventId: event.id }, include: { members: true } });
    expect(teams).toHaveLength(1);
    expect(teams[0].id).toBe(played.id);
    expect(teams[0].members.map((m) => m.name)).toEqual(["Alice"]);
  });
});

describe("MCP write tools — update_payment", () => {
  async function seedCost(eventId: string) {
    // Ledger writes still require the EventCost template (contract 756nurms
    // moves the durable row to GamePayment — readers already retargeted).
    await prisma.eventCost.create({ data: { eventId, totalAmount: 50 } });
    const event = await prisma.event.findUniqueOrThrow({ where: { id: eventId } });
    const ep = await prisma.eventPlayer.upsert({
      where: { eventId_name: { eventId, name: "Alice" } },
      create: { eventId, name: "Alice" },
      update: {},
    });
    return prisma.gamePayment.create({
      data: { gameId: event.currentGameId!, eventPlayerId: ep.id, playerName: "Alice", amount: 10, status: "pending" },
    });
  }

  it("marks a player payment as paid and writes the ledger credit", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    await addActivePlayer(event.id, event.currentGameId!, "Alice");
    await seedCost(event.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:payments"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_update_payment", { eventId: event.id, playerName: "Alice", status: "paid", method: "mbway" })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.status).toBe("paid");
    const ledger = await prisma.walletTransaction.findFirst({ where: { eventId: event.id, reason: "payment_received" } });
    expect(ledger).toBeTruthy();
  });

  it("rejects an invalid payment status", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    await addActivePlayer(event.id, event.currentGameId!, "Alice");
    await seedCost(event.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:payments"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_update_payment", { eventId: event.id, playerName: "Alice", status: "refunded" })));
    expect(res.status).toBe(400);
    const body: any = await res.json();
    expect(body.error.code).toBe(-32602);
  });

  it("returns 404 when no cost is set", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:payments"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_update_payment", { eventId: event.id, playerName: "Alice", status: "paid" })));
    expect(res.status).toBe(404);
  });

  it("marks pending/sent without writing a ledger row", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    await addActivePlayer(event.id, event.currentGameId!, "Alice");
    await seedCost(event.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:payments"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_update_payment", { eventId: event.id, playerName: "Alice", status: "sent" })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.status).toBe("sent");
    const ledger = await prisma.walletTransaction.findFirst({ where: { eventId: event.id, reason: "payment_received" } });
    expect(ledger).toBeNull();
  });
});

describe("MCP write tools — set_score", () => {
  it("updates the latest game history score and processes ELO", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Alice", rating: 1000 } });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Bob", rating: 1000 } });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: event.dateTime,
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        status: "played",
        teamsSnapshot: JSON.stringify([
          { team: "Ninjas", players: [{ name: "Alice", order: 0 }] },
          { team: "Gunas", players: [{ name: "Bob", order: 0 }] },
        ]),
      },
    });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_set_score", { eventId: event.id, scoreOne: 3, scoreTwo: 1 })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.scoreOne).toBe(3);
    expect(data.scoreTwo).toBe(1);
    const updated = await prisma.gameHistory.findUnique({ where: { id: history.id } });
    expect(updated?.eloProcessed).toBe(true);
  });

  it("errors when there is no history yet", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_set_score", { eventId: event.id, scoreOne: 2, scoreTwo: 2 })));
    expect(res.status).toBe(404);
  });

  it("validates score args", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_set_score", { eventId: event.id, scoreOne: -1, scoreTwo: 2 })));
    expect(res.status).toBe(400);
  });

  it("rejects when scores are missing", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_set_score", { eventId: event.id })));
    const body: any = await res.json();
    expect(body.error.code).toBe(-32602);
  });
});

describe("MCP write tools — tools/list surface", () => {
  it("exposes every write tool alongside the read tools", async () => {
    mockAuth.mockResolvedValue({ userId: "u1", scopes: ["*"], authMethod: "oauth", clientId: "c1" });
    const req = makeRequest(
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
      { "MCP-Protocol-Version": PROTOCOL, "Mcp-Method": "tools/list" }
    );
    const res = await POST(ctx(req));
    const body: any = await res.json();
    const names = body.result.tools.map((t: any) => t.name);
    expect(names).toEqual([...names].sort());
    for (const tool of [
      "convocados_add_player",
      "convocados_remove_player",
      "convocados_randomize_teams",
      "convocados_update_payment",
      "convocados_set_score",
      "convocados_create_event",
      "convocados_follow_event",
      "convocados_unfollow_event",
      "convocados_leave_event",
      "convocados_set_no_show",
      "convocados_set_teams",
      "convocados_set_cost",
      "convocados_claim_player",
    ]) {
      expect(names).toContain(tool);
    }
    // Exact count so adding or dropping a tool is a deliberate, visible change.
    expect(names).toHaveLength(24);
  });
});

describe("MCP write tools — additional validation and auth gaps", () => {
  it("add_player rejects when scope is missing (403 via requireScope)", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["read:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, name: "Alice" })));
    expect(res.status).toBe(403);
  });

  it("add_player is idempotent when the same name is added twice", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const first = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, name: "Alice" })));
    expect(first.status).toBe(200);
    const second = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, name: "Alice" })));
    expect(second.status).toBe(200);
    const count = await prisma.player.count({ where: { eventId: event.id, name: "Alice" } });
    expect(count).toBe(1);
  });

  it("add_player resolves target by email", async () => {
    const owner = await createOwner();
    const member = await prisma.user.create({ data: { id: `mcpw-${crypto.randomUUID().slice(0, 8)}`, name: "Emailed", email: `mcpw-${crypto.randomUUID().slice(0, 8)}@test.com`, emailVerified: true } });
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, email: member.email })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.name).toBe(member.name);
    expect(data.userId).toBe(member.id);
  });

  it("add_player to bench does not call team sync (isActive false)", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, { maxPlayers: 2 });
    await addActivePlayer(event.id, event.currentGameId!, "A", 0);
    await addActivePlayer(event.id, event.currentGameId!, "B", 1);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_add_player", { eventId: event.id, name: "BenchGuy" })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.isActive).toBe(false);
  });

  it("remove_player errors when eventId is missing", async () => {
    mockAuth.mockResolvedValue({ userId: "u1", scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_remove_player", { playerId: "x" })));
    const body: any = await res.json();
    expect(body.error.code).toBe(-32602);
  });

  it("removes via an EventPlayer id when the guest has no Player row at all (#1237)", async () => {
    // This used to 404: the lookup filtered on an un-archived Player row, so an
    // EventPlayer-native identity (ADR 0026 guest invite, re-join under a new name)
    // was un-removable from here. archiveAndLeave identifies by roster name.
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ghost" } });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:players"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_remove_player", { eventId: event.id, playerId: ep.id })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(JSON.parse(body.result.content[0].text).name).toBe("Ghost");
  });

  it("randomize_teams errors when eventId is missing", async () => {
    mockAuth.mockResolvedValue({ userId: "u1", scopes: ["manage:teams"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_randomize_teams", {})));
    const body: any = await res.json();
    expect(body.error.code).toBe(-32602);
  });

  it("randomize_teams 404 when event not found", async () => {
    mockAuth.mockResolvedValue({ userId: "u1", scopes: ["manage:teams"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_randomize_teams", { eventId: "missing" })));
    expect(res.status).toBe(404);
  });

  it("randomize_teams rejects when scope is missing", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["read:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_randomize_teams", { eventId: event.id })));
    expect(res.status).toBe(403);
  });

  it("randomize_teams rejects for non-owner", async () => {
    const owner = await createOwner();
    const outsider = await prisma.user.create({ data: { id: `mcpw-${crypto.randomUUID().slice(0, 8)}`, name: "OutR", email: `mcpw-${crypto.randomUUID().slice(0, 8)}@test.com`, emailVerified: true } });
    const event = await createEvent(owner.id);
    for (const [i, n] of ["A", "B"].entries()) await addActivePlayer(event.id, event.currentGameId!, n, i);
    mockAuth.mockResolvedValue({ userId: outsider.id, scopes: ["manage:teams"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_randomize_teams", { eventId: event.id })));
    expect(res.status).toBe(403);
  });

  it("update_payment errors when eventId is missing", async () => {
    mockAuth.mockResolvedValue({ userId: "u1", scopes: ["manage:payments"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_update_payment", { playerName: "Alice", status: "paid" })));
    const body: any = await res.json();
    expect(body.error.code).toBe(-32602);
  });

  it("update_payment errors when playerName is missing", async () => {
    mockAuth.mockResolvedValue({ userId: "u1", scopes: ["manage:payments"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_update_payment", { eventId: "evt", status: "paid" })));
    const body: any = await res.json();
    expect(body.error.code).toBe(-32602);
  });

  it("update_payment 404 when payment row not found", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 20 } });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:payments"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_update_payment", { eventId: event.id, playerName: "Nope", status: "paid" })));
    expect(res.status).toBe(404);
  });

  it("update_payment rejects when scope is missing", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["read:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_update_payment", { eventId: event.id, playerName: "Alice", status: "paid" })));
    expect(res.status).toBe(403);
  });

  it("update_payment rejects for non-owner", async () => {
    const owner = await createOwner();
    const outsider = await prisma.user.create({ data: { id: `mcpw-${crypto.randomUUID().slice(0, 8)}`, name: "OutP", email: `mcpw-${crypto.randomUUID().slice(0, 8)}@test.com`, emailVerified: true } });
    const event = await createEvent(owner.id);
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 10 } });
    mockAuth.mockResolvedValue({ userId: outsider.id, scopes: ["manage:payments"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_update_payment", { eventId: event.id, playerName: "Alice", status: "paid" })));
    expect(res.status).toBe(403);
  });

  it("update_payment accepts method null and paid with ledger", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    await addActivePlayer(event.id, event.currentGameId!, "Alice");
    const cost = await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 30 } });
    const ep = await prisma.eventPlayer.findUniqueOrThrow({
      where: { eventId_name: { eventId: event.id, name: "Alice" } },
    });
    await prisma.gamePayment.create({
      data: { gameId: event.currentGameId!, eventPlayerId: ep.id, playerName: "Alice", amount: 10, status: "pending" },
    });
    void cost;
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["manage:payments"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_update_payment", { eventId: event.id, playerName: "Alice", status: "paid", method: null })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.status).toBe("paid");
    expect(data.method).toBeNull();
  });

  it("set_score errors when eventId is missing", async () => {
    mockAuth.mockResolvedValue({ userId: "u1", scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_set_score", { scoreOne: 1, scoreTwo: 0 })));
    const body: any = await res.json();
    expect(body.error.code).toBe(-32602);
  });

  it("set_score 404 when event not found", async () => {
    mockAuth.mockResolvedValue({ userId: "u1", scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_set_score", { eventId: "missing", scoreOne: 1, scoreTwo: 0 })));
    expect(res.status).toBe(404);
  });

  it("set_score rejects when scope is missing", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["read:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_set_score", { eventId: event.id, scoreOne: 1, scoreTwo: 0 })));
    expect(res.status).toBe(403);
  });

  it("set_score rejects for non-owner", async () => {
    const owner = await createOwner();
    const outsider = await prisma.user.create({ data: { id: `mcpw-${crypto.randomUUID().slice(0, 8)}`, name: "OutS", email: `mcpw-${crypto.randomUUID().slice(0, 8)}@test.com`, emailVerified: true } });
    const event = await createEvent(owner.id);
    await prisma.gameHistory.create({ data: { eventId: event.id, dateTime: event.dateTime, teamOneName: "A", teamTwoName: "B" } });
    mockAuth.mockResolvedValue({ userId: outsider.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_set_score", { eventId: event.id, scoreOne: 1, scoreTwo: 0 })));
    expect(res.status).toBe(403);
  });

  it("set_score rejects non-integer floats", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    await prisma.gameHistory.create({ data: { eventId: event.id, dateTime: event.dateTime, teamOneName: "A", teamTwoName: "B" } });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_set_score", { eventId: event.id, scoreOne: 1.5, scoreTwo: 0 })));
    expect(res.status).toBe(400);
  });

  it("set_score succeeds even when history has no teamsSnapshot (no ELO)", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    const history = await prisma.gameHistory.create({ data: { eventId: event.id, dateTime: event.dateTime, teamOneName: "A", teamTwoName: "B", status: "played" } });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_set_score", { eventId: event.id, scoreOne: 2, scoreTwo: 2 })));
    expect(res.status).toBe(200);
    const updated = await prisma.gameHistory.findUnique({ where: { id: history.id } });
    expect(updated?.scoreOne).toBe(2);
    expect(updated?.eloProcessed).toBe(false);
  });

  it("set_score skips ELO when already processed", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: event.dateTime, teamOneName: "Ninjas", teamTwoName: "Gunas", status: "played", eloProcessed: true,
        teamsSnapshot: JSON.stringify([{ team: "Ninjas", players: [{ name: "Alice", order: 0 }] }, { team: "Gunas", players: [{ name: "Bob", order: 0 }] }]),
        scoreOne: 1, scoreTwo: 0,
      },
    });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_set_score", { eventId: event.id, scoreOne: 2, scoreTwo: 1 })));
    expect(res.status).toBe(200);
    const updated = await prisma.gameHistory.findUnique({ where: { id: history.id } });
    expect(updated?.eloProcessed).toBe(true);
  });

  it("create_event errors when dateTime is missing", async () => {
    const owner = await createOwner();
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["create:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_create_event", { title: "NoDate" })));
    const body: any = await res.json();
    expect(body.error.code).toBe(-32602);
  });

  it("create_event with invalid timezone falls back to UTC", async () => {
    const owner = await createOwner();
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["create:events"], authMethod: "oauth", clientId: "c1" });
    const future = new Date(Date.now() + 86400_000).toISOString();
    const res = await POST(ctx(callTool("convocados_create_event", { title: "TZ Fallback", dateTime: future, timezone: "Not/A_Zone" })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    const event = await prisma.event.findUnique({ where: { id: data.id } });
    expect(event?.timezone).toBe("UTC");
  });

  it("create_event with isRecurring true but no valid freq creates no recurrence", async () => {
    const owner = await createOwner();
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["create:events"], authMethod: "oauth", clientId: "c1" });
    const future = new Date(Date.now() + 86400_000).toISOString();
    const res = await POST(ctx(callTool("convocados_create_event", { title: "NoFreq", dateTime: future, isRecurring: true })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    const event = await prisma.event.findUnique({ where: { id: data.id } });
    expect(event?.recurrenceRule).toBeNull();
    expect(event?.nextResetAt).toBeNull();
  });

  it("create_event via datetime-local + timezone branch", async () => {
    const owner = await createOwner();
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["create:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_create_event", { title: "LocalTime", dateTime: "2099-06-15T18:00", timezone: "Europe/Lisbon" })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.id).toBeTruthy();
    const event = await prisma.event.findUnique({ where: { id: data.id } });
    // 18:00 wall-clock in Lisbon (UTC+1 in June) is 17:00Z.
    expect(event?.dateTime.toISOString()).toBe("2099-06-15T17:00:00.000Z");
  });
});
describe("MCP write tools — update_event", () => {
  it("updates provided fields for the owner", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_update_event", {
      eventId: event.id, title: "Renamed", location: "Porto", maxPlayers: 8, isPublic: true,
    })));
    expect(res.status).toBe(200);
    const updated = await prisma.event.findUnique({ where: { id: event.id } });
    expect(updated?.title).toBe("Renamed");
    expect(updated?.location).toBe("Porto");
    expect(updated?.maxPlayers).toBe(8);
    expect(updated?.isPublic).toBe(true);
  });

  it("parses a wall-clock dateTime in the timezone, matching create_event", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_update_event", {
      eventId: event.id, dateTime: "2099-06-15T18:00", timezone: "Europe/Lisbon",
    })));
    expect(res.status).toBe(200);
    const updated = await prisma.event.findUnique({ where: { id: event.id } });
    // 18:00 wall-clock in Lisbon (UTC+1 in June) is 17:00Z, as create_event stores it.
    expect(updated?.dateTime.toISOString()).toBe("2099-06-15T17:00:00.000Z");
    expect(updated?.timezone).toBe("Europe/Lisbon");
  });

  it("keeps the instant of an absolute ISO dateTime", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_update_event", {
      eventId: event.id, dateTime: "2099-06-15T18:00:00Z", timezone: "Europe/Lisbon",
    })));
    expect(res.status).toBe(200);
    const updated = await prisma.event.findUnique({ where: { id: event.id } });
    expect(updated?.dateTime.toISOString()).toBe("2099-06-15T18:00:00.000Z");
  });

  it("uses the event's timezone when the reschedule omits one", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, { timezone: "Europe/Lisbon" });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_update_event", {
      eventId: event.id, dateTime: "2099-06-15T18:00",
    })));
    expect(res.status).toBe(200);
    const updated = await prisma.event.findUnique({ where: { id: event.id } });
    // No timezone argument: 18:00 wall-clock follows the Event's Lisbon zone.
    expect(updated?.dateTime.toISOString()).toBe("2099-06-15T17:00:00.000Z");
  });

  it("keeps the instant of a basic-format offset dateTime", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, { timezone: "Europe/Lisbon" });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_update_event", {
      eventId: event.id, dateTime: "2099-06-15T18:00:00+0500",
    })));
    expect(res.status).toBe(200);
    const updated = await prisma.event.findUnique({ where: { id: event.id } });
    // +0500 names the instant: 18:00+05:00 is 13:00Z, not wall-clock in Lisbon.
    expect(updated?.dateTime.toISOString()).toBe("2099-06-15T13:00:00.000Z");
  });

  it("parses a date-only dateTime as an absolute date", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, { timezone: "Europe/Lisbon" });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_update_event", {
      eventId: event.id, dateTime: "2099-06-15",
    })));
    expect(res.status).toBe(200);
    const updated = await prisma.event.findUnique({ where: { id: event.id } });
    expect(updated?.dateTime.toISOString()).toBe("2099-06-15T00:00:00.000Z");
  });

  it("rejects a wall-clock dateTime with seconds instead of dropping them", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, { timezone: "Europe/Lisbon" });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_update_event", {
      eventId: event.id, dateTime: "2099-06-15T18:00:30",
    })));
    expect(res.status).toBe(400);
    const body: any = await res.json();
    expect(body.error.code).toBe(-32602);
    const updated = await prisma.event.findUnique({ where: { id: event.id } });
    expect(updated?.dateTime.toISOString()).toBe(event.dateTime.toISOString());
  });

  it("rejects an impossible wall-clock date instead of normalising it", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, { timezone: "Europe/Lisbon" });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_update_event", {
      eventId: event.id, dateTime: "2099-02-30T10:00",
    })));
    expect(res.status).toBe(400);
    const body: any = await res.json();
    expect(body.error.code).toBe(-32602);
    const updated = await prisma.event.findUnique({ where: { id: event.id } });
    expect(updated?.dateTime.toISOString()).toBe(event.dateTime.toISOString());
  });

  it("rejects a non-owner", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: other.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_update_event", { eventId: event.id, title: "Hacked" })));
    expect(res.status).toBe(403);
  });

  it("rejects when no fields are provided", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_update_event", { eventId: event.id })));
    expect(res.status).toBe(400);
  });

  it("rejects a past dateTime", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });
    const res = await POST(ctx(callTool("convocados_update_event", {
      eventId: event.id, dateTime: new Date(Date.now() - 3600_000).toISOString(),
    })));
    expect(res.status).toBe(400);
  });

  it("re-anchors a monthly event only when the day changes", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, {
      dateTime: new Date("2027-02-28T19:00:00Z"),
      timezone: "UTC",
      isRecurring: true,
      recurrenceRule: JSON.stringify({ freq: "monthly", interval: 1, anchorDay: 31 }),
    });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });

    // Time-only edit while the occurrence sits on its clamped Feb 28: keep 31.
    const timeOnly = await POST(ctx(callTool("convocados_update_event", {
      eventId: event.id, dateTime: "2027-02-28T20:30:00Z",
    })));
    expect(timeOnly.status).toBe(200);
    let updated = await prisma.event.findUnique({ where: { id: event.id } });
    expect(JSON.parse(updated!.recurrenceRule!).anchorDay).toBe(31);

    // Moving the occurrence to another day moves the series.
    const moved = await POST(ctx(callTool("convocados_update_event", {
      eventId: event.id, dateTime: "2027-03-05T19:00:00Z",
    })));
    expect(moved.status).toBe(200);
    updated = await prisma.event.findUnique({ where: { id: event.id } });
    expect(JSON.parse(updated!.recurrenceRule!).anchorDay).toBe(5);
  });

  it("moves nextResetAt when rescheduling a recurring event", async () => {
    const owner = await createOwner();
    const start = new Date(Date.now() + 86400_000);
    const event = await createEvent(owner.id, {
      dateTime: start,
      durationMinutes: 75,
      isRecurring: true,
      recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1 }),
      nextResetAt: new Date(start.getTime() + 75 * 60_000),
    });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });

    const moved = new Date(start.getTime() + 86400_000);
    const res = await POST(ctx(callTool("convocados_update_event", {
      eventId: event.id, dateTime: moved.toISOString(),
    })));
    expect(res.status).toBe(200);

    const updated = await prisma.event.findUniqueOrThrow({ where: { id: event.id } });
    expect(updated.dateTime.toISOString()).toBe(moved.toISOString());
    expect(updated.nextResetAt!.getTime()).toBe(moved.getTime() + 75 * 60_000);
  });

  it("writes the rescheduled time and its deadline in one update", async () => {
    const owner = await createOwner();
    const start = new Date(Date.now() + 86400_000);
    const event = await createEvent(owner.id, {
      dateTime: start,
      durationMinutes: 75,
      isRecurring: true,
      recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1 }),
      nextResetAt: new Date(start.getTime() + 75 * 60_000),
    });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });

    const realUpdate = prisma.event.update.bind(prisma.event);
    const spy = vi.spyOn(prisma.event, "update").mockImplementation(((args: any) =>
      realUpdate(args)) as any);
    const moved = new Date(start.getTime() + 86400_000);
    try {
      const res = await POST(ctx(callTool("convocados_update_event", {
        eventId: event.id, dateTime: moved.toISOString(),
      })));
      expect(res.status).toBe(200);

      const writes = spy.mock.calls
        .map(([args]) => args as any)
        .filter((args) => args.where?.id === event.id)
        .map((args) => args.data);
      // A second write for the deadline is the window the sweep can observe.
      const timeWrite = writes.find((data) => data.dateTime instanceof Date);
      expect(timeWrite, "the write that moves the occurrence").toBeDefined();
      expect(timeWrite.nextResetAt).toBeInstanceOf(Date);
      expect(timeWrite.nextResetAt.getTime()).toBe(moved.getTime() + 75 * 60_000);
    } finally {
      spy.mockRestore();
    }
  });

  it("mirrors a reschedule onto the current Game", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });

    const moved = new Date(Date.now() + 3 * 86400_000);
    const res = await POST(ctx(callTool("convocados_update_event", {
      eventId: event.id, dateTime: moved.toISOString(),
    })));
    expect(res.status).toBe(200);

    const game = await prisma.game.findUnique({ where: { id: event.currentGameId! } });
    expect(game?.dateTime.toISOString()).toBe(moved.toISOString());
  });
});

describe("MCP write tools — cancel_event", () => {
  it("cancels the current game for the owner", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_cancel_event", { eventId: event.id })));
    expect(res.status).toBe(200);
    const game = await prisma.game.findUnique({ where: { id: event.currentGameId! } });
    expect(game?.status).toBe("cancelled");
    const history = await prisma.gameHistory.findFirst({ where: { eventId: event.id, status: "cancelled" } });
    expect(history).toBeTruthy();
  });

  it("rejects a non-owner", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: other.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });
    expect((await POST(ctx(callTool("convocados_cancel_event", { eventId: event.id })))).status).toBe(403);
  });

  it("rejects cancelling an already played game", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    await prisma.game.update({ where: { id: event.currentGameId! }, data: { status: "played" } });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["write:events"], authMethod: "oauth", clientId: "c1" });
    expect((await POST(ctx(callTool("convocados_cancel_event", { eventId: event.id })))).status).toBe(400);
  });
});

describe("MCP write tools — rsvp", () => {
  it("sets the caller's RSVP", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["read:events"], authMethod: "oauth", clientId: "c1" });

    const res = await POST(ctx(callTool("convocados_rsvp", { eventId: event.id, status: "yes" })));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.status).toBe("yes");
  });

  it("rejects an invalid status", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["read:events"], authMethod: "oauth", clientId: "c1" });
    expect((await POST(ctx(callTool("convocados_rsvp", { eventId: event.id, status: "perhaps" })))).status).toBe(400);
  });

  it("rejects when the game has already started", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id, { dateTime: new Date(Date.now() - 3600_000) });
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["read:events"], authMethod: "oauth", clientId: "c1" });
    expect((await POST(ctx(callTool("convocados_rsvp", { eventId: event.id, status: "yes" })))).status).toBe(409);
  });

  it("is self-service, so a read-only token may answer", async () => {
    // rsvp used to require manage:players, which stopped a player whose token
    // was granted only read access from answering their own RSVP.
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["read:events"], authMethod: "oauth", clientId: "c1" });
    expect((await POST(ctx(callTool("convocados_rsvp", { eventId: event.id, status: "yes" })))).status).not.toBe(403);
  });

  it("still rejects when the read scope itself is missing", async () => {
    const owner = await createOwner();
    const event = await createEvent(owner.id);
    mockAuth.mockResolvedValue({ userId: owner.id, scopes: ["read:history"], authMethod: "oauth", clientId: "c1" });
    expect((await POST(ctx(callTool("convocados_rsvp", { eventId: event.id, status: "yes" })))).status).toBe(403);
  });
});

describe("MCP write tools — event ban enforcement", () => {
  async function seedBannedCaller() {
    const owner = await createOwner();
    const banned = await prisma.user.create({
      data: {
        id: `mcpw-${crypto.randomUUID().slice(0, 8)}`,
        name: "Banned",
        email: `mcpw-${crypto.randomUUID().slice(0, 8)}@test.com`,
        emailVerified: true,
      },
    });
    const event = await createEvent(owner.id);
    await prisma.eventBan.create({ data: { eventId: event.id, userId: banned.id } });
    mockAuth.mockResolvedValue({ userId: banned.id, scopes: ["read:events"], authMethod: "oauth", clientId: "c1" });
    return { owner, banned, event };
  }

  async function expectBanned(res: Response) {
    expect(res.status).toBe(403);
    const body = (await res.json()) as {
      error?: { message?: string; data?: unknown };
    };
    expect(body.error?.message).toBe("This account is banned from this event.");
    expect(body.error?.data).toEqual({ code: "EVENT_BANNED" });
  }

  it("rejects a banned caller's attendance RSVPs but allows 'no' (leave semantics)", async () => {
    const { banned, event } = await seedBannedCaller();

    await expectBanned(await POST(ctx(callTool("convocados_rsvp", { eventId: event.id, status: "yes" }))));
    await expectBanned(await POST(ctx(callTool("convocados_rsvp", { eventId: event.id, status: "maybe" }))));
    expect(await prisma.eventPlayer.count({ where: { eventId: event.id, userId: banned.id } })).toBe(0);
    expect(await prisma.rsvp.count({ where: { eventPlayer: { eventId: event.id, userId: banned.id } } })).toBe(0);

    const decline = await POST(ctx(callTool("convocados_rsvp", { eventId: event.id, status: "no" })));
    expect(decline.status).toBe(200);
    expect(JSON.parse((await decline.json()).result.content[0].text).status).toBe("no");
  });

  it("rejects convocados_claim_player for a banned caller and allows it again after unban", async () => {
    const { banned, event } = await seedBannedCaller();
    const guest = await prisma.player.create({
      data: { eventId: event.id, name: "Guest Row", order: 0, userId: null },
    });

    await expectBanned(await POST(ctx(callTool("convocados_claim_player", { eventId: event.id, playerId: guest.id }))));
    expect((await prisma.player.findUnique({ where: { id: guest.id } }))?.userId).toBeNull();

    // Reverse operation: lifting the ban restores self-service claiming.
    await prisma.eventBan.deleteMany({ where: { eventId: event.id, userId: banned.id } });
    const claimed = await POST(ctx(callTool("convocados_claim_player", { eventId: event.id, playerId: guest.id })));
    expect(claimed.status).toBe(200);
    expect((await prisma.player.findUnique({ where: { id: guest.id } }))?.userId).toBe(banned.id);
  });

  it("rejects convocados_follow_event for a banned caller without creating a follow", async () => {
    const { banned, event } = await seedBannedCaller();

    await expectBanned(await POST(ctx(callTool("convocados_follow_event", { eventId: event.id }))));
    expect(await prisma.eventFollow.count({ where: { eventId: event.id, userId: banned.id } })).toBe(0);
  });

  it("keeps leave semantics available to a banned caller", async () => {
    const { banned, event } = await seedBannedCaller();
    await prisma.eventFollow.create({ data: { eventId: event.id, userId: banned.id } });

    const res = await POST(ctx(callTool("convocados_unfollow_event", { eventId: event.id })));
    expect(res.status).toBe(200);
    expect(JSON.parse((await res.json()).result.content[0].text).following).toBe(false);
    expect(await prisma.eventFollow.count({ where: { eventId: event.id, userId: banned.id } })).toBe(0);
  });

  it("scopes the ban to its own event", async () => {
    const { owner, event } = await seedBannedCaller();
    const other = await createEvent(owner.id);

    const res = await POST(ctx(callTool("convocados_rsvp", { eventId: other.id, status: "yes" })));
    expect(res.status).toBe(200);
    expect(JSON.parse((await res.json()).result.content[0].text).status).toBe("yes");
  });
});
