import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { resetViewerNamesCache } from "~/lib/postgame.server";
vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn().mockResolvedValue(null),
  checkOwnership: vi.fn().mockResolvedValue({ isOwner: false, isAdmin: false }),
  checkEventAdmin: vi.fn().mockResolvedValue(false),
}));
import { getSession, checkOwnership } from "~/lib/auth.helpers.server";
import { GET as getPostGameStatus } from "~/pages/api/events/[id]/post-game-status";
import { GET as getHistoryList } from "~/pages/api/events/[id]/history/index";
import { PATCH as patchHistory } from "~/pages/api/events/[id]/history/[historyId]";
import { GET as getMvp } from "~/pages/api/events/[id]/history/[historyId]/mvp";
import { POST as castVote } from "~/pages/api/events/[id]/history/[historyId]/mvp-vote";
import { isSettledGameParticipant } from "~/lib/participants.server";

const mockGetSession = vi.mocked(getSession);
const mockCheckOwnership = vi.mocked(checkOwnership);
const kickoff = new Date(Date.now() - 3 * 3_600_000);
function ctx(params: Record<string, string>, method = "GET", body?: unknown) {
  const url = "http://localhost/api/test";
  return {
    request: new Request(url, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    params,
    url: new URL(url),
  } as any;
}
function signIn(user: { id: string; name: string }) {
  mockGetSession.mockResolvedValue({ user: { ...user, email: `${user.id}@test` } } as any);
  mockCheckOwnership.mockResolvedValue({ isOwner: false, isAdmin: false } as any);
}
async function seedDifferingGame() {
  const owner = await prisma.user.create({ data: { id: "owner", name: "Olga", email: "o@test" } });
  const anaUser = await prisma.user.create({ data: { id: "u-ana", name: "Ana", email: "a@test" } });
  const beaUser = await prisma.user.create({ data: { id: "u-bea", name: "Bea", email: "b@test" } });
  const event = await prisma.event.create({
    data: {
      title: "Recap", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
      dateTime: new Date(Date.now() + 5 * 86_400_000), durationMinutes: 30,
      teamOneName: "Foxes", teamTwoName: "Lions",
    },
  });
  // The frozen snapshot names other people, on other sides.
  const history = await prisma.gameHistory.create({
    data: {
      eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
      teamOneName: "Foxes", teamTwoName: "Lions",
      teamsSnapshot: JSON.stringify([
        { team: "Foxes", players: [{ name: "Ghost Gary", order: 0 }] },
        { team: "Lions", players: [{ name: "Phantom Pia", order: 0 }] },
      ]),
    },
  });
  const game = await prisma.game.create({
    data: {
      eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
      teamOneName: "Foxes", teamTwoName: "Lions",
    },
  });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });

  const [ana, bob, cara, dan, bea] = await Promise.all([
    prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
    prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
    prisma.eventPlayer.create({ data: { eventId: event.id, name: "Cara" } }),
    prisma.eventPlayer.create({ data: { eventId: event.id, name: "Dan" } }),
    prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bea", userId: beaUser.id } }),
  ]);
  const lineup: Array<[string, string | null, number, number | null]> = [
    [ana.id, "Foxes", 0, 0], [bob.id, "Foxes", 1, 1],
    [cara.id, "Lions", 2, 0], [dan.id, "Lions", 3, 1],
    [bea.id, null, 4, null], // on the roster, never drawn into a side
  ];
  for (const [eventPlayerId, team, order, slot] of lineup) {
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId, team, slot, order, status: "active" },
    });
  }
  return {
    eventId: event.id,
    historyId: history.id,
    ana: anaUser.id,
    bea: beaUser.id,
    bobEventPlayerId: bob.id,
    beaEventPlayerId: bea.id,
  };
}

/**
 * The drifted occurrence, exactly as `PUT /api/events/{id}/datetime` leaves it:
 * the organizer moved the kickoff later, so the live Game was re-timed *with*
 * the Event while its GameHistory stayed at the original dateTime. No Game is
 * left behind at the history's dateTime — the one Game moved with it.
 */
