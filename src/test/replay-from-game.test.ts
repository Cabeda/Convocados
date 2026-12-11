import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { computeLeaderboardPayload } from "~/lib/leaderboard.server";
import { deriveSeasonRank } from "~/lib/seasonRank.server";
import { recalculateAllRatings } from "~/lib/elo.server";
import { resolveGameLineups } from "~/lib/settlement.server";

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

  it("keeps a Game with no team assignment when a snapshot exists", async () => {
    const { event, season } = await seed(false);
    const board = await computeLeaderboardPayload(event.id, null, new Request("http://localhost"));
    expect(board?.gamesCount).toBe(1);
    expect(board!.players.find((p) => p.name === "SnapOne")!.played).toBe(1);
    expect((await deriveSeasonRank(event.id, season.id))?.gamesCount).toBe(1);
  });
});
