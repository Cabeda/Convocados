/**
 * #2176 slice — public stats (`/api/users/[id]/stats`) must answer "who
 * played" from the same chooser-resolved Game roster as attendance,
 * priority, `/api/me/stats`, MCP history and autoConfirm. The previous
 * reader paired occurrences to Games by dateTime only, so a kickoff edit
 * that re-timed the Game resurrected the frozen snapshot, and duplicate
 * histories resolving to one Game were counted twice.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn(),
  checkOwnership: vi.fn(),
  checkEventAdmin: vi.fn(),
}));

vi.mock("~/lib/gameOccurrences.server", async () => {
  const actual = await vi.importActual<any>("~/lib/gameOccurrences.server");
  return {
    ...actual,
    playedGameOccurrences: vi.fn(actual.playedGameOccurrences),
  };
});

import { getSession } from "~/lib/auth.helpers.server";
import { playedGameOccurrences } from "~/lib/gameOccurrences.server";
import { GET as getUserStats } from "~/pages/api/users/[id]/stats";

const mockGetSession = vi.mocked(getSession);
const mockPlayedGameOccurrences = vi.mocked(playedGameOccurrences);

const DAY = 86_400_000;

function snapshot(teams: Array<[string, string[]]>): string {
  return JSON.stringify(
    teams.map(([team, names]) => ({
      team,
      players: names.map((name, order) => ({ name, order })),
    })),
  );
}

async function seedUser(id: string, name: string) {
  return prisma.user.create({
    data: { id, name, email: `${id}@test.com`, emailVerified: true, publicStats: true, profileVisibility: "public" },
  });
}

async function seedEventPlayer(eventId: string, name: string, userId: string | null = null) {
  return prisma.eventPlayer.create({ data: { eventId, name, userId } });
}

async function seedRating(eventId: string, userId: string, name: string) {
  return prisma.playerRating.create({
    data: { eventId, userId, name, rating: 1200, gamesPlayed: 1, wins: 1, draws: 0, losses: 0 },
  });
}

/**
 * One played Game occurrence (Game and history at the same instant, the
 * Game the event's current game) whose durable roster disagrees with its
 * frozen snapshot, plus one PlayerRating for the user.
 */
async function seedSimpleGameEvent(opts: {
  title: string;
  ownerId: string;
  linkedUserId: string;
  linkedName: string;
  rosterNames: string[];
  snapshotTeams: Array<[string, string[]]>;
  ratingName: string;
  ratingUserId: string | null;
  rating?: number;
  legacyPlayerName?: string;
}) {
  const at = new Date(Date.now() - 2 * 3_600_000);
  const event = await prisma.event.create({
    data: { title: opts.title, location: "Pitch", dateTime: at, maxPlayers: 10, ownerId: opts.ownerId },
  });
  for (const name of opts.rosterNames) {
    await seedEventPlayer(event.id, name, name === opts.linkedName ? opts.linkedUserId : null);
  }
  const game = await prisma.game.create({
    data: {
      eventId: event.id, dateTime: at, status: "played",
      teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
    },
  });
  const eps = await prisma.eventPlayer.findMany({ where: { eventId: event.id } });
  for (const [order, name] of opts.rosterNames.entries()) {
    const ep = eps.find((e) => e.name === name)!;
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ep.id, order, team: "A" } });
  }
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
  await prisma.gameHistory.create({
    data: {
      eventId: event.id, dateTime: at, status: "played",
      teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
      teamsSnapshot: snapshot(opts.snapshotTeams),
    },
  });
  if (opts.legacyPlayerName) {
    await prisma.player.create({
      data: { eventId: event.id, name: opts.legacyPlayerName, userId: opts.linkedUserId, order: 0 },
    });
  }
  await prisma.playerRating.create({
    data: {
      eventId: event.id, userId: opts.ratingUserId, name: opts.ratingName,
      rating: opts.rating ?? 1200, gamesPlayed: 1, wins: 1, draws: 0, losses: 0,
    },
  });
  return event;
}

