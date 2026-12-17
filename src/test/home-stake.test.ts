import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "~/lib/db.server";
import {
  deriveHomeStake,
  getHomeStake,
  type HomeStakeTable,
} from "~/lib/homeStake.server";
import { scaledTierEdges } from "~/lib/seasonRank";

const DAY = 24 * 60 * 60 * 1000;
const edges = scaledTierEdges(8); // [0, 2, 5, 8, 11, 14]

const meta = { eventId: "evt-1", eventTitle: "Stake Game" };

function table(overrides: Partial<HomeStakeTable> = {}): HomeStakeTable {
  return {
    players: [{ name: "Home User", points: 6 }, { name: "Rival", points: 9 }],
    edges,
    crews: [{ crewId: "crew-1", rank: 1 }],
    members: [{ name: "Home User", crewId: "crew-1" }],
    ...overrides,
  };
}

const viewer = new Set(["home user"]);

describe("deriveHomeStake — the shared Season table projection", () => {
  it("reports RP, Tier, Crew Place and RP to the next Tier", () => {
    expect(deriveHomeStake(meta, viewer, table())).toEqual({
      ...meta,
      rp: 6,
      tierName: "Gold",
      nextTierName: "Platinum",
      toNextRp: 2,
      pct: 33,
      crewPlace: 1,
    });
  });

  it("leaves Crew Place null for an uncrewed viewer but keeps the rest of the card", () => {
    const stake = deriveHomeStake(meta, viewer, table({ members: [{ name: "Home User", crewId: null }] }));
    expect(stake).toMatchObject({ rp: 6, tierName: "Gold", crewPlace: null });
  });

  it("leaves the next-Tier chase null at the top Tier", () => {
    const stake = deriveHomeStake(meta, viewer, table({ players: [{ name: "Home User", points: 14 }] }));
    expect(stake).toMatchObject({ rp: 14, tierName: "Master", toNextRp: null, nextTierName: null, pct: 100 });
  });

  it("returns null when the viewer has no standing in the table", () => {
    expect(deriveHomeStake(meta, new Set(["ghost"]), table())).toBeNull();
  });

  it("keeps Tier strings null if a Season ever carries more Tiers than the catalogue", () => {
    const stake = deriveHomeStake(meta, viewer, table({
      players: [{ name: "Home User", points: 17 }],
      edges: [...edges, 17],
    }));
    expect(stake).toMatchObject({ tierName: null, toNextRp: null, nextTierName: null, pct: 100 });
  });
});

beforeEach(async () => {
  await prisma.seasonRankSnapshot.deleteMany();
  await prisma.seasonMembership.deleteMany();
  await prisma.crew.deleteMany();
  await prisma.season.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.player.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

async function seedUser(id = "stake-user") {
  return prisma.user.create({
    data: { id, name: "Home User", email: `${id}@test.com`, emailVerified: true },
  });
}

async function seedStakeEvent(
  user: { id: string },
  opts: {
    title?: string;
    status?: string;
    rankEnabled?: boolean;
    season?: boolean;
    played?: boolean;
    crew?: boolean;
    offsetDays?: number;
  } = {},
) {
  const dateTime = new Date(Date.now() + (opts.offsetDays ?? 1) * DAY);
  const event = await prisma.event.create({
    data: {
      title: opts.title ?? "Stake Game",
      location: "Pitch",
      dateTime,
      maxPlayers: 10,
      ownerId: user.id,
      rankEnabled: opts.rankEnabled ?? true,
    },
  });
  await prisma.player.create({ data: { eventId: event.id, name: "Home User", userId: user.id } });
  if (opts.season === false) return { event, season: null };
  const season = await prisma.season.create({
    data: {
      eventId: event.id,
      name: opts.title ?? "Season",
      status: opts.status ?? "active",
      registrationOpensAt: new Date(Date.now() - 7 * DAY),
      registrationClosesAt: new Date(Date.now() + 7 * DAY),
    },
  });
  if (opts.played !== false) {
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() - DAY),
        status: "played",
        scoreOne: 1,
        scoreTwo: 0,
        teamOneName: "A",
        teamTwoName: "B",
        isFriendly: false,
        teamsSnapshot: JSON.stringify([
          { team: "A", players: [{ name: "Home User", order: 0 }] },
          { team: "B", players: [{ name: "Rival", order: 0 }] },
        ]),
      },
    });
  }
  if (opts.crew !== false) {
    const crew = await prisma.crew.create({ data: { seasonId: season.id, name: "Crew A", sortOrder: 0 } });
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Home User", userId: user.id } });
    await prisma.seasonMembership.create({
      data: { seasonId: season.id, eventPlayerId: ep.id, userId: user.id, crewId: crew.id, status: "active" },
    });
  }
  return { event, season };
}

