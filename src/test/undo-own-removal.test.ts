/**
 * #1910 — the removal answer hands out an `undo` token (leave, the x), but undo-remove answered 403 to anyone who was
 * not the organizer: a player who left by mistake saw "Undo" and the server refused. A token is only handed to people it
 * will work for, and a player may always take their own place back.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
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
  checkOwnership: vi.fn(),
}));

import { getSession, checkOwnership } from "~/lib/auth.helpers.server";
import { POST as leaveRoute } from "~/pages/api/events/[id]/leave";
import { DELETE as playersDelete } from "~/pages/api/events/[id]/players";
import { POST as undoRoute } from "~/pages/api/events/[id]/undo-remove";

function req(url: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  headers.set("host", "convocados.test");
  return new Request(url, { ...init, headers });
}

/** Signed in as `userId`; `owner` says whether the organizer check passes for them. */
function actAs(userId: string | null, owner = false) {
  const session = userId ? ({ user: { id: userId, email: `${userId}@t.com`, name: userId } } as any) : null;
  vi.mocked(getSession).mockResolvedValue(session);
  vi.mocked(checkOwnership).mockResolvedValue({ isOwner: owner, isAdmin: false, session } as any);
}

let event: { id: string; currentGameId: string };

beforeEach(async () => {
  await resetApiRateLimitStore();
  await resetRateLimitStore();
  vi.clearAllMocks();
  for (const model of [
    prisma.rsvp, prisma.eventFollow, prisma.gameParticipant, prisma.eventPlayer, prisma.teamMember,
    prisma.teamResult, prisma.player, prisma.game, prisma.event, prisma.user,
  ]) {
    await (model as { deleteMany: () => Promise<unknown> }).deleteMany();
  }
  for (const id of ["u-owner", "u-alice", "u-bob"]) {
    await prisma.user.create({ data: { id, name: id, email: `${id}@t.com`, emailVerified: true } });
  }
  const dateTime = new Date(Date.now() + 7 * 86400_000);
  const created = await prisma.event.create({
    data: { title: "Ninjas", location: "Pitch", dateTime, ownerId: "u-owner", maxPlayers: 5 },
  });
  const game = await prisma.game.create({ data: { eventId: created.id, dateTime } });
  await prisma.event.update({ where: { id: created.id }, data: { currentGameId: game.id } });
  event = { id: created.id, currentGameId: game.id };
});

/** `epUserId` defaults to the account link; pass null for the gameDualWrite shape: an unlinked EventPlayer, a linked Player. */
async function seedOnRoster(name: string, userId: string | null, order: number, epUserId: string | null | undefined = userId) {
  await prisma.player.create({ data: { eventId: event.id, name, userId, order } });
  const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name, userId: epUserId } });
  await prisma.gameParticipant.create({ data: { gameId: event.currentGameId, eventPlayerId: ep.id, order } });
  return ep.id;
}

const leave = () =>
  leaveRoute({ params: { id: event.id }, request: req(`http://x/api/events/${event.id}/leave`, { method: "POST" }) } as any);

const clickX = (epId: string) =>
  playersDelete({
    params: { id: event.id },
    request: req(`http://x/api/events/${event.id}/players`, { method: "DELETE", body: JSON.stringify({ playerId: epId }) }),
  } as any);

const undo = (body: Record<string, unknown>) =>
  undoRoute({
    params: { id: event.id },
    request: req(`http://x/api/events/${event.id}/undo-remove`, { method: "POST", body: JSON.stringify({ removedAt: Date.now(), ...body }) }),
  } as any);