async function seedDriftedGame() {
  const moved = new Date(kickoff.getTime() + 3_600_000);
  const owner = await prisma.user.create({ data: { id: "owner-drift", name: "Olga", email: "od@test" } });
  const anaUser = await prisma.user.create({ data: { id: "u-ana-drift", name: "Ana", email: "ad@test" } });
  const event = await prisma.event.create({
    data: {
      title: "Drifted", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
      dateTime: moved, durationMinutes: 30,
      teamOneName: "Foxes", teamTwoName: "Lions",
    },
  });
  const history = await prisma.gameHistory.create({
    data: {
      eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
      teamOneName: "Foxes", teamTwoName: "Lions",
      teamsSnapshot: JSON.stringify([
        { team: "Foxes", players: [{ name: "Ghost Gary", order: 0 }] },
        { team: "Lions", players: [{ name: "Phantom Pia", order: 0 }] },
      ]),
    },
  });
  // The single Game the organizer moved: it is now at the Event's new time and
  // nothing sits at the history's original time.
  const live = await prisma.game.create({
    data: {
      eventId: event.id, dateTime: moved, status: "played", scoreOne: 1, scoreTwo: 0,
      teamOneName: "Foxes", teamTwoName: "Lions",
    },
  });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: live.id } });

  const [ana, bob, cara, dan] = await Promise.all([
    prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
    prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
    prisma.eventPlayer.create({ data: { eventId: event.id, name: "Cara" } }),
    prisma.eventPlayer.create({ data: { eventId: event.id, name: "Dan" } }),
  ]);
  const lineup: Array<[string, string, number, number]> = [
    [ana.id, "Foxes", 0, 0], [bob.id, "Foxes", 1, 1],
    [cara.id, "Lions", 2, 0], [dan.id, "Lions", 3, 1],
  ];
  for (const [eventPlayerId, team, order, slot] of lineup) {
    await prisma.gameParticipant.create({
      data: { gameId: live.id, eventPlayerId, team, slot, order, status: "active" },
    });
  }
  return { eventId: event.id, historyId: history.id, ana: anaUser.id, moved, liveGameId: live.id };
}

/**
 * The same drifted occurrence once the series has advanced: the re-timed Game
 * is now the played Game of `H`, while `currentGameId` and `Event.dateTime`
 * have moved on to the next occurrence's fresh Game. A player drawn only into
 * that next Game never played `H` (issue #658).
 */
async function seedAdvancedPastDrift() {
  const seed = await seedDriftedGame();
  const next = new Date(seed.moved.getTime() + 7 * 86_400_000);
  const nextGame = await prisma.game.create({
    data: {
      eventId: seed.eventId, dateTime: next, status: "upcoming",
      teamOneName: "Foxes", teamTwoName: "Lions",
    },
  });
  const eveUser = await prisma.user.create({ data: { id: "u-eve-next", name: "Eve", email: "e@test" } });
  const eve = await prisma.eventPlayer.create({
    data: { eventId: seed.eventId, name: "Eve", userId: eveUser.id },
  });
  await prisma.gameParticipant.create({
    data: { gameId: nextGame.id, eventPlayerId: eve.id, team: "Foxes", slot: 0, order: 0, status: "active" },
  });
  await prisma.event.update({
    where: { id: seed.eventId },
    data: { dateTime: next, currentGameId: nextGame.id },
  });
  return { ...seed, eve: eveUser.id, nextGameId: nextGame.id, next };
}

beforeEach(async () => {
  vi.clearAllMocks();
  mockGetSession.mockResolvedValue(null);
  resetViewerNamesCache();
  await resetRateLimitStore();
  await resetApiRateLimitStore();
  for (const m of [
    "mvpVote", "gamePayment", "gameParticipant", "game", "eventPlayer", "playerPayment",
    "eventCost", "gameHistory", "teamResult", "player", "event", "user",
  ] as const) {
    await (prisma[m] as any).deleteMany();
  }
});

