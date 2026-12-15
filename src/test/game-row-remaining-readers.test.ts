/**
 * #2176 remaining readers: /api/me/stats form, MCP history and autoConfirm's
 * pre-Game fallback must report the durable Game roster over a disagreeing
 * frozen snapshot. (Attendance/priority: `game-row-readers.test.ts`; home
 * vote_mvp and public stats already resolve through the same seam — covered
 * by `home-actions.test.ts` and the attendance readers there.)
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type * as AuthHelpersServer from "~/lib/auth.helpers.server";
import { prisma } from "~/lib/db.server";

vi.mock("~/lib/auth.helpers.server", async () => {
  const actual = await vi.importActual<typeof AuthHelpersServer>("~/lib/auth.helpers.server");
  return {
    ...actual,
    getSession: vi.fn(),
  };
});

vi.mock("~/lib/authenticate.server", () => ({
  authenticateRequest: vi.fn(),
  requireScope: vi.fn((ctx: any, scope: string) => {
    if (ctx.scopes.includes("*")) return true;
    return ctx.scopes.includes(scope);
  }),
}));

import { getSession } from "~/lib/auth.helpers.server";
import { authenticateRequest } from "~/lib/authenticate.server";
import { GET as getMeStats } from "~/pages/api/me/stats";
import { GET as getAttendance } from "~/pages/api/events/[id]/attendance";
import { getAutoConfirmedUserIds } from "~/lib/autoConfirm.server";
import { TOOLS } from "~/lib/mcp/tools";

const mockGetSession = vi.mocked(getSession);
const mockAuthenticateRequest = vi.mocked(authenticateRequest);

const HOUR = 3_600_000;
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
    data: { id, name, email: `${id}@test.com`, emailVerified: true },
  });
}

async function seedEventPlayer(eventId: string, name: string, userId: string | null = null) {
  return prisma.eventPlayer.create({ data: { eventId, name, userId } });
}

async function seedAutoConfirmEvent(title: string) {
  const event = await prisma.event.create({
    data: {
      title,
      location: "Pitch",
      dateTime: new Date(Date.now() + 7 * DAY),
      maxPlayers: 10,
      isRecurring: true,
      autoConfirmEnabled: true,
      autoConfirmThreshold: 2,
    },
  });
  const current = await prisma.game.create({ data: { eventId: event.id, dateTime: event.dateTime } });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: current.id } });
  return event;
}

/** One played occurrence whose Game roster (Rita/A, Bob/B) disagrees with its snapshot (Ghost/A, Bob/B). */
async function seedDisagreeingOccurrence() {
  const rita = await seedUser("rita-remaining", "Real Rita");
  const at = new Date(Date.now() - 2 * HOUR);
  const event = await prisma.event.create({
    data: { title: "Remaining readers", location: "Pitch", dateTime: at, maxPlayers: 10, ownerId: rita.id },
  });
  const ritaEp = await seedEventPlayer(event.id, "Real Rita", rita.id);
  const bobEp = await seedEventPlayer(event.id, "Bob");
  await seedEventPlayer(event.id, "Ghost Gary", (await seedUser("ghost-remaining", "Ghost Gary")).id);

  const game = await prisma.game.create({
    data: { eventId: event.id, dateTime: at, status: "played", teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1 },
  });
  await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ritaEp.id, order: 0, team: "A" } });
  await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });

  await prisma.gameHistory.create({
    data: {
      eventId: event.id, dateTime: at, status: "played", teamOneName: "A", teamTwoName: "B",
      scoreOne: 3, scoreTwo: 1,
      teamsSnapshot: snapshot([["A", ["Ghost Gary"]], ["B", ["Bob"]]]),
    },
  });
  await prisma.playerRating.create({
    data: {
      eventId: event.id, userId: rita.id, name: "Real Rita", rating: 1200,
      gamesPlayed: 1, wins: 1, draws: 0, losses: 0,
    },
  });
  return { rita, event };
}

