import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { applyRosterChange } from "~/lib/applyRosterChange.server";

vi.mock("~/lib/email.server", () => ({
  sendGameInvite: vi.fn(),
  sendPlayerJoinedOwnerNotification: vi.fn(),
  sendPlayerInviteToRegister: vi.fn(),
}));

// Mock auth (same pattern as eventAccess-api.test.ts)
vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn().mockResolvedValue(null),
  checkOwnership: vi.fn().mockResolvedValue({ isOwner: false, isAdmin: false, session: null }),
  checkEventAdmin: vi.fn().mockResolvedValue(false),
}));

import { getSession } from "~/lib/auth.helpers.server";
import { GET as listBans, POST as banUser, DELETE as unbanUser } from "~/pages/api/events/[id]/access/bans";
import { POST as directRosterAdd } from "~/pages/api/events/[id]/roster";
import { POST as claimPlayerRoute } from "~/pages/api/events/[id]/claim-player";
import { POST as priorityConfirm } from "~/pages/api/events/[id]/priority/confirm";
import { POST as inviteAccept } from "~/pages/api/invite/[token]";
import { POST as rsvpAnswer } from "~/pages/api/events/[id]/rsvp";

const mockGetSession = vi.mocked(getSession);

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

function ctx(params: Record<string, string>, body?: unknown, method?: string) {
  const request = new Request("http://localhost/api/test", {
    method: method ?? (body !== undefined ? "POST" : "GET"),
    headers: { "content-type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { request, params } as any;
}

function sessionFor(userId: string, name = "User") {
  mockGetSession.mockResolvedValue({ user: { id: userId, name } } as any);
}

async function seedUser(id: string, name: string) {
  return prisma.user.create({
    data: { id, name, email: `${id}@test.com`, emailVerified: true },
  });
}

async function seedEvent(ownerId: string) {
  const event = await prisma.event.create({
    data: {
      title: "Ban Test",
      location: "Pitch A",
      dateTime: new Date(Date.now() + 86400_000),
      ownerId,
      maxPlayers: 10,
    },
  });
  const game = await prisma.game.create({ data: { eventId: event.id, dateTime: event.dateTime } });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
  return { event, game };
}

async function loadEvent(eventId: string) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    include: { players: { where: { archivedAt: null }, orderBy: { order: "asc" } } },
  });
  if (!event) throw new Error("seed event missing");
  return event;
}

async function seedOnRoster(eventId: string, gameId: string, userId: string, name: string) {
  const player = await prisma.player.create({
    data: { eventId, name, order: 0, userId },
  });
  const ep = await prisma.eventPlayer.create({ data: { eventId, name, userId } });
  const participant = await prisma.gameParticipant.create({
    data: { gameId, eventPlayerId: ep.id, status: "active", order: 0 },
  });
  return { player, ep, participant };
}

beforeEach(async () => {
  vi.clearAllMocks();
  await resetApiRateLimitStore();
  await prisma.eventBan.deleteMany();
  await prisma.notificationJob.deleteMany();
  await prisma.playerInvite.deleteMany();
  await prisma.priorityConfirmation.deleteMany();
  await prisma.rsvp.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.player.deleteMany();
  await prisma.eventFollow.deleteMany();
  await prisma.game.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
  mockGetSession.mockResolvedValue(null);
});

describe("Event owner ban API", () => {
  it("bans by email (owner only), removes them from the roster, and lists/unbans", async () => {
    const owner = await seedUser("owner1", "Owner");
    const trouble = await seedUser("trouble1", "Trouble");
    const { event, game } = await seedEvent(owner.id);
    const { participant } = await seedOnRoster(event.id, game.id, trouble.id, "Trouble");

    sessionFor(owner.id, "Owner");
    const res = await banUser(ctx({ id: event.id }, { email: trouble.email }));
    expect(res.status).toBe(201);

    const ban = await prisma.eventBan.findFirst({ where: { eventId: event.id, userId: trouble.id } });
    expect(ban).toBeTruthy();

    const after = await prisma.gameParticipant.findUnique({ where: { id: participant.id } });
    expect(after?.archivedAt).toBeTruthy();

    const listRes = await listBans(ctx({ id: event.id }));
    expect(listRes.status).toBe(200);
    const list = await listRes.json();
    expect(list).toEqual([expect.objectContaining({ userId: trouble.id, email: trouble.email })]);

    const unbanRes = await unbanUser(ctx({ id: event.id }, { userId: trouble.id }, "DELETE"));
    expect(unbanRes.status).toBe(200);
    expect(await prisma.eventBan.count({ where: { eventId: event.id } })).toBe(0);
  });

  it("rejects bans from non-owners and unauthenticated callers", async () => {
    const owner = await seedUser("owner1", "Owner");
    const trouble = await seedUser("trouble1", "Trouble");
    const { event } = await seedEvent(owner.id);

    sessionFor(trouble.id, "Trouble");
    expect((await banUser(ctx({ id: event.id }, { email: trouble.email }))).status).toBe(403);

    mockGetSession.mockResolvedValue(null);
    expect((await banUser(ctx({ id: event.id }, { email: trouble.email }))).status).toBe(403);
  });

  it("rejects unknown emails and banning the owner", async () => {
    const owner = await seedUser("owner1", "Owner");
    const { event } = await seedEvent(owner.id);
    sessionFor(owner.id, "Owner");

    expect((await banUser(ctx({ id: event.id }, { email: "ghost@test.com" }))).status).toBe(404);
    expect((await banUser(ctx({ id: event.id }, { email: owner.email }))).status).toBe(400);
  });
});

