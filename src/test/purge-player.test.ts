import { describe, it, expect, beforeEach, vi } from "vitest";
import type * as AuthHelpersServer from "~/lib/auth.helpers.server";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { occurrenceRoster } from "~/lib/gameRoster.server";
import { backfillUnifiedModel } from "~/lib/backfillUnified.server";
import { DELETE } from "~/pages/api/events/[id]/purge-player";
import { GET as getHistoryList } from "~/pages/api/events/[id]/history/index";
import { GET as getHistoryEntry } from "~/pages/api/events/[id]/history/[historyId]";

vi.mock("~/lib/auth.helpers.server", async () => {
  const actual = await vi.importActual<typeof AuthHelpersServer>("~/lib/auth.helpers.server");
  return {
    ...actual,
    getSession: vi.fn().mockResolvedValue(null),
    checkOwnership: vi.fn().mockResolvedValue({ isOwner: false, isAdmin: false, session: null }),
  };
});

import { checkOwnership } from "~/lib/auth.helpers.server";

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
