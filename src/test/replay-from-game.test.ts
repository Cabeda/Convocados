import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { computeLeaderboardPayload } from "~/lib/leaderboard.server";
import { deriveSeasonRank } from "~/lib/seasonRank.server";
import { recalculateAllRatings } from "~/lib/elo.server";
import { resolveGameLineups } from "~/lib/settlement.server";
import { loadReplayGames, loadReplayLineup } from "~/lib/gameRoster.server";

const SNAPSHOT = JSON.stringify([{ team: "T1", players: [{ name: "SnapOne", order: 0 }] }, { team: "T2", players: [{ name: "SnapTwo", order: 0 }] }]);

beforeEach(async () => {
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

async function seed(teamsAssigned = true) {
  const dateTime = new Date("2026-01-05T00:00:00Z");
  const event = await prisma.event.create({ data: { title: "Replay", location: "Pitch", dateTime, maxPlayers: 10, eloEnabled: true, rankEnabled: true } });
  await prisma.gameHistory.create({ data: { eventId: event.id, dateTime, status: "played", scoreOne: 1, scoreTwo: 0, teamOneName: "T1", teamTwoName: "T2", teamsSnapshot: SNAPSHOT } });
  const game = await prisma.game.create({ data: { eventId: event.id, dateTime, status: "played", scoreOne: 1, scoreTwo: 0, teamOneName: "T1", teamTwoName: "T2" } });
  const eventPlayer = new Map<string, string>();
  for (const name of ["LiveOne", "LiveTwo", "SnapOne", "SnapTwo"]) {
    eventPlayer.set(name, (await prisma.eventPlayer.create({ data: { eventId: event.id, name } })).id);
  }
  await prisma.gameParticipant.createMany({
    data: ["LiveOne", "LiveTwo"].map((name, index) => ({ gameId: game.id, eventPlayerId: eventPlayer.get(name)!, order: index, slot: 0, team: teamsAssigned ? (index === 0 ? "T1" : "T2") : null })),
  });
  const season = await prisma.season.create({ data: { eventId: event.id, name: "S1", status: "active", registrationOpensAt: new Date("2026-01-01T00:00:00Z"), registrationClosesAt: new Date("2026-02-01T00:00:00Z") } });
  for (const name of ["LiveOne", "LiveTwo", "SnapOne", "SnapTwo"]) {
    const user = await prisma.user.create({ data: { id: `u-${name}`, name, email: `${name}@test` } });
    await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: eventPlayer.get(name)!, userId: user.id } });
  }
  return { event, game, season };
}

