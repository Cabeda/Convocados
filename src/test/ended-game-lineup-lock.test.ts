import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { POST as randomize } from "~/pages/api/events/[id]/randomize";
import { POST as resetPlayerOrder } from "~/pages/api/events/[id]/reset-player-order";
import { PUT as reorderPlayers } from "~/pages/api/events/[id]/reorder-players";
import { PUT as putTeams, PATCH as patchTeams } from "~/pages/api/events/[id]/teams";
import { PATCH as patchPlayers, DELETE as deletePlayers } from "~/pages/api/events/[id]/players";

/**
 * A Game that has ended is frozen at the lineup it was played with (#1787).
 * The history editor is the supported post-game correction path because it
 * re-syncs payments; the live lineup routes must refuse instead of rewriting
 * the result behind FINAL RESULT.
 */

let ownerId = "";
let ownerToken = "";
let otherToken = "";

async function seedUserWithToken(prefix: string) {
  const userId = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  await prisma.user.create({
    data: { id: userId, name: prefix, email: `${userId}@test.com`, emailVerified: false },
  });
  const clientId = `client-${userId}`;
  await prisma.oauthClient.create({
    data: { id: clientId, clientId, redirectUris: "https://example.com/callback" },
  });
  const token = `tok-${userId}`;
  await prisma.oauthAccessToken.create({
    data: { id: `at-${userId}`, token, clientId, userId, scopes: "write:events", expiresAt: new Date(Date.now() + 3_600_000) },
  });
  return { userId, token };
}

