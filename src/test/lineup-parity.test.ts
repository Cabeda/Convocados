import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { loadReplayGames } from "~/lib/gameRoster.server";
import { applyTeamsSnapshotToGame } from "~/lib/gameDualWrite.server";
import { findLineupMismatches, reconcileLineupSnapshots } from "~/lib/lineupParity.server";

const at = (day: number) => new Date(`2026-01-${String(day).padStart(2, "0")}T00:00:00Z`);

function snapshot(teams: Array<[string, string[]]>): string {
  return JSON.stringify(teams.map(([team, players]) => ({
    team,
    players: players.map((name, order) => ({ name, order })),
  })));
}

async function seedEvent() {
  return prisma.event.create({
    data: { title: "Parity", location: "Pitch", dateTime: at(1), maxPlayers: 10 },
  });
}

async function seedGameLineup(eventId: string, dateTime: Date, teams: Array<[string, string[]]> | null) {
  const game = await prisma.game.create({
    data: {
      eventId, dateTime, status: "played", scoreOne: 1, scoreTwo: 0,
      teamOneName: teams?.[0]?.[0] ?? null, teamTwoName: teams?.[1]?.[0] ?? null,
    },
  });
  if (teams) {
    let order = 0;
    for (const [team, players] of teams) {
      for (const name of players) {
        const ep = await prisma.eventPlayer.upsert({
          where: { eventId_name: { eventId, name } },
          create: { eventId, name },
          update: {},
        });
        await prisma.gameParticipant.create({
          data: { gameId: game.id, eventPlayerId: ep.id, order: order++, team, status: "active" },
        });
      }
    }
  }
  return game;
}

async function seedHistory(eventId: string, dateTime: Date, teamsSnapshot: string | null, id?: string) {
  return prisma.gameHistory.create({
    data: {
      ...(id ? { id } : {}),
      eventId, dateTime, status: "played", scoreOne: 1, scoreTwo: 0,
      teamOneName: "T1", teamTwoName: "T2", teamsSnapshot,
    },
  });
}

function occurrence(history: { id: string; dateTime: Date }) {
  return { id: history.id, dateTime: history.dateTime, status: "played", isFriendly: false, scoreOne: 1, scoreTwo: 0 };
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

describe("loadReplayGames: one precedence rule plus the no-lineup branch (#2341)", () => {
  it("snapshot-only: no Game exists, the frozen lineup is the replay lineup", async () => {
    const event = await seedEvent();
    const history = await seedHistory(event.id, at(2), snapshot([["A", ["Snap One"]], ["B", ["Snap Two"]]]));

    const games = await loadReplayGames(event.id, [occurrence(history)]);

    expect(games).toHaveLength(1);
    expect(games[0].teams).toEqual([
      { name: "A", players: ["Snap One"] },
      { name: "B", players: ["Snap Two"] },
    ]);
  });

  it("lineup-only: the Game lineup replays, a null snapshot changes nothing", async () => {
    const event = await seedEvent();
    const game = await seedGameLineup(event.id, at(3), [["A", ["Live One"]], ["B", ["Live Two"]]]);
    const history = await seedHistory(event.id, at(3), null);

    const games = await loadReplayGames(event.id, [occurrence(history)]);

    expect(games).toHaveLength(1);
    expect(games[0].id).toBe(history.id);
    expect(games[0].teams).toEqual([
      { name: "A", players: ["Live One"] },
      { name: "B", players: ["Live Two"] },
    ]);
    expect(game.id).not.toBe(history.id);
  });

  it("both-agreeing: the shared lineup replays once", async () => {
    const event = await seedEvent();
    await seedGameLineup(event.id, at(4), [["A", ["One", "Two"]], ["B", ["Three"]]]);
    const history = await seedHistory(event.id, at(4), snapshot([["A", ["One", "Two"]], ["B", ["Three"]]]));

    const games = await loadReplayGames(event.id, [occurrence(history)]);

    expect(games).toHaveLength(1);
    expect(games[0].teams).toEqual([
      { name: "A", players: ["One", "Two"] },
      { name: "B", players: ["Three"] },
    ]);
  });

  it("both-disagreeing: the canonical Game lineup wins over the frozen snapshot", async () => {
    const event = await seedEvent();
    await seedGameLineup(event.id, at(5), [["A", ["Live One"]], ["B", ["Live Two"]]]);
    const history = await seedHistory(event.id, at(5), snapshot([["A", ["Snap One"]], ["B", ["Snap Two"]]]));

    const games = await loadReplayGames(event.id, [occurrence(history)]);

    expect(games).toHaveLength(1);
    expect(games[0].teams).toEqual([
      { name: "A", players: ["Live One"] },
      { name: "B", players: ["Live Two"] },
    ]);
  });

  it("neither: a Game whose teams were never drawn (and no snapshot) is omitted, not resurrected", async () => {
    const event = await seedEvent();
    const game = await seedGameLineup(event.id, at(6), null);
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Undrawn" } });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: ep.id, order: 0, team: null, status: "active" },
    });
    const history = await seedHistory(event.id, at(6), null);

    expect(await loadReplayGames(event.id, [occurrence(history)])).toEqual([]);
  });

  it("neither: an incomplete snapshot with no Game replays nothing", async () => {
    const event = await seedEvent();
    const history = await seedHistory(event.id, at(7), snapshot([["A", ["Only One"]]]));

    expect(await loadReplayGames(event.id, [occurrence(history)])).toEqual([]);
  });
});

