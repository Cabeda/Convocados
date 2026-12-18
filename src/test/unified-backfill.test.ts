import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { backfillUnifiedModel } from "~/lib/backfillUnified.server";
import { servedTeamsSnapshot } from "~/lib/gameRoster.server";

const DATE = new Date("2025-03-01T18:00:00.000Z");

async function seedEvent() {
  return prisma.event.create({
    data: {
      title: "Unified Backfill",
      location: "Pitch",
      dateTime: DATE,
      maxPlayers: 10,
      teamOneName: "A",
      teamTwoName: "B",
    },
  });
}

beforeEach(async () => {
  await prisma.mvpVote.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("backfillUnifiedModel — historical GameHistory", () => {
  const teamsSnapshot = JSON.stringify([
    { team: "A", formation: "4-4-2", players: [
      { name: "Rui", order: 0, slot: 1 },
      { name: "Tomas", order: 1, slot: 2 },
    ] },
    { team: "B", formation: "4-3-3", players: [
      { name: "Sofia", order: 0, slot: 1 },
    ] },
  ]);
  const paymentsSnapshot = JSON.stringify([
    { playerName: "Rui", amount: 5, status: "paid", method: "mbway" },
    { playerName: "Tomas", amount: 5, status: "pending" },
  ]);

  it("materialises Game, participants, payments and links MVP votes", async () => {
    const event = await seedEvent();
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: DATE, status: "played", source: "historical",
        teamOneName: "A", teamTwoName: "B", scoreOne: 6, scoreTwo: 3,
        teamsSnapshot, paymentsSnapshot,
      },
    });
    const vote = await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id,
        voterPlayerId: "p1", voterName: "Rui",
        votedForPlayerId: "p2", votedForName: "Sofia",
      },
    });

    const result = await backfillUnifiedModel({ eventId: event.id });

    expect(result.historiesScanned).toBe(1);
    expect(result.gamesCreated).toBe(1);
    expect(result.participantsUpserted).toBe(3);
    expect(result.paymentsCreated).toBe(2);
    expect(result.votesLinked).toBe(1);

    const game = await prisma.game.findFirstOrThrow({ where: { eventId: event.id } });
    expect(game.source).toBe("historical");
    expect(game.status).toBe("played");
    expect(game.scoreOne).toBe(6);
    expect(game.teamOneFormation).toBe("4-4-2");
    expect(game.teamTwoFormation).toBe("4-3-3");

    const rui = await prisma.eventPlayer.findFirstOrThrow({ where: { eventId: event.id, name: "Rui" } });
    const participant = await prisma.gameParticipant.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: rui.id } },
    });
    expect(participant.team).toBe("A");
    expect(participant.slot).toBe(1);

    const payment = await prisma.gamePayment.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: rui.id } },
    });
    expect(payment.status).toBe("paid");
    expect(payment.method).toBe("mbway");
    expect(payment.amount).toBe(5);

    const linkedVote = await prisma.mvpVote.findUniqueOrThrow({ where: { id: vote.id } });
    expect(linkedVote.gameId).toBe(game.id);

    // GameHistory remains the authoritative legacy record until contract phase.
    expect(await prisma.gameHistory.count({ where: { id: history.id } })).toBe(1);
  });

  it("stamps a created Game with its history's creation time, not backfill time", async () => {
    const event = await seedEvent();
    const historyCreatedAt = new Date("2025-03-02T10:00:00.000Z");
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: DATE, status: "played", source: "historical",
        teamOneName: "A", teamTwoName: "B", scoreOne: 6, scoreTwo: 3,
        teamsSnapshot, createdAt: historyCreatedAt,
      },
    });

    await backfillUnifiedModel({ eventId: event.id });

    const game = await prisma.game.findFirstOrThrow({ where: { eventId: event.id } });
    expect(game.createdAt.getTime()).toBe(historyCreatedAt.getTime());
    expect(game.createdAt.getTime()).toBeLessThanOrEqual(history.createdAt.getTime());
  });

  it("serialises two concurrent expands so one occurrence gets exactly one Game", async () => {
    const event = await seedEvent();
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: DATE, status: "played", source: "historical",
        teamOneName: "A", teamTwoName: "B", scoreOne: 6, scoreTwo: 3,
        teamsSnapshot,
      },
    });

    await Promise.all([
      backfillUnifiedModel({ eventId: event.id }),
      backfillUnifiedModel({ eventId: event.id }),
    ]);

    expect(await prisma.game.count({ where: { eventId: event.id } })).toBe(1);
  });

  it("serialises a full sweep against a per-event expand so one occurrence gets exactly one Game", async () => {
    const event = await seedEvent();
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: DATE, status: "played", source: "historical",
        teamOneName: "A", teamTwoName: "B", scoreOne: 6, scoreTwo: 3,
        teamsSnapshot,
      },
    });

    await Promise.all([
      backfillUnifiedModel({}),
      backfillUnifiedModel({ eventId: event.id }),
    ]);

    expect(await prisma.game.count({ where: { eventId: event.id } })).toBe(1);
  });

  it("sweeps every event once, summing counters and reporting global progress", async () => {
    const eventA = await seedEvent();
    const eventB = await prisma.event.create({
      data: {
        title: "Second", location: "Pitch", dateTime: DATE,
        maxPlayers: 10, teamOneName: "A", teamTwoName: "B",
      },
    });
    for (const eventId of [eventA.id, eventB.id]) {
      await prisma.gameHistory.create({
        data: {
          eventId, dateTime: DATE, status: "played", source: "historical",
          teamOneName: "A", teamTwoName: "B", teamsSnapshot, paymentsSnapshot,
        },
      });
    }

    const progress: Array<[number, number]> = [];
    const result = await backfillUnifiedModel({
      onProgress: (done, total) => progress.push([done, total]),
    });

    expect(result.historiesScanned).toBe(2);
    expect(result.gamesCreated).toBe(2);
    expect(result.participantsUpserted).toBe(6);
    expect(result.paymentsCreated).toBe(4);
    expect(progress).toEqual([[1, 2], [2, 2]]);
    expect(await prisma.game.count()).toBe(2);
  });

  it("is idempotent — a second run creates nothing and duplicates nothing", async () => {
    const event = await seedEvent();
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: DATE, status: "played", source: "historical",
        teamOneName: "A", teamTwoName: "B", scoreOne: 6, scoreTwo: 3,
        teamsSnapshot, paymentsSnapshot,
      },
    });

    await backfillUnifiedModel({ eventId: event.id });
    const second = await backfillUnifiedModel({ eventId: event.id });

    expect(second.gamesCreated).toBe(0);
    expect(second.gamesReused).toBe(1);
    expect(second.paymentsCreated).toBe(0);
    expect(second.paymentsSkipped).toBe(2);
    expect(second.votesLinked).toBe(0);
    expect(await prisma.game.count({ where: { eventId: event.id } })).toBe(1);
    expect(await prisma.gamePayment.count()).toBe(2);
  });
});

