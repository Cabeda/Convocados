/**
 * #2147 — the personal calendar feed must agree with My Games.
 *
 * Membership is the ADR 0016 identity (EventPlayer + a live GameParticipant).
 * The legacy Player row is written by older join paths only: accepting an
 * invite creates EventPlayer/GameParticipant/EventFollow and no Player, so the
 * game was silently absent from the feed; and `Player.archivedAt` was not
 * filtered, so a game the player left stayed in it.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import type * as AuthHelpers from "~/lib/auth.helpers.server";

vi.mock("~/lib/logger.server", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("~/lib/notificationQueue.server", () => ({
  enqueueNotification: vi.fn().mockResolvedValue(undefined),
  drainNotificationQueue: vi.fn().mockResolvedValue(undefined),
  deliverInviteNotification: vi.fn().mockResolvedValue({ email: false, webPush: false, appPush: false }),
}));
vi.mock("~/lib/webhook.server", () => ({ fireWebhooks: vi.fn().mockResolvedValue(undefined) }));
vi.mock("~/lib/payments.server", () => ({ syncPaymentsForEvent: vi.fn().mockResolvedValue(undefined) }));
vi.mock("~/lib/eventLog.server", () => ({ logEvent: vi.fn().mockResolvedValue(undefined) }));
vi.mock("~/lib/auth.helpers.server", async (orig) => ({
  ...(await orig<typeof AuthHelpers>()),
  getSession: vi.fn(),
  checkEventAdmin: vi.fn().mockResolvedValue(false),
  checkOwnership: vi.fn().mockResolvedValue({ isOwner: false, isAdmin: false }),
}));

import { GET as getUserCalendar } from "~/pages/api/users/[id]/calendar.ics";
import { createPlayerInvite, acceptPlayerInvite } from "~/lib/invite.server";
import { archiveAndLeave } from "~/lib/leave.server";
import { upsertEventPlayerForRoster, upsertGameParticipantForRoster } from "~/lib/rosterCore.server";

function ctx(params: Record<string, string>, queryString: string) {
  const urlStr = `http://localhost/api/test?${queryString}`;
  const request = new Request(urlStr, { method: "GET" });
  return { request, params, url: new URL(urlStr) } as any;
}

async function seedUser(id: string, name: string) {
  return prisma.user.create({ data: { id, name, email: `${id}@calendar.test`, emailVerified: true } });
}

async function seedEventWithGame(ownerId: string, dateTime = new Date(Date.now() + 48 * 3600_000)) {
  const event = await prisma.event.create({
    data: { title: `Game ${Math.random().toString(36).slice(2, 7)}`, location: "Pitch", dateTime, ownerId, maxPlayers: 5 },
  });
  const game = await prisma.game.create({ data: { eventId: event.id, dateTime } });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
  return { event, gameId: game.id };
}

async function feedFor(userId: string): Promise<string> {
  const token = await prisma.calendarToken.create({
    data: { token: `feed-${userId}-${Math.random().toString(36).slice(2, 9)}`, userId, scope: "user" },
  });
  const res = await getUserCalendar(ctx({ id: userId }, `token=${token.token}`));
  expect(res.status).toBe(200);
  return res.text();
}

beforeEach(async () => {
  vi.clearAllMocks();
  for (const model of [
    prisma.calendarToken, prisma.playerInvite, prisma.rsvp, prisma.eventFollow,
    prisma.gameParticipant, prisma.gamePayment, prisma.game, prisma.eventPlayer,
    prisma.player, prisma.event, prisma.user,
  ]) {
    await (model as { deleteMany: () => Promise<unknown> }).deleteMany();
  }
  await seedUser("u-owner", "Owner");
});

describe("personal calendar feed membership", () => {
  it("lists a game joined only through acceptPlayerInvite", async () => {
    const invitee = await seedUser("u-invitee", "Invitee");
    const { event, gameId } = await seedEventWithGame("u-owner");

    const invite = await createPlayerInvite({
      eventId: event.id,
      gameId,
      inviteeUserId: invitee.id,
      invitedByUserId: "u-owner",
      origin: "https://convocados.test",
      delivery: "link-only",
    });
    await acceptPlayerInvite({
      token: invite.token,
      userId: invitee.id,
      eventId: event.id,
      gameId,
      maxPlayers: 5,
    });

    // The accept path writes the ADR 0016 identity, never a legacy Player row.
    expect(await prisma.player.count({ where: { eventId: event.id, userId: invitee.id } })).toBe(0);
    const ep = await prisma.eventPlayer.findFirst({ where: { eventId: event.id, userId: invitee.id } });
    expect(ep).not.toBeNull();
    expect(await prisma.gameParticipant.count({ where: { gameId, eventPlayerId: ep!.id, archivedAt: null } })).toBe(1);

    const body = await feedFor(invitee.id);
    expect(body).toContain(`UID:${event.id}@convocados`);
  });

  it("drops a game the player left even though the legacy Player row remains", async () => {
    const alice = await seedUser("u-alice", "Alice");
    const { event, gameId } = await seedEventWithGame("u-owner");

    const player = await prisma.player.create({
      data: { name: "Alice", eventId: event.id, userId: alice.id, order: 0 },
    });
    const ep = await upsertEventPlayerForRoster(event.id, { name: "Alice", userId: alice.id, user: { id: alice.id, name: "Alice" } }, prisma);
    await upsertGameParticipantForRoster({ gameId, eventPlayerId: ep.id, status: "active" });

    // Sanity: the live roster lists the game before leaving.
    expect(await feedFor(alice.id)).toContain(`UID:${event.id}@convocados`);

    await archiveAndLeave({ eventId: event.id, playerId: player.id, name: "Alice", actor: { kind: "self", userId: alice.id } });

    // The row is soft-archived, not deleted — the feed must filter it.
    expect(await prisma.player.count({ where: { eventId: event.id, userId: alice.id, archivedAt: { not: null } } })).toBe(1);

    const body = await feedFor(alice.id);
    expect(body).not.toContain(`UID:${event.id}@convocados`);
  });

  it("keeps listing a game joined through a legacy Player row", async () => {
    const alice = await seedUser("u-alice", "Alice");
    const { event } = await seedEventWithGame("u-owner");
    await prisma.player.create({ data: { name: "Alice", eventId: event.id, userId: alice.id, order: 0 } });

    expect(await feedFor(alice.id)).toContain(`UID:${event.id}@convocados`);
  });

  it("counts an owned game joined on the roster only once", async () => {
    const alice = await seedUser("u-alice", "Alice");
    const { event, gameId } = await seedEventWithGame(alice.id);
    const ep = await upsertEventPlayerForRoster(event.id, { name: "Alice", userId: alice.id, user: { id: alice.id, name: "Alice" } }, prisma);
    await upsertGameParticipantForRoster({ gameId, eventPlayerId: ep.id, status: "active" });

    const body = await feedFor(alice.id);
    expect((body.match(/BEGIN:VEVENT/g) || []).length).toBe(1);
  });

  it("excludes past games", async () => {
    const alice = await seedUser("u-alice", "Alice");
    const { event, gameId } = await seedEventWithGame("u-owner", new Date(Date.now() - 48 * 3600_000));
    const ep = await upsertEventPlayerForRoster(event.id, { name: "Alice", userId: alice.id, user: { id: alice.id, name: "Alice" } }, prisma);
    await upsertGameParticipantForRoster({ gameId, eventPlayerId: ep.id, status: "active" });

    const body = await feedFor(alice.id);
    expect(body).not.toContain(`UID:${event.id}@convocados`);
  });

  it("excludes an archived event the player joined", async () => {
    const alice = await seedUser("u-alice", "Alice");
    const { event, gameId } = await seedEventWithGame("u-owner");
    const ep = await upsertEventPlayerForRoster(event.id, { name: "Alice", userId: alice.id, user: { id: alice.id, name: "Alice" } }, prisma);
    await upsertGameParticipantForRoster({ gameId, eventPlayerId: ep.id, status: "active" });
    await prisma.event.update({ where: { id: event.id }, data: { archivedAt: new Date() } });

    const body = await feedFor(alice.id);
    expect(body).not.toContain(`UID:${event.id}@convocados`);
  });

  it("excludes an archived event the user owns", async () => {
    const alice = await seedUser("u-alice", "Alice");
    const { event } = await seedEventWithGame(alice.id);
    await prisma.event.update({ where: { id: event.id }, data: { archivedAt: new Date() } });

    const body = await feedFor(alice.id);
    expect(body).not.toContain(`UID:${event.id}@convocados`);
  });
});