function ctx(id: string, body: unknown, token?: string, method = "POST") {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const request = new Request(`http://localhost/api/events/${id}/teams`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { request, params: { id }, url: new URL(request.url) } as any;
}

async function seedEvent(owner: string, overrides: Record<string, unknown> = {}) {
  return prisma.event.create({
    data: {
      title: "Ended Game",
      location: "Pitch",
      dateTime: new Date(Date.now() - 3 * 3_600_000),
      durationMinutes: 60,
      maxPlayers: 10,
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      ownerId: owner,
      ...overrides,
    },
  });
}

beforeEach(async () => {
  await resetApiRateLimitStore();
  await prisma.oauthAccessToken.deleteMany();
  await prisma.oauthClient.deleteMany();
  await prisma.teamMember.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.player.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();

  ({ userId: ownerId, token: ownerToken } = await seedUserWithToken("owner"));
  ({ token: otherToken } = await seedUserWithToken("other"));
});

describe("randomize on an ended Game", () => {
  it("returns 409 to the owner and leaves the played teams untouched", async () => {
    const event = await seedEvent(ownerId);
    await prisma.player.createMany({
      data: [{ name: "Alice", eventId: event.id, order: 0 }, { name: "Bob", eventId: event.id, order: 1 }],
    });
    const played = await prisma.teamResult.create({ data: { eventId: event.id, name: "Ninjas" } });
    await prisma.teamMember.create({ data: { teamResultId: played.id, name: "Alice", order: 0 } });

    const res = await randomize(ctx(event.id, {}, ownerToken));

    expect(res.status).toBe(409);
    const teams = await prisma.teamResult.findMany({ where: { eventId: event.id }, include: { members: true } });
    expect(teams).toHaveLength(1);
    expect(teams[0].id).toBe(played.id);
    expect(teams[0].members.map((m) => m.name)).toEqual(["Alice"]);
  });

  it("still rejects a stranger with 403 before the ended guard", async () => {
    const event = await seedEvent(ownerId);
    await prisma.player.createMany({
      data: [{ name: "Alice", eventId: event.id, order: 0 }, { name: "Bob", eventId: event.id, order: 1 }],
    });

    expect((await randomize(ctx(event.id, {}, otherToken))).status).toBe(403);
  });
});

describe("reset-player-order on an ended Game", () => {
  it("returns 409 to the owner and leaves the order untouched", async () => {
    const event = await seedEvent(ownerId);
    await prisma.player.createMany({
      data: [{ name: "Alice", eventId: event.id, order: 2 }, { name: "Bob", eventId: event.id, order: 0 }],
    });

    const res = await resetPlayerOrder(ctx(event.id, undefined, ownerToken));

    expect(res.status).toBe(409);
    const players = await prisma.player.findMany({ where: { eventId: event.id }, orderBy: { name: "asc" } });
    expect(players.map((p) => [p.name, p.order])).toEqual([["Alice", 2], ["Bob", 0]]);
  });
});

describe("reorder-players on an ended Game", () => {
  it("returns 409 to the owner and leaves the order untouched", async () => {
    const event = await seedEvent(ownerId);
    const alice = await prisma.player.create({ data: { name: "Alice", eventId: event.id, order: 0 } });
    const bob = await prisma.player.create({ data: { name: "Bob", eventId: event.id, order: 1 } });

    const res = await reorderPlayers(ctx(event.id, { playerIds: [bob.id, alice.id] }, ownerToken, "PUT"));

    expect(res.status).toBe(409);
    const players = await prisma.player.findMany({ where: { eventId: event.id }, orderBy: { name: "asc" } });
    expect(players.map((p) => [p.name, p.order])).toEqual([["Alice", 0], ["Bob", 1]]);
  });
});

describe("teams writes on an ended Game", () => {
  it("PUT returns 409 and leaves the played teams untouched", async () => {
    const event = await seedEvent(ownerId);
    await prisma.player.createMany({
      data: [{ name: "Alice", eventId: event.id, order: 0 }, { name: "Bob", eventId: event.id, order: 1 }],
    });
    const played = await prisma.teamResult.create({ data: { eventId: event.id, name: "Ninjas" } });
    await prisma.teamMember.create({ data: { teamResultId: played.id, name: "Alice", order: 0 } });

    const res = await putTeams(ctx(event.id, {
      matches: [
        { team: "Ninjas", players: [{ name: "Alice", order: 0 }] },
        { team: "Gunas", players: [{ name: "Bob", order: 0 }] },
      ],
    }, ownerToken, "PUT"));

    expect(res.status).toBe(409);
    const teams = await prisma.teamResult.findMany({ where: { eventId: event.id }, include: { members: true } });
    expect(teams).toHaveLength(1);
    expect(teams[0].id).toBe(played.id);
  });

  it("PATCH returns 409 and leaves the played teams untouched", async () => {
    const event = await seedEvent(ownerId);
    const alice = await prisma.player.create({ data: { name: "Alice", eventId: event.id, order: 0 } });
    const bob = await prisma.player.create({ data: { name: "Bob", eventId: event.id, order: 1 } });
    const played = await prisma.teamResult.create({ data: { eventId: event.id, name: "Ninjas" } });
    await prisma.teamMember.create({ data: { teamResultId: played.id, name: "Alice", order: 0 } });

    const res = await patchTeams(ctx(event.id, {
      teamOnePlayerIds: [bob.id], teamTwoPlayerIds: [alice.id],
    }, ownerToken, "PATCH"));

    expect(res.status).toBe(409);
    const teams = await prisma.teamResult.findMany({ where: { eventId: event.id }, include: { members: true } });
    expect(teams).toHaveLength(1);
    expect(teams[0].id).toBe(played.id);
    expect(teams[0].members.map((m) => m.name)).toEqual(["Alice"]);
  });
});

describe("player writes on an ended Game", () => {
  it("PATCH returns 409 to the owner and leaves the position untouched", async () => {
    const event = await seedEvent(ownerId);
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice" } });

    const res = await patchPlayers(ctx(event.id, { name: "Alice", position: "GK" }, ownerToken, "PATCH"));

    expect(res.status).toBe(409);
    const row = await prisma.eventPlayer.findFirst({ where: { eventId: event.id, name: "Alice" } });
    expect(row?.position).toBeNull();
  });

  it("DELETE returns 409 to the owner and leaves the player on the roster", async () => {
    const event = await seedEvent(ownerId);
    const player = await prisma.player.create({ data: { eventId: event.id, name: "Alice", order: 0 } });

    const res = await deletePlayers(ctx(event.id, { playerId: player.id }, ownerToken, "DELETE"));

    expect(res.status).toBe(409);
    expect((await prisma.player.findUnique({ where: { id: player.id } }))?.archivedAt).toBeNull();
  });
});
