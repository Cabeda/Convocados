import { describe, it, expect, beforeEach, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { hashPassword } from "~/lib/eventAccess";

// Increase default timeout — players API now awaits notification queue drain
// which adds DB queries per player operation, slow on CI runners
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

// Use a separate Prisma client for test data setup (avoids mock interference)
const testPrisma = new PrismaClient();

// Mock auth helpers to simulate authenticated sessions
const mockGetSession = vi.fn();
const mockCheckOwnership = vi.fn();

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: (...args: any[]) => mockGetSession(...args),
  checkOwnership: (...args: any[]) => mockCheckOwnership(...args),
  // The history PATCH now applies the same finance gate as GET when it
  // projects its response; participants here are not event admins.
  checkEventAdmin: vi.fn().mockResolvedValue(false),
}));

// Ensure route handlers use the same prisma client
vi.mock("~/lib/db.server", async () => {
  const { PrismaClient: PC } = await import("~/lib/prisma-client");
  const p = new PC();
  return { prisma: p };
});

// Import route handlers AFTER mocking
import { POST as claimOwnership, DELETE as relinquishOwnership } from "~/pages/api/events/[id]/claim";
import { POST as transferOwnership } from "~/pages/api/events/[id]/transfer";
import { POST as addPlayer, DELETE as deletePlayer } from "~/pages/api/events/[id]/players";
import { POST as claimPlayerEndpoint } from "~/pages/api/events/[id]/claim-player";
import { createPlayerInvite } from "~/lib/invite.server";
import { PUT as reorderPlayers } from "~/pages/api/events/[id]/reorder-players";
import { POST as undoRemove } from "~/pages/api/events/[id]/undo-remove";
import { GET as getMyGames } from "~/pages/api/me/games";
import { GET as getUserProfile, PATCH as patchUserProfile } from "~/pages/api/users/[id]";
import { PATCH as patchHistory } from "~/pages/api/events/[id]/history/[historyId]";

// ── Helpers ──────────────────────────────────────────────────────────────────

function ctx(params: Record<string, string>, body?: unknown, method = "GET") {
  const request = new Request("http://localhost/api/test", {
    method: body !== undefined ? (method === "GET" ? "POST" : method) : method,
    headers: { "content-type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { request, params } as any;
}

function deleteCtx(params: Record<string, string>, body?: unknown) {
  const request = new Request("http://localhost/api/test", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { request, params } as any;
}

function patchCtx(params: Record<string, string>, body: unknown) {
  return ctx(params, body, "PATCH");
}

async function seedEvent(overrides: Record<string, unknown> = {}) {
  return (await testPrisma.event.create({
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
  return testPrisma.user.create({
    data: {
      id,
      name: "Test User",
      email: `${id}@test.com`,
      emailVerified: false,
      ...overrides,
    },
  });
}

function mockAuth(userId: string, userName = "Test User") {
  const session = { user: { id: userId, name: userName, email: `${userId}@test.com` } };
  mockGetSession.mockResolvedValue(session);
  mockCheckOwnership.mockImplementation(async (_req: any, ownerId: string | null, existing?: any) => {
    const s = existing ?? session;
    const isOwner = !!(s?.user && ownerId && s.user.id === ownerId);
    return { isOwner, isAdmin: false, session: s };
  });
  return session;
}

function mockAnonymous() {
  mockGetSession.mockResolvedValue(null);
  mockCheckOwnership.mockResolvedValue({ isOwner: false, isAdmin: false, session: null });
}

async function seedHistory(eventId: string, overrides: Record<string, unknown> = {}) {
  return testPrisma.gameHistory.create({
    data: {
      eventId,
      dateTime: new Date(),
      status: "played",
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      ...overrides,
    },
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  mockAnonymous();
  await resetApiRateLimitStore();
  await testPrisma.eventFollow.deleteMany();
  await testPrisma.eventAdmin.deleteMany();
  await testPrisma.appPushToken.deleteMany();
  await testPrisma.pushSubscription.deleteMany();
  await testPrisma.notificationJob.deleteMany();
  await testPrisma.webhookSubscription.deleteMany();
  await testPrisma.playerRating.deleteMany();
  await testPrisma.gameHistory.deleteMany();
  await testPrisma.teamResult.deleteMany();
  await testPrisma.player.deleteMany();
  await testPrisma.session.deleteMany();
  await testPrisma.account.deleteMany();
  await testPrisma.eventLog.deleteMany();
  await testPrisma.event.deleteMany();
  await testPrisma.inAppNotification.deleteMany();
  await testPrisma.user.deleteMany();
});

// ─── POST /api/events/[id]/claim (authenticated) ────────────────────────────

describe("POST /api/events/[id]/claim (authenticated)", () => {
  it("claims ownership of an ownerless event", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const id = await seedEvent();
    const res = await claimOwnership(ctx({ id }, {}));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ownerId).toBe(user.id);
    // Verify in DB
    const event = await testPrisma.event.findUnique({ where: { id } });
    expect(event?.ownerId).toBe(user.id);
  });

  it("returns 409 when event already has an owner", async () => {
    const owner = await seedUser();
    const claimer = await seedUser({ name: "Claimer", email: "claimer@test.com" });
    mockAuth(claimer.id);
    const id = await seedEvent({ ownerId: owner.id });
    const res = await claimOwnership(ctx({ id }, {}));
    expect(res.status).toBe(409);
  });

  it("returns 404 for nonexistent event after atomic claim fails", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const res = await claimOwnership(ctx({ id: "nonexistent" }, {}));
    expect(res.status).toBe(404);
  });
});

// ─── DELETE /api/events/[id]/claim (authenticated) ───────────────────────────

describe("DELETE /api/events/[id]/claim (authenticated)", () => {
  it("relinquishes ownership", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const id = await seedEvent({ ownerId: user.id });
    const res = await relinquishOwnership(deleteCtx({ id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ownerId).toBeNull();
    const event = await testPrisma.event.findUnique({ where: { id } });
    expect(event?.ownerId).toBeNull();
  });

  it("returns 403 when not the owner", async () => {
    const owner = await seedUser();
    const other = await seedUser({ name: "Other", email: "other@test.com" });
    mockAuth(other.id);
    const id = await seedEvent({ ownerId: owner.id });
    const res = await relinquishOwnership(deleteCtx({ id }));
    expect(res.status).toBe(403);
  });

  it("returns 404 for nonexistent event", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const res = await relinquishOwnership(deleteCtx({ id: "nonexistent" }));
    expect(res.status).toBe(404);
  });
});

// ─── POST /api/events/[id]/transfer (authenticated) ─────────────────────────

describe("POST /api/events/[id]/transfer (authenticated)", () => {
  it("transfers ownership to another authenticated player", async () => {
    const owner = await seedUser();
    const target = await seedUser({ name: "Target", email: "target@test.com" });
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });
    await testPrisma.player.create({ data: { name: target.name, eventId: id, userId: target.id } });
    const res = await transferOwnership(ctx({ id }, { targetUserId: target.id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ownerId).toBe(target.id);
  });

  it("transfers ownership to an EventPlayer-only account with no legacy Player row", async () => {
    const owner = await seedUser();
    const target = await seedUser({ name: "Target", email: "target@test.com" });
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });
    // ADR 0016: the roster the picker lists can be EventPlayer-only — e.g. a
    // crew-proposal acceptance links an account without creating a Player row.
    await testPrisma.eventPlayer.create({ data: { name: target.name, eventId: id, userId: target.id } });

    const res = await transferOwnership(ctx({ id }, { targetUserId: target.id }));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ownerId).toBe(target.id);
    const event = await testPrisma.event.findUnique({ where: { id } });
    expect(event?.ownerId).toBe(target.id);
  });

  it("returns 400 when targetUserId is missing", async () => {
    const owner = await seedUser();
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });
    const res = await transferOwnership(ctx({ id }, { targetUserId: "" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when target is not a player in the event", async () => {
    const owner = await seedUser();
    const target = await seedUser({ name: "Target", email: "target@test.com" });
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });
    const res = await transferOwnership(ctx({ id }, { targetUserId: target.id }));
    expect(res.status).toBe(400);
  });
});

// ─── POST /api/events/[id]/players (linkToAccount) ──────────────────────────

describe("POST /api/events/[id]/players (linkToAccount)", () => {
  it("promotes a pending account invitation when the invitee joins themselves", async () => {
    const owner = await seedUser({ name: "Owner", email: "owner@test.com" });
    const invitee = await seedUser({ name: "Luis Lopes", email: "luis@test.com" });
    mockAuth(invitee.id, invitee.name);
    const id = await seedEvent({ ownerId: owner.id });
    const event = await testPrisma.event.findUniqueOrThrow({ where: { id } });
    const game = await testPrisma.game.create({ data: { eventId: id, dateTime: event.dateTime } });
    await testPrisma.event.update({ where: { id }, data: { currentGameId: game.id } });
    await testPrisma.player.create({ data: { eventId: id, name: invitee.name, order: 0 } });
    await createPlayerInvite({
      eventId: id,
      gameId: game.id,
      inviteeUserId: invitee.id,
      invitedByUserId: owner.id,
      origin: "https://convocados.cabeda.dev",
      delivery: "link-only",
    });
    const laterGame = await testPrisma.game.create({ data: { eventId: id, dateTime: new Date(event.dateTime.getTime() + 7 * 86400_000) } });
    await createPlayerInvite({
      eventId: id,
      gameId: laterGame.id,
      inviteeUserId: invitee.id,
      invitedByUserId: owner.id,
      origin: "https://convocados.cabeda.dev",
      delivery: "link-only",
    });

    const res = await addPlayer(ctx({ id }, { name: "Luis", linkToAccount: true }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ resolvedName: "Luis Lopes", anonymous: false });
    const invite = await testPrisma.playerInvite.findFirstOrThrow({ where: { gameId: game.id } });
    expect(invite.status).toBe("accepted");
    expect(invite.respondedAt).not.toBeNull();
    expect((await testPrisma.playerInvite.findFirstOrThrow({ where: { gameId: laterGame.id } })).status).toBe("pending");
    const eventPlayer = await testPrisma.eventPlayer.findFirstOrThrow({ where: { eventId: id, userId: invitee.id } });
    const participant = await testPrisma.gameParticipant.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: eventPlayer.id } },
    });
    expect(participant.status).toBe("active");
    expect(await testPrisma.rsvp.findUnique({ where: { eventPlayerId_gameId: { eventPlayerId: eventPlayer.id, gameId: game.id } } })).toMatchObject({ status: "yes" });
    expect(await testPrisma.player.count({ where: { eventId: id, userId: invitee.id } })).toBe(1);
    expect(await testPrisma.eventPlayer.count({ where: { eventId: id, userId: invitee.id } })).toBe(1);
  });

  it("links userId when linkToAccount is true and user is authenticated", async () => {
    const user = await seedUser();
    mockAuth(user.id, user.name);
    const id = await seedEvent();
    const res = await addPlayer(ctx({ id }, { name: user.name, linkToAccount: true }));
    expect(res.status).toBe(200);
    const player = await testPrisma.player.findFirst({ where: { eventId: id, name: user.name } });
    expect(player?.userId).toBe(user.id);
  });

  it("does not link userId when linkToAccount is false and no user matches the name", async () => {
    const user = await seedUser();
    mockAuth(user.id, user.name);
    const id = await seedEvent();
    const res = await addPlayer(ctx({ id }, { name: "Stranger", linkToAccount: false }));
    expect(res.status).toBe(200);
    const player = await testPrisma.player.findFirst({ where: { eventId: id, name: "Stranger" } });
    expect(player?.userId).toBeNull();
  });

  it("auto-links to the matching user even when linkToAccount is false", async () => {
    const user = await seedUser();
    mockAuth(user.id, user.name);
    const id = await seedEvent();
    const res = await addPlayer(ctx({ id }, { name: user.name, linkToAccount: false }));
    expect(res.status).toBe(200);
    const player = await testPrisma.player.findFirst({ where: { eventId: id, name: user.name } });
    expect(player?.userId).toBe(user.id);
  });

  it("does not link userId for anonymous users even with linkToAccount", async () => {
    mockAnonymous();
    const id = await seedEvent();
    const res = await addPlayer(ctx({ id }, { name: "Anon", linkToAccount: true }));
    expect(res.status).toBe(200);
    const player = await testPrisma.player.findFirst({ where: { eventId: id, name: "Anon" } });
    expect(player?.userId).toBeNull();
  });

  it("creates EventFollow on Quick Join (linkToAccount=true)", async () => {
    const user = await seedUser();
    mockAuth(user.id, user.name);
    const id = await seedEvent();
    const res = await addPlayer(ctx({ id }, { name: user.name, linkToAccount: true }));
    expect(res.status).toBe(200);
    const follow = await testPrisma.eventFollow.findUnique({
      where: { eventId_userId: { eventId: id, userId: user.id } },
    });
    expect(follow).not.toBeNull();
  });

  it("enqueues push_setup_hint InAppNotification on Quick Join (#136)", async () => {
    const user = await seedUser();
    mockAuth(user.id, user.name);
    const id = await seedEvent();
    const res = await addPlayer(ctx({ id }, { name: user.name, linkToAccount: true }));
    expect(res.status).toBe(200);
    // Fire-and-forget: give the enqueue tick a moment to land.
    await new Promise((r) => setTimeout(r, 50));
    const hint = await testPrisma.inAppNotification.findFirst({
      where: { userId: user.id, type: "push_setup_hint" },
    });
    expect(hint).not.toBeNull();
    expect(hint?.eventId).toBe(id);
    expect(hint?.url).toBe("/settings?focus=notifications");
  });

  it("respects the 7-day push_setup_hint cooldown", async () => {
    const user = await seedUser();
    mockAuth(user.id, user.name);
    const id = await seedEvent();
    // Pre-seed a recent hint
    await testPrisma.inAppNotification.create({
      data: {
        userId: user.id,
        type: "push_setup_hint",
        title: "x",
        body: "y",
        url: "/settings?focus=notifications",
        createdAt: new Date(Date.now() - 60_000),
      },
    });
    await addPlayer(ctx({ id }, { name: user.name, linkToAccount: true }));
    await new Promise((r) => setTimeout(r, 50));
    const hints = await testPrisma.inAppNotification.findMany({
      where: { userId: user.id, type: "push_setup_hint" },
    });
    expect(hints).toHaveLength(1);
  });

  it("creates EventFollow on auto-link (linkToAccount=false) when name matches a user", async () => {
    const user = await seedUser();
    mockAuth(user.id, user.name);
    const id = await seedEvent();
    const res = await addPlayer(ctx({ id }, { name: user.name, linkToAccount: false }));
    expect(res.status).toBe(200);
    const follow = await testPrisma.eventFollow.findUnique({
      where: { eventId_userId: { eventId: id, userId: user.id } },
    });
    expect(follow).not.toBeNull();
  });

  it("creates EventFollow when owner adds a different user whose name resolves", async () => {
    const owner = await seedUser();
    const playerUser = await seedUser({ name: "Player", email: "player@test.com" });
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });
    const res = await addPlayer(ctx({ id }, { name: playerUser.name, linkToAccount: false }));
    expect(res.status).toBe(200);
    const follow = await testPrisma.eventFollow.findUnique({
      where: { eventId_userId: { eventId: id, userId: playerUser.id } },
    });
    expect(follow).not.toBeNull();
  });
});

