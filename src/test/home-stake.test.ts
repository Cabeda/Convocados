import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { homeStakeFromTable, getHomeStake } from "~/lib/homeStake.server";

const GAME_DAY = new Date("2026-06-10T19:00:00.000Z");
const HISTORY_DAY = new Date("2026-06-03T19:00:00.000Z");
const SEASON_OPEN = new Date("2026-06-01T00:00:00.000Z");
const SEASON_CLOSE = new Date("2026-06-30T00:00:00.000Z");

beforeEach(async () => {
  await prisma.gameHistory.deleteMany();
  await prisma.seasonMembership.deleteMany();
  await prisma.seasonRankSnapshot.deleteMany();
  await prisma.crew.deleteMany();
  await prisma.season.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

type TableInput = Parameters<typeof homeStakeFromTable>[4];

function player(name: string, points: number, rank: number) {
  return {
    name, points, rank, crewName: null, played: 1, wins: 1, draws: 0, losses: 0,
    goalsFor: 3, goalsAgainst: 0, goalDifference: 3, decidedBy: null,
    goals: 0, assists: 0, mvp: false, games: [],
  };
}

function crew(crewId: string, name: string, rank: number) {
  return {
    crewId, name, rank, points: 3, tieBreakTotal: 3, roundsRepresented: 1,
    roundsCounted: 1, gameScores: [],
  };
}

function table(overrides: Partial<{
  enabled: boolean;
  points: number;
  crewId: string | null;
  crewInTable: boolean;
  edges: number[];
}> = {}): TableInput {
  const crewId = overrides.crewId === undefined ? "crew-1" : overrides.crewId;
  return {
    enabled: overrides.enabled ?? true,
    edges: overrides.edges ?? [0, 2, 5, 8, 11, 14],
    members: [{ membershipId: "m1", name: "Viewer", crewId, crewName: crewId ? "Reds" : null, withdrawnAt: null }],
    standings: {
      gamesCount: 1,
      players: [player("Viewer", overrides.points ?? 3, 1), player("Other", 0, 2)],
      crews: overrides.crewInTable === false || !crewId ? [] : [crew(crewId, "Reds", 1)],
    },
  } as unknown as TableInput;
}

const SEASON = { id: "season-1", name: "Summer League" };
const build = (t: TableInput) => homeStakeFromTable("event-1", "League game", "Viewer", SEASON, t);

describe("homeStakeFromTable", () => {
  it("builds RP, Tier, Place, Crew place and the gap to the next Tier", () => {
    expect(build(table())).toEqual({
      eventId: "event-1",
      eventTitle: "League game",
      seasonId: "season-1",
      seasonName: "Summer League",
      rp: 3,
      tier: 1,
      tierName: "Silver",
      place: 1,
      crew: { name: "Reds", place: 1, placeCount: 1 },
      rpToNext: 2,
      nextTierName: "Gold",
    });
  });

  it("hides the Crew line for an uncrewed viewer", () => {
    expect(build(table({ crewId: null }))).toMatchObject({ crew: null, rp: 3 });
  });

  it("hides the Crew line when the Season table drops that Crew", () => {
    expect(build(table({ crewInTable: false }))).toMatchObject({ crew: null });
  });

  it("has no next Tier at the top Tier", () => {
    const stake = build(table({ points: 20 }));
    expect(stake).toMatchObject({ tier: 5, tierName: "Master", rpToNext: null, nextTierName: null });
  });

  it("returns null when Rank is disabled for the Event", () => {
    expect(build(table({ enabled: false }))).toBeNull();
  });

  it("returns null when the viewer has no Standing in the table", () => {
    expect(homeStakeFromTable("event-1", "League game", "Ghost", SEASON, table())).toBeNull();
  });
});

async function seed(opts: {
  status?: string;
  rankEnabled?: boolean;
  withHistory?: boolean;
  withCrew?: boolean;
} = {}) {
  const user = await prisma.user.create({ data: { id: "viewer", name: "Viewer", email: "viewer@test.com" } });
  const other = await prisma.user.create({ data: { id: "other", name: "Other", email: "other@test.com" } });
  const event = await prisma.event.create({
    data: {
      title: "League game",
      location: "Pitch",
      dateTime: GAME_DAY,
      rankEnabled: opts.rankEnabled ?? true,
    },
  });
  const me = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Viewer", userId: user.id } });
  const them = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Other", userId: other.id } });
  const season = await prisma.season.create({
    data: {
      eventId: event.id,
      name: "Summer League",
      status: opts.status ?? "active",
      registrationOpensAt: SEASON_OPEN,
      registrationClosesAt: SEASON_CLOSE,
      expectedGames: 8,
    },
  });
  if (opts.withCrew !== false) {
    const reds = await prisma.crew.create({ data: { seasonId: season.id, name: "Reds", sortOrder: 0 } });
    const blues = await prisma.crew.create({ data: { seasonId: season.id, name: "Blues", sortOrder: 1 } });
    await prisma.seasonMembership.create({
      data: { seasonId: season.id, eventPlayerId: me.id, userId: user.id, crewId: reds.id, joinedAt: new Date("2026-05-01") },
    });
    await prisma.seasonMembership.create({
      data: { seasonId: season.id, eventPlayerId: them.id, userId: other.id, crewId: blues.id, joinedAt: new Date("2026-05-01") },
    });
  }
  if (opts.withHistory !== false) {
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: HISTORY_DAY,
        status: "played",
        scoreOne: 3,
        scoreTwo: 0,
        teamOneName: "Reds",
        teamTwoName: "Blues",
        teamsSnapshot: JSON.stringify([
          { team: "Reds", players: [{ name: "Viewer", order: 0 }] },
          { team: "Blues", players: [{ name: "Other", order: 0 }] },
        ]),
      },
    });
  }
  return { user, event, season };
}