describe("backfillUnifiedModel — never clobbers live settlement", () => {
  it("reuses an existing played Game and keeps its GamePayment rows", async () => {
    const event = await seedEvent();
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: DATE, status: "played", teamOneName: "A", teamTwoName: "B" },
    });
    const rui = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Rui" } });
    await prisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: rui.id, playerName: "Rui", amount: 5, status: "paid" },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: DATE, status: "played", source: "live",
        teamOneName: "A", teamTwoName: "B", scoreOne: 1, scoreTwo: 0,
        paymentsSnapshot: JSON.stringify([{ playerName: "Rui", amount: 5, status: "pending" }]),
      },
    });

    const result = await backfillUnifiedModel({ eventId: event.id });

    expect(result.gamesCreated).toBe(0);
    expect(result.gamesReused).toBe(1);
    expect(result.paymentsCreated).toBe(0);
    expect(result.paymentsSkipped).toBe(1);
    expect(await prisma.game.count({ where: { eventId: event.id } })).toBe(1);

    const payment = await prisma.gamePayment.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: rui.id } },
    });
    expect(payment.status).toBe("paid");
  });
});

describe("backfillUnifiedModel — an existing Game owns the durable roll", () => {
  const teamsSnapshot = JSON.stringify([
    { team: "A", players: [{ name: "Alice", order: 0 }] },
    { team: "B", players: [{ name: "Bob", order: 0 }] },
  ]);
  const paymentsSnapshot = JSON.stringify([{ playerName: "Alice", amount: 5, status: "pending" }]);

  it("does not recreate an identity erased by a purge or merge", async () => {
    const event = await seedEvent();
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: DATE, status: "played", teamOneName: "A", teamTwoName: "B" },
    });
    // The surviving identity owns a durable row; Alice's was erased and now
    // survives only in the frozen snapshot.
    const bob = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bob.id, order: 0 } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: DATE, status: "played", source: "historical",
        teamOneName: "A", teamTwoName: "B", teamsSnapshot, paymentsSnapshot,
      },
    });

    const result = await backfillUnifiedModel({ eventId: event.id });

    expect(result.gamesCreated).toBe(0);
    expect(result.gamesReused).toBe(1);
    expect(await prisma.eventPlayer.findFirst({ where: { eventId: event.id, name: "Alice" } })).toBeNull();
    expect(await prisma.gameParticipant.count({ where: { gameId: game.id, eventPlayer: { name: "Alice" } } })).toBe(0);
    expect(await prisma.gamePayment.count({ where: { gameId: game.id, playerName: "Alice" } })).toBe(0);
  });

  it("does not recreate a purged identity when a Game has no roster left", async () => {
    const event = await seedEvent();
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: DATE, status: "played", teamOneName: "A", teamTwoName: "B" },
    });
    // Purged as the occurrence's only player: no EventPlayer, no participant,
    // no payment — the name survives only in the snapshot.
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: DATE, status: "played", source: "historical",
        teamOneName: "A", teamTwoName: "B", teamsSnapshot, paymentsSnapshot,
      },
    });

    const result = await backfillUnifiedModel({ eventId: event.id });

    expect(result.gamesReused).toBe(1);
    expect(await prisma.eventPlayer.count({ where: { eventId: event.id, name: "Alice" } })).toBe(0);
    expect(await prisma.gameParticipant.count({ where: { gameId: game.id } })).toBe(0);
    expect(await prisma.gamePayment.count({ where: { gameId: game.id } })).toBe(0);
  });

  it("does not re-seat an emptied Game when the same display name returns", async () => {
    const event = await seedEvent();
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: DATE, status: "played", teamOneName: "A", teamTwoName: "B" },
    });
    // A returning RSVP/claim recreates the identity under the same name.
    const alice = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice" } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: DATE, status: "played", source: "historical",
        teamOneName: "A", teamTwoName: "B", teamsSnapshot, paymentsSnapshot,
      },
    });

    const result = await backfillUnifiedModel({ eventId: event.id });

    // An existing Game's empty roll is authoritative: the snapshot is residue
    // and must not re-add the participant or charge that a purge removed.
    expect(result.gamesReused).toBe(1);
    expect(await prisma.gameParticipant.count({ where: { gameId: game.id, eventPlayerId: alice.id } })).toBe(0);
    expect(await prisma.gamePayment.count({ where: { gameId: game.id, playerName: "Alice" } })).toBe(0);
  });

  it("does not promote a durable bench row to drawn from the frozen snapshot", async () => {
    const event = await seedEvent();
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: DATE, status: "played", teamOneName: "A", teamTwoName: "B", scoreOne: 2, scoreTwo: 0 },
    });
    const dana = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Drawn Dana" } });
    const drew = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Drawn Drew" } });
    const bench = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bench Ben" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: dana.id, order: 0, team: "A" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: drew.id, order: 1, team: "B" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bench.id, order: 2, team: null } });
    const snapshot = JSON.stringify([
      { team: "A", players: [{ name: "Drawn Dana", order: 0 }, { name: "Bench Ben", order: 1 }] },
      { team: "B", players: [{ name: "Drawn Drew", order: 0 }] },
    ]);
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: DATE, status: "played", source: "historical",
        teamOneName: "A", teamTwoName: "B", teamsSnapshot: snapshot, scoreOne: 2, scoreTwo: 0,
      },
    });

    await backfillUnifiedModel({ eventId: event.id });

    const benchRow = await prisma.gameParticipant.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: bench.id } },
    });
    expect(benchRow.team).toBeNull();
    const served = await servedTeamsSnapshot(event.id, { gameId: game.id, dateTime: DATE, teamsSnapshot: snapshot });
    const names = (JSON.parse(served ?? "[]") as Array<{ players: Array<{ name: string }> }>)
      .flatMap((team) => team.players.map((p) => p.name));
    expect(names).toEqual(["Drawn Dana", "Drawn Drew"]);
  });

  it("still refreshes teams onto an all-teamless durable roll (pre-sync draw)", async () => {
    const event = await seedEvent();
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: DATE, status: "played", teamOneName: "A", teamTwoName: "B", scoreOne: 2, scoreTwo: 0 },
    });
    const ana = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana" } });
    const bruno = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bruno" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ana.id, order: 0, team: null } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bruno.id, order: 1, team: null } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: DATE, status: "played", source: "historical",
        teamOneName: "A", teamTwoName: "B", scoreOne: 2, scoreTwo: 0,
        teamsSnapshot: JSON.stringify([
          { team: "A", players: [{ name: "Ana", order: 0 }] },
          { team: "B", players: [{ name: "Bruno", order: 1 }] },
        ]),
      },
    });

    await backfillUnifiedModel({ eventId: event.id });

    const anaRow = await prisma.gameParticipant.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: ana.id } },
    });
    const brunoRow = await prisma.gameParticipant.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: bruno.id } },
    });
    // No durable row carried a team when the expand started, so the frozen
    // grouping still materialises onto the roll (the pre-sync draw case the
    // borrowed-grouping read relies on) — Bruno is not stranded teamless
    // just because Ana was refreshed first.
    expect(anaRow.team).toBe("A");
    expect(brunoRow.team).toBe("B");
  });
});

