import { describe, it, expect, beforeEach, vi } from "vitest";
import type * as AuthHelpersServer from "~/lib/auth.helpers.server";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { occurrenceRoster } from "~/lib/gameRoster.server";
import { isSettledGameParticipant } from "~/lib/participants.server";
import { backfillUnifiedModel } from "~/lib/backfillUnified.server";
import { DELETE } from "~/pages/api/events/[id]/purge-player";
import { GET as getHistoryList } from "~/pages/api/events/[id]/history/index";
import { GET as getHistoryEntry, PATCH as patchHistoryEntry } from "~/pages/api/events/[id]/history/[historyId]";

vi.mock("~/lib/auth.helpers.server", async () => {
  const actual = await vi.importActual<typeof AuthHelpersServer>("~/lib/auth.helpers.server");
  return {
    ...actual,
    getSession: vi.fn().mockResolvedValue(null),
    checkOwnership: vi.fn().mockResolvedValue({ isOwner: false, isAdmin: false, session: null }),
  };
});

import { checkOwnership, getSession } from "~/lib/auth.helpers.server";

function deleteCtx(eventId: string, body: unknown) {
  const request = new Request("http://localhost/api/test", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { request, params: { id: eventId } } as any;
}

function getCtx(eventId: string, historyId?: string) {
  const request = new Request("http://localhost/api/test", { method: "GET" });
  return { request, params: historyId ? { id: eventId, historyId } : { id: eventId } } as any;
}

function patchCtx(eventId: string, historyId: string, body: unknown) {
  const request = new Request("http://localhost/api/test", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { request, params: { id: eventId, historyId } } as any;
}

function snapshotNames(raw: string | null): string[] {
  return (JSON.parse(raw ?? "[]") as Array<{ players: Array<{ name: string }> }>)
    .flatMap((team) => team.players.map((player) => player.name));
}

async function seedOwnerAndEvent() {
  await prisma.user.upsert({
    where: { id: "owner-purge" },
    update: {},
    create: { id: "owner-purge", name: "Owner", email: "owner-purge@test.com", emailVerified: true, role: "user", createdAt: new Date(), updatedAt: new Date() },
  });
  await prisma.event.upsert({
    where: { id: "e-purge" },
    update: {},
    create: {
      id: "e-purge", title: "Purge Test", location: "Field",
      dateTime: new Date(Date.now() + 86400000),
      maxPlayers: 10, ownerId: "owner-purge",
      createdAt: new Date(), updatedAt: new Date(),
    },
  });
}

beforeEach(async () => {
  vi.restoreAllMocks();
  await prisma.playerRating.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();
  await resetApiRateLimitStore();
});

describe("DELETE /api/events/[id]/purge-player", () => {
  it("returns 403 for non-owner/non-admin", async () => {
    await seedOwnerAndEvent();
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: false, isAdmin: false, session: null } as any);

    const res = await DELETE(deleteCtx("e-purge", { name: "Alice" }));
    expect(res.status).toBe(403);
  });

  it("returns 400 when name is missing", async () => {
    await seedOwnerAndEvent();
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);

    const res = await DELETE(deleteCtx("e-purge", {}));
    expect(res.status).toBe(400);
  });

  it("removes the Player record", async () => {
    await seedOwnerAndEvent();
    await prisma.player.create({ data: { name: "Alice", eventId: "e-purge", createdAt: new Date() } });
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);

    const res = await DELETE(deleteCtx("e-purge", { name: "Alice" }));
    expect(res.status).toBe(200);

    const player = await prisma.player.findFirst({ where: { eventId: "e-purge", name: "Alice" } });
    expect(player).toBeNull();
  });

  it("removes the PlayerRating record", async () => {
    await seedOwnerAndEvent();
    await prisma.playerRating.create({
      data: { eventId: "e-purge", name: "Bob", rating: 1100, gamesPlayed: 5, wins: 3, draws: 1, losses: 1, createdAt: new Date(), updatedAt: new Date() },
    });
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);

    const res = await DELETE(deleteCtx("e-purge", { name: "Bob" }));
    expect(res.status).toBe(200);

    const rating = await prisma.playerRating.findFirst({ where: { eventId: "e-purge", name: "Bob" } });
    expect(rating).toBeNull();
  });

  it("removes the purged player's durable occurrence row and the roster read", async () => {
    await seedOwnerAndEvent();
    const game = await prisma.game.create({
      data: { eventId: "e-purge", dateTime: new Date(), status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    const alice = await prisma.eventPlayer.create({ data: { eventId: "e-purge", name: "Alice" } });
    const bob = await prisma.eventPlayer.create({ data: { eventId: "e-purge", name: "Bob" } });
    await prisma.gameParticipant.createMany({
      data: [
        { gameId: game.id, eventPlayerId: alice.id, order: 0 },
        { gameId: game.id, eventPlayerId: bob.id, order: 1 },
      ],
    });
    const snapshot = JSON.stringify([
      { team: "A", players: [{ name: "Alice", order: 0 }, { name: "Charlie", order: 1 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ]);
    const history = await prisma.gameHistory.create({
      data: {
        eventId: "e-purge", dateTime: game.dateTime, status: "played",
        teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: snapshot,
      },
    });

    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);
    const res = await DELETE(deleteCtx("e-purge", { name: "Alice" }));
    expect(res.status).toBe(200);

    expect(await prisma.gameParticipant.count({ where: { gameId: game.id, eventPlayer: { name: "Bob" } } })).toBe(1);
    expect(await prisma.eventPlayer.findFirst({ where: { eventId: "e-purge", name: "Alice" } })).toBeNull();
    const after = await occurrenceRoster("e-purge", { gameId: game.id, teamsSnapshot: snapshot });
    expect(after.names).not.toContain("Alice");
    expect(after.names).toContain("Bob");

    const frozen = await prisma.gameHistory.findUnique({ where: { id: history.id } });
    expect(frozen!.teamsSnapshot).toBe(snapshot);
  });

  it("purges a player whose only appearance is a frozen snapshot", async () => {
    await seedOwnerAndEvent();

    const snapshot = JSON.stringify([
      { team: "A", players: [{ name: "Alice", order: 0 }, { name: "Charlie", order: 1 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ]);
    const history = await prisma.gameHistory.create({
      data: {
        eventId: "e-purge",
        dateTime: new Date("2026-02-02"),
        status: "played",
        teamOneName: "A",
        teamTwoName: "B",
        scoreOne: 2,
        scoreTwo: 0,
        teamsSnapshot: snapshot,
        eloProcessed: true,
      },
    });
    await prisma.playerRating.create({
      data: { eventId: "e-purge", name: "Alice", rating: 1100, gamesPlayed: 1 },
    });
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);

    const res = await DELETE(deleteCtx("e-purge", { name: "Alice" }));
    expect(res.status).toBe(200);

    // The post-purge recalculation replays the durable lineup; the purged name
    // must not come back as a rating row.
    expect(
      await prisma.playerRating.findUnique({ where: { eventId_name: { eventId: "e-purge", name: "Alice" } } }),
    ).toBeNull();
    const roster = await occurrenceRoster("e-purge", { dateTime: history.dateTime, teamsSnapshot: snapshot });
    expect(roster.names).not.toContain("Alice");
    expect(roster.names).toContain("Bob");

    // The frozen traces are residue: they stay exactly as written.
    const frozen = await prisma.gameHistory.findUnique({ where: { id: history.id } });
    expect(frozen!.teamsSnapshot).toBe(snapshot);
  });

  it("does not resurrect a purged identity on the next expand", async () => {
    await seedOwnerAndEvent();
    await prisma.event.update({ where: { id: "e-purge" }, data: { eloEnabled: false } });

    const dateTime = new Date("2026-02-03");
    const game = await prisma.game.create({
      data: { eventId: "e-purge", dateTime, status: "played", scoreOne: 2, scoreTwo: 0, teamOneName: "A", teamTwoName: "B" },
    });
    const alice = await prisma.eventPlayer.create({ data: { eventId: "e-purge", name: "Alice" } });
    const bob = await prisma.eventPlayer.create({ data: { eventId: "e-purge", name: "Bob" } });
    await prisma.gameParticipant.createMany({
      data: [
        { gameId: game.id, eventPlayerId: alice.id, order: 0 },
        { gameId: game.id, eventPlayerId: bob.id, order: 1 },
      ],
    });
    await prisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: alice.id, playerName: "Alice", amount: 5, status: "pending" },
    });
    const snapshot = JSON.stringify([
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ]);
    await prisma.gameHistory.create({
      data: {
        eventId: "e-purge", dateTime, status: "played",
        teamOneName: "A", teamTwoName: "B", teamsSnapshot: snapshot,
        paymentsSnapshot: JSON.stringify([{ playerName: "Alice", amount: 5, status: "pending" }]),
      },
    });

    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);
    const res = await DELETE(deleteCtx("e-purge", { name: "Alice" }));
    expect(res.status).toBe(200);

    // The next expand (a later claim/merge/purge, or the cron job) must not
    // recreate the purged identity from the frozen snapshot.
    await backfillUnifiedModel({ eventId: "e-purge" });

    expect(await prisma.eventPlayer.findFirst({ where: { eventId: "e-purge", name: "Alice" } })).toBeNull();
    expect(await prisma.gameParticipant.count({ where: { gameId: game.id, eventPlayer: { name: "Alice" } } })).toBe(0);
    expect(await prisma.gamePayment.count({ where: { gameId: game.id, playerName: "Alice" } })).toBe(0);
    expect(await prisma.gameParticipant.count({ where: { gameId: game.id, eventPlayer: { name: "Bob" } } })).toBe(1);
  });

  it("does not serve the purged name from the snapshot after purging the only active participant", async () => {
    await seedOwnerAndEvent();
    await prisma.event.update({ where: { id: "e-purge" }, data: { eloEnabled: false } });

    const dateTime = new Date("2026-02-05");
    const game = await prisma.game.create({
      data: { eventId: "e-purge", dateTime, status: "played", scoreOne: 1, scoreTwo: 0, teamOneName: "A", teamTwoName: "B" },
    });
    const alice = await prisma.eventPlayer.create({ data: { eventId: "e-purge", name: "Alice" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: alice.id, order: 0 } });
    const snapshot = JSON.stringify([
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ]);
    const history = await prisma.gameHistory.create({
      data: {
        eventId: "e-purge", dateTime, status: "played",
        teamOneName: "A", teamTwoName: "B", teamsSnapshot: snapshot,
      },
    });

    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);
    const res = await DELETE(deleteCtx("e-purge", { name: "Alice" }));
    expect(res.status).toBe(200);

    // The Game is the durable occurrence: its (now empty) roll is authoritative,
    // so the roster read must not fall back to the frozen name.
    const roster = await occurrenceRoster("e-purge", { gameId: game.id, teamsSnapshot: snapshot });
    expect(roster.fromGame).toBe(true);
    expect(roster.names).not.toContain("Alice");
    expect(roster.names).toEqual([]);

    // The frozen trace is still residue: it is never rewritten.
    const frozen = await prisma.gameHistory.findUnique({ where: { id: history.id } });
    expect(frozen!.teamsSnapshot).toBe(snapshot);
  });

  it("serves the past lineup from the durable roll after purging the only active participant", async () => {
    await seedOwnerAndEvent();
    await prisma.event.update({ where: { id: "e-purge" }, data: { eloEnabled: false } });

    const dateTime = new Date("2026-02-06");
    const game = await prisma.game.create({
      data: { eventId: "e-purge", dateTime, status: "played", scoreOne: 1, scoreTwo: 0, teamOneName: "A", teamTwoName: "B" },
    });
    const alice = await prisma.eventPlayer.create({ data: { eventId: "e-purge", name: "Alice" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: alice.id, order: 0, team: "A" } });
    const snapshot = JSON.stringify([
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ]);
    const history = await prisma.gameHistory.create({
      data: {
        eventId: "e-purge", dateTime, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 1, scoreTwo: 0, teamsSnapshot: snapshot,
      },
    });

    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);
    const res = await DELETE(deleteCtx("e-purge", { name: "Alice" }));
    expect(res.status).toBe(200);

    // The card's actual render input: the list and detail must project the
    // durable roll, not the unscrubbed frozen snapshot.
    const listRes = await getHistoryList(getCtx("e-purge"));
    expect(listRes.status).toBe(200);
    const list = await listRes.json();
    const listEntry = list.data.find((entry: any) => entry.dateTime === dateTime.toISOString());
    expect(listEntry).toBeTruthy();
    expect(snapshotNames(listEntry.teamsSnapshot)).not.toContain("Alice");
    // eloUpdates are replayed from the same durable lineup, so the removed
    // name cannot survive in the rest of the response either.
    expect(JSON.stringify(list)).not.toContain("Alice");

    const detailRes = await getHistoryEntry(getCtx("e-purge", history.id));
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json();
    expect(snapshotNames(detail.teamsSnapshot)).not.toContain("Alice");
    expect(JSON.stringify(detail)).not.toContain("Alice");
  });

  it("does not re-add a purged name to the Game after the identity returns", async () => {
    await seedOwnerAndEvent();
    await prisma.event.update({ where: { id: "e-purge" }, data: { eloEnabled: false } });

    const dateTime = new Date("2026-02-07");
    const game = await prisma.game.create({
      data: { eventId: "e-purge", dateTime, status: "played", scoreOne: 1, scoreTwo: 0, teamOneName: "A", teamTwoName: "B" },
    });
    const alice = await prisma.eventPlayer.create({ data: { eventId: "e-purge", name: "Alice" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: alice.id, order: 0, team: "A" } });
    const snapshot = JSON.stringify([
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ]);
    await prisma.gameHistory.create({
      data: {
        eventId: "e-purge", dateTime, status: "played",
        teamOneName: "A", teamTwoName: "B", teamsSnapshot: snapshot,
        paymentsSnapshot: JSON.stringify([{ playerName: "Alice", amount: 5, status: "pending" }]),
      },
    });

    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);
    expect((await DELETE(deleteCtx("e-purge", { name: "Alice" }))).status).toBe(200);

    // Alice RSVPs again: the same display name gets a fresh EventPlayer row.
    await prisma.eventPlayer.create({ data: { eventId: "e-purge", name: "Alice" } });
    await backfillUnifiedModel({ eventId: "e-purge" });

    // The emptied Game's roll stays authoritative: the returning name must not
    // be re-seated on the past game, nor charged again from the snapshot.
    expect(await prisma.gameParticipant.count({ where: { gameId: game.id, eventPlayer: { name: "Alice" } } })).toBe(0);
    expect(await prisma.gamePayment.count({ where: { gameId: game.id, playerName: "Alice" } })).toBe(0);
  });

  it("does not hand a purged sole participant back the edit seat when the identity returns", async () => {
    await seedOwnerAndEvent();
    await prisma.event.update({ where: { id: "e-purge" }, data: { eloEnabled: false } });
    const dateTime = new Date("2026-02-08");
    const game = await prisma.game.create({
      data: { eventId: "e-purge", dateTime, status: "played", scoreOne: 1, scoreTwo: 0, teamOneName: "A", teamTwoName: "B" },
    });
    const alice = await prisma.eventPlayer.create({ data: { eventId: "e-purge", name: "Alice" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: alice.id, order: 0, team: "A" } });
    const snapshot = JSON.stringify([
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [] },
    ]);
    const history = await prisma.gameHistory.create({
      data: {
        eventId: "e-purge", dateTime, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 1, scoreTwo: 0, teamsSnapshot: snapshot,
        paymentsSnapshot: JSON.stringify([{ playerName: "Alice", amount: 5, status: "pending" }]),
      },
    });

    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);
    expect((await DELETE(deleteCtx("e-purge", { name: "Alice" }))).status).toBe(200);
    // The game's roll is now empty; its frozen snapshot still names Alice.
    expect(await prisma.gameParticipant.count({ where: { gameId: game.id } })).toBe(0);

    // Alice comes back linked under the same display name.
    const returning = await prisma.user.create({
      data: { id: "returning-alice", name: "Alice", email: "alice@returning.test" },
    });
    await prisma.eventPlayer.create({ data: { eventId: "e-purge", name: "Alice", userId: returning.id } });

    const seat = {
      sessionUser: { id: returning.id, name: "Alice" },
      event: { id: "e-purge", dateTime, currentGameId: game.id },
      latestHistory: { id: history.id, dateTime, teamsSnapshot: snapshot },
    };
    expect(await isSettledGameParticipant(seat)).toBe(false);

    vi.mocked(getSession).mockResolvedValue({ user: { id: returning.id, name: "Alice" } } as any);
    // The purge above ran as the owner; the returning reader is not one.
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: false, isAdmin: false, session: { user: { id: returning.id, name: "Alice" } } } as any);
    const list = await (await getHistoryList(getCtx("e-purge"))).json();
    expect(list.data.find((e: { id: string }) => e.id === history.id).viewerCanEdit).toBe(false);
    expect((await patchHistoryEntry(patchCtx("e-purge", history.id, { scoreOne: 4, scoreTwo: 0 }))).status).toBe(403);
  });

  it("never serves the frozen paymentsSnapshot when a cancelled source Game exists", async () => {
    await seedOwnerAndEvent();
    const dateTime = new Date("2026-02-11");
    const game = await prisma.game.create({
      data: { eventId: "e-purge", dateTime, status: "cancelled", teamOneName: "A", teamTwoName: "B" },
    });
    const alice = await prisma.eventPlayer.create({ data: { eventId: "e-purge", name: "Alice" } });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: alice.id, order: 0, team: "A" },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: "e-purge", dateTime, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 1, scoreTwo: 0,
        paymentsSnapshot: JSON.stringify([
          { playerName: "Alice", amount: 5, status: "pending" },
          { playerName: "Bob", amount: 5, status: "paid" },
        ]),
      },
    });

    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);
    expect((await DELETE(deleteCtx("e-purge", { name: "Alice" }))).status).toBe(200);

    vi.mocked(getSession).mockResolvedValue({ user: { id: "owner-purge", name: "Owner" } } as any);
    const detail = await (await getHistoryEntry(getCtx("e-purge", history.id))).json();
    expect(detail.paymentsSnapshot).toBeNull();
    expect(JSON.stringify(detail)).not.toContain("Alice");

    const list = await (await getHistoryList(getCtx("e-purge"))).json();
    const entry = list.data.find((e: { id: string }) => e.id === history.id);
    expect(entry.paymentsSnapshot).toBeNull();

    const patchRes = await patchHistoryEntry(patchCtx("e-purge", history.id, { scoreOne: 3 }));
    expect(patchRes.status).toBe(200);
    const patched = await patchRes.json();
    expect(patched.paymentsSnapshot).toBeNull();
  });

  it("deletes the purged player's durable GamePayment and leaves the frozen payments snapshot alone", async () => {
    await seedOwnerAndEvent();
    const payments = JSON.stringify([
      { playerName: "Alice", amount: 5, status: "pending", method: null },
      { playerName: "Bob", amount: 5, status: "paid", method: "revolut" },
    ]);
    const game = await prisma.game.create({ data: { eventId: "e-purge", dateTime: new Date() } });
    const ep = await prisma.eventPlayer.create({ data: { eventId: "e-purge", name: "Alice" } });
    await prisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: ep.id, playerName: "Alice", amount: 5, status: "pending" },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: "e-purge", dateTime: game.dateTime, status: "played",
        teamOneName: "A", teamTwoName: "B",
        paymentsSnapshot: payments,
      },
    });
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);

    await DELETE(deleteCtx("e-purge", { name: "Alice" }));

    expect(await prisma.gamePayment.findFirst({ where: { gameId: game.id, playerName: "Alice" } })).toBeNull();
    const frozen = await prisma.gameHistory.findUnique({ where: { id: history.id } });
    expect(frozen!.paymentsSnapshot).toBe(payments);
  });

  it("deletes PlayerPayment records for the player", async () => {
    await seedOwnerAndEvent();
    const cost = await prisma.eventCost.create({
      data: { eventId: "e-purge", totalAmount: 10, currency: "EUR", createdAt: new Date(), updatedAt: new Date() },
    });
    await prisma.playerPayment.create({
      data: { eventCostId: cost.id, playerName: "Alice", amount: 5, status: "pending", createdAt: new Date(), updatedAt: new Date() },
    });
    await prisma.playerPayment.create({
      data: { eventCostId: cost.id, playerName: "Bob", amount: 5, status: "paid", createdAt: new Date(), updatedAt: new Date() },
    });
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);

    await DELETE(deleteCtx("e-purge", { name: "Alice" }));

    const payments = await prisma.playerPayment.findMany({ where: { eventCostId: cost.id } });
    expect(payments.map((p) => p.playerName)).not.toContain("Alice");
    expect(payments.map((p) => p.playerName)).toContain("Bob");
  });

  it("deletes GamePayment records keyed by the purged player name", async () => {
    await seedOwnerAndEvent();
    const game = await prisma.game.create({ data: { eventId: "e-purge", dateTime: new Date() } });
    for (const [name, status] of [["Alice", "pending"], ["Bob", "paid"]] as const) {
      const ep = await prisma.eventPlayer.create({ data: { eventId: "e-purge", name } });
      await prisma.gamePayment.create({
        data: { gameId: game.id, eventPlayerId: ep.id, playerName: name, amount: 5, status },
      });
    }
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);

    await DELETE(deleteCtx("e-purge", { name: "Alice" }));

    const payments = await prisma.gamePayment.findMany({ where: { gameId: game.id } });
    expect(payments.map((p) => p.playerName)).not.toContain("Alice");
    expect(payments.map((p) => p.playerName)).toContain("Bob");
  });

  it("removes player from TeamMember records", async () => {
    await seedOwnerAndEvent();
    const team = await prisma.teamResult.create({
      data: { name: "A", eventId: "e-purge" },
    });
    await prisma.teamMember.createMany({
      data: [
        { name: "Alice", order: 0, teamResultId: team.id },
        { name: "Bob", order: 1, teamResultId: team.id },
      ],
    });
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);

    await DELETE(deleteCtx("e-purge", { name: "Alice" }));

    const members = await prisma.teamMember.findMany({ where: { teamResultId: team.id } });
    expect(members.map((m) => m.name)).not.toContain("Alice");
    expect(members.map((m) => m.name)).toContain("Bob");
  });

  it("does not serve a bench player in the past lineup or its eloUpdates", async () => {
    await seedOwnerAndEvent();
    await prisma.event.update({ where: { id: "e-purge" }, data: { eloEnabled: false } });

    const dateTime = new Date("2026-02-08");
    const game = await prisma.game.create({
      data: { eventId: "e-purge", dateTime, status: "played", scoreOne: 2, scoreTwo: 0, teamOneName: "A", teamTwoName: "B" },
    });
    for (const [name, order, team] of [["Alice", 0, "A"], ["Bob", 1, "B"], ["Bench Ben", 2, null]] as const) {
      const ep = await prisma.eventPlayer.create({ data: { eventId: "e-purge", name } });
      await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ep.id, order, team } });
    }
    const snapshot = JSON.stringify([
      { team: "A", players: [{ name: "Alice", order: 0 }, { name: "Bench Ben", order: 1 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ]);
    const history = await prisma.gameHistory.create({
      data: {
        eventId: "e-purge", dateTime, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 2, scoreTwo: 0, teamsSnapshot: snapshot,
      },
    });

    const detailRes = await getHistoryEntry(getCtx("e-purge", history.id));
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json();
    expect(snapshotNames(detail.teamsSnapshot)).toEqual(["Alice", "Bob"]);
    expect((detail.eloUpdates ?? []).map((u: any) => u.name)).toEqual(["Alice", "Bob"]);

    const listRes = await getHistoryList(getCtx("e-purge"));
    expect(listRes.status).toBe(200);
    const list = await listRes.json();
    expect(JSON.stringify(list)).not.toContain("Bench Ben");
  });

  it("credits the winning side in eloUpdates when teamOneName sorts after teamTwoName (Zebras/Ants)", async () => {
    await seedOwnerAndEvent();
    await prisma.event.update({ where: { id: "e-purge" }, data: { eloEnabled: false } });

    const dateTime = new Date("2026-02-11");
    const game = await prisma.game.create({
      data: { eventId: "e-purge", dateTime, status: "played", scoreOne: 2, scoreTwo: 0, teamOneName: "Zebras", teamTwoName: "Ants" },
    });
    for (const [name, order, team] of [["Zebra Zoe", 0, "Zebras"], ["Zebra Zak", 1, "Zebras"], ["Ant Andy", 0, "Ants"], ["Ant Anna", 1, "Ants"]] as const) {
      const ep = await prisma.eventPlayer.create({ data: { eventId: "e-purge", name } });
      await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ep.id, order, team } });
    }
    const history = await prisma.gameHistory.create({
      data: {
        eventId: "e-purge", dateTime, status: "played",
        teamOneName: "Zebras", teamTwoName: "Ants", scoreOne: 2, scoreTwo: 0,
        teamsSnapshot: JSON.stringify([
          { team: "Zebras", players: [{ name: "Zebra Zoe", order: 0 }, { name: "Zebra Zak", order: 1 }] },
          { team: "Ants", players: [{ name: "Ant Andy", order: 0 }, { name: "Ant Anna", order: 1 }] },
        ]),
      },
    });

    // Zebras (teamOne) won 2-0: they are teams[0] and their deltas are positive.
    const detailRes = await getHistoryEntry(getCtx("e-purge", history.id));
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json();
    const servedTeams = JSON.parse(detail.teamsSnapshot) as Array<{ team: string }>;
    expect(servedTeams.map((t) => t.team)).toEqual(["Zebras", "Ants"]);
    const deltaByName = new Map((detail.eloUpdates ?? []).map((u: any) => [u.name, u.delta]));
    expect(deltaByName.get("Zebra Zoe")).toBeGreaterThan(0);
    expect(deltaByName.get("Zebra Zak")).toBeGreaterThan(0);
    expect(deltaByName.get("Ant Andy")).toBeLessThan(0);
    expect(deltaByName.get("Ant Anna")).toBeLessThan(0);

    const listRes = await getHistoryList(getCtx("e-purge"));
    expect(listRes.status).toBe(200);
    const list = await listRes.json();
    const entry = list.data.find((e: any) => e.id === history.id);
    expect(entry).toBeTruthy();
    expect(JSON.parse(entry.teamsSnapshot).map((t: any) => t.team)).toEqual(["Zebras", "Ants"]);
    const listDeltaByName = new Map((entry.eloUpdates ?? []).map((u: any) => [u.name, u.delta]));
    expect(listDeltaByName.get("Zebra Zoe")).toBeGreaterThan(0);
    expect(listDeltaByName.get("Ant Andy")).toBeLessThan(0);
  });

  it("deletes the purged player's MVP votes (as voter and voted-for) only in that event", async () => {
    await seedOwnerAndEvent();
    await prisma.player.create({ data: { name: "Alice", eventId: "e-purge", createdAt: new Date() } });

    const dateTime = new Date("2026-02-09");
    const game = await prisma.game.create({
      data: { eventId: "e-purge", dateTime, status: "played", scoreOne: 1, scoreTwo: 0, teamOneName: "A", teamTwoName: "B" },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: "e-purge", dateTime, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 1, scoreTwo: 0,
        teamsSnapshot: JSON.stringify([
          { team: "A", players: [{ name: "Alice", order: 0 }] },
          { team: "B", players: [{ name: "Bob", order: 0 }] },
        ]),
      },
    });
    // Votes for the purged player (one legacy, unlinked) and cast by her.
    await prisma.mvpVote.create({
      data: { gameHistoryId: history.id, voterPlayerId: "p-vic", voterName: "Voter Vic", votedForPlayerId: "p-alice", votedForName: "Alice" },
    });
    await prisma.mvpVote.create({
      data: { gameHistoryId: history.id, gameId: game.id, voterPlayerId: "p-alice", voterName: "Alice", votedForPlayerId: "p-bob", votedForName: "Bob" },
    });
    await prisma.mvpVote.create({
      data: { gameHistoryId: history.id, gameId: game.id, voterPlayerId: "p-vic2", voterName: "Voter Vic", votedForPlayerId: "p-bob", votedForName: "Bob" },
    });
    // The same display name in a different event is a different identity.
    const other = await prisma.event.create({
      data: {
        id: "e-purge-other", title: "Other", location: "Pitch",
        dateTime: new Date(Date.now() + 86400000), maxPlayers: 10, ownerId: "owner-purge",
        createdAt: new Date(), updatedAt: new Date(),
      },
    });
    const otherHistory = await prisma.gameHistory.create({
      data: {
        eventId: other.id, dateTime, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 1, scoreTwo: 0,
        teamsSnapshot: JSON.stringify([
          { team: "A", players: [{ name: "Alice", order: 0 }] },
          { team: "B", players: [{ name: "Bob", order: 0 }] },
        ]),
      },
    });
    await prisma.mvpVote.create({
      data: { gameHistoryId: otherHistory.id, voterPlayerId: "p-vic", voterName: "Voter Vic", votedForPlayerId: "p-alice", votedForName: "Alice" },
    });

    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);
    const res = await DELETE(deleteCtx("e-purge", { name: "Alice" }));
    expect(res.status).toBe(200);

    const remaining = await prisma.mvpVote.findMany({ where: { gameHistoryId: history.id } });
    expect(remaining.map((v) => [v.voterName, v.votedForName])).toEqual([["Voter Vic", "Bob"]]);
    expect(await prisma.mvpVote.count({ where: { gameHistoryId: otherHistory.id } })).toBe(1);

    const listRes = await getHistoryList(getCtx("e-purge"));
    expect(listRes.status).toBe(200);
    const list = await listRes.json();
    const entry = list.data.find((e: any) => e.dateTime === dateTime.toISOString());
    expect((entry.mvp?.mvp ?? []).map((m: any) => m.playerName)).toEqual(["Bob"]);
  });

  it("serves the durable lineup, not the frozen snapshot, in every PATCH response after a purge", async () => {
    await seedOwnerAndEvent();
    await prisma.event.update({ where: { id: "e-purge" }, data: { eloEnabled: false } });

    const dateTime = new Date("2026-02-10");
    const game = await prisma.game.create({
      data: { eventId: "e-purge", dateTime, status: "played", scoreOne: 1, scoreTwo: 0, teamOneName: "A", teamTwoName: "B" },
    });
    for (const [name, order, team] of [["Alice", 0, "A"], ["Charlie", 1, "A"], ["Bob", 2, "B"]] as const) {
      const ep = await prisma.eventPlayer.create({ data: { eventId: "e-purge", name } });
      await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ep.id, order, team } });
    }
    const snapshot = JSON.stringify([
      { team: "A", players: [{ name: "Alice", order: 0 }, { name: "Charlie", order: 1 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ]);
    const history = await prisma.gameHistory.create({
      data: {
        eventId: "e-purge", dateTime, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 1, scoreTwo: 0, teamsSnapshot: snapshot,
        paymentsSnapshot: JSON.stringify([
          { playerName: "Alice", amount: 5, status: "pending" },
          { playerName: "Charlie", amount: 5, status: "pending" },
          { playerName: "Bob", amount: 5, status: "paid" },
        ]),
      },
    });

    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);
    expect((await DELETE(deleteCtx("e-purge", { name: "Alice" }))).status).toBe(200);

    vi.mocked(getSession).mockResolvedValue({ user: { id: "owner-purge", name: "Owner" } } as any);
    const friendlyRes = await patchHistoryEntry(patchCtx("e-purge", history.id, { isFriendly: true }));
    expect(friendlyRes.status).toBe(200);
    const friendlyBody = await friendlyRes.text();
    expect(friendlyBody).not.toContain("Alice");

    const patchRes = await patchHistoryEntry(patchCtx("e-purge", history.id, { scoreOne: 3, scoreTwo: 0 }));
    expect(patchRes.status).toBe(200);
    const patchBody = await patchRes.json();
    expect(snapshotNames(patchBody.teamsSnapshot)).toEqual(["Charlie", "Bob"]);
    expect(JSON.stringify(patchBody)).not.toContain("Alice");

    // The cost edit is the third PATCH return: its served response and its
    // legacy PlayerPayment upserts must also stay off the purged name.
    const eventCost = await prisma.eventCost.create({
      data: { eventId: "e-purge", totalAmount: 15, currency: "EUR" },
    });
    const costRes = await patchHistoryEntry(patchCtx("e-purge", history.id, { costTotalAmount: 20 }));
    expect(costRes.status).toBe(200);
    expect(await costRes.text()).not.toContain("Alice");
    const legacyPayments = await prisma.playerPayment.findMany({ where: { eventCostId: eventCost.id } });
    expect(legacyPayments.map((p) => p.playerName).sort()).toEqual(["Bob", "Charlie"]);

    // The frozen row itself is still residue: projecting the response must
    // not rewrite it.
    const frozen = await prisma.gameHistory.findUnique({ where: { id: history.id } });
    expect(frozen!.teamsSnapshot).toBe(snapshot);
  });

  it("skips ELO recalculation when eloEnabled is false", async () => {
    await seedOwnerAndEvent();
    await prisma.event.update({ where: { id: "e-purge" }, data: { eloEnabled: false } });
    await prisma.playerRating.create({
      data: { eventId: "e-purge", name: "Alice", rating: 1200, gamesPlayed: 3, wins: 2, draws: 0, losses: 1, createdAt: new Date(), updatedAt: new Date() },
    });
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "owner-purge", name: "Owner" } } } as any);

    const res = await DELETE(deleteCtx("e-purge", { name: "Alice" }));
    expect(res.status).toBe(200);
    // Rating was deleted, no recalculation side effects
    const rating = await prisma.playerRating.findFirst({ where: { eventId: "e-purge", name: "Alice" } });
    expect(rating).toBeNull();
  });
});
