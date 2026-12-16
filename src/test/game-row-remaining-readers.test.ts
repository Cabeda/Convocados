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

vi.mock("~/lib/gameRoster.server", async () => {
  const actual = await vi.importActual<any>("~/lib/gameRoster.server");
  return {
    ...actual,
    servedTeamsSnapshots: vi.fn(actual.servedTeamsSnapshots),
    occurrenceRosterNamesMap: vi.fn(actual.occurrenceRosterNamesMap),
  };
});

vi.mock("~/lib/participants.server", async () => {
  const actual = await vi.importActual<any>("~/lib/participants.server");
  return {
    ...actual,
    settledGameIdsByOccurrence: vi.fn(actual.settledGameIdsByOccurrence),
  };
});

import { getSession } from "~/lib/auth.helpers.server";
import { authenticateRequest } from "~/lib/authenticate.server";
import { GET as getMeStats } from "~/pages/api/me/stats";
import { GET as getAttendance } from "~/pages/api/events/[id]/attendance";
import { getAutoConfirmedUserIds } from "~/lib/autoConfirm.server";
import { TOOLS } from "~/lib/mcp/tools";
import { occurrenceRosterNamesMap, servedTeamsSnapshots } from "~/lib/gameRoster.server";
import { settledGameIdsByOccurrence } from "~/lib/participants.server";

const mockGetSession = vi.mocked(getSession);
const mockAuthenticateRequest = vi.mocked(authenticateRequest);
const mockServedTeamsSnapshots = vi.mocked(servedTeamsSnapshots);
const mockOccurrenceRosterNamesMap = vi.mocked(occurrenceRosterNamesMap);
const mockSettledGameIdsByOccurrence = vi.mocked(settledGameIdsByOccurrence);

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
  return { rita, ...(await seedRetimedDisagreeingOccurrenceFor(rita, "")) };
}

async function seedRetimedDisagreeingOccurrenceFor(
  rita: Awaited<ReturnType<typeof seedUser>>,
  suffix: string,
) {
  const base = Date.now();
  const event = await prisma.event.create({
    data: {
      title: "Re-timed readers", location: "Pitch",
      dateTime: new Date(base + 7 * DAY), maxPlayers: 10, ownerId: rita.id,
    },
  });
  const ritaEp = await seedEventPlayer(event.id, "Real Rita", rita.id);
  const bobEp = await seedEventPlayer(event.id, "Bob");
  await seedEventPlayer(event.id, "Ghost Gary", (await seedUser(`ghost-retimed-readers${suffix}`, "Ghost Gary")).id);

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
  return { event, driftHistoryId: driftHistory.id };
}

/**
 * The mirror of `seedAdvancedPastBackwardDrift` in
 * `celebration-readers-game-rows.test.ts`, with differing scores: a null
 * advance duplicate at T (stale 0-1) comes first by dateTime, the
 * snapshot-carrying original at T+1d (corrected 3-1) second, and both
 * resolve through the chooser to the one played Game (at T+1d, created
 * before both histories; the successor Game at T+7d was created before the
 * snapshot history materialised, which is what makes that history an
 * advance duplicate for the forward branch and lets the null row at T
 * resolve the same Game forward). Collapsing onto the snapshot sibling is
 * what makes the corrected score/date win.
 */
