import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { applyRosterChange } from "~/lib/applyRosterChange.server";
import { resolveRosterTarget } from "~/lib/rosterCore.server";
import { systemUserId, isSystemUserId } from "~/lib/payerIdentity.server";
import { healSystemOwnedRosterIdentities } from "~/lib/systemIdentityHeal.server";
import { canRemoveEventPlayer } from "~/lib/eventView";

vi.mock("~/lib/auth.helpers.server");
vi.mock("~/lib/logger.server", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("~/lib/notificationQueue.server", () => ({
  enqueueNotification: vi.fn().mockResolvedValue(undefined),
  drainNotificationQueue: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("~/lib/webhook.server", () => ({
  fireWebhooks: vi.fn().mockResolvedValue(undefined),
}));

import { getSession, checkOwnership } from "~/lib/auth.helpers.server";
import { DELETE } from "~/pages/api/events/[id]/players";

async function loadEvent(eventId: string) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    include: { players: { where: { archivedAt: null }, orderBy: { order: "asc" } } },
  });
  if (!event) throw new Error("seed event missing");
  return event;
}

function deleteCtx(eventId: string, playerId: string) {
  const request = new Request("http://localhost/api/test", {
    method: "DELETE",
    headers: { "content-type": "application/json", host: "convocados.cabeda.dev" },
    body: JSON.stringify({ playerId }),
  });
  return { request, params: { id: eventId } } as any;
}

/**
 * Production report (Ninjas da Areosa, player "TF"): the roster rows the event
 * page renders for "TF" were linked to the synthetic ledger placeholder user
 * `system:<eventId>:<name>` instead of a real account, and every self-removal
 * path matches the caller by `userId === session.user.id`. With no match the
 * web hides both the Leave button and the X, and `POST /leave` answers 404
 * "You are not a player in this event." — the player is stranded on the list.
 *
 * Producer: name-based identity resolution (`resolveRosterTarget`, the auto-link
 * branch of `applyRosterChange`) picks the unique User whose normalized name
 * matches. The ledger placeholder is itself named after the player, so it wins
 * that contest and is written onto the Player/EventPlayer rows.
 * `/api/events/[id]/suggestions` already excluded these placeholders (see
 * src/test/invite-consistency.test.ts, "never resolves to a system ledger
 * placeholder user"); the roster paths did not.
 */
describe("roster identity never resolves to a synthetic ledger user", () => {
  beforeEach(async () => {
    await resetApiRateLimitStore();
    await prisma.notificationJob.deleteMany();
    await prisma.teamMember.deleteMany();
    await prisma.teamResult.deleteMany();
    await prisma.playerRating.deleteMany();
    await prisma.eventFollow.deleteMany();
    await prisma.playerPayment.deleteMany();
    await prisma.walletTransaction.deleteMany();
    await prisma.player.deleteMany();
    await prisma.eventPlayer.deleteMany();
    await prisma.gameParticipant.deleteMany();
    await prisma.rsvp.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
    vi.restoreAllMocks();
  });

  async function seedEventWithSystemUser(playerName: string) {
    const event = await prisma.event.create({
      data: {
        title: "T",
        location: "F",
        dateTime: new Date(Date.now() + 86400_000),
        teamOneName: "A",
        teamTwoName: "B",
        maxPlayers: 10,
      },
    });
    const game = await prisma.game.create({ data: { eventId: event.id, dateTime: event.dateTime } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const systemId = systemUserId(event.id, playerName);
    await prisma.user.create({
      data: { id: systemId, name: playerName, email: `${systemId}@system.local`, emailVerified: false },
    });
    return event;
  }

  it("isSystemUserId recognises ledger placeholders only", () => {
    expect(isSystemUserId(systemUserId("e1", "TF"))).toBe(true);
    expect(isSystemUserId("u_real")).toBe(false);
    expect(isSystemUserId(null)).toBe(false);
    expect(isSystemUserId(undefined)).toBe(false);
  });

  it("resolveRosterTarget treats a ledger placeholder as an anonymous roster entry", async () => {
    await seedEventWithSystemUser("TF");

    const target = await resolveRosterTarget({ name: "TF" });

    expect(target.name).toBe("TF");
    expect(target.userId).toBeNull();
    expect(target.user).toBeNull();
  });

  it("applyRosterChange never writes a ledger placeholder onto the Player row", async () => {
    const event = await seedEventWithSystemUser("TF");

    const result = await applyRosterChange({
      eventId: event.id,
      origin: "http://localhost",
      session: null,
      senderClientId: undefined,
      body: { name: "TF" },
      event: await loadEvent(event.id),
    });

    expect(result.status).toBe(200);

    const player = await prisma.player.findUnique({ where: { eventId_name: { eventId: event.id, name: "TF" } } });
    expect(player?.userId).toBeNull();
    const ep = await prisma.eventPlayer.findUnique({ where: { eventId_name: { eventId: event.id, name: "TF" } } });
    expect(ep?.userId).toBeNull();

    // A real account with the same display name still wins the unique match:
    // the placeholder must not be mistaken for the human.
    const human = await prisma.user.create({
      data: { id: "u_human", name: "TF", email: "tf@real.com", createdAt: new Date(), updatedAt: new Date() },
    });
    const later = await prisma.event.create({
      data: { title: "T2", location: "F", dateTime: new Date(Date.now() + 86400_000), teamOneName: "A", teamTwoName: "B", maxPlayers: 10 },
    });
    await prisma.user.create({
      data: { id: systemUserId(later.id, "TF"), name: "TF", email: `${systemUserId(later.id, "TF")}@system.local`, emailVerified: false },
    });
    const target = await resolveRosterTarget({ name: "TF" });
    expect(target.userId).toBe(human.id);
  });

  it("does not resolve a roster identity from a ledger placeholder's email", async () => {
    const event = await seedEventWithSystemUser("TF");
    const systemId = systemUserId(event.id, "TF");

    const result = await applyRosterChange({
      eventId: event.id,
      origin: "http://localhost",
      session: null,
      senderClientId: undefined,
      body: { name: "", email: `${systemId}@system.local` },
      event: await loadEvent(event.id),
    });

    // A placeholder email is not a registered account: the join is rejected
    // (name required) rather than linked to the synthetic user.
    expect(result.status).toBe(400);
    const player = await prisma.player.findFirst({ where: { eventId: event.id } });
    expect(player?.userId ?? null).toBeNull();
  });

  it("keeps an unlinked roster row removable by the human it names", async () => {
    const event = await seedEventWithSystemUser("TF");
    const player = await prisma.player.create({ data: { eventId: event.id, name: "TF", order: 0 } });

    expect(canRemoveEventPlayer("u_anyone", { ownerId: null, isPublic: false, isAdmin: false }, player)).toBe(true);
  });
});

/** The corpus guard: the resolution paths above are fixed, this undoes the
 *  rows the bug already wrote so the affected players are un-stranded. */
describe("healSystemOwnedRosterIdentities", () => {
  beforeEach(async () => {
    await prisma.rsvp.deleteMany();
    await prisma.eventFollow.deleteMany();
    await prisma.gameParticipant.deleteMany();
    await prisma.eventPlayer.deleteMany();
    await prisma.playerRating.deleteMany();
    await prisma.player.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
    vi.restoreAllMocks();
  });

  it("unlinks synthetic owners from Player, EventPlayer and PlayerRating", async () => {
    const event = await prisma.event.create({
      data: { title: "T", location: "F", dateTime: new Date(Date.now() + 86400_000), teamOneName: "A", teamTwoName: "B" },
    });
    const systemId = systemUserId(event.id, "TF");
    await prisma.user.create({ data: { id: systemId, name: "TF", email: `${systemId}@system.local`, emailVerified: false } });
    const human = await prisma.user.create({
      data: { id: "u_human", name: "Nuno", email: "nuno@test.com", createdAt: new Date(), updatedAt: new Date() },
    });

    await prisma.player.create({ data: { eventId: event.id, name: "TF", userId: systemId, order: 0 } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "TF", userId: systemId } });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "TF", userId: systemId } });
    // A genuine account link must never be touched.
    await prisma.player.create({ data: { eventId: event.id, name: "Nuno", userId: human.id, order: 1 } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Nuno", userId: human.id } });

    const report = await healSystemOwnedRosterIdentities();

    expect(report).toEqual({ players: 1, eventPlayers: 1, playerRatings: 1 });

    const healedPlayer = await prisma.player.findUnique({ where: { eventId_name: { eventId: event.id, name: "TF" } } });
    expect(healedPlayer?.userId).toBeNull();
    const healedEp = await prisma.eventPlayer.findUnique({ where: { eventId_name: { eventId: event.id, name: "TF" } } });
    expect(healedEp?.userId).toBeNull();
    const healedRating = await prisma.playerRating.findUnique({ where: { eventId_name: { eventId: event.id, name: "TF" } } });
    expect(healedRating?.userId).toBeNull();

    const untouched = await prisma.player.findUnique({ where: { eventId_name: { eventId: event.id, name: "Nuno" } } });
    expect(untouched?.userId).toBe(human.id);

    // The ledger keeps its synthetic money identity — only roster links are
    // healed, the User row itself must survive for the wallet entries.
    const systemUser = await prisma.user.findUnique({ where: { id: systemId } });
    expect(systemUser).not.toBeNull();
  });

  it("is idempotent and reports nothing on a clean corpus", async () => {
    const event = await prisma.event.create({
      data: { title: "T", location: "F", dateTime: new Date(Date.now() + 86400_000), teamOneName: "A", teamTwoName: "B" },
    });
    const systemId = systemUserId(event.id, "TF");
    await prisma.user.create({ data: { id: systemId, name: "TF", email: `${systemId}@system.local`, emailVerified: false } });
    await prisma.player.create({ data: { eventId: event.id, name: "TF", userId: systemId, order: 0 } });

    await healSystemOwnedRosterIdentities();
    const second = await healSystemOwnedRosterIdentities();

    expect(second).toEqual({ players: 0, eventPlayers: 0, playerRatings: 0 });
  });

  it("dry run counts without writing", async () => {
    const event = await prisma.event.create({
      data: { title: "T", location: "F", dateTime: new Date(Date.now() + 86400_000), teamOneName: "A", teamTwoName: "B" },
    });
    const systemId = systemUserId(event.id, "TF");
    await prisma.user.create({ data: { id: systemId, name: "TF", email: `${systemId}@system.local`, emailVerified: false } });
    await prisma.player.create({ data: { eventId: event.id, name: "TF", userId: systemId, order: 0 } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "TF", userId: systemId } });

    const report = await healSystemOwnedRosterIdentities(prisma, { dryRun: true });

    expect(report).toEqual({ players: 1, eventPlayers: 1, playerRatings: 0 });
    const player = await prisma.player.findUnique({ where: { eventId_name: { eventId: event.id, name: "TF" } } });
    expect(player?.userId).toBe(systemId);
  });
});

