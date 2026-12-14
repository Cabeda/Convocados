import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { occurrenceRoster, occurrenceRosterNamesMap, servedTeamsSnapshot, withRosterNames } from "~/lib/gameRoster.server";
import { calculateAttendance } from "~/lib/attendance";

async function seedEvent() {
  return prisma.event.create({
    data: {
      title: "Roster",
      location: "Pitch",
      dateTime: new Date(Date.now() - 7200_000),
      maxPlayers: 10,
    },
  });
}

async function seedGame(eventId: string, at: Date, status = "played", teamNames: { teamOneName?: string; teamTwoName?: string } = {}) {
  return prisma.game.create({ data: { eventId, dateTime: at, status, ...teamNames } });
}

async function addParticipant(
  gameId: string,
  eventId: string,
  name: string,
  order: number,
  status = "active",
  team: string | null = null,
  slot: number | null = null,
) {
  const ep = await prisma.eventPlayer.upsert({
    where: { eventId_name: { eventId, name } },
    create: { eventId, name },
    update: {},
  });
  return prisma.gameParticipant.create({
    data: { gameId, eventPlayerId: ep.id, order, status, team, slot },
  });
}

beforeEach(async () => {
  await prisma.gameParticipant.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.game.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("occurrenceRoster", () => {
  it("prefers durable GameParticipant names over a poisoned snapshot", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id, event.dateTime);
    await addParticipant(game.id, event.id, "Real Rita", 0);

    const roster = await occurrenceRoster(event.id, {
      dateTime: event.dateTime,
      teamsSnapshot: JSON.stringify([{ team: "A", players: [{ name: "Ghost Gary", order: 0 }] }]),
    });
    expect(roster.fromGame).toBe(true);
    expect(roster.names).toEqual(["Real Rita"]);
    // The durable roster speaks even when no side was drawn: the snapshot's
    // ghost never played.
    expect(roster.playedNames).toEqual(["Real Rita"]);
  });

  it("reads who played from the drawn sides in both names and playedNames", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id, event.dateTime);
    await addParticipant(game.id, event.id, "Drawn Dana", 0, "active", "A", 0);
    await addParticipant(game.id, event.id, "Drawn Dev", 1, "active", "B", 1);
    await addParticipant(game.id, event.id, "Bench Bea", 2, "active", null, 2);

    const roster = await occurrenceRoster(event.id, { gameId: game.id, teamsSnapshot: null });

    // #2258 made `names` the who-played resolution (the durable drawn roll),
    // and `playedNames` answers the same for the ballot/banner readers: a
    // roster player never drawn into a side did not play.
    expect(roster.names).toEqual(["Drawn Dana", "Drawn Dev"]);
    expect(roster.playedNames).toEqual(["Drawn Dana", "Drawn Dev"]);
    expect(roster.teams?.map((t) => t.players)).toEqual([["Drawn Dana"], ["Drawn Dev"]]);
  });

  it("treats any assigned side as drawn for playedNames on a one-sided draw", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id, event.dateTime);
    await addParticipant(game.id, event.id, "Drawn Dana", 0, "active", "A", 0);
    await addParticipant(game.id, event.id, "Drawn Dev", 1, "active", "A", 1);
    await addParticipant(game.id, event.id, "Bench Bea", 2, "active", null, 2);
    await addParticipant(game.id, event.id, "Bench Ben", 3, "active", null, 3);

    const roster = await occurrenceRoster(event.id, { gameId: game.id, teamsSnapshot: null });

    // Who played is the side that was assigned, matching the batched
    // authorization rule; no complete drawn lineup means no display teams.
    expect(roster.names).toEqual(["Drawn Dana", "Drawn Dev"]);
    expect(roster.playedNames).toEqual(["Drawn Dana", "Drawn Dev"]);
    expect(roster.teams).toBeNull();
  });

  it("does not fall back to a stale complete snapshot for teams on a one-sided draw", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id, event.dateTime);
    await addParticipant(game.id, event.id, "Drawn Dana", 0, "active", "A", 0);
    await addParticipant(game.id, event.id, "Drawn Dev", 1, "active", "A", 1);
    await addParticipant(game.id, event.id, "Bench Bea", 2, "active", null, 2);

    const roster = await occurrenceRoster(event.id, {
      gameId: game.id,
      teamsSnapshot: JSON.stringify([
        { team: "A", players: [{ name: "Drawn Dana", order: 0 }, { name: "Drawn Dev", order: 1 }] },
        { team: "B", players: [{ name: "Bench Bea", order: 0 }] },
      ]),
    });

    // The banner must not place Bench Bea on side B from the stale snapshot
    // while `playedNames`/#2258 say she never played.
    expect(roster.playedNames).toEqual(["Drawn Dana", "Drawn Dev"]);
    expect(roster.teams).toBeNull();
  });

  it("treats an empty durable roll on an existing Game as authoritative (the snapshot is residue)", async () => {
    const event = await seedEvent();
    await seedGame(event.id, event.dateTime);

    const roster = await occurrenceRoster(event.id, {
      dateTime: event.dateTime,
      teamsSnapshot: JSON.stringify([{ team: "A", players: [{ name: "Snap Sam", order: 0 }] }]),
    });
    expect(roster.fromGame).toBe(true);
    expect(roster.names).toEqual([]);
    expect(roster.playedNames).toEqual([]);
    expect(roster.teams).toBeNull();
  });

  it("falls back to the snapshot only when the occurrence has no Game yet", async () => {
    const event = await seedEvent();

    const roster = await occurrenceRoster(event.id, {
      dateTime: event.dateTime,
      teamsSnapshot: JSON.stringify([{ team: "A", players: [{ name: "Snap Sam", order: 0 }] }]),
    });
    expect(roster.gameId).toBeNull();
    expect(roster.fromGame).toBe(false);
    expect(roster.names).toEqual(["Snap Sam"]);
  });

  it("returns empty names when neither GP nor snapshot has a roster", async () => {
    const event = await seedEvent();
    const roster = await occurrenceRoster(event.id, { dateTime: event.dateTime, teamsSnapshot: null });
    expect(roster.names).toEqual([]);
  });

  it("excludes pending (invite ghost) participants", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id, event.dateTime);
    await addParticipant(game.id, event.id, "Confirmed Cleo", 0);
    await addParticipant(game.id, event.id, "Ghost Gina", 1, "pending");

    const roster = await occurrenceRoster(event.id, { gameId: game.id });
    expect(roster.names).toEqual(["Confirmed Cleo"]);
  });

  it("excludes a bench participant (team null) when teammates were drawn", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id, event.dateTime);
    await addParticipant(game.id, event.id, "Drawn Dana", 0, "active", "A");
    await addParticipant(game.id, event.id, "Bench Ben", 1, "active", null);

    const roster = await occurrenceRoster(event.id, { gameId: game.id, teamsSnapshot: null });
    expect(roster.names).toEqual(["Drawn Dana"]);
  });

  it("occurrenceRosterNamesMap keys names per occurrence", async () => {
    const event = await seedEvent();
    const older = new Date(Date.now() - 14 * 86400_000);
    const g1 = await seedGame(event.id, older);
    const g2 = await seedGame(event.id, event.dateTime);
    await addParticipant(g1.id, event.id, "Old Olga", 0);
    await addParticipant(g2.id, event.id, "New Nia", 0);

    const map = await occurrenceRosterNamesMap(event.id, [
      { key: "g1", gameId: g1.id },
      { key: "g2", gameId: g2.id },
    ]);
    expect(map.get("g1")).toEqual(["Old Olga"]);
    expect(map.get("g2")).toEqual(["New Nia"]);
  });

  it("excludes archived participants", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id, event.dateTime);
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Archived Ana" } });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: ep.id, order: 0, archivedAt: new Date() },
    });

    const roster = await occurrenceRoster(event.id, { gameId: game.id, teamsSnapshot: null });
    expect(roster.names).toEqual([]);
  });
});

