/**
 * A frozen snapshot keeps its stored casing while PlayerRating is keyed by an
 * exact name. Without one shared identity rule a name like "sam" splits into a
 * second rating row that team formation reads as unrated (1000). Every path in
 * this file plays the same game with that one case-variant spelling and checks
 * that standings, the ELO row and the formation lookup agree on "Sam".
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "~/lib/db.server";
import { recalculateAllRatings, processGame } from "~/lib/elo.server";
import { loadReplayGames } from "~/lib/gameRoster.server";
import { computeLeaderboardPayload } from "~/lib/leaderboard.server";
import { loadRatingMap } from "~/lib/teamFormation.server";
import { MVP_ELO_BONUS } from "~/lib/mvp.constants";

const DATE = new Date("2026-04-05T00:00:00Z");
const VARIANT_SNAPSHOT = JSON.stringify([
  { team: "T1", players: [{ name: "sam", order: 0 }] },
  { team: "T2", players: [{ name: "Bob", order: 0 }] },
]);

beforeEach(async () => {
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

async function seedEvent(options: {
  roster?: string[];
  snapshot?: string;
  mvpEloEnabled?: boolean;
  initialRatings?: { name: string; rating: number }[];
} = {}) {
  const event = await prisma.event.create({
    data: {
      title: "Casing",
      location: "Pitch",
      dateTime: DATE,
      maxPlayers: 2,
      eloEnabled: true,
      showCompetitiveData: true,
      mvpEloEnabled: options.mvpEloEnabled ?? false,
      teamOneName: "T1",
      teamTwoName: "T2",
    },
  });
  for (const name of options.roster ?? ["Sam", "Bob"]) {
    await prisma.eventPlayer.create({ data: { eventId: event.id, name } });
  }
  for (const seed of options.initialRatings ?? []) {
    await prisma.playerRating.create({ data: { eventId: event.id, name: seed.name, rating: seed.rating, initialRating: seed.rating } });
  }
  const history = await prisma.gameHistory.create({
    data: {
      eventId: event.id,
      dateTime: DATE,
      status: "played",
      scoreOne: 3,
      scoreTwo: 1,
      teamOneName: "T1",
      teamTwoName: "T2",
      teamsSnapshot: options.snapshot ?? VARIANT_SNAPSHOT,
    },
  });
  return { event, history };
}

const occurrence = (history: { id: string; dateTime: Date }) => ({
  id: history.id,
  dateTime: history.dateTime,
  status: "played",
  isFriendly: false,
  scoreOne: 3,
  scoreTwo: 1,
});

describe("case-variant snapshot identity through the replay and rating seam", () => {
  it("replay and standings show the roster spelling, not the snapshot casing", async () => {
    const { event, history } = await seedEvent();
    const [game] = await loadReplayGames(event.id, [occurrence(history)]);
    expect(game.teams.map((team) => team.players)).toEqual([["Sam"], ["Bob"]]);

    const board = await computeLeaderboardPayload(event.id, null, new Request("http://localhost"));
    expect(board?.gamesCount).toBe(1);
    expect(board!.players.map((player) => player.name)).toEqual(["Sam", "Bob"]);
  });

  it("recalculate writes one canonical ELO row and formation reads that rating", async () => {
    const { event, history } = await seedEvent();
    expect(await recalculateAllRatings(event.id)).toBe(1);
    const rows = await prisma.playerRating.findMany({ where: { eventId: event.id } });
    expect(rows.map((row) => row.name).sort()).toEqual(["Bob", "Sam"]);
    const sam = rows.find((row) => row.name === "Sam")!;
    expect(sam.gamesPlayed).toBe(1);
    expect(sam.rating).toBeGreaterThan(1000);
    expect((await loadRatingMap(event.id)).get("Sam")).toBe(sam.rating);
  });

  it("a direct processGame (the raw-MCP path) canonicalizes as well", async () => {
    const { event, history } = await seedEvent();
    const updates = await processGame(event.id, history.id, JSON.parse(VARIANT_SNAPSHOT), 3, 1);
    expect(updates.map((update) => update.name)).toEqual(["Sam", "Bob"]);
    const rows = await prisma.playerRating.findMany({ where: { eventId: event.id } });
    expect(rows.map((row) => row.name).sort()).toEqual(["Bob", "Sam"]);
  });

  it("a legacy variant rating row still rates its roster player in formation", async () => {
    const { event } = await seedEvent({ initialRatings: [{ name: "sam", rating: 1200 }] });
    expect((await loadRatingMap(event.id)).get("Sam")).toBe(1200);
  });

  it("the canonically spelled row wins when both spellings carry a seed", async () => {
    const { event } = await seedEvent({
      initialRatings: [
        { name: "sam", rating: 1200 },
        { name: "Sam", rating: 1300 },
      ],
    });
    expect((await loadRatingMap(event.id)).get("Sam")).toBe(1300);
    await recalculateAllRatings(event.id);
    const rows = await prisma.playerRating.findMany({ where: { eventId: event.id } });
    expect(rows.map((row) => row.name).sort()).toEqual(["Bob", "Sam"]);
    expect(rows.find((row) => row.name === "Sam")!.initialRating).toBe(1300);
  });

  it("a variant MVP vote credits the canonical row", async () => {
    const { event: votedEvent, history: voted } = await seedEvent({ mvpEloEnabled: true });
    await prisma.mvpVote.create({
      data: { gameHistoryId: voted.id, voterPlayerId: "voter", voterName: "Bob", votedForPlayerId: "voted", votedForName: "sam" },
    });
    const withVote = await processGame(votedEvent.id, voted.id, JSON.parse(VARIANT_SNAPSHOT), 3, 1);

    const { event: plainEvent, history: plain } = await seedEvent();
    const withoutVote = await processGame(plainEvent.id, plain.id, JSON.parse(VARIANT_SNAPSHOT), 3, 1);

    expect(withVote.find((u) => u.name === "Sam")!.delta - withoutVote.find((u) => u.name === "Sam")!.delta).toBe(MVP_ELO_BONUS);
    expect(await prisma.playerRating.findMany({ where: { eventId: votedEvent.id, name: "sam" } })).toEqual([]);
  });

  it("a variant manual seed survives the replay reset on the canonical row", async () => {
    const { event } = await seedEvent({ initialRatings: [{ name: "sam", rating: 1100 }] });
    await recalculateAllRatings(event.id);
    const rows = await prisma.playerRating.findMany({ where: { eventId: event.id } });
    expect(rows.map((row) => row.name).sort()).toEqual(["Bob", "Sam"]);
    expect(rows.find((row) => row.name === "Sam")!.initialRating).toBe(1100);
  });

  it("never guesses between two drawn case-variant namesakes", async () => {
    const ambiguousSnapshot = JSON.stringify([
      { team: "T1", players: [{ name: "SAM", order: 0 }] },
      { team: "T2", players: [{ name: "Bob", order: 0 }] },
    ]);
    const { event } = await seedEvent({ roster: ["Sam", "sam", "Bob"], snapshot: ambiguousSnapshot });
    await recalculateAllRatings(event.id);
    const rows = await prisma.playerRating.findMany({ where: { eventId: event.id } });
    expect(rows.map((row) => row.name).sort()).toEqual(["Bob", "SAM"]);
    expect((await loadRatingMap(event.id)).get("Sam")).toBeUndefined();
  });
});