/** End-to-end recovery: once the corpus is healed, the human behind the name
 *  must be able to take themselves off the list through the same remove
 *  affordance every anonymous player has (the X icon → DELETE). */
describe("self-removal after healing a synthetic-owned roster row", () => {
  beforeEach(async () => {
    await resetApiRateLimitStore();
    await prisma.rsvp.deleteMany();
    await prisma.eventFollow.deleteMany();
    await prisma.gameParticipant.deleteMany();
    await prisma.eventPlayer.deleteMany();
    await prisma.playerRating.deleteMany();
    await prisma.player.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
    vi.restoreAllMocks();
  });

  it("removes the healed row for the signed-in human", async () => {
    const real = await prisma.user.create({
      data: { id: "u_real", name: "Tiago Faria", email: "tiago@test.com", createdAt: new Date(), updatedAt: new Date() },
    });
    const event = await prisma.event.create({
      data: { title: "T", location: "F", dateTime: new Date(Date.now() + 86400_000), teamOneName: "A", teamTwoName: "B", maxPlayers: 10 },
    });
    const game = await prisma.game.create({ data: { eventId: event.id, dateTime: event.dateTime } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });

    const systemId = systemUserId(event.id, "TF");
    await prisma.user.create({ data: { id: systemId, name: "TF", email: `${systemId}@system.local`, emailVerified: false } });
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "TF", userId: systemId } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ep.id, order: 0, status: "active" } });
    await prisma.player.create({ data: { eventId: event.id, name: "TF", userId: systemId, order: 0 } });

    await healSystemOwnedRosterIdentities();
    vi.mocked(getSession).mockResolvedValue({ user: { id: real.id, email: real.email } } as any);
    // The removal answer asks the authorization seam whether to hand out an undo token.
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: false, isAdmin: false, session: null } as any);

    // The client hands the remove button the EventPlayer id (the event GET's
    // roster identity, ADR 0016).
    const res = await DELETE(deleteCtx(event.id, ep.id));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);

    const player = await prisma.player.findUnique({ where: { eventId_name: { eventId: event.id, name: "TF" } } });
    expect(player?.archivedAt).not.toBeNull();
    const gp = await prisma.gameParticipant.findFirst({ where: { gameId: game.id, eventPlayerId: ep.id } });
    expect(gp?.archivedAt).not.toBeNull();
    const rsvp = await prisma.rsvp.findUnique({ where: { eventPlayerId_gameId: { eventPlayerId: ep.id, gameId: game.id } } });
    expect(rsvp?.status).toBe("no");
  });
});
