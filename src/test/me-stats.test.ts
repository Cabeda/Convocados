import { describe, it, expect, beforeEach, vi } from "vitest";
import type * as AuthHelpersServer from "~/lib/auth.helpers.server";
import { prisma } from "~/lib/db.server";
import { GET } from "~/pages/api/me/stats";
import { getSession } from "~/lib/auth.helpers.server";
import { authenticateRequest } from "~/lib/authenticate.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", async () => {
  const actual = await vi.importActual<typeof AuthHelpersServer>("~/lib/auth.helpers.server");
  return {
    ...actual,
    getSession: vi.fn(),
  };
});

vi.mock("~/lib/authenticate.server", () => ({
  authenticateRequest: vi.fn(),
}));

beforeEach(async () => {
  await prisma.mvpVote.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.eventLog.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.player.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.event.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();
  resetRateLimitStore();
  resetApiRateLimitStore();
  vi.clearAllMocks();
});

function ctx(userId?: string) {
  return {
    request: new Request("http://localhost/api/me/stats", {
      headers: userId ? { authorization: `Bearer test-token` } : {},
    }),
    url: new URL("http://localhost/api/me/stats"),
  } as any;
}

async function seedUser(id = "user-stats-1") {
  return prisma.user.create({
    data: { id, name: "Stats User", email: `${id}@test.com`, emailVerified: true },
  });
}

async function seedEvent(id: string, title: string) {
  return prisma.event.create({
    data: { id, title, location: "Pitch", dateTime: new Date(), maxPlayers: 10 },
  });
}

