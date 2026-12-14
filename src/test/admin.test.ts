import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { prisma } from "~/lib/db.server";

async function seedUser(id: string, email = `${id}@test.com`) {
  await prisma.user.upsert({
    where: { id },
    update: { email },
    create: { id, name: `User ${id}`, email, emailVerified: true, role: "user", createdAt: new Date(), updatedAt: new Date() },
  });
}

async function seedEvent(id: string, ownerId: string, overrides: Record<string, unknown> = {}) {
  await prisma.event.upsert({
    where: { id },
    update: {},
    create: {
      id,
      title: "Admin Test Game",
      location: "Field",
      dateTime: new Date(Date.now() + 86400000), // tomorrow
      maxPlayers: 10,
      ownerId,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...overrides,
    },
  });
}

async function seedGame(eventId: string, status = "upcoming", dateTime = new Date(Date.now() + 86400000)) {
  await prisma.game.create({ data: { eventId, dateTime, status } });
}

async function seedGameHistory(eventId: string, status = "played", dateTime = new Date()) {
  await prisma.gameHistory.create({
    data: {
      eventId,
      dateTime,
      status,
      teamOneName: "A",
      teamTwoName: "B",
    },
  });
}

beforeEach(async () => {
  await prisma.scheduledJob.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("isAdmin", () => {
  it("returns true when user email matches ADMIN_EMAIL env var", async () => {
    process.env.ADMIN_EMAIL = "admin@test.com";
    await seedUser("admin-1", "admin@test.com");

    // Re-import to pick up env change
    const { isAdmin } = await import("~/lib/admin.server");
    expect(await isAdmin("admin-1")).toBe(true);

    delete process.env.ADMIN_EMAIL;
  });

  it("returns false when ADMIN_EMAIL is not set", async () => {
    delete process.env.ADMIN_EMAIL;
    await seedUser("user-1", "user@test.com");

    const { isAdmin } = await import("~/lib/admin.server");
    expect(await isAdmin("user-1")).toBe(false);
  });

  it("returns false when user email does not match ADMIN_EMAIL", async () => {
    process.env.ADMIN_EMAIL = "admin@test.com";
    await seedUser("user-1", "other@test.com");

    const { isAdmin } = await import("~/lib/admin.server");
    expect(await isAdmin("user-1")).toBe(false);

    delete process.env.ADMIN_EMAIL;
  });

  it("returns false for non-existent users", async () => {
    process.env.ADMIN_EMAIL = "admin@test.com";

    const { isAdmin } = await import("~/lib/admin.server");
    expect(await isAdmin("nonexistent")).toBe(false);

    delete process.env.ADMIN_EMAIL;
  });

  it("supports multiple comma-separated admin emails", async () => {
    process.env.ADMIN_EMAIL = "admin1@test.com, admin2@test.com, admin3@test.com";
    await seedUser("a1", "admin1@test.com");
    await seedUser("a2", "admin2@test.com");
    await seedUser("a3", "admin3@test.com");
    await seedUser("u1", "regular@test.com");

    const { isAdmin } = await import("~/lib/admin.server");
    expect(await isAdmin("a1")).toBe(true);
    expect(await isAdmin("a2")).toBe(true);
    expect(await isAdmin("a3")).toBe(true);
    expect(await isAdmin("u1")).toBe(false);

    delete process.env.ADMIN_EMAIL;
  });

  it("is case-insensitive for email matching", async () => {
    process.env.ADMIN_EMAIL = "Admin@Test.COM";
    await seedUser("a1", "admin@test.com");

    const { isAdmin } = await import("~/lib/admin.server");
    expect(await isAdmin("a1")).toBe(true);

    delete process.env.ADMIN_EMAIL;
  });
});

describe("isAdminByEmail", () => {
  it("returns true for an email in the admin list", async () => {
    process.env.ADMIN_EMAIL = "admin@test.com";

    const { isAdminByEmail } = await import("~/lib/admin.server");
    expect(await isAdminByEmail("admin@test.com")).toBe(true);

    delete process.env.ADMIN_EMAIL;
  });

  it("returns false when email is not in the admin list", async () => {
    process.env.ADMIN_EMAIL = "admin@test.com";

    const { isAdminByEmail } = await import("~/lib/admin.server");
    expect(await isAdminByEmail("other@test.com")).toBe(false);

    delete process.env.ADMIN_EMAIL;
  });

  it("is case-insensitive", async () => {
    process.env.ADMIN_EMAIL = "Admin@Test.COM";

    const { isAdminByEmail } = await import("~/lib/admin.server");
    expect(await isAdminByEmail("ADMIN@TEST.COM")).toBe(true);

    delete process.env.ADMIN_EMAIL;
  });
});

describe("getAdminStats", () => {
  it("returns comprehensive stats", async () => {
    await seedUser("u1");
    await seedUser("u2");
    await seedEvent("e1", "u1", { sport: "football-5v5", isRecurring: true });
    await seedEvent("e2", "u2", { sport: "padel", isRecurring: false });
    await seedGameHistory("e1", "played", new Date());
    await seedGameHistory("e1", "played", new Date(Date.now() - 2 * 86400000)); // 2 days ago

    // Add a player with userId to count as active user
    await prisma.player.create({
      data: { name: "Player 1", eventId: "e1", userId: "u1", createdAt: new Date() },
    });

    const { getAdminStats } = await import("~/lib/admin.server");
    const stats = await getAdminStats();

    expect(stats.totalUsers).toBe(2);
    expect(stats.totalEvents).toBe(2);
    expect(stats.totalGamesPlayed).toBe(2);
    expect(stats.activeEvents).toBe(2); // both are in the future
    expect(stats.activeGames).toBe(2); // recurring + future one-off
    expect(stats.activeUsers).toBe(1);
    expect(stats.gamesLast7d).toBe(2);
    expect(stats.gamesLast30d).toBe(2);
    expect(stats.recurringEvents).toBe(1);
    expect(stats.oneOffEvents).toBe(1);
    expect(stats.sportDistribution).toEqual({ "football-5v5": 1, padel: 1 });
  });

  it("returns zero counts when empty", async () => {
    const { getAdminStats } = await import("~/lib/admin.server");
    const stats = await getAdminStats();

    expect(stats.totalUsers).toBe(0);
    expect(stats.totalEvents).toBe(0);
    expect(stats.totalGamesPlayed).toBe(0);
    expect(stats.activeEvents).toBe(0);
    expect(stats.activeGames).toBe(0);
    expect(stats.activeUsers).toBe(0);
    expect(stats.gamesLast7d).toBe(0);
    expect(stats.gamesLast30d).toBe(0);
    expect(stats.recurringEvents).toBe(0);
    expect(stats.oneOffEvents).toBe(0);
    expect(stats.sportDistribution).toEqual({});
  });

  it("reports the growth loop: balanced adoption, invites, claims, multi-group users", async () => {
    await seedUser("u1");
    await seedUser("u2");
    await seedEvent("e1", "u1", { balanced: true });
    await seedEvent("e2", "u2", { balanced: false });

    // u1 plays in both groups (the chain); one anonymous spot stays unclaimed.
    const claimed1 = await prisma.eventPlayer.create({ data: { eventId: "e1", name: "Ana", userId: "u1" } });
    await prisma.eventPlayer.create({ data: { eventId: "e2", name: "Ana", userId: "u1" } });
    await prisma.eventPlayer.create({ data: { eventId: "e2", name: "Guest Guy", userId: null } });

    const season = await prisma.season.create({
      data: {
        eventId: "e1", name: "Spring", status: "active",
        registrationOpensAt: new Date(), registrationClosesAt: new Date(),
      },
    });
    const crew = await prisma.crew.create({ data: { seasonId: season.id, name: "Wolves" } });
    await prisma.seasonMembership.create({
      data: { seasonId: season.id, eventPlayerId: claimed1.id, crewId: crew.id, userId: "u1", status: "active" },
    });

    const game = await prisma.game.create({ data: { eventId: "e1", dateTime: new Date(), status: "upcoming" } });
    await prisma.playerInvite.create({
      data: { gameId: game.id, eventPlayerId: claimed1.id, invitedByUserId: "u2", token: "tok-loop-1", status: "accepted" },
    });
    await prisma.playerInvite.create({
      data: { gameId: game.id, eventPlayerId: (await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Guest Guy" } })).id, invitedByUserId: "u2", token: "tok-loop-2", status: "pending" },
    });

    // Two players share the same played game: raw distinct shares = 2, but the
    // rate is a bounded proportion of played events (1 of 1), never 200%.
    await seedGameHistory("e1", "played", new Date());
    await prisma.eventLog.create({ data: { eventId: "e1", action: "result_shared", actorId: "u1" } });
    await prisma.eventLog.create({ data: { eventId: "e1", action: "result_shared", actorId: "u2" } });

    const { getAdminStats } = await import("~/lib/admin.server");
    const stats = await getAdminStats();

    expect(stats.loop.balancedEvents).toBe(1);
    expect(stats.loop.balancedSharePct).toBe(50);
    expect(stats.loop.activeSeasons).toBe(1);
    expect(stats.loop.totalCrews).toBe(1);
    expect(stats.loop.seasonMembers).toBe(1);
    expect(stats.loop.invitesAccepted).toBe(1);
    expect(stats.loop.invitesPending).toBe(1);
    expect(stats.loop.inviteAcceptRatePct).toBe(100);
    expect(stats.loop.inviteClaimRatePct).toBe(100);
    expect(stats.loop.resultShares).toBe(2);
    expect(stats.loop.resultShareRatePct).toBe(100);
    expect(stats.loop.claimedPlayers).toBe(2);
    expect(stats.loop.anonymousPlayers).toBe(1);
    expect(stats.loop.claimRatePct).toBe(67);
    expect(stats.loop.multiGroupUsers).toBe(1);
  });

  it("surfaces scheduler job failures with their reason", async () => {
    await prisma.scheduledJob.create({
      data: {
        id: "dl-1",
        type: "reminder_1h",
        runAt: new Date(),
        failedAt: new Date(),
        lastError: "Unique constraint failed",
      },
    });

    const { getAdminStats } = await import("~/lib/admin.server");
    const stats = await getAdminStats();

    expect(stats.jobFailures).toHaveLength(1);
    expect(stats.jobFailures[0].lastError).toBe("Unique constraint failed");
    expect(stats.jobFailures[0].deadLettered).toBe(true);
  });

  it("counts active games: future, in-progress, or recurring (non-archived)", async () => {
    await seedUser("u1");
    // Recurring → active
    await seedEvent("e1", "u1", { isRecurring: true });
    // One-off, future dateTime → active (legacy, no Game rows)
    await seedEvent("e2", "u1", { isRecurring: false });
    // One-off, past dateTime, no Game rows → not active
    await seedEvent("e3", "u1", { isRecurring: false, dateTime: new Date(Date.now() - 86400000) });
    // Archived recurring → not active
    await seedEvent("e4", "u1", { isRecurring: true, archivedAt: new Date() });
    // One-off, past dateTime but with an upcoming Game → active
    await seedEvent("e5", "u1", { isRecurring: false, dateTime: new Date(Date.now() - 86400000) });
    await seedGame("e5", "upcoming", new Date(Date.now() + 86400000));
    // One-off, past dateTime but with an in-progress Game → active
    await seedEvent("e6", "u1", { isRecurring: false, dateTime: new Date(Date.now() - 86400000) });
    await seedGame("e6", "in_progress", new Date());
    // Archived event with an upcoming Game → not active
    await seedEvent("e7", "u1", { isRecurring: false, dateTime: new Date(Date.now() - 86400000), archivedAt: new Date() });
    await seedGame("e7", "upcoming", new Date(Date.now() + 86400000));

    const { getAdminStats } = await import("~/lib/admin.server");
    const stats = await getAdminStats();

    expect(stats.activeGames).toBe(4); // e1, e2, e5, e6
  });

});

describe("listUsers", () => {
  it("returns paginated users", async () => {
    await seedUser("u1");
    await seedUser("u2");
    await seedUser("u3");

    const { listUsers } = await import("~/lib/admin.server");
    const result = await listUsers({ page: 1, pageSize: 2 });
    expect(result.users).toHaveLength(2);
    expect(result.total).toBe(3);
  });

  it("filters by search query", async () => {
    await seedUser("u1");
    await seedUser("u2");

    const { listUsers } = await import("~/lib/admin.server");
    const result = await listUsers({ page: 1, pageSize: 10, search: "u1" });
    expect(result.users).toHaveLength(1);
    expect(result.users[0].id).toBe("u1");
  });
});

describe("getGrowthTimeline", () => {
  it("returns cumulative user and event counts per day", async () => {
    // Create users on different days
    const day1 = new Date("2025-01-01T10:00:00Z");
    const day2 = new Date("2025-01-02T10:00:00Z");
    const day3 = new Date("2025-01-03T10:00:00Z");

    await prisma.user.create({
      data: { id: "g-u1", name: "U1", email: "g1@test.com", emailVerified: true, role: "user", createdAt: day1, updatedAt: day1 },
    });
    await prisma.user.create({
      data: { id: "g-u2", name: "U2", email: "g2@test.com", emailVerified: true, role: "user", createdAt: day2, updatedAt: day2 },
    });
    await prisma.event.create({
      data: { id: "g-e1", title: "Game 1", location: "Field", dateTime: day3, maxPlayers: 10, ownerId: "g-u1", createdAt: day1, updatedAt: day1 },
    });
    await prisma.event.create({
      data: { id: "g-e2", title: "Game 2", location: "Field", dateTime: day3, maxPlayers: 10, ownerId: "g-u2", createdAt: day3, updatedAt: day3 },
    });

    const { getGrowthTimeline } = await import("~/lib/admin.server");
    const timeline = await getGrowthTimeline("all");

    expect(timeline).toHaveLength(3); // 3 distinct days
    expect(timeline[0]).toEqual({ date: "2025-01-01", users: 1, events: 1 });
    expect(timeline[1]).toEqual({ date: "2025-01-02", users: 2, events: 1 });
    expect(timeline[2]).toEqual({ date: "2025-01-03", users: 2, events: 2 });
  });

  it("returns empty array when no data exists", async () => {
    const { getGrowthTimeline } = await import("~/lib/admin.server");
    const timeline = await getGrowthTimeline("30d");

    expect(timeline).toEqual([]);
  });

  it("includes cumulative offset for windowed ranges", async () => {
    // Create a user well before the 30d window
    const oldDate = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000); // 60 days ago
    const recentDate = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000); // 5 days ago

    await prisma.user.create({
      data: { id: "g-old", name: "Old", email: "old@test.com", emailVerified: true, role: "user", createdAt: oldDate, updatedAt: oldDate },
    });
    await prisma.user.create({
      data: { id: "g-new", name: "New", email: "new@test.com", emailVerified: true, role: "user", createdAt: recentDate, updatedAt: recentDate },
    });

    const { getGrowthTimeline } = await import("~/lib/admin.server");
    const timeline = await getGrowthTimeline("30d");

    // Should have 1 entry (only the recent user is in the window)
    expect(timeline).toHaveLength(1);
    // But cumulative count should be 2 (1 offset + 1 in window)
    expect(timeline[0].users).toBe(2);
  });
});

describe("deleteUser", () => {
  it("hard-deletes the user record", async () => {
    await seedUser("del-1", "del1@test.com");

    const { deleteUser } = await import("~/lib/admin.server");
    await deleteUser("del-1");

    const user = await prisma.user.findUnique({ where: { id: "del-1" } });
    expect(user).toBeNull();
  });

  it("cascades to sessions and accounts", async () => {
    await seedUser("del-2", "del2@test.com");
    await prisma.session.create({
      data: { id: "sess-del-2", userId: "del-2", token: "tok-del-2", expiresAt: new Date(Date.now() + 86400000), createdAt: new Date(), updatedAt: new Date() },
    });

    const { deleteUser } = await import("~/lib/admin.server");
    await deleteUser("del-2");

    const session = await prisma.session.findUnique({ where: { id: "sess-del-2" } });
    expect(session).toBeNull();
  });

  it("sets ownerId to null on owned events", async () => {
    await seedUser("del-3", "del3@test.com");
    await seedEvent("evt-del-3", "del-3");

    const { deleteUser } = await import("~/lib/admin.server");
    await deleteUser("del-3");

    const event = await prisma.event.findUnique({ where: { id: "evt-del-3" } });
    expect(event?.ownerId).toBeNull();
  });

  it("sets userId to null on linked players", async () => {
    await seedUser("del-4", "del4@test.com");
    await seedEvent("evt-del-4", "del-4");
    await prisma.player.create({
      data: { name: "Player Del4", eventId: "evt-del-4", userId: "del-4", createdAt: new Date() },
    });

    const { deleteUser } = await import("~/lib/admin.server");
    await deleteUser("del-4");

    const players = await prisma.player.findMany({ where: { eventId: "evt-del-4" } });
    expect(players[0].userId).toBeNull();
    expect(players[0].name).toBe("Player Del4");
  });

  it("returns false for a non-existent user", async () => {
    const { deleteUser } = await import("~/lib/admin.server");
    const result = await deleteUser("does-not-exist");
    expect(result).toBe(false);
  });

  it("returns true when user is successfully deleted", async () => {
    await seedUser("del-5", "del5@test.com");
    const { deleteUser } = await import("~/lib/admin.server");
    const result = await deleteUser("del-5");
    expect(result).toBe(true);
    const user = await prisma.user.findUnique({ where: { id: "del-5" } });
    expect(user).toBeNull();
  });
});