describe("replay reads the frozen snapshot, not the drawn Game lineup", () => {
  it("uses the snapshot for standings and Season Rank when the records disagree", async () => {
    const { event, season } = await seed();
    const board = await computeLeaderboardPayload(event.id, null, new Request("http://localhost"));
    expect(board?.gamesCount).toBe(1);
    const snapOne = board!.players.find((p) => p.name === "SnapOne")!;
    expect(snapOne.played).toBe(1);
    expect(snapOne.wins).toBe(1);
    expect(board!.players.find((p) => p.name === "SnapTwo")!.losses).toBe(1);
    expect(board!.players.find((p) => p.name === "LiveOne")!.played).toBe(0);
    const rank = await deriveSeasonRank(event.id, season.id);
    expect(rank?.gamesCount).toBe(1);
    expect(rank!.players.find((p) => p.name === "SnapOne")?.display).toBe(3);
    expect(rank!.players.find((p) => p.name === "LiveOne")?.games).toBe(0);
  });

  it("uses the snapshot for ELO replay and the Game lineup for settlement when the records disagree", async () => {
    const { event, game } = await seed();
    await recalculateAllRatings(event.id);
    const rated = (await prisma.playerRating.findMany({ where: { eventId: event.id } })).map((r) => r.name).sort();
    expect(rated).toEqual(["SnapOne", "SnapTwo"]);
    const lineups = await resolveGameLineups(prisma, { id: event.id, currentGameId: null }, [{ id: game.id, dateTime: game.dateTime }]);
    expect([...(lineups.get(game.id) ?? [])].sort()).toEqual(["LiveOne", "LiveTwo"]);
  });

  it("counts one Game once when two histories share its dateTime", async () => {
    const { event, game } = await seed();
    await prisma.gameHistory.create({ data: { eventId: event.id, dateTime: game.dateTime, status: "played", scoreOne: 1, scoreTwo: 0, teamOneName: "T1", teamTwoName: "T2" } });
    expect((await computeLeaderboardPayload(event.id, null, new Request("http://localhost")))?.gamesCount).toBe(1);
    expect(await recalculateAllRatings(event.id)).toBe(1);
    expect((await prisma.playerRating.findMany({ where: { eventId: event.id } })).map((r) => r.gamesPlayed)).toEqual([1, 1]);
  });

  it("falls back to the Game lineup when the snapshot lists a player twice, counting her once everywhere", async () => {
    const { event } = await seed();
    await prisma.gameHistory.updateMany({
      where: { eventId: event.id },
      data: {
        teamsSnapshot: JSON.stringify([
          { team: "T1", players: [{ name: "LiveOne" }, { name: "LiveTwo" }] },
          { team: "T2", players: [{ name: "LiveTwo" }] },
        ]),
      },
    });
    const board = await computeLeaderboardPayload(event.id, null, new Request("http://localhost"));
    expect(board?.gamesCount).toBe(1);
    expect(board!.players.find((p) => p.name === "LiveOne")).toMatchObject({ played: 1, wins: 1, losses: 0 });
    expect(board!.players.find((p) => p.name === "LiveTwo")).toMatchObject({ played: 1, wins: 0, losses: 1 });
    await recalculateAllRatings(event.id);
    const rated = (await prisma.playerRating.findMany({ where: { eventId: event.id } })).sort((a, b) => a.name.localeCompare(b.name));
    expect(rated.map((r) => [r.name, r.gamesPlayed])).toEqual([
      ["LiveOne", 1],
      ["LiveTwo", 1],
    ]);
  });

  it("prefers the snapshot sibling when a null-snapshot sibling comes first", async () => {
    const { event, game } = await seed();
    const snapshotSibling = (await prisma.gameHistory.findFirst({ where: { eventId: event.id } }))!;
    const nullSibling = await prisma.gameHistory.create({
      data: { eventId: event.id, dateTime: game.dateTime, status: "played", scoreOne: 9, scoreTwo: 0, teamOneName: "T1", teamTwoName: "T2" },
    });

    // Occurrence order at one dateTime is not guaranteed (callers order by dateTime only),
    // so pin the dedupe directly in reversed order: teams, score and id from the snapshot sibling.
    const replayed = await loadReplayGames(event.id, [nullSibling, snapshotSibling]);
    expect(replayed).toHaveLength(1);
    expect(replayed[0].id).toBe(snapshotSibling.id);
    expect(replayed[0].scoreOne).toBe(1);
    expect(replayed[0].scoreTwo).toBe(0);
    expect(replayed[0].teams[0].players).toEqual(["SnapOne"]);
    expect(replayed[0].teams[1].players).toEqual(["SnapTwo"]);

    const board = await computeLeaderboardPayload(event.id, null, new Request("http://localhost"));
    expect(board?.gamesCount).toBe(1);
    expect(board!.players.find((p) => p.name === "SnapOne")).toMatchObject({ played: 1, wins: 1 });
    expect(board!.players.find((p) => p.name === "LiveOne")!.played).toBe(0);
    await recalculateAllRatings(event.id);
    const rated = (await prisma.playerRating.findMany({ where: { eventId: event.id } })).sort((a, b) => a.name.localeCompare(b.name));
    expect(rated.map((r) => [r.name, r.gamesPlayed])).toEqual([
      ["SnapOne", 1],
      ["SnapTwo", 1],
    ]);
  });

  it.each([
    ["malformed", "not json"],
    [
      "duplicate-player",
      JSON.stringify([
        { team: "T1", players: [{ name: "LiveOne" }, { name: "LiveTwo" }] },
        { team: "T2", players: [{ name: "LiveTwo" }] },
      ]),
    ],
  ])("prefers the valid snapshot sibling over a %s sibling in either order", async (_label, badSnapshot) => {
    const { event, game } = await seed();
    const valid = (await prisma.gameHistory.findFirst({ where: { eventId: event.id } }))!;
    const bad = await prisma.gameHistory.create({
      data: { eventId: event.id, dateTime: game.dateTime, status: "played", scoreOne: 9, scoreTwo: 0, teamOneName: "T1", teamTwoName: "T2", teamsSnapshot: badSnapshot },
    });

    for (const occurrences of [
      [bad, valid],
      [valid, bad],
    ]) {
      const replayed = await loadReplayGames(event.id, occurrences);
      expect(replayed).toHaveLength(1);
      expect(replayed[0].id).toBe(valid.id);
      expect(replayed[0].scoreOne).toBe(1);
      expect(replayed[0].scoreTwo).toBe(0);
      expect(replayed[0].teams[0].players).toEqual(["SnapOne"]);
      expect(replayed[0].teams[1].players).toEqual(["SnapTwo"]);
    }
  });

  it.each([
    ["malformed", "not json"],
    ["null", null],
  ])("loadReplayLineup finds the valid sibling snapshot behind a newer %s sibling", async (_label, badSnapshot) => {
    const { event, game } = await seed();
    const bad = await prisma.gameHistory.create({
      data: { eventId: event.id, dateTime: game.dateTime, status: "played", scoreOne: 9, scoreTwo: 0, teamOneName: "T1", teamTwoName: "T2", teamsSnapshot: badSnapshot },
    });

    // By the bad sibling's own id, and by dateTime alone: the valid snapshot sibling wins
    // over both the poisoned time slot and the drawn Game lineup.
    for (const occurrence of [{ id: bad.id, dateTime: game.dateTime }, { id: null, dateTime: game.dateTime }]) {
      const teams = await loadReplayLineup(event.id, occurrence);
      expect(teams?.[0].players).toEqual(["SnapOne"]);
      expect(teams?.[1].players).toEqual(["SnapTwo"]);
    }
  });

  it("prefers the newest valid snapshot when two differing valid siblings share a dateTime", async () => {
    const { event, game } = await seed();
    // The seed's history is the old sibling; add a newer one with flipped sides.
    const oldValid = (await prisma.gameHistory.findFirst({ where: { eventId: event.id } }))!;
    const newValid = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: game.dateTime,
        status: "played",
        scoreOne: 1,
        scoreTwo: 0,
        teamOneName: "T1",
        teamTwoName: "T2",
        teamsSnapshot: JSON.stringify([
          { team: "T1", players: [{ name: "SnapTwo" }] },
          { team: "T2", players: [{ name: "SnapOne" }] },
        ]),
      },
    });

    // Both occurrence orders must agree on the newest sibling, and with the single-occurrence path.
    for (const occurrences of [
      [oldValid, newValid],
      [newValid, oldValid],
    ]) {
      const replayed = await loadReplayGames(event.id, occurrences);
      expect(replayed).toHaveLength(1);
      expect(replayed[0].id).toBe(newValid.id);
      expect(replayed[0].scoreOne).toBe(1);
      expect(replayed[0].scoreTwo).toBe(0);
      expect(replayed[0].teams[0].players).toEqual(["SnapTwo"]);
      expect(replayed[0].teams[1].players).toEqual(["SnapOne"]);
    }
    const byTime = await loadReplayLineup(event.id, { id: null, dateTime: game.dateTime });
    expect(byTime?.[0].players).toEqual(["SnapTwo"]);
    expect(byTime?.[1].players).toEqual(["SnapOne"]);

    // Standings credit the newest sibling's sides, not the stale one.
    const board = await computeLeaderboardPayload(event.id, null, new Request("http://localhost"));
    expect(board?.gamesCount).toBe(1);
    expect(board!.players.find((p) => p.name === "SnapTwo")).toMatchObject({ played: 1, wins: 1 });
    expect(board!.players.find((p) => p.name === "SnapOne")).toMatchObject({ played: 1, losses: 1 });
  });

  it("keeps a Game with no team assignment when a snapshot exists", async () => {
    const { event, season } = await seed(false);
    const board = await computeLeaderboardPayload(event.id, null, new Request("http://localhost"));
    expect(board?.gamesCount).toBe(1);
    expect(board!.players.find((p) => p.name === "SnapOne")!.played).toBe(1);
    expect((await deriveSeasonRank(event.id, season.id))?.gamesCount).toBe(1);
  });
});