const asGame = (event: { id: string; title: string; dateTime: Date }) => ({
  id: event.id,
  title: event.title,
  dateTime: event.dateTime.toISOString(),
});

describe("getHomeStake", () => {
  it("derives the viewer's stake from the active Season covering the next game", async () => {
    const { user, event } = await seed();
    const stake = await getHomeStake(user.id, [asGame(event)]);
    expect(stake).toMatchObject({
      eventId: event.id,
      seasonName: "Summer League",
      rp: 3,
      tier: 1,
      tierName: "Silver",
      place: 1,
      crew: { name: "Reds", place: 1, placeCount: 2 },
      rpToNext: 2,
      nextTierName: "Gold",
    });
  });

  it("falls through games with no membership, no Season and no Standing", async () => {
    const { user, event } = await seed();
    const noPlayer = await prisma.event.create({ data: { title: "Not mine", location: "Pitch", dateTime: GAME_DAY } });
    const noSeason = await prisma.event.create({ data: { title: "No season", location: "Pitch", dateTime: GAME_DAY } });
    await prisma.eventPlayer.create({ data: { eventId: noSeason.id, name: "Viewer", userId: user.id } });
    const noStanding = await prisma.event.create({ data: { title: "No standing", location: "Pitch", dateTime: GAME_DAY } });
    await prisma.eventPlayer.create({ data: { eventId: noStanding.id, name: "Viewer", userId: user.id } });
    await prisma.season.create({
      data: {
        eventId: noStanding.id,
        name: "Empty",
        status: "active",
        registrationOpensAt: SEASON_OPEN,
        registrationClosesAt: SEASON_CLOSE,
        expectedGames: 8,
      },
    });

    const stake = await getHomeStake(user.id, [asGame(noPlayer), asGame(noSeason), asGame(noStanding), asGame(event)]);
    expect(stake?.eventId).toBe(event.id);
  });

  it("returns null when no active Season covers any up-next game", async () => {
    const { user, event } = await seed({ status: "review" });
    expect(await getHomeStake(user.id, [asGame(event)])).toBeNull();
  });

  it("returns null when Rank is disabled for the Event", async () => {
    const { user, event } = await seed({ rankEnabled: false });
    expect(await getHomeStake(user.id, [asGame(event)])).toBeNull();
  });

  it("returns null when the viewer has no Standing in the Season table", async () => {
    const { user, event } = await seed({ withHistory: false, withCrew: false });
    expect(await getHomeStake(user.id, [asGame(event)])).toBeNull();
  });

  it("returns null when there is no up-next game", async () => {
    const user = await prisma.user.create({ data: { id: "viewer", name: "Viewer", email: "viewer@test.com" } });
    expect(await getHomeStake(user.id, [])).toBeNull();
  });
});
