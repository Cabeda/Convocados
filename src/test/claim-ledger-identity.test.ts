/**
 * A claimed roster row inherits the money history of the anonymous player it
 * replaces (ADR 0026). The ledger keys money on a User id and freezes that id
 * inside the share idempotency key, so the claim must move the rows *and*
 * rewrite the key — otherwise the debtor's own balance reads 0 and the next
 * sync charges the same share a second time under the new identity.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { syncGamePayments, settleShare } from "~/lib/settlement.server";
import { getOutstandingBalance, getGateBalance } from "~/lib/balance.server";
import { claimPlayer } from "~/lib/claimPlayer.server";
import { ensureSystemUserId, movePlayerLedger, systemUserId } from "~/lib/payerIdentity.server";
import { mergePlayerIdentity } from "~/lib/mergePlayer.server";
import { mergeUsers } from "~/lib/merge.server";
import { upsertEventPlayerForRoster } from "~/lib/rosterCore.server";
import { acceptPlayerInvite, createGuestPlayerInvite } from "~/lib/invite.server";

let eventId = "";
let gameId = "";
let guestEpId = "";

beforeEach(async () => {
  await prisma.walletTransaction.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();

  const owner = await prisma.user.create({
    data: { id: "owner-claim-ledger", name: "Owner", email: "owner@claimledger.test", emailVerified: true },
  });
  const event = await prisma.event.create({
    data: { title: "Claim ledger", location: "Pitch", dateTime: new Date(), maxPlayers: 2, ownerId: owner.id },
  });
  eventId = event.id;
  await prisma.eventCost.create({ data: { eventId, totalAmount: 20, currency: "EUR" } });

  const game = await prisma.game.create({
    data: { eventId, dateTime: new Date(Date.now() + 86_400_000), status: "upcoming" },
  });
  gameId = game.id;
  await prisma.event.update({ where: { id: eventId }, data: { currentGameId: gameId } });

  const guest = await prisma.eventPlayer.create({ data: { eventId, name: "Guest" } });
  guestEpId = guest.id;
  await prisma.gameParticipant.create({
    data: { gameId, eventPlayerId: guest.id, order: 0, status: "active" },
  });
});

describe("claiming an anonymous player inherits their ledger", () => {
  it("moves the share debit to the claiming account instead of leaving it on the old system id", async () => {
    await syncGamePayments(gameId, eventId);

    const systemId = systemUserId(eventId, "Guest");
    expect(
      await prisma.walletTransaction.count({
        where: { eventId, userId: systemId, reason: "per_game_share", direction: "debit" },
      }),
    ).toBe(1);

    const user = await prisma.user.create({
      data: { id: "u-claimer", name: "New Name", email: "claimer@test.com", emailVerified: true },
    });
    await claimPlayer(eventId, { playerId: guestEpId, userId: user.id, userName: user.name });

    expect(await prisma.walletTransaction.count({ where: { eventId, userId: systemId } })).toBe(0);
    expect((await prisma.gamePayment.findMany({ where: { gameId } })).map((p) => p.playerName)).toEqual(["New Name"]);

    const outstanding = await getOutstandingBalance(eventId, "New Name");
    expect(outstanding.amount).toBe(10);
    expect(outstanding.gamesOwed).toBe(1);
    expect(await getGateBalance(eventId, "New Name")).toBe(10);
  });

  it("leaves exactly one per-game share debit after a later sync under the new identity", async () => {
    await syncGamePayments(gameId, eventId);

    const user = await prisma.user.create({
      data: { id: "u-claimer-two", name: "Second Name", email: "claimer2@test.com", emailVerified: true },
    });
    await claimPlayer(eventId, { playerId: guestEpId, userId: user.id, userName: user.name });

    await syncGamePayments(gameId, eventId);

    const debits = await prisma.walletTransaction.findMany({
      where: { eventId, userId: user.id, reason: "per_game_share", direction: "debit" },
    });
    expect(debits).toHaveLength(1);
    expect(debits[0].idempotencyKey).toBe(`share:${eventId}:${user.id}:${gameId}`);
    expect(
      await prisma.walletTransaction.count({
        where: { eventId, reason: "per_game_share", direction: "debit" },
      }),
    ).toBe(1);
    expect((await getOutstandingBalance(eventId, user.name)).amount).toBe(10);
  });

  it("settles the claimed share against the account, clearing the debt", async () => {
    await syncGamePayments(gameId, eventId);

    const user = await prisma.user.create({
      data: { id: "u-claimer-three", name: "Settled Name", email: "claimer3@test.com", emailVerified: true },
    });
    await claimPlayer(eventId, { playerId: guestEpId, userId: user.id, userName: user.name });

    await settleShare(eventId, gameId, guestEpId, "owner-claim-ledger");

    expect(await getOutstandingBalance(eventId, user.name)).toMatchObject({ amount: 0, gamesOwed: 0 });
    expect(await getGateBalance(eventId, user.name)).toBe(0);
    const credits = await prisma.walletTransaction.findMany({
      where: { eventId, userId: user.id, reason: "payment_received", direction: "credit" },
    });
    expect(credits).toHaveLength(1);
  });
});

describe("moving a player's ledger", () => {
  it("rewrites the key and keeps the larger debt when the target already owns it", async () => {
    // First case: the source is larger, so it survives. Second: the target is.
    for (const [fromName, toId, sourceCents, targetCents] of [
      ["A", "to-a", 2000, 1000],
      ["B", "to-b", 1000, 2000],
    ] as const) {
      const fromId = await ensureSystemUserId(eventId, fromName);
      await prisma.user.create({ data: { id: toId, name: toId, email: `${toId}@test.com` } });
      for (const [userId, amountCents] of [[fromId, sourceCents], [toId, targetCents]] as const) {
        await prisma.walletTransaction.create({
          data: { eventId, userId, amountCents, currency: "EUR", direction: "debit", reason: "per_game_share", idempotencyKey: `share:${eventId}:${userId}:${gameId}` },
        });
      }
      await movePlayerLedger(prisma, { eventId, fromUserId: fromId, toUserId: toId });
      const rows = await prisma.walletTransaction.findMany({ where: { eventId, userId: toId, reason: "per_game_share" } });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        amountCents: Math.max(sourceCents, targetCents),
        idempotencyKey: `share:${eventId}:${toId}:${gameId}`,
      });
    }
  });
});

describe("merge moves the money with the identity", () => {
  it("moves an anonymous source into the target's synthetic id", async () => {
    const source = await prisma.eventPlayer.create({ data: { eventId, name: "Source" } });
    const sourceSystem = await ensureSystemUserId(eventId, "Source");
    await prisma.walletTransaction.create({
      data: { eventId, userId: sourceSystem, amountCents: 1500, currency: "EUR", direction: "debit", reason: "per_game_share", idempotencyKey: `share:${eventId}:${sourceSystem}:${gameId}` },
    });
    await mergePlayerIdentity(prisma, eventId, "Source", "Target", null);

    const targetSystem = systemUserId(eventId, "Target");
    expect(await prisma.eventPlayer.findUnique({ where: { id: source.id } })).toMatchObject({
      name: "Target",
      userId: null,
    });
    expect(await prisma.walletTransaction.count({ where: { eventId, userId: sourceSystem } })).toBe(0);
    expect(await prisma.walletTransaction.count({ where: { eventId, userId: targetSystem } })).toBe(1);
  });

  it("rewrites the key when an absorbed account's row survives the collapse", async () => {
    const survivor = await prisma.user.create({ data: { id: "merge-survivor", name: "Survivor", email: "survivor@test.com" } });
    const absorbed = await prisma.user.create({ data: { id: "merge-absorbed", name: "Absorbed", email: "absorbed@test.com" } });
    await prisma.walletTransaction.create({
      data: { eventId, userId: absorbed.id, amountCents: 500, currency: "EUR", direction: "debit", reason: "per_game_share", idempotencyKey: `share:${eventId}:${absorbed.id}:${gameId}` },
    });

    await prisma.$transaction((tx) => mergeUsers(tx, survivor.id, absorbed.id));

    const rows = await prisma.walletTransaction.findMany({ where: { eventId, userId: survivor.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].idempotencyKey).toBe(`share:${eventId}:${survivor.id}:${gameId}`);
  });
});

describe("other bind paths move the ledger", () => {
  it("moves a same-name anonymous row when the roster seam links it", async () => {
    const user = await prisma.user.create({ data: { id: "roster-target", name: "Rostered", email: "rostered@test.com" } });
    await prisma.eventPlayer.create({ data: { eventId, name: "Rostered" } });
    const systemId = await ensureSystemUserId(eventId, "Rostered");
    await prisma.walletTransaction.create({
      data: { eventId, userId: systemId, amountCents: 700, currency: "EUR", direction: "debit", reason: "per_game_share", idempotencyKey: `share:${eventId}:${systemId}:${gameId}` },
    });

    await upsertEventPlayerForRoster(eventId, { name: "Rostered", userId: user.id, user: { id: user.id, name: user.name } });

    expect(await prisma.walletTransaction.count({ where: { eventId, userId: systemId } })).toBe(0);
    expect(await prisma.walletTransaction.count({ where: { eventId, userId: user.id } })).toBe(1);
  });

  it("moves a guest's ledger when they accept a link while logged in", async () => {
    const invitee = await prisma.user.create({ data: { id: "invite-claimant", name: "Claimant", email: "claimant@test.com" } });
    const guest = await prisma.eventPlayer.create({ data: { eventId, name: "Linked Guest" } });
    const systemId = await ensureSystemUserId(eventId, "Linked Guest");
    await prisma.walletTransaction.create({
      data: { eventId, userId: systemId, amountCents: 800, currency: "EUR", direction: "debit", reason: "per_game_share", idempotencyKey: `share:${eventId}:${systemId}:${gameId}` },
    });
    const invite = await createGuestPlayerInvite({
      eventId,
      gameId,
      eventPlayerId: guest.id,
      invitedByUserId: "owner-claim-ledger",
      origin: "https://x.dev",
    });

    await acceptPlayerInvite({ token: invite.token, userId: invitee.id, eventId, gameId, maxPlayers: 2 });

    expect(await prisma.walletTransaction.count({ where: { eventId, userId: systemId } })).toBe(0);
    expect(await prisma.walletTransaction.count({ where: { eventId, userId: invitee.id } })).toBe(1);
  });

  it("renames MVP votes cast for and by the guest name when claimed", async () => {
    const history = await prisma.gameHistory.create({
      data: {
        eventId, dateTime: new Date(), status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    // Pal voted for Guest (name-derived voter id), Guest voted for Pal.
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id, voterPlayerId: "name:Pal", voterName: "Pal",
        votedForPlayerId: "name:Guest", votedForName: "Guest",
      },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id, voterPlayerId: "name:Guest", voterName: "Guest",
        votedForPlayerId: "name:Pal", votedForName: "Pal",
      },
    });
    const user = await prisma.user.create({
      data: { id: "guest-claimant", name: "New Name", email: "guest-claim@test.com" },
    });

    await claimPlayer(eventId, { playerId: guestEpId, userId: user.id, userName: user.name });

    const votes = await prisma.mvpVote.findMany({ where: { gameHistoryId: history.id }, orderBy: { voterName: "asc" } });
    expect(votes).toHaveLength(2);
    expect(votes.find((v) => v.voterName === "Pal")?.votedForName).toBe("New Name");
    expect(votes.find((v) => v.voterName === "Pal")?.votedForPlayerId).toBe("name:New Name");
    expect(votes.find((v) => v.voterName === "New Name")?.voterPlayerId).toBe("name:New Name");
    expect(votes.find((v) => v.voterName === "New Name")?.votedForName).toBe("Pal");
  });
});