async function seedBackwardDuplicatePair(
  opts: { duplicateSnapshot?: boolean } = {},
) {
  const duplicateSnapshot = opts.duplicateSnapshot ?? false;
  const ana = await seedUser("ana-backward-duplicate", "Ana");
  const base = Date.now();
  const t = new Date(base - 14 * DAY);
  const snapAt = new Date(base - 13 * DAY);
  const nextAt = new Date(base - 7 * DAY);
  const event = await prisma.event.create({
    data: {
      title: "Backward duplicate readers", location: "Pitch",
      dateTime: nextAt, maxPlayers: 10, ownerId: ana.id,
    },
  });
  const anaEp = await seedEventPlayer(event.id, "Ana", ana.id);
  const bobEp = await seedEventPlayer(event.id, "Bob");
  const game = await prisma.game.create({
    data: {
      eventId: event.id, dateTime: snapAt, status: "played",
      teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
      createdAt: new Date(base - 16 * DAY),
    },
  });
  await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: anaEp.id, order: 0, team: "A" } });
  await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
  const nextGame = await prisma.game.create({
    data: {
      eventId: event.id, dateTime: nextAt, status: "upcoming",
      teamOneName: "A", teamTwoName: "B",
      createdAt: new Date(base - 15 * DAY),
    },
  });
  await prisma.gameHistory.create({
    data: {
      eventId: event.id, dateTime: t, status: "played",
      teamOneName: "A", teamTwoName: "B", scoreOne: 0, scoreTwo: 1,
      // The production advance duplicate carries a teamResults snapshot;
      // the null shape is the pre-existing seed's.
      teamsSnapshot: duplicateSnapshot ? snapshot([["A", ["Ana"]], ["B", ["Bob"]]]) : null,
      createdAt: new Date(base - 11 * DAY),
    },
  });
  await prisma.gameHistory.create({
    data: {
      eventId: event.id, dateTime: snapAt, status: "played",
      teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
      teamsSnapshot: snapshot([["A", ["Ana"]], ["B", ["Bob"]]]),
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
  return { ana, event, snapAt, dupAt: t };
}

/**
 * The forward mirror of `seedBackwardDuplicatePair`, with differing scores:
 * the snapshot-carrying original at T (corrected 3-1) comes first by
 * dateTime, the null advance duplicate at T+1d (stale 0-1) second, and both
 * resolve through the chooser to the one played Game (forward re-timed
 * exactly as in the forward duplicate test below). Preferring the snapshot
 * sibling — not keep-last — is what makes the corrected score/date win.
 */
async function seedForwardDuplicatePair(
  opts: { duplicateSnapshot?: boolean } = {},
) {
  const duplicateSnapshot = opts.duplicateSnapshot ?? false;
  const ana = await seedUser("ana-forward-duplicate", "Ana");
  const base = Date.now();
  const snapAt = new Date(base - 14 * DAY);
  const nullAt = new Date(base - 13 * DAY);
  const nextAt = new Date(base - 6 * DAY);
  const event = await prisma.event.create({
    data: {
      title: "Forward duplicate readers", location: "Pitch",
      dateTime: nextAt, maxPlayers: 10, ownerId: ana.id,
    },
  });
  const anaEp = await seedEventPlayer(event.id, "Ana", ana.id);
  const bobEp = await seedEventPlayer(event.id, "Bob");
  await seedEventPlayer(event.id, "Ghost Gary", (await seedUser("ghost-forward-duplicate", "Ghost Gary")).id);
  await prisma.gameHistory.create({
    data: {
      eventId: event.id, dateTime: new Date(base - 21 * DAY), status: "played",
      teamOneName: "A", teamTwoName: "B",
      teamsSnapshot: snapshot([["A", ["Bob"]], ["B", []]]),
      createdAt: new Date(base - 21 * DAY + HOUR),
    },
  });
  const game = await prisma.game.create({
    data: {
      eventId: event.id, dateTime: nullAt, status: "played",
      teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
      createdAt: new Date(base - 15 * DAY),
    },
  });
  await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: anaEp.id, order: 0, team: "A" } });
  await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
  await prisma.gameHistory.create({
    data: {
      eventId: event.id, dateTime: snapAt, status: "played",
      teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
      teamsSnapshot: snapshot([["A", ["Ghost Gary"]], ["B", ["Bob"]]]),
      createdAt: new Date(base - 13 * DAY - 2 * HOUR),
    },
  });
  const nextGame = await prisma.game.create({
    data: {
      eventId: event.id, dateTime: nextAt,
      createdAt: new Date(base - 13 * DAY - HOUR),
    },
  });
  await prisma.gameHistory.create({
    data: {
      eventId: event.id, dateTime: nullAt, status: "played",
      teamOneName: "A", teamTwoName: "B", scoreOne: 0, scoreTwo: 1,
      teamsSnapshot: duplicateSnapshot ? snapshot([["A", ["Ghost Gary"]], ["B", ["Bob"]]]) : null,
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
  return { ana, event, snapAt, dupAt: nullAt };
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

  it("/api/me/stats form counts a drawn Game whose frozen snapshot duplicates the viewer (#2334)", async () => {
    const rita = await seedUser("rita-dup-form", "Real Rita");
    const base = Date.now();
    const event = await prisma.event.create({
      data: { title: "Dup form", location: "Pitch", dateTime: new Date(base - 2 * DAY), maxPlayers: 10, ownerId: rita.id },
    });
    const ritaEp = await seedEventPlayer(event.id, "Real Rita", rita.id);
    const ritaGuestEp = await seedEventPlayer(event.id, "real rita");
    const bobEp = await seedEventPlayer(event.id, "Bob");
    // Older clean snapshot-only loss: Bob on A beats Rita on B 2-1.
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 14 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 2, scoreTwo: 1,
        teamsSnapshot: snapshot([["A", ["Bob"]], ["B", ["Real Rita"]]]),
      },
    });
    // Latest: a drawn Game with Rita on winning side A (beside a case-variant
    // guest of the same normalized name), while the frozen snapshot
    // duplicates Rita onto B as well. The strict snapshot parser rejects
    // both the frozen copy and the served string built from those
    // participants, so the form side must come from the structured Game
    // lineup — parsing the snapshot would drop the win and surface only "L".
    const latestAt = new Date(base - 2 * DAY);
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: latestAt, status: "played", teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1 },
    });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ritaEp.id, order: 0, team: "A" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ritaGuestEp.id, order: 1, team: "A" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: latestAt, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
        teamsSnapshot: snapshot([["A", ["Real Rita"]], ["B", ["Real Rita", "Bob"]]]),
      },
    });
    await prisma.playerRating.create({
      data: { eventId: event.id, userId: rita.id, name: "Real Rita", rating: 1200, gamesPlayed: 2, wins: 1, draws: 0, losses: 1 },
    });
    mockAuthenticateRequest.mockResolvedValue(null);
    mockGetSession.mockResolvedValue({ user: { id: rita.id, name: rita.name } } as any);

    const res = await getMeStats({
      request: new Request("http://localhost/api/me/stats"),
      url: new URL("http://localhost/api/me/stats"),
    } as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.progress.form).toEqual(["L", "W"]);
  });

  it("/api/me/stats form skips a duplicate-player snapshot with no Game to fall back to (#2334)", async () => {
    const rita = await seedUser("rita-dup-nogame", "Real Rita");
    const base = Date.now();
    const event = await prisma.event.create({
      data: { title: "Dup no-game form", location: "Pitch", dateTime: new Date(base - 2 * DAY), maxPlayers: 10, ownerId: rita.id },
    });
    await seedEventPlayer(event.id, "Real Rita", rita.id);
    await seedEventPlayer(event.id, "Bob");
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 14 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 2, scoreTwo: 1,
        teamsSnapshot: snapshot([["A", ["Bob"]], ["B", ["Real Rita"]]]),
      },
    });
    // Latest is snapshot-only and duplicates Rita on both sides: replay and
    // standings skip it, so the form must not credit its first-listed side.
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 2 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
        teamsSnapshot: snapshot([["A", ["Real Rita"]], ["B", ["Real Rita", "Bob"]]]),
      },
    });
    await prisma.playerRating.create({
      data: { eventId: event.id, userId: rita.id, name: "Real Rita", rating: 1200, gamesPlayed: 2, wins: 1, draws: 0, losses: 1 },
    });
    mockAuthenticateRequest.mockResolvedValue(null);
    mockGetSession.mockResolvedValue({ user: { id: rita.id, name: rita.name } } as any);

    const res = await getMeStats({
      request: new Request("http://localhost/api/me/stats"),
      url: new URL("http://localhost/api/me/stats"),
    } as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.progress.form).toEqual(["L"]);
  });

  it("/api/me/stats form skips an undrawn Game whose frozen snapshot duplicates the viewer (#2334)", async () => {
    const rita = await seedUser("rita-dup-undrawn", "Real Rita");
    const base = Date.now();
    const event = await prisma.event.create({
      data: { title: "Dup undrawn form", location: "Pitch", dateTime: new Date(base - 2 * DAY), maxPlayers: 10, ownerId: rita.id },
    });
    const ritaEp = await seedEventPlayer(event.id, "Real Rita", rita.id);
    const bobEp = await seedEventPlayer(event.id, "Bob");
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 14 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 2, scoreTwo: 1,
        teamsSnapshot: snapshot([["A", ["Bob"]], ["B", ["Real Rita"]]]),
      },
    });
    // Latest Game exists but was never drawn (no team assignment), and its
    // frozen snapshot duplicates Rita: there is no Game side to borrow, so
    // — as in replay — the game earns no form letter.
    const latestAt = new Date(base - 2 * DAY);
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: latestAt, status: "played", teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1 },
    });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ritaEp.id, order: 0 } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0 } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: latestAt, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
        teamsSnapshot: snapshot([["A", ["Real Rita"]], ["B", ["Real Rita", "Bob"]]]),
      },
    });
    await prisma.playerRating.create({
      data: { eventId: event.id, userId: rita.id, name: "Real Rita", rating: 1200, gamesPlayed: 2, wins: 1, draws: 0, losses: 1 },
    });
    mockAuthenticateRequest.mockResolvedValue(null);
    mockGetSession.mockResolvedValue({ user: { id: rita.id, name: rita.name } } as any);

    const res = await getMeStats({
      request: new Request("http://localhost/api/me/stats"),
      url: new URL("http://localhost/api/me/stats"),
    } as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.progress.form).toEqual(["L"]);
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

  it("autoConfirm does not ignore a missed pre-Game occurrence once enough played Games exist", async () => {
    const rita = await seedUser("rita-mixed-window", "Real Rita");
    const ghost = await seedUser("ghost-mixed-window", "Ghost Gary");
    const event = await seedAutoConfirmEvent("Mixed-window regulars");
    const ritaEp = await seedEventPlayer(event.id, "Real Rita", rita.id);
    const ghostEp = await seedEventPlayer(event.id, "Ghost Gary", ghost.id);
    const bobEp = await seedEventPlayer(event.id, "Bob");

    // O1+O2 are played Games (with their histories); O3, the newest settled
    // occurrence, is pre-Game and names Ghost/Bob only. The last two settled
    // occurrences are therefore O2+O3: Rita missed O3 and must not qualify,
    // while Ghost attended both and must.
    const base = Date.now();
    const rounds: Array<{ daysAgo: number; players: Array<[unknown, string]> }> = [
      { daysAgo: 21, players: [[ritaEp, "A"], [bobEp, "B"]] },
      { daysAgo: 14, players: [[ritaEp, "A"], [ghostEp, "A"], [bobEp, "B"]] },
    ];
    for (const { daysAgo, players } of rounds) {
      const at = new Date(base - daysAgo * DAY);
      const game = await prisma.game.create({
        data: {
          eventId: event.id, dateTime: at, status: "played",
          teamOneName: "A", teamTwoName: "B",
          createdAt: new Date(at.getTime() - DAY),
        },
      });
      for (const [ep, team] of players) {
        await prisma.gameParticipant.create({
          data: { gameId: game.id, eventPlayerId: (ep as any).id, order: 0, team: team as string },
        });
      }
      await prisma.gameHistory.create({
        data: {
          eventId: event.id, dateTime: at, status: "played",
          teamOneName: "A", teamTwoName: "B",
          teamsSnapshot: snapshot([
            ["A", players.filter(([, team]) => team === "A").map(([ep]) => (ep as any).name)],
            ["B", players.filter(([, team]) => team === "B").map(([ep]) => (ep as any).name)],
          ]),
          createdAt: at,
        },
      });
    }
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 7 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: snapshot([["A", ["Ghost Gary"]], ["B", ["Bob"]]]),
        createdAt: new Date(base - 6 * DAY),
      },
    });

    const result = await getAutoConfirmedUserIds(event.id);
    expect(result.has(rita.id)).toBe(false);
    expect(result.has(ghost.id)).toBe(true);
  });

  it("autoConfirm credits a sole linked row for a case-variant snapshot spelling", async () => {
    const sam = await seedUser("sam-normalized", "Sam");
    const event = await seedAutoConfirmEvent("Normalized regulars");
    await seedEventPlayer(event.id, "Sam", sam.id);

    // The only EventPlayer row in the event is linked `Sam`; both pre-Game
    // snapshots name the lowercase spelling. Only the normalized-unique
    // branch can credit Sam — deleting it loses an earned auto-confirm.
    for (const daysAgo of [14, 7]) {
      await prisma.gameHistory.create({
        data: {
          eventId: event.id, dateTime: new Date(Date.now() - daysAgo * DAY), status: "played",
          teamOneName: "A", teamTwoName: "B",
          teamsSnapshot: snapshot([["A", ["sam"]], ["B", ["Bob"]]]),
        },
      });
    }

    const result = await getAutoConfirmedUserIds(event.id);
    expect(result.has(sam.id)).toBe(true);
  });

  it("a backward duplicate pair collapses onto the snapshot sibling in attendance and stats form", async () => {
    const { ana, event, snapAt } = await seedBackwardDuplicatePair();

    const attendanceRes = await getAttendance({
      params: { id: event.id },
      request: new Request(`http://localhost/api/events/${event.id}/attendance`),
    } as any);
    expect(attendanceRes.status).toBe(200);
    const attendance = await attendanceRes.json();
    // One occurrence, not two — and the snapshot sibling's date, so
    // keep-first in `playedGameOccurrences` would report the null row's
    // earlier date as Ana's lastPlayed.
    expect(attendance.totalGames).toBe(1);
    expect(attendance.players.find((p: any) => p.name === "Ana")).toMatchObject({
      gamesPlayed: 1,
      totalGames: 1,
      lastPlayed: snapAt.toISOString(),
    });

    mockAuthenticateRequest.mockResolvedValue(null);
    mockGetSession.mockResolvedValue({ user: { id: ana.id, name: ana.name } } as any);
    const statsRes = await getMeStats({
      request: new Request("http://localhost/api/me/stats"),
      url: new URL("http://localhost/api/me/stats"),
    } as any);
    expect(statsRes.status).toBe(200);
    const stats = await statsRes.json();
    // The snapshot sibling's corrected 3-1 win, not the null duplicate's
    // stale 0-1 — keep-first in the stats collapse would yield ["L"].
    expect(stats.progress.form).toEqual(["W"]);
    expect(stats.events[0].attendance).toMatchObject({ gamesPlayed: 1, totalGames: 1 });
  });

  it("a served-teams failure blanks only that event's form and leaves later events intact", async () => {
    const rita = await seedUser("rita-served-failure", "Real Rita");
    const first = await seedRetimedDisagreeingOccurrenceFor(rita, "-fail");
    const second = await seedRetimedDisagreeingOccurrenceFor(rita, "-ok");

    // The served-teams read rejects for the first event only; every other
    // read (chooser, ballot names) succeeds.
    const actualServed = mockServedTeamsSnapshots.getMockImplementation();
    mockServedTeamsSnapshots.mockImplementation(async (eventId: string, occurrences: any, db: any) => {
      if (eventId === first.event.id) throw new Error("served teams read failed");
      return actualServed!(eventId, occurrences, db);
    });
    try {
      mockAuthenticateRequest.mockResolvedValue(null);
      mockGetSession.mockResolvedValue({ user: { id: rita.id, name: rita.name } } as any);
      const res = await getMeStats({
        request: new Request("http://localhost/api/me/stats"),
        url: new URL("http://localhost/api/me/stats"),
      } as any);
      expect(res.status).toBe(200);
      const body = await res.json();

      // First event: attendance (ballot resolution) is unaffected by the
      // served failure, but its form letter blanks instead of resurrecting
      // the frozen losing side. Second event: form and attendance intact —
      // the failure did not abort the per-event loop.
      const byEvent = new Map<string, any>(body.events.map((e: any) => [e.eventId, e]));
      expect(byEvent.get(first.event.id).attendance).toMatchObject({ gamesPlayed: 1, totalGames: 2 });
      expect(byEvent.get(second.event.id).attendance).toMatchObject({ gamesPlayed: 1, totalGames: 2 });
      expect(body.progress.form).toEqual(["W"]);
    } finally {
      if (actualServed) mockServedTeamsSnapshots.mockImplementation(actualServed);
    }
  });

  it("autoConfirm excludes pending-only participants on unpaired played Games", async () => {
    const pete = await seedUser("pending-pete", "Pending Pete");
    const carol = await seedUser("carol-orphan-active", "Carol");
    const event = await seedAutoConfirmEvent("Pending orphan regulars");
    const peteEp = await seedEventPlayer(event.id, "Pending Pete", pete.id);
    const carolEp = await seedEventPlayer(event.id, "Carol", carol.id);
    const bobEp = await seedEventPlayer(event.id, "Bob");

    // Two played Games with no histories pair to them: both participants
    // resolve on the unpaired-Game path, where pending invite rows are
    // never roster math (the shared active-participants predicate) — the
    // same answer the history-paired seam gives for the same attendance.
    const base = Date.now();
    for (const daysAgo of [14, 7]) {
      const at = new Date(base - daysAgo * DAY);
      const game = await prisma.game.create({
        data: {
          eventId: event.id, dateTime: at, status: "played",
          teamOneName: "A", teamTwoName: "B",
          createdAt: new Date(at.getTime() - DAY),
        },
      });
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: peteEp.id, order: 0, team: "A", status: "pending" },
      });
      await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: carolEp.id, order: 1, team: "A" } });
      await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
    }

    const result = await getAutoConfirmedUserIds(event.id);
    expect(result.has(pete.id)).toBe(false);
    expect(result.has(carol.id)).toBe(true);
  });

  it("autoConfirm excludes archived participants on unpaired played Games", async () => {
    const dana = await seedUser("archived-dana", "Archived Dana");
    const carol = await seedUser("carol-orphan-active-archived", "Carol");
    const event = await seedAutoConfirmEvent("Archived orphan regulars");
    const danaEp = await seedEventPlayer(event.id, "Archived Dana", dana.id);
    const carolEp = await seedEventPlayer(event.id, "Carol", carol.id);
    const bobEp = await seedEventPlayer(event.id, "Bob");

    // Two unpaired played Games with no histories: an archived participant
    // (archived by leave/settlement) is not roster math on the unpaired-Game
    // path either — dropping archivedAt: null from the orphan query would
    // keep Dana's streak alive after she left, while active Carol qualifies.
    const base = Date.now();
    for (const daysAgo of [14, 7]) {
      const at = new Date(base - daysAgo * DAY);
      const game = await prisma.game.create({
        data: {
          eventId: event.id, dateTime: at, status: "played",
          teamOneName: "A", teamTwoName: "B",
          createdAt: new Date(at.getTime() - DAY),
        },
      });
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: danaEp.id, order: 0, team: "A", archivedAt: new Date() },
      });
      await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: carolEp.id, order: 1, team: "A" } });
      await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
    }

    const result = await getAutoConfirmedUserIds(event.id);
    expect(result.has(dana.id)).toBe(false);
    expect(result.has(carol.id)).toBe(true);
  });

  it("autoConfirm windows orphan Games and a newer pre-Game history by dateTime, not concat order", async () => {
    const rita = await seedUser("rita-orphan-order", "Real Rita");
    const ghost = await seedUser("ghost-orphan-order", "Ghost Gary");
    const event = await seedAutoConfirmEvent("Orphan-order regulars");
    const ritaEp = await seedEventPlayer(event.id, "Real Rita", rita.id);
    const ghostEp = await seedEventPlayer(event.id, "Ghost Gary", ghost.id);
    const bobEp = await seedEventPlayer(event.id, "Bob");

    // Rita+Ghost in orphan played Games at -21d/-14d (no histories); the
    // newest settled occurrence is a pre-Game history at -7d naming
    // Ghost/Bob only. The window is -14d orphan + -7d history: Rita missed
    // the newest, Ghost attended both. Deleting the dateTime sort windows
    // the two orphans instead and auto-confirms Rita.
    const base = Date.now();
    for (const daysAgo of [21, 14]) {
      const at = new Date(base - daysAgo * DAY);
      const game = await prisma.game.create({
        data: {
          eventId: event.id, dateTime: at, status: "played",
          teamOneName: "A", teamTwoName: "B",
          createdAt: new Date(at.getTime() - DAY),
        },
      });
      await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ritaEp.id, order: 0, team: "A" } });
      await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ghostEp.id, order: 1, team: "A" } });
      await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
    }
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 7 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: snapshot([["A", ["Ghost Gary"]], ["B", ["Bob"]]]),
        createdAt: new Date(base - 6 * DAY),
      },
    });

    const result = await getAutoConfirmedUserIds(event.id);
    expect(result.has(rita.id)).toBe(false);
    expect(result.has(ghost.id)).toBe(true);
  });

  it("autoConfirm windows an interleaved pre-Game history between orphan Games by dateTime", async () => {
    const rita = await seedUser("rita-interleaved-order", "Real Rita");
    const ghost = await seedUser("ghost-interleaved-order", "Ghost Gary");
    const event = await seedAutoConfirmEvent("Interleaved regulars");
    const ritaEp = await seedEventPlayer(event.id, "Real Rita", rita.id);
    const ghostEp = await seedEventPlayer(event.id, "Ghost Gary", ghost.id);
    const bobEp = await seedEventPlayer(event.id, "Bob");

    // Orphan Games at -28d/-21d/-7d (Rita+Ghost in all), with a pre-Game
    // history at -14d between them naming Ghost/Bob only. The last two
    // settled are -14d + -7d: Rita missed the middle one. Deleting the
    // dateTime sort windows -21d + -7d orphans instead and confirms Rita.
    // (Two older orphans keep the -14d history's backward chooser branch
    // at two unclaimed candidates, so it fails closed to its snapshot.)
    const base = Date.now();
    for (const daysAgo of [28, 21, 7]) {
      const at = new Date(base - daysAgo * DAY);
      const game = await prisma.game.create({
        data: {
          eventId: event.id, dateTime: at, status: "played",
          teamOneName: "A", teamTwoName: "B",
          createdAt: new Date(at.getTime() - DAY),
        },
      });
      await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ritaEp.id, order: 0, team: "A" } });
      await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ghostEp.id, order: 1, team: "A" } });
      await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
    }
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(base - 14 * DAY), status: "played",
        teamOneName: "A", teamTwoName: "B",
        teamsSnapshot: snapshot([["A", ["Ghost Gary"]], ["B", ["Bob"]]]),
        createdAt: new Date(base - 13 * DAY),
      },
    });

    const result = await getAutoConfirmedUserIds(event.id);
    expect(result.has(rita.id)).toBe(false);
    expect(result.has(ghost.id)).toBe(true);
  });

  it("a forward duplicate pair collapses onto the snapshot sibling in attendance and stats form", async () => {
    const { ana, event, snapAt } = await seedForwardDuplicatePair();

    const attendanceRes = await getAttendance({
      params: { id: event.id },
      request: new Request(`http://localhost/api/events/${event.id}/attendance`),
    } as any);
    expect(attendanceRes.status).toBe(200);
    const attendance = await attendanceRes.json();
    // One occurrence for the pair (plus the older Bob-only one) — and the
    // snapshot sibling's date, so keep-last in `playedGameOccurrences`
    // would report the null duplicate's later date as Ana's lastPlayed.
    expect(attendance.totalGames).toBe(2);
    expect(attendance.players.find((p: any) => p.name === "Ana")).toMatchObject({
      gamesPlayed: 1,
      totalGames: 2,
      lastPlayed: snapAt.toISOString(),
    });

    mockAuthenticateRequest.mockResolvedValue(null);
    mockGetSession.mockResolvedValue({ user: { id: ana.id, name: ana.name } } as any);
    const statsRes = await getMeStats({
      request: new Request("http://localhost/api/me/stats"),
      url: new URL("http://localhost/api/me/stats"),
    } as any);
    expect(statsRes.status).toBe(200);
    const stats = await statsRes.json();
    // The snapshot sibling's corrected 3-1 win, not the null duplicate's
    // stale 0-1 — keep-last in the stats collapse would yield ["L"].
    expect(stats.progress.form).toEqual(["W"]);
    expect(stats.events[0].attendance).toMatchObject({ gamesPlayed: 1, totalGames: 2 });
  });

  it("a forward both-snapshot duplicate pair keeps the first snapshot sibling in attendance and stats form", async () => {
    const { ana, event, snapAt } = await seedForwardDuplicatePair({ duplicateSnapshot: true });

    const attendanceRes = await getAttendance({
      params: { id: event.id },
      request: new Request(`http://localhost/api/events/${event.id}/attendance`),
    } as any);
    expect(attendanceRes.status).toBe(200);
    const attendance = await attendanceRes.json();
    // Production advance builds the outgoing duplicate's snapshot from
    // teamResults, so both siblings carry a snapshot. Keep-first (the
    // earliest by dateTime, mirroring `loadReplayGames`) keeps snapAt, not
    // the duplicate's later nullAt — prefer-last moves lastPlayed.
    expect(attendance.totalGames).toBe(2);
    expect(attendance.players.find((p: any) => p.name === "Ana")).toMatchObject({
      gamesPlayed: 1,
      totalGames: 2,
      lastPlayed: snapAt.toISOString(),
    });

    mockAuthenticateRequest.mockResolvedValue(null);
    mockGetSession.mockResolvedValue({ user: { id: ana.id, name: ana.name } } as any);
    const statsRes = await getMeStats({
      request: new Request("http://localhost/api/me/stats"),
      url: new URL("http://localhost/api/me/stats"),
    } as any);
    expect(statsRes.status).toBe(200);
    const stats = await statsRes.json();
    // The first sibling's 3-1 win, not the duplicate's stale 0-1 — a
    // prefer-last collapse in stats would yield ["L"].
    expect(stats.progress.form).toEqual(["W"]);
    expect(stats.events[0].attendance).toMatchObject({ gamesPlayed: 1, totalGames: 2 });
  });

  it("a backward both-snapshot duplicate pair keeps the first snapshot sibling in attendance and stats form", async () => {
    const { ana, event, dupAt } = await seedBackwardDuplicatePair({ duplicateSnapshot: true });

    const attendanceRes = await getAttendance({
      params: { id: event.id },
      request: new Request(`http://localhost/api/events/${event.id}/attendance`),
    } as any);
    expect(attendanceRes.status).toBe(200);
    const attendance = await attendanceRes.json();
    // Both siblings carry a snapshot; the earlier duplicate at T is the
    // first by dateTime, so keep-first keeps its date and prefer-last would
    // move lastPlayed from T to T+1d.
    expect(attendance.totalGames).toBe(1);
    expect(attendance.players.find((p: any) => p.name === "Ana")).toMatchObject({
      gamesPlayed: 1,
      totalGames: 1,
      lastPlayed: dupAt.toISOString(),
    });
    // The duplicate sibling precedes snapAt (T < snapAt), so keep-first
    // keeps the T row's stale 0-1 loss; its teamsSnapshot names Ana on A.

    mockAuthenticateRequest.mockResolvedValue(null);
    mockGetSession.mockResolvedValue({ user: { id: ana.id, name: ana.name } } as any);
    const statsRes = await getMeStats({
      request: new Request("http://localhost/api/me/stats"),
      url: new URL("http://localhost/api/me/stats"),
    } as any);
    expect(statsRes.status).toBe(200);
    const stats = await statsRes.json();
    // The first sibling's stale 0-1 loss (Ana on A), not the later
    // snapshot's corrected 3-1 — a prefer-last collapse would yield ["W"].
    expect(stats.progress.form).toEqual(["L"]);
    expect(stats.events[0].attendance).toMatchObject({ gamesPlayed: 1, totalGames: 1 });
  });

  it("a persistent roster-names failure blanks only that event in stats and leaves later events intact", async () => {
    const rita = await seedUser("rita-roster-failure", "Real Rita");
    const first = await seedRetimedDisagreeingOccurrenceFor(rita, "-roster-fail");
    const second = await seedRetimedDisagreeingOccurrenceFor(rita, "-roster-ok");

    // The ballot roster read rejects for the first event on every call:
    // the first-block read and any enrichment re-read alike.
    const actualRoster = mockOccurrenceRosterNamesMap.getMockImplementation();
    mockOccurrenceRosterNamesMap.mockImplementation(async (eventId: string, occurrences: any) => {
      if (eventId === first.event.id) throw new Error("roster names read failed");
      return actualRoster!(eventId, occurrences);
    });
    try {
      mockAuthenticateRequest.mockResolvedValue(null);
      mockGetSession.mockResolvedValue({ user: { id: rita.id, name: rita.name } } as any);
      const res = await getMeStats({
        request: new Request("http://localhost/api/me/stats"),
        url: new URL("http://localhost/api/me/stats"),
      } as any);
      expect(res.status).toBe(200);
      const body = await res.json();

      // First event blanked: no snapshot attendance credited and no frozen
      // form letter. Second event intact — the failure neither aborts the
      // response nor degrades later events.
      const byEvent = new Map<string, any>(body.events.map((e: any) => [e.eventId, e]));
      expect(byEvent.get(first.event.id).attendance).toBeNull();
      expect(byEvent.get(second.event.id).attendance).toMatchObject({ gamesPlayed: 1, totalGames: 2 });
      expect(body.progress.form).toEqual(["W"]);
    } finally {
      if (actualRoster) mockOccurrenceRosterNamesMap.mockImplementation(actualRoster);
    }
  });

  it("a chooser failure blanks only that event in stats instead of re-reading the snapshot fallback", async () => {
    const rita = await seedUser("rita-chooser-failure", "Real Rita");
    const first = await seedRetimedDisagreeingOccurrenceFor(rita, "-chooser-fail");
    const second = await seedRetimedDisagreeingOccurrenceFor(rita, "-chooser-ok");

    // Only the chooser rejects (for the first event); the roster read the
    // enrichment fallback would re-run via dateTime pairing still succeeds,
    // so without recording the failure the frozen snapshot names Rita as
    // attending the re-timed occurrence.
    const actualChooser = mockSettledGameIdsByOccurrence.getMockImplementation();
    mockSettledGameIdsByOccurrence.mockImplementation(async (occurrences: any) => {
      if (occurrences.some((o: any) => o.event.id === first.event.id)) {
        throw new Error("settled-game chooser failed");
      }
      return actualChooser!(occurrences);
    });
    try {
      mockAuthenticateRequest.mockResolvedValue(null);
      mockGetSession.mockResolvedValue({ user: { id: rita.id, name: rita.name } } as any);
      const res = await getMeStats({
        request: new Request("http://localhost/api/me/stats"),
        url: new URL("http://localhost/api/me/stats"),
      } as any);
      expect(res.status).toBe(200);
      const body = await res.json();

      const byEvent = new Map<string, any>(body.events.map((e: any) => [e.eventId, e]));
      expect(byEvent.get(first.event.id).attendance).toBeNull();
      expect(byEvent.get(second.event.id).attendance).toMatchObject({ gamesPlayed: 1, totalGames: 2 });
      expect(body.progress.form).toEqual(["W"]);
    } finally {
      if (actualChooser) mockSettledGameIdsByOccurrence.mockImplementation(actualChooser);
    }
  });

  it("an enrichment fallback failure blanks only that event in stats", async () => {
    const rita = await seedUser("rita-enrichment-failure", "Real Rita");
    const first = await seedRetimedDisagreeingOccurrenceFor(rita, "-enrich-fail");
    const second = await seedRetimedDisagreeingOccurrenceFor(rita, "-enrich-ok");

    // The first-block ballot read succeeds for the first event but returns
    // a partial map (one history missing — e.g. a history that appeared
    // after the ballot load), so enrichment takes its fallback re-read for
    // that event; that re-read (keyed by ISO dateTime, unlike the
    // history-id-keyed ballot read) rejects. The per-event guard must
    // blank only the first event instead of aborting the response.
    const actualRoster = mockOccurrenceRosterNamesMap.getMockImplementation();
    mockOccurrenceRosterNamesMap.mockImplementation(async (eventId: string, occurrences: any) => {
      if (eventId !== first.event.id) return actualRoster!(eventId, occurrences);
      if (occurrences[0]?.key?.includes("T")) throw new Error("enrichment roster read failed");
      const names = await actualRoster!(eventId, occurrences);
      names.delete([...names.keys()][0]);
      return names;
    });
    try {
      mockAuthenticateRequest.mockResolvedValue(null);
      mockGetSession.mockResolvedValue({ user: { id: rita.id, name: rita.name } } as any);
      const res = await getMeStats({
        request: new Request("http://localhost/api/me/stats"),
        url: new URL("http://localhost/api/me/stats"),
      } as any);
      expect(res.status).toBe(200);
      const body = await res.json();

      const byEvent = new Map<string, any>(body.events.map((e: any) => [e.eventId, e]));
      expect(byEvent.get(first.event.id).attendance).toBeNull();
      expect(byEvent.get(second.event.id).attendance).toMatchObject({ gamesPlayed: 1, totalGames: 2 });
      expect(body.progress.form).toEqual(["W"]);
    } finally {
      if (actualRoster) mockOccurrenceRosterNamesMap.mockImplementation(actualRoster);
    }
  });

  it("a failed initial histories load in stats blanks attendance and form instead of resurrecting the frozen snapshot", async () => {
    const { rita, event } = await seedRetimedDisagreeingOccurrence();

    mockAuthenticateRequest.mockResolvedValue(null);
    mockGetSession.mockResolvedValue({ user: { id: rita.id, name: rita.name } } as any);

    // The first `gameHistory.findMany` inside GET — the initial
    // histories/events load that feeds the ballot/served maps — rejects
    // once, while every later read in the same request succeeds. The
    // rows are loaded again below for attendance, so the failure must be
    // recorded and blanked there: no snapshot-credited attendance and no
    // frozen `L` (the snapshot puts Rita on losing side B) in the form.
    const findManySpy = vi.spyOn(prisma.gameHistory, "findMany");
    findManySpy.mockRejectedValueOnce(new Error("initial histories load failed"));
    try {
      const res = await getMeStats({
        request: new Request("http://localhost/api/me/stats"),
        url: new URL("http://localhost/api/me/stats"),
      } as any);
      expect(res.status).toBe(200);
      const body = await res.json();
      const failedEvent = body.events.find((e: any) => e.eventId === event.id);
      expect(failedEvent.attendance).toBeNull();
      expect(body.progress.form).toEqual([]);
    } finally {
      findManySpy.mockRestore();
    }

    // A successful load still serves the durable side: Rita on winning
    // side A, so the form is `W` and attendance is credited from the Game
    // roster, not the frozen snapshot.
    const res = await getMeStats({
      request: new Request("http://localhost/api/me/stats"),
      url: new URL("http://localhost/api/me/stats"),
    } as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.events[0].attendance).toMatchObject({ gamesPlayed: 1, totalGames: 2 });
    expect(body.progress.form).toEqual(["W"]);
  });

  it("autoConfirm stays empty below the streak threshold, at one and at two settled entries", async () => {
    const carol = await seedUser("carol-under-threshold", "Carol");
    const event = await seedAutoConfirmEvent("Under-threshold regulars");
    await prisma.event.update({ where: { id: event.id }, data: { autoConfirmThreshold: 3 } });
    const carolEp = await seedEventPlayer(event.id, "Carol", carol.id);

    // One attended orphan Game at threshold 3: the streak-length guard is
    // the only barrier between this and a vacuously-intersected single
    // entry auto-confirming Carol.
    const base = Date.now();
    const seedOrphan = async (daysAgo: number) => {
      const at = new Date(base - daysAgo * DAY);
      const game = await prisma.game.create({
        data: {
          eventId: event.id, dateTime: at, status: "played",
          teamOneName: "A", teamTwoName: "B",
          createdAt: new Date(at.getTime() - DAY),
        },
      });
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: carolEp.id, order: 0, team: "A" },
      });
    };
    await seedOrphan(14);
    expect((await getAutoConfirmedUserIds(event.id)).has(carol.id)).toBe(false);

    await seedOrphan(7);
    expect((await getAutoConfirmedUserIds(event.id)).has(carol.id)).toBe(false);
  });

  it("autoConfirm does not double-count a fail-closed at-time Game as its own occurrence", async () => {
    const rita = await seedUser("rita-failclosed-at-time", "Real Rita");
    const ghost = await seedUser("ghost-failclosed-at-time", "Ghost Gary");
    const event = await seedAutoConfirmEvent("Fail-closed at-time regulars");
    const ritaEp = await seedEventPlayer(event.id, "Real Rita", rita.id);
    const ghostEp = await seedEventPlayer(event.id, "Ghost Gary", ghost.id);
    const bobEp = await seedEventPlayer(event.id, "Bob");

    const base = Date.now();
    // H1 at -14d, paired to its Game (created before the history) with Rita.
    const h1At = new Date(base - 14 * DAY);
    const g1 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: h1At, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
        createdAt: new Date(h1At.getTime() - DAY),
      },
    });
    await prisma.gameParticipant.create({ data: { gameId: g1.id, eventPlayerId: ritaEp.id, order: 0, team: "A" } });
    await prisma.gameParticipant.create({ data: { gameId: g1.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: h1At, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
        teamsSnapshot: snapshot([["A", ["Real Rita"]], ["B", ["Bob"]]]),
        createdAt: h1At,
      },
    });

    // H2 at -7d names Ghost only (1-0). Its at-time Game G2 (Ghost only,
    // created after H2 with differing scores) fails closed in the chooser,
    // so H2 stands on its snapshot and G2 is the same match viewed
    // unpaired — counting it would make the last-two window H2+G2, both
    // Ghost, and auto-confirm Ghost despite missing H1.
    const h2At = new Date(base - 7 * DAY);
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: h2At, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 1, scoreTwo: 0,
        teamsSnapshot: snapshot([["A", ["Ghost Gary"]], ["B", []]]),
        createdAt: h2At,
      },
    });
    const g2 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: h2At, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 2, scoreTwo: 0,
        createdAt: new Date(h2At.getTime() + DAY),
      },
    });
    await prisma.gameParticipant.create({ data: { gameId: g2.id, eventPlayerId: ghostEp.id, order: 0, team: "A" } });

    const result = await getAutoConfirmedUserIds(event.id);
    expect(result.has(ghost.id)).toBe(false);
    expect(result.has(rita.id)).toBe(false);
  });

  it("MCP get_history serves scores with a null lineup when the chooser read fails", async () => {
    const { rita, event } = await seedDisagreeingOccurrence();
    const tool = TOOLS.find((t) => t.name === "convocados_get_history");
    expect(tool).toBeDefined();

    const actualChooser = mockSettledGameIdsByOccurrence.getMockImplementation();
    mockSettledGameIdsByOccurrence.mockImplementation(async () => {
      throw new Error("settled-game chooser failed");
    });
    try {
      const result: any = await tool!.handler(
        { eventId: event.id },
        { userId: rita.id, scopes: ["read:history"], authMethod: "oauth", clientId: "c1" },
      );

      expect(result.history).toHaveLength(1);
      expect(result.history[0].teamsSnapshot).toBeNull();
      expect(result.history[0].scoreOne).toBe(3);
      expect(result.history[0].scoreTwo).toBe(1);
    } finally {
      if (actualChooser) mockSettledGameIdsByOccurrence.mockImplementation(actualChooser);
    }
  });

  it("a partial stats ballot blanks only that event instead of resurrecting the frozen snapshot through the enrichment fallback", async () => {
    const rita = await seedUser("rita-partial-ballot", "Real Rita");
    const first = await seedRetimedDisagreeingOccurrenceFor(rita, "-partial-fail");
    const second = await seedRetimedDisagreeingOccurrenceFor(rita, "-partial-ok");

    // The first event's ballot (and served) maps come back partial — the
    // drift row is missing, as when a history settled after the initial
    // load — while every later read, including the ISO-keyed enrichment
    // fallback re-read, succeeds via the real roster read. The fallback
    // must not resurrect the frozen snapshot names/side for the event.
    const actualRoster = mockOccurrenceRosterNamesMap.getMockImplementation();
    mockOccurrenceRosterNamesMap.mockImplementation(async (eventId: string, occurrences: any) => {
      if (eventId !== first.event.id) return actualRoster!(eventId, occurrences);
      if (occurrences[0]?.key?.includes("T")) return actualRoster!(eventId, occurrences);
      const names = await actualRoster!(eventId, occurrences);
      names.delete(first.driftHistoryId);
      return names;
    });
    const actualServed = mockServedTeamsSnapshots.getMockImplementation();
    mockServedTeamsSnapshots.mockImplementation(async (eventId: string, occurrences: any, db: any) => {
      if (eventId !== first.event.id) return actualServed!(eventId, occurrences, db);
      const served = await actualServed!(eventId, occurrences, db);
      served.delete(first.driftHistoryId);
      return served;
    });
    try {
      mockAuthenticateRequest.mockResolvedValue(null);
      mockGetSession.mockResolvedValue({ user: { id: rita.id, name: rita.name } } as any);
      const res = await getMeStats({
        request: new Request("http://localhost/api/me/stats"),
        url: new URL("http://localhost/api/me/stats"),
      } as any);
      expect(res.status).toBe(200);
      const body = await res.json();

      const byEvent = new Map<string, any>(body.events.map((e: any) => [e.eventId, e]));
      expect(byEvent.get(first.event.id).attendance).toBeNull();
      expect(byEvent.get(second.event.id).attendance).toMatchObject({ gamesPlayed: 1, totalGames: 2 });
      expect(body.progress.form).toEqual(["W"]);
    } finally {
      if (actualRoster) mockOccurrenceRosterNamesMap.mockImplementation(actualRoster);
      if (actualServed) mockServedTeamsSnapshots.mockImplementation(actualServed);
    }
  });

  it("a served teams row missing from the served map blanks only that form letter, never the frozen side", async () => {
    const rita = await seedUser("rita-served-partial", "Real Rita");
    const first = await seedRetimedDisagreeingOccurrenceFor(rita, "-served-partial-fail");
    const second = await seedRetimedDisagreeingOccurrenceFor(rita, "-served-partial-ok");

    // Ballot resolution succeeds for both events, but the first event's
    // drift row never lands in the served map. Its form letter must
    // blank (served null) instead of parsing the frozen snapshot, which
    // puts Rita on losing side B; attendance still comes from the ballot.
    const actualServed = mockServedTeamsSnapshots.getMockImplementation();
    mockServedTeamsSnapshots.mockImplementation(async (eventId: string, occurrences: any, db: any) => {
      if (eventId !== first.event.id) return actualServed!(eventId, occurrences, db);
      const served = await actualServed!(eventId, occurrences, db);
      served.delete(first.driftHistoryId);
      return served;
    });
    try {
      mockAuthenticateRequest.mockResolvedValue(null);
      mockGetSession.mockResolvedValue({ user: { id: rita.id, name: rita.name } } as any);
      const res = await getMeStats({
        request: new Request("http://localhost/api/me/stats"),
        url: new URL("http://localhost/api/me/stats"),
      } as any);
      expect(res.status).toBe(200);
      const body = await res.json();

      const byEvent = new Map<string, any>(body.events.map((e: any) => [e.eventId, e]));
      expect(byEvent.get(first.event.id).attendance).toMatchObject({ gamesPlayed: 1, totalGames: 2 });
      expect(byEvent.get(second.event.id).attendance).toMatchObject({ gamesPlayed: 1, totalGames: 2 });
      expect(body.progress.form).toEqual(["W"]);
    } finally {
      if (actualServed) mockServedTeamsSnapshots.mockImplementation(actualServed);
    }
  });

  it("autoConfirm does not credit either linked namesake for a neither-exact normalized snapshot spelling", async () => {
    const sam = await seedUser("sam-normalized-linked-a", "Sam");
    const samUpper = await seedUser("sam-normalized-linked-b", "SAM");
    const event = await seedAutoConfirmEvent("Ambiguous normalized regulars");
    await seedEventPlayer(event.id, "Sam", sam.id);
    await seedEventPlayer(event.id, "SAM", samUpper.id);

    // Both snapshot spellings name lowercase "sam" — neither exact row
    // name — and the normalized name matches two linked rows event-wide,
    // so it resolves to nobody. Relaxing the uniqueness check to >= 1
    // would credit whichever row the database returns first.
    for (const daysAgo of [14, 7]) {
      await prisma.gameHistory.create({
        data: {
          eventId: event.id, dateTime: new Date(Date.now() - daysAgo * DAY), status: "played",
          teamOneName: "A", teamTwoName: "B",
          teamsSnapshot: snapshot([["A", ["sam"]], ["B", ["Bob"]]]),
        },
      });
    }

    const result = await getAutoConfirmedUserIds(event.id);
    expect(result.has(sam.id)).toBe(false);
    expect(result.has(samUpper.id)).toBe(false);
    expect(result.size).toBe(0);
  });

  it("autoConfirm stays empty at a non-positive threshold", async () => {
    const carol = await seedUser("carol-nonpositive-threshold", "Carol");
    const event = await seedAutoConfirmEvent("Non-positive threshold regulars");
    await seedEventPlayer(event.id, "Carol", carol.id);
    for (const daysAgo of [14, 7]) {
      await prisma.gameHistory.create({
        data: {
          eventId: event.id, dateTime: new Date(Date.now() - daysAgo * DAY), status: "played",
          teamOneName: "A", teamTwoName: "B",
          teamsSnapshot: snapshot([["A", ["Carol"]], ["B", ["Bob"]]]),
        },
      });
    }

    // Threshold 0: without the positivity guard, slice(-0) windows the
    // whole history and Carol qualifies. A negative threshold windows
    // from the wrong end the same way.
    await prisma.event.update({ where: { id: event.id }, data: { autoConfirmThreshold: 0 } });
    expect((await getAutoConfirmedUserIds(event.id)).size).toBe(0);

    await prisma.event.update({ where: { id: event.id }, data: { autoConfirmThreshold: -1 } });
    expect((await getAutoConfirmedUserIds(event.id)).size).toBe(0);
  });

  it("MCP get_history serves a null lineup for a row absent from the served map, never the frozen snapshot", async () => {
    const { rita, event } = await seedDisagreeingOccurrence();
    const tool = TOOLS.find((t) => t.name === "convocados_get_history");
    expect(tool).toBeDefined();

    const actualServed = mockServedTeamsSnapshots.getMockImplementation();
    mockServedTeamsSnapshots.mockImplementation(async (eventId: string, occurrences: any, db: any) => {
      const served = await actualServed!(eventId, occurrences, db);
      for (const occurrence of occurrences) served.delete(occurrence.key);
      return served;
    });
    try {
      const result: any = await tool!.handler(
        { eventId: event.id },
        { userId: rita.id, scopes: ["read:history"], authMethod: "oauth", clientId: "c1" },
      );

      // Absence from the served map is a failure blank (as in stats), not
      // the frozen snapshot that names Ghost Gary.
      expect(result.history).toHaveLength(1);
      expect(result.history[0].teamsSnapshot).toBeNull();
      expect(result.history[0].scoreOne).toBe(3);
      expect(result.history[0].scoreTwo).toBe(1);
    } finally {
      if (actualServed) mockServedTeamsSnapshots.mockImplementation(actualServed);
    }
  });

  it("MCP get_history serves scores with a null lineup when the served-teams read fails", async () => {
    const { rita, event } = await seedDisagreeingOccurrence();
    const tool = TOOLS.find((t) => t.name === "convocados_get_history");
    expect(tool).toBeDefined();

    const actualServed = mockServedTeamsSnapshots.getMockImplementation();
    mockServedTeamsSnapshots.mockImplementation(async () => {
      throw new Error("served teams read failed");
    });
    try {
      const result: any = await tool!.handler(
        { eventId: event.id },
        { userId: rita.id, scopes: ["read:history"], authMethod: "oauth", clientId: "c1" },
      );

      // Scores survive the lineup failure; the lineup blanks to null rather
      // than resurrecting the frozen snapshot or losing the whole history.
      expect(result.history).toHaveLength(1);
      expect(result.history[0].teamsSnapshot).toBeNull();
      expect(result.history[0].scoreOne).toBe(3);
      expect(result.history[0].scoreTwo).toBe(1);
    } finally {
      if (actualServed) mockServedTeamsSnapshots.mockImplementation(actualServed);
    }
  });

  it("a fail-closed chooser null keeps the frozen snapshot in attendance, autoConfirm, stats and MCP when the excluded Game disagrees", async () => {
    const rita = await seedUser("rita-failclosed-disagree", "Real Rita");
    const ghost = await seedUser("ghost-failclosed-disagree", "Ghost Gary");
    const event = await seedAutoConfirmEvent("Fail-closed disagreeing regulars");
    const ritaEp = await seedEventPlayer(event.id, "Real Rita", rita.id);
    await seedEventPlayer(event.id, "Ghost Gary", ghost.id);
    const bobEp = await seedEventPlayer(event.id, "Bob");

    const base = Date.now();
    // H1 at -14d, paired to its Game (created before the history) with Rita.
    const h1At = new Date(base - 14 * DAY);
    const g1 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: h1At, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
        createdAt: new Date(h1At.getTime() - DAY),
      },
    });
    await prisma.gameParticipant.create({ data: { gameId: g1.id, eventPlayerId: ritaEp.id, order: 0, team: "A" } });
    await prisma.gameParticipant.create({ data: { gameId: g1.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: h1At, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
        teamsSnapshot: snapshot([["A", ["Real Rita"]], ["B", ["Bob"]]]),
        createdAt: h1At,
      },
    });

    // H2 at -7d: the frozen snapshot names Ghost/Bob (1-0), while its
    // at-time Game G2 — created after H2 with differing scores (2-0) —
    // rosters Rita/Bob. The chooser fails closed to the snapshot
    // (explicit gameId null), so no reader may resurrect G2 by dateTime.
    const h2At = new Date(base - 7 * DAY);
    const h2 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: h2At, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 1, scoreTwo: 0,
        teamsSnapshot: snapshot([["A", ["Ghost Gary"]], ["B", ["Bob"]]]),
        createdAt: h2At,
      },
    });
    const g2 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: h2At, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 2, scoreTwo: 0,
        createdAt: new Date(h2At.getTime() + DAY),
      },
    });
    await prisma.gameParticipant.create({ data: { gameId: g2.id, eventPlayerId: ritaEp.id, order: 0, team: "A" } });
    await prisma.gameParticipant.create({ data: { gameId: g2.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
    await prisma.playerRating.create({
      data: {
        eventId: event.id, userId: rita.id, name: "Real Rita", rating: 1200,
        gamesPlayed: 1, wins: 1, draws: 0, losses: 0,
      },
    });

    // gameOccurrences seam (autoConfirm + attendance): H1 Rita, H2 Ghost
    // from the snapshot — nobody attended both, and Rita's gamesPlayed
    // stays 1. Turning the explicit null into undefined would dateTime-
    // pair G2 and credit Rita with H2 as well.
    const result = await getAutoConfirmedUserIds(event.id);
    expect(result.has(rita.id)).toBe(false);
    expect(result.has(ghost.id)).toBe(false);

    const attendanceRes = await getAttendance({
      params: { id: event.id },
      request: new Request(`http://localhost/api/events/${event.id}/attendance`),
    } as any);
    expect(attendanceRes.status).toBe(200);
    const attendance = await attendanceRes.json();
    expect(attendance.players.find((p: any) => p.name === "Real Rita")).toMatchObject({
      gamesPlayed: 1, totalGames: 2,
    });
    expect(attendance.players.find((p: any) => p.name === "Ghost Gary")).toMatchObject({
      gamesPlayed: 1, totalGames: 2,
    });

    // Stats ballot: same snapshot answer, so Rita's attendance is 1 of 2.
    mockAuthenticateRequest.mockResolvedValue(null);
    mockGetSession.mockResolvedValue({ user: { id: rita.id, name: rita.name } } as any);
    const statsRes = await getMeStats({
      request: new Request("http://localhost/api/me/stats"),
      url: new URL("http://localhost/api/me/stats"),
    } as any);
    expect(statsRes.status).toBe(200);
    const stats = await statsRes.json();
    expect(stats.events[0].attendance).toMatchObject({ gamesPlayed: 1, totalGames: 2 });

    // MCP served lineup: the snapshot Ghost/Bob, never G2's Rita/Bob.
    const tool = TOOLS.find((t) => t.name === "convocados_get_history");
    const mcpResult: any = await tool!.handler(
      { eventId: event.id },
      { userId: rita.id, scopes: ["read:history"], authMethod: "oauth", clientId: "c1" },
    );
    const entry = mcpResult.history.find((h: any) => h.id === h2.id);
    const servedNames = (JSON.parse(entry.teamsSnapshot) as Array<{ players: Array<{ name: string }> }>)
      .flatMap((t) => t.players.map((p) => p.name));
    expect(servedNames).toContain("Ghost Gary");
    expect(servedNames).not.toContain("Real Rita");
  });

  it("a fail-closed chooser null keeps the frozen side in the stats form when the excluded Game disagrees on sides", async () => {
    const rita = await seedUser("rita-failclosed-served", "Real Rita");
    const ghost = await seedUser("ghost-failclosed-served", "Ghost Gary");
    const base = Date.now();
    const at = new Date(base - 7 * DAY);
    const event = await prisma.event.create({
      data: {
        title: "Fail-closed served regulars", location: "Pitch",
        dateTime: new Date(base + 7 * DAY), maxPlayers: 10, ownerId: rita.id,
      },
    });
    const ritaEp = await seedEventPlayer(event.id, "Real Rita", rita.id);
    const bobEp = await seedEventPlayer(event.id, "Bob");
    await seedEventPlayer(event.id, "Ghost Gary", ghost.id);

    // One fail-closed occurrence: the snapshot puts Rita on losing side B
    // (Ghost on A, 3-1), while the excluded at-time Game — created after
    // the history with differing scores — rosters Rita on winning side A.
    // The served teams must stay the snapshot, so the form is L; turning
    // the served call's explicit null into undefined would serve W.
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: at, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 3, scoreTwo: 1,
        teamsSnapshot: snapshot([["A", ["Ghost Gary"]], ["B", ["Real Rita"]]]),
        createdAt: at,
      },
    });
    const game = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: at, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 2, scoreTwo: 0,
        createdAt: new Date(at.getTime() + DAY),
      },
    });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ritaEp.id, order: 0, team: "A" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "B" } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.playerRating.create({
      data: {
        eventId: event.id, userId: rita.id, name: "Real Rita", rating: 1200,
        gamesPlayed: 1, wins: 1, draws: 0, losses: 0,
      },
    });

    mockAuthenticateRequest.mockResolvedValue(null);
    mockGetSession.mockResolvedValue({ user: { id: rita.id, name: rita.name } } as any);
    const res = await getMeStats({
      request: new Request("http://localhost/api/me/stats"),
      url: new URL("http://localhost/api/me/stats"),
    } as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.events[0].attendance).toMatchObject({ gamesPlayed: 1, totalGames: 1 });
    expect(body.progress.form).toEqual(["L"]);
  });
});
