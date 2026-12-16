import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import {
  computeSeasonExpectedGames,
  deriveSeasonRank,
  getSeasonRankPayload,
  getViewerGameRank,
  getViewerRankStanding,
  snapshotSeasonRank,
} from "~/lib/seasonRank.server";
import { scaledTierEdges, tierOf } from "~/lib/seasonRank";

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

function history(day: number, one: string[], two: string[], s1: number, s2: number) {
  return {
    dateTime: new Date(`2026-01-${String(day).padStart(2, "0")}T00:00:00Z`),
    status: "played",
    isFriendly: false,
    scoreOne: s1,
    scoreTwo: s2,
    teamOneName: "T1",
    teamTwoName: "T2",
    teamsSnapshot: JSON.stringify([
      { team: "T1", players: one.map((n, o) => ({ name: n, order: o })) },
      { team: "T2", players: two.map((n, o) => ({ name: n, order: o })) },
    ]),
  };
}

async function mirrorGame(eventId: string, row: ReturnType<typeof history>) {
  const teams = JSON.parse(row.teamsSnapshot) as Array<{ team: string; players: { name: string }[] }>;
  const game = await prisma.game.create({ data: { eventId, dateTime: row.dateTime, status: row.status, isFriendly: row.isFriendly, scoreOne: row.scoreOne, scoreTwo: row.scoreTwo, teamOneName: row.teamOneName, teamTwoName: row.teamTwoName } });
  for (const team of teams) for (const [slot, p] of team.players.entries()) {
    const ep = await prisma.eventPlayer.upsert({ where: { eventId_name: { eventId, name: p.name } }, create: { eventId, name: p.name }, update: {} });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ep.id, order: slot, slot, team: team.team } });
  }
  return game;
}

/** A Game whose roll exists but carries no team assignment (the #2348 prod shape). */
async function mirrorUndrawnGame(eventId: string, row: ReturnType<typeof history>) {
  const teams = JSON.parse(row.teamsSnapshot) as Array<{ team: string; players: { name: string }[] }>;
  const game = await prisma.game.create({ data: { eventId, dateTime: row.dateTime, status: row.status, isFriendly: row.isFriendly, scoreOne: row.scoreOne, scoreTwo: row.scoreTwo, teamOneName: row.teamOneName, teamTwoName: row.teamTwoName } });
  let order = 0;
  for (const team of teams) for (const p of team.players) {
    const ep = await prisma.eventPlayer.upsert({ where: { eventId_name: { eventId, name: p.name } }, create: { eventId, name: p.name }, update: {} });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ep.id, order: order++, team: null } });
  }
  return game;
}

async function seed(eventExtra: Record<string, unknown> = {}, seasonExtra: Record<string, unknown> = {}) {
  const owner = await prisma.user.create({ data: { id: "u-owner", name: "Owner", email: "owner@test" } });
  const event = await prisma.event.create({
    data: { title: "T", location: "L", dateTime: new Date("2026-01-01T00:00:00Z"), maxPlayers: 10, ownerId: owner.id, eloEnabled: true, rankEnabled: true, ...eventExtra },
  });
  const names = ["A", "B", "C", "D"];
  // Lifetime Skill Rating exists but never feeds Season Rank any more.
  for (const [i, n] of names.entries()) {
    await prisma.playerRating.create({ data: { eventId: event.id, name: n, rating: 1000 + i * 150, gamesPlayed: 5 } });
  }
  const season = await prisma.season.create({
    data: { eventId: event.id, name: "S1", registrationOpensAt: new Date("2026-01-01T00:00:00Z"), registrationClosesAt: new Date("2026-02-01T00:00:00Z"), status: "active", ...seasonExtra },
  });
  for (const n of names) {
    const u = await prisma.user.create({ data: { id: `u-${n}`, name: n, email: `${n}@test` } });
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: n, userId: u.id } });
    await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: ep.id, userId: u.id, status: "active" } });
  }
  await prisma.gameHistory.create({ data: { eventId: event.id, ...history(2, ["A"], ["B"], 1, 0) } });
  await prisma.gameHistory.create({ data: { eventId: event.id, ...history(3, ["A"], ["C"], 1, 0) } });
  await mirrorGame(event.id, history(2, ["A"], ["B"], 1, 0));
  await mirrorGame(event.id, history(3, ["A"], ["C"], 1, 0));
  return { event, season };
}

