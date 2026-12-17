import { describe, it, expect, beforeEach, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

const testPrisma = new PrismaClient();

// Mock auth helpers
const mockGetSession = vi.fn();
vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: (...args: any[]) => mockGetSession(...args),
  checkEventAdmin: vi.fn().mockResolvedValue(false),
  checkOwnership: async (request: Request, ownerId: string | null, existingSession?: any) => {
    const session = existingSession ?? await mockGetSession(request);
    const isOwner = !!(session?.user && ownerId && session.user.id === ownerId);
    return { isOwner, session };
  },
}));

// Mock logger
vi.mock("~/lib/logger.server", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// Ensure route handlers use the same prisma client
vi.mock("~/lib/db.server", async () => {
  const { PrismaClient: PC } = await import("~/lib/prisma-client");
  const p = new PC();
  return { prisma: p };
});

// Mock rate limiting to always allow
vi.mock("~/lib/apiRateLimit.server", () => ({
  rateLimitResponse: vi.fn().mockResolvedValue(null),
  resetApiRateLimitStore: vi.fn(),
}));

// Import route handlers AFTER mocking
import { GET as getPriority, PUT as putPriority } from "~/pages/api/events/[id]/priority/index";
import { POST as addPriorityPlayer, DELETE as removePriorityPlayer } from "~/pages/api/events/[id]/priority/[userId]";
import { PUT as optOutPriority } from "~/pages/api/events/[id]/priority/opt-out";
import { PUT as optInPriority } from "~/pages/api/events/[id]/priority/opt-in";
import { POST as confirmPriority } from "~/pages/api/events/[id]/priority/confirm";
import { POST as declinePriority } from "~/pages/api/events/[id]/priority/decline";

// ── Helpers ──────────────────────────────────────────────────────────────────

function ctx(params: Record<string, string>, body?: unknown) {
  const request = new Request("http://localhost/api/test", {
    method: body !== undefined ? "POST" : "GET",
    headers: { "content-type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { request, params } as any;
}

function putCtx(params: Record<string, string>, body: unknown) {
  const request = new Request("http://localhost/api/test", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { request, params } as any;
}

function deleteCtx(params: Record<string, string>) {
  const request = new Request("http://localhost/api/test", { method: "DELETE" });
  return { request, params } as any;
}

async function seedUser(overrides: Record<string, unknown> = {}) {
  const id = `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return testPrisma.user.create({
    data: {
      id,
      name: overrides.name as string ?? "Test User",
      email: `${id}@test.com`,
      emailVerified: false,
      ...overrides,
    },
  });
}

async function seedEvent(ownerId: string, overrides: Record<string, unknown> = {}) {
  return testPrisma.event.create({
    data: {
      title: "Test Event",
      location: "Pitch A",
      dateTime: new Date(Date.now() + 7 * 86400_000),
      ownerId,
      ...overrides,
    },
  });
}

async function seedPlayedGame(eventId: string, playerNames: string[], dateTime: Date) {
  const game = await testPrisma.game.create({
    data: {
      eventId,
      dateTime,
      teamOneName: "A",
      teamTwoName: "B",
      status: "played",
    },
  });
  await testPrisma.gameHistory.create({
    data: {
      eventId,
      dateTime,
      status: "played",
      teamOneName: "A",
      teamTwoName: "B",
      teamsSnapshot: null,
    },
  });
  const split = Math.ceil(playerNames.length / 2);
  for (const [order, name] of playerNames.entries()) {
    const eventPlayer = await testPrisma.eventPlayer.upsert({
      where: { eventId_name: { eventId, name } },
      create: { eventId, name },
      update: {},
    });
    await testPrisma.gameParticipant.create({
      data: {
        gameId: game.id,
        eventPlayerId: eventPlayer.id,
        order,
        team: order < split ? "A" : "B",
      },
    });
  }
  return game;
}

function mockAuth(userId: string) {
  mockGetSession.mockResolvedValue({ user: { id: userId, name: "Test User" }, session: { id: "s1" } });
}

function mockNoAuth() {
  mockGetSession.mockResolvedValue(null);
}

// ── Cleanup ──────────────────────────────────────────────────────────────────

beforeEach(async () => {
  mockGetSession.mockReset();
  await testPrisma.gameParticipant.deleteMany();
  await testPrisma.eventPlayer.deleteMany();
  await testPrisma.game.deleteMany();
  await testPrisma.priorityConfirmation.deleteMany();
  await testPrisma.priorityEnrollment.deleteMany();
  await testPrisma.gameHistory.deleteMany();
  await testPrisma.player.deleteMany();
  await testPrisma.event.deleteMany();
  await testPrisma.session.deleteMany();
  await testPrisma.account.deleteMany();
  await testPrisma.user.deleteMany();
});

// ─── GET /api/events/:id/priority ────────────────────────────────────────────

describe("GET /api/events/:id/priority", () => {
  it("returns priority settings and empty enrollments", async () => {
    const owner = await seedUser();
    const event = await seedEvent(owner.id);
    mockAuth(owner.id);

    const res = await getPriority(ctx({ id: event.id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.settings.priorityEnabled).toBe(false);
    expect(body.settings.priorityThreshold).toBe(3);
    expect(body.enrollments).toHaveLength(0);
    expect(body.eligible).toHaveLength(0);
  });

  it("returns 404 for non-existent event", async () => {
    const res = await getPriority(ctx({ id: "nonexistent" }));
    expect(res.status).toBe(404);
  });

  it("returns 403 locked for an anonymous caller on a password-locked event", async () => {
    const owner = await seedUser();
    const event = await seedEvent(owner.id, { accessPassword: "hashed-password" });
    mockNoAuth();

    const res = await getPriority(ctx({ id: event.id }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ locked: true, reason: "password_required" });
  });

  it("omits account userIds for non-privileged callers and returns them to the owner", async () => {
    const owner = await seedUser();
    const player = await seedUser({ name: "Alice" });
    const event = await seedEvent(owner.id, { priorityEnabled: true });
    await testPrisma.priorityEnrollment.create({
      data: { eventId: event.id, userId: player.id, source: "auto", optedIn: true },
    });

    mockNoAuth();
    const anonymousRes = await getPriority(ctx({ id: event.id }));
    expect(anonymousRes.status).toBe(200);
    const anonymousBody = await anonymousRes.json();
    expect(anonymousBody.enrollments[0]).toMatchObject({ name: "Alice", userId: null });
    expect(anonymousBody.ineligible[0]).toMatchObject({ name: "Alice", userId: null });

    mockAuth(owner.id);
    const ownerRes = await getPriority(ctx({ id: event.id }));
    const ownerBody = await ownerRes.json();
    expect(ownerBody.enrollments[0]).toMatchObject({ name: "Alice", userId: player.id });
    expect(ownerBody.ineligible[0]).toMatchObject({ name: "Alice", userId: player.id });
  });

  it("nulls populated eligible userIds for anonymous callers and returns them to the owner", async () => {
    const owner = await seedUser();
    const alice = await seedUser({ name: "Alice" });
    const bob = await seedUser({ name: "Bob" });
    const event = await seedEvent(owner.id, {
      priorityEnabled: true,
      priorityThreshold: 1,
      priorityWindow: 1,
      priorityMinGames: 1,
    });
    await seedPlayedGame(event.id, ["Alice"], new Date(Date.now() - 86400_000));
    await testPrisma.priorityEnrollment.create({
      data: { eventId: event.id, userId: alice.id, source: "auto", optedIn: true },
    });
    await testPrisma.priorityEnrollment.create({
      data: { eventId: event.id, userId: bob.id, source: "auto", optedIn: true },
    });

    mockNoAuth();
    const anonymousBody = await (await getPriority(ctx({ id: event.id }))).json();
    expect(anonymousBody.eligible).toHaveLength(1);
    expect(anonymousBody.eligible[0]).toMatchObject({ name: "Alice", userId: null });
    expect(anonymousBody.enrollments.find((e: any) => e.name === "Alice").userId).toBeNull();
    expect(anonymousBody.ineligible.find((e: any) => e.name === "Bob").userId).toBeNull();

    mockAuth(owner.id);
    const ownerBody = await (await getPriority(ctx({ id: event.id }))).json();
    expect(ownerBody.eligible[0]).toMatchObject({ name: "Alice", userId: alice.id });
    expect(ownerBody.enrollments.find((e: any) => e.name === "Alice").userId).toBe(alice.id);
    expect(ownerBody.ineligible.find((e: any) => e.name === "Bob").userId).toBe(bob.id);
  });

  it("returns only the caller's own userId to an authenticated enrolled non-privileged caller", async () => {
    const alice = await seedUser({ name: "Alice" });
    const bob = await seedUser({ name: "Bob" });
    const carol = await seedUser({ name: "Carol" });
    // Ownerless events are open to every enrolled player (settings self-service).
    const event = await testPrisma.event.create({
      data: {
        title: "Ownerless",
        location: "Pitch A",
        dateTime: new Date(Date.now() + 7 * 86400_000),
        ownerId: null,
        priorityEnabled: true,
        priorityThreshold: 1,
        priorityWindow: 1,
        priorityMinGames: 1,
      },
    });
    await seedPlayedGame(event.id, ["Alice"], new Date(Date.now() - 86400_000));
    for (const user of [alice, bob, carol]) {
      await testPrisma.priorityEnrollment.create({
        data: { eventId: event.id, userId: user.id, source: "auto", optedIn: true },
      });
    }
    const byName = (rows: any[], name: string) => rows.find((r) => r.name === name);

    mockAuth(alice.id);
    const aliceBody = await (await getPriority(ctx({ id: event.id }))).json();
    expect(byName(aliceBody.enrollments, "Alice").userId).toBe(alice.id);
    expect(byName(aliceBody.enrollments, "Bob").userId).toBeNull();
    expect(byName(aliceBody.enrollments, "Carol").userId).toBeNull();
    expect(byName(aliceBody.eligible, "Alice").userId).toBe(alice.id);
    expect(byName(aliceBody.ineligible, "Bob").userId).toBeNull();
    expect(byName(aliceBody.ineligible, "Carol").userId).toBeNull();

    mockAuth(bob.id);
    const bobBody = await (await getPriority(ctx({ id: event.id }))).json();
    expect(byName(bobBody.enrollments, "Bob").userId).toBe(bob.id);
    expect(byName(bobBody.enrollments, "Alice").userId).toBeNull();
    expect(byName(bobBody.ineligible, "Bob").userId).toBe(bob.id);
    expect(byName(bobBody.ineligible, "Carol").userId).toBeNull();
    expect(byName(bobBody.eligible, "Alice").userId).toBeNull();
  });
});

// ─── PUT /api/events/:id/priority ────────────────────────────────────────────

describe("PUT /api/events/:id/priority", () => {
  it("owner can enable priority enrollment", async () => {
    const owner = await seedUser();
    const event = await seedEvent(owner.id);
    mockAuth(owner.id);

    const res = await putPriority(putCtx({ id: event.id }, { priorityEnabled: true }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.settings.priorityEnabled).toBe(true);
  });

  it("owner can update all settings", async () => {
    const owner = await seedUser();
    const event = await seedEvent(owner.id);
    mockAuth(owner.id);

    const res = await putPriority(putCtx({ id: event.id }, {
      priorityEnabled: true,
      priorityThreshold: 2,
      priorityWindow: 6,
      priorityMaxPercent: 50,
      priorityDeadlineHours: 24,
      priorityMinGames: 5,
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.settings.priorityThreshold).toBe(2);
    expect(body.settings.priorityWindow).toBe(6);
    expect(body.settings.priorityMaxPercent).toBe(50);
    expect(body.settings.priorityDeadlineHours).toBe(24);
    expect(body.settings.priorityMinGames).toBe(5);
  });

  it("rejects non-owner", async () => {
    const owner = await seedUser();
    const other = await seedUser({ name: "Other" });
    const event = await seedEvent(owner.id);
    mockAuth(other.id);

    const res = await putPriority(putCtx({ id: event.id }, { priorityEnabled: true }));
    expect(res.status).toBe(403);
  });

  it("rejects unauthenticated", async () => {
    const owner = await seedUser();
    const event = await seedEvent(owner.id);
    mockNoAuth();

    const res = await putPriority(putCtx({ id: event.id }, { priorityEnabled: true }));
    expect(res.status).toBe(403);
  });

  it("rejects invalid values", async () => {
    const owner = await seedUser();
    const event = await seedEvent(owner.id);
    mockAuth(owner.id);

    const res = await putPriority(putCtx({ id: event.id }, { priorityThreshold: -1 }));
    expect(res.status).toBe(400);
  });
});

// ─── POST/DELETE /api/events/:id/priority/:userId ────────────────────────────

describe("POST /api/events/:id/priority/:userId", () => {
  it("owner can manually add a player", async () => {
    const owner = await seedUser();
    const player = await seedUser({ name: "Player" });
    const event = await seedEvent(owner.id, { priorityEnabled: true });
    mockAuth(owner.id);

    const res = await addPriorityPlayer(ctx({ id: event.id, userId: player.id }, {}));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.enrollment.source).toBe("manual");
  });

  it("rejects non-owner", async () => {
    const owner = await seedUser();
    const player = await seedUser({ name: "Player" });
    const event = await seedEvent(owner.id, { priorityEnabled: true });
    mockAuth(player.id);

    const res = await addPriorityPlayer(ctx({ id: event.id, userId: player.id }, {}));
    expect(res.status).toBe(403);
  });

  it("rejects when priority not enabled", async () => {
    const owner = await seedUser();
    const player = await seedUser({ name: "Player" });
    const event = await seedEvent(owner.id);
    mockAuth(owner.id);

    const res = await addPriorityPlayer(ctx({ id: event.id, userId: player.id }, {}));
    expect(res.status).toBe(400);
  });
});

describe("DELETE /api/events/:id/priority/:userId", () => {
  it("owner can remove a player", async () => {
    const owner = await seedUser();
    const player = await seedUser({ name: "Player" });
    const event = await seedEvent(owner.id, { priorityEnabled: true });
    mockAuth(owner.id);

    // Add first
    await addPriorityPlayer(ctx({ id: event.id, userId: player.id }, {}));
    // Remove
    const res = await removePriorityPlayer(deleteCtx({ id: event.id, userId: player.id }));
    expect(res.status).toBe(200);
  });
});

// ─── Opt-in / Opt-out ────────────────────────────────────────────────────────

describe("PUT /api/events/:id/priority/opt-out", () => {
  it("player can opt out", async () => {
    const owner = await seedUser();
    const player = await seedUser({ name: "Player" });
    const event = await seedEvent(owner.id, { priorityEnabled: true });

    // Enroll player first
    await testPrisma.priorityEnrollment.create({
      data: { eventId: event.id, userId: player.id, source: "auto", optedIn: true },
    });

    mockAuth(player.id);
    const res = await optOutPriority(putCtx({ id: event.id }, {}));
    expect(res.status).toBe(200);

    // Verify opted out
    const enrollment = await testPrisma.priorityEnrollment.findUnique({
      where: { eventId_userId: { eventId: event.id, userId: player.id } },
    });
    expect(enrollment!.optedIn).toBe(false);
  });

  it("returns 401 for unauthenticated", async () => {
    const owner = await seedUser();
    const event = await seedEvent(owner.id);
    mockNoAuth();

    const res = await optOutPriority(putCtx({ id: event.id }, {}));
    expect(res.status).toBe(401);
  });
});

describe("PUT /api/events/:id/priority/opt-in", () => {
  it("player can opt back in", async () => {
    const owner = await seedUser();
    const player = await seedUser({ name: "Player" });
    const event = await seedEvent(owner.id, { priorityEnabled: true });

    // Enroll and opt out
    await testPrisma.priorityEnrollment.create({
      data: { eventId: event.id, userId: player.id, source: "auto", optedIn: false, declineStreak: 2 },
    });

    mockAuth(player.id);
    const res = await optInPriority(putCtx({ id: event.id }, {}));
    expect(res.status).toBe(200);

    // Verify opted in and decline streak reset
    const enrollment = await testPrisma.priorityEnrollment.findUnique({
      where: { eventId_userId: { eventId: event.id, userId: player.id } },
    });
    expect(enrollment!.optedIn).toBe(true);
    expect(enrollment!.declineStreak).toBe(0);
  });
});

// ─── Confirm / Decline ───────────────────────────────────────────────────────

describe("POST /api/events/:id/priority/confirm", () => {
  it("player can confirm their spot", async () => {
    const owner = await seedUser();
    const player = await seedUser({ name: "Player" });
    const gameDate = new Date(Date.now() + 7 * 86400_000);
    const event = await seedEvent(owner.id, { priorityEnabled: true, dateTime: gameDate });

    // Create enrollment and pending confirmation
    await testPrisma.priorityEnrollment.create({
      data: { eventId: event.id, userId: player.id, source: "auto" },
    });
    await testPrisma.priorityConfirmation.create({
      data: {
        eventId: event.id,
        userId: player.id,
        gameDate,
        status: "pending",
        notifiedAt: new Date(),
        deadline: new Date(gameDate.getTime() - 48 * 3600_000),
      },
    });

    mockAuth(player.id);
    mockGetSession.mockResolvedValue({ user: { id: player.id, name: "Player" }, session: { id: "s1" } });
    const res = await confirmPriority(ctx({ id: event.id }, {}));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("confirmed");

    // Verify player was added to event
    const eventPlayer = await testPrisma.player.findFirst({
      where: { eventId: event.id, userId: player.id },
    });
    expect(eventPlayer).not.toBeNull();
    expect(eventPlayer!.name).toBe("Player");
  });

  it("returns 401 for unauthenticated", async () => {
    const owner = await seedUser();
    const event = await seedEvent(owner.id);
    mockNoAuth();

    const res = await confirmPriority(ctx({ id: event.id }, {}));
    expect(res.status).toBe(401);
  });

  it("returns 404 when no pending confirmation", async () => {
    const owner = await seedUser();
    const player = await seedUser({ name: "Player" });
    const event = await seedEvent(owner.id);
    mockAuth(player.id);

    const res = await confirmPriority(ctx({ id: event.id }, {}));
    expect(res.status).toBe(404);
  });

  // ── Guaranteed spot (ADR 0020) ────────────────────────────────────────────

  async function seedGame(event: { id: string }, maxPlayers = 8) {
    const game = await testPrisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() + 7 * 86400_000), status: "upcoming" },
    });
    await testPrisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id, maxPlayers } });
    return game;
  }

  async function seedEnrollment(eventId: string, user: { id: string }) {
    await testPrisma.priorityEnrollment.create({
      data: { eventId, userId: user.id, source: "auto" },
    });
  }

  async function seedPendingConfirmation(eventId: string, user: { id: string }, gameDate: Date) {
    await testPrisma.priorityConfirmation.create({
      data: {
        eventId,
        userId: user.id,
        gameDate,
        status: "pending",
        notifiedAt: new Date(),
        deadline: new Date(gameDate.getTime() - 48 * 3600_000),
      },
    });
  }

  async function seedParticipant(eventId: string, gameId: string, name: string, order: number, opts: { userId?: string } = {}) {
    const ep = await testPrisma.eventPlayer.upsert({
      where: { eventId_name: { eventId, name } },
      create: { eventId, name, userId: opts.userId },
      update: { ...(opts.userId ? { userId: opts.userId } : {}) },
    });
    return testPrisma.gameParticipant.create({ data: { gameId, eventPlayerId: ep.id, order } });
  }

  async function activeOrders(eventId: string, gameId: string, maxPlayers: number) {
    const eps = await testPrisma.eventPlayer.findMany({ where: { eventId }, select: { id: true, name: true } });
    const gps = await testPrisma.gameParticipant.findMany({
      where: { gameId, archivedAt: null, order: { lt: maxPlayers } },
      orderBy: { order: "asc" },
    });
    return gps.map((gp) => {
      const ep = eps.find((e) => e.id === gp.eventPlayerId);
      return { name: ep?.name, order: gp.order };
    });
  }

  it("appends a confirmed priority player at the end of the queue when the game has room", async () => {
    const owner = await seedUser();
    const player = await seedUser({ name: "PriorityPlayer" });
    const event = await seedEvent(owner.id, { priorityEnabled: true });
    const game = await seedGame(event, 8);

    // 3 regular players already in the game at orders 0,1,2
    await seedParticipant(event.id, game.id, "Ana", 0);
    await seedParticipant(event.id, game.id, "Bia", 1);
    await seedParticipant(event.id, game.id, "Carlos", 2);

    await seedEnrollment(event.id, player);
    await seedPendingConfirmation(event.id, player, event.dateTime);
    mockAuth(player.id);
    mockGetSession.mockResolvedValue({ user: { id: player.id, name: "PriorityPlayer" }, session: { id: "s1" } });

    const res = await confirmPriority(ctx({ id: event.id }, {}));
    expect(res.status).toBe(200);

    const list = await activeOrders(event.id, game.id, 8);
    expect(list).toEqual([
      { name: "Ana", order: 0 },
      { name: "Bia", order: 1 },
      { name: "Carlos", order: 2 },
      { name: "PriorityPlayer", order: 3 },
    ]);
  });

  it("gives a confirmed priority player an active spot by evicting the last non-priority player to the bench when full", async () => {
    const owner = await seedUser();
    const player = await seedUser({ name: "PriorityPlayer" });
    const event = await seedEvent(owner.id, { priorityEnabled: true });
    const game = await seedGame(event, 4); // 4 active spots

    // Full game: orders 0-3 occupied. Player at order 3 is the last non-priority active.
    await seedParticipant(event.id, game.id, "Ana", 0);
    await seedParticipant(event.id, game.id, "Bia", 1);
    await seedParticipant(event.id, game.id, "Carlos", 2);
    await seedParticipant(event.id, game.id, "Duda", 3);

    await seedEnrollment(event.id, player);
    await seedPendingConfirmation(event.id, player, event.dateTime);
    mockAuth(player.id);
    mockGetSession.mockResolvedValue({ user: { id: player.id, name: "PriorityPlayer" }, session: { id: "s1" } });

    const res = await confirmPriority(ctx({ id: event.id }, {}));
    expect(res.status).toBe(200);

    const list = await activeOrders(event.id, game.id, 4);
    // Priority player takes the last active slot; the previous occupant (Duda) is evicted to the bench.
    const names = list.map((p) => p.name);
    expect(names).toContain("PriorityPlayer");
    const priorityOrder = list.find((p) => p.name === "PriorityPlayer")!.order;
    expect(priorityOrder).toBeLessThan(4);
    expect(names).not.toContain("Duda");
    const duda = await testPrisma.gameParticipant.findFirst({
      where: { gameId: game.id, eventPlayer: { name: "Duda" } },
    });
    expect(duda!.archivedAt).toBeNull();
    expect(duda!.order).toBeGreaterThanOrEqual(4);
  });

  it("does not evict another priority player to make room", async () => {
    const owner = await seedUser();
    const player = await seedUser({ name: "PriorityPlayer" });
    const otherPriority = await seedUser({ name: "OtherPriority" });
    const event = await seedEvent(owner.id, { priorityEnabled: true });
    const game = await seedGame(event, 4);

    await seedParticipant(event.id, game.id, "Ana", 0);
    await seedParticipant(event.id, game.id, "Bia", 1);
    await seedParticipant(event.id, game.id, "Carlos", 2);
    await seedParticipant(event.id, game.id, "OtherPriority", 3, { userId: otherPriority.id });
    await seedEnrollment(event.id, otherPriority);

    await seedEnrollment(event.id, player);
    await seedPendingConfirmation(event.id, player, event.dateTime);
    mockAuth(player.id);
    mockGetSession.mockResolvedValue({ user: { id: player.id, name: "PriorityPlayer" }, session: { id: "s1" } });

    const res = await confirmPriority(ctx({ id: event.id }, {}));
    expect(res.status).toBe(200);

    const list = await activeOrders(event.id, game.id, 4);
    // OtherPriority is priority too — must not be evicted. Instead Carlos
    // (highest-order non-priority active) is displaced to the bench.
    const names = list.map((p) => p.name);
    expect(names).toContain("OtherPriority");
    expect(names).toContain("PriorityPlayer");
    expect(names).not.toContain("Carlos");
  });

  // ── Roster identity survives a rename (GH #1287) ──────────────────────────

  it("places a confirmed spot on the roster identity, not the caller's renamed account name", async () => {
    const owner = await seedUser();
    // The account's CURRENT display name — the player renamed it after joining.
    const player = await seedUser({ name: "Ze Renamed" });
    const event = await seedEvent(owner.id, { priorityEnabled: true });
    const game = await seedGame(event, 8);

    // The roster rows the user joined under, before the rename.
    await seedParticipant(event.id, game.id, "Ana", 0);
    await seedParticipant(event.id, game.id, "Bia", 1);
    await seedParticipant(event.id, game.id, "Ze", 2, { userId: player.id });
    await testPrisma.player.create({
      data: { eventId: event.id, name: "Ze", userId: player.id, order: 2 },
    });

    await seedEnrollment(event.id, player);
    await seedPendingConfirmation(event.id, player, event.dateTime);
    mockAuth(player.id);
    mockGetSession.mockResolvedValue({ user: { id: player.id, name: "Ze Renamed" }, session: { id: "s1" } });

    const res = await confirmPriority(ctx({ id: event.id }, {}));
    expect(res.status).toBe(200);

    // One identity for the account: the confirm must reuse the roster row the
    // active slice and the teams draw already key on, never mint a second one
    // under the current display name.
    const identities = await testPrisma.eventPlayer.findMany({
      where: { eventId: event.id, userId: player.id },
    });
    expect(identities).toHaveLength(1);
    expect(identities[0].name).toBe("Ze");

    const participants = await testPrisma.gameParticipant.findMany({
      where: { gameId: game.id, eventPlayer: { userId: player.id } },
    });
    expect(participants).toHaveLength(1);

    const legacyRows = await testPrisma.player.findMany({
      where: { eventId: event.id, userId: player.id },
    });
    expect(legacyRows).toHaveLength(1);
    expect(legacyRows[0].name).toBe("Ze");

    // The stale name must not appear anywhere in the current game's roster.
    const list = await activeOrders(event.id, game.id, 8);
    expect(list.map((p) => p.name)).not.toContain("Ze Renamed");
    expect(list.filter((p) => p.name === "Ze")).toHaveLength(1);
  });
});

describe("POST /api/events/:id/priority/decline", () => {
  it("player can decline their spot", async () => {
    const owner = await seedUser();
    const player = await seedUser({ name: "Player" });
    const gameDate = new Date(Date.now() + 7 * 86400_000);
    const event = await seedEvent(owner.id, { priorityEnabled: true, dateTime: gameDate });

    await testPrisma.priorityEnrollment.create({
      data: { eventId: event.id, userId: player.id, source: "auto" },
    });
    await testPrisma.priorityConfirmation.create({
      data: {
        eventId: event.id,
        userId: player.id,
        gameDate,
        status: "pending",
        notifiedAt: new Date(),
        deadline: new Date(gameDate.getTime() - 48 * 3600_000),
      },
    });

    mockAuth(player.id);
    const res = await declinePriority(ctx({ id: event.id }, {}));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("declined");

    // Verify decline streak incremented
    const enrollment = await testPrisma.priorityEnrollment.findUnique({
      where: { eventId_userId: { eventId: event.id, userId: player.id } },
    });
    expect(enrollment!.declineStreak).toBe(1);
  });
});

// ─── Eligibility preview ─────────────────────────────────────────────────────

describe("GET /api/events/:id/priority — eligibility", () => {
  it("shows eligible players based on attendance", async () => {
    const owner = await seedUser();
    const player = await seedUser({ name: "Alice" });
    const event = await seedEvent(owner.id, {
      priorityEnabled: true,
      priorityThreshold: 3,
      priorityWindow: 4,
      priorityMinGames: 3,
    });

    // Create 5 games where Alice played in all
    for (let i = 0; i < 5; i++) {
      await seedPlayedGame(event.id, ["Alice", "Bob"], new Date(Date.now() - (5 - i) * 7 * 86400_000));
    }

    // Enroll Alice
    await testPrisma.priorityEnrollment.create({
      data: { eventId: event.id, userId: player.id, source: "auto" },
    });
    mockAuth(owner.id);

    const res = await getPriority(ctx({ id: event.id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.eligible.length).toBe(1);
    expect(body.eligible[0].name).toBe("Alice");
    expect(body.eligible[0].attendanceRate).toBe(1);
  });
});
