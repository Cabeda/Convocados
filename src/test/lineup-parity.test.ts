import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { applyTeamsSnapshotToGame, syncGameFromTeamResults } from "~/lib/gameDualWrite.server";
import { loadReplayGames } from "~/lib/gameRoster.server";
import {
  findLineupDisagreements,
  findLineupParity,
  reconcileLineupDisagreements,
} from "~/lib/lineupParity.server";

const DATE = new Date("2026-03-08T00:00:00Z");

function snapshot(teams: Array<[string, string[]]>): string {
  return JSON.stringify(
    teams.map(([team, players]) => ({
      team,
      players: players.map((name, order) => ({ name, order })),
    })),
  );
}

async function seedEvent(suffix = "p") {
  return prisma.event.create({
    data: {
      title: `Parity ${suffix}`,
      location: "Pitch",
      dateTime: DATE,
      durationMinutes: 90,
      sport: "Soccer",
      maxPlayers: 10,
      teamOneName: "Reds",
      teamTwoName: "Blues",
    },
  });
}

async function seedHistory(eventId: string, raw: string | null, id?: string, dateTime = DATE) {
  return prisma.gameHistory.create({
    data: {
      ...(id ? { id } : {}),
      eventId,
      dateTime,
      status: "played",
      scoreOne: 1,
      scoreTwo: 0,
      teamOneName: "Reds",
      teamTwoName: "Blues",
      teamsSnapshot: raw,
    },
  });
}

async function seedGame(eventId: string, id?: string) {
  return prisma.game.create({
    data: { ...(id ? { id } : {}), eventId, dateTime: DATE, status: "played", teamOneName: "Reds", teamTwoName: "Blues" },
  });
}

async function seedDrawn(gameId: string, eventId: string, entries: Array<[string, string]>) {
  for (const [index, [name, team]] of entries.entries()) {
    const ep = await prisma.eventPlayer.upsert({
      where: { eventId_name: { eventId, name } },
      create: { eventId, name },
      update: {},
    });
    await prisma.gameParticipant.create({
      data: { gameId, eventPlayerId: ep.id, order: index, status: "active", team },
    });
  }
}

function occurrence(id: string) {
  return { id, dateTime: DATE, status: "played", isFriendly: false, scoreOne: 1, scoreTwo: 0 };
}

function namesOf(teams: Array<{ name: string; players: string[] }>): string[] {
  return teams.flatMap((team) => team.players).sort();
}

beforeEach(async () => {
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.mvpVote.deleteMany();
  await prisma.matchEvent.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.game.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.event.deleteMany();
});

describe("one lineup writer: the mirror never re-freezes the snapshot", () => {
  it("applyTeamsSnapshotToGame writes Game + GameParticipant but leaves GameHistory.teamsSnapshot untouched", async () => {
    const event = await seedEvent("writer");
    const game = await seedGame(event.id);
    const frozen = snapshot([["Reds", ["Alice", "Bob"]], ["Blues", ["Cara", "Dan"]]]);
    const history = await seedHistory(event.id, frozen, game.id);

    const edited = snapshot([["Crimson", ["Alice", "Dan"]], ["Azure", ["Bob", "Cara"]]]);
    await applyTeamsSnapshotToGame(game, edited);

    const updatedGame = await prisma.game.findUniqueOrThrow({ where: { id: game.id } });
    expect(updatedGame.teamOneName).toBe("Crimson");
    expect(updatedGame.teamTwoName).toBe("Azure");
    const alice = await prisma.gameParticipant.findFirstOrThrow({
      where: { gameId: game.id, eventPlayer: { name: "Alice" } },
    });
    expect(alice.team).toBe("Crimson");
    const after = await prisma.gameHistory.findUniqueOrThrow({ where: { id: history.id } });
    expect(after.teamsSnapshot).toBe(frozen);
    // Team names remain labels of the history entity; only the lineup copy is
    // no longer re-frozen by the mirror.
    expect(after.teamOneName).toBe("Crimson");
  });

  it("syncGameFromTeamResults (teams PUT, randomize, MCP randomize) leaves the frozen snapshot untouched", async () => {
    const event = await seedEvent("live");
    const game = await seedGame(event.id);
    const frozen = snapshot([["Reds", ["Old"]], ["Blues", ["Stale"]]]);
    const history = await seedHistory(event.id, frozen, game.id);

    await syncGameFromTeamResults(game, [
      { name: "Lions", formation: "4-3-3", members: [{ name: "Alice", order: 0, slot: 0 }] },
      { name: "Tigers", formation: "4-4-2", members: [{ name: "Bob", order: 0, slot: 0 }] },
    ]);

    const updated = await prisma.game.findUniqueOrThrow({ where: { id: game.id } });
    expect(updated.teamOneName).toBe("Lions");
    expect(updated.teamTwoName).toBe("Tigers");
    const after = await prisma.gameHistory.findUniqueOrThrow({ where: { id: history.id } });
    expect(after.teamsSnapshot).toBe(frozen);
  });
});