/**
 * The disagreeing occurrence after a backward kickoff edit, as in the
 * autoConfirm re-timed regression: the played Game sits a day before its
 * GameHistory (Rita on durable side A, which won 3-1) while the frozen
 * snapshot puts Rita on the losing side B and Ghost Gary on A. An older
 * snapshot-only occurrence (Bob only) precedes it, and the series has
 * advanced to a fresh current Game.
 */
async function seedRetimedDisagreeingOccurrence() {
  const rita = await seedUser("rita-retimed-readers", "Real Rita");
  const base = Date.now();
  const event = await prisma.event.create({
    data: {
      title: "Re-timed readers", location: "Pitch",
      dateTime: new Date(base + 7 * DAY), maxPlayers: 10, ownerId: rita.id,
    },
  });
  const ritaEp = await seedEventPlayer(event.id, "Real Rita", rita.id);
  const bobEp = await seedEventPlayer(event.id, "Bob");
  await seedEventPlayer(event.id, "Ghost Gary", (await seedUser("ghost-retimed-readers", "Ghost Gary")).id);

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
  const driftHistory = await prisma.gameHistory.create({
    data: {
      eventId: event.id, dateTime: new Date(base - 7 * DAY), status: "played",
      teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
      teamsSnapshot: snapshot([["A", ["Ghost Gary"]], ["B", ["Real Rita", "Bob"]]]),
      createdAt: new Date(base - 11 * DAY),
    },
  });
  const current = await prisma.game.create({
    data: { eventId: event.id, dateTime: new Date(base + 7 * DAY), createdAt: new Date(base - 5 * DAY) },
  });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: current.id } });
  await prisma.playerRating.create({
    data: {
      eventId: event.id, userId: rita.id, name: "Real Rita", rating: 1200,
      gamesPlayed: 1, wins: 1, draws: 0, losses: 0,
    },
  });
  return { rita, event, driftHistoryId: driftHistory.id };
}

/** A played Game emptied of participants, over a frozen Ghost/Bob snapshot. */
async function seedEmptiedOccurrence() {
  const rita = await seedUser("rita-emptied", "Real Rita");
  const at = new Date(Date.now() - 2 * HOUR);
  const event = await prisma.event.create({
    data: { title: "Emptied readers", location: "Pitch", dateTime: at, maxPlayers: 10, ownerId: rita.id },
  });
  await seedEventPlayer(event.id, "Real Rita", rita.id);
  await seedEventPlayer(event.id, "Bob");
  await seedEventPlayer(event.id, "Ghost Gary", (await seedUser("ghost-emptied", "Ghost Gary")).id);

  const game = await prisma.game.create({
    data: {
      eventId: event.id, dateTime: at, status: "played", teamOneName: "A", teamTwoName: "B",
      scoreOne: 3, scoreTwo: 1, createdAt: new Date(at.getTime() - HOUR),
    },
  });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
  await prisma.gameHistory.create({
    data: {
      eventId: event.id, dateTime: at, status: "played", teamOneName: "A", teamTwoName: "B",
      scoreOne: 3, scoreTwo: 1,
      teamsSnapshot: snapshot([["A", ["Ghost Gary"]], ["B", ["Bob"]]]),
      createdAt: new Date(at.getTime() - 30 * 60_000),
    },
  });
  return { rita, event };
}