// ─── DELETE /api/events/[id]/players (protected players) ─────────────────────

describe("DELETE /api/events/[id]/players (protected)", () => {
  it("allows owner to remove a protected player", async () => {
    const owner = await seedUser();
    const player = await seedUser({ name: "Player", email: "player@test.com" });
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });
    const p = await testPrisma.player.create({ data: { name: player.name, eventId: id, userId: player.id } });
    const res = await deletePlayer(deleteCtx({ id }, { playerId: p.id }));
    expect(res.status).toBe(200);
  });

  it("allows self-removal of protected player", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const id = await seedEvent();
    const p = await testPrisma.player.create({ data: { name: user.name, eventId: id, userId: user.id } });
    const res = await deletePlayer(deleteCtx({ id }, { playerId: p.id }));
    expect(res.status).toBe(200);
  });

  it("blocks removal of protected player by non-owner non-self", async () => {
    const playerUser = await seedUser();
    const other = await seedUser({ name: "Other", email: "other@test.com" });
    mockAuth(other.id);
    const id = await seedEvent();
    const p = await testPrisma.player.create({ data: { name: playerUser.name, eventId: id, userId: playerUser.id } });
    const res = await deletePlayer(deleteCtx({ id }, { playerId: p.id }));
    expect(res.status).toBe(403);
  });

  it("allows anyone to remove an anonymous player", async () => {
    mockAnonymous();
    const id = await seedEvent();
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });
    const res = await deletePlayer(deleteCtx({ id }, { playerId: p.id }));
    expect(res.status).toBe(200);
  });

  it("deletes EventFollow on self-removal", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const id = await seedEvent();
    const p = await testPrisma.player.create({ data: { name: user.name, eventId: id, userId: user.id } });
    await testPrisma.eventFollow.create({ data: { userId: user.id, eventId: id } });
    const res = await deletePlayer(deleteCtx({ id }, { playerId: p.id }));
    expect(res.status).toBe(200);
    const follow = await testPrisma.eventFollow.findUnique({
      where: { eventId_userId: { eventId: id, userId: user.id } },
    });
    expect(follow).toBeNull();
  });

  it("does not delete EventFollow when owner removes a player", async () => {
    const owner = await seedUser();
    const player = await seedUser({ name: "Player", email: "player@test.com" });
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });
    const p = await testPrisma.player.create({ data: { name: player.name, eventId: id, userId: player.id } });
    await testPrisma.eventFollow.create({ data: { userId: player.id, eventId: id } });
    const res = await deletePlayer(deleteCtx({ id }, { playerId: p.id }));
    expect(res.status).toBe(200);
    const follow = await testPrisma.eventFollow.findUnique({
      where: { eventId_userId: { eventId: id, userId: player.id } },
    });
    expect(follow).not.toBeNull();
  });
});

// ─── GET /api/me/games (authenticated) ──────────────────────────────────────

