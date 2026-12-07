import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import {
  deriveSeasonRank,
  getSeasonRankPayload,
  getViewerGameRank,
  snapshotSeasonRank,
} from "~/lib/seasonRank.server";

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn(),
  checkEventAdmin: vi.fn(),
}));

beforeEach(async () => {
  await prisma.seasonRankSnapshot.deleteMany();
  await prisma.seasonMembership.deleteMany();
  await prisma.crew.deleteMany();
  await prisma.season.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

async function seed() {
  const owner = await prisma.user.create({ data: { id: "u-owner", name: "Owner", email: "owner@test" } });
  const event = await prisma.event.create({
    data: { title: "T", location: "L", dateTime: new Date("2026-01-01T00:00:00Z"), maxPlayers: 10, ownerId: owner.id, eloEnabled: true, rankEnabled: true },
  });
  const names = ["A", "B", "C", "D"];
  for (const [i, n] of names.entries()) {
    await prisma.playerRating.create({ data: { eventId: event.id, name: n, rating: 1000 + i * 50, gamesPlayed: 5 } });
  }
  const season = await prisma.season.create({
    data: { eventId: event.id, name: "S1", registrationOpensAt: new Date("2026-01-01T00:00:00Z"), registrationClosesAt: new Date("2026-02-01T00:00:00Z"), status: "active" },
  });
  for (const n of names) {
    const u = await prisma.user.create({ data: { id: `u-${n}`, name: n, email: `${n}@test` } });
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: n, userId: u.id } });
    await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: ep.id, userId: u.id, status: "active" } });
  }
  const games = [
    { day: 2, one: ["A"], two: ["B"], s1: 1, s2: 0 },
    { day: 3, one: ["A"], two: ["C"], s1: 1, s2: 0 },
  ];
  for (const g of games) {
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date(`2026-01-0${g.day}T00:00:00Z`),
        status: "played",
        isFriendly: false,
        scoreOne: g.s1,
        scoreTwo: g.s2,
        teamOneName: "T1",
        teamTwoName: "T2",
        teamsSnapshot: JSON.stringify([
          { team: "T1", players: g.one.map((n, o) => ({ name: n, order: o })) },
          { team: "T2", players: g.two.map((n, o) => ({ name: n, order: o })) },
        ]),
      },
    });
  }
  return { event, season };
}