describe("GET /api/me/stats", () => {
  it("returns 401 when not authenticated", async () => {
    vi.mocked(authenticateRequest).mockResolvedValue(null);
    vi.mocked(getSession).mockResolvedValue(null);

    const res = await GET(ctx());
    expect(res.status).toBe(401);
  });

  it("returns empty stats for new user", async () => {
    const user = await seedUser();
    vi.mocked(authenticateRequest).mockResolvedValue(null);
    vi.mocked(getSession).mockResolvedValue({ user: { id: user.id, name: user.name } } as any);

    const res = await GET(ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.summary.totalGames).toBe(0);
    expect(body.events).toEqual([]);
  });

  it("returns stats with ratings", async () => {
    const user = await seedUser();
    const event = await seedEvent("evt-stats-1", "Game 1");
    await prisma.playerRating.create({
      data: {
        eventId: event.id,
        userId: user.id,
        name: user.name,
        rating: 1500,
        gamesPlayed: 5,
        wins: 3,
        draws: 1,
        losses: 1,
      },
    });

    vi.mocked(authenticateRequest).mockResolvedValue(null);
    vi.mocked(getSession).mockResolvedValue({ user: { id: user.id, name: user.name } } as any);

    const res = await GET(ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.summary.totalGames).toBe(5);
    expect(body.summary.totalWins).toBe(3);
    expect(body.events).toHaveLength(1);
    expect(body.events[0].rating).toBe(1500);
  });

  it("includes the derived player progress block", async () => {
    const user = await seedUser();
    const event = await seedEvent("evt-stats-progress", "Progress Game");
    await prisma.playerRating.create({
      data: {
        eventId: event.id,
        userId: user.id,
        name: user.name,
        rating: 1200,
        gamesPlayed: 49,
        wins: 30,
        draws: 5,
        losses: 14,
      },
    });

    vi.mocked(authenticateRequest).mockResolvedValue(null);
    vi.mocked(getSession).mockResolvedValue({ user: { id: user.id, name: user.name } } as any);

    const res = await GET(ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.progress.badges).toHaveLength(8);
    expect(body.progress.badges.find((b: any) => b.id === "firstWin").earned).toBe(true);
    expect(body.progress.badges.find((b: any) => b.id === "fiftyGames")).toMatchObject({
      earned: false,
      value: 49,
      target: 50,
    });
    expect(body.progress.milestone).toMatchObject({ kind: "games50", remaining: 1 });
    expect(body.progress.quest.play.target).toBe(3);
    expect(body.progress.season).toBeNull();
  });

  it("derives progress inputs from played games, rosters, goals and votes", async () => {
    const user = await seedUser();
    const event = await seedEvent("evt-progress-full", "Full Progress Game");
    await prisma.playerRating.create({
      data: {
        eventId: event.id, userId: user.id, name: user.name,
        rating: 1200, gamesPlayed: 12, wins: 7, draws: 2, losses: 3,
      },
    });
    const player = await prisma.player.create({
      data: { eventId: event.id, userId: user.id, name: user.name },
    });
    // Roster name differs in case from the rating name on purpose: streak and
    // longestStreak must agree (case-insensitive identity, finding: mixed rules).
    const snapshot = JSON.stringify([
      { team: "A", players: [{ name: "stats user" }, { name: "Bob" }, { name: "Cleo" }] },
      { team: "B", players: [{ name: "Dan" }, { name: "Eli" }, { name: "Fred" }] },
    ]);
    const fortyDaysAgo = new Date(Date.now() - 40 * 86_400_000);
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: fortyDaysAgo, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 0, scoreTwo: 2, teamsSnapshot: snapshot,
      },
    });
    const recent = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(), status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1, teamsSnapshot: snapshot,
      },
    });
    await prisma.matchEvent.create({
      data: { gameHistoryId: recent.id, type: "goal", scorerName: user.name, count: 3, team: "one" },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: recent.id, voterPlayerId: player.id, voterName: user.name,
        votedForPlayerId: "someone-else", votedForName: "Bob",
      },
    });

    vi.mocked(authenticateRequest).mockResolvedValue(null);
    vi.mocked(getSession).mockResolvedValue({ user: { id: user.id, name: user.name } } as any);

    const res = await GET(ctx());
    expect(res.status).toBe(200);
    const body = await res.json();

    // Attendance streak resolves despite the case-differing roster name.
    // Both seeded games were played, so the run is 2 (form is L then W).
    expect(body.events[0].attendance.currentStreak).toBe(2);
    expect(body.progress.form).toEqual(["L", "W"]);
    expect(body.progress.formWins).toBe(1);
    expect(body.progress.streak).toBe(2);
    expect(body.progress.longestStreak).toBe(2);
    expect(body.progress.bestMonthGoals).toBe(3);
    expect(body.progress.badges.find((b: any) => b.id === "hatTrick").earned).toBe(true);
    expect(body.progress.quest).toEqual({
      play: { value: 1, target: 3 },
      score: { value: 1, target: 1 },
      vote: { value: 1, target: 1 },
    });
    expect(body.progress.milestone).toMatchObject({ kind: "goals5", remaining: 2 });
  });

  it("handles OAuth bearer token authentication", async () => {
    const user = await seedUser();
    vi.mocked(authenticateRequest).mockResolvedValue({ userId: user.id, clientId: "test", scopes: ["*"], authMethod: "oauth" as const });
    vi.mocked(getSession).mockResolvedValue(null);

    const res = await GET(ctx(user.id));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.summary.eventsPlayed).toBe(0);
  });

  it("deduplicates ratings by eventId preferring userId match", async () => {
    const user = await seedUser();
    const event = await seedEvent("evt-stats-2", "Game 2");
    await prisma.playerRating.create({
      data: {
        eventId: event.id,
        name: "Old Name",
        rating: 1400,
        gamesPlayed: 3,
        wins: 1,
        draws: 1,
        losses: 1,
      },
    });
    await prisma.playerRating.create({
      data: {
        eventId: event.id,
        userId: user.id,
        name: user.name,
        rating: 1600,
        gamesPlayed: 5,
        wins: 4,
        draws: 0,
        losses: 1,
      },
    });

    vi.mocked(authenticateRequest).mockResolvedValue(null);
    vi.mocked(getSession).mockResolvedValue({ user: { id: user.id, name: user.name } } as any);

    const res = await GET(ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.summary.totalGames).toBe(5);
    expect(body.summary.totalWins).toBe(4);
  });

  it("includes MVP awards", async () => {
    const user = await seedUser();
    const event = await seedEvent("evt-stats-3", "Game 3");
    await prisma.playerRating.create({
      data: {
        eventId: event.id,
        userId: user.id,
        name: user.name,
        rating: 1500,
        gamesPlayed: 1,
        wins: 1,
        draws: 0,
        losses: 0,
      },
    });
    const history = await prisma.gameHistory.create({
      data: { eventId: event.id, dateTime: new Date(), teamOneName: "A", teamTwoName: "B" },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id,
        voterPlayerId: "voter-1",
        voterName: "Voter",
        votedForPlayerId: "player-1",
        votedForName: user.name,
      },
    });

    vi.mocked(authenticateRequest).mockResolvedValue(null);
    vi.mocked(getSession).mockResolvedValue({ user: { id: user.id, name: user.name } } as any);

    const res = await GET(ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.summary.totalMvpAwards).toBe(1);
    expect(body.events[0].mvpAwards).toBe(1);
  });

  it("counts MVP awards across stored vote forms (name: and by-id) for one player", async () => {
    const user = await seedUser();
    const event = await seedEvent("evt-stats-3b", "Game 3b");
    await prisma.playerRating.create({
      data: {
        eventId: event.id,
        userId: user.id,
        name: user.name,
        rating: 1500,
        gamesPlayed: 1,
        wins: 1,
        draws: 0,
        losses: 0,
      },
    });
    const history = await prisma.gameHistory.create({
      data: { eventId: event.id, dateTime: new Date(), teamOneName: "A", teamTwoName: "B" },
    });
    // The user receives one name:-keyed vote and one by-id vote; Bob
    // receives two votes under one key. Grouped by stored key the user's
    // tally splits 1+1 and Bob wins alone; grouped by the player it ties
    // 2-2 and the award is shared.
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id,
        voterPlayerId: "voter-name",
        voterName: "Voter One",
        votedForPlayerId: `name:${user.name}`,
        votedForName: user.name,
      },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id,
        voterPlayerId: "voter-id",
        voterName: "Voter Two",
        votedForPlayerId: "player-1",
        votedForName: user.name,
      },
    });
    for (const voter of ["voter-bob-1", "voter-bob-2"]) {
      await prisma.mvpVote.create({
        data: {
          gameHistoryId: history.id,
          voterPlayerId: voter,
          voterName: "Bob Voter",
          votedForPlayerId: "bob-id",
          votedForName: "Bob",
        },
      });
    }

    vi.mocked(authenticateRequest).mockResolvedValue(null);
    vi.mocked(getSession).mockResolvedValue({ user: { id: user.id, name: user.name } } as any);

    const res = await GET(ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.summary.totalMvpAwards).toBe(1);
    expect(body.events[0].mvpAwards).toBe(1);
  });

  it("counts a case-renamed player's MVP tally across stored spellings without merging a distinct pair", async () => {
    const user = await seedUser("user-stats-rename");
    const other = await prisma.user.create({
      data: { id: "user-stats-other", name: "Other User", email: "other-rename@test.com" },
    });
    const event = await seedEvent("evt-stats-rename", "Renamed Game");
    await prisma.playerRating.create({
      data: {
        eventId: event.id, userId: user.id, name: "SAM",
        rating: 1500, gamesPlayed: 1, wins: 1, draws: 0, losses: 0,
      },
    });
    // The renamed player: EventPlayer SAM (linked), legacy Player Sam (same account).
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: user.id } });
    const samPlayer = await prisma.player.create({ data: { eventId: event.id, name: "Sam", userId: user.id } });
    const history = await prisma.gameHistory.create({
      data: { eventId: event.id, dateTime: new Date(), teamOneName: "A", teamTwoName: "B" },
    });
    // Production spellings: by-Player-id stores "Sam", the name path stores "SAM".
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id, voterPlayerId: "voter-byid", voterName: "Voter One",
        votedForPlayerId: samPlayer.id, votedForName: "Sam",
      },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id, voterPlayerId: "voter-name", voterName: "Voter Two",
        votedForPlayerId: "name:SAM", votedForName: "SAM",
      },
    });
    for (const voter of ["voter-bob-1", "voter-bob-2"]) {
      await prisma.mvpVote.create({
        data: {
          gameHistoryId: history.id, voterPlayerId: voter, voterName: "Bob Voter",
          votedForPlayerId: "bob-id", votedForName: "Bob",
        },
      });
    }

    // Guard event: a genuinely distinct Sam (the stats user here) / SAM pair,
    // one vote each, Bob ahead with two — merging them would award wrongly.
    const event2 = await seedEvent("evt-stats-distinct", "Distinct Game");
    await prisma.playerRating.create({
      data: {
        eventId: event2.id, userId: user.id, name: "Sam",
        rating: 1500, gamesPlayed: 1, wins: 1, draws: 0, losses: 0,
      },
    });
    const samEp = await prisma.eventPlayer.create({ data: { eventId: event2.id, name: "Sam", userId: user.id } });
    await prisma.eventPlayer.create({ data: { eventId: event2.id, name: "SAM", userId: other.id } });
    const history2 = await prisma.gameHistory.create({
      data: { eventId: event2.id, dateTime: new Date(), teamOneName: "A", teamTwoName: "B" },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history2.id, voterPlayerId: "voter-sam", voterName: "Voter",
        votedForPlayerId: samEp.id, votedForName: "Sam",
      },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history2.id, voterPlayerId: "voter-samupper", voterName: "Voter",
        votedForPlayerId: "name:SAM", votedForName: "SAM",
      },
    });
    for (const voter of ["voter-bob2-1", "voter-bob2-2"]) {
      await prisma.mvpVote.create({
        data: {
          gameHistoryId: history2.id, voterPlayerId: voter, voterName: "Bob Voter",
          votedForPlayerId: "bob-id-2", votedForName: "Bob",
        },
      });
    }

    vi.mocked(authenticateRequest).mockResolvedValue(null);
    vi.mocked(getSession).mockResolvedValue({ user: { id: user.id, name: user.name } } as any);

    const res = await GET(ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.summary.totalMvpAwards).toBe(1);
    expect(body.events.find((e: any) => e.eventId === event.id)?.mvpAwards).toBe(1);
    expect(body.events.find((e: any) => e.eventId === event2.id)?.mvpAwards).toBe(0);
  });

  it("does not award a linked namesake for votes naming an unlinked drawn player", async () => {
    const user = await seedUser("user-stats-unlinked");
    // Spelling 1: drawn player is only an unlinked legacy Player "Sam";
    // the stats viewer is the distinct linked namesake "SAM".
    const eventA = await seedEvent("evt-stats-unlinked-a", "Unlinked drawn Sam");
    await prisma.playerRating.create({
      data: {
        eventId: eventA.id, userId: user.id, name: "SAM",
        rating: 1500, gamesPlayed: 1, wins: 1, draws: 0, losses: 0,
      },
    });
    await prisma.eventPlayer.create({ data: { eventId: eventA.id, name: "SAM", userId: user.id } });
    await prisma.player.create({ data: { eventId: eventA.id, name: "Sam", userId: null } });
    const historyA = await prisma.gameHistory.create({
      data: { eventId: eventA.id, dateTime: new Date(), teamOneName: "A", teamTwoName: "B" },
    });
    for (const voter of ["voter-a1", "voter-a2"]) {
      await prisma.mvpVote.create({
        data: {
          gameHistoryId: historyA.id, voterPlayerId: voter, voterName: "Voter",
          votedForPlayerId: "name:Sam", votedForName: "Sam",
        },
      });
    }
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: historyA.id, voterPlayerId: "voter-bob-a", voterName: "Bob Voter",
        votedForPlayerId: "bob-id-a", votedForName: "Bob",
      },
    });

    // Mirror: linked "Sam" is the stats viewer; the drawn player is the
    // undrawn-viewer's namesake "SAM" with no linked row.
    const eventB = await seedEvent("evt-stats-unlinked-b", "Unlinked drawn SAM");
    await prisma.playerRating.create({
      data: {
        eventId: eventB.id, userId: user.id, name: "Sam",
        rating: 1500, gamesPlayed: 1, wins: 1, draws: 0, losses: 0,
      },
    });
    await prisma.eventPlayer.create({ data: { eventId: eventB.id, name: "Sam", userId: user.id } });
    await prisma.eventPlayer.create({ data: { eventId: eventB.id, name: "SAM", userId: null } });
    const historyB = await prisma.gameHistory.create({
      data: { eventId: eventB.id, dateTime: new Date(), teamOneName: "A", teamTwoName: "B" },
    });
    for (const voter of ["voter-b1", "voter-b2"]) {
      await prisma.mvpVote.create({
        data: {
          gameHistoryId: historyB.id, voterPlayerId: voter, voterName: "Voter",
          votedForPlayerId: "name:SAM", votedForName: "SAM",
        },
      });
    }
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: historyB.id, voterPlayerId: "voter-bob-b", voterName: "Bob Voter",
        votedForPlayerId: "bob-id-b", votedForName: "Bob",
      },
    });

    // Merging variant: viewer is linked "SAM"; the drawn "Sam" exists only
    // as an unlinked legacy Player voted for by that Player's id.
    const eventC = await seedEvent("evt-stats-unlinked-c", "Unlinked Sam by id");
    await prisma.playerRating.create({
      data: {
        eventId: eventC.id, userId: user.id, name: "SAM",
        rating: 1500, gamesPlayed: 1, wins: 1, draws: 0, losses: 0,
      },
    });
    await prisma.eventPlayer.create({ data: { eventId: eventC.id, name: "SAM", userId: user.id } });
    const samPlayerC = await prisma.player.create({ data: { eventId: eventC.id, name: "Sam", userId: null } });
    const historyC = await prisma.gameHistory.create({
      data: { eventId: eventC.id, dateTime: new Date(), teamOneName: "A", teamTwoName: "B" },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: historyC.id, voterPlayerId: "voter-c1", voterName: "Voter",
        votedForPlayerId: samPlayerC.id, votedForName: "Sam",
      },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: historyC.id, voterPlayerId: "voter-c2", voterName: "Voter",
        votedForPlayerId: "name:SAM", votedForName: "SAM",
      },
    });
    for (const voter of ["voter-bob-c1", "voter-bob-c2"]) {
      await prisma.mvpVote.create({
        data: {
          gameHistoryId: historyC.id, voterPlayerId: voter, voterName: "Bob Voter",
          votedForPlayerId: "bob-id-c", votedForName: "Bob",
        },
      });
    }

    vi.mocked(authenticateRequest).mockResolvedValue(null);
    vi.mocked(getSession).mockResolvedValue({ user: { id: user.id, name: user.name } } as any);

    const res = await GET(ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.summary.totalMvpAwards).toBe(0);
    for (const ev of [eventA, eventB, eventC]) {
      expect(body.events.find((e: any) => e.eventId === ev.id)?.mvpAwards).toBe(0);
    }
  });

  it("fetches user name from db when session has no name", async () => {
    const user = await seedUser();
    vi.mocked(authenticateRequest).mockResolvedValue(null);
    vi.mocked(getSession).mockResolvedValue({ user: { id: user.id, name: null } } as any);

    const res = await GET(ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.summary.totalGames).toBe(0);
  });

  it("awards the renamed ballot participant for a deleted-id legacy-spelling vote beside an off-ballot same-spelled row", async () => {
    const past = new Date(Date.now() - 3 * 3_600_000);
    const samOwner = await seedUser("user-stats-sam-renamed");
    const offBallotOwner = await seedUser("user-stats-sam-offballot");
    const event = await seedEvent("ev-deleted-legacy-offballot", "Deleted legacy off-ballot");
    await prisma.event.update({
      where: { id: event.id },
      data: { dateTime: past, mvpEnabled: true, currentGameId: undefined },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: past, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Ninjas", teamTwoName: "Gunas", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: past, status: "played", scoreOne: 1, scoreTwo: 0,
        createdAt: new Date(history.createdAt.getTime() - 86_400_000),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [samDrawn, samOffBallot] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samOwner.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: offBallotOwner.id } }),
    ]);
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: samDrawn.id, team: "Ninjas", slot: 0, order: 0, status: "active" },
    });
    await prisma.playerRating.createMany({
      data: [
        { eventId: event.id, userId: samOwner.id, name: "SAM", rating: 1500, gamesPlayed: 1, wins: 1, draws: 0, losses: 0 },
        { eventId: event.id, userId: offBallotOwner.id, name: "Sam", rating: 1500, gamesPlayed: 1, wins: 1, draws: 0, losses: 0 },
      ],
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id, gameId: game.id,
        voterPlayerId: "voter-stats-legacy", voterName: "Voter",
        votedForPlayerId: "deleted-legacy-sam-id", votedForName: "Sam",
      },
    });
    void samOffBallot;

    vi.mocked(authenticateRequest).mockResolvedValue(null);
    vi.mocked(getSession).mockResolvedValue({ user: { id: samOwner.id, name: "SAM" } } as any);
    const samBody = await (await GET(ctx())).json();
    expect(samBody.summary.totalMvpAwards).toBe(1);
    expect(samBody.events.find((e: any) => e.eventId === event.id)?.mvpAwards).toBe(1);

    vi.mocked(getSession).mockResolvedValue({ user: { id: offBallotOwner.id, name: "Sam" } } as any);
    const offBody = await (await GET(ctx())).json();
    expect(offBody.summary.totalMvpAwards).toBe(0);
  });
});