describe("servedTeamsSnapshot", () => {
  it("does not serve a bench player (team null) as a Team 1 player on a settled game", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id, event.dateTime);
    await addParticipant(game.id, event.id, "Drawn Dana", 0, "active", "A");
    await addParticipant(game.id, event.id, "Drawn Drew", 1, "active", "B");
    await addParticipant(game.id, event.id, "Bench Ben", 2, "active", null);

    const served = await servedTeamsSnapshot(event.id, {
      gameId: game.id,
      dateTime: event.dateTime,
      teamsSnapshot: JSON.stringify([
        { team: "A", players: [{ name: "Drawn Dana", order: 0 }, { name: "Bench Ben", order: 1 }] },
        { team: "B", players: [{ name: "Drawn Drew", order: 0 }] },
      ]),
    });

    const names = (JSON.parse(served ?? "[]") as Array<{ players: Array<{ name: string }> }>)
      .flatMap((team) => team.players.map((p) => p.name));
    expect(names).toEqual(["Drawn Dana", "Drawn Drew"]);
    expect(names).not.toContain("Bench Ben");
  });

  it("serves teamOne first even when teamTwoName sorts first alphabetically (Zebras/Ants)", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id, event.dateTime, "played", { teamOneName: "Zebras", teamTwoName: "Ants" });
    await addParticipant(game.id, event.id, "Zebra Zoe", 0, "active", "Zebras");
    await addParticipant(game.id, event.id, "Zebra Zak", 1, "active", "Zebras");
    await addParticipant(game.id, event.id, "Ant Andy", 0, "active", "Ants");
    await addParticipant(game.id, event.id, "Ant Anna", 1, "active", "Ants");

    const served = await servedTeamsSnapshot(event.id, {
      gameId: game.id,
      dateTime: event.dateTime,
      teamsSnapshot: JSON.stringify([
        { team: "Zebras", players: [{ name: "Zebra Zoe", order: 0 }, { name: "Zebra Zak", order: 1 }] },
        { team: "Ants", players: [{ name: "Ant Andy", order: 0 }, { name: "Ant Anna", order: 1 }] },
      ]),
    });

    // teams[0] is the scoreOne side for computeHistoryDeltas: alphabetical
    // group order would credit the losing Ants with the win.
    expect(JSON.parse(served ?? "null")).toEqual([
      { team: "Zebras", players: [{ name: "Zebra Zoe", order: 0, slot: null }, { name: "Zebra Zak", order: 1, slot: null }] },
      { team: "Ants", players: [{ name: "Ant Andy", order: 0, slot: null }, { name: "Ant Anna", order: 1, slot: null }] },
    ]);
  });

  it("borrows the frozen grouping in frozen order when no durable row carries a team (Zebras/Ants)", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id, event.dateTime);
    // Ants inserted first: insertion/alphabetical order must not win over the
    // frozen draw order, whose first side is teamOne.
    await addParticipant(game.id, event.id, "Ant Andy", 0);
    await addParticipant(game.id, event.id, "Zebra Zoe", 1);

    const served = await servedTeamsSnapshot(event.id, {
      gameId: game.id,
      dateTime: event.dateTime,
      teamsSnapshot: JSON.stringify([
        { team: "Zebras", players: [{ name: "Zebra Zoe", order: 1 }] },
        { team: "Ants", players: [{ name: "Ant Andy", order: 0 }] },
      ]),
    });

    expect(JSON.parse(served ?? "null")).toEqual([
      { team: "Zebras", players: [{ name: "Zebra Zoe", order: 1, slot: null }] },
      { team: "Ants", players: [{ name: "Ant Andy", order: 0, slot: null }] },
    ]);
  });

  it("borrows the frozen grouping when no durable row carries a team (pre-sync draw)", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id, event.dateTime);
    await addParticipant(game.id, event.id, "Ana", 0);
    await addParticipant(game.id, event.id, "Bruno", 1);
    await addParticipant(game.id, event.id, "Bench Ben", 2);

    const served = await servedTeamsSnapshot(event.id, {
      gameId: game.id,
      dateTime: event.dateTime,
      teamsSnapshot: JSON.stringify([
        { team: "Ninjas", players: [{ name: "Ana", order: 0 }] },
        { team: "Gunas", players: [{ name: "Bruno", order: 1 }] },
      ]),
    });

    expect(JSON.parse(served ?? "null")).toEqual([
      { team: "Ninjas", players: [{ name: "Ana", order: 0, slot: null }] },
      { team: "Gunas", players: [{ name: "Bruno", order: 1, slot: null }] },
    ]);
  });

  it("does not serve an undrawn case-variant namesake from the borrowed grouping", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id, event.dateTime);
    await addParticipant(game.id, event.id, "Sam", 0);
    await addParticipant(game.id, event.id, "SAM", 1);
    await addParticipant(game.id, event.id, "Kim", 2);

    const served = await servedTeamsSnapshot(event.id, {
      gameId: game.id,
      dateTime: event.dateTime,
      teamsSnapshot: JSON.stringify([
        { team: "Foxes", players: [{ name: "Sam", order: 0 }] },
        { team: "Lions", players: [{ name: "Kim", order: 2 }] },
      ]),
    });

    const names = (JSON.parse(served ?? "[]") as Array<{ players: Array<{ name: string }> }>)
      .flatMap((team) => team.players.map((p) => p.name));
    expect(names).toEqual(["Sam", "Kim"]);
  });
});

