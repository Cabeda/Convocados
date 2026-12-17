import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { computeLeaderboardPayload } from "~/lib/leaderboard.server";
import { deriveSeasonRank, getViewerGameRank } from "~/lib/seasonRank.server";
import { recalculateAllRatings } from "~/lib/elo.server";
import { resolveGameLineups } from "~/lib/settlement.server";
import { loadReplayGames, servedTeamsSnapshot } from "~/lib/gameRoster.server";
import { parseTeamsSnapshot } from "~/lib/gameSnapshot";

const SNAPSHOT = JSON.stringify([{ team: "T1", players: [{ name: "SnapOne", order: 0 }] }, { team: "T2", players: [{ name: "SnapTwo", order: 0 }] }]);
// The frozen copy names the same durable rows: a roll drawn before the team
// sync, so every GameParticipant.team is null but the grouping was recorded.
const MATCHING_SNAPSHOT = JSON.stringify([{ team: "T1", players: [{ name: "LiveOne", order: 0 }] }, { team: "T2", players: [{ name: "LiveTwo", order: 0 }] }]);
// A frozen snapshot naming one normalized player on both sides: standings
// calls such a game malformed, so every replay reader must agree.
const DUPLICATE_SNAPSHOT = JSON.stringify([{ team: "T1", players: [{ name: "Dup", order: 0 }] }, { team: "T2", players: [{ name: "dup", order: 0 }] }]);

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
  for (const name of ["LiveOne", "LiveTwo"]) {
    const user = await prisma.user.create({ data: { id: `u-${name}`, name, email: `${name}@test` } });
    await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: eventPlayer.get(name)!, userId: user.id } });
  }
  return { event, game, season };
}

async function seedDuplicateSnapshot(withGame: boolean) {
  const dateTime = new Date("2026-02-05T00:00:00Z");
  const event = await prisma.event.create({ data: { title: "Dup replay", location: "Pitch", dateTime, maxPlayers: 10, eloEnabled: true, rankEnabled: true } });
  await prisma.gameHistory.create({ data: { eventId: event.id, dateTime, status: "played", scoreOne: 1, scoreTwo: 0, teamOneName: "T1", teamTwoName: "T2", teamsSnapshot: DUPLICATE_SNAPSHOT } });
  if (!withGame) return { event };
  const game = await prisma.game.create({ data: { eventId: event.id, dateTime, status: "played", scoreOne: 1, scoreTwo: 0, teamOneName: "T1", teamTwoName: "T2" } });
  const one = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "LiveOne" } });
  const two = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "LiveTwo" } });
  await prisma.gameParticipant.createMany({
    data: [
      { gameId: game.id, eventPlayerId: one.id, order: 0, slot: 0, team: "T1" },
      { gameId: game.id, eventPlayerId: two.id, order: 0, slot: 0, team: "T2" },
    ],
  });
  return { event, game };
}

async function seedUndrawn(snapshot: string | null, participantNames = ["LiveOne", "LiveTwo"]) {
  const dateTime = new Date("2026-03-05T00:00:00Z");
  const event = await prisma.event.create({ data: { title: "Undrawn replay", location: "Pitch", dateTime, maxPlayers: 10, eloEnabled: true, rankEnabled: true } });
  await prisma.gameHistory.create({ data: { eventId: event.id, dateTime, status: "played", scoreOne: 11, scoreTwo: 11, teamOneName: "T1", teamTwoName: "T2", teamsSnapshot: snapshot } });
  const game = await prisma.game.create({ data: { eventId: event.id, dateTime, status: "played", scoreOne: 11, scoreTwo: 11, teamOneName: "T1", teamTwoName: "T2" } });
  for (const [index, name] of participantNames.entries()) {
    const eventPlayer = await prisma.eventPlayer.create({ data: { eventId: event.id, name } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: eventPlayer.id, order: index, slot: 0, team: null } });
  }
  const season = await prisma.season.create({ data: { eventId: event.id, name: "S1", status: "active", registrationOpensAt: new Date("2026-03-01T00:00:00Z"), registrationClosesAt: new Date("2026-04-01T00:00:00Z") } });
  return { event, game, season, dateTime };
}

const undrawnOccurrence = (game: { id: string; dateTime: Date }) => ({
  id: game.id,
  dateTime: game.dateTime,
  status: "played",
  isFriendly: false,
  scoreOne: 11,
  scoreTwo: 11,
});

describe("a duplicate-player frozen snapshot", () => {
  it("does not displace a drawn Game — replay and ELO keep the Game lineup", async () => {
    const { event } = await seedDuplicateSnapshot(true);
    const board = await computeLeaderboardPayload(event.id, null, new Request("http://localhost"));
    expect(board?.gamesCount).toBe(1);
    expect(board!.players.map((p) => p.name).sort()).toEqual(["LiveOne", "LiveTwo"]);
    expect(await recalculateAllRatings(event.id)).toBe(1);
    expect((await prisma.playerRating.findMany({ where: { eventId: event.id } })).map((r) => r.name).sort()).toEqual(["LiveOne", "LiveTwo"]);
  });

  it("is unparseable with no Game, so replay and ELO skip it", async () => {
    const { event } = await seedDuplicateSnapshot(false);
    const board = await computeLeaderboardPayload(event.id, null, new Request("http://localhost"));
    expect(board?.gamesCount).toBe(0);
    expect(board!.players).toEqual([]);
    expect(await recalculateAllRatings(event.id)).toBe(0);
  });
});