describe("seasonRank.server", () => {
  it("replays the season from 0 and ranks winners higher", async () => {
    const { event, season } = await seed();
    const payload = await deriveSeasonRank(event.id, season.id);
    expect(payload).not.toBeNull();
    const byName = new Map(payload!.players.map((p) => [p.name, p]));
    expect(payload!.gamesCount).toBe(2);
    // Lifetime skill no longer pre-loads the ladder: everyone starts at 0.
    expect(byName.get("A")!.hidden).toBeGreaterThan(0); // won both, gained
    expect(byName.get("B")!.hidden).toBe(0); // lost from 0: floored
    expect(byName.get("C")!.hidden).toBe(0);
    expect(byName.get("D")!.hidden).toBe(0); // never played
    expect(byName.get("D")!.games).toBe(0);
  });

  it("derives tier edges from the Season itself, not a frozen per-event calibration", async () => {
    const { event, season } = await seed();
    const payload = await deriveSeasonRank(event.id, season.id);
    expect(payload!.edges).toHaveLength(6);
    expect(payload!.edges[0]).toBe(0);
    for (let i = 1; i < 6; i++) expect(payload!.edges[i]).toBeGreaterThan(payload!.edges[i - 1]);
    const stored = await prisma.event.findUnique({ where: { id: event.id }, select: { rankTierEdges: true } });
    expect(stored!.rankTierEdges).toBeNull();
  });

  it("freezes a completed Season that lost its snapshot the first time it is read", async () => {
    const { event, season } = await seed();
    await prisma.season.update({ where: { id: season.id }, data: { status: "completed", completedAt: new Date("2026-02-01T00:00:00Z") } });
    expect(await prisma.seasonRankSnapshot.count()).toBe(0);

    const payload = await getSeasonRankPayload(event.id, season.id);

    expect(payload!.players.find((p) => p.name === "A")!.display).toBeGreaterThan(0);
    const snap = await prisma.seasonRankSnapshot.findUnique({ where: { seasonId: season.id } });
    expect(snap).not.toBeNull();
    expect(JSON.parse(snap!.payload).edges).toEqual(payload!.edges);
  });

  it("reports anchor 0 from a snapshot even when the Event kept a legacy calibration", async () => {
    const { event, season } = await seed();
    await prisma.event.update({ where: { id: event.id }, data: { rankAnchor: 902, rankTierEdges: "[0,610,820,1000,1130,1220]" } });
    await prisma.season.update({ where: { id: season.id }, data: { status: "completed", completedAt: new Date("2026-02-01T00:00:00Z") } });

    const frozen = await getSeasonRankPayload(event.id, season.id);
    const live = await deriveSeasonRank(event.id, season.id);

    expect(frozen!.anchor).toBe(0);
    expect(frozen!.anchor).toBe(live!.anchor);
    expect(frozen!.edges).toEqual(live!.edges); // new snapshots carry their own edges
  });

  it("re-freezes the prior completed Season when deriving the next one", async () => {
    const { event, season } = await seed();
    await prisma.season.update({ where: { id: season.id }, data: { status: "completed", completedAt: new Date("2026-02-01T00:00:00Z") } });
    const next = await prisma.season.create({
      data: { eventId: event.id, name: "S2", registrationOpensAt: new Date("2026-03-01T00:00:00Z"), registrationClosesAt: new Date("2026-04-01T00:00:00Z"), status: "active" },
    });

    await deriveSeasonRank(event.id, next.id);

    expect(await prisma.seasonRankSnapshot.findUnique({ where: { seasonId: season.id } })).not.toBeNull();
  });

  it("freezes a completion snapshot and serves it back", async () => {
    const { event, season } = await seed();
    await snapshotSeasonRank(event.id, season.id);
    const snap = await prisma.seasonRankSnapshot.findUnique({ where: { seasonId: season.id } });
    expect(snap).not.toBeNull();

    // A later game must NOT change the frozen payload.
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date("2026-01-09T00:00:00Z"), status: "played", isFriendly: false,
        scoreOne: 0, scoreTwo: 1,
        teamOneName: "T1", teamTwoName: "T2",
        teamsSnapshot: JSON.stringify([
          { team: "T1", players: [{ name: "A", order: 0 }] },
          { team: "T2", players: [{ name: "B", order: 0 }] },
        ]),
      },
    });
    const frozen = await getSeasonRankPayload(event.id, season.id);
    const live = await deriveSeasonRank(event.id, season.id);
    const frozenA = frozen!.players.find((p) => p.name === "A")!;
    const liveA = live!.players.find((p) => p.name === "A")!;
    expect(frozenA.hidden).toBeGreaterThan(liveA.hidden); // A lost the extra game live
  });
});

describe("getViewerGameRank", () => {
  const finalGame = {
    dateTime: new Date("2026-01-03T00:00:00Z"),
    status: "played",
    isFriendly: false,
    scoreOne: 1,
    scoreTwo: 0,
    teamsSnapshot: JSON.stringify([
      { team: "T1", players: [{ name: "A", order: 0 }] },
      { team: "T2", players: [{ name: "C", order: 0 }] },
    ]),
  };

  it("returns the viewer's Rank Point movement for a counted game", async () => {
    const { event } = await seed();
    const rank = await getViewerGameRank(event.id, finalGame, "A");
    expect(rank).not.toBeNull();
    expect(rank!.counted).toBe(true);
    expect(rank!.delta).toBeGreaterThan(0);
    expect(rank!.after - rank!.before).toBe(rank!.delta);
    expect(rank!.tierAfter).toBeGreaterThanOrEqual(rank!.tierBefore);
  });

  it("returns null when the viewer did not play the game", async () => {
    const { event } = await seed();
    expect(await getViewerGameRank(event.id, finalGame, "D")).toBeNull();
  });

  it("returns null when the game did not count", async () => {
    const { event } = await seed();
    const friendly = { ...finalGame, isFriendly: true };
    expect(await getViewerGameRank(event.id, friendly, "A")).toBeNull();
    const unplayed = { ...finalGame, status: "scheduled" };
    expect(await getViewerGameRank(event.id, unplayed, "A")).toBeNull();
  });
});