describe("deriveSeasonRank (RP are Season points)", () => {
  it("scores 3 per win from 0 and gives every member a Tier and Place from game one", async () => {
    const { event, season } = await seed();
    const payload = await deriveSeasonRank(event.id, season.id);
    expect(payload).not.toBeNull();
    const byName = new Map(payload!.players.map((p) => [p.name, p]));
    expect(payload!.gamesCount).toBe(2);
    expect(byName.get("A")).toMatchObject({ hidden: 6, display: 6, games: 2, place: 1, provisional: false, seeded: true });
    expect(byName.get("B")).toMatchObject({ display: 0, games: 1 });
    expect(byName.get("D")).toMatchObject({ display: 0, games: 0, provisional: false });
    for (const p of payload!.players) {
      expect(p.tierName).toBe(["Bronze", "Silver", "Gold", "Platinum", "Diamond", "Master"][p.tier]);
      expect(typeof p.place).toBe("number");
    }
  });

  it("ranks a player who played in the window but is not a Season member", async () => {
    const { event, season } = await seed();
    await prisma.gameHistory.create({ data: { eventId: event.id, ...history(4, ["Outsider"], ["A"], 1, 0) } });

    const payload = await deriveSeasonRank(event.id, season.id);
    expect(payload!.players.find((p) => p.name === "Outsider")).toMatchObject({ display: 3, games: 1, place: 2 });
  });

  it("counts a played Game whose roll was never drawn but whose snapshot groups its names", async () => {
    const { event, season } = await seed();
    await prisma.gameHistory.create({ data: { eventId: event.id, ...history(4, ["A"], ["D"], 2, 2) } });
    await mirrorUndrawnGame(event.id, history(4, ["A"], ["D"], 2, 2));

    const payload = await deriveSeasonRank(event.id, season.id);

    expect(payload!.gamesCount).toBe(3);
    expect(payload!.players.find((p) => p.name === "A")).toMatchObject({ display: 7, games: 3 });
    expect(payload!.players.find((p) => p.name === "D")).toMatchObject({ display: 1, games: 1 });
  });

  it("ignores lifetime Skill Rating completely", async () => {
    const { event, season } = await seed();
    const before = await deriveSeasonRank(event.id, season.id);
    await prisma.playerRating.updateMany({ where: { eventId: event.id }, data: { rating: 2500 } });
    await prisma.playerRating.deleteMany({ where: { eventId: event.id, name: "A" } });
    const after = await deriveSeasonRank(event.id, season.id);
    expect(after).toEqual(before);
  });

  it("lists players in the official order with shared Places and what decided each", async () => {
    const { event, season } = await seed();
    const payload = await deriveSeasonRank(event.id, season.id);
    // A 6 RP; B and C each lost once and share Place 2; D has not played, so ranks after them.
    expect(payload!.players.map((p) => [p.name, p.place, p.decidedBy])).toEqual([
      ["A", 1, "rp"],
      ["B", 2, null],
      ["C", 2, "games"],
      ["D", 4, null],
    ]);
  });

  it("uses Tier edges scaled to the Season's expected games and stores nothing on the Event", async () => {
    const { event, season } = await seed();
    const payload = await deriveSeasonRank(event.id, season.id);
    // The Event does not recur: 8 expected games, 24 maximum RP.
    expect(payload).toMatchObject({ expectedGames: 8, maxPoints: 24, anchor: 0, enabled: true });
    expect(payload!.edges).toEqual(scaledTierEdges(8));
    expect(payload!.players.find((p) => p.name === "A")!.tier).toBe(tierOf(6, payload!.edges));
    const stored = await prisma.event.findUnique({ where: { id: event.id }, select: { rankTierEdges: true } });
    expect(stored!.rankTierEdges).toBeNull();
  });

  it("computes expected games from a recurring Event over the Season window and persists it lazily", async () => {
    const { event, season } = await seed({ isRecurring: true, recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1, byDay: "TU" }) });
    expect((await prisma.season.findUnique({ where: { id: season.id } }))!.expectedGames).toBeNull();

    const payload = await deriveSeasonRank(event.id, season.id);

    // 1 Jan - 1 Feb inclusive = 32 days, weekly = round(32 / 7) = 5 games.
    expect(payload!.expectedGames).toBe(5);
    expect(payload!.maxPoints).toBe(15);
    await vi.waitFor(async () => {
      expect((await prisma.season.findUnique({ where: { id: season.id } }))!.expectedGames).toBe(5);
    });
  });

  it("keeps the stored expected games even when the Event's rule changes", async () => {
    const { event, season } = await seed({ isRecurring: true, recurrenceRule: JSON.stringify({ freq: "daily", interval: 1 }) }, { expectedGames: 20 });
    const payload = await deriveSeasonRank(event.id, season.id);
    expect(payload!.expectedGames).toBe(20);
    expect(payload!.edges).toEqual(scaledTierEdges(20));
  });

  it("returns null for a Season of another Event", async () => {
    const { season } = await seed();
    expect(await deriveSeasonRank("other-event", season.id)).toBeNull();
    expect(await deriveSeasonRank("other-event", "missing")).toBeNull();
  });
});