describe("GET /api/me/games (authenticated)", () => {
  it("returns owned, admin, and followed games", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    await seedEvent({ ownerId: user.id });
    const adminId = await seedEvent({ title: "Admin Game" });
    const followId = await seedEvent({ title: "Followed Game" });
    await testPrisma.eventAdmin.create({ data: { eventId: adminId, userId: user.id } });
    await testPrisma.eventFollow.create({ data: { userId: user.id, eventId: followId } });
    const res = await getMyGames(ctx({}));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.owned).toHaveLength(1);
    expect(body.admin).toHaveLength(1);
    expect(body.followed).toHaveLength(1);
  });

  it("deduplicates admin events that are also owned", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const id = await seedEvent({ ownerId: user.id });
    await testPrisma.eventAdmin.create({ data: { eventId: id, userId: user.id } });
    const res = await getMyGames(ctx({}));
    const body = await res.json();
    expect(body.owned).toHaveLength(1);
    expect(body.admin).toHaveLength(0);
  });

  it("deduplicates followed events that are also owned", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const id = await seedEvent({ ownerId: user.id });
    await testPrisma.eventFollow.create({ data: { userId: user.id, eventId: id } });
    const res = await getMyGames(ctx({}));
    const body = await res.json();
    expect(body.owned).toHaveLength(1);
    expect(body.followed).toHaveLength(0);
  });
});

// ─── GET /api/users/[id] (authenticated viewer) ─────────────────────────────

describe("GET /api/users/[id] (authenticated viewer)", () => {
  it("shows email on own profile", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const res = await getUserProfile(ctx({ id: user.id }));
    const body = await res.json();
    expect(body.isOwnProfile).toBe(true);
    expect(body.user.email).toBeTruthy();
  });

  it("shows private events where viewer is also a player", async () => {
    const profileUser = await seedUser();
    const viewer = await seedUser({ name: "Viewer", email: "viewer@test.com" });
    mockAuth(viewer.id);
    const id = await seedEvent({ ownerId: profileUser.id, isPublic: false });
    await testPrisma.player.create({ data: { name: viewer.name, eventId: id, userId: viewer.id } });
    const res = await getUserProfile(ctx({ id: profileUser.id }));
    const body = await res.json();
    expect(body.owned).toHaveLength(1);
  });

  it("hides private events where viewer is not a participant", async () => {
    const profileUser = await seedUser();
    const viewer = await seedUser({ name: "Viewer", email: "viewer@test.com" });
    mockAuth(viewer.id);
    await seedEvent({ ownerId: profileUser.id, isPublic: false });
    const res = await getUserProfile(ctx({ id: profileUser.id }));
    const body = await res.json();
    expect(body.owned).toHaveLength(0);
  });
});

// ─── PATCH /api/users/[id] (authenticated) ──────────────────────────────────

describe("PATCH /api/users/[id] (authenticated)", () => {
  it("updates own name", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const res = await patchUserProfile(patchCtx({ id: user.id }, { name: "New Name" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.user.name).toBe("New Name");
  });

  it("returns 400 for empty name", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const res = await patchUserProfile(patchCtx({ id: user.id }, { name: "  " }));
    expect(res.status).toBe(400);
  });

  it("returns 400 for non-string name", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const res = await patchUserProfile(patchCtx({ id: user.id }, { name: 123 }));
    expect(res.status).toBe(400);
  });

  it("returns 403 when trying to update another user", async () => {
    const user = await seedUser();
    const other = await seedUser({ name: "Other", email: "other@test.com" });
    mockAuth(user.id);
    const res = await patchUserProfile(patchCtx({ id: other.id }, { name: "Hacked" }));
    expect(res.status).toBe(403);
  });
});

// ─── POST /api/events/[id]/claim-player (authenticated) ─────────────────────