/** The proven re-timed shape: an older Bob-only snapshot occurrence, then a
 * Game re-timed a day before its history whose roster names Rita. */
async function seedRetimedEvent(userId: string, rating: number) {
  const base = Date.now();
  const event = await prisma.event.create({
    data: {
      title: "Public re-timed multi", location: "Pitch",
      dateTime: new Date(base + 7 * DAY), maxPlayers: 10, ownerId: userId,
    },
  });
  const ritaEp = await seedEventPlayer(event.id, "Real Rita", userId);
  const bobEp = await seedEventPlayer(event.id, "Bob");
  await prisma.gameHistory.create({
    data: {
      eventId: event.id, dateTime: new Date(base - 14 * DAY), status: "played",
      teamOneName: "A", teamTwoName: "B",
      teamsSnapshot: snapshot([["A", ["Bob"]], ["B", []]]),
      createdAt: new Date(base - 13 * DAY),
    },
  });
  const game = await prisma.game.create({
    data: {
      eventId: event.id, dateTime: new Date(base - 8 * DAY), status: "played",
      teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
      createdAt: new Date(base - 12 * DAY),
    },
  });
  await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ritaEp.id, order: 0, team: "A" } });
  await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
  await prisma.gameHistory.create({
    data: {
      eventId: event.id, dateTime: new Date(base - 7 * DAY), status: "played",
      teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
      teamsSnapshot: snapshot([["A", ["Ghost Gary"]], ["B", ["Bob"]]]),
      createdAt: new Date(base - 11 * DAY),
    },
  });
  const current = await prisma.game.create({
    data: { eventId: event.id, dateTime: new Date(base + 7 * DAY), createdAt: new Date(base - 5 * DAY) },
  });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: current.id } });
  await prisma.playerRating.create({
    data: { eventId: event.id, userId, name: "Real Rita", rating, gamesPlayed: 1, wins: 1, draws: 0, losses: 0 },
  });
  return event;
}

async function callStats(userId: string) {
  mockGetSession.mockResolvedValue({ user: { id: userId } } as any);
  const res = await getUserStats({
    request: new Request(`http://localhost/api/users/${userId}/stats`),
    params: { id: userId },
    url: new URL(`http://localhost/api/users/${userId}/stats`),
  } as any);
  expect(res.status).toBe(200);
  return res.json();
}

beforeEach(async () => {
  await resetApiRateLimitStore();
  await prisma.mvpVote.deleteMany();
  await prisma.matchEvent.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.rsvp.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.game.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.player.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
  vi.clearAllMocks();
});