describe("undo of a removal", () => {
  it("lets a player who left take their own place back", async () => {
    await seedOnRoster("alice", "u-alice", 0);
    actAs("u-alice");
    const left = await (await leave()).json();
    expect(left.undo).toMatchObject({ name: "alice", userId: "u-alice" });

    const res = await undo(left.undo);
    expect(res.status).toBe(200);
    const back = await prisma.player.findFirst({ where: { eventId: event.id, name: "alice", archivedAt: null } });
    expect(back?.userId).toBe("u-alice");
  });

  it("takes the identity the way leave does: a linked Player row counts when the EventPlayer carries no account", async () => {
    await seedOnRoster("alice", "u-alice", 0, null);
    actAs("u-alice");
    const left = await (await leave()).json();
    expect(left.undo).toMatchObject({ userId: "u-alice" });
    expect((await undo(left.undo)).status).toBe(200);
  });

  it("does not let a player the organizer removed put themselves back, even inside the minute", async () => {
    const bob = await seedOnRoster("bob", "u-bob", 0);
    actAs("u-owner", true);
    await clickX(bob);

    actAs("u-bob");
    expect((await undo({ name: "bob", order: 0, userId: "u-bob" })).status).toBe(403);
  });

  it("still lets a player undo their own leave after an organizer once removed and restored them", async () => {
    const bob = await seedOnRoster("bob", "u-bob", 0);
    actAs("u-owner", true);
    const removed = await (await clickX(bob)).json();
    expect((await undo(removed.undo)).status).toBe(200);

    actAs("u-bob");
    const left = await (await leave()).json();
    expect((await undo(left.undo)).status).toBe(200);
  });

  it("does not let a removed player wipe the organizer's mark by calling leave first", async () => {
    const bob = await seedOnRoster("bob", "u-bob", 0);
    actAs("u-owner", true);
    await clickX(bob);

    actAs("u-bob");
    await leave(); // Bob is no longer on the roster; whatever leave answers, it must not turn the removal into his own
    expect((await undo({ name: "bob", order: 0, userId: "u-bob" })).status).toBe(403);
  });

  it("counts the minute on the server's clock, not the client's removedAt", async () => {
    const alice = await seedOnRoster("alice", "u-alice", 0);
    actAs("u-alice");
    const left = await (await leave()).json();
    await prisma.rsvp.updateMany({ where: { eventPlayerId: alice }, data: { respondedAt: new Date(Date.now() - 120_000) } });
    expect((await undo({ ...left.undo, removedAt: Date.now() })).status).toBe(403);
  });

  it("does not let a player undo someone else's removal, or link an account that is not theirs", async () => {
    await seedOnRoster("bob", "u-bob", 0);
    actAs("u-owner", true);
    const removed = await (await clickX((await prisma.eventPlayer.findFirstOrThrow({ where: { eventId: event.id, name: "bob" } })).id)).json();

    actAs("u-alice");
    expect((await undo(removed.undo)).status).toBe(403);
    expect((await undo({ name: "alice", order: 0, userId: "u-bob" })).status).toBe(403);
  });

  it("does not take a self-undo from someone who was never on this event", async () => {
    actAs("u-alice");
    expect((await undo({ name: "alice", order: 0, userId: "u-alice" })).status).toBe(403);
  });

  it("keeps the organizer's undo, and an anonymous caller's 403", async () => {
    const bob = await seedOnRoster("bob", "u-bob", 0);
    actAs("u-owner", true);
    const removed = await (await clickX(bob)).json();
    expect((await undo(removed.undo)).status).toBe(200);

    actAs(null);
    expect((await undo({ name: "carol", order: 0, userId: null })).status).toBe(403);
  });
});

describe("the undo token in the removal answer", () => {
  it("goes to the organizer and to the player who left, and to nobody it would not work for", async () => {
    const guest = await seedOnRoster("guest", null, 0);
    actAs("u-owner", true);
    expect((await (await clickX(guest)).json()).undo).toMatchObject({ name: "guest" });

    const guest2 = await seedOnRoster("guest2", null, 1);
    actAs("u-bob");
    const byStranger = await (await clickX(guest2)).json();
    expect(byStranger.ok).toBe(true);
    expect(byStranger.undo).toBeNull();
  });
});