describe("replay reads the durable Game lineup, not the frozen snapshot", () => {
  it("uses GameParticipant for standings and Season Rank when the records disagree", async () => {
    const { event, season } = await seed();
    const board = await computeLeaderboardPayload(event.id, null, new Request("http://localhost"));
    expect(board?.gamesCount).toBe(1);
    expect(board!.players.map((p) => p.name).sort()).toEqual(["LiveOne", "LiveTwo"]);
    const rank = await deriveSeasonRank(event.id, season.id);
    expect(rank?.gamesCount).toBe(1);
    expect(rank!.players.find((p) => p.name === "LiveOne")?.display).toBe(3);
  });

  it("uses GameParticipant for ELO and settlement when the records disagree", async () => {
    const { event, game } = await seed();
    await recalculateAllRatings(event.id);
    const rated = (await prisma.playerRating.findMany({ where: { eventId: event.id } })).map((r) => r.name).sort();
    expect(rated).toEqual(["LiveOne", "LiveTwo"]);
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

  it("filters out a Game with no team assignment instead of resurrecting the snapshot", async () => {
    const { event, season } = await seed(false);
    const board = await computeLeaderboardPayload(event.id, null, new Request("http://localhost"));
    expect(board?.gamesCount).toBe(0);
    expect(board!.players).toEqual([]);
    expect((await deriveSeasonRank(event.id, season.id))?.gamesCount).toBe(0);
  });
});

describe("replay reconstructs a never-drawn roll whose frozen copy matches the durable rows", () => {
  it("returns the played Game with both sides and credits the draw once per player", async () => {
    const { event, game, season } = await seedUndrawn(MATCHING_SNAPSHOT);
    const [replayed] = await loadReplayGames(event.id, [undrawnOccurrence(game)]);
    expect(replayed?.teams).toEqual([
      { name: "T1", players: ["LiveOne"] },
      { name: "T2", players: ["LiveTwo"] },
    ]);
    // The replay seam and the history/PATCH seam now answer the same sides.
    expect(parseTeamsSnapshot(await servedTeamsSnapshot(event.id, {
      gameId: game.id,
      dateTime: game.dateTime,
      teamsSnapshot: MATCHING_SNAPSHOT,
    }))).toEqual(replayed.teams);

    const board = await computeLeaderboardPayload(event.id, season.id, new Request("http://localhost"));
    expect(board?.gamesCount).toBe(1);
    expect(board!.players.map((p) => [p.name, p.points, p.played]).sort(([a], [b]) => String(a).localeCompare(String(b)))).toEqual([
      ["LiveOne", 1, 1],
      ["LiveTwo", 1, 1],
    ]);
    expect((await deriveSeasonRank(event.id, season.id))?.gamesCount).toBe(1);
    expect(await recalculateAllRatings(event.id)).toBe(1);
    expect((await prisma.playerRating.findMany({ where: { eventId: event.id } })).map((r) => r.name).sort()).toEqual(["LiveOne", "LiveTwo"]);

    // The post-game Season Rank reveal no longer returns null for a player the
    // card shows as having played (it reads through loadReplayLineup).
    expect(await getViewerGameRank(event.id, undrawnOccurrence(game), "LiveOne")).toMatchObject({ counted: true, delta: 1 });
  });

  it("does not place a rolled name that the frozen copy does not name", async () => {
    const { event, game } = await seedUndrawn(MATCHING_SNAPSHOT, ["LiveOne", "LiveTwo", "Ghost"]);
    const [replayed] = await loadReplayGames(event.id, [undrawnOccurrence(game)]);
    expect(replayed?.teams).toEqual([
      { name: "T1", players: ["LiveOne"] },
      { name: "T2", players: ["LiveTwo"] },
    ]);
    expect(replayed.teams.flatMap((team) => team.players)).not.toContain("Ghost");
    const board = await computeLeaderboardPayload(event.id, null, new Request("http://localhost"));
    expect(board!.players.map((p) => p.name).sort()).toEqual(["LiveOne", "LiveTwo"]);
  });

  it("counts a duplicate history sibling once when recovering the lineup", async () => {
    const { event, dateTime } = await seedUndrawn(MATCHING_SNAPSHOT);
    // A reset/PATCH sibling without the frozen copy shares the one Game.
    await prisma.gameHistory.create({ data: { eventId: event.id, dateTime, status: "played", scoreOne: 11, scoreTwo: 11, teamOneName: "T1", teamTwoName: "T2", teamsSnapshot: null } });
    const board = await computeLeaderboardPayload(event.id, null, new Request("http://localhost"));
    expect(board?.gamesCount).toBe(1);
    expect(board!.players.map((p) => p.name).sort()).toEqual(["LiveOne", "LiveTwo"]);
  });

  it("still drops a Game with no snapshot and no team assignment (no invented lineup)", async () => {
    const { event, game, season } = await seedUndrawn(null);
    expect(await loadReplayGames(event.id, [undrawnOccurrence(game)])).toEqual([]);
    expect((await computeLeaderboardPayload(event.id, season.id, new Request("http://localhost")))?.gamesCount).toBe(0);
    expect((await deriveSeasonRank(event.id, season.id))?.gamesCount).toBe(0);
  });
});