beforeEach(async () => {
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

describe("Game-row remaining readers (#2176)", () => {
  it("/api/me/stats reports the Game roster for attendance and the form side", async () => {
    const { rita } = await seedDisagreeingOccurrence();
    mockAuthenticateRequest.mockResolvedValue(null);
    mockGetSession.mockResolvedValue({ user: { id: rita.id, name: rita.name } } as any);

    const res = await getMeStats({
      request: new Request("http://localhost/api/me/stats"),
      url: new URL("http://localhost/api/me/stats"),
    } as any);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.events[0].attendance).toMatchObject({ gamesPlayed: 1, totalGames: 1, currentStreak: 1 });
    // The snapshot puts Ghost Gary on side A and never names Rita, so the raw
    // snapshot parse yielded no form. The durable A side won 3-1.
    expect(body.progress.form).toEqual(["W"]);
    expect(body.progress.formWins).toBe(1);
  });

  it("MCP get_history serves the Game roster, with the score shape unchanged", async () => {
    const { rita, event } = await seedDisagreeingOccurrence();
    const tool = TOOLS.find((t) => t.name === "convocados_get_history");
    expect(tool).toBeDefined();

    const result: any = await tool!.handler(
      { eventId: event.id },
      { userId: rita.id, scopes: ["read:history"], authMethod: "oauth", clientId: "c1" },
    );

    expect(result.history).toHaveLength(1);
    expect(result.history[0].scoreOne).toBe(3);
    expect(result.history[0].scoreTwo).toBe(1);
    const served = JSON.parse(result.history[0].teamsSnapshot) as Array<{
      team: string;
      players: Array<{ name: string }>;
    }>;
    const servedNames = served.flatMap((t) => t.players.map((p) => p.name));
    expect(servedNames).toEqual(["Real Rita", "Bob"]);
    expect(servedNames).not.toContain("Ghost Gary");
  });

  it("autoConfirm resolves a pre-Game streak from settled occurrences", async () => {
    const rita = await seedUser("rita-legacy", "Real Rita");
    const ghost = await seedUser("ghost-legacy", "Ghost Gary");
    const event = await seedAutoConfirmEvent("Legacy regulars");
    await seedEventPlayer(event.id, "Real Rita", rita.id);
    await seedEventPlayer(event.id, "Ghost Gary", ghost.id);

    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(Date.now() - 14 * DAY), status: "played", teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: snapshot([["A", ["Real Rita", "Ghost Gary"]], ["B", ["Bob"]]]),
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(Date.now() - 7 * DAY), status: "played", teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: snapshot([["A", ["Real Rita"]], ["B", ["Bob"]]]),
      },
    });

    const result = await getAutoConfirmedUserIds(event.id);
    expect(result.has(rita.id)).toBe(true);
    // Ghost missed the second game, so the streak does not qualify them.
    expect(result.has(ghost.id)).toBe(false);
  });

  it("autoConfirm counts a Game-backed occurrence from its roster, not the snapshot", async () => {
    const rita = await seedUser("rita-mixed", "Real Rita");
    const ghost = await seedUser("ghost-mixed", "Ghost Gary");
    const event = await seedAutoConfirmEvent("Mixed regulars");
    const ritaEp = await seedEventPlayer(event.id, "Real Rita", rita.id);
    const bobEp = await seedEventPlayer(event.id, "Bob");
    await seedEventPlayer(event.id, "Ghost Gary", ghost.id);

    // One played Game (below the threshold of 2) whose roster disagrees with
    // its frozen snapshot, plus one pre-Game settled occurrence.
    const t1 = new Date(Date.now() - 14 * DAY);
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: t1, status: "played", teamOneName: "A", teamTwoName: "B" },
    });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ritaEp.id, order: 0, team: "A" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: t1, status: "played", teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: snapshot([["A", ["Ghost Gary"]], ["B", ["Bob"]]]),
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(Date.now() - 7 * DAY), status: "played", teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: snapshot([["A", ["Real Rita"]], ["B", ["Bob"]]]),
      },
    });

    const result = await getAutoConfirmedUserIds(event.id);
    expect(result.has(rita.id)).toBe(true);
    expect(result.has(ghost.id)).toBe(false);
  });

  it("autoConfirm does not credit a linked namesake for an unlinked case-variant's streak", async () => {
    const sam = await seedUser("sam-linked", "Sam");
    const event = await seedAutoConfirmEvent("Namesake regulars");
    await seedEventPlayer(event.id, "Sam", sam.id);
    // Distinct guest row: exact-case @@unique lets Sam and SAM coexist.
    await seedEventPlayer(event.id, "SAM");

    for (const daysAgo of [14, 7]) {
      await prisma.gameHistory.create({
        data: {
          eventId: event.id, dateTime: new Date(Date.now() - daysAgo * DAY), status: "played",
          teamOneName: "A", teamTwoName: "B",
          teamsSnapshot: snapshot([["A", ["SAM"]], ["B", ["Bob"]]]),
        },
      });
    }

    const result = await getAutoConfirmedUserIds(event.id);
    // SAM has no account and the normalized name is ambiguous over all rows,
    // so nobody qualifies — the linked Sam must not inherit the guest's streak.
    expect(result.has(sam.id)).toBe(false);
    expect(result.size).toBe(0);
  });

  it("autoConfirm resolves a re-timed Game through the chooser, not the frozen snapshot", async () => {
    const rita = await seedUser("rita-retimed", "Real Rita");
    const ghost = await seedUser("ghost-retimed", "Ghost Gary");
    const event = await seedAutoConfirmEvent("Re-timed regulars");
    const ritaEp = await seedEventPlayer(event.id, "Real Rita", rita.id);
    const bobEp = await seedEventPlayer(event.id, "Bob");
    await seedEventPlayer(event.id, "Ghost Gary", ghost.id);

    const base = Date.now();
    const tPrev = new Date(base - 14 * DAY);
    const tGame = new Date(base - 8 * DAY);
    const tDrift = new Date(base - 7 * DAY);

    // Older pre-Game occurrence naming both Rita and Ghost.
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: tPrev, status: "played", teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: snapshot([["A", ["Real Rita", "Ghost Gary"]], ["B", ["Bob"]]]),
        createdAt: new Date(base - 13 * DAY),
      },
    });
    // The drifted occurrence's own played Game, re-timed a day earlier than
    // its history (created before the history materialised, as in production).
    const game = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: tGame, status: "played", teamOneName: "A", teamTwoName: "B",
        scoreOne: 3, scoreTwo: 1, createdAt: new Date(base - 12 * DAY),
      },
    });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ritaEp.id, order: 0, team: "A" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: tDrift, status: "played", teamOneName: "A", teamTwoName: "B",
        scoreOne: 3, scoreTwo: 1,
        teamsSnapshot: snapshot([["A", ["Ghost Gary"]], ["B", ["Bob"]]]),
        createdAt: new Date(base - 11 * DAY),
      },
    });

    const result = await getAutoConfirmedUserIds(event.id);
    expect(result.has(rita.id)).toBe(true);
    expect(result.has(ghost.id)).toBe(false);
  });

  it("autoConfirm fallback excludes no-show participants", async () => {
    const rita = await seedUser("rita-noshow", "Real Rita");
    const carol = await seedUser("carol-regular", "Carol");
    const event = await seedAutoConfirmEvent("No-show regulars");
    const ritaEp = await seedEventPlayer(event.id, "Real Rita", rita.id);
    const carolEp = await seedEventPlayer(event.id, "Carol", carol.id);
    const bobEp = await seedEventPlayer(event.id, "Bob");

    const t1 = new Date(Date.now() - 14 * DAY);
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: t1, status: "played", teamOneName: "A", teamTwoName: "B" },
    });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: ritaEp.id, order: 0, team: "A", noShow: true },
    });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: carolEp.id, order: 1, team: "A" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: t1, status: "played", teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: snapshot([["A", ["Real Rita", "Carol"]], ["B", ["Bob"]]]),
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(Date.now() - 7 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: snapshot([["A", ["Real Rita", "Carol"]], ["B", ["Bob"]]]),
      },
    });

    const result = await getAutoConfirmedUserIds(event.id);
    // Rita was marked no-show in the played Game, so — as on the primary path —
    // she did not attend it and cannot qualify; Carol attended both.
    expect(result.has(rita.id)).toBe(false);
    expect(result.has(carol.id)).toBe(true);
  });

  it("autoConfirm does not count an advance-duplicate history twice, and attendance counts the drifted match once", async () => {
    const ana = await seedUser("ana-duplicate", "Ana");
    const base = Date.now();
    // Series already advanced past the drifted match: Event and
    // currentGameId sit on the next occurrence's fresh Game.
    const event = await prisma.event.create({
      data: {
        title: "Duplicate history regulars", location: "Pitch",
        dateTime: new Date(base - 6 * DAY), maxPlayers: 10, ownerId: ana.id,
        isRecurring: true, autoConfirmEnabled: true, autoConfirmThreshold: 2,
      },
    });
    const anaEp = await seedEventPlayer(event.id, "Ana", ana.id);
    const bobEp = await seedEventPlayer(event.id, "Bob");
    await seedEventPlayer(event.id, "Ghost Gary", (await seedUser("ghost-duplicate", "Ghost Gary")).id);

    // Older occurrence Ana missed (snapshot names Bob only).
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 21 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: snapshot([["A", ["Bob"]], ["B", []]]),
        createdAt: new Date(base - 21 * DAY + HOUR),
      },
    });
    // The drifted match Ana played, forward re-timed exactly as a kickoff
    // edit leaves it: the Game moved a day later than its original history
    // (created before that history materialised), and the advance created
    // the next Game first, then materialised its outgoing duplicate history
    // at the Game's moved time — two played rows resolving to one Game.
    const game = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 13 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 1, scoreTwo: 0,
        createdAt: new Date(base - 15 * DAY),
      },
    });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: anaEp.id, order: 0, team: "A" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 14 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 1, scoreTwo: 0,
        teamsSnapshot: snapshot([["A", ["Ghost Gary"]], ["B", ["Bob"]]]),
        createdAt: new Date(base - 13 * DAY - 2 * HOUR),
      },
    });
    const nextGame = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 6 * DAY),
        createdAt: new Date(base - 13 * DAY - HOUR),
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 13 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 1, scoreTwo: 0,
        teamsSnapshot: null,
        createdAt: new Date(base - 12 * DAY),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: nextGame.id } });
    await prisma.playerRating.create({
      data: {
        eventId: event.id, userId: ana.id, name: "Ana", rating: 1200,
        gamesPlayed: 1, wins: 1, draws: 0, losses: 0,
      },
    });

    const result = await getAutoConfirmedUserIds(event.id);
    // Ana attended one real game, not the last two: the duplicate pair is
    // one occurrence, so her streak is 1 and she does not qualify at 2.
    expect(result.has(ana.id)).toBe(false);

    const attendanceRes = await getAttendance({
      params: { id: event.id },
      request: new Request(`http://localhost/api/events/${event.id}/attendance`),
    } as any);
    expect(attendanceRes.status).toBe(200);
    const attendance = await attendanceRes.json();
    expect(attendance.totalGames).toBe(2);
    expect(attendance.players.find((p: any) => p.name === "Ana")).toMatchObject({
      gamesPlayed: 1, totalGames: 2,
    });

    // The same one-occurrence rule holds where the form is counted: the
    // drifted win appears once, not once per duplicate history row.
    mockAuthenticateRequest.mockResolvedValue(null);
    mockGetSession.mockResolvedValue({ user: { id: ana.id, name: ana.name } } as any);
    const statsRes = await getMeStats({
      request: new Request("http://localhost/api/me/stats"),
      url: new URL("http://localhost/api/me/stats"),
    } as any);
    expect(statsRes.status).toBe(200);
    const stats = await statsRes.json();
    expect(stats.progress.form).toEqual(["W"]);
    expect(stats.events[0].attendance).toMatchObject({ gamesPlayed: 1, totalGames: 2 });
  });

  it("autoConfirm fallback takes the last threshold occurrences, not the first", async () => {
    const rita = await seedUser("rita-lastn", "Real Rita");
    const ghost = await seedUser("ghost-lastn", "Ghost Gary");
    const event = await seedAutoConfirmEvent("Last-N regulars");
    await seedEventPlayer(event.id, "Real Rita", rita.id);
    await seedEventPlayer(event.id, "Ghost Gary", ghost.id);

    // Threshold+1 occurrences: Rita attended O1+O2 only, Ghost O2+O3 only.
    const rounds: Array<[number, string[]]> = [
      [21, ["Real Rita"]],
      [14, ["Real Rita", "Ghost Gary"]],
      [7, ["Ghost Gary"]],
    ];
    for (const [daysAgo, sideA] of rounds) {
      await prisma.gameHistory.create({
        data: {
          eventId: event.id, dateTime: new Date(Date.now() - daysAgo * DAY), status: "played",
          teamOneName: "A", teamTwoName: "B",
          teamsSnapshot: snapshot([["A", sideA], ["B", ["Bob"]]]),
        },
      });
    }

    const result = await getAutoConfirmedUserIds(event.id);
    expect(result.has(ghost.id)).toBe(true);
    expect(result.has(rita.id)).toBe(false);
  });

  it("autoConfirm credits the linked exact spelling beside a case-variant guest", async () => {
    const sam = await seedUser("sam-exact", "Sam");
    const event = await seedAutoConfirmEvent("Exact-spelling regulars");
    await seedEventPlayer(event.id, "Sam", sam.id);
    await seedEventPlayer(event.id, "SAM");

    for (const daysAgo of [14, 7]) {
      await prisma.gameHistory.create({
        data: {
          eventId: event.id, dateTime: new Date(Date.now() - daysAgo * DAY), status: "played",
          teamOneName: "A", teamTwoName: "B",
          teamsSnapshot: snapshot([["A", ["Sam"]], ["B", ["Bob"]]]),
        },
      });
    }

    // The exact row names its own account even though the normalized name
    // is ambiguous over all rows — only the exact branch can credit Sam.
    const result = await getAutoConfirmedUserIds(event.id);
    expect(result.has(sam.id)).toBe(true);
  });

  it("/api/me/stats form follows the re-timed Game, not the frozen snapshot side", async () => {
    const { rita } = await seedRetimedDisagreeingOccurrence();
    mockAuthenticateRequest.mockResolvedValue(null);
    mockGetSession.mockResolvedValue({ user: { id: rita.id, name: rita.name } } as any);

    const res = await getMeStats({
      request: new Request("http://localhost/api/me/stats"),
      url: new URL("http://localhost/api/me/stats"),
    } as any);
    expect(res.status).toBe(200);
    const body = await res.json();

    // Durable side A won 3-1; the frozen snapshot puts Rita on losing side B,
    // so dropping the chooser gameId would serve the snapshot and yield ["L"].
    expect(body.progress.form).toEqual(["W"]);
  });

  it("MCP get_history serves the re-timed Game roster on the durable side", async () => {
    const { rita, event, driftHistoryId } = await seedRetimedDisagreeingOccurrence();
    const tool = TOOLS.find((t) => t.name === "convocados_get_history");
    expect(tool).toBeDefined();

    const result: any = await tool!.handler(
      { eventId: event.id },
      { userId: rita.id, scopes: ["read:history"], authMethod: "oauth", clientId: "c1" },
    );

    const entry = result.history.find((h: any) => h.id === driftHistoryId);
    expect(entry).toBeDefined();
    expect(entry.scoreOne).toBe(3);
    expect(entry.scoreTwo).toBe(1);
    const served = JSON.parse(entry.teamsSnapshot) as Array<{
      team: string;
      players: Array<{ name: string }>;
    }>;
    const servedNames = served.flatMap((t) => t.players.map((p) => p.name));
    expect(servedNames).toContain("Real Rita");
    expect(servedNames).not.toContain("Ghost Gary");
    expect(served[0].players.map((p) => p.name)).toEqual(["Real Rita"]);
  });

  it("MCP get_history serves null for an emptied Game roster, with scores unchanged", async () => {
    const { rita, event } = await seedEmptiedOccurrence();
    const tool = TOOLS.find((t) => t.name === "convocados_get_history");
    expect(tool).toBeDefined();

    const result: any = await tool!.handler(
      { eventId: event.id },
      { userId: rita.id, scopes: ["read:history"], authMethod: "oauth", clientId: "c1" },
    );

    expect(result.history).toHaveLength(1);
    expect(result.history[0].teamsSnapshot).toBeNull();
    expect(result.history[0].scoreOne).toBe(3);
    expect(result.history[0].scoreTwo).toBe(1);
  });
});