describe("loadReplayGames keeps one precedence rule plus the no-lineup branch", () => {
  it("snapshot-only: a history lineup replays when no Game exists", async () => {
    const event = await seedEvent("snap-only");
    const history = await seedHistory(event.id, snapshot([["T1", ["SnapOne"]], ["T2", ["SnapTwo"]]]), "snap-only-h");
    const games = await loadReplayGames(event.id, [occurrence(history.id)]);
    expect(games).toHaveLength(1);
    expect(namesOf(games[0].teams)).toEqual(["SnapOne", "SnapTwo"]);
  });

  it("lineup-only: the Game roster replays with no history snapshot", async () => {
    const event = await seedEvent("game-only");
    const history = await seedHistory(event.id, null, "game-only-h");
    const game = await seedGame(event.id);
    await seedDrawn(game.id, event.id, [["LiveOne", "T1"], ["LiveTwo", "T2"]]);
    const games = await loadReplayGames(event.id, [occurrence(history.id)]);
    expect(games).toHaveLength(1);
    expect(namesOf(games[0].teams)).toEqual(["LiveOne", "LiveTwo"]);
  });

  it("both agreeing: one Game lineup replays", async () => {
    const event = await seedEvent("agree");
    const history = await seedHistory(event.id, snapshot([["T1", ["SameOne"]], ["T2", ["SameTwo"]]]), "agree-h");
    const game = await seedGame(event.id);
    await seedDrawn(game.id, event.id, [["SameOne", "T1"], ["SameTwo", "T2"]]);
    const games = await loadReplayGames(event.id, [occurrence(history.id)]);
    expect(games).toHaveLength(1);
    expect(namesOf(games[0].teams)).toEqual(["SameOne", "SameTwo"]);
  });

  it("both disagreeing: the Game lineup wins", async () => {
    const event = await seedEvent("disagree");
    const history = await seedHistory(event.id, snapshot([["T1", ["FrozenOne"]], ["T2", ["FrozenTwo"]]]), "disagree-h");
    const game = await seedGame(event.id);
    await seedDrawn(game.id, event.id, [["LiveOne", "T1"], ["LiveTwo", "T2"]]);
    const games = await loadReplayGames(event.id, [occurrence(history.id)]);
    expect(games).toHaveLength(1);
    expect(namesOf(games[0].teams)).toEqual(["LiveOne", "LiveTwo"]);
  });

  it("neither: a Game whose teams were never drawn is filtered out, not resurrected from a snapshot", async () => {
    const event = await seedEvent("neither");
    const history = await seedHistory(event.id, null, "neither-h");
    const game = await seedGame(event.id);
    await seedDrawn(game.id, event.id, [["BenchOne", ""], ["BenchTwo", ""]]);
    expect(await loadReplayGames(event.id, [occurrence(history.id)])).toEqual([]);
  });
});