describe("public stats read Game rows (#2176 slice)", () => {
  it("credits the re-timed Game roster, not the frozen snapshot that never names her", async () => {
    const rita = await seedUser("rita-public-retimed", "Real Rita");
    const base = Date.now();
    const event = await prisma.event.create({
      data: {
        title: "Public re-timed", location: "Pitch",
        dateTime: new Date(base + 7 * DAY), maxPlayers: 10, ownerId: rita.id,
      },
    });
    const ritaEp = await seedEventPlayer(event.id, "Real Rita", rita.id);
    const bobEp = await seedEventPlayer(event.id, "Bob");
    await seedEventPlayer(event.id, "Ghost Gary", (await seedUser("ghost-public-retimed", "Ghost Gary")).id);

    // Older pre-Game occurrence: Bob only.
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 14 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: snapshot([["A", ["Bob"]], ["B", []]]),
        createdAt: new Date(base - 13 * DAY),
      },
    });
    // The drifted occurrence's Game, re-timed a day earlier than its
    // history (created before the history materialised, as in production).
    // Its durable roster names Rita; the frozen snapshot names Ghost/Bob.
    const game = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 8 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
        createdAt: new Date(base - 12 * DAY),
      },
    });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ritaEp.id, order: 0, team: "A" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 7 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
        teamsSnapshot: snapshot([["A", ["Ghost Gary"]], ["B", ["Bob"]]]),
        createdAt: new Date(base - 11 * DAY),
      },
    });
    const current = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(base + 7 * DAY), createdAt: new Date(base - 5 * DAY) },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: current.id } });
    await seedRating(event.id, rita.id, "Real Rita");

    const body = await callStats(rita.id);

    // DateTime-only pairing misses the re-timed Game and serves the
    // snapshot (Ghost/Bob), leaving Rita with no attendance at all.
    expect(body.events[0].attendance).toMatchObject({
      gamesPlayed: 1, totalGames: 2, currentStreak: 1,
    });
  });

  it("credits nobody for a re-timed Game emptied of participants, even when the snapshot names her", async () => {
    const rita = await seedUser("rita-public-emptied", "Real Rita");
    const base = Date.now();
    const event = await prisma.event.create({
      data: {
        title: "Public emptied", location: "Pitch",
        dateTime: new Date(base + 7 * DAY), maxPlayers: 10, ownerId: rita.id,
      },
    });
    await seedEventPlayer(event.id, "Real Rita", rita.id);
    await seedEventPlayer(event.id, "Bob");

    await prisma.game.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 8 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
        createdAt: new Date(base - 12 * DAY),
      },
    });
    // No GameParticipant rows: the durable roll is empty.
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 7 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
        teamsSnapshot: snapshot([["A", ["Real Rita"]], ["B", ["Bob"]]]),
        createdAt: new Date(base - 11 * DAY),
      },
    });
    const current = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(base + 7 * DAY), createdAt: new Date(base - 5 * DAY) },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: current.id } });
    await seedRating(event.id, rita.id, "Real Rita");

    const body = await callStats(rita.id);

    expect(body.events[0].attendance).toBeNull();
  });

  it("counts a both-snapshot duplicate pair as one occurrence, not two", async () => {
    const rita = await seedUser("rita-public-duplicate", "Real Rita");
    const base = Date.now();
    const t = new Date(base - 14 * DAY);
    const snapAt = new Date(base - 13 * DAY);
    const nextAt = new Date(base - 7 * DAY);
    const event = await prisma.event.create({
      data: {
        title: "Public duplicate", location: "Pitch",
        dateTime: nextAt, maxPlayers: 10, ownerId: rita.id,
      },
    });
    const ritaEp = await seedEventPlayer(event.id, "Real Rita", rita.id);
    const bobEp = await seedEventPlayer(event.id, "Bob");
    const game = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: snapAt, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
        createdAt: new Date(base - 16 * DAY),
      },
    });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ritaEp.id, order: 0, team: "A" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
    const nextGame = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: nextAt, status: "upcoming",
        teamOneName: "A", teamTwoName: "B",
        createdAt: new Date(base - 15 * DAY),
      },
    });
    // Advance duplicate at T and the snapshot-carrying original at T+1d:
    // both resolve through the chooser to the one played Game.
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: t, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 0, scoreTwo: 1,
        teamsSnapshot: snapshot([["A", ["Real Rita"]], ["B", ["Bob"]]]),
        createdAt: new Date(base - 11 * DAY),
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: snapAt, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
        teamsSnapshot: snapshot([["A", ["Real Rita"]], ["B", ["Bob"]]]),
        createdAt: new Date(base - 12 * DAY),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: nextGame.id } });
    await seedRating(event.id, rita.id, "Real Rita");

    const body = await callStats(rita.id);

    expect(body.events[0].attendance).toMatchObject({ gamesPlayed: 1, totalGames: 1 });
  });

  it("keeps a pre-Game snapshot occurrence and ignores a cancelled one", async () => {
    const rita = await seedUser("rita-public-legacy", "Real Rita");
    const base = Date.now();
    const event = await prisma.event.create({
      data: {
        title: "Public legacy", location: "Pitch",
        dateTime: new Date(base + 7 * DAY), maxPlayers: 10, ownerId: rita.id,
      },
    });
    await seedEventPlayer(event.id, "Real Rita", rita.id);

    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 14 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: snapshot([["A", ["Real Rita"]], ["B", ["Bob"]]]),
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 7 * DAY), status: "cancelled",
        teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: snapshot([["A", ["Real Rita"]], ["B", ["Bob"]]]),
      },
    });
    await seedRating(event.id, rita.id, "Real Rita");

    const body = await callStats(rita.id);

    expect(body.events[0].attendance).toMatchObject({ gamesPlayed: 1, totalGames: 1 });
  });

  it("returns null attendance when a rated event has no occurrences", async () => {
    const rita = await seedUser("rita-public-empty", "Real Rita");
    const event = await prisma.event.create({
      data: {
        title: "Public empty", location: "Pitch",
        dateTime: new Date(Date.now() + 7 * DAY), maxPlayers: 10, ownerId: rita.id,
      },
    });
    await seedRating(event.id, rita.id, "Real Rita");

    const body = await callStats(rita.id);

    expect(body.events).toHaveLength(1);
    expect(body.events[0].attendance).toBeNull();
  });

  it("credits a legacy case-variant spelling (rating Sam, roster SAM) like /api/me/stats", async () => {
    const sam = await seedUser("sam-public-case", "Sam Profile");
    await seedSimpleGameEvent({
      title: "Public case variant", ownerId: sam.id, linkedUserId: sam.id, linkedName: "SAM",
      rosterNames: ["SAM", "Bob"],
      snapshotTeams: [["A", ["Ghost Gary"]], ["B", ["Bob"]]],
      ratingName: "Sam", ratingUserId: sam.id,
    });

    const body = await callStats(sam.id);

    expect(body.events[0].attendance).toMatchObject({ gamesPlayed: 1, totalGames: 1 });
  });

  it("prefers the exact spelling over a distinct case-variant namesake", async () => {
    const sam = await seedUser("sam-public-exact", "Sam Profile");
    const base = Date.now();
    const event = await prisma.event.create({
      data: {
        title: "Public exact spelling", location: "Pitch",
        dateTime: new Date(base + 7 * DAY), maxPlayers: 10, ownerId: sam.id,
      },
    });
    await seedEventPlayer(event.id, "Sam", sam.id);
    const bigSamEp = await seedEventPlayer(event.id, "SAM");
    const bobEp = await seedEventPlayer(event.id, "Bob");
    // Older pre-Game occurrence: exact "Sam" only.
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 14 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: snapshot([["A", ["Sam"]], ["B", ["Bob"]]]),
        createdAt: new Date(base - 13 * DAY),
      },
    });
    // Latest occurrence: distinct "SAM" only, in the durable roster.
    const game = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 8 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
        createdAt: new Date(base - 12 * DAY),
      },
    });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bigSamEp.id, order: 0, team: "A" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 7 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
        teamsSnapshot: snapshot([["A", ["Ghost Gary"]], ["B", ["Bob"]]]),
        createdAt: new Date(base - 11 * DAY),
      },
    });
    const current = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(base + 7 * DAY), createdAt: new Date(base - 5 * DAY) },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: current.id } });
    await seedRating(event.id, sam.id, "Sam");

    const body = await callStats(sam.id);

    // Exact "Sam": played the older game, missed the latest (streak 0).
    // The distinct "SAM" streaks at 1 — a case-insensitive first match
    // could credit the wrong namesake.
    expect(body.events[0].attendance).toMatchObject({
      gamesPlayed: 1, totalGames: 2, currentStreak: 0,
    });
  });

  it("credits nobody when only an ambiguous case-variant fallback exists", async () => {
    const sam = await seedUser("sam-public-ambiguous", "Sam Profile");
    await seedSimpleGameEvent({
      title: "Public ambiguous case", ownerId: sam.id, linkedUserId: sam.id, linkedName: "Sam",
      rosterNames: ["Sam", "SAM", "Bob"],
      snapshotTeams: [["A", ["Ghost Gary"]], ["B", ["Bob"]]],
      ratingName: "sam", ratingUserId: sam.id,
    });

    const body = await callStats(sam.id);

    // Rating "sam" matches neither "Sam" nor "SAM" exactly, and the
    // normalised fallback matches two distinct players — guessing
    // would credit a namesake.
    expect(body.events[0].attendance).toBeNull();
  });

  it("blanks only the event whose seam read fails, keeping the other event intact", async () => {
    const rita = await seedUser("rita-public-failure", "Real Rita");
    const good = await seedSimpleGameEvent({
      title: "Public good event", ownerId: rita.id, linkedUserId: rita.id, linkedName: "Real Rita",
      rosterNames: ["Real Rita", "Bob"],
      snapshotTeams: [["A", ["Ghost Gary"]], ["B", ["Bob"]]],
      ratingName: "Real Rita", ratingUserId: rita.id,
    });
    const bad = await seedSimpleGameEvent({
      title: "Public bad event", ownerId: rita.id, linkedUserId: rita.id, linkedName: "Real Rita",
      rosterNames: ["Real Rita", "Bob"],
      // The frozen snapshot names her: a snapshot fallback on failure
      // would (wrongly) credit this event.
      snapshotTeams: [["A", ["Real Rita"]], ["B", ["Bob"]]],
      ratingName: "Real Rita", ratingUserId: rita.id,
    });

    const actualPlayed = mockPlayedGameOccurrences.getMockImplementation();
    mockPlayedGameOccurrences.mockImplementation(async (eid: string) => {
      if (eid === bad.id) throw new Error("seam read failed for one event");
      return actualPlayed!(eid);
    });
    try {
      const body = await callStats(rita.id);
      const byEvent = new Map<string, any>(body.events.map((e: any) => [e.eventId, e]));
      expect(byEvent.size).toBe(2);
      expect(byEvent.get(bad.id).attendance).toBeNull();
      expect(byEvent.get(good.id).attendance).toMatchObject({ gamesPlayed: 1, totalGames: 1 });
    } finally {
      if (actualPlayed) mockPlayedGameOccurrences.mockImplementation(actualPlayed);
    }
  });

  it("serves each rated event its own Game-backed attendance, keyed by eventId", async () => {
    const rita = await seedUser("rita-public-multi", "Real Rita");
    // Low-rated event first in insertion order (userId-linked rating):
    // Rita 1 of 2 (older Bob-only occurrence + re-timed Game).
    const low = await seedRetimedEvent(rita.id, 1000);
    // High-rated event discovered later via the legacy Player-name path
    // (rating without userId), so the rating-sorted output reverses the
    // seam-call order: Rita 1 of 1 here.
    const high = await seedSimpleGameEvent({
      title: "Public multi high", ownerId: rita.id, linkedUserId: rita.id, linkedName: "Real Rita",
      rosterNames: ["Real Rita", "Bob"],
      snapshotTeams: [["A", ["Ghost Gary"]], ["B", ["Bob"]]],
      ratingName: "Real Rita", ratingUserId: null, rating: 2000, legacyPlayerName: "Real Rita",
    });

    const body = await callStats(rita.id);

    expect(body.events).toHaveLength(2);
    expect(body.events[0].eventId).toBe(high.id);
    const byEvent = new Map<string, any>(body.events.map((e: any) => [e.eventId, e]));
    expect(byEvent.get(low.id).attendance).toMatchObject({ gamesPlayed: 1, totalGames: 2 });
    expect(byEvent.get(high.id).attendance).toMatchObject({ gamesPlayed: 1, totalGames: 1 });
  });

  it("credits the per-event rating nickname, not the profile name", async () => {
    const rita = await seedUser("rita-public-nickname", "Real Rita");
    await seedSimpleGameEvent({
      title: "Public nickname", ownerId: rita.id, linkedUserId: rita.id, linkedName: "Rita Nick",
      rosterNames: ["Rita Nick", "Bob"],
      snapshotTeams: [["A", ["Ghost Gary"]], ["B", ["Bob"]]],
      ratingName: "Rita Nick", ratingUserId: rita.id,
    });

    const body = await callStats(rita.id);

    // The roster and rating name her "Rita Nick" in this group; the
    // profile name "Real Rita" appears nowhere in the occurrence.
    expect(body.events[0].attendance).toMatchObject({ gamesPlayed: 1, totalGames: 1 });
  });
});