describe("calculateAttendance with injected roster names", () => {
  it("uses playerNames over a poisoned snapshot", async () => {
    const history = [
      {
        status: "played",
        dateTime: new Date("2026-01-01"),
        teamsSnapshot: JSON.stringify([{ team: "A", players: [{ name: "Ghost Gary", order: 0 }] }]),
        playerNames: ["Real Rita"],
      },
    ];
    const result = calculateAttendance(history);
    expect(result.players.map((p) => p.name)).toEqual(["Real Rita"]);
  });

  it("still reads the snapshot when playerNames is absent", async () => {
    const history = [
      {
        status: "played",
        dateTime: new Date("2026-01-01"),
        teamsSnapshot: JSON.stringify([{ team: "A", players: [{ name: "Snap Sam", order: 0 }] }]),
      },
    ];
    const result = calculateAttendance(history);
    expect(result.players.map((p) => p.name)).toEqual(["Snap Sam"]);
  });

  it("withRosterNames enriches rows with durable names", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id, event.dateTime);
    await addParticipant(game.id, event.id, "Real Rita", 0);
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: event.dateTime,
        status: "played",
        teamOneName: "A",
        teamTwoName: "B",
        teamsSnapshot: JSON.stringify([{ team: "A", players: [{ name: "Ghost Gary", order: 0 }] }]),
      },
    });

    const enriched = await withRosterNames(event.id, [history]);
    expect(enriched[0].playerNames).toEqual(["Real Rita"]);
  });

  it("withRosterNames excludes an undrawn roster player from the attendance names", async () => {
    const event = await seedEvent();
    const game = await seedGame(event.id, event.dateTime);
    await addParticipant(game.id, event.id, "Drawn Dana", 0, "active", "A", 0);
    await addParticipant(game.id, event.id, "Drawn Dev", 1, "active", "B", 1);
    await addParticipant(game.id, event.id, "Bench Bea", 2, "active", null, 2);
    const history = await prisma.gameHistory.create({
      data: { eventId: event.id, dateTime: event.dateTime, status: "played", teamOneName: "A", teamTwoName: "B" },
    });

    const enriched = await withRosterNames(event.id, [history]);

    // #2258: attendance/stats/priority count who played (the drawn roll),
    // so a player recorded for the Game but never drawn does not count.
    expect(enriched[0].playerNames).toEqual(["Drawn Dana", "Drawn Dev"]);
  });
});