describe("lineup parity report and backfill", () => {
  it("reports exactly the both-drawn disagreements", async () => {
    const disagree = await seedEvent("r-disagree");
    const h1 = await seedHistory(disagree.id, snapshot([["Reds", ["Alice"]], ["Blues", ["Bob"]]]), "r-disagree-h");
    const g1 = await seedGame(disagree.id);
    await seedDrawn(g1.id, disagree.id, [["Carol", "Reds"], ["Dave", "Blues"]]);

    const agree = await seedEvent("r-agree");
    await seedHistory(agree.id, snapshot([["Reds", ["SameA"]], ["Blues", ["SameB"]]]), "r-agree-h");
    const g2 = await seedGame(agree.id);
    await seedDrawn(g2.id, agree.id, [["samea", "Reds"], ["sameb", "Blues"]]); // case-insensitive agreement

    const rollOnly = await seedEvent("r-roll");
    await seedHistory(rollOnly.id, null, "r-roll-h");
    const g3 = await seedGame(rollOnly.id);
    await seedDrawn(g3.id, rollOnly.id, [["OnlyOne", "Reds"], ["OnlyTwo", "Blues"]]);

    const snapOnly = await seedEvent("r-snap");
    await seedHistory(snapOnly.id, snapshot([["Reds", ["Ghost"]], ["Blues", ["Phantom"]]]), "r-snap-h");
    const undrawnGame = await seedGame(snapOnly.id);
    await seedDrawn(undrawnGame.id, snapOnly.id, [["Bench", ""]]);

    const rows = await findLineupParity();
    const disagreements = findLineupDisagreements(rows);
    expect(disagreements).toHaveLength(1);
    expect(disagreements[0].historyId).toBe(h1.id);
    expect(rows.find((row) => row.gameId === g2.id)?.status).toBe("both");
    expect(rows.find((row) => row.gameId === g3.id)?.status).toBe("game-only");
    expect(rows.find((row) => row.gameId === undrawnGame.id)?.status).toBe("snapshot-only");
  });

  it("clears only disagreeing snapshots, is idempotent, and never touches Game-less or malformed rows", async () => {
    const bad = await seedEvent("b-disagree");
    await seedHistory(bad.id, snapshot([["Reds", ["Alice"]], ["Blues", ["Bob"]]]), "b-disagree-h");
    const badGame = await seedGame(bad.id);
    await seedDrawn(badGame.id, bad.id, [["Carol", "Reds"], ["Dave", "Blues"]]);

    const good = await seedEvent("b-agree");
    const goodSnap = snapshot([["Reds", ["X"]], ["Blues", ["Y"]]]);
    await seedHistory(good.id, goodSnap, "b-agree-h");
    const goodGame = await seedGame(good.id);
    await seedDrawn(goodGame.id, good.id, [["X", "Reds"], ["Y", "Blues"]]);

    const orphanSnap = snapshot([["Reds", ["Orphan"]], ["Blues", ["Ghost"]]]);
    // A different dateTime keeps this a genuine Game-less history: no Game
    // row can be resolved for it, so its snapshot must survive untouched.
    await seedHistory(good.id, orphanSnap, "b-orphan-h", new Date(DATE.getTime() + 86_400_000));

    const malformed = await seedEvent("b-malformed");
    await seedHistory(malformed.id, "{not json", "b-malformed-h");
    const malformedGame = await seedGame(malformed.id);
    await seedDrawn(malformedGame.id, malformed.id, [["Zed", "Reds"], ["Moe", "Blues"]]);

    const first = await reconcileLineupDisagreements();
    expect(first.cleared).toBe(1);
    expect((await prisma.gameHistory.findUniqueOrThrow({ where: { id: "b-disagree-h" } })).teamsSnapshot).toBeNull();
    expect((await prisma.gameHistory.findUniqueOrThrow({ where: { id: "b-agree-h" } })).teamsSnapshot).toBe(goodSnap);
    expect((await prisma.gameHistory.findUniqueOrThrow({ where: { id: "b-orphan-h" } })).teamsSnapshot).toBe(orphanSnap);
    expect((await prisma.gameHistory.findUniqueOrThrow({ where: { id: "b-malformed-h" } })).teamsSnapshot).toBe("{not json");

    const second = await reconcileLineupDisagreements();
    expect(second.cleared).toBe(0);
    expect(findLineupDisagreements(await findLineupParity())).toEqual([]);
  });

  it("classifies a Game with no history row and a never-drawn Game without resurrecting residue", async () => {
    const onlyGame = await seedEvent("no-history");
    const game = await seedGame(onlyGame.id);
    await seedDrawn(game.id, onlyGame.id, [["Solo", "Reds"]]);

    const undrawnEvent = await seedEvent("undrawn");
    await seedHistory(undrawnEvent.id, null, "undrawn-h");
    const undrawn = await seedGame(undrawnEvent.id);
    await seedDrawn(undrawn.id, undrawnEvent.id, [["Bench", ""]]);

    const rows = await findLineupParity();
    expect(rows.find((row) => row.gameId === game.id)).toMatchObject({
      historyId: null,
      status: "game-only",
      disagrees: false,
    });
    expect(rows.find((row) => row.gameId === undrawn.id)).toMatchObject({
      status: "neither",
      disagrees: false,
    });
  });

  it("treats a different number of drawn names on each side as a disagreement", async () => {
    const event = await seedEvent("count-mismatch");
    await seedHistory(event.id, snapshot([["Reds", ["One"]], ["Blues", ["Two", "Three"]]]), "count-h");
    const game = await seedGame(event.id);
    await seedDrawn(game.id, event.id, [["One", "Reds"], ["Two", "Blues"]]);
    expect(findLineupDisagreements(await findLineupParity())).toHaveLength(1);
  });

  it("returns no rows when there are no Games", async () => {
    const event = await seedEvent("empty");
    await seedHistory(event.id, snapshot([["Reds", ["A"]], ["Blues", ["B"]]]), "empty-h");
    expect(await findLineupParity()).toEqual([]);
    expect(await reconcileLineupDisagreements()).toEqual({ cleared: 0 });
  });
});