describe("MVP ballot follows the drawn Game lineup", () => {
  it("lists only the drawn players and counts only the linked ones as voters", async () => {
    const seed = await seedDifferingGame();
    signIn({ id: seed.ana, name: "Ana" });

    const list = await (await getHistoryList(ctx({ id: seed.eventId }))).json();
    const entry = list.data.find((e: { id: string }) => e.id === seed.historyId);
    expect(entry.mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob", "Cara", "Dan"]);
    expect(entry.mvp.eligibleVoters).toBe(1);

    const mvp = await (await getMvp(ctx({ id: seed.eventId, historyId: seed.historyId }))).json();
    expect(mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob", "Cara", "Dan"]);
    expect(mvp.eligibleVoters).toBe(1);
  });

  it("lets a drawn player vote and refuses one who was never drawn", async () => {
    const seed = await seedDifferingGame();
    signIn({ id: seed.ana, name: "Ana" });
    expect((await castVote(ctx({ id: seed.eventId, historyId: seed.historyId }, "POST", { votedForName: "Cara" }))).status).toBe(200);

    signIn({ id: seed.bea, name: "Bea" });
    expect((await castVote(ctx({ id: seed.eventId, historyId: seed.historyId }, "POST", { votedForName: "Cara" }))).status).toBe(403);
  });

  it("applies the drawn-lineup rule to the votedForPlayerId path too", async () => {
    const seed = await seedDifferingGame();
    signIn({ id: seed.ana, name: "Ana" });

    // A drawn player is a valid target by EventPlayer id.
    expect((await castVote(ctx(
      { id: seed.eventId, historyId: seed.historyId },
      "POST",
      { votedForPlayerId: seed.bobEventPlayerId },
    ))).status).toBe(200);

    // Bea is on the roster but never drawn: the ballot excludes her, so the id
    // path must not store a vote for her either.
    expect((await castVote(ctx(
      { id: seed.eventId, historyId: seed.historyId },
      "POST",
      { votedForPlayerId: seed.beaEventPlayerId },
    ))).status).toBe(400);
  });
});
describe("post-game banner follows the drawn Game lineup", () => {
  it("reports the viewer's side and the drawn player count", async () => {
    const seed = await seedDifferingGame();
    signIn({ id: seed.ana, name: "Ana" });
    const status = await (await getPostGameStatus(ctx({ id: seed.eventId }))).json();
    expect(status.isPlayer).toBe(true);
    expect(status.viewerTeam).toBe(0);
    expect(status.lastGamePlayerCount).toBe(4);
  });

  it("does not place a viewer whose name exists only in the stale snapshot", async () => {
    const seed = await seedDifferingGame();
    signIn({ id: "u-ghost", name: "Ghost Gary" });
    const status = await (await getPostGameStatus(ctx({ id: seed.eventId }))).json();
    expect(status.viewerTeam).toBeNull();
    expect(status.isPlayer).toBe(false);
  });
});

describe("a rescheduled occurrence still reads who played from the settled Game", () => {
  // A kickoff-time edit re-times the current Game with the Event but leaves its
  // GameHistory at the old dateTime, so dateTime alone no longer pairs the
  // occurrence with its Game. Every reader must follow the occurrence to that
  // moved current Game, not fall through to the frozen snapshot.
  it("lists the drawn Game lineup on the ballot, not the stale Game's", async () => {
    const seed = await seedDriftedGame();
    signIn({ id: seed.ana, name: "Ana" });

    const mvp = await (await getMvp(ctx({ id: seed.eventId, historyId: seed.historyId }))).json();
    expect(mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob", "Cara", "Dan"]);

    const list = await (await getHistoryList(ctx({ id: seed.eventId }))).json();
    const entry = list.data.find((e: { id: string }) => e.id === seed.historyId);
    expect(entry.mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob", "Cara", "Dan"]);
  });

  it("accepts a vote for a player drawn into the settled Game", async () => {
    const seed = await seedDriftedGame();
    signIn({ id: seed.ana, name: "Ana" });
    expect((await castVote(ctx({ id: seed.eventId, historyId: seed.historyId }, "POST", { votedForName: "Bob" }))).status).toBe(200);
  });

  it("reports the banner's side and player count from the settled Game", async () => {
    const seed = await seedDriftedGame();
    signIn({ id: seed.ana, name: "Ana" });
    const status = await (await getPostGameStatus(ctx({ id: seed.eventId }))).json();
    expect(status.viewerTeam).toBe(0);
    expect(status.lastGamePlayerCount).toBe(4);
  });
});

describe("a history orphaned by a kickoff edit stays on its played Game after the series advances", () => {
  // Once the series rolls forward, currentGameId points at the next
  // occurrence's fresh Game. The drifted Game the edit re-timed is now history;
  // it, not the next Game, is the occurrence H's players played.
  it("never binds an orphaned history to the next occurrence's Game", async () => {
    const seed = await seedAdvancedPastDrift();
    const event = { id: seed.eventId, dateTime: seed.next, currentGameId: seed.nextGameId };
    const latestHistory = { id: seed.historyId, dateTime: kickoff, teamsSnapshot: null };

    // A player drawn only into the next occurrence's Game did not play H; a
    // player drawn into the drifted Game still did.
    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.eve, name: "Eve" }, event, latestHistory,
    })).toBe(false);
    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.ana, name: "Ana" }, event, latestHistory,
    })).toBe(true);

    // The ballot still lists the drifted Game's drawn lineup.
    const mvp = await (await getMvp(ctx({ id: seed.eventId, historyId: seed.historyId }))).json();
    expect(mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob", "Cara", "Dan"]);

    // The next occurrence's player neither votes on H nor edits it.
    signIn({ id: seed.eve, name: "Eve" });
    expect((await castVote(ctx({ id: seed.eventId, historyId: seed.historyId }, "POST", { votedForName: "Cara" }))).status).toBe(403);
    expect((await patchHistory(ctx({ id: seed.eventId, historyId: seed.historyId }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);

    // The player who played it may still edit it.
    signIn({ id: seed.ana, name: "Ana" });
    expect((await patchHistory(ctx({ id: seed.eventId, historyId: seed.historyId }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);

    // The history list offers the edit control to exactly the accounts the
    // PATCH accepts — never to the next occurrence's player.
    const anaList = await (await getHistoryList(ctx({ id: seed.eventId }))).json();
    expect(anaList.data.find((e: { id: string }) => e.id === seed.historyId).viewerCanEdit).toBe(true);

    signIn({ id: seed.eve, name: "Eve" });
    const eveList = await (await getHistoryList(ctx({ id: seed.eventId }))).json();
    expect(eveList.data.find((e: { id: string }) => e.id === seed.historyId).viewerCanEdit).toBe(false);
  });
});
