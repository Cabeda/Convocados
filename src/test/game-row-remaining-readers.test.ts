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
});