describe("Event ban enforcement", () => {
  it("blocks a banned account from joining itself (POST /players seam)", async () => {
    const owner = await seedUser("owner1", "Owner");
    const trouble = await seedUser("trouble1", "Trouble");
    const { event } = await seedEvent(owner.id);
    await prisma.eventBan.create({ data: { eventId: event.id, userId: trouble.id } });

    const result = await applyRosterChange({
      eventId: event.id,
      origin: "http://localhost",
      session: { user: { id: trouble.id, name: "Trouble" } },
      senderClientId: trouble.id,
      body: { name: "Trouble", linkToAccount: true },
      event: await loadEvent(event.id),
    });

    expect(result.status).toBe(403);
    expect(result.body.code).toBe("EVENT_BANNED");
    expect(await prisma.player.count({ where: { eventId: event.id, userId: trouble.id } })).toBe(0);
  });

  it("blocks adding a banned user by email, and a banned signed-in user adding a name", async () => {
    const owner = await seedUser("owner1", "Owner");
    const trouble = await seedUser("trouble1", "Trouble");
    const { event } = await seedEvent(owner.id);
    await prisma.eventBan.create({ data: { eventId: event.id, userId: trouble.id } });

    const byEmail = await applyRosterChange({
      eventId: event.id,
      origin: "http://localhost",
      session: { user: { id: owner.id, name: "Owner" } },
      senderClientId: owner.id,
      body: { email: trouble.email },
      event: await loadEvent(event.id),
    });
    expect(byEmail.status).toBe(403);
    expect(byEmail.body.code).toBe("EVENT_BANNED");

    const byName = await applyRosterChange({
      eventId: event.id,
      origin: "http://localhost",
      session: { user: { id: trouble.id, name: "Trouble" } },
      senderClientId: trouble.id,
      body: { name: "Some Alias" },
      event: await loadEvent(event.id),
    });
    expect(byName.status).toBe(403);
  });

  it("blocks the direct-add roster route, claim-player, priority confirm, and invite accept for banned accounts", async () => {
    const owner = await seedUser("owner1", "Owner");
    const trouble = await seedUser("trouble1", "Trouble");
    const { event, game } = await seedEvent(owner.id);
    await prisma.eventBan.create({ data: { eventId: event.id, userId: trouble.id } });

    // Direct add by userId (owner acting)
    sessionFor(owner.id, "Owner");
    const direct = await directRosterAdd(ctx({ id: event.id }, { userId: trouble.id }));
    expect(direct.status).toBe(403);

    // Claim a guest row while banned
    const guestPlayer = await prisma.player.create({
      data: { eventId: event.id, name: "Guest Row", order: 5, userId: null },
    });
    sessionFor(trouble.id, "Trouble");
    const claim = await claimPlayerRoute(ctx({ id: event.id }, { playerId: guestPlayer.id }));
    expect(claim.status).toBe(403);

    // Priority confirm while banned (ban check precedes spot logic)
    const confirm = await priorityConfirm(ctx({ id: event.id }, {}));
    expect(confirm.status).toBe(403);

    // Guest-invite accept while signed in as the banned account
    const shell = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Invited Guest" } });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: shell.id, status: "pending", order: 0 },
    });
    await prisma.playerInvite.create({
      data: { gameId: game.id, eventPlayerId: shell.id, invitedByUserId: owner.id, token: "ban-test-token" },
    });
    const accept = await inviteAccept(
      ctx({ token: "ban-test-token" }, { action: "accept", asGuest: true }),
    );
    expect(accept.status).toBe(403);

    // RSVP "yes" while banned is refused; "no" (leave semantics) still works.
    expect((await rsvpAnswer(ctx({ id: event.id }, { status: "yes" }))).status).toBe(403);
    expect((await rsvpAnswer(ctx({ id: event.id }, { status: "no" }))).status).toBe(200);
  });

  it("blocks a banned user from joining, then allows them to join after unban", async () => {
    const owner = await seedUser("owner1", "Owner");
    const trouble = await seedUser("trouble1", "Trouble");
    const { event } = await seedEvent(owner.id);
    await prisma.eventBan.create({ data: { eventId: event.id, userId: trouble.id } });

    const blocked = await applyRosterChange({
      eventId: event.id,
      origin: "http://localhost",
      session: { user: { id: trouble.id, name: "Trouble" } },
      senderClientId: trouble.id,
      body: { name: "Trouble", linkToAccount: true },
      event: await loadEvent(event.id),
    });
    expect(blocked.status).toBe(403);

    await prisma.eventBan.deleteMany({ where: { eventId: event.id, userId: trouble.id } });
    const allowed = await applyRosterChange({
      eventId: event.id,
      origin: "http://localhost",
      session: { user: { id: trouble.id, name: "Trouble" } },
      senderClientId: trouble.id,
      body: { name: "Trouble", linkToAccount: true },
      event: await loadEvent(event.id),
    });
    expect(allowed.status).toBe(200);
  });
});
