import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";

vi.mock("~/lib/authenticate.server", () => ({
  authenticateRequest: vi.fn(),
  requireScope: vi.fn((ctx: any, scope: string) => {
    if (ctx.scopes.includes("*")) return true;
    return ctx.scopes.includes(scope);
  }),
}));

import { authenticateRequest } from "~/lib/authenticate.server";
const { POST } = await import("~/pages/api/mcp");
const mockAuth = vi.mocked(authenticateRequest);
const PROTOCOL_VERSION = "2026-07-28";

function makeRequest(body: any, headers: Record<string, string> = {}) {
  return new Request("http://localhost:4321/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}
function ctx(req: Request) { return { request: req } as any; }

beforeEach(async () => {
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.eventFollow.deleteMany();
  await prisma.player.deleteMany();
  await prisma.eventAdmin.deleteMany();
  await prisma.event.deleteMany();
  await prisma.$executeRawUnsafe("DELETE FROM oauthAccessToken");
  vi.clearAllMocks();
});

describe("MCP tools — scope and handlers", () => {
  it("rejects tools/call when scope missing (403)", async () => {
    mockAuth.mockResolvedValue({ userId: "u1", scopes: ["read:events"], authMethod: "oauth", clientId: "c1" });
    const req = makeRequest(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "convocados_get_history", arguments: { eventId: "evt1" } } },
      { "MCP-Protocol-Version": PROTOCOL_VERSION, "Mcp-Method": "tools/call", "Mcp-Name": "convocados_get_history" }
    );
    const res = await POST(ctx(req));
    expect(res.status).toBe(403);
    const body: any = await res.json();
    expect(body.error.message).toMatch(/scope/i);
  });

  it("convocados_get_game returns event when authenticated with read:events", async () => {
    const user = await prisma.user.create({ data: { id: "mcp2-u1", name: "U", email: "mcp2u1@test.com", emailVerified: true } });
    const event = await prisma.event.create({ data: { title: "My Event", location: "Lisbon", dateTime: new Date(), maxPlayers: 12, ownerId: user.id } });
    mockAuth.mockResolvedValue({ userId: user.id, scopes: ["read:events"], authMethod: "oauth", clientId: "c1" });
    const req = makeRequest(
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "convocados_get_game", arguments: { eventId: event.id } } },
      { "MCP-Protocol-Version": PROTOCOL_VERSION, "Mcp-Method": "tools/call", "Mcp-Name": "convocados_get_game" }
    );
    const res = await POST(ctx(req));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.id).toBe(event.id);
    expect(data.title).toBe("My Event");
  });

  it("convocados_get_game returns 404 when event not found (as JSON-RPC error)", async () => {
    const user = await prisma.user.create({ data: { id: "mcp2-u2", name: "U2", email: "mcp2u2@test.com", emailVerified: true } });
    mockAuth.mockResolvedValue({ userId: user.id, scopes: ["*"], authMethod: "oauth", clientId: "c1" });
    const req = makeRequest(
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "convocados_get_game", arguments: { eventId: "nonexistent" } } },
      { "MCP-Protocol-Version": PROTOCOL_VERSION, "Mcp-Method": "tools/call", "Mcp-Name": "convocados_get_game" }
    );
    const res = await POST(ctx(req));
    expect(res.status).toBe(404);
    const body: any = await res.json();
    expect(body.error.code).toBe(-32001);
  });

  it("convocados_list_players returns players for event", async () => {
    const user = await prisma.user.create({ data: { id: "mcp2-u3", name: "U3", email: "mcp2u3@test.com", emailVerified: true } });
    const event = await prisma.event.create({ data: { title: "Players Event", location: "Porto", dateTime: new Date(), maxPlayers: 10, ownerId: user.id } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice" } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } });
    mockAuth.mockResolvedValue({ userId: user.id, scopes: ["*"], authMethod: "oauth", clientId: "c1" });
    const req = makeRequest(
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "convocados_list_players", arguments: { eventId: event.id } } },
      { "MCP-Protocol-Version": PROTOCOL_VERSION, "Mcp-Method": "tools/call", "Mcp-Name": "convocados_list_players" }
    );
    const res = await POST(ctx(req));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.players.length).toBe(2);
    expect(data.players.map((p: any) => p.name).sort()).toEqual(["Alice", "Bob"]);
  });

  it("convocados_list_players hides rating from a follower but shows it to the owner", async () => {
    const owner = await prisma.user.create({ data: { id: "mcp2-rating-owner", name: "Owner", email: "mcp2ratingowner@test.com", emailVerified: true } });
    const follower = await prisma.user.create({ data: { id: "mcp2-rating-follower", name: "Follower", email: "mcp2ratingfollower@test.com", emailVerified: true } });
    const event = await prisma.event.create({
      data: {
        title: "Hidden ELO Event",
        location: "Lisbon",
        dateTime: new Date(),
        maxPlayers: 10,
        ownerId: owner.id,
        hideEloInTeams: true,
      },
    });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", rating: 1500 } });
    await prisma.eventFollow.create({ data: { eventId: event.id, userId: follower.id } });

    const call = (userId: string) => {
      mockAuth.mockResolvedValue({ userId, scopes: ["read:events"], authMethod: "oauth", clientId: "c1" });
      return POST(ctx(makeRequest(
        { jsonrpc: "2.0", id: 40, method: "tools/call", params: { name: "convocados_list_players", arguments: { eventId: event.id } } },
        { "MCP-Protocol-Version": PROTOCOL_VERSION, "Mcp-Method": "tools/call", "Mcp-Name": "convocados_list_players" }
      )));
    };

    const followerRes = await call(follower.id);
    expect(followerRes.status).toBe(200);
    const followerData: any = JSON.parse((await followerRes.json()).result.content[0].text);
    expect(followerData.players).toHaveLength(1);
    expect(followerData.players[0].name).toBe("Alice");
    expect(followerData.players[0]).not.toHaveProperty("rating");

    const ownerRes = await call(owner.id);
    expect(ownerRes.status).toBe(200);
    const ownerData: any = JSON.parse((await ownerRes.json()).result.content[0].text);
    expect(ownerData.players[0].rating).toBe(1500);
  });

  it("convocados_get_history returns history entries", async () => {
    const user = await prisma.user.create({ data: { id: "mcp2-u4", name: "U4", email: "mcp2u4@test.com", emailVerified: true } });
    const event = await prisma.event.create({ data: { title: "History Event", location: "Lisbon", dateTime: new Date(), maxPlayers: 10, ownerId: user.id } });
    await prisma.gameHistory.create({ data: { eventId: event.id, dateTime: new Date(), teamOneName: "A", teamTwoName: "B", scoreOne: 2, scoreTwo: 1 } });
    mockAuth.mockResolvedValue({ userId: user.id, scopes: ["read:history"], authMethod: "oauth", clientId: "c1" });
    const req = makeRequest(
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "convocados_get_history", arguments: { eventId: event.id } } },
      { "MCP-Protocol-Version": PROTOCOL_VERSION, "Mcp-Method": "tools/call", "Mcp-Name": "convocados_get_history" }
    );
    const res = await POST(ctx(req));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.history.length).toBe(1);
    expect(data.history[0].scoreOne).toBe(2);
  });

  it("convocados_get_ratings returns ratings", async () => {
    const user = await prisma.user.create({ data: { id: "mcp2-u5", name: "U5", email: "mcp2u5@test.com", emailVerified: true } });
    const event = await prisma.event.create({ data: { title: "Ratings Event", location: "Lisbon", dateTime: new Date(), maxPlayers: 10, ownerId: user.id } });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Alice", rating: 1500 } });
    mockAuth.mockResolvedValue({ userId: user.id, scopes: ["read:ratings"], authMethod: "oauth", clientId: "c1" });
    const req = makeRequest(
      { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "convocados_get_ratings", arguments: { eventId: event.id } } },
      { "MCP-Protocol-Version": PROTOCOL_VERSION, "Mcp-Method": "tools/call", "Mcp-Name": "convocados_get_ratings" }
    );
    const res = await POST(ctx(req));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.ratings.length).toBe(1);
    expect(data.ratings[0].name).toBe("Alice");
  });

  it("convocados_get_balance requires read:events scope", async () => {
    const user = await prisma.user.create({ data: { id: "mcp2-u6", name: "U6", email: "mcp2u6@test.com", emailVerified: true } });
    const event = await prisma.event.create({ data: { title: "Balance Event", location: "Lisbon", dateTime: new Date(), maxPlayers: 10, ownerId: user.id } });
    mockAuth.mockResolvedValue({ userId: user.id, scopes: ["read:events"], authMethod: "oauth", clientId: "c1" });
    const req = makeRequest(
      { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "convocados_get_balance", arguments: { eventId: event.id } } },
      { "MCP-Protocol-Version": PROTOCOL_VERSION, "Mcp-Method": "tools/call", "Mcp-Name": "convocados_get_balance" }
    );
    const res = await POST(ctx(req));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const data = JSON.parse(body.result.content[0].text);
    expect(data.eventId).toBe(event.id);
  });

  it("handles _meta clientInfo passthrough without failing", async () => {
    mockAuth.mockResolvedValue({ userId: "u1", scopes: ["*"], authMethod: "oauth", clientId: "c1" });
    const req = makeRequest(
      { jsonrpc: "2.0", id: 8, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/clientInfo": { name: "my-app", version: "1.0" } } } },
      { "MCP-Protocol-Version": PROTOCOL_VERSION, "Mcp-Method": "tools/list" }
    );
    const res = await POST(ctx(req));
    expect(res.status).toBe(200);
  });

  it("convocados_get_history hides paymentsSnapshot from a non-participant read:history caller but shows it to the owner", async () => {
    const owner = await prisma.user.create({ data: { id: "mcp2-fin-owner", name: "Owner", email: "mcp2finowner@test.com", emailVerified: true } });
    const stranger = await prisma.user.create({ data: { id: "mcp2-fin-stranger", name: "Stranger", email: "mcp2finstranger@test.com", emailVerified: true } });
    const event = await prisma.event.create({
      data: { title: "Ledger Event", location: "Lisbon", dateTime: new Date(), maxPlayers: 10, ownerId: owner.id },
    });
    const snapshot = JSON.stringify([
      { playerName: "SecretPayer", amount: 25, status: "paid", method: "mbway" },
    ]);
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date(),
        teamOneName: "A",
        teamTwoName: "B",
        scoreOne: 2,
        scoreTwo: 1,
        paymentsSnapshot: snapshot,
      },
    });

    const call = (userId: string) => {
      mockAuth.mockResolvedValue({ userId, scopes: ["read:history"], authMethod: "oauth", clientId: "c1" });
      return POST(ctx(makeRequest(
        { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "convocados_get_history", arguments: { eventId: event.id } } },
        { "MCP-Protocol-Version": PROTOCOL_VERSION, "Mcp-Method": "tools/call", "Mcp-Name": "convocados_get_history" }
      )));
    };

    const strangerRes = await call(stranger.id);
    expect(strangerRes.status).toBe(200);
    const strangerBody: any = await strangerRes.json();
    const strangerText = strangerBody.result.content[0].text;
    const strangerData = JSON.parse(strangerText);
    expect(strangerData.history).toHaveLength(1);
    expect(strangerData.history[0].scoreOne).toBe(2);
    expect(strangerData.history[0].paymentsSnapshot).toBeNull();
    expect(strangerText).not.toContain("SecretPayer");

    const ownerRes = await call(owner.id);
    expect(ownerRes.status).toBe(200);
    const ownerData: any = JSON.parse((await ownerRes.json()).result.content[0].text);
    expect(ownerData.history[0].paymentsSnapshot).toBe(snapshot);
  });

  it("convocados_get_history shows paymentsSnapshot to a linked participant", async () => {
    const owner = await prisma.user.create({ data: { id: "mcp2-fin-owner2", name: "Owner2", email: "mcp2finowner2@test.com", emailVerified: true } });
    const player = await prisma.user.create({ data: { id: "mcp2-fin-player", name: "Player", email: "mcp2finplayer@test.com", emailVerified: true } });
    const event = await prisma.event.create({
      data: { title: "Participant Ledger", location: "Porto", dateTime: new Date(), maxPlayers: 10, ownerId: owner.id },
    });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Player", userId: player.id } });
    const snapshot = JSON.stringify([{ playerName: "Player", amount: 20, status: "pending" }]);
    await prisma.gameHistory.create({
      data: { eventId: event.id, dateTime: new Date(), teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 0, paymentsSnapshot: snapshot },
    });
    mockAuth.mockResolvedValue({ userId: player.id, scopes: ["read:history"], authMethod: "oauth", clientId: "c1" });
    const req = makeRequest(
      { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "convocados_get_history", arguments: { eventId: event.id } } },
      { "MCP-Protocol-Version": PROTOCOL_VERSION, "Mcp-Method": "tools/call", "Mcp-Name": "convocados_get_history" }
    );
    const res = await POST(ctx(req));
    expect(res.status).toBe(200);
    const data: any = JSON.parse((await res.json()).result.content[0].text);
    expect(data.history[0].paymentsSnapshot).toBe(snapshot);
  });

  it("convocados_get_history keeps the share-link finance capability on an ownerless unlisted event", async () => {
    const stranger = await prisma.user.create({ data: { id: "mcp2-fin-stranger2", name: "Stranger2", email: "mcp2finstranger2@test.com", emailVerified: true } });
    const event = await prisma.event.create({
      data: { title: "No-Account Ledger", location: "Porto", dateTime: new Date(), maxPlayers: 10, ownerId: null, isPublic: false },
    });
    const snapshot = JSON.stringify([{ playerName: "Ana", amount: 15, status: "paid" }]);
    await prisma.gameHistory.create({
      data: { eventId: event.id, dateTime: new Date(), teamOneName: "A", teamTwoName: "B", scoreOne: 1, scoreTwo: 0, paymentsSnapshot: snapshot },
    });
    mockAuth.mockResolvedValue({ userId: stranger.id, scopes: ["read:history"], authMethod: "oauth", clientId: "c1" });
    const req = makeRequest(
      { jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "convocados_get_history", arguments: { eventId: event.id } } },
      { "MCP-Protocol-Version": PROTOCOL_VERSION, "Mcp-Method": "tools/call", "Mcp-Name": "convocados_get_history" }
    );
    const res = await POST(ctx(req));
    expect(res.status).toBe(200);
    const data: any = JSON.parse((await res.json()).result.content[0].text);
    expect(data.history[0].paymentsSnapshot).toBe(snapshot);
  });
});