describe("POST /api/events/[id]/claim-player", () => {
  it("claims an anonymous player: renames to user name and links userId", async () => {
    const user = await seedUser({ name: "Test User" });
    mockAuth(user.id, user.name);
    const id = await seedEvent();
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });
    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.claimedPlayerId).toBe(p.id);
    // Verify: player is renamed and linked
    const player = await testPrisma.player.findUnique({ where: { id: p.id } });
    expect((player as any)?.userId).toBe(user.id);
    expect(player?.name).toBe("Test User");
  });

  it("returns 409 when user already has a linked player in the event", async () => {
    const user = await seedUser({ name: "Test User" });
    mockAuth(user.id, user.name);
    const id = await seedEvent();
    // User already has a linked player
    await testPrisma.player.create({ data: { name: "Test User", eventId: id, userId: user.id } as any });
    // Anonymous player to claim
    const anon = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });
    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: anon.id }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain("already have a linked player");
    // Verify: anon is still anonymous, both players still exist
    const anonPlayer = await testPrisma.player.findUnique({ where: { id: anon.id } });
    expect((anonPlayer as any)?.userId).toBeNull();
    const allPlayers = await testPrisma.player.findMany({ where: { eventId: id } });
    expect(allPlayers).toHaveLength(2);
  });

  it("returns 409 when target player is already linked", async () => {
    const user = await seedUser();
    const other = await seedUser({ name: "Other", email: "other@test.com" });
    mockAuth(user.id);
    const id = await seedEvent();
    const p = await testPrisma.player.create({ data: { name: other.name, eventId: id, userId: other.id } as any });
    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(409);
  });

  it("returns 401 for anonymous users", async () => {
    mockAnonymous();
    const id = await seedEvent();
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });
    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(401);
  });

  it("returns 404 for nonexistent event", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const res = await claimPlayerEndpoint(ctx({ id: "nonexistent" }, { playerId: "abc" }));
    expect(res.status).toBe(404);
  });

  it("returns 404 for nonexistent player", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const id = await seedEvent();
    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: "nonexistent" }));
    expect(res.status).toBe(404);
  });

  it("renames PlayerRating to user name when claiming", async () => {
    const user = await seedUser({ name: "Test User" });
    mockAuth(user.id, user.name);
    const id = await seedEvent();
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });
    await testPrisma.playerRating.create({ data: { eventId: id, name: "Anon", rating: 1200 } });
    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(200);
    // Old name rating should be gone
    const oldRating = await testPrisma.playerRating.findUnique({ where: { eventId_name: { eventId: id, name: "Anon" } } });
    expect(oldRating).toBeNull();
    // New name rating should exist with the ELO carried over
    const newRating = await testPrisma.playerRating.findUnique({ where: { eventId_name: { eventId: id, name: "Test User" } } });
    expect(newRating?.userId).toBe(user.id);
    expect(newRating?.rating).toBe(1200);
  });

  it("refuses to claim a snapshot-only settled identity on a locked event and leaves the frozen snapshot alone", async () => {
    const user = await seedUser({ name: "Test User" });
    mockAuth(user.id, user.name);
    const id = await seedEvent({ ownerId: user.id, accessPassword: hashPassword("secret") });
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });

    // No rating and no durable roll: only the frozen snapshot proves the result.
    const snapshot = JSON.stringify([
      { team: "Ninjas", players: [{ name: "Anon", order: 0 }, { name: "Alice", order: 1 }] },
      { team: "Gunas", players: [{ name: "Bob", order: 0 }, { name: "Charlie", order: 1 }] },
    ]);
    const h = await testPrisma.gameHistory.create({
      data: {
        eventId: id,
        dateTime: new Date(),
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        teamsSnapshot: snapshot,
        scoreOne: 3,
        scoreTwo: 1,
        eloProcessed: true,
      },
    });

    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(409);

    const updated = await testPrisma.gameHistory.findUnique({ where: { id: h.id } });
    expect(updated?.teamsSnapshot).toBe(snapshot);
    const player = await testPrisma.player.findUnique({ where: { id: p.id } });
    expect(player?.userId).toBeNull();
    expect(player?.name).toBe("Anon");
  });

  it("refuses a snapshot-only settled identity when the Game already exists with a durable roll of others", async () => {
    const user = await seedUser({ name: "Test User" });
    mockAuth(user.id, user.name);
    const id = await seedEvent({ ownerId: user.id, accessPassword: hashPassword("secret") });
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });

    const kickoff = new Date();
    const game = await testPrisma.game.create({
      data: { eventId: id, dateTime: kickoff, status: "played", scoreOne: 2, scoreTwo: 0 },
    });
    for (const [name, team] of [["Alice", "Ninjas"], ["Bob", "Gunas"]] as const) {
      const ep = await testPrisma.eventPlayer.create({ data: { eventId: id, name } });
      await testPrisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep.id, team, order: 0 },
      });
    }
    // Frozen lineup names Anon as drawn, but no durable row exists for Anon
    // on this pre-existing Game (the expand never seeds rows onto it), and
    // a friendly game left no rating: only the snapshot proves he played.
    const h = await testPrisma.gameHistory.create({
      data: {
        eventId: id, dateTime: kickoff, teamOneName: "Ninjas", teamTwoName: "Gunas",
        teamsSnapshot: JSON.stringify([
          { team: "Ninjas", players: [{ name: "Anon", order: 0 }, { name: "Alice", order: 1 }] },
          { team: "Gunas", players: [{ name: "Bob", order: 0 }] },
        ]),
        scoreOne: 2, scoreTwo: 0, eloProcessed: true,
      },
    });

    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(409);
    expect((await testPrisma.player.findUnique({ where: { id: p.id } }))?.userId).toBeNull();
    expect((await testPrisma.gameHistory.findUnique({ where: { id: h.id } }))?.teamsSnapshot).toContain("Anon");
  });

  it("refuses a snapshot-only claim when the frozen snapshot is a single team", async () => {
    const user = await seedUser({ name: "Test User" });
    mockAuth(user.id, user.name);
    const id = await seedEvent({ ownerId: user.id, accessPassword: hashPassword("secret") });
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });
    const kickoff = new Date();
    const game = await testPrisma.game.create({
      data: { eventId: id, dateTime: kickoff, status: "played", scoreOne: 2, scoreTwo: 0 },
    });
    for (const [name, team] of [["Alice", "Ninjas"], ["Bob", "Gunas"]] as const) {
      const ep = await testPrisma.eventPlayer.create({ data: { eventId: id, name } });
      await testPrisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ep.id, team, order: 0 } });
    }
    await testPrisma.gameHistory.create({
      data: {
        eventId: id, dateTime: kickoff, teamOneName: "Ninjas", teamTwoName: "Gunas",
        teamsSnapshot: JSON.stringify([{ team: "Ninjas", players: [{ name: "Anon", order: 0 }] }]),
        scoreOne: 2, scoreTwo: 0, eloProcessed: true,
      },
    });

    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(409);
    expect((await testPrisma.player.findUnique({ where: { id: p.id } }))?.userId).toBeNull();
  });

  it("refuses a snapshot-only claim when the second snapshot team is empty", async () => {
    const user = await seedUser({ name: "Test User" });
    mockAuth(user.id, user.name);
    const id = await seedEvent({ ownerId: user.id, accessPassword: hashPassword("secret") });
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });
    const kickoff = new Date();
    const game = await testPrisma.game.create({
      data: { eventId: id, dateTime: kickoff, status: "played", scoreOne: 2, scoreTwo: 0 },
    });
    const alice = await testPrisma.eventPlayer.create({ data: { eventId: id, name: "Alice" } });
    await testPrisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: alice.id, team: "Ninjas", order: 0 },
    });
    await testPrisma.gameHistory.create({
      data: {
        eventId: id, dateTime: kickoff, teamOneName: "Ninjas", teamTwoName: "Gunas",
        teamsSnapshot: JSON.stringify([
          { team: "Ninjas", players: [{ name: "Anon", order: 0 }] },
          { team: "Gunas", players: [] },
        ]),
        scoreOne: 2, scoreTwo: 0, eloProcessed: true,
      },
    });

    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(409);
    expect((await testPrisma.player.findUnique({ where: { id: p.id } }))?.userId).toBeNull();
  });

  it("refuses to claim an identity whose durable roll is settled, even with no rating row", async () => {
    const user = await seedUser({ name: "Test User" });
    mockAuth(user.id, user.name);
    const id = await seedEvent({ ownerId: user.id, accessPassword: hashPassword("secret") });
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });

    const game = await testPrisma.game.create({
      data: { eventId: id, dateTime: new Date(), status: "played", scoreOne: 2, scoreTwo: 0 },
    });
    const anon = await testPrisma.eventPlayer.create({ data: { eventId: id, name: "Anon" } });
    await testPrisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: anon.id, order: 0 },
    });

    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(409);
    expect((await testPrisma.eventPlayer.findUnique({ where: { id: anon.id } }))?.userId).toBeNull();
  });

  it("lets a locked-event claim proceed when the only settled-game row is a pending invite ghost", async () => {
    const user = await seedUser({ name: "Test User" });
    mockAuth(user.id, user.name);
    const id = await seedEvent({ ownerId: user.id, accessPassword: hashPassword("secret") });
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });

    const game = await testPrisma.game.create({
      data: { eventId: id, dateTime: new Date(), status: "played", scoreOne: 2, scoreTwo: 0 },
    });
    const anon = await testPrisma.eventPlayer.create({ data: { eventId: id, name: "Anon" } });
    // A pending invite ghost was never part of the roster or the draw, and
    // there is no rating row: this identity never played (gamesPlayed 0).
    await testPrisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: anon.id, order: 0, status: "pending" },
    });

    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(200);
    const player = await testPrisma.player.findUnique({ where: { id: p.id } });
    expect(player?.userId).toBe(user.id);
    expect(player?.name).toBe("Test User");
  });

  it("lets a locked-event claim proceed when the only settled-game row is archived", async () => {
    const user = await seedUser({ name: "Test User" });
    mockAuth(user.id, user.name);
    const id = await seedEvent({ ownerId: user.id, accessPassword: hashPassword("secret") });
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });

    const game = await testPrisma.game.create({
      data: { eventId: id, dateTime: new Date(), status: "played", scoreOne: 2, scoreTwo: 0 },
    });
    const anon = await testPrisma.eventPlayer.create({ data: { eventId: id, name: "Anon" } });
    // An archived row is off the roster (a pre-game removal): never played.
    await testPrisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: anon.id, order: 0, archivedAt: new Date() },
    });

    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(200);
    const player = await testPrisma.player.findUnique({ where: { id: p.id } });
    expect(player?.userId).toBe(user.id);
    expect(player?.name).toBe("Test User");
  });

  it("refuses a password-only claim when the only settled-game row is archived but drawn", async () => {
    const user = await seedUser({ name: "Test User" });
    mockAuth(user.id, user.name);
    const id = await seedEvent({ ownerId: user.id, accessPassword: hashPassword("secret") });
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });

    const game = await testPrisma.game.create({
      data: { eventId: id, dateTime: new Date(), status: "played", scoreOne: 2, scoreTwo: 0, isFriendly: true },
    });
    const anon = await testPrisma.eventPlayer.create({ data: { eventId: id, name: "Anon" } });
    // Drawn (team set) into a scored friendly game, then removed while the
    // game was current: archived with its team intact, and no rating row
    // (friendly games leave none). This identity DID play — event-level
    // access may not adopt it; only the per-player invite token may.
    await testPrisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: anon.id, order: 0, team: "Ninjas", archivedAt: new Date() },
    });

    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(409);
    expect((await testPrisma.player.findUnique({ where: { id: p.id } }))?.userId).toBeNull();
    expect((await testPrisma.eventPlayer.findUnique({ where: { id: anon.id } }))?.userId).toBeNull();
  });

  it("lets a locked-event claim proceed when the only settled-game row is an active bench row", async () => {
    const user = await seedUser({ name: "Test User" });
    mockAuth(user.id, user.name);
    const id = await seedEvent({ ownerId: user.id, accessPassword: hashPassword("secret") });
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });

    const game = await testPrisma.game.create({
      data: { eventId: id, dateTime: new Date(), status: "played", scoreOne: 2, scoreTwo: 0 },
    });
    const anon = await testPrisma.eventPlayer.create({ data: { eventId: id, name: "Anon" } });
    // Bench: on the roster but never drawn (team null while teammates were).
    await testPrisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: anon.id, order: 2, team: null },
    });
    for (const [name, team] of [["Alice", "Ninjas"], ["Bob", "Gunas"]] as const) {
      const ep = await testPrisma.eventPlayer.create({ data: { eventId: id, name } });
      await testPrisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep.id, order: team === "Ninjas" ? 0 : 1, team },
      });
    }
    // The frozen snapshot still lists the bench name as drawn; the claim's
    // expand must not promote the durable row, and the guard must not count
    // a teamless row whose teammates were drawn.
    await testPrisma.gameHistory.create({
      data: {
        eventId: id,
        dateTime: game.dateTime,
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        scoreOne: 2,
        scoreTwo: 0,
        teamsSnapshot: JSON.stringify([
          { team: "Ninjas", players: [{ name: "Alice", order: 0 }, { name: "Anon", order: 2 }] },
          { team: "Gunas", players: [{ name: "Bob", order: 1 }] },
        ]),
      },
    });

    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(200);
    const player = await testPrisma.player.findUnique({ where: { id: p.id } });
    expect(player?.userId).toBe(user.id);
    expect(player?.name).toBe("Test User");
  });

  it("refuses to move a settled PlayerRating for event-level access on a locked event", async () => {
    const user = await seedUser({ name: "Test User" });
    mockAuth(user.id, user.name);
    const id = await seedEvent({ ownerId: user.id, accessPassword: hashPassword("secret") });
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });

    // The rating that would exist from the processed game
    await testPrisma.playerRating.create({ data: { eventId: id, name: "Anon", rating: 1020, gamesPlayed: 1, wins: 1 } });
    await testPrisma.playerRating.create({ data: { eventId: id, name: "Bob", rating: 980, gamesPlayed: 1, losses: 1 } });

    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(409);

    const anonRating = await testPrisma.playerRating.findUnique({
      where: { eventId_name: { eventId: id, name: "Anon" } },
    });
    expect(anonRating?.userId).toBeNull();
    expect(anonRating?.rating).toBe(1020);
    const claimedRating = await testPrisma.playerRating.findUnique({
      where: { eventId_name: { eventId: id, name: "Test User" } },
    });
    expect(claimedRating).toBeNull();
  });

  it("rejects a stranger on a password-locked event, then allows the matching invite token", async () => {
    const owner = await seedUser({ name: "Owner" });
    const stranger = await seedUser({ name: "Stranger", email: "stranger-claim@test.com" });
    const id = await seedEvent({ ownerId: owner.id, accessPassword: hashPassword("secret") });
    const ep = await testPrisma.eventPlayer.create({ data: { eventId: id, name: "Anon" } });
    const game = await testPrisma.game.create({
      data: { eventId: id, dateTime: new Date(Date.now() + 86_400_000) },
    });
    const invite = await testPrisma.playerInvite.create({
      data: { gameId: game.id, eventPlayerId: ep.id, invitedByUserId: owner.id, token: "claim-invite-token" },
    });

    mockAuth(stranger.id, stranger.name);
    const denied = await claimPlayerEndpoint(ctx({ id }, { playerId: ep.id }));
    expect(denied.status).toBe(403);
    expect((await denied.json()).locked).toBe(true);
    expect((await testPrisma.eventPlayer.findUnique({ where: { id: ep.id } }))?.userId).toBeNull();

    const allowed = await claimPlayerEndpoint(ctx({ id }, { playerId: ep.id, inviteToken: invite.token }));
    expect(allowed.status).toBe(200);
    expect((await testPrisma.eventPlayer.findUnique({ where: { id: ep.id } }))?.userId).toBe(stranger.id);
  });

  it("ignores an invite token supplied only in the query string", async () => {
    const owner = await seedUser({ name: "Owner" });
    const stranger = await seedUser({ name: "Stranger", email: "stranger-query@test.com" });
    const id = await seedEvent({ ownerId: owner.id, accessPassword: hashPassword("secret") });
    const ep = await testPrisma.eventPlayer.create({ data: { eventId: id, name: "Anon" } });
    const game = await testPrisma.game.create({
      data: { eventId: id, dateTime: new Date(Date.now() + 86_400_000) },
    });
    const invite = await testPrisma.playerInvite.create({
      data: { gameId: game.id, eventPlayerId: ep.id, invitedByUserId: owner.id, token: "claim-query-token" },
    });

    mockAuth(stranger.id, stranger.name);
    const request = new Request(
      `http://localhost/api/events/${id}/claim-player?inviteToken=${invite.token}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ playerId: ep.id }),
      },
    );
    const res = await claimPlayerEndpoint({ request, params: { id } } as any);
    expect(res.status).toBe(403);
    expect((await testPrisma.eventPlayer.findUnique({ where: { id: ep.id } }))?.userId).toBeNull();
  });

  it("treats a scoreless occurrence as unplayed and does not rewrite the frozen snapshot", async () => {
    const user = await seedUser({ name: "Test User" });
    mockAuth(user.id, user.name);
    const id = await seedEvent({ ownerId: user.id, accessPassword: hashPassword("secret") });
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });
    const snapshot = JSON.stringify([
      { team: "Ninjas", players: [{ name: "Anon", order: 0 }] },
      { team: "Gunas", players: [{ name: "Bob", order: 0 }] },
    ]);
    const h = await testPrisma.gameHistory.create({
      data: {
        eventId: id,
        dateTime: new Date(),
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        teamsSnapshot: snapshot,
        scoreOne: null,
        scoreTwo: null,
        eloProcessed: false,
      },
    });

    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(200);

    const updated = await testPrisma.gameHistory.findUnique({ where: { id: h.id } });
    expect(updated?.teamsSnapshot).toBe(snapshot);
  });

  it("lets the matching invite token claim a settled row and inherit its history", async () => {
    const owner = await seedUser({ name: "Owner" });
    const guest = await seedUser({ name: "Guest", email: "guest-claim@test.com" });
    const id = await seedEvent({ ownerId: owner.id, accessPassword: hashPassword("secret") });
    const ep = await testPrisma.eventPlayer.create({ data: { eventId: id, name: "Anon" } });
    const game = await testPrisma.game.create({
      data: { eventId: id, dateTime: new Date(Date.now() + 86_400_000) },
    });
    const invite = await testPrisma.playerInvite.create({
      data: { gameId: game.id, eventPlayerId: ep.id, invitedByUserId: owner.id, token: "claim-settled-token" },
    });
    const snapshot = JSON.stringify([
      { team: "Ninjas", players: [{ name: "Anon", order: 0 }] },
      { team: "Gunas", players: [{ name: "Bob", order: 0 }] },
    ]);
    const h = await testPrisma.gameHistory.create({
      data: {
        eventId: id,
        dateTime: new Date(),
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        teamsSnapshot: snapshot,
        scoreOne: 2,
        scoreTwo: 1,
        eloProcessed: true,
      },
    });
    await testPrisma.playerRating.create({
      data: { eventId: id, name: "Anon", rating: 1040, gamesPlayed: 1, wins: 1 },
    });

    mockAuth(guest.id, guest.name);
    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: ep.id, inviteToken: invite.token }));
    expect(res.status).toBe(200);

    const updated = await testPrisma.gameHistory.findUnique({ where: { id: h.id } });
    expect(updated?.teamsSnapshot).toBe(snapshot);
    const rating = await testPrisma.playerRating.findUnique({
      where: { eventId_name: { eventId: id, name: "Guest" } },
    });
    expect(rating?.userId).toBe(guest.id);
    expect(rating?.gamesPlayed).toBe(1);
  });

  it("lets an unlocked event's self-service claim inherit a settled row", async () => {
    const user = await seedUser({ name: "Test User" });
    mockAuth(user.id, user.name);
    const id = await seedEvent();
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });
    const snapshot = JSON.stringify([
      { team: "Ninjas", players: [{ name: "Anon", order: 0 }] },
      { team: "Gunas", players: [{ name: "Bob", order: 0 }] },
    ]);
    const h = await testPrisma.gameHistory.create({
      data: {
        eventId: id,
        dateTime: new Date(),
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        teamsSnapshot: snapshot,
        scoreOne: 3,
        scoreTwo: 1,
        eloProcessed: true,
      },
    });
    await testPrisma.playerRating.create({
      data: { eventId: id, name: "Anon", rating: 1020, gamesPlayed: 1, wins: 1 },
    });

    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(200);

    const updated = await testPrisma.gameHistory.findUnique({ where: { id: h.id } });
    expect(updated?.teamsSnapshot).toBe(snapshot);
    const rating = await testPrisma.playerRating.findUnique({
      where: { eventId_name: { eventId: id, name: "Test User" } },
    });
    expect(rating?.userId).toBe(user.id);
    expect(rating?.gamesPlayed).toBe(1);
    const anonRating = await testPrisma.playerRating.findUnique({
      where: { eventId_name: { eventId: id, name: "Anon" } },
    });
    expect(anonRating).toBeNull();
  });

  it("does not let an EventInvite holder claim another player on a locked event", async () => {
    const owner = await seedUser({ name: "Owner" });
    const invitee = await seedUser({ name: "Invitee", email: "invitee-claim@test.com" });
    const id = await seedEvent({ ownerId: owner.id, accessPassword: hashPassword("secret") });
    await testPrisma.eventInvite.create({ data: { eventId: id, userId: invitee.id } });
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });

    mockAuth(invitee.id, invitee.name);
    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(403);
  });

  it("refuses to claim an archived player", async () => {
    const user = await seedUser({ name: "Claimer" });
    mockAuth(user.id, user.name);
    const id = await seedEvent();
    const p = await testPrisma.player.create({
      data: { name: "Gone", eventId: id, archivedAt: new Date() },
    });
    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(409);
    const after = await testPrisma.player.findUnique({ where: { id: p.id } });
    expect(after?.userId).toBeNull();
    expect(after?.name).toBe("Gone");
  });

  it("creates EventFollow when claiming a player", async () => {
    const user = await seedUser({ name: "Claimer" });
    mockAuth(user.id, user.name);
    const id = await seedEvent();
    const p = await testPrisma.player.create({ data: { name: "Anon", eventId: id } });
    const res = await claimPlayerEndpoint(ctx({ id }, { playerId: p.id }));
    expect(res.status).toBe(200);
    const follow = await testPrisma.eventFollow.findUnique({
      where: { eventId_userId: { eventId: id, userId: user.id } },
    });
    expect(follow).not.toBeNull();
  });
});

// ─── PUT /api/events/[id]/reorder-players ───────────────────────────────────

function putCtx(params: Record<string, string>, body: unknown) {
  const request = new Request("http://localhost/api/test", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { request, params } as any;
}

describe("PUT /api/events/[id]/reorder-players", () => {
  it("returns 403 on ownerless PUBLIC events (unlisted ones are openly manageable)", async () => {
    mockAnonymous();
    const id = await seedEvent({ isPublic: true }); // no owner, discoverable
    const p1 = await testPrisma.player.create({ data: { name: "Alice", eventId: id, order: 0 } });
    const p2 = await testPrisma.player.create({ data: { name: "Bob", eventId: id, order: 1 } });
    const p3 = await testPrisma.player.create({ data: { name: "Charlie", eventId: id, order: 2 } });
    const res = await reorderPlayers(putCtx({ id }, { playerIds: [p3.id, p2.id, p1.id] }));
    expect(res.status).toBe(403);
  });

  it("allows owner to reorder on owned events", async () => {
    const owner = await seedUser();
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });
    const p1 = await testPrisma.player.create({ data: { name: "Alice", eventId: id, order: 0 } });
    const p2 = await testPrisma.player.create({ data: { name: "Bob", eventId: id, order: 1 } });
    const res = await reorderPlayers(putCtx({ id }, { playerIds: [p2.id, p1.id] }));
    expect(res.status).toBe(200);
    const players = await testPrisma.player.findMany({ where: { eventId: id }, orderBy: { order: "asc" } });
    expect(players.map((p) => p.name)).toEqual(["Bob", "Alice"]);
  });

  it("returns 403 when non-owner tries to reorder on owned event", async () => {
    const owner = await seedUser();
    const other = await seedUser({ name: "Other", email: "other@test.com" });
    mockAuth(other.id);
    const id = await seedEvent({ ownerId: owner.id });
    const p1 = await testPrisma.player.create({ data: { name: "Alice", eventId: id, order: 0 } });
    const p2 = await testPrisma.player.create({ data: { name: "Bob", eventId: id, order: 1 } });
    const res = await reorderPlayers(putCtx({ id }, { playerIds: [p2.id, p1.id] }));
    expect(res.status).toBe(403);
  });

  it("returns 400 when playerIds don't match current players", async () => {
    const owner = await seedUser();
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });
    await testPrisma.player.create({ data: { name: "Alice", eventId: id, order: 0 } });
    const res = await reorderPlayers(putCtx({ id }, { playerIds: ["fake-id"] }));
    expect(res.status).toBe(400);
  });

  it("returns 404 for nonexistent event", async () => {
    mockAnonymous();
    const res = await reorderPlayers(putCtx({ id: "nonexistent" }, { playerIds: [] }));
    expect(res.status).toBe(404);
  });
});

// ─── POST /api/events/[id]/undo-remove ──────────────────────────────────────

describe("POST /api/events/[id]/undo-remove", () => {
  it("restores a removed player at their original position", async () => {
    mockAnonymous();
    const id = await seedEvent();
    await testPrisma.player.create({ data: { name: "Alice", eventId: id, order: 0 } });
    await testPrisma.player.create({ data: { name: "Bob", eventId: id, order: 1 } });
    await testPrisma.player.create({ data: { name: "Charlie", eventId: id, order: 2 } });
    // Simulate removing Bob (order 1) and then undoing
    await testPrisma.player.deleteMany({ where: { eventId: id, name: "Bob" } });
    // Re-index: Alice=0, Charlie=1
    await testPrisma.player.updateMany({ where: { eventId: id, name: "Charlie" }, data: { order: 1 } });

    const res = await undoRemove(ctx({ id }, { name: "Bob", order: 1, userId: null, removedAt: Date.now() }));
    expect(res.status).toBe(200);
    const players = await testPrisma.player.findMany({ where: { eventId: id }, orderBy: { order: "asc" } });
    expect(players.map((p) => p.name)).toEqual(["Alice", "Bob", "Charlie"]);
  });

  it("undoes a real soft-archiving removal by reviving the archived Player row", async () => {
    mockAnonymous();
    const id = await seedEvent();
    await testPrisma.player.create({ data: { name: "Alice", eventId: id, order: 0 } });
    const bob = await testPrisma.player.create({ data: { name: "Bob", eventId: id, order: 1 } });
    await testPrisma.player.create({ data: { name: "Charlie", eventId: id, order: 2 } });

    // The real removal path soft-archives the Player row — it does not delete it.
    const del = await deletePlayer(deleteCtx({ id }, { playerId: bob.id }));
    expect(del.status).toBe(200);
    const { undo } = await del.json();
    expect(await testPrisma.player.count({ where: { eventId: id, name: "Bob", archivedAt: null } })).toBe(0);

    const res = await undoRemove(ctx({ id }, undo));
    expect(res.status).toBe(200);

    const players = await testPrisma.player.findMany({ where: { eventId: id }, orderBy: { order: "asc" } });
    expect(players.map((p) => p.name)).toEqual(["Alice", "Bob", "Charlie"]);
    const rev = await testPrisma.player.findFirst({ where: { eventId: id, name: "Bob" } });
    expect(rev?.id).toBe(bob.id);
    expect(rev?.archivedAt).toBeNull();
  });

  it("resets RSVP to yes when restoring a player into the current game", async () => {
    mockAnonymous();
    const id = await seedEvent();
    const game = await testPrisma.game.create({
      data: { eventId: id, dateTime: new Date(Date.now() + 86400_000) },
    });
    await testPrisma.event.update({ where: { id }, data: { currentGameId: game.id } });
    const ep = await testPrisma.eventPlayer.create({ data: { eventId: id, name: "Bob" } });
    await testPrisma.rsvp.create({
      data: { eventPlayerId: ep.id, gameId: game.id, status: "no", respondedAt: new Date() },
    });
    const res = await undoRemove(ctx({ id }, { name: "Bob", order: 0, userId: null, removedAt: Date.now() }));
    expect(res.status).toBe(200);
    const rsvp = await testPrisma.rsvp.findFirst({ where: { eventPlayerId: ep.id, gameId: game.id } });
    expect(rsvp?.status).toBe("yes");
  });

  it("returns 410 when undo window has expired", async () => {
    mockAnonymous();
    const id = await seedEvent();
    const res = await undoRemove(ctx({ id }, { name: "Bob", order: 0, userId: null, removedAt: Date.now() - 120_000 }));
    expect(res.status).toBe(410);
  });

  it("returns 409 when player name already exists", async () => {
    mockAnonymous();
    const id = await seedEvent();
    await testPrisma.player.create({ data: { name: "Alice", eventId: id, order: 0 } });
    const res = await undoRemove(ctx({ id }, { name: "Alice", order: 0, userId: null, removedAt: Date.now() }));
    expect(res.status).toBe(409);
  });

  it("returns 404 for nonexistent event", async () => {
    mockAnonymous();
    const res = await undoRemove(ctx({ id: "nonexistent" }, { name: "Bob", order: 0, userId: null, removedAt: Date.now() }));
    expect(res.status).toBe(404);
  });

  it("returns 400 for invalid undo data", async () => {
    mockAnonymous();
    const id = await seedEvent();
    const res = await undoRemove(ctx({ id }, { name: "", order: "bad" }));
    expect(res.status).toBe(400);
  });
});

// ─── PATCH /api/events/[id]/history/[historyId] (authenticated) ──────────────

describe("PATCH /api/events/[id]/history/[historyId]", () => {
  it("returns 401 when not authenticated", async () => {
    mockAnonymous();
    const id = await seedEvent();
    const history = await seedHistory(id);
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { scoreOne: 3, scoreTwo: 1 }));
    expect(res.status).toBe(401);
  });

  it("updates a history entry when authenticated", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const id = await seedEvent();
    const history = await seedHistory(id);
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { scoreOne: 3, scoreTwo: 1 }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scoreOne).toBe(3);
    expect(body.scoreTwo).toBe(1);
  });

  it("rejects malformed scalar scores", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const id = await seedEvent({ ownerId: user.id });
    const history = await seedHistory(id);
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { scoreOne: "3x", scoreTwo: 1 }));
    expect(res.status).toBe(400);
  });

  it("derives a structured tennis score from a completed tiebreak", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const id = await seedEvent({ ownerId: user.id, sport: "tennis" });
    const history = await seedHistory(id);
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, {
      scoreSets: [{ teamOne: 6, teamTwo: 6, tiebreakTeamOne: 7, tiebreakTeamTwo: 5 }],
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scoreOne).toBe(1);
    expect(body.scoreTwo).toBe(0);
  });

  it("clears structured scores when both scalar scores replace them", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const id = await seedEvent({ ownerId: user.id, sport: "tennis" });
    const history = await seedHistory(id, {
      scoreOne: 1,
      scoreTwo: 0,
      scoreSets: JSON.stringify([{ teamOne: 6, teamTwo: 4 }]),
    });
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { scoreOne: 2, scoreTwo: 1 }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scoreOne).toBe(2);
    expect(body.scoreTwo).toBe(1);
    expect(body.scoreSets).toBeNull();
  });

  it("returns 404 for unknown event", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const res = await patchHistory(patchCtx({ id: "nonexistent", historyId: "x" }, { scoreOne: 1 }));
    expect(res.status).toBe(404);
  });

  it("returns 404 for unknown history entry", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const id = await seedEvent();
    const res = await patchHistory(patchCtx({ id, historyId: "nonexistent" }, { scoreOne: 1 }));
    expect(res.status).toBe(404);
  });

  it("returns 403 for an authenticated non-owner non-participant on an old entry", async () => {
    const owner = await seedUser();
    const user = await seedUser();
    mockAuth(user.id);
    const id = await seedEvent({ ownerId: owner.id });
    // Old entry — no edit window exists anymore (issue #691), so gating is purely role-based.
    const history = await seedHistory(id, { dateTime: new Date("2000-01-01T00:00:00.000Z") });
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { scoreOne: 3 }));
    expect(res.status).toBe(403);
  });

  it("allows a participant to edit a very old entry (no edit window)", async () => {
    const owner = await seedUser();
    const participant = await seedUser({ name: "Alice" });
    mockAuth(participant.id, "Alice");
    const id = await seedEvent({ ownerId: owner.id });
    await testPrisma.eventPlayer.create({ data: { eventId: id, name: "Alice", userId: participant.id } });
    const teams = [
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ];
    const history = await seedHistory(id, {
      dateTime: new Date("2020-01-01T00:00:00.000Z"),
      teamsSnapshot: JSON.stringify(teams),
    });
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { scoreOne: 2, scoreTwo: 1 }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scoreOne).toBe(2);
  });

  it("triggers ELO processing when scores are set", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const id = await seedEvent();
    const teams = [
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ];
    const history = await seedHistory(id, { teamsSnapshot: JSON.stringify(teams) });
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { scoreOne: 2, scoreTwo: 1 }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.eloUpdates).toBeTruthy();
    expect(body.eloUpdates.length).toBe(2);
    const updated = await testPrisma.gameHistory.findUnique({ where: { id: history.id } });
    expect(updated?.eloProcessed).toBe(true);
  });

  it("returns 403 when event has owner and request is not from owner or participant", async () => {
    const owner = await seedUser();
    const other = await seedUser({ name: "Outsider" });
    mockAuth(other.id, "Outsider");
    const id = await seedEvent({ ownerId: owner.id });
    const teams = [
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ];
    const history = await seedHistory(id, { teamsSnapshot: JSON.stringify(teams) });
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { scoreOne: 1 }));
    expect(res.status).toBe(403);
  });

  it("allows a participant to edit even if not owner", async () => {
    const owner = await seedUser();
    const participant = await seedUser({ name: "Alice" });
    mockAuth(participant.id, "Alice");
    const id = await seedEvent({ ownerId: owner.id });
    await testPrisma.eventPlayer.create({ data: { eventId: id, name: "Alice", userId: participant.id } });
    const teams = [
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ];
    const history = await seedHistory(id, { teamsSnapshot: JSON.stringify(teams) });
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { scoreOne: 2, scoreTwo: 1 }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scoreOne).toBe(2);
  });

  it("rejects a claimed player whose name doesn't match the teamsSnapshot (issue #658)", async () => {
    const owner = await seedUser();
    const claimedUser = await seedUser({ name: "Different Name" });
    mockAuth(claimedUser.id, "Different Name");
    const id = await seedEvent({ ownerId: owner.id });
    // The account holds a spot in a later game under a name that is not on the settled game.
    await testPrisma.player.create({
      data: { name: "Zed", order: 0, eventId: id, userId: claimedUser.id },
    });
    const teams = [
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ];
    const history = await seedHistory(id, { teamsSnapshot: JSON.stringify(teams) });
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { scoreOne: 3, scoreTwo: 1 }));
    expect(res.status).toBe(403);
  });

  it("allows a player whose account is linked to the name on the settled game's teams", async () => {
    // The ledger knows them as "Alice"; the account is "Different Name". The post-game status reads
    // the same link, so the score task it offers must be one this endpoint accepts.
    const owner = await seedUser();
    const claimedUser = await seedUser({ name: "Different Name" });
    mockAuth(claimedUser.id, "Different Name");
    const id = await seedEvent({ ownerId: owner.id });
    await testPrisma.player.create({
      data: { name: "Alice", order: 0, eventId: id, userId: claimedUser.id },
    });
    const teams = [
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ];
    const history = await seedHistory(id, { teamsSnapshot: JSON.stringify(teams) });
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { scoreOne: 3, scoreTwo: 1 }));
    expect(res.status).toBe(200);
  });

  it("allows participant to edit teams", async () => {
    const owner = await seedUser();
    const participant = await seedUser({ name: "Alice" });
    mockAuth(participant.id, "Alice");
    const id = await seedEvent({ ownerId: owner.id });
    await testPrisma.eventPlayer.create({ data: { eventId: id, name: "Alice", userId: participant.id } });
    const teams = [
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ];
    const history = await seedHistory(id, { teamsSnapshot: JSON.stringify(teams) });
    const newTeams = [
      { team: "A", players: [{ name: "Alice", order: 0 }, { name: "Charlie", order: 1 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ];
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { teamsSnapshot: newTeams }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.teamsSnapshot).toBeDefined();
  });

  it("allows participant to edit payments (settled-game wrap-up)", async () => {
    const owner = await seedUser();
    const participant = await seedUser({ name: "Alice" });
    mockAuth(participant.id, "Alice");
    const id = await seedEvent({ ownerId: owner.id });
    await testPrisma.eventPlayer.create({ data: { eventId: id, name: "Alice", userId: participant.id } });
    const teams = [
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ];
    const history = await seedHistory(id, { teamsSnapshot: JSON.stringify(teams) });
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, {
      paymentsSnapshot: [{ playerName: "Alice", amount: 10, status: "paid" }],
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.paymentsSnapshot).toBeDefined();
  });

  it("allows participant on the payment roll (no teams snapshot) to edit score", async () => {
    const owner = await seedUser();
    const participant = await seedUser({ name: "Luis Lopes" });
    mockAuth(participant.id, "Luis Lopes");
    const id = await seedEvent({ ownerId: owner.id });
    // Only a payment roll exists — no teams were ever assigned. This mirrors the
    // reported bug: the banner shows the player via the payment roll, but score
    // editing was gated to teamsSnapshot-only participants.
    const history = await seedHistory(id, {
      teamsSnapshot: null,
      paymentsSnapshot: JSON.stringify([{ playerName: "Luis Lopes", amount: 10, status: "pending" }]),
    });
    // Durable roll: occurrence Game + GamePayment (ADR 0016) — snapshot alone
    // is residue and no longer grants participation.
    const game = await testPrisma.game.create({
      data: { eventId: id, dateTime: history.dateTime, status: "played", createdAt: new Date(history.createdAt.getTime() - 1000) },
    });
    const ep = await testPrisma.eventPlayer.create({ data: { eventId: id, name: "Luis Lopes", userId: participant.id } });
    await testPrisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: ep.id, playerName: "Luis Lopes", amount: 10, status: "pending" },
    });
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { scoreOne: 3, scoreTwo: 1 }));
    expect(res.status).toBe(200);
  });

  it("returns 403 when a non-participant tries to edit payments", async () => {
    const owner = await seedUser();
    const outsider = await seedUser({ name: "Charlie" });
    mockAuth(outsider.id, "Charlie");
    const id = await seedEvent({ ownerId: owner.id });
    const teams = [
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ];
    const history = await seedHistory(id, { teamsSnapshot: JSON.stringify(teams) });
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, {
      paymentsSnapshot: [{ playerName: "Alice", amount: 10, status: "paid" }],
    }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toContain("owner or a participant");
  });

  it("allows owner to edit teams", async () => {
    const owner = await seedUser();
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });
    const teams = [
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ];
    const history = await seedHistory(id, { teamsSnapshot: JSON.stringify(teams) });
    const newTeams = [
      { team: "A", players: [{ name: "Alice", order: 0 }, { name: "Charlie", order: 1 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ];
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { teamsSnapshot: newTeams }));
    expect(res.status).toBe(200);
    const body = await res.json();
    const parsed = JSON.parse(body.teamsSnapshot);
    expect(parsed[0].players).toHaveLength(2);
  });

  it("auto-updates payments when teams change", async () => {
    const owner = await seedUser();
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });

    // Set up cost with 2 players
    const eventCost = await testPrisma.eventCost.create({
      data: { eventId: id, totalAmount: 40, currency: "EUR" },
    });
    await testPrisma.playerPayment.createMany({
      data: [
        { eventCostId: eventCost.id, playerName: "Alice", amount: 20, status: "paid" },
        { eventCostId: eventCost.id, playerName: "Bob", amount: 20, status: "pending" },
      ],
    });

    const teams = [
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ];
    const history = await seedHistory(id, { teamsSnapshot: JSON.stringify(teams) });

    // Update teams: add Charlie, remove Bob
    const newTeams = [
      { team: "A", players: [{ name: "Alice", order: 0 }, { name: "Charlie", order: 1 }] },
      { team: "B", players: [{ name: "Diana", order: 0 }] },
    ];
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { teamsSnapshot: newTeams }));
    expect(res.status).toBe(200);

    // Verify payments were updated
    const payments = await testPrisma.playerPayment.findMany({
      where: { eventCostId: eventCost.id },
      orderBy: { playerName: "asc" },
    });

    // Should have 3 players now (Alice, Charlie, Diana) — Bob removed
    expect(payments).toHaveLength(3);
    const names = payments.map((p) => p.playerName);
    expect(names).toContain("Alice");
    expect(names).toContain("Charlie");
    expect(names).toContain("Diana");
    expect(names).not.toContain("Bob");

    // Each should have equal share: 40 / maxPlayers(10) = 4
    const expectedShare = 4;
    // Alice's existing "paid" status should be preserved
    const alice = payments.find((p) => p.playerName === "Alice")!;
    expect(alice.status).toBe("paid");
    // Amount updated to new share
    expect(Math.abs(alice.amount - expectedShare)).toBeLessThan(0.02);
  });

  it("handles status change to cancelled", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const id = await seedEvent();
    const history = await seedHistory(id);
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { status: "cancelled" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("cancelled");
  });

  it("updates paymentsSnapshot", async () => {
    const owner = await seedUser();
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });
    const history = await seedHistory(id);
    const payments = [
      { playerName: "Alice", amount: 10, status: "paid", method: "revolut" },
      { playerName: "Bob", amount: 10, status: "pending", method: null },
    ];
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { paymentsSnapshot: payments }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.paymentsSnapshot).toBeTruthy();
    const parsed = JSON.parse(body.paymentsSnapshot);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].playerName).toBe("Alice");
    expect(parsed[0].status).toBe("paid");
    expect(parsed[1].status).toBe("pending");
  });

  it("clears paymentsSnapshot when set to null", async () => {
    const owner = await seedUser();
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });
    const payments = JSON.stringify([{ playerName: "Alice", amount: 10, status: "paid", method: null }]);
    const history = await seedHistory(id, { paymentsSnapshot: payments });
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { paymentsSnapshot: null }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.paymentsSnapshot).toBeNull();
  });

  it("PATCH responses no longer expose editable or editableUntil", async () => {
    const owner = await seedUser();
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });
    const history = await seedHistory(id);
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { scoreOne: 1, scoreTwo: 1 }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.editable).toBeUndefined();
    expect(body.editableUntil).toBeUndefined();
  });

  it("owner can still edit payments on an old entry (no lock mechanism)", async () => {
    const owner = await seedUser();
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });
    const history = await seedHistory(id, { dateTime: new Date("1970-01-01T00:00:00.000Z") });
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, {
      paymentsSnapshot: [{ playerName: "Alice", amount: 10, status: "paid" }],
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.paymentsSnapshot).toBeDefined();
  });

  it("updates teamsSnapshot", async () => {
    const owner = await seedUser();
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });
    const history = await seedHistory(id);
    const newTeams = [
      { team: "Red", players: [{ name: "Alice", order: 0 }, { name: "Charlie", order: 1 }] },
      { team: "Blue", players: [{ name: "Bob", order: 0 }] },
    ];
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { teamsSnapshot: newTeams }));
    expect(res.status).toBe(200);
    const body = await res.json();
    const parsed = JSON.parse(body.teamsSnapshot);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].team).toBe("Red");
    expect(parsed[0].players).toHaveLength(2);
  });

  it("recalculates ratings when teams are updated on an already-processed game", async () => {
    const owner = await seedUser();
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });

    // Create players with initial ratings
    await testPrisma.playerRating.create({
      data: { eventId: id, name: "Alice", rating: 1000, gamesPlayed: 0 },
    });
    await testPrisma.playerRating.create({
      data: { eventId: id, name: "Bob", rating: 1000, gamesPlayed: 0 },
    });
    await testPrisma.playerRating.create({
      data: { eventId: id, name: "Charlie", rating: 1000, gamesPlayed: 0 },
    });

    const originalTeams = [
      { team: "T1", players: [{ name: "Alice", order: 0 }] },
      { team: "T2", players: [{ name: "Bob", order: 0 }] },
    ];

    // Create a game that has already been ELO-processed
    const history = await seedHistory(id, {
      scoreOne: 3,
      scoreTwo: 1,
      teamsSnapshot: JSON.stringify(originalTeams),
      eloProcessed: true,
    });

    // Process ELO for the original game so ratings reflect Alice vs Bob.
    // processGame is idempotent on eloProcessed games, so clear the flag first.
    await testPrisma.gameHistory.update({ where: { id: history.id }, data: { eloProcessed: false } });
    const { processGame } = await import("~/lib/elo.server");
    await processGame(id, history.id, originalTeams, 3, 1);

    // Capture ratings after initial processing
    const aliceBefore = await testPrisma.playerRating.findUnique({
      where: { eventId_name: { eventId: id, name: "Alice" } },
    });
    const charlieBefore = await testPrisma.playerRating.findUnique({
      where: { eventId_name: { eventId: id, name: "Charlie" } },
    });
    expect(aliceBefore!.gamesPlayed).toBeGreaterThan(0);
    // Charlie hasn't played yet
    expect(charlieBefore!.gamesPlayed).toBe(0);

    // Now update teams: swap Bob for Charlie
    const newTeams = [
      { team: "T1", players: [{ name: "Alice", order: 0 }] },
      { team: "T2", players: [{ name: "Charlie", order: 0 }] },
    ];
    const res = await patchHistory(patchCtx({ id, historyId: history.id }, { teamsSnapshot: newTeams }));
    expect(res.status).toBe(200);

    // After updating teams on a processed game, ratings should be recalculated
    // Charlie should now have games played (he replaced Bob)
    const charlieAfter = await testPrisma.playerRating.findUnique({
      where: { eventId_name: { eventId: id, name: "Charlie" } },
    });
    expect(charlieAfter!.gamesPlayed).toBeGreaterThan(0);

    // Bob should no longer have a rating record (recalculation wiped it since
    // he's not in any game's teams anymore)
    const bobAfter = await testPrisma.playerRating.findUnique({
      where: { eventId_name: { eventId: id, name: "Bob" } },
    });
    expect(bobAfter).toBeNull();
  });
});

// ─── PUT /api/events/[id]/duration (auth check #249) ────────────────────────

import { PUT as updateDuration } from "~/pages/api/events/[id]/duration";

describe("PUT /api/events/[id]/duration", () => {
  it("allows owner to update duration", async () => {
    const owner = await seedUser();
    mockAuth(owner.id);
    const id = await seedEvent({ ownerId: owner.id });
    const res = await updateDuration(ctx({ id }, { durationMinutes: 90 }, "PUT"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.durationMinutes).toBe(90);
  });

  it("returns 403 when non-owner tries to update duration on owned event", async () => {
    const owner = await seedUser();
    const other = await seedUser({ name: "Other" });
    mockAuth(other.id, "Other");
    const id = await seedEvent({ ownerId: owner.id });
    const res = await updateDuration(ctx({ id }, { durationMinutes: 90 }, "PUT"));
    expect(res.status).toBe(403);
  });

  it("allows anyone to update duration on ownerless event", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const id = await seedEvent();
    const res = await updateDuration(ctx({ id }, { durationMinutes: 45 }, "PUT"));
    expect(res.status).toBe(200);
  });
});

// ─── PUT /api/events/[id]/split-costs (#192) ────────────────────────────────

import { PUT as updateSplitCosts } from "~/pages/api/events/[id]/split-costs";

function putCtx2(params: Record<string, string>, body: unknown) {
  return ctx(params, body, "PUT");
}

describe("PUT /api/events/[id]/split-costs", () => {
  it("returns 404 for unknown event", async () => {
    const res = await updateSplitCosts(putCtx2({ id: "nonexistent" }, { splitCostsEnabled: false }));
    expect(res.status).toBe(404);
  });

  it("returns 403 when event has owner and request is not from owner", async () => {
    const user = await seedUser();
    const id = await seedEvent({ ownerId: user.id });
    mockAnonymous();
    const res = await updateSplitCosts(putCtx2({ id }, { splitCostsEnabled: false }));
    expect(res.status).toBe(403);
  });

  it("allows owner to disable split costs", async () => {
    const user = await seedUser();
    const id = await seedEvent({ ownerId: user.id });
    mockAuth(user.id);
    const res = await updateSplitCosts(putCtx2({ id }, { splitCostsEnabled: false }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.splitCostsEnabled).toBe(false);
    // Verify in DB
    const event = await testPrisma.event.findUnique({ where: { id } });
    expect(event!.splitCostsEnabled).toBe(false);
  });

  it("allows owner to re-enable split costs", async () => {
    const user = await seedUser();
    const id = await seedEvent({ ownerId: user.id, splitCostsEnabled: false });
    mockAuth(user.id);
    const res = await updateSplitCosts(putCtx2({ id }, { splitCostsEnabled: true }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.splitCostsEnabled).toBe(true);
  });

  it("allows ownerless event to toggle split costs", async () => {
    const id = await seedEvent();
    mockAnonymous();
    const res = await updateSplitCosts(putCtx2({ id }, { splitCostsEnabled: false }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.splitCostsEnabled).toBe(false);
  });
});

// ─── GET /api/me/games — archived games (#193) ─────────────────────────────

describe("GET /api/me/games — archived games", () => {
  it("separates active and archived owned games", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    await seedEvent({ ownerId: user.id, title: "Active Game" });
    await seedEvent({ ownerId: user.id, title: "Archived Game", archivedAt: new Date() });
    const res = await getMyGames(ctx({}));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.owned).toHaveLength(1);
    expect(body.owned[0].title).toBe("Active Game");
    expect(body.archivedOwned).toHaveLength(1);
    expect(body.archivedOwned[0].title).toBe("Archived Game");
    expect(body.archivedOwned[0].archivedAt).toBeTruthy();
  });

  it("separates active and archived followed games", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const activeId = await seedEvent({ title: "Active Followed" });
    const archivedId = await seedEvent({ title: "Archived Followed", archivedAt: new Date() });
    await testPrisma.eventFollow.create({ data: { userId: user.id, eventId: activeId } });
    await testPrisma.eventFollow.create({ data: { userId: user.id, eventId: archivedId } });
    const res = await getMyGames(ctx({}));
    const body = await res.json();
    expect(body.followed).toHaveLength(1);
    expect(body.followed[0].title).toBe("Active Followed");
    expect(body).not.toHaveProperty("archivedJoined");
    expect(body).not.toHaveProperty("archivedFollowed");
  });

  it("returns empty archived arrays when no archived games exist", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    await seedEvent({ ownerId: user.id });
    const res = await getMyGames(ctx({}));
    const body = await res.json();
    expect(body.archivedOwned).toHaveLength(0);
  });
});