describe("lineup parity (#2341)", () => {
  it("reports only both-drawn disagreements, and reconcile clears exactly those", async () => {
    const event = await seedEvent();

    // Agreeing: untouched.
    await seedGameLineup(event.id, at(2), [["A", ["One"]], ["B", ["Two"]]]);
    const agreeing = await seedHistory(event.id, at(2), snapshot([["A", ["One"]], ["B", ["Two"]]]));

    // Disagreeing: reported, then cleared.
    await seedGameLineup(event.id, at(3), [["A", ["Live One"]], ["B", ["Live Two"]]]);
    const disagreeing = await seedHistory(event.id, at(3), snapshot([["A", ["Snap One"]], ["B", ["Snap Two"]]]));

    // Snapshot-only (Game exists, never drawn): the legacy fallback, not a mismatch.
    await seedGameLineup(event.id, at(4), null);
    const snapshotOnly = await seedHistory(event.id, at(4), snapshot([["A", ["Snap One"]], ["B", ["Snap Two"]]]));

    // No Game at all: the pre-backfill row, not a mismatch.
    const noGame = await seedHistory(event.id, at(5), snapshot([["A", ["Snap One"]], ["B", ["Snap Two"]]]));

    // Lineup-only (null snapshot): the post-#2341 normal form, not a mismatch.
    await seedGameLineup(event.id, at(6), [["A", ["Live One"]], ["B", ["Live Two"]]]);
    await seedHistory(event.id, at(6), null);

    // Malformed snapshot: cannot name a lineup, so it cannot disagree; left alone.
    const malformed = await seedHistory(event.id, at(7), "{not-json");

    const mismatches = await findLineupMismatches(prisma, event.id);
    expect(mismatches.map((m) => m.historyId)).toEqual([disagreeing.id]);
    expect(mismatches[0].snapshotTeams).toEqual(["A", "B"]);
    expect(mismatches[0].gameTeams).toEqual(["A", "B"]);

    const result = await reconcileLineupSnapshots(prisma, event.id);
    expect(result).toEqual({ mismatched: 1, cleared: 1 });
    expect(await findLineupMismatches(prisma, event.id)).toEqual([]);

    const cleared = await prisma.gameHistory.findUniqueOrThrow({ where: { id: disagreeing.id } });
    expect(cleared.teamsSnapshot).toBeNull();
    for (const kept of [agreeing, snapshotOnly, noGame, malformed]) {
      const row = await prisma.gameHistory.findUniqueOrThrow({ where: { id: kept.id } });
      expect(row.teamsSnapshot).toBe(kept.teamsSnapshot);
    }

    // Idempotent: a second run finds nothing to do.
    expect(await reconcileLineupSnapshots(prisma, event.id)).toEqual({ mismatched: 0, cleared: 0 });
  });

  it("applyTeamsSnapshotToGame writes only the Game — the frozen snapshot is never touched", async () => {
    const event = await seedEvent();
    const game = await seedGameLineup(event.id, at(2), [["A", ["Old One"]], ["B", ["Old Two"]]]);
    const frozen = snapshot([["A", ["Ghost"]], ["B", ["Old Two"]]]);
    const history = await seedHistory(event.id, at(2), frozen);

    await applyTeamsSnapshotToGame(
      { id: game.id, eventId: event.id, dateTime: game.dateTime },
      snapshot([["A", ["New One"]], ["B", ["Old Two"]]]),
    );

    const row = await prisma.gameHistory.findUniqueOrThrow({ where: { id: history.id } });
    expect(row.teamsSnapshot).toBe(frozen);
    const participants = await prisma.gameParticipant.findMany({
      where: { gameId: game.id, team: { not: null } },
      include: { eventPlayer: true },
      orderBy: { eventPlayer: { name: "asc" } },
    });
    expect(participants.map((p) => `${p.team}:${p.eventPlayer.name}`)).toEqual([
      "A:New One", "B:Old Two",
    ]);
  });
});