describe("computeSeasonExpectedGames", () => {
  it("falls back to 8 for an Event that does not recur and for an unknown Event", async () => {
    const { event, season } = await seed();
    expect(await computeSeasonExpectedGames(event.id, season)).toBe(8);
    expect(await computeSeasonExpectedGames("missing", season)).toBe(8);
  });

  it("ignores a stale recurrence rule when the Event no longer recurs", async () => {
    const { event, season } = await seed({ isRecurring: false, recurrenceRule: JSON.stringify({ freq: "daily", interval: 1 }) });
    expect(await computeSeasonExpectedGames(event.id, season)).toBe(8);
  });
});

describe("Season Rank snapshots", () => {
  it("freezes a completed Season that lost its snapshot the first time it is read", async () => {
    const { event, season } = await seed();
    await prisma.season.update({ where: { id: season.id }, data: { status: "completed", completedAt: new Date("2026-02-01T00:00:00Z") } });
    expect(await prisma.seasonRankSnapshot.count()).toBe(0);

    const payload = await getSeasonRankPayload(event.id, season.id);

    expect(payload!.players.find((p) => p.name === "A")!.display).toBe(6);
    const snap = await prisma.seasonRankSnapshot.findUnique({ where: { seasonId: season.id } });
    expect(snap).not.toBeNull();
    const stored = JSON.parse(snap!.payload);
    expect(stored).toMatchObject({ ruleVersion: "rp-v4", expectedGames: 8, edges: payload!.edges });
    expect(stored.players[0]).toMatchObject({ name: "A", display: 6, place: 1 });
  });

  it("re-freezes a legacy snapshot under the new rule, keeping its Crews and winner untouched", async () => {
    const { event, season } = await seed();
    await prisma.season.update({ where: { id: season.id }, data: { status: "completed", completedAt: new Date("2026-02-01T00:00:00Z") } });
    const legacyCrews = [{ rank: 1, crewId: "c1", name: "Reds", points: 12, tieBreakTotal: 12, roundsRepresented: 2, roundsCounted: 2, gameScores: [] }];
    await prisma.seasonRankSnapshot.create({
      data: {
        seasonId: season.id,
        eventId: event.id,
        payload: JSON.stringify({
          players: [{ name: "A", hidden: 1210, display: 1210, tier: 5, games: 2 }],
          edges: [0, 160, 320, 480, 640, 800],
          crews: legacyCrews,
          winner: "Reds",
        }),
      },
    });

    const payload = await getSeasonRankPayload(event.id, season.id);

    expect(payload!.players.find((p) => p.name === "A")).toMatchObject({ display: 6, place: 1, provisional: false });
    expect(payload!.edges).toEqual(scaledTierEdges(8));
    const stored = JSON.parse((await prisma.seasonRankSnapshot.findUnique({ where: { seasonId: season.id } }))!.payload);
    expect(stored.ruleVersion).toBe("rp-v4");
    expect(stored.crews).toEqual(legacyCrews);
    expect(stored.winner).toBe("Reds");
  });

  it("re-freezes an rp-v3 snapshot so a completed Season counts a game whose roll was never drawn", async () => {
    const { event, season } = await seed();
    await prisma.season.update({ where: { id: season.id }, data: { status: "completed", completedAt: new Date("2026-02-01T00:00:00Z") } });
    await prisma.gameHistory.create({ data: { eventId: event.id, ...history(4, ["A"], ["D"], 2, 2) } });
    await mirrorUndrawnGame(event.id, history(4, ["A"], ["D"], 2, 2));
    await prisma.seasonRankSnapshot.create({
      data: {
        seasonId: season.id,
        eventId: event.id,
        payload: JSON.stringify({
          ruleVersion: "rp-v3",
          players: [{ name: "A", hidden: 6, display: 6, tier: 0, games: 2 }],
          edges: [0],
          crews: [],
          winner: null,
        }),
      },
    });

    const payload = await getSeasonRankPayload(event.id, season.id);

    expect(payload!.gamesCount).toBe(3);
    expect(payload!.players.find((p) => p.name === "A")).toMatchObject({ display: 7, games: 3 });
    expect(payload!.players.find((p) => p.name === "D")).toMatchObject({ display: 1, games: 1 });
    const stored = JSON.parse((await prisma.seasonRankSnapshot.findUnique({ where: { seasonId: season.id } }))!.payload);
    expect(stored.ruleVersion).toBe("rp-v4");
  });

  it("falls back to a live derive when the stored snapshot is unreadable", async () => {
    const { event, season } = await seed();
    await prisma.seasonRankSnapshot.create({ data: { seasonId: season.id, eventId: event.id, payload: "{not json" } });
    const payload = await getSeasonRankPayload(event.id, season.id);
    expect(payload!.players.find((p) => p.name === "A")!.display).toBe(6);
  });

  it("freezes a completion snapshot and serves it back, unaffected by later games", async () => {
    const { event, season } = await seed();
    await snapshotSeasonRank(event.id, season.id);
    expect(await prisma.seasonRankSnapshot.findUnique({ where: { seasonId: season.id } })).not.toBeNull();

    await prisma.gameHistory.create({ data: { eventId: event.id, ...history(9, ["B"], ["A"], 1, 0) } });
    const frozen = await getSeasonRankPayload(event.id, season.id);
    const live = await deriveSeasonRank(event.id, season.id);
    expect(frozen!.players.find((p) => p.name === "A")).toMatchObject({ display: 6, games: 2 });
    expect(live!.players.find((p) => p.name === "A")).toMatchObject({ display: 6, games: 3 });
    expect(live!.players.find((p) => p.name === "B")!.display).toBe(3);
    expect(frozen!.players.find((p) => p.name === "B")!.display).toBe(0);
    expect(frozen).toMatchObject({ expectedGames: 8, maxPoints: 24, gamesCount: 2, anchor: 0 });
  });

  it("does not touch another Season's snapshot when deriving one", async () => {
    const { event, season } = await seed();
    await prisma.season.update({ where: { id: season.id }, data: { status: "completed", completedAt: new Date("2026-02-01T00:00:00Z") } });
    const next = await prisma.season.create({
      data: { eventId: event.id, name: "S2", registrationOpensAt: new Date("2026-03-01T00:00:00Z"), registrationClosesAt: new Date("2026-04-01T00:00:00Z"), status: "active" },
    });
    const payload = await deriveSeasonRank(event.id, next.id);
    expect(payload!.players).toEqual([]);
    expect(await prisma.seasonRankSnapshot.findUnique({ where: { seasonId: season.id } })).toBeNull();
  });

  it("does nothing for a Season of another Event", async () => {
    const { season } = await seed();
    await snapshotSeasonRank("other-event", season.id);
    expect(await prisma.seasonRankSnapshot.count()).toBe(0);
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

  it("pays a win exactly 3 RP and reports the Place before and after", async () => {
    const { event } = await seed();
    const rank = await getViewerGameRank(event.id, finalGame, "A");
    const edges = scaledTierEdges(8);
    expect(rank).toMatchObject({
      counted: true,
      delta: 3,
      before: 3,
      after: 6,
      place: 1,
      placeBefore: 1,
      provisional: false,
      gamesThisSeason: 2,
      tierBefore: tierOf(3, edges),
      tierAfter: tierOf(6, edges),
      edges,
    });
  });

  it("pays a loss 0 and a draw 1", async () => {
    const { event } = await seed();
    const loss = await getViewerGameRank(event.id, finalGame, "C");
    expect(loss).toMatchObject({ counted: true, delta: 0, before: 0, after: 0 });

    await prisma.gameHistory.create({ data: { eventId: event.id, ...history(4, ["D"], ["B"], 2, 2) } });
    const drawGame = { ...finalGame, dateTime: new Date("2026-01-04T00:00:00Z"), scoreOne: 2, scoreTwo: 2, teamsSnapshot: JSON.stringify([{ team: "T1", players: [{ name: "D", order: 0 }] }, { team: "T2", players: [{ name: "B", order: 0 }] }]) };
    const draw = await getViewerGameRank(event.id, drawGame, "D");
    expect(draw).toMatchObject({ delta: 1, before: 0, after: 1, gamesThisSeason: 1 });
    // D moved from level with no one (0 games) to second.
    expect(draw!.place).toBe(2);
    expect(draw!.placeBefore).toBeGreaterThanOrEqual(2);
  });

  it("returns null when the viewer did not play the game", async () => {
    const { event } = await seed();
    expect(await getViewerGameRank(event.id, finalGame, "D")).toBeNull();
  });

  it("resolves the reveal for a played game whose roll was never drawn", async () => {
    const { event } = await seed();
    const draw = history(4, ["A"], ["D"], 2, 2);
    await prisma.gameHistory.create({ data: { eventId: event.id, ...draw } });
    await mirrorUndrawnGame(event.id, draw);

    const rank = await getViewerGameRank(event.id, { dateTime: draw.dateTime, status: "played", isFriendly: false, scoreOne: 2, scoreTwo: 2 }, "D");

    expect(rank).toMatchObject({ counted: true, delta: 1, before: 0, after: 1, gamesThisSeason: 1 });
  });

  it("returns null when the game did not count", async () => {
    const { event } = await seed();
    expect(await getViewerGameRank(event.id, { ...finalGame, isFriendly: true }, "A")).toBeNull();
    expect(await getViewerGameRank(event.id, { ...finalGame, status: "scheduled" }, "A")).toBeNull();
    expect(await getViewerGameRank(event.id, { ...finalGame, scoreOne: null }, "A")).toBeNull();
  });

  it("returns null when the occurrence has no resolvable lineup", async () => {
    const { event } = await seed();
    const dateTime = new Date("2026-01-05T00:00:00Z");
    await prisma.game.create({ data: { eventId: event.id, dateTime, status: "played" } });
    expect(await getViewerGameRank(event.id, { ...finalGame, dateTime }, "A")).toBeNull();
    expect(await getViewerRankStanding(event.id, { dateTime, isFriendly: false }, "A")).toBeNull();
  });

  it("returns null when no Season covers the game or the game is not in the Season's table", async () => {
    const { event } = await seed();
    expect(await getViewerGameRank(event.id, { ...finalGame, dateTime: new Date("2027-06-01T00:00:00Z") }, "A")).toBeNull();
    // Inside the window but never stored as a qualifying game for this Season.
    expect(await getViewerGameRank(event.id, { ...finalGame, dateTime: new Date("2026-01-20T00:00:00Z") }, "A")).toBeNull();
  });

  it("counts a Game on the closing calendar day and rejects the next day", async () => {
    // Season closes at midnight on the 31st: the whole closing day still counts
    // for the table, so the reveal must find that Season too (ADR 0037).
    const { event } = await seed({}, { registrationClosesAt: new Date("2026-01-31T00:00:00Z") });
    const closing = {
      dateTime: new Date("2026-01-31T18:00:00Z"),
      status: "played",
      isFriendly: false,
      scoreOne: 1,
      scoreTwo: 0,
      teamOneName: "T1",
      teamTwoName: "T2",
      teamsSnapshot: JSON.stringify([
        { team: "T1", players: [{ name: "A", order: 0 }] },
        { team: "T2", players: [{ name: "B", order: 0 }] },
      ]),
    };
    await prisma.gameHistory.create({ data: { eventId: event.id, ...closing } });
    const closingGame = await mirrorGame(event.id, closing);

    const rank = await getViewerGameRank(event.id, { ...closing, id: closingGame.id }, "A");
    expect(rank).toMatchObject({ counted: true, delta: 3, before: 6, after: 9 });
    expect(await getViewerRankStanding(event.id, { id: closingGame.id, dateTime: closing.dateTime, isFriendly: false }, "A")).not.toBeNull();

    const nextDay = { ...closing, dateTime: new Date("2026-02-01T00:00:00Z"), scoreOne: 5, scoreTwo: 0 };
    await prisma.gameHistory.create({ data: { eventId: event.id, ...nextDay } });
    const nextGame = await mirrorGame(event.id, nextDay);
    expect(await getViewerGameRank(event.id, { ...nextDay, id: nextGame.id }, "A")).toBeNull();
  });
});

describe("getViewerRankStanding", () => {
  const game = (names: [string, string]) => ({
    dateTime: new Date("2026-01-03T00:00:00Z"),
    isFriendly: false,
    teamsSnapshot: JSON.stringify([
      { team: "T1", players: [{ name: names[0], order: 0 }] },
      { team: "T2", players: [{ name: names[1], order: 0 }] },
    ]),
  });

  it("reports the viewer's RP, Place and Tier — never provisional", async () => {
    const { event, season } = await seed();
    const standing = await getViewerRankStanding(event.id, game(["A", "C"]), "A");
    expect(standing).toMatchObject({
      seasonId: season.id,
      seasonName: "S1",
      rank: 6,
      place: 1,
      provisional: false,
      gamesThisSeason: 2,
      edges: scaledTierEdges(8),
      crew: null,
    });
    expect(standing!.tier).toBe(tierOf(6, scaledTierEdges(8)));
  });

  it("gives a Standing, with no Crew, to a non-member who played in the window", async () => {
    const { event, season } = await seed();
    const outsiderGame = history(4, ["Outsider"], ["A"], 1, 0);
    await prisma.gameHistory.create({ data: { eventId: event.id, ...outsiderGame } });
    const mirrored = await mirrorGame(event.id, outsiderGame);

    const standing = await getViewerRankStanding(event.id, { id: mirrored.id, dateTime: mirrored.dateTime, isFriendly: false }, "Outsider");
    expect(standing).toMatchObject({ seasonId: season.id, rank: 3, place: 2, gamesThisSeason: 1, crew: null });

    const movement = await getViewerGameRank(event.id, { id: mirrored.id, dateTime: mirrored.dateTime, status: "played", isFriendly: false, scoreOne: 1, scoreTwo: 0 }, "Outsider");
    expect(movement).toMatchObject({ counted: true, delta: 3, before: 0, after: 3, place: 2 });
  });

  it("is null for friendlies, non-lineup viewers and inactive Seasons", async () => {
    const { event, season } = await seed();
    expect(await getViewerRankStanding(event.id, { ...game(["A", "C"]), isFriendly: true }, "A")).toBeNull();
    expect(await getViewerRankStanding(event.id, game(["A", "C"]), "D")).toBeNull();
    expect(await getViewerRankStanding(event.id, game(["Guest", "C"]), "Guest")).toBeNull();
    await prisma.season.update({ where: { id: season.id }, data: { status: "completed" } });
    expect(await getViewerRankStanding(event.id, game(["A", "C"]), "A")).toBeNull();
  });
});

describe("Crew standing on the viewer's cards", () => {
  async function putInCrews(seasonId: string) {
    const red = await prisma.crew.create({ data: { seasonId, name: "Red", sortOrder: 0 } });
    const blue = await prisma.crew.create({ data: { seasonId, name: "Blue", sortOrder: 1 } });
    for (const [name, crew] of [["A", red], ["B", red], ["C", blue], ["D", blue]] as const) {
      await prisma.seasonMembership.updateMany({ where: { seasonId, eventPlayer: { name } }, data: { crewId: crew.id } });
    }
  }
  const aVsC = {
    dateTime: new Date("2026-01-03T00:00:00Z"),
    isFriendly: false,
    teamsSnapshot: JSON.stringify([
      { team: "T1", players: [{ name: "A", order: 0 }] },
      { team: "T2", players: [{ name: "C", order: 0 }] },
    ]),
  };

  it("reports the viewer's Crew Place and what the game paid the Crew", async () => {
    const { event, season } = await seed();
    await putInCrews(season.id);

    const standing = await getViewerRankStanding(event.id, aVsC, "A");

    // Red: g1 mean(3, 0) = 1.5, g2 mean(3) = 3 -> 4.5; Blue only has the g2 loss.
    expect(standing!.crew).toEqual({ crewId: expect.any(String), name: "Red", place: 1, placeCount: 2, points: 4.5, pointsDelta: 3 });
  });

  it("reports no payout while the game is not in the Season's games", async () => {
    const { event, season } = await seed();
    await putInCrews(season.id);
    await mirrorGame(event.id, history(20, ["A"], ["C"], 1, 0));
    const unscored = { ...aVsC, dateTime: new Date("2026-01-20T00:00:00Z") };
    const standing = await getViewerRankStanding(event.id, unscored, "A");
    expect(standing!.crew).toMatchObject({ name: "Red", pointsDelta: null });
  });

  it("keeps a Crew at 0 points when its members have not scored", async () => {
    const { event, season } = await seed();
    await putInCrews(season.id);
    await mirrorGame(event.id, history(20, ["D"], ["Z"], 1, 0));
    const standing = await getViewerRankStanding(event.id, { ...aVsC, dateTime: new Date("2026-01-20T00:00:00Z") }, "D");
    expect(standing!.crew).toMatchObject({ name: "Blue", points: 0 });
  });
});