const gameOf = (event: { id: string; title: string; dateTime: Date }) => ({
  eventId: event.id,
  eventTitle: event.title,
  dateTime: event.dateTime,
});

describe("getHomeStake — the Up-next games seam", () => {
  it("returns null when there are no games", async () => {
    const user = await seedUser();
    expect(await getHomeStake(user.id, [])).toBeNull();
  });

  it("derives the viewer's stake from the live Season table", async () => {
    const user = await seedUser();
    const { event } = await seedStakeEvent(user);
    expect(await getHomeStake(user.id, [gameOf(event)])).toMatchObject({
      eventId: event.id,
      eventTitle: "Stake Game",
      rp: 3,
      tierName: "Silver",
      toNextRp: 2,
      nextTierName: "Gold",
      crewPlace: 1,
    });
  });

  it("returns null with no Season", async () => {
    const user = await seedUser();
    const { event } = await seedStakeEvent(user, { season: false });
    expect(await getHomeStake(user.id, [gameOf(event)])).toBeNull();
  });

  it("skips an inactive Season", async () => {
    const user = await seedUser();
    const { event } = await seedStakeEvent(user, { status: "registration" });
    expect(await getHomeStake(user.id, [gameOf(event)])).toBeNull();
  });

  it("skips a Season whose Event has Rank disabled", async () => {
    const user = await seedUser();
    const { event } = await seedStakeEvent(user, { rankEnabled: false });
    expect(await getHomeStake(user.id, [gameOf(event)])).toBeNull();
  });

  it("skips a game where the viewer has no standing, then falls through to the next game", async () => {
    const user = await seedUser();
    const noStanding = await seedStakeEvent(user, { title: "No standing", played: false, offsetDays: 1 });
    const withStanding = await seedStakeEvent(user, { title: "With standing", offsetDays: 2 });
    expect(await getHomeStake(user.id, [gameOf(noStanding.event), gameOf(withStanding.event)])).toMatchObject({
      eventId: withStanding.event.id,
      eventTitle: "With standing",
      rp: 3,
      crewPlace: 1,
    });
  });

  it("skips a game with no Season, then falls through to the next game", async () => {
    const user = await seedUser();
    const noSeason = await seedStakeEvent(user, { title: "No season", season: false, offsetDays: 1 });
    const withSeason = await seedStakeEvent(user, { title: "With season", offsetDays: 2 });
    expect(await getHomeStake(user.id, [gameOf(noSeason.event), gameOf(withSeason.event)])).toMatchObject({
      eventId: withSeason.event.id,
      eventTitle: "With season",
      rp: 3,
    });
  });

  it("returns null when the Season replay fails, so Home still answers", async () => {
    const user = await seedUser();
    const { event } = await seedStakeEvent(user);
    // An Invalid Date makes the Prisma Season lookup throw; the guard must
    // swallow it rather than fail the whole Home feed.
    expect(await getHomeStake(user.id, [{ ...gameOf(event), dateTime: new Date("not-a-date") }])).toBeNull();
  });

  it("returns null when the viewer has no Player rows in any Up-next Event", async () => {
    const user = await seedUser();
    const { event } = await seedStakeEvent(user);
    expect(await getHomeStake("a-different-user", [gameOf(event)])).toBeNull();
  });
});