describe("backfillUnifiedModel — edge cases", () => {
  it("maps a cancelled history to a cancelled Game with no roster", async () => {
    const event = await seedEvent();
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: DATE, status: "cancelled", source: "live",
        teamOneName: "A", teamTwoName: "B",
      },
    });

    await backfillUnifiedModel({ eventId: event.id });

    const game = await prisma.game.findFirstOrThrow({ where: { eventId: event.id } });
    expect(game.status).toBe("cancelled");
    expect(await prisma.gameParticipant.count({ where: { gameId: game.id } })).toBe(0);
  });

  it("skips payments for an untracked game", async () => {
    const event = await seedEvent();
    const game = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: DATE, status: "played",
        teamOneName: "A", teamTwoName: "B", paymentMode: "untracked",
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: DATE, status: "played", source: "live",
        teamOneName: "A", teamTwoName: "B",
        paymentsSnapshot: JSON.stringify([{ playerName: "Rui", amount: 5, status: "pending" }]),
      },
    });

    const result = await backfillUnifiedModel({ eventId: event.id });

    expect(result.paymentsCreated).toBe(0);
    expect(result.paymentsSkipped).toBe(0);
    expect(await prisma.gamePayment.count({ where: { gameId: game.id } })).toBe(0);
  });

  it("tolerates malformed snapshots without throwing", async () => {
    const event = await seedEvent();
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: DATE, status: "played", source: "historical",
        teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: "{not valid json",
        paymentsSnapshot: "[also broken",
      },
    });

    const result = await backfillUnifiedModel({ eventId: event.id });

    expect(result.gamesCreated).toBe(1);
    expect(result.participantsUpserted).toBe(0);
    expect(result.paymentsCreated).toBe(0);
    const game = await prisma.game.findFirstOrThrow({ where: { eventId: event.id } });
    expect(game.teamOneFormation).toBeNull();
  });
});
