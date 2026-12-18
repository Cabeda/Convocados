import { describe, expect, it, beforeEach, vi } from "vitest";
import type { APIContext } from "astro";
import { prisma } from "~/lib/db.server";
import { buildAccessCookie, hashPassword } from "~/lib/eventAccess";
import { GET as getLeaderboard } from "~/pages/api/events/[id]/history/leaderboard/index";
import { GET as getSeasonDetail } from "~/pages/api/events/[id]/seasons/[seasonId]/index";

function context(eventId: string, query = "") {
  return {
    params: { id: eventId },
    request: new Request(`http://localhost/api/events/${eventId}/history/leaderboard${query}`),
  } as any;
}

describe("GET /api/events/:id/history/leaderboard", () => {
  beforeEach(async () => {
    await prisma.crewProposalMember.deleteMany();
    await prisma.crewProposal.deleteMany();
    await prisma.seasonMembership.deleteMany();
    await prisma.crew.deleteMany();
    await prisma.season.deleteMany();
    await prisma.gameHistory.deleteMany();
    await prisma.eventPlayer.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
  });

  it("returns player and Crew football standings for the selected Season", async () => {
    const event = await prisma.event.create({ data: { title: "League", location: "Pitch", dateTime: new Date("2026-02-01") } });
    const alice = await prisma.user.create({ data: { id: "leader-alice", name: "Alice", email: "leader-alice@test.com" } });
    const bob = await prisma.user.create({ data: { id: "leader-bob", name: "Bob", email: "leader-bob@test.com" } });
    const alicePlayer = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: alice.id } });
    const bobPlayer = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob", userId: bob.id } });
    const season = await prisma.season.create({
      data: {
        eventId: event.id,
        name: "Winter League",
        status: "completed",
        registrationOpensAt: new Date("2026-01-01"),
        registrationClosesAt: new Date("2026-01-31"),
        completedAt: new Date("2026-01-31"),
      },
    });
    const red = await prisma.crew.create({ data: { seasonId: season.id, name: "Red", sortOrder: 0 } });
    const blue = await prisma.crew.create({ data: { seasonId: season.id, name: "Blue", sortOrder: 1 } });
    await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: alicePlayer.id, userId: alice.id, crewId: red.id, joinedAt: new Date("2025-12-01") } });
    await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: bobPlayer.id, userId: bob.id, crewId: blue.id, joinedAt: new Date("2025-12-01") } });
    const snapshot = JSON.stringify([
      { team: "Ninjas", players: [{ name: "Alice", order: 0 }] },
      { team: "Gunas", players: [{ name: "Bob", order: 0 }] },
    ]);
    await prisma.gameHistory.createMany({
      data: [
        { eventId: event.id, dateTime: new Date("2026-01-05"), status: "played", scoreOne: 3, scoreTwo: 1, teamOneName: "Ninjas", teamTwoName: "Gunas", teamsSnapshot: snapshot },
        { eventId: event.id, dateTime: new Date("2026-01-12"), status: "played", scoreOne: 2, scoreTwo: 2, teamOneName: "Ninjas", teamTwoName: "Gunas", teamsSnapshot: snapshot },
      ],
    });

    const response = await getLeaderboard(context(event.id));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.scope).toMatchObject({ type: "season", seasonId: season.id, name: "Winter League" });
    expect(body.gamesCount).toBe(2);
    expect(body.players[0]).toMatchObject({ name: "Alice", points: 4, wins: 1, draws: 1, goalDifference: 2 });
    expect(body.crews[0]).toMatchObject({ name: "Red", points: 4, roundsRepresented: 2 });
  });

  it("scales the Crew total and exposes expectedGames for a season-v3 Season", async () => {
    const event = await prisma.event.create({ data: { title: "Scaled League", location: "Pitch", dateTime: new Date("2026-02-01") } });
    const alice = await prisma.user.create({ data: { id: "scaled-alice", name: "Alice", email: "scaled-alice@test.com" } });
    const bob = await prisma.user.create({ data: { id: "scaled-bob", name: "Bob", email: "scaled-bob@test.com" } });
    const alicePlayer = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: alice.id } });
    const bobPlayer = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob", userId: bob.id } });
    const season = await prisma.season.create({
      data: {
        eventId: event.id,
        name: "Short League",
        status: "active",
        registrationOpensAt: new Date("2026-01-01"),
        registrationClosesAt: new Date("2026-01-31"),
        ruleVersion: "season-v3",
        expectedGames: 4,
      },
    });
    const red = await prisma.crew.create({ data: { seasonId: season.id, name: "Red", sortOrder: 0 } });
    await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: alicePlayer.id, userId: alice.id, crewId: red.id, joinedAt: new Date("2025-12-01") } });
    await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: bobPlayer.id, userId: bob.id, joinedAt: new Date("2025-12-01") } });
    const snapshot = JSON.stringify([
      { team: "Ninjas", players: [{ name: "Alice", order: 0 }] },
      { team: "Gunas", players: [{ name: "Bob", order: 0 }] },
    ]);
    await prisma.gameHistory.createMany({
      data: Array.from({ length: 4 }, (_, index) => ({
        eventId: event.id,
        dateTime: new Date(`2026-01-0${index + 5}`),
        status: "played",
        scoreOne: 1,
        scoreTwo: 0,
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        teamsSnapshot: snapshot,
      })),
    });

    const response = await getLeaderboard(context(event.id, `?seasonId=${season.id}`));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.ruleVersion).toBe("season-v3");
    expect(body.expectedGames).toBe(4);
    expect(body.crews[0]).toMatchObject({ name: "Red", points: 10.5, roundsCounted: 3, roundsRepresented: 4 });
    expect(body.crews[0].gameScores.filter((entry: { credit: number }) => entry.credit === 0.5)).toHaveLength(1);
  });

  it("resolves a brand-new v3 Season's null expected count before scoring the leaderboard", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Unfrozen League",
        location: "Pitch",
        dateTime: new Date("2026-02-01"),
        isRecurring: true,
        recurrenceRule: JSON.stringify({ freq: "daily", interval: 1 }),
      },
    });
    const alice = await prisma.user.create({ data: { id: "unfrozen-alice", name: "Alice", email: "unfrozen-alice@test.com" } });
    const bob = await prisma.user.create({ data: { id: "unfrozen-bob", name: "Bob", email: "unfrozen-bob@test.com" } });
    const alicePlayer = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: alice.id } });
    const bobPlayer = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob", userId: bob.id } });
    // Created v3 with no expectedGames yet: neither activation nor a Rank visit
    // has persisted the cadence count. The window is 4 days of a daily Event → 4.
    const season = await prisma.season.create({
      data: {
        eventId: event.id,
        name: "Short League",
        status: "active",
        registrationOpensAt: new Date("2026-01-01"),
        registrationClosesAt: new Date("2026-01-04"),
        ruleVersion: "season-v3",
      },
    });
    expect((await prisma.season.findUnique({ where: { id: season.id } }))!.expectedGames).toBeNull();
    const red = await prisma.crew.create({ data: { seasonId: season.id, name: "Red", sortOrder: 0 } });
    await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: alicePlayer.id, userId: alice.id, crewId: red.id, joinedAt: new Date("2025-12-01") } });
    await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: bobPlayer.id, userId: bob.id, joinedAt: new Date("2025-12-01") } });
    const snapshot = JSON.stringify([
      { team: "Ninjas", players: [{ name: "Alice", order: 0 }] },
      { team: "Gunas", players: [{ name: "Bob", order: 0 }] },
    ]);
    await prisma.gameHistory.createMany({
      data: Array.from({ length: 4 }, (_, index) => ({
        eventId: event.id,
        dateTime: new Date(`2026-01-0${index + 1}T18:00:00Z`),
        status: "played",
        scoreOne: 1,
        scoreTwo: 0,
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        teamsSnapshot: snapshot,
      })),
    });

    const response = await getLeaderboard(context(event.id, `?seasonId=${season.id}`));
    const body = await response.json();
    expect(response.status).toBe(200);
    // The leaderboard must use the same cadence-resolved 3+1 window as the Rank
    // table — not the 6+2 fallback a null count would otherwise select.
    expect(body.expectedGames).toBe(4);
    expect(body.crews[0]).toMatchObject({ name: "Red", points: 10.5, roundsCounted: 3, roundsRepresented: 4 });
    expect(body.crews[0].gameScores.filter((entry: { credit: number }) => entry.credit === 0.5)).toHaveLength(1);
  });

  it("counts period games for a retroactive Season whose members joined after the games", async () => {
    const event = await prisma.event.create({ data: { title: "Retro League", location: "Pitch", dateTime: new Date("2026-02-01") } });
    const alice = await prisma.user.create({ data: { id: "retro-alice", name: "Alice", email: "retro-alice@test.com" } });
    const bob = await prisma.user.create({ data: { id: "retro-bob", name: "Bob", email: "retro-bob@test.com" } });
    const alicePlayer = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: alice.id } });
    const bobPlayer = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob", userId: bob.id } });
    const season = await prisma.season.create({
      data: {
        eventId: event.id,
        name: "Q2 Retro",
        status: "registration",
        registrationOpensAt: new Date("2026-01-01"),
        registrationClosesAt: new Date("2026-08-31"),
      },
    });
    const red = await prisma.crew.create({ data: { seasonId: season.id, name: "Red", sortOrder: 0 } });
    const blue = await prisma.crew.create({ data: { seasonId: season.id, name: "Blue", sortOrder: 1 } });
    // Enrolled in September, after every game — the retroactive case.
    await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: alicePlayer.id, userId: alice.id, crewId: red.id, joinedAt: new Date("2026-09-10") } });
    await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: bobPlayer.id, userId: bob.id, crewId: blue.id, joinedAt: new Date("2026-09-10") } });
    const snapshot = JSON.stringify([
      { team: "Ninjas", players: [{ name: "Alice", order: 0 }] },
      { team: "Gunas", players: [{ name: "Bob", order: 0 }] },
    ]);
    await prisma.gameHistory.create({
      data: { eventId: event.id, dateTime: new Date("2026-03-01"), status: "played", scoreOne: 3, scoreTwo: 1, teamOneName: "Ninjas", teamTwoName: "Gunas", teamsSnapshot: snapshot },
    });

    const response = await getLeaderboard(context(event.id, `?seasonId=${season.id}`));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.gamesCount).toBe(1);
    expect(body.players.find((player: { name: string }) => player.name === "Alice")).toMatchObject({ played: 1, points: 3 });
    expect(body.players.find((player: { name: string }) => player.name === "Bob")).toMatchObject({ played: 1, points: 0 });
    expect(body.crews).toHaveLength(2);
  });

  it("returns event-wide player standings and no invented Crews without a Season", async () => {
    const event = await prisma.event.create({ data: { title: "Pickup", location: "Pitch", dateTime: new Date("2026-02-01") } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date("2026-01-05"),
        status: "played",
        scoreOne: 1,
        scoreTwo: 0,
        teamOneName: "A",
        teamTwoName: "B",
        teamsSnapshot: JSON.stringify([{ team: "A", players: [{ name: "Alice", order: 0 }] }, { team: "B", players: [{ name: "Bob", order: 0 }] }]),
      },
    });

    const response = await getLeaderboard(context(event.id, "?seasonId=all"));
    const body = await response.json();
    expect(body.scope).toMatchObject({ type: "event", seasonId: null });
    expect(body.players).toHaveLength(2);
    expect(body.crews).toEqual([]);
  });

  it("does not infer standings from a live Game without an immutable team snapshot", async () => {
    const event = await prisma.event.create({ data: { title: "Live game", location: "Pitch", dateTime: new Date("2026-02-01") } });
    await prisma.game.create({
      data: {
        eventId: event.id,
        dateTime: new Date("2026-01-05"),
        status: "played",
        scoreOne: 3,
        scoreTwo: 0,
        teamOneName: "Current A",
        teamTwoName: "Current B",
      },
    });

    const response = await getLeaderboard(context(event.id));
    const body = await response.json();
    expect(body.gamesCount).toBe(0);
    expect(body.players).toEqual([]);
  });

  it("keeps withdrawn members eligible for matches before withdrawal", async () => {
    const event = await prisma.event.create({ data: { title: "Withdrawals", location: "Pitch", dateTime: new Date("2026-02-01") } });
    const alice = await prisma.user.create({ data: { id: "withdrawn-alice", name: "Alice", email: "withdrawn-alice@test.com" } });
    const player = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: alice.id } });
    const season = await prisma.season.create({
      data: {
        eventId: event.id,
        name: "Winter League",
        status: "completed",
        registrationOpensAt: new Date("2026-01-01"),
        registrationClosesAt: new Date("2026-02-01"),
        completedAt: new Date("2026-02-01"),
      },
    });
    const crew = await prisma.crew.create({ data: { seasonId: season.id, name: "Red", sortOrder: 0 } });
    await prisma.seasonMembership.create({
      data: {
        seasonId: season.id,
        eventPlayerId: player.id,
        userId: alice.id,
        crewId: crew.id,
        status: "withdrawn",
        joinedAt: new Date("2025-12-01"),
        withdrawnAt: new Date("2026-01-15"),
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date("2026-01-10"),
        status: "played",
        scoreOne: 2,
        scoreTwo: 0,
        teamOneName: "A",
        teamTwoName: "B",
        teamsSnapshot: JSON.stringify([{ team: "A", players: [{ name: "Alice" }] }, { team: "B", players: [{ name: "Guest" }] }]),
      },
    });

    const response = await getLeaderboard(context(event.id));
    const body = await response.json();
    expect(body.players.find((player: { name: string }) => player.name === "Alice")).toMatchObject({ points: 3, played: 1 });
    expect(body.crews[0]).toMatchObject({ name: "Red", points: 3, roundsRepresented: 1 });
  });

  it("does not let later non-competitive records change the default Season", async () => {
    const event = await prisma.event.create({ data: { title: "Scopes", location: "Pitch", dateTime: new Date("2026-03-01") } });
    const seasonData = {
      eventId: event.id,
      status: "active",
      registrationOpensAt: new Date("2026-01-01"),
      registrationClosesAt: new Date("2026-03-31"),
    };
    const season = await prisma.season.create({ data: { ...seasonData, name: "January League" } });
    await prisma.gameHistory.createMany({
      data: [
        { eventId: event.id, dateTime: new Date("2026-01-05"), status: "played", scoreOne: 1, scoreTwo: 0, teamOneName: "A", teamTwoName: "B", teamsSnapshot: JSON.stringify([{ team: "A", players: [{ name: "Alice" }] }, { team: "B", players: [{ name: "Bob" }] }]) },
        { eventId: event.id, dateTime: new Date("2026-02-05"), status: "played", isFriendly: true, scoreOne: 9, scoreTwo: 0, teamOneName: "A", teamTwoName: "B", teamsSnapshot: JSON.stringify([{ team: "A", players: [{ name: "Alice" }] }, { team: "B", players: [{ name: "Bob" }] }]) },
        { eventId: event.id, dateTime: new Date("2026-03-05"), status: "cancelled", scoreOne: 9, scoreTwo: 0, teamOneName: "A", teamTwoName: "B", teamsSnapshot: JSON.stringify([{ team: "A", players: [{ name: "Alice" }] }, { team: "B", players: [{ name: "Bob" }] }]) },
      ],
    });

    const response = await getLeaderboard(context(event.id));
    const body = await response.json();
    expect(body.scope).toMatchObject({ type: "season", seasonId: season.id, name: "January League" });
    expect(body.gamesCount).toBe(1);
  });

  it("counts distinct games that share a timestamp", async () => {
    const event = await prisma.event.create({ data: { title: "Double header", location: "Pitch", dateTime: new Date("2026-02-01") } });
    const snapshot = JSON.stringify([{ team: "A", players: [{ name: "Alice" }] }, { team: "B", players: [{ name: "Bob" }] }]);
    await prisma.gameHistory.createMany({
      data: [
        { eventId: event.id, dateTime: new Date("2026-01-05T10:00:00Z"), status: "played", scoreOne: 1, scoreTwo: 0, teamOneName: "A", teamTwoName: "B", teamsSnapshot: snapshot },
        { eventId: event.id, dateTime: new Date("2026-01-05T10:00:00Z"), status: "played", scoreOne: 2, scoreTwo: 0, teamOneName: "A", teamTwoName: "B", teamsSnapshot: snapshot },
      ],
    });

    const response = await getLeaderboard(context(event.id, "?seasonId=all"));
    const body = await response.json();
    expect(body.gamesCount).toBe(2);
    expect(body.players.find((player: { name: string }) => player.name === "Alice")).toMatchObject({ points: 6, played: 2, goalsFor: 3 });
  });

  it("keeps an empty-roster Season scoped to its window, ranking everyone who played", async () => {
    const event = await prisma.event.create({ data: { title: "Empty Season", location: "Pitch", dateTime: new Date("2026-02-01") } });
    const season = await prisma.season.create({
      data: {
        eventId: event.id,
        name: "Empty League",
        status: "active",
        registrationOpensAt: new Date("2026-01-01"),
        registrationClosesAt: new Date("2026-01-31"),
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date("2026-01-05"),
        status: "played",
        scoreOne: 1,
        scoreTwo: 0,
        teamOneName: "A",
        teamTwoName: "B",
        teamsSnapshot: JSON.stringify([{ team: "A", players: [{ name: "Alice" }] }, { team: "B", players: [{ name: "Bob" }] }]),
      },
    });

    const response = await getLeaderboard(context(event.id));
    const body = await response.json();
    expect(body.scope).toMatchObject({ type: "season", seasonId: season.id });
    expect(body.players.map((player: { name: string }) => player.name)).toEqual(["Alice", "Bob"]);
    expect(body.crews).toEqual([]);
  });

  it("does not count malformed snapshots with partially invalid players", async () => {
    const event = await prisma.event.create({ data: { title: "Malformed", location: "Pitch", dateTime: new Date("2026-02-01") } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date("2026-01-05"),
        status: "played",
        scoreOne: 1,
        scoreTwo: 0,
        teamOneName: "A",
        teamTwoName: "B",
        teamsSnapshot: JSON.stringify([{ team: "A", players: [{ name: "Alice" }, {}] }, { team: "B", players: [{ name: "Bob" }] }]),
      },
    });

    const response = await getLeaderboard(context(event.id, "?seasonId=all"));
    const body = await response.json();
    expect(body.gamesCount).toBe(0);
    expect(body.players).toEqual([]);
  });

  it("rejects anonymous callers on a password-locked event and admits the ev_access cookie holder", async () => {
    const accessPassword = hashPassword("secret");
    const event = await prisma.event.create({ data: { title: "Locked", location: "Pitch", dateTime: new Date("2026-02-01"), accessPassword } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date("2026-01-05"), status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: JSON.stringify([{ team: "A", players: [{ name: "Alice" }] }, { team: "B", players: [{ name: "Guest" }] }]),
      },
    });

    const anon = await getLeaderboard(context(event.id));
    expect(anon.status).toBe(403);
    expect((await anon.json()).players).toBeUndefined();

    const cookie = buildAccessCookie(null, event.id, accessPassword);
    const authed = await getLeaderboard({
      params: { id: event.id },
      request: new Request(`http://localhost/api/events/${event.id}/history/leaderboard`, { headers: { cookie } }),
    } as any);
    expect(authed.status).toBe(200);
    const body = await authed.json();
    expect(body.players.map((player: { name: string }) => player.name)).toEqual(["Alice", "Guest"]);
  });

  it("returns 404 for an unknown seasonId scope", async () => {
    const event = await prisma.event.create({ data: { title: "Scope 404", location: "Pitch", dateTime: new Date("2026-02-01") } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date("2026-01-05"), status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: JSON.stringify([{ team: "A", players: [{ name: "Alice" }] }, { team: "B", players: [{ name: "Bob" }] }]),
      },
    });
    const response = await getLeaderboard(context(event.id, "?seasonId=does-not-exist"));
    expect(response.status).toBe(404);
  });

  it("hides standings for anonymous viewers of ownerless private events", async () => {
    const event = await prisma.event.create({ data: { title: "Private", location: "Pitch", dateTime: new Date("2026-02-01"), showCompetitiveData: false } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date("2026-01-05"),
        status: "played",
        scoreOne: 1,
        scoreTwo: 0,
        teamOneName: "A",
        teamTwoName: "B",
        teamsSnapshot: JSON.stringify([{ team: "A", players: [{ name: "Alice" }] }, { team: "B", players: [{ name: "Bob" }] }]),
      },
    });

    const response = await getLeaderboard(context(event.id));
    const body = await response.json();
    expect(body).toMatchObject({ hidden: true, gamesCount: 0, players: [], crews: [] });
  });

  it("counts games on the opening and closing days regardless of time-of-day", async () => {
    const event = await prisma.event.create({ data: { title: "Day bounds", location: "Pitch", dateTime: new Date("2026-02-01") } });
    const alice = await prisma.user.create({ data: { id: "day-bounds-alice", name: "Alice", email: "day-bounds-alice@test.com" } });
    const alicePlayer = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: alice.id } });
    const season = await prisma.season.create({
      data: {
        eventId: event.id,
        name: "Day-bounded Season",
        status: "active",
        registrationOpensAt: new Date("2026-01-01T00:00:00.000Z"),
        registrationClosesAt: new Date("2026-01-31T00:00:00.000Z"),
      },
    });
    await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: alicePlayer.id, userId: alice.id } });
    const snapshot = JSON.stringify([{ team: "A", players: [{ name: "Alice" }] }, { team: "B", players: [{ name: "Bob" }] }]);
    await prisma.gameHistory.createMany({
      data: [
        { eventId: event.id, dateTime: new Date("2025-12-31T23:00:00.000Z"), status: "played", scoreOne: 9, scoreTwo: 0, teamOneName: "A", teamTwoName: "B", teamsSnapshot: snapshot },
        { eventId: event.id, dateTime: new Date("2026-01-01T22:00:00.000Z"), status: "played", scoreOne: 1, scoreTwo: 0, teamOneName: "A", teamTwoName: "B", teamsSnapshot: snapshot },
        { eventId: event.id, dateTime: new Date("2026-01-31T18:00:00.000Z"), status: "played", scoreOne: 2, scoreTwo: 0, teamOneName: "A", teamTwoName: "B", teamsSnapshot: snapshot },
        { eventId: event.id, dateTime: new Date("2026-02-01T00:00:00.000Z"), status: "played", scoreOne: 9, scoreTwo: 0, teamOneName: "A", teamTwoName: "B", teamsSnapshot: snapshot },
      ],
    });

    const response = await getLeaderboard(context(event.id, `?seasonId=${season.id}`));
    const body = await response.json();
    expect(body.gamesCount).toBe(2);
    expect(body.players.find((player: { name: string }) => player.name === "Alice")).toMatchObject({ played: 2, points: 6 });
  });

  describe("Season goals, assists, MVP awards and per-game results", () => {
    async function seedSeasonWithStats() {
      const event = await prisma.event.create({ data: { title: "Stats", location: "Pitch", dateTime: new Date("2026-02-01") } });
      const season = await prisma.season.create({
        data: { eventId: event.id, name: "Stats League", status: "active", registrationOpensAt: new Date("2026-01-01"), registrationClosesAt: new Date("2026-01-31") },
      });
      for (const name of ["Alice", "Bob"]) {
        const user = await prisma.user.create({ data: { id: `stats-${name}`, name, email: `stats-${name}@test.com` } });
        const player = await prisma.eventPlayer.create({ data: { eventId: event.id, name, userId: user.id } });
        await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: player.id, userId: user.id } });
      }
      const snapshot = JSON.stringify([{ team: "A", players: [{ name: "Alice" }] }, { team: "B", players: [{ name: "Bob" }] }]);
      const g1 = await prisma.gameHistory.create({ data: { eventId: event.id, dateTime: new Date("2026-01-05"), status: "played", scoreOne: 3, scoreTwo: 1, teamOneName: "A", teamTwoName: "B", teamsSnapshot: snapshot } });
      const g2 = await prisma.gameHistory.create({ data: { eventId: event.id, dateTime: new Date("2026-01-12"), status: "played", scoreOne: 1, scoreTwo: 1, teamOneName: "A", teamTwoName: "B", teamsSnapshot: snapshot } });
      // Outside the Season window: must not count.
      const outside = await prisma.gameHistory.create({ data: { eventId: event.id, dateTime: new Date("2026-03-05"), status: "played", scoreOne: 5, scoreTwo: 0, teamOneName: "A", teamTwoName: "B", teamsSnapshot: snapshot } });
      return { event, season, g1, g2, outside };
    }

    it("sums goals (count, no own goals), assists and MVP awards inside the Season, per game and in total", async () => {
      const { event, season, g1, g2, outside } = await seedSeasonWithStats();
      await prisma.matchEvent.createMany({
        data: [
          { gameHistoryId: g1.id, type: "goal", team: "one", scorerName: "alice", count: 2, assistName: "Bob" },
          { gameHistoryId: g1.id, type: "goal", team: "one", scorerName: "Alice", assistName: null },
          { gameHistoryId: g1.id, type: "goal", team: "two", scorerName: "Bob" },
          // An own goal credits no goal to its scorer.
          { gameHistoryId: g2.id, type: "goal", team: "two", scorerName: "Alice", ownGoal: true },
          { gameHistoryId: g2.id, type: "goal", team: "two", scorerName: "Bob" },
          { gameHistoryId: outside.id, type: "goal", team: "one", scorerName: "Alice", count: 5 },
        ],
      });
      const vote = (gameHistoryId: string, voter: string, votedFor: string) => ({
        gameHistoryId, voterPlayerId: `v-${voter}-${gameHistoryId}`, voterName: voter, votedForPlayerId: `p-${votedFor}`, votedForName: votedFor,
      });
      await prisma.mvpVote.createMany({
        data: [
          vote(g1.id, "Alice", "Bob"), vote(g1.id, "Bob", "Alice"), vote(g1.id, "Carol", "Alice"), // Alice wins g1
          vote(g2.id, "Alice", "Bob"), vote(g2.id, "Bob", "Alice"), // tie: both are MVP of g2
          vote(outside.id, "Alice", "Alice"),
        ],
      });

      const body = await (await getLeaderboard(context(event.id, `?seasonId=${season.id}`))).json();
      const alice = body.players.find((p: { name: string }) => p.name === "Alice");
      const bob = body.players.find((p: { name: string }) => p.name === "Bob");
      expect(alice).toMatchObject({ goals: 3, assists: 0, mvp: 2 });
      expect(bob).toMatchObject({ goals: 2, assists: 1, mvp: 1 });
      expect(alice.games.map((g: { gameId: string; goals: number; mvp: boolean; rp: number }) => [g.gameId, g.goals, g.mvp, g.rp]))
        .toEqual([[g1.id, 3, true, 3], [g2.id, 0, true, 1]]);
      expect(bob.games[0]).toMatchObject({ gameId: g1.id, goals: 1, assists: 1, mvp: false, rp: 0, side: 2, ownScore: 1, opponentScore: 3, result: "L" });
    });

    it("uses one query for events and one for votes however many games there are", async () => {
      const { event, season, g1 } = await seedSeasonWithStats();
      await prisma.matchEvent.create({ data: { gameHistoryId: g1.id, type: "goal", team: "one", scorerName: "Alice" } });
      const events = vi.spyOn(prisma.matchEvent, "findMany");
      const votes = vi.spyOn(prisma.mvpVote, "findMany");
      await getLeaderboard(context(event.id, `?seasonId=${season.id}`));
      expect(events).toHaveBeenCalledTimes(1);
      expect(votes).toHaveBeenCalledTimes(1);
      events.mockRestore();
      votes.mockRestore();
    });

    it("keeps opted-in Season Crew standings visible but hides individual detail when competitive data is hidden", async () => {
      const { event, season, g1 } = await seedSeasonWithStats();
      await prisma.matchEvent.create({ data: { gameHistoryId: g1.id, type: "goal", team: "one", scorerName: "Alice" } });
      const crew = await prisma.crew.create({ data: { seasonId: season.id, name: "Red", sortOrder: 0 } });
      await prisma.seasonMembership.updateMany({ where: { seasonId: season.id }, data: { crewId: crew.id } });
      await prisma.event.update({ where: { id: event.id }, data: { showCompetitiveData: false } });

      const events = vi.spyOn(prisma.matchEvent, "findMany");
      const votes = vi.spyOn(prisma.mvpVote, "findMany");
      const explicit = await (await getLeaderboard(context(event.id, `?seasonId=${season.id}`))).json();
      const auto = await (await getLeaderboard(context(event.id))).json();
      events.mockRestore();
      votes.mockRestore();

      for (const body of [explicit, auto]) {
        expect(body).toMatchObject({ hidden: true, players: [], gamesCount: 2 });
        expect(body.scope).toMatchObject({ type: "season", seasonId: season.id, name: "Stats League" });
        expect(body.crews).toHaveLength(1);
        expect(body.crews[0]).toMatchObject({ name: "Red", roundsRepresented: 2 });
        expect(body.crews[0].gameScores).toHaveLength(2);
      }
      // No individual goals/assists/MVP query runs for a reader limited to the
      // Crew table — hiding detail is not just deleting it from the response.
      expect(events).not.toHaveBeenCalled();
      expect(votes).not.toHaveBeenCalled();
    });

    it("fully hides event-wide standings when competitive data is hidden", async () => {
      const { event } = await seedSeasonWithStats();
      await prisma.event.update({ where: { id: event.id }, data: { showCompetitiveData: false } });
      const body = await (await getLeaderboard(context(event.id, "?seasonId=all"))).json();
      expect(body).toMatchObject({ hidden: true, scope: { type: "event", seasonId: null }, players: [], crews: [], gamesCount: 0 });
    });

    it("restores individual detail when the flag is switched back on", async () => {
      const { event, season } = await seedSeasonWithStats();
      await prisma.event.update({ where: { id: event.id }, data: { showCompetitiveData: false } });
      const hidden = await (await getLeaderboard(context(event.id, `?seasonId=${season.id}`))).json();
      expect(hidden).toMatchObject({ hidden: true, players: [] });

      await prisma.event.update({ where: { id: event.id }, data: { showCompetitiveData: true } });
      const shown = await (await getLeaderboard(context(event.id, `?seasonId=${season.id}`))).json();
      expect(shown.hidden).toBeUndefined();
      expect(shown.players.map((player: { name: string }) => player.name)).toEqual(expect.arrayContaining(["Alice", "Bob"]));
    });

    it("keeps full detail for the Event owner with the flag off", async () => {
      const { event, season, g1 } = await seedSeasonWithStats();
      await prisma.matchEvent.create({ data: { gameHistoryId: g1.id, type: "goal", team: "one", scorerName: "Alice" } });
      const owner = await prisma.user.create({ data: { id: "hidden-owner", name: "Owner", email: "hidden-owner@test.com" } });
      const app = await prisma.oauthClient.create({ data: { id: crypto.randomUUID(), name: "Hidden test", clientId: crypto.randomUUID(), redirectUris: "", type: "web" } });
      await prisma.oauthAccessToken.create({ data: { id: crypto.randomUUID(), token: "hidden-owner-token", clientId: app.clientId, userId: owner.id, scopes: "read" } });
      await prisma.event.update({ where: { id: event.id }, data: { ownerId: owner.id, showCompetitiveData: false } });

      const response = await getLeaderboard({
        params: { id: event.id },
        request: new Request(`http://localhost/api/events/${event.id}/history/leaderboard?seasonId=${season.id}`, {
          headers: { authorization: "Bearer hidden-owner-token" },
        }),
      } as unknown as APIContext);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.hidden).toBeUndefined();
      expect(body.players.find((player: { name: string }) => player.name === "Alice")).toMatchObject({ goals: 1 });
    });

    it("embeds visible Crew standings in the Season detail payload with the flag off", async () => {
      const { event, season } = await seedSeasonWithStats();
      const crew = await prisma.crew.create({ data: { seasonId: season.id, name: "Red", sortOrder: 0 } });
      await prisma.seasonMembership.updateMany({ where: { seasonId: season.id }, data: { crewId: crew.id } });
      await prisma.event.update({ where: { id: event.id }, data: { showCompetitiveData: false } });

      const response = await getSeasonDetail({
        params: { id: event.id, seasonId: season.id },
        request: new Request(`http://localhost/api/events/${event.id}/seasons/${season.id}`),
      } as unknown as APIContext);
      expect(response.status).toBe(200);
      const detail = (await response.json()).season;
      expect(detail.leaderboard).toMatchObject({ hidden: true, players: [], gamesCount: 2 });
      expect(detail.leaderboard.scope).toMatchObject({ type: "season", seasonId: season.id });
      expect(detail.leaderboard.crews[0]).toMatchObject({ name: "Red" });
    });

    it("still 404s for unknown and cancelled Seasons when competitive data is hidden", async () => {
      const { event, season } = await seedSeasonWithStats();
      await prisma.event.update({ where: { id: event.id }, data: { showCompetitiveData: false } });
      expect((await getLeaderboard(context(event.id, "?seasonId=does-not-exist"))).status).toBe(404);

      await prisma.season.update({ where: { id: season.id }, data: { status: "cancelled", cancelledAt: new Date() } });
      expect((await getLeaderboard(context(event.id, `?seasonId=${season.id}`))).status).toBe(404);
    });
  });
});
