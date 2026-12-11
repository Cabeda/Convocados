import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

// Mock auth
vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn(),
  checkOwnership: vi.fn(),
}));

import { getSession } from "~/lib/auth.helpers.server";
const mockGetSession = vi.mocked(getSession);

import { POST as castMvpVote } from "~/pages/api/events/[id]/history/[historyId]/mvp-vote";
import { GET as getMvp } from "~/pages/api/events/[id]/history/[historyId]/mvp";
import { claimPlayer } from "~/lib/claimPlayer.server";
import { mergePlayerIdentity } from "~/lib/mergePlayer.server";

// ── Helpers ──────────────────────────────────────────────────────────────────

function postCtx(params: Record<string, string>, body: unknown) {
  const request = new Request("http://localhost/api/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { request, params } as any;
}

function getCtx(params: Record<string, string>) {
  const request = new Request("http://localhost/api/test", { method: "GET" });
  return { request, params } as any;
}

async function seedEvent(overrides: Record<string, unknown> = {}) {
  return prisma.event.create({
    data: {
      title: "Test Event",
      location: "Pitch A",
      dateTime: new Date(Date.now() - 3600_000), // 1 hour ago
      durationMinutes: 30, // ended 30 min ago
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      ...overrides,
    },
  });
}

async function seedUser(name = "Test User") {
  const id = `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return prisma.user.create({
    data: { id, name, email: `${id}@test.com`, emailVerified: false },
  });
}

async function seedHistory(eventId: string, overrides: Record<string, unknown> = {}) {
  return prisma.gameHistory.create({
    data: {
      eventId,
      dateTime: new Date(Date.now() - 3600_000),
      status: "played",
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      teamsSnapshot: JSON.stringify([
        { team: "Ninjas", players: [{ name: "Alice", order: 0 }, { name: "Bob", order: 1 }] },
        { team: "Gunas", players: [{ name: "Charlie", order: 0 }, { name: "Dave", order: 1 }] },
      ]),
      ...overrides,
    },
  });
}

async function seedPlayer(eventId: string, name: string, userId?: string) {
  await prisma.eventPlayer.upsert({
    where: { eventId_name: { eventId, name } },
    create: { eventId, name, userId },
    update: userId ? { userId } : {},
  });
  return prisma.player.create({ data: { name, eventId, userId } });
}

function mockAuth(userId: string, userName: string) {
  mockGetSession.mockResolvedValue({
    user: { id: userId, name: userName, email: `${userId}@test.com` },
  } as any);
}

function mockNoAuth() {
  mockGetSession.mockResolvedValue(null);
}

beforeEach(async () => {
  vi.clearAllMocks();
  mockNoAuth();
  await resetRateLimitStore();
  await resetApiRateLimitStore();
  await prisma.mvpVote.deleteMany();
  await prisma.pushSubscription.deleteMany();
  await prisma.webhookSubscription.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.player.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

// ─── POST /api/events/[id]/history/[historyId]/mvp-vote ─────────────────────

describe("POST mvp-vote", () => {
  it("refuses a by-ID vote for a bench player who never played", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent();
    const alice = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: user.id } });
    const ben = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ben" } });
    const kickoff = new Date(Date.now() - 3600_000);
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: alice.id, team: "Ninjas", slot: 0, order: 0, status: "active" },
    });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: ben.id, team: null, slot: 1, order: 1, status: "active" },
    });
    const history = await seedHistory(event.id, { dateTime: kickoff });

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: ben.id },
    ));
    expect(res.status).toBe(400);
    expect(await prisma.mvpVote.count({ where: { gameHistoryId: history.id } })).toBe(0);
  });

  it("casts a valid vote", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent();
    await seedPlayer(event.id, "Alice", user.id);
    const bob = await seedPlayer(event.id, "Bob");
    const history = await seedHistory(event.id);

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: bob.id },
    ));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.vote.votedForName).toBe("Bob");
  });

  it("allows a claimed player to vote on the settled game they inherited", async () => {
    const user = await seedUser("Guest");
    const event = await seedEvent();
    const dateTime = new Date(Date.now() - 3600_000);
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime, status: "played", teamOneName: "Ninjas", teamTwoName: "Gunas", scoreOne: 1, scoreTwo: 0 },
    });
    const guest = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Anon" } });
    const bob = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } });
    await prisma.gameParticipant.createMany({
      data: [
        { gameId: game.id, eventPlayerId: guest.id, order: 0, team: "Ninjas" },
        { gameId: game.id, eventPlayerId: bob.id, order: 0, team: "Gunas" },
      ],
    });
    const history = await seedHistory(event.id, {
      dateTime,
      teamsSnapshot: JSON.stringify([
        { team: "Ninjas", players: [{ name: "Anon", order: 0 }] },
        { team: "Gunas", players: [{ name: "Bob", order: 0 }] },
      ]),
    });

    // Claim renames the durable identity; the frozen snapshot keeps "Anon".
    await claimPlayer(event.id, { playerId: guest.id, userId: user.id, userName: "Guest" });
    mockAuth(user.id, "Guest");

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: bob.id },
    ));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.vote.votedForName).toBe("Bob");
  });

  it("allows a merged player to vote on the settled game they inherited", async () => {
    const user = await seedUser("Gonçalo Silva");
    const event = await seedEvent();
    const dateTime = new Date(Date.now() - 3600_000);
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime, status: "played", teamOneName: "Ninjas", teamTwoName: "Gunas", scoreOne: 1, scoreTwo: 0 },
    });
    const source = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Gonçalo" } });
    const target = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Gonçalo Silva", userId: user.id } });
    const rival = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Rival" } });
    await prisma.gameParticipant.createMany({
      data: [
        { gameId: game.id, eventPlayerId: source.id, order: 0, team: "Ninjas" },
        { gameId: game.id, eventPlayerId: target.id, order: 0, team: "Gunas" },
        { gameId: game.id, eventPlayerId: rival.id, order: 1, team: "Gunas" },
      ],
    });
    const history = await seedHistory(event.id, {
      dateTime,
      teamsSnapshot: JSON.stringify([
        { team: "Ninjas", players: [{ name: "Gonçalo", order: 0 }] },
        { team: "Gunas", players: [{ name: "Rival", order: 0 }] },
      ]),
    });

    await mergePlayerIdentity(prisma, event.id, "Gonçalo", "Gonçalo Silva", user.id);
    mockAuth(user.id, "Gonçalo Silva");

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: rival.id },
    ));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.vote.votedForName).toBe("Rival");
  });

  it("rejects unauthenticated request", async () => {
    const event = await seedEvent();
    const bob = await seedPlayer(event.id, "Bob");
    const history = await seedHistory(event.id);

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: bob.id },
    ));
    expect(res.status).toBe(401);
  });

  it("rejects self-vote", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent();
    const alice = await seedPlayer(event.id, "Alice", user.id);
    const history = await seedHistory(event.id);

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: alice.id },
    ));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/yourself/i);
  });

  it("swaps vote when voting for a different player", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent();
    await seedPlayer(event.id, "Alice", user.id);
    const bob = await seedPlayer(event.id, "Bob");
    const charlie = await seedPlayer(event.id, "Charlie");
    const history = await seedHistory(event.id);

    const res1 = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: bob.id },
    ));
    expect(res1.status).toBe(200);

    const res2 = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: charlie.id },
    ));
    expect(res2.status).toBe(200);
    const body = await res2.json();
    expect(body.vote.votedForName).toBe("Charlie");

    // Only 1 vote should exist for this voter
    const votes = await prisma.mvpVote.findMany({ where: { gameHistoryId: history.id } });
    expect(votes).toHaveLength(1);
    expect(votes[0].votedForName).toBe("Charlie");
  });

  it("is idempotent when voting for same player again", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent();
    await seedPlayer(event.id, "Alice", user.id);
    const bob = await seedPlayer(event.id, "Bob");
    const history = await seedHistory(event.id);

    await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: bob.id },
    ));
    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: bob.id },
    ));
    expect(res.status).toBe(200);

    const votes = await prisma.mvpVote.findMany({ where: { gameHistoryId: history.id } });
    expect(votes).toHaveLength(1);
  });

  it("sets hasVoted=true after voting via GET mvp endpoint", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent();
    await seedPlayer(event.id, "Alice", user.id);
    const bob = await seedPlayer(event.id, "Bob");
    const history = await seedHistory(event.id);

    await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: bob.id },
    ));

    const mvpRes = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const mvpBody = await mvpRes.json();
    expect(mvpBody.hasVoted).toBe(true);
    expect(mvpBody.totalVotes).toBe(1);
  });

  it("get mvp shows hasVoted=false before voting", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent();
    await seedPlayer(event.id, "Alice", user.id);
    await seedPlayer(event.id, "Bob");
    const history = await seedHistory(event.id);

    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const body = await res.json();
    expect(body.hasVoted).toBe(false);
    expect(body.totalVotes).toBe(0);
  });

  it("rejects non-participant", async () => {
    const user = await seedUser("Outsider");
    mockAuth(user.id, "Outsider");
    const event = await seedEvent();
    await seedPlayer(event.id, "Alice");
    const bob = await seedPlayer(event.id, "Bob");
    const history = await seedHistory(event.id);

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: bob.id },
    ));
    expect(res.status).toBe(403);
  });

  it("rejects admin who did not play in the game", async () => {
    const admin = await seedUser("Admin");
    mockAuth(admin.id, "Admin");
    const event = await seedEvent();
    // Admin has a Player record for the event but is NOT in the teamsSnapshot
    await seedPlayer(event.id, "Admin", admin.id);
    const bob = await seedPlayer(event.id, "Bob");
    const history = await seedHistory(event.id);

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: bob.id },
    ));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/participant/i);
  });

  it("rejects vote after newer game exists", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent();
    await seedPlayer(event.id, "Alice", user.id);
    const bob = await seedPlayer(event.id, "Bob");
    const oldHistory = await seedHistory(event.id, {
      dateTime: new Date(Date.now() - 7200_000),
    });
    await seedHistory(event.id, {
      dateTime: new Date(Date.now() - 3600_000),
    });

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: oldHistory.id },
      { votedForPlayerId: bob.id },
    ));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/closed/i);
  });

  it("rejects vote after 7 days", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent({ dateTime: new Date(Date.now() - 8 * 86400_000) });
    await seedPlayer(event.id, "Alice", user.id);
    const bob = await seedPlayer(event.id, "Bob");
    const history = await seedHistory(event.id, {
      dateTime: new Date(Date.now() - 8 * 86400_000),
      createdAt: new Date(Date.now() - 8 * 86400_000),
    });

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: bob.id },
    ));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/closed/i);
  });

  it("rejects vote on cancelled game", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent();
    await seedPlayer(event.id, "Alice", user.id);
    const bob = await seedPlayer(event.id, "Bob");
    const history = await seedHistory(event.id, { status: "cancelled" });

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: bob.id },
    ));
    expect(res.status).toBe(400);
  });

  it("returns 404 for non-existent event", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const res = await castMvpVote(postCtx(
      { id: "non-existent", historyId: "hist-1" },
      { votedForPlayerId: "player-1" },
    ));
    expect(res.status).toBe(404);
  });

  it("returns 400 when mvp is disabled", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent({ mvpEnabled: false });
    await seedPlayer(event.id, "Alice", user.id);
    const bob = await seedPlayer(event.id, "Bob");
    const history = await seedHistory(event.id);

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: bob.id },
    ));
    expect(res.status).toBe(400);
  });

  it("returns 400 when game has not ended", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent({ dateTime: new Date(Date.now() + 3600_000), durationMinutes: 60 });
    await seedPlayer(event.id, "Alice", user.id);
    const bob = await seedPlayer(event.id, "Bob");
    const history = await seedHistory(event.id, { dateTime: new Date(Date.now() + 3600_000) });

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: bob.id },
    ));
    expect(res.status).toBe(400);
  });

  it("returns 400 when votedForPlayerId and votedForName are both missing", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent();
    await seedPlayer(event.id, "Alice", user.id);
    const history = await seedHistory(event.id);

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      {},
    ));
    expect(res.status).toBe(400);
  });

  it("returns 400 when target player by ID is not found", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent();
    await seedPlayer(event.id, "Alice", user.id);
    const history = await seedHistory(event.id);

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: "non-existent" },
    ));
    expect(res.status).toBe(400);
  });
});

// ─── GET /api/events/[id]/history/[historyId]/mvp ───────────────────────────

describe("GET mvp", () => {
  it("returns null mvp when no votes", async () => {
    const event = await seedEvent();
    const history = await seedHistory(event.id);

    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.mvp).toBeNull();
    expect(body.isVotingOpen).toBe(true);
    expect(body.hasVoted).toBeNull();
  });

  it("returns correct MVP with votes", async () => {
    const event = await seedEvent();
    const alice = await seedPlayer(event.id, "Alice");
    const bob = await seedPlayer(event.id, "Bob");
    const charlie = await seedPlayer(event.id, "Charlie");
    const history = await seedHistory(event.id);

    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id,
        voterPlayerId: alice.id, voterName: "Alice",
        votedForPlayerId: bob.id, votedForName: "Bob",
      },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id,
        voterPlayerId: charlie.id, voterName: "Charlie",
        votedForPlayerId: bob.id, votedForName: "Bob",
      },
    });

    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const body = await res.json();
    expect(body.mvp).toHaveLength(1);
    expect(body.mvp[0].playerName).toBe("Bob");
    expect(body.mvp[0].voteCount).toBe(2);
  });

  it("returns co-MVPs on tie", async () => {
    const event = await seedEvent();
    const alice = await seedPlayer(event.id, "Alice");
    const bob = await seedPlayer(event.id, "Bob");
    const charlie = await seedPlayer(event.id, "Charlie");
    const history = await seedHistory(event.id);

    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id,
        voterPlayerId: alice.id, voterName: "Alice",
        votedForPlayerId: bob.id, votedForName: "Bob",
      },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id,
        voterPlayerId: bob.id, voterName: "Bob",
        votedForPlayerId: charlie.id, votedForName: "Charlie",
      },
    });

    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const body = await res.json();
    expect(body.mvp).toHaveLength(2);
    const names = body.mvp.map((m: any) => m.playerName).sort();
    expect(names).toEqual(["Bob", "Charlie"]);
  });

  it("returns hasVoted for authenticated user", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent();
    const alice = await seedPlayer(event.id, "Alice", user.id);
    const bob = await seedPlayer(event.id, "Bob");
    const history = await seedHistory(event.id);

    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id,
        voterPlayerId: alice.id, voterName: "Alice",
        votedForPlayerId: bob.id, votedForName: "Bob",
      },
    });

    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const body = await res.json();
    expect(body.hasVoted).toBe(true);
  });

  it("returns isVotingOpen=false after 7 days", async () => {
    const event = await seedEvent({ dateTime: new Date(Date.now() - 8 * 86400_000) });
    const history = await seedHistory(event.id, {
      dateTime: new Date(Date.now() - 8 * 86400_000),
      createdAt: new Date(Date.now() - 8 * 86400_000),
    });

    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const body = await res.json();
    expect(body.isVotingOpen).toBe(false);
  });

  it("returns isVotingOpen=true after recurrence reset (event.dateTime is future, history.dateTime is past)", async () => {
    // After recurrence reset: event.dateTime advances to next week, but history.dateTime is the old game time
    const event = await seedEvent({ dateTime: new Date(Date.now() + 7 * 86400_000) });
    const history = await seedHistory(event.id, {
      dateTime: new Date(Date.now() - 3600_000), // game was 1h ago
    });

    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const body = await res.json();
    expect(body.isVotingOpen).toBe(true);
  });

  it("returns participants from teamsSnapshot", async () => {
    const event = await seedEvent();
    const history = await seedHistory(event.id);

    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const body = await res.json();
    expect(body.participants).toBeDefined();
    expect(body.participants.map((p: any) => p.name).sort()).toEqual(["Alice", "Bob", "Charlie", "Dave"]);
    // All participants have voteCount=0 when no votes
    body.participants.forEach((p: any) => {
      expect(p).toHaveProperty("voteCount");
      expect(p.voteCount).toBe(0);
    });
  });

  it("includes voteCount for each participant when votes exist", async () => {
    const event = await seedEvent();
    const alice = await seedPlayer(event.id, "Alice");
    const bob = await seedPlayer(event.id, "Bob");
    const charlie = await seedPlayer(event.id, "Charlie");
    await seedPlayer(event.id, "Dave");
    const history = await seedHistory(event.id);

    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id,
        voterPlayerId: alice.id, voterName: "Alice",
        votedForPlayerId: bob.id, votedForName: "Bob",
      },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id,
        voterPlayerId: charlie.id, voterName: "Charlie",
        votedForPlayerId: bob.id, votedForName: "Bob",
      },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id,
        voterPlayerId: bob.id, voterName: "Bob",
        votedForPlayerId: charlie.id, votedForName: "Charlie",
      },
    });

    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const body = await res.json();

    const getByName = (name: string) => body.participants.find((p: any) => p.name === name);
    expect(getByName("Bob")!.voteCount).toBe(2);
    expect(getByName("Charlie")!.voteCount).toBe(1);
    expect(getByName("Alice")!.voteCount).toBe(0);
    expect(getByName("Dave")!.voteCount).toBe(0);
  });

  it("returns 404 for non-existent event", async () => {
    const res = await getMvp(getCtx({ id: "non-existent", historyId: "hist-1" }));
    expect(res.status).toBe(404);
  });

  it("returns 404 for non-existent history", async () => {
    const event = await seedEvent();
    const res = await getMvp(getCtx({ id: event.id, historyId: "non-existent" }));
    expect(res.status).toBe(404);
  });

  it("returns isVotingOpen=false when game has not ended", async () => {
    const event = await seedEvent({ dateTime: new Date(Date.now() + 3600_000) });
    const history = await seedHistory(event.id, { dateTime: new Date(Date.now() + 3600_000) });
    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const body = await res.json();
    expect(body.isVotingOpen).toBe(false);
  });

  it("returns isVotingOpen=false when newer game exists", async () => {
    const event = await seedEvent({ dateTime: new Date(Date.now() - 2 * 86400_000) });
    const history = await seedHistory(event.id, { dateTime: new Date(Date.now() - 2 * 86400_000) });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() - 86400_000),
        teamOneName: "A",
        teamTwoName: "B",
        status: "played",
      },
    });
    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const body = await res.json();
    expect(body.isVotingOpen).toBe(false);
  });

  it("returns isVotingOpen=false when history status is not played", async () => {
    const event = await seedEvent({ dateTime: new Date(Date.now() - 3600_000) });
    const history = await seedHistory(event.id, { dateTime: new Date(Date.now() - 3600_000), status: "cancelled" });
    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const body = await res.json();
    expect(body.isVotingOpen).toBe(false);
  });

  it("returns isVotingOpen=false when mvpEnabled is false", async () => {
    const event = await seedEvent({ dateTime: new Date(Date.now() - 3600_000), mvpEnabled: false });
    const history = await seedHistory(event.id, { dateTime: new Date(Date.now() - 3600_000) });
    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const body = await res.json();
    expect(body.isVotingOpen).toBe(false);
  });

  it("returns hasVoted=null for anonymous user", async () => {
    const event = await seedEvent();
    const history = await seedHistory(event.id);
    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const body = await res.json();
    expect(body.hasVoted).toBeNull();
  });

  it("returns hasVoted=null when user did not play in the game", async () => {
    const user = await seedUser("Unknown");
    mockAuth(user.id, "Unknown");
    const event = await seedEvent();
    const history = await seedHistory(event.id);
    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const body = await res.json();
    expect(body.hasVoted).toBeNull();
  });

  it("returns hasVoted=null for admin who did not play", async () => {
    const admin = await seedUser("Admin");
    mockAuth(admin.id, "Admin");
    const event = await seedEvent();
    // Admin has a Player record for the event but is NOT in the teamsSnapshot
    await seedPlayer(event.id, "Admin", admin.id);
    const history = await seedHistory(event.id);
    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const body = await res.json();
    expect(body.hasVoted).toBeNull();
  });

  it("returns empty participants when teamsSnapshot is missing", async () => {
    const event = await seedEvent();
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date(),
        teamOneName: "A",
        teamTwoName: "B",
      },
    });
    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    const body = await res.json();
    expect(body.participants).toEqual([]);
  });
});

describe("POST mvp-vote (name-based)", () => {
  it("accepts name-based vote when Player records are gone (post-reset)", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    // Event dateTime is in the future (post-reset), but history is from the past game
    const event = await seedEvent({ dateTime: new Date(Date.now() + 7 * 86400_000) });
    // Create player record for voter (Alice) — she re-enrolled for next game
    await seedPlayer(event.id, "Alice", user.id);
    const history = await seedHistory(event.id, {
      dateTime: new Date(Date.now() - 3600_000),
    });

    // Vote for Bob by name (no Player record for Bob after reset)
    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: "name:Bob" },
    ));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.vote.votedForName).toBe("Bob");
  });

  it("rejects name-based self-vote", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent({ dateTime: new Date(Date.now() + 7 * 86400_000) });
    await seedPlayer(event.id, "Alice", user.id);
    const history = await seedHistory(event.id, {
      dateTime: new Date(Date.now() - 3600_000),
    });

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: "name:Alice" },
    ));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/yourself/i);
  });

  it("allows vote when voter has no Player record (linked EventPlayer after reset)", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent({ dateTime: new Date(Date.now() + 7 * 86400_000) });
    // No legacy Player records — the voter's account is linked on EventPlayer.
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: user.id } });
    const history = await seedHistory(event.id, {
      dateTime: new Date(Date.now() - 3600_000),
    });

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: "name:Bob" },
    ));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.vote.votedForName).toBe("Bob");
  });

  it("rejects a name-based vote for a name only the frozen snapshot still carries", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent({ dateTime: new Date(Date.now() + 7 * 86400_000) });
    // The Game is the durable occurrence and has no active participant left (a
    // purge/merge of its only player): the purged name survives only in the
    // frozen snapshot, so it must not be an MVP target.
    const game = await prisma.game.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() - 3600_000),
        status: "played",
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
      },
    });
    const alice = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: user.id } });
    // Alice played (durable row): the voter seat is row-based. The ghost
    // exists only in the frozen snapshot and must not be an MVP target.
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: alice.id, team: "Ninjas", slot: 0, order: 0, status: "active" },
    });
    const history = await seedHistory(event.id, {
      dateTime: game.dateTime,
      teamsSnapshot: JSON.stringify([
        { team: "Ninjas", players: [{ name: "Alice", order: 0 }] },
        { team: "Gunas", players: [{ name: "Ghost Gary", order: 0 }] },
      ]),
    });

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: "name:Ghost Gary" },
    ));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/not found/i);
  });

  it("rejects name-based vote for unknown player", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent({ dateTime: new Date(Date.now() + 7 * 86400_000) });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: user.id } });
    const history = await seedHistory(event.id, {
      dateTime: new Date(Date.now() - 3600_000),
    });

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: "name:Unknown" },
    ));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/not found/i);
  });
});

// ─── GET /api/events/[id]/history/[historyId]/mvp — candidates source ────────

describe("GET mvp — candidates from teamsSnapshot", () => {
  it("returns all players from teamsSnapshot including anonymous (no Player record)", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent();
    await seedPlayer(event.id, "Alice", user.id);
    // "AnonPlayer" has no Player record — only exists in teamsSnapshot
    const history = await seedHistory(event.id, {
      teamsSnapshot: JSON.stringify([
        { team: "Ninjas", players: [{ name: "Alice", order: 0 }, { name: "AnonPlayer", order: 1 }] },
        { team: "Gunas", players: [{ name: "Bob", order: 0 }] },
      ]),
    });

    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    const names = body.participants.map((p: { name: string }) => p.name);
    expect(names).toContain("AnonPlayer");
    expect(names).toContain("Alice");
    expect(names).toContain("Bob");
    // AnonPlayer should have a name-based ID
    const anon = body.participants.find((p: { name: string }) => p.name === "AnonPlayer");
    expect(anon.id).toBe("name:AnonPlayer");
  });

  it("returns players who left the event after the game", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent();
    await seedPlayer(event.id, "Alice", user.id);
    // "LeftPlayer" was in the game but has since been removed from event
    const history = await seedHistory(event.id, {
      teamsSnapshot: JSON.stringify([
        { team: "Ninjas", players: [{ name: "Alice", order: 0 }, { name: "LeftPlayer", order: 1 }] },
        { team: "Gunas", players: [{ name: "Bob", order: 0 }] },
      ]),
    });
    // LeftPlayer has no Player record (removed from event)

    const res = await getMvp(getCtx({ id: event.id, historyId: history.id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    const names = body.participants.map((p: { name: string }) => p.name);
    expect(names).toContain("LeftPlayer");
  });

  it("allows voting for anonymous players by name-based ID", async () => {
    const user = await seedUser("Alice");
    mockAuth(user.id, "Alice");
    const event = await seedEvent();
    await seedPlayer(event.id, "Alice", user.id);
    const history = await seedHistory(event.id, {
      teamsSnapshot: JSON.stringify([
        { team: "Ninjas", players: [{ name: "Alice", order: 0 }] },
        { team: "Gunas", players: [{ name: "AnonPlayer", order: 0 }] },
      ]),
    });

    const res = await castMvpVote(postCtx(
      { id: event.id, historyId: history.id },
      { votedForPlayerId: "name:AnonPlayer" },
    ));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.vote.votedForName).toBe("AnonPlayer");
  });
});
