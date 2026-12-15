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
import { GET as getMeStats } from "~/pages/api/me/stats";
import { isSettledGameParticipant, settledGameEditorsByOccurrence, settledGameEligibleVotersByOccurrence, settledGamePlayer } from "~/lib/participants.server";
import { mergePlayerIdentity } from "~/lib/mergePlayer.server";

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
      createdAt: new Date(history.createdAt.getTime() - 86_400_000),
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
async function seedDriftedGame(movedOffsetMs = 3_600_000) {
  const moved = new Date(kickoff.getTime() + movedOffsetMs);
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
  // nothing sits at the history's original time. Production order: the Game
  // was created when the occurrence became current, before its played
  // history materialised at settlement.
  const live = await prisma.game.create({
    data: {
      eventId: event.id, dateTime: moved, status: "played", scoreOne: 1, scoreTwo: 0,
      teamOneName: "Foxes", teamTwoName: "Lions",
      createdAt: new Date(history.createdAt.getTime() - 86_400_000),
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
  // The real advance materialises its outgoing snapshot at the (moved)
  // event time when the series advances — a history LATER than H. Mirror
  // that here; its snapshot is blank in this seed, and the production
  // lineup-carrying shape has its own regression below.
  const played = await prisma.gameHistory.findUniqueOrThrow({ where: { id: seed.historyId } });
  const advanceSnapshot = await prisma.gameHistory.create({
    data: {
      eventId: seed.eventId, dateTime: seed.moved, status: "played", scoreOne: 1, scoreTwo: 0,
      teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      createdAt: new Date(played.createdAt.getTime() + 60_000),
    },
  });
  await prisma.event.update({
    where: { id: seed.eventId },
    data: { dateTime: next, currentGameId: nextGame.id },
  });
  return { ...seed, eve: eveUser.id, nextGameId: nextGame.id, next, advanceSnapshotId: advanceSnapshot.id };
}

/**
 * The mirror drift: the kickoff edit moved the occurrence *earlier*, so the
 * re-timed Game sits before its GameHistory's dateTime. Once the series
 * advances, `currentGameId` is the next occurrence's fresh Game — falling
 * back to it would hand the next occurrence's roster this occurrence's seats.
 * The advance also materialises its outgoing snapshot history at the
 * re-timed time, after the played history was saved.
 */
async function seedAdvancedPastBackwardDrift() {
  const seed = await seedDriftedGame(-3_600_000);
  const next = new Date(seed.moved.getTime() + 7 * 86_400_000);
  const nextGame = await prisma.game.create({
    data: {
      eventId: seed.eventId, dateTime: next, status: "upcoming",
      teamOneName: "Foxes", teamTwoName: "Lions",
    },
  });
  const eveUser = await prisma.user.create({ data: { id: "u-eve-back-next", name: "Eve", email: "eb@test" } });
  const eve = await prisma.eventPlayer.create({
    data: { eventId: seed.eventId, name: "Eve", userId: eveUser.id },
  });
  await prisma.gameParticipant.create({
    data: { gameId: nextGame.id, eventPlayerId: eve.id, team: "Foxes", slot: 0, order: 0, status: "active" },
  });
  const played = await prisma.gameHistory.findUniqueOrThrow({ where: { id: seed.historyId } });
  await prisma.gameHistory.create({
    data: {
      eventId: seed.eventId, dateTime: seed.moved, status: "played", scoreOne: 1, scoreTwo: 0,
      teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      createdAt: new Date(played.createdAt.getTime() + 60_000),
    },
  });
  await prisma.event.update({
    where: { id: seed.eventId },
    data: { dateTime: next, currentGameId: nextGame.id },
  });
  return { ...seed, eve: eveUser.id, nextGameId: nextGame.id, next };
}

/**
 * Backward drift in a series that already has a previous played occurrence:
 * dropping the previous-history cutoff would put two Games in the interval
 * (previous + re-timed) and null the chooser back to the snapshot bridge.
 */
async function seedBackwardDriftWithPrevious() {
  const seed = await seedAdvancedPastBackwardDrift();
  const prevAt = new Date(kickoff.getTime() - 7 * 86_400_000);
  const driftedHistory = await prisma.gameHistory.findUniqueOrThrow({ where: { id: seed.historyId } });
  const prevHistory = await prisma.gameHistory.create({
    data: {
      eventId: seed.eventId, dateTime: prevAt, status: "played", scoreOne: 0, scoreTwo: 0,
      teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      createdAt: new Date(driftedHistory.createdAt.getTime() - 7 * 86_400_000),
    },
  });
  const prevGame = await prisma.game.create({
    data: {
      eventId: seed.eventId, dateTime: prevAt, status: "played", scoreOne: 0, scoreTwo: 0,
      createdAt: new Date(prevHistory.createdAt.getTime() - 86_400_000),
      teamOneName: "Foxes", teamTwoName: "Lions",
    },
  });
  const prevUser = await prisma.user.create({ data: { id: "u-prev-drift", name: "Prev", email: "pd@test" } });
  const prevPlayer = await prisma.eventPlayer.create({
    data: { eventId: seed.eventId, name: "Prev", userId: prevUser.id },
  });
  await prisma.gameParticipant.create({
    data: { gameId: prevGame.id, eventPlayerId: prevPlayer.id, team: "Foxes", slot: 0, order: 0, status: "active" },
  });
  return { ...seed, prev: prevUser.id, prevHistoryId: prevHistory.id, prevGameId: prevGame.id };
}

/**
 * One-sided draw: only the Foxes side was ever assigned; Cara and Dan are on
 * the Game roster with no side. The ballot, the voter count, the banner and
 * the edit seat must all answer "who played" the same way for this Game.
 */
async function seedOneSidedGame() {
  const owner = await prisma.user.create({ data: { id: "owner-side", name: "Olga", email: "os@test" } });
  const anaUser = await prisma.user.create({ data: { id: "u-ana-side", name: "Ana", email: "as@test" } });
  const caraUser = await prisma.user.create({ data: { id: "u-cara-side", name: "Cara", email: "cs@test" } });
  const event = await prisma.event.create({
    data: {
      title: "One-sided", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
      dateTime: new Date(Date.now() + 5 * 86_400_000), durationMinutes: 30,
      teamOneName: "Foxes", teamTwoName: "Lions",
    },
  });
  const history = await prisma.gameHistory.create({
    data: {
      eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
      teamOneName: "Foxes", teamTwoName: "Lions",
      teamsSnapshot: JSON.stringify([
        { team: "Foxes", players: [{ name: "Ana", order: 0 }, { name: "Bob", order: 1 }] },
        { team: "Lions", players: [] },
      ]),
    },
  });
  const game = await prisma.game.create({
    data: {
      eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
      createdAt: new Date(history.createdAt.getTime() - 86_400_000),
      teamOneName: "Foxes", teamTwoName: "Lions",
    },
  });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
  const [ana, bob, cara, dan] = await Promise.all([
    prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
    prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
    prisma.eventPlayer.create({ data: { eventId: event.id, name: "Cara", userId: caraUser.id } }),
    prisma.eventPlayer.create({ data: { eventId: event.id, name: "Dan" } }),
  ]);
  const lineup: Array<[string, string | null, number, number | null]> = [
    [ana.id, "Foxes", 0, 0], [bob.id, "Foxes", 1, 1],
    [cara.id, null, 2, 2], [dan.id, null, 3, 3],
  ];
  for (const [eventPlayerId, team, order, slot] of lineup) {
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId, team, slot, order, status: "active" },
    });
  }
  return { eventId: event.id, historyId: history.id, ana: anaUser.id, cara: caraUser.id };
}

beforeEach(async () => {
  vi.clearAllMocks();
  mockGetSession.mockResolvedValue(null);
  resetViewerNamesCache();
  await resetRateLimitStore();
  await resetApiRateLimitStore();
  for (const m of [
    "mvpVote", "gamePayment", "gameParticipant", "game", "eventPlayer", "playerPayment",
    "eventCost", "gameHistory", "teamResult", "player", "playerRating", "event", "user",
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
describe("history eloUpdates follow the drawn Game lineup", () => {
  it("credits the Game lineup on the history list, not the frozen snapshot", async () => {
    const seed = await seedDifferingGame();
    signIn({ id: seed.ana, name: "Ana" });

    const list = await (await getHistoryList(ctx({ id: seed.eventId }))).json();
    const entry = list.data.find((e: { id: string }) => e.id === seed.historyId);
    const names = (entry.eloUpdates ?? []).map((u: { name: string }) => u.name);
    expect(names).toEqual(expect.arrayContaining(["Ana", "Bob", "Cara", "Dan"]));
    expect(names).not.toContain("Ghost Gary");
    expect(names).not.toContain("Phantom Pia");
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

    // The next occurrence's player neither votes on H nor edits it. (Vote
    // is 400, not 403: the advance snapshot is a newer played history, so
    // H's voting window has closed before the seat check matters.)
    signIn({ id: seed.eve, name: "Eve" });
    expect((await castVote(ctx({ id: seed.eventId, historyId: seed.historyId }, "POST", { votedForName: "Cara" }))).status).toBe(400);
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

describe("a history orphaned by a backward kickoff edit stays on its played Game after the series advances", () => {
  // Mirror of the forward case: the edit re-timed the Game to before its
  // history, the series then advanced (materialising its outgoing snapshot
  // at the re-timed time), and currentGameId now points at the next Game.
  it("never binds a backward-drifted history to the next occurrence's Game", async () => {
    const seed = await seedAdvancedPastBackwardDrift();
    const event = { id: seed.eventId, dateTime: seed.next, currentGameId: seed.nextGameId };
    const latestHistory = { id: seed.historyId, dateTime: kickoff, teamsSnapshot: null };

    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.eve, name: "Eve" }, event, latestHistory,
    })).toBe(false);
    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.ana, name: "Ana" }, event, latestHistory,
    })).toBe(true);

    const mvp = await (await getMvp(ctx({ id: seed.eventId, historyId: seed.historyId }))).json();
    expect(mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob", "Cara", "Dan"]);

    signIn({ id: seed.eve, name: "Eve" });
    expect((await castVote(ctx({ id: seed.eventId, historyId: seed.historyId }, "POST", { votedForName: "Cara" }))).status).toBe(403);
    expect((await patchHistory(ctx({ id: seed.eventId, historyId: seed.historyId }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);

    signIn({ id: seed.ana, name: "Ana" });
    expect((await castVote(ctx({ id: seed.eventId, historyId: seed.historyId }, "POST", { votedForName: "Bob" }))).status).toBe(200);
    expect((await patchHistory(ctx({ id: seed.eventId, historyId: seed.historyId }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);

    const anaList = await (await getHistoryList(ctx({ id: seed.eventId }))).json();
    expect(anaList.data.find((e: { id: string }) => e.id === seed.historyId).viewerCanEdit).toBe(true);

    signIn({ id: seed.eve, name: "Eve" });
    const eveList = await (await getHistoryList(ctx({ id: seed.eventId }))).json();
    expect(eveList.data.find((e: { id: string }) => e.id === seed.historyId).viewerCanEdit).toBe(false);
  });

  it("resolves the re-timed Game with a previous occurrence in the series", async () => {
    const seed = await seedBackwardDriftWithPrevious();
    const event = { id: seed.eventId, dateTime: seed.next, currentGameId: seed.nextGameId };
    const latestHistory = { id: seed.historyId, dateTime: kickoff, teamsSnapshot: null };

    // Drawn on the drifted occurrence: admitted.
    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.ana, name: "Ana" }, event, latestHistory,
    })).toBe(true);
    // Next occurrence's player and the previous occurrence's player: refused
    // on THIS occurrence (dropping the cutoff would null the chooser and
    // fall back to snapshot ghosts instead — ballot assertion below).
    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.eve, name: "Eve" }, event, latestHistory,
    })).toBe(false);
    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.prev, name: "Prev" }, event, latestHistory,
    })).toBe(false);

    const mvp = await (await getMvp(ctx({ id: seed.eventId, historyId: seed.historyId }))).json();
    expect(mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob", "Cara", "Dan"]);

    signIn({ id: seed.ana, name: "Ana" });
    expect((await castVote(ctx({ id: seed.eventId, historyId: seed.historyId }, "POST", { votedForName: "Bob" }))).status).toBe(200);
    expect((await patchHistory(ctx({ id: seed.eventId, historyId: seed.historyId }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);
    const anaList = await (await getHistoryList(ctx({ id: seed.eventId }))).json();
    expect(anaList.data.find((e: { id: string }) => e.id === seed.historyId).viewerCanEdit).toBe(true);

    signIn({ id: seed.prev, name: "Prev" });
    expect((await castVote(ctx({ id: seed.eventId, historyId: seed.historyId }, "POST", { votedForName: "Bob" }))).status).toBe(403);
    const prevList = await (await getHistoryList(ctx({ id: seed.eventId }))).json();
    expect(prevList.data.find((e: { id: string }) => e.id === seed.historyId).viewerCanEdit).toBe(false);
  });

  it("resolves the advance snapshot row itself to the moved Game", async () => {
    const seed = await seedAdvancedPastDrift();
    const event = { id: seed.eventId, dateTime: seed.next, currentGameId: seed.nextGameId };
    const snapshotHistory = { id: seed.advanceSnapshotId, dateTime: seed.moved, teamsSnapshot: null };
    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.ana, name: "Ana" }, event, latestHistory: snapshotHistory,
    })).toBe(true);
    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.eve, name: "Eve" }, event, latestHistory: snapshotHistory,
    })).toBe(false);
  });

  it("reads the re-timed Game before the series advances too", async () => {
    const seed = await seedDriftedGame(-3_600_000);
    signIn({ id: seed.ana, name: "Ana" });

    const mvp = await (await getMvp(ctx({ id: seed.eventId, historyId: seed.historyId }))).json();
    expect(mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob", "Cara", "Dan"]);
    expect((await castVote(ctx({ id: seed.eventId, historyId: seed.historyId }, "POST", { votedForName: "Bob" }))).status).toBe(200);
  });
});

describe("a case-variant duplicate name cannot take the drawn player's seat", () => {
  it("undrawn SAM is refused everywhere while drawn Sam passes every seat", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-case", name: "Olga", email: "oc@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam", name: "Sam A", email: "sa@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-sam-upper", name: "Sam B", email: "sb@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Case collision", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const sam = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } });
    const samUpper = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: sam.id, team: "Foxes", slot: 0, order: 0, status: "active" },
    });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: samUpper.id, team: null, slot: 1, order: 1, status: "active" },
    });
    const kim = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim" } });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: kim.id, team: "Lions", slot: 0, order: 0, status: "active" },
    });

    const occurrence = {
      key: history.id,
      event: { id: event.id, dateTime: kickoff, currentGameId: game.id },
      latestHistory: { id: history.id, dateTime: kickoff, teamsSnapshot: null },
    };
    expect(await isSettledGameParticipant({
      sessionUser: { id: samUser.id, name: "Sam A" }, event: occurrence.event, latestHistory: occurrence.latestHistory,
    })).toBe(true);
    expect(await isSettledGameParticipant({
      sessionUser: { id: samUpperUser.id, name: "Sam B" }, event: occurrence.event, latestHistory: occurrence.latestHistory,
    })).toBe(false);
    expect((await settledGameEditorsByOccurrence([occurrence], samUser.id)).get(history.id)).toBe(true);
    expect((await settledGameEditorsByOccurrence([occurrence], samUpperUser.id)).get(history.id)).toBe(false);
    // The voter count follows the same row-based seat: SAM is linked but
    // undrawn, so only Sam counts (Kim is unlinked).
    expect((await settledGameEligibleVotersByOccurrence([occurrence])).get(history.id)).toBe(1);

    signIn({ id: samUpperUser.id, name: "Sam B" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Kim" }))).status).toBe(403);
    expect((await patchHistory(ctx({ id: event.id, historyId: history.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);

    signIn({ id: samUser.id, name: "Sam A" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Kim" }))).status).toBe(200);
    expect((await patchHistory(ctx({ id: event.id, historyId: history.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);

    // By-ID path: SAM's row is undrawn, so a vote for SAM's id is refused
    // and stores nothing — the normalized-name guard alone would pass it
    // (and Sam voting for SAM is self-vote through the namesake).
    signIn({ id: samUser.id, name: "Sam A" });
    const before = await prisma.mvpVote.count({ where: { gameHistoryId: history.id } });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: samUpper.id }))).status).toBe(400);
    expect(await prisma.mvpVote.count({ where: { gameHistoryId: history.id } })).toBe(before);
    // By-ID vote for a drawn teammate still lands.
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: kim.id }))).status).toBe(200);
  });

  it("lists both case-variant drawn players on the ballot, keyed by their own ids", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-case2", name: "Olga", email: "oc2@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam2", name: "Sam A", email: "sa2@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-sam-upper2", name: "Sam B", email: "sb2@test" } });
    const kimUser = await prisma.user.create({ data: { id: "u-kim2", name: "Kim", email: "k2@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Both drawn", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const sam = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } });
    const samUpper = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    const kim = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } });
    for (const [ep, team, slot] of [[sam.id, "Foxes", 0], [samUpper.id, "Foxes", 1], [kim.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }

    const ballot = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    const names = ballot.participants.map((p: { name: string }) => p.name);
    expect(names).toContain("Sam");
    expect(names).toContain("SAM");
    expect(ballot.eligibleVoters).toBe(3);

    signIn({ id: kimUser.id, name: "Kim" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: samUpper.id }))).status).toBe(200);
    const after = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    expect(after.participants.find((p: { name: string }) => p.name === "SAM").voteCount).toBe(1);
    expect(after.participants.find((p: { name: string }) => p.name === "Sam").voteCount).toBe(0);

    // The batched history-list summary must tell the same story: two drawn
    // case variants, SAM's tally on SAM, not a lowercase-collapsed entry.
    const list = await (await getHistoryList(ctx({ id: event.id }))).json();
    const card = list.data.find((e: { id: string }) => e.id === history.id).mvp;
    const cardNames = card.participants.map((p: { name: string }) => p.name);
    expect(cardNames).toEqual(expect.arrayContaining(["Sam", "SAM"]));
    expect(card.participants.find((p: { name: string }) => p.name === "SAM").voteCount).toBe(1);
    expect(card.participants.find((p: { name: string }) => p.name === "Sam").voteCount).toBe(0);
    expect(card.participants.length).toBe(after.participants.length);
  });
});

describe("a legacy history never adopts a Game it did not play", () => {
  it("refuses the next occurrence's upcoming roster on a Game-less old history", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-legacy", name: "Olga", email: "ol@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-legacy", name: "Ana", email: "al@test" } });
    const eveUser = await prisma.user.create({ data: { id: "u-eve-legacy", name: "Eve", email: "el@test" } });
    const next = new Date(Date.now() + 5 * 86_400_000);
    const event = await prisma.event.create({
      data: {
        title: "Legacy then next", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
        dateTime: next, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    // H: played history with NO Game at its time; its frozen snapshot names Ana.
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Ana", order: 0 }] },
          { team: "Lions", players: [{ name: "Bob", order: 0 }] },
        ]),
      },
    });
    // The series advanced: currentGameId is the NEXT occurrence's upcoming Game,
    // with Eve drawn and durable rows.
    const nextGame = await prisma.game.create({
      data: { eventId: event.id, dateTime: next, status: "upcoming", teamOneName: "Foxes", teamTwoName: "Lions" },
    });
    const eve = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Eve", userId: eveUser.id } });
    await prisma.gameParticipant.create({
      data: { gameId: nextGame.id, eventPlayerId: eve.id, team: "Foxes", slot: 0, order: 0, status: "active" },
    });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: nextGame.id } });

    const occurrence = { id: event.id, dateTime: next, currentGameId: nextGame.id };
    const latestHistory = { id: history.id, dateTime: kickoff, teamsSnapshot: history.teamsSnapshot };
    expect(await isSettledGameParticipant({
      sessionUser: { id: eveUser.id, name: "Eve" }, event: occurrence, latestHistory,
    })).toBe(false);
    expect(await isSettledGameParticipant({
      sessionUser: { id: anaUser.id, name: "Ana" }, event: occurrence, latestHistory,
    })).toBe(true);
    const mvp = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    expect(mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob"]);
  });

  it("does not let a snapshot predecessor adopt a later occurrence's drifted Game", async () => {
    const seed = await seedAdvancedPastDrift();
    // A snapshot-only predecessor before the drifted occurrence.
    const predecessor = new Date(kickoff.getTime() - 7 * 86_400_000);
    const prevHistory = await prisma.gameHistory.create({
      data: {
        eventId: seed.eventId, dateTime: predecessor, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Lou", order: 0 }] },
          { team: "Lions", players: [{ name: "Max", order: 0 }] },
        ]),
      },
    });
    const louUser = await prisma.user.create({ data: { id: "u-lou", name: "Lou", email: "lou@test" } });
    await prisma.eventPlayer.create({ data: { eventId: seed.eventId, name: "Lou", userId: louUser.id } });

    const event = { id: seed.eventId, dateTime: seed.next, currentGameId: seed.nextGameId };
    // The drifted Game's player (Ana) must not own the predecessor's seat.
    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.ana, name: "Ana" }, event,
      latestHistory: { id: prevHistory.id, dateTime: predecessor, teamsSnapshot: prevHistory.teamsSnapshot },
    })).toBe(false);
    // The predecessor's snapshot player still reads through the bridge.
    expect(await isSettledGameParticipant({
      sessionUser: { id: louUser.id, name: "Lou" }, event,
      latestHistory: { id: prevHistory.id, dateTime: predecessor, teamsSnapshot: prevHistory.teamsSnapshot },
    })).toBe(true);
  });

  it("keeps an older occurrence's backward-re-timed Game after the series advances twice", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-bwd", name: "Olga", email: "ob@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-bwd", name: "Ana", email: "ab@test" } });
    const eveUser = await prisma.user.create({ data: { id: "u-eve-bwd", name: "Eve", email: "eb@test" } });
    const h1 = kickoff;                       // occurrence 1's history stays put
    const moved1 = new Date(h1.getTime() - 3_600_000);  // its Game re-timed earlier
    const next = new Date(h1.getTime() + 7 * 86_400_000);
    const event = await prisma.event.create({
      data: {
        title: "Backward then advanced", location: "Pitch", ownerId: owner.id, isRecurring: true,
        dateTime: next, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history1 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: h1, status: "played", scoreOne: 2, scoreTwo: 1,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Ana", order: 0 }] },
          { team: "Lions", players: [{ name: "Bob", order: 0 }] },
        ]),
      },
    });
    const game1 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: moved1, status: "played", scoreOne: 2, scoreTwo: 1, teamOneName: "Foxes", teamTwoName: "Lions",
        // Production order: created before the played history materialised.
        createdAt: new Date(history1.createdAt.getTime() - 86_400_000),
      },
    });
    const ana = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } });
    await prisma.gameParticipant.create({
      data: { gameId: game1.id, eventPlayerId: ana.id, team: "Foxes", slot: 0, order: 0, status: "active" },
    });
    // Occurrence 2 is played at its normal time and the series advances again.
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: next, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game2 = await prisma.game.create({
      data: { eventId: event.id, dateTime: next, status: "played", scoreOne: 0, scoreTwo: 0, teamOneName: "Foxes", teamTwoName: "Lions" },
    });
    const eve = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Eve", userId: eveUser.id } });
    await prisma.gameParticipant.create({
      data: { gameId: game2.id, eventPlayerId: eve.id, team: "Foxes", slot: 0, order: 0, status: "active" },
    });
    const game3 = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(next.getTime() + 7 * 86_400_000), status: "upcoming", teamOneName: "Foxes", teamTwoName: "Lions" },
    });
    await prisma.event.update({
      where: { id: event.id },
      data: { dateTime: game3.dateTime, currentGameId: game3.id },
    });

    const occurrence = { id: event.id, dateTime: event.dateTime, currentGameId: game3.id };
    const latestHistory = { id: history1.id, dateTime: h1, teamsSnapshot: history1.teamsSnapshot };
    // The occurrence's own re-timed Game is resolved before the later one.
    expect(await isSettledGameParticipant({
      sessionUser: { id: anaUser.id, name: "Ana" }, event: occurrence, latestHistory,
    })).toBe(true);
    expect(await isSettledGameParticipant({
      sessionUser: { id: eveUser.id, name: "Eve" }, event: occurrence, latestHistory,
    })).toBe(false);
    // The ballot lists the older occurrence's played roster.
    const mvp = await (await getMvp(ctx({ id: event.id, historyId: history1.id }))).json();
    expect(mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana"]);
    // And the seats follow it: the later Game's player is refused the edit.
    signIn({ id: anaUser.id, name: "Ana" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 3, scoreTwo: 1 }))).status).toBe(200);
    signIn({ id: eveUser.id, name: "Eve" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 4, scoreTwo: 1 }))).status).toBe(403);
  });
});

describe("a snapshot-only older history does not adopt a later played occurrence's Game", () => {
  it("stays on its snapshot after a normal later occurrence and another advance", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-legacy2", name: "Olga", email: "ol2@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-legacy2", name: "Ana", email: "al2@test" } });
    const eveUser = await prisma.user.create({ data: { id: "u-eve-legacy2", name: "Eve", email: "el2@test" } });
    const week2 = new Date(kickoff.getTime() + 7 * 86_400_000);
    const week3 = new Date(week2.getTime() + 7 * 86_400_000);
    const event = await prisma.event.create({
      data: {
        title: "Legacy then played then advanced", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
        dateTime: week3, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    // H1: pre-backfill occurrence with NO Game row; its frozen snapshot names Ana.
    const history1 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Ana", order: 0 }] },
          { team: "Lions", players: [{ name: "Bob", order: 0 }] },
        ]),
      },
    });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } });
    // Occurrence 2 played normally at its own time, with its own history.
    const game2 = await prisma.game.create({
      data: { eventId: event.id, dateTime: week2, status: "played", scoreOne: 0, scoreTwo: 0, teamOneName: "Foxes", teamTwoName: "Lions" },
    });
    const eve = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Eve", userId: eveUser.id } });
    const frank = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Frank" } });
    await prisma.gameParticipant.create({
      data: { gameId: game2.id, eventPlayerId: eve.id, team: "Foxes", slot: 0, order: 0, status: "active" },
    });
    await prisma.gameParticipant.create({
      data: { gameId: game2.id, eventPlayerId: frank.id, team: "Lions", slot: 0, order: 1, status: "active" },
    });
    const history2 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: week2, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Eve", order: 0 }] },
          { team: "Lions", players: [{ name: "Frank", order: 0 }] },
        ]),
      },
    });
    // The series advanced again: the current Game is week 3's upcoming one.
    const game3 = await prisma.game.create({
      data: { eventId: event.id, dateTime: week3, status: "upcoming", teamOneName: "Foxes", teamTwoName: "Lions" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game3.id } });

    const occurrenceEvent = { id: event.id, dateTime: week3, currentGameId: game3.id };
    // H1 stays on its snapshot bridge: Ana (named there) plays it, Eve does not.
    expect(await isSettledGameParticipant({
      sessionUser: { id: anaUser.id, name: "Ana" }, event: occurrenceEvent,
      latestHistory: { id: history1.id, dateTime: kickoff, teamsSnapshot: history1.teamsSnapshot },
    })).toBe(true);
    expect(await isSettledGameParticipant({
      sessionUser: { id: eveUser.id, name: "Eve" }, event: occurrenceEvent,
      latestHistory: { id: history1.id, dateTime: kickoff, teamsSnapshot: history1.teamsSnapshot },
    })).toBe(false);
    // The later occurrence itself still resolves to its own Game.
    expect(await isSettledGameParticipant({
      sessionUser: { id: eveUser.id, name: "Eve" }, event: occurrenceEvent,
      latestHistory: { id: history2.id, dateTime: week2, teamsSnapshot: history2.teamsSnapshot },
    })).toBe(true);

    const mvp1 = await (await getMvp(ctx({ id: event.id, historyId: history1.id }))).json();
    expect(mvp1.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob"]);
    expect(mvp1.eligibleVoters).toBe(1);
    const mvp2 = await (await getMvp(ctx({ id: event.id, historyId: history2.id }))).json();
    expect(mvp2.participants.map((p: { name: string }) => p.name)).toEqual(["Eve", "Frank"]);

    signIn({ id: anaUser.id, name: "Ana" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);
    const anaList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(anaList.data.find((e: { id: string }) => e.id === history1.id).viewerCanEdit).toBe(true);

    signIn({ id: eveUser.id, name: "Eve" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 3, scoreTwo: 0 }))).status).toBe(403);
    const eveList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(eveList.data.find((e: { id: string }) => e.id === history1.id).viewerCanEdit).toBe(false);
  });
});

describe("a no-side legacy Game reads who played the same way in the batched seats", () => {
  it("counts the durable roster, not the partial snapshot's ghost", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-noside", name: "Olga", email: "on@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-noside", name: "Ana", email: "an@test" } });
    const event = await prisma.event.create({
      data: {
        title: "No-side", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: new Date(Date.now() + 5 * 86_400_000), durationMinutes: 30,
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([{ team: "Foxes", players: [{ name: "Ghost Gary", order: 0 }] }]),
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const ana = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } });
    const bob = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } });
    for (const [eventPlayerId, order] of [[ana.id, 0], [bob.id, 1]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId, team: null, slot: order, order, status: "active" },
      });
    }

    const occurrence = {
      key: history.id,
      event: { id: event.id, dateTime: event.dateTime, currentGameId: game.id },
      latestHistory: { id: history.id, dateTime: kickoff, teamsSnapshot: history.teamsSnapshot },
    };
    expect((await settledGameEditorsByOccurrence([occurrence], anaUser.id)).get(history.id)).toBe(true);
    expect((await settledGameEligibleVotersByOccurrence([occurrence])).get(history.id)).toBe(1);
    expect(await isSettledGameParticipant({
      sessionUser: { id: anaUser.id, name: "Ana" }, event: occurrence.event, latestHistory: occurrence.latestHistory,
    })).toBe(true);
  });
});

describe("a forward-drifted occurrence after a second advance", () => {
  it("still resolves its drifted Game once week 2 has been played normally", async () => {
    const seed = await seedAdvancedPastDrift();
    // Week 2 (the Game the first advance created) is played at its normal
    // time, with its own history, and the series advances again to week 3.
    await prisma.game.update({ where: { id: seed.nextGameId }, data: { status: "played", scoreOne: 0, scoreTwo: 0 } });
    const frank = await prisma.eventPlayer.create({ data: { eventId: seed.eventId, name: "Frank" } });
    await prisma.gameParticipant.create({
      data: { gameId: seed.nextGameId, eventPlayerId: frank.id, team: "Lions", slot: 0, order: 1, status: "active" },
    });
    const history2 = await prisma.gameHistory.create({
      data: {
        eventId: seed.eventId, dateTime: seed.next, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Eve", order: 0 }] },
          { team: "Lions", players: [{ name: "Frank", order: 0 }] },
        ]),
      },
    });
    const week3 = new Date(seed.next.getTime() + 7 * 86_400_000);
    const game3 = await prisma.game.create({
      data: { eventId: seed.eventId, dateTime: week3, status: "upcoming", teamOneName: "Foxes", teamTwoName: "Lions" },
    });
    await prisma.event.update({ where: { id: seed.eventId }, data: { dateTime: week3, currentGameId: game3.id } });

    const event = { id: seed.eventId, dateTime: week3, currentGameId: game3.id };
    const latestH1 = { id: seed.historyId, dateTime: kickoff, teamsSnapshot: null };
    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.ana, name: "Ana" }, event, latestHistory: latestH1,
    })).toBe(true);
    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.eve, name: "Eve" }, event, latestHistory: latestH1,
    })).toBe(false);
    // Week 2's own occurrence still resolves to its own Game.
    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.eve, name: "Eve" }, event,
      latestHistory: { id: history2.id, dateTime: seed.next, teamsSnapshot: history2.teamsSnapshot },
    })).toBe(true);

    const mvp = await (await getMvp(ctx({ id: seed.eventId, historyId: seed.historyId }))).json();
    expect(mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob", "Cara", "Dan"]);

    signIn({ id: seed.ana, name: "Ana" });
    expect((await patchHistory(ctx({ id: seed.eventId, historyId: seed.historyId }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);
    const anaList = await (await getHistoryList(ctx({ id: seed.eventId }))).json();
    expect(anaList.data.find((e: { id: string }) => e.id === seed.historyId).viewerCanEdit).toBe(true);

    signIn({ id: seed.eve, name: "Eve" });
    expect((await patchHistory(ctx({ id: seed.eventId, historyId: seed.historyId }, "PATCH", { scoreOne: 3, scoreTwo: 0 }))).status).toBe(403);
    const eveList = await (await getHistoryList(ctx({ id: seed.eventId }))).json();
    expect(eveList.data.find((e: { id: string }) => e.id === seed.historyId).viewerCanEdit).toBe(false);
  });

  it("resolves the moved Game when the advance snapshot carries the lineup production writes", async () => {
    const seed = await seedAdvancedPastDrift();
    // Production's advance builds the snapshot from teamResults whenever a
    // team result exists, so the duplicate at the moved time names the
    // drawn players instead of being blank.
    await prisma.gameHistory.update({
      where: { id: seed.advanceSnapshotId },
      data: {
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", formation: null, players: [{ name: "Ana", order: 0, slot: 0 }, { name: "Bob", order: 1, slot: 1 }] },
          { team: "Lions", formation: null, players: [{ name: "Cara", order: 2, slot: 0 }, { name: "Dan", order: 3, slot: 1 }] },
        ]),
      },
    });
    const event = { id: seed.eventId, dateTime: seed.next, currentGameId: seed.nextGameId };
    const latestHistory = { id: seed.historyId, dateTime: kickoff, teamsSnapshot: null };
    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.ana, name: "Ana" }, event, latestHistory,
    })).toBe(true);
    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.eve, name: "Eve" }, event, latestHistory,
    })).toBe(false);
    const mvp = await (await getMvp(ctx({ id: seed.eventId, historyId: seed.historyId }))).json();
    expect(mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob", "Cara", "Dan"]);
  });
});

describe("a case-variant namesake on a no-team legacy Game", () => {
  async function seedNoSideCaseVariant() {
    const owner = await prisma.user.create({ data: { id: "owner-noside-case", name: "Olga", email: "onc@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-noside", name: "Sam A", email: "sna@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-sam-upper-noside", name: "Sam B", email: "snb@test" } });
    const kimUser = await prisma.user.create({ data: { id: "u-kim-noside", name: "Kim", email: "kna@test" } });
    const event = await prisma.event.create({
      data: {
        title: "No-side case collision", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    // Complete frozen lineup naming Sam and Kim; nobody carries a team.
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Sam", order: 0 }] },
          { team: "Lions", players: [{ name: "Kim", order: 0 }] },
        ]),
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const sam = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } });
    const samUpper = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    const kim = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } });
    for (const [ep, order] of [[sam.id, 0], [samUpper.id, 1], [kim.id, 2]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team: null, slot: order, order, status: "active" },
      });
    }
    return { event, history, game, sam, samUpper, kim, samUser, samUpperUser, kimUser };
  }

  it("refuses undrawn SAM at every seat while drawn Sam passes each", async () => {
    const s = await seedNoSideCaseVariant();
    const occurrence = {
      key: s.history.id,
      event: { id: s.event.id, dateTime: kickoff, currentGameId: s.game.id },
      latestHistory: { id: s.history.id, dateTime: kickoff, teamsSnapshot: s.history.teamsSnapshot },
    };
    expect(await isSettledGameParticipant({
      sessionUser: { id: s.samUser.id, name: "Sam A" }, event: occurrence.event, latestHistory: occurrence.latestHistory,
    })).toBe(true);
    expect(await isSettledGameParticipant({
      sessionUser: { id: s.samUpperUser.id, name: "Sam B" }, event: occurrence.event, latestHistory: occurrence.latestHistory,
    })).toBe(false);
    expect(await settledGamePlayer({
      sessionUser: { id: s.samUpperUser.id, name: "Sam B" }, event: occurrence.event, latestHistory: occurrence.latestHistory,
    })).toBeNull();
    expect((await settledGamePlayer({
      sessionUser: { id: s.samUser.id, name: "Sam A" }, event: occurrence.event, latestHistory: occurrence.latestHistory,
    }))?.name).toBe("Sam");
    expect((await settledGameEditorsByOccurrence([occurrence], s.samUpperUser.id)).get(s.history.id)).toBe(false);
    expect((await settledGameEditorsByOccurrence([occurrence], s.samUser.id)).get(s.history.id)).toBe(true);
    expect((await settledGameEligibleVotersByOccurrence([occurrence])).get(s.history.id)).toBe(2);

    const mvp = await (await getMvp(ctx({ id: s.event.id, historyId: s.history.id }))).json();
    expect(mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Sam", "Kim"]);
    expect(mvp.eligibleVoters).toBe(2);

    signIn({ id: s.samUpperUser.id, name: "Sam B" });
    const samUpperStatus = await (await getPostGameStatus(ctx({ id: s.event.id }))).json();
    expect(samUpperStatus.isPlayer).toBe(false);
    expect(samUpperStatus.viewerTeam).toBeNull();
    expect((await castVote(ctx({ id: s.event.id, historyId: s.history.id }, "POST", { votedForName: "Kim" }))).status).toBe(403);
    expect((await patchHistory(ctx({ id: s.event.id, historyId: s.history.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);

    signIn({ id: s.samUser.id, name: "Sam A" });
    const samStatus = await (await getPostGameStatus(ctx({ id: s.event.id }))).json();
    expect(samStatus.isPlayer).toBe(true);
    expect(samStatus.viewerTeam).toBe(0);
    expect((await castVote(ctx({ id: s.event.id, historyId: s.history.id }, "POST", { votedForName: "Kim" }))).status).toBe(200);
    // By EventPlayer id on the no-side Game: SAM's row was never drawn.
    const before = await prisma.mvpVote.count({ where: { gameHistoryId: s.history.id } });
    expect((await castVote(ctx({ id: s.event.id, historyId: s.history.id }, "POST", { votedForPlayerId: s.samUpper.id }))).status).toBe(400);
    expect(await prisma.mvpVote.count({ where: { gameHistoryId: s.history.id } })).toBe(before);
    expect((await castVote(ctx({ id: s.event.id, historyId: s.history.id }, "POST", { votedForPlayerId: s.kim.id }))).status).toBe(200);
    expect((await patchHistory(ctx({ id: s.event.id, historyId: s.history.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);
  });

  it("still admits a single participant whose name changed only in case", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-case-rename", name: "Olga", email: "ocr@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-sam-rename", name: "Sam B", email: "sr@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Renamed case", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Sam", order: 0 }] },
          { team: "Lions", players: [{ name: "Kim", order: 0 }] },
        ]),
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const samUpper = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    const kim = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim" } });
    for (const [ep, order] of [[samUpper.id, 0], [kim.id, 1]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team: null, slot: order, order, status: "active" },
      });
    }
    expect(await isSettledGameParticipant({
      sessionUser: { id: samUpperUser.id, name: "Sam B" },
      event: { id: event.id, dateTime: kickoff, currentGameId: game.id },
      latestHistory: { id: history.id, dateTime: kickoff, teamsSnapshot: history.teamsSnapshot },
    })).toBe(true);
    const mvp = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    expect(mvp.participants.map((p: { name: string }) => p.name)).toEqual(["SAM", "Kim"]);
  });
});

describe("a vote by legacy Player id follows the drawn row", () => {
  it("refuses undrawn SAM's Player id while drawn Sam's Player id still lands", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-legacy-player", name: "Olga", email: "olp@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-legacy", name: "Sam A", email: "slp@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-sam-upper-legacy", name: "Sam B", email: "slb@test" } });
    const kimUser = await prisma.user.create({ data: { id: "u-kim-legacy", name: "Kim", email: "klp@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Legacy player ids", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const sam = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } });
    const samUpper = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    const kim = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } });
    for (const [ep, team, slot] of [[sam.id, "Foxes", 0], [samUpper.id, null, 1], [kim.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    const samPlayer = await prisma.player.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } });
    const samUpperPlayer = await prisma.player.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    await prisma.player.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } });

    signIn({ id: kimUser.id, name: "Kim" });
    const before = await prisma.mvpVote.count({ where: { gameHistoryId: history.id } });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: samUpperPlayer.id }))).status).toBe(400);
    expect(await prisma.mvpVote.count({ where: { gameHistoryId: history.id } })).toBe(before);

    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: samPlayer.id }))).status).toBe(200);
    const vote = await prisma.mvpVote.findFirst({ where: { gameHistoryId: history.id } });
    expect(vote?.votedForPlayerId).toBe(samPlayer.id);
  });

  it("lists both case-variant legacy Player participants on the history-list card", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-card-legacy", name: "Olga", email: "ocl@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-card", name: "Sam A", email: "sca@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-sam-upper-card", name: "Sam B", email: "scb@test" } });
    const kimUser = await prisma.user.create({ data: { id: "u-kim-card", name: "Kim", email: "kca@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Card legacy players", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const sam = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } });
    const samUpper = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    const kim = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } });
    for (const [ep, team, slot] of [[sam.id, "Foxes", 0], [samUpper.id, "Foxes", 1], [kim.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    await prisma.player.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } });
    const samUpperPlayer = await prisma.player.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    await prisma.player.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } });

    signIn({ id: kimUser.id, name: "Kim" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: samUpperPlayer.id }))).status).toBe(200);

    const ballot = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    expect(ballot.participants).toHaveLength(3);
    expect(ballot.participants.find((p: { name: string }) => p.name === "SAM").voteCount).toBe(1);
    expect(ballot.participants.find((p: { name: string }) => p.name === "Sam").voteCount).toBe(0);

    const list = await (await getHistoryList(ctx({ id: event.id }))).json();
    const card = list.data.find((e: { id: string }) => e.id === history.id).mvp;
    expect(card.participants).toHaveLength(ballot.participants.length);
    expect(card.participants.map((p: { name: string }) => p.name)).toEqual(expect.arrayContaining(["Sam", "SAM", "Kim"]));
    expect(card.participants.find((p: { name: string }) => p.name === "SAM").voteCount).toBe(1);
    expect(card.participants.find((p: { name: string }) => p.name === "Sam").voteCount).toBe(0);
  });
});

describe("a one-sided draw reads who played the same way everywhere", () => {
  it("ballot, voter count, banner and edit seat follow the assigned side", async () => {
    const seed = await seedOneSidedGame();

    signIn({ id: seed.ana, name: "Ana" });
    const mvp = await (await getMvp(ctx({ id: seed.eventId, historyId: seed.historyId }))).json();
    expect(mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob"]);
    expect(mvp.eligibleVoters).toBe(1);

    const status = await (await getPostGameStatus(ctx({ id: seed.eventId }))).json();
    expect(status.isPlayer).toBe(true);
    expect(status.lastGamePlayerCount).toBe(2);

    // Cara is linked and on the roster, but was never assigned a side: the
    // history list must not offer her the edit the PATCH would refuse.
    signIn({ id: seed.cara, name: "Cara" });
    const caraList = await (await getHistoryList(ctx({ id: seed.eventId }))).json();
    const caraEntry = caraList.data.find((e: { id: string }) => e.id === seed.historyId);
    expect(caraEntry.mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob"]);
    expect(caraEntry.mvp.eligibleVoters).toBe(1);
    expect(caraEntry.viewerCanEdit).toBe(false);
    expect((await patchHistory(ctx({ id: seed.eventId, historyId: seed.historyId }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);
    expect((await castVote(ctx({ id: seed.eventId, historyId: seed.historyId }, "POST", { votedForName: "Bob" }))).status).toBe(403);

    signIn({ id: seed.ana, name: "Ana" });
    const anaList = await (await getHistoryList(ctx({ id: seed.eventId }))).json();
    expect(anaList.data.find((e: { id: string }) => e.id === seed.historyId).viewerCanEdit).toBe(true);
    expect((await patchHistory(ctx({ id: seed.eventId, historyId: seed.historyId }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);
  });
});

describe("a snapshot-only predecessor never adopts a later backward-drifted Game", () => {
  it("stays on its snapshot while the backward-drifted occurrence resolves its own Game", async () => {
    const seed = await seedAdvancedPastBackwardDrift();
    // Snapshot-only predecessor a week before the drifted occurrence: no Game
    // at its time, its frozen snapshot names Lou/Max.
    const predecessorAt = new Date(kickoff.getTime() - 7 * 86_400_000);
    const predecessor = await prisma.gameHistory.create({
      data: {
        eventId: seed.eventId, dateTime: predecessorAt, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Lou", order: 0 }] },
          { team: "Lions", players: [{ name: "Max", order: 0 }] },
        ]),
      },
    });
    const louUser = await prisma.user.create({ data: { id: "u-lou-bwdpred", name: "Lou", email: "lb@test" } });
    await prisma.eventPlayer.create({ data: { eventId: seed.eventId, name: "Lou", userId: louUser.id } });

    const event = { id: seed.eventId, dateTime: seed.next, currentGameId: seed.nextGameId };
    const predHistory = { id: predecessor.id, dateTime: predecessorAt, teamsSnapshot: predecessor.teamsSnapshot };
    // Ana was drawn into the later backward-drifted Game, not the predecessor.
    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.ana, name: "Ana" }, event, latestHistory: predHistory,
    })).toBe(false);
    expect(await isSettledGameParticipant({
      sessionUser: { id: louUser.id, name: "Lou" }, event, latestHistory: predHistory,
    })).toBe(true);
    // Her own occurrence still resolves to the re-timed Game.
    expect(await isSettledGameParticipant({
      sessionUser: { id: seed.ana, name: "Ana" }, event,
      latestHistory: { id: seed.historyId, dateTime: kickoff, teamsSnapshot: null },
    })).toBe(true);

    const predMvp = await (await getMvp(ctx({ id: seed.eventId, historyId: predecessor.id }))).json();
    expect(predMvp.participants.map((p: { name: string }) => p.name)).toEqual(["Lou", "Max"]);
    const ownMvp = await (await getMvp(ctx({ id: seed.eventId, historyId: seed.historyId }))).json();
    expect(ownMvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob", "Cara", "Dan"]);

    signIn({ id: seed.ana, name: "Ana" });
    expect((await patchHistory(ctx({ id: seed.eventId, historyId: predecessor.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);
    const anaList = await (await getHistoryList(ctx({ id: seed.eventId }))).json();
    expect(anaList.data.find((e: { id: string }) => e.id === predecessor.id).viewerCanEdit).toBe(false);
    expect(anaList.data.find((e: { id: string }) => e.id === seed.historyId).viewerCanEdit).toBe(true);

    signIn({ id: louUser.id, name: "Lou" });
    expect((await patchHistory(ctx({ id: seed.eventId, historyId: predecessor.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);
    const louList = await (await getHistoryList(ctx({ id: seed.eventId }))).json();
    expect(louList.data.find((e: { id: string }) => e.id === predecessor.id).viewerCanEdit).toBe(true);
  });
});

describe("a drawn case-variant pair with only one legacy Player row", () => {
  it("keeps Sam and SAM separate on both readers with SAM's tally and hasVoted", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-mixed", name: "Olga", email: "om@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-mixed", name: "Sam A", email: "sm@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-sam-upper-mixed", name: "Sam B", email: "sub@test" } });
    const kimUser = await prisma.user.create({ data: { id: "u-kim-mixed", name: "Kim", email: "km@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Mixed rows", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const sam = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } });
    const samUpper = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    const kim = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } });
    for (const [ep, team, slot] of [[sam.id, "Foxes", 0], [samUpper.id, "Foxes", 1], [kim.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    // Legacy Player row for Sam only; SAM is EventPlayer-only.
    const samPlayer = await prisma.player.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } });

    // Sam votes first: that alone must not mark SAM as having voted.
    signIn({ id: samUser.id, name: "Sam A" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Kim" }))).status).toBe(200);

    signIn({ id: samUpperUser.id, name: "Sam B" });
    const beforeSingle = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    expect(beforeSingle.hasVoted).toBe(false);
    const beforeList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(beforeList.data.find((e: { id: string }) => e.id === history.id).mvp.hasVoted).toBe(false);

    // Kim votes for SAM by EventPlayer id; SAM votes for Kim by name.
    signIn({ id: kimUser.id, name: "Kim" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: samUpper.id }))).status).toBe(200);
    signIn({ id: samUpperUser.id, name: "Sam B" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Kim" }))).status).toBe(200);

    const ballot = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    expect(ballot.hasVoted).toBe(true);
    expect(ballot.participants).toHaveLength(3);
    expect(ballot.participants.map((p: { name: string }) => p.name)).toEqual(expect.arrayContaining(["Sam", "SAM", "Kim"]));
    const samEntry = ballot.participants.find((p: { name: string }) => p.name === "Sam");
    const samUpperEntry = ballot.participants.find((p: { name: string }) => p.name === "SAM");
    expect(samEntry.id).toBe(samPlayer.id);
    expect(samUpperEntry.id).toBe(samUpper.id);
    expect(samUpperEntry.id).not.toBe(samEntry.id);
    expect(samUpperEntry.voteCount).toBe(1);
    expect(samEntry.voteCount).toBe(0);
    expect(ballot.participants.find((p: { name: string }) => p.name === "Kim").voteCount).toBe(2);

    const list = await (await getHistoryList(ctx({ id: event.id }))).json();
    const card = list.data.find((e: { id: string }) => e.id === history.id).mvp;
    expect(card.hasVoted).toBe(true);
    expect(card.participants).toHaveLength(ballot.participants.length);
    expect(card.participants.map((p: { name: string }) => p.name)).toEqual(expect.arrayContaining(["Sam", "SAM", "Kim"]));
    expect(card.participants.find((p: { name: string }) => p.name === "SAM").id).toBe(samUpper.id);
    expect(card.participants.find((p: { name: string }) => p.name === "SAM").voteCount).toBe(1);
    expect(card.participants.find((p: { name: string }) => p.name === "Sam").voteCount).toBe(0);
    expect(card.participants.find((p: { name: string }) => p.name === "Kim").voteCount).toBe(2);
  });

  it("resolves a single case-renamed participant via the ballot-scoped fallback, never to an undrawn namesake", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-rename", name: "Olga", email: "or@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-sam-rename2", name: "Sam B", email: "sr2@test" } });
    const kimUser = await prisma.user.create({ data: { id: "u-kim-rename", name: "Kim", email: "kr@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Renamed", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const samUpper = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    const kim = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } });
    for (const [ep, team, slot] of [[samUpper.id, "Foxes", 0], [kim.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    // The legacy Player row kept the old spelling; the ballot (roster) is SAM.
    const samPlayer = await prisma.player.create({ data: { eventId: event.id, name: "Sam", userId: samUpperUser.id } });
    await prisma.player.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } });

    signIn({ id: kimUser.id, name: "Kim" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: samPlayer.id }))).status).toBe(200);

    const ballot = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    const renamed = ballot.participants.find((p: { name: string }) => p.name.toLowerCase() === "sam");
    expect(renamed.id).toBe(samPlayer.id);
    expect(renamed.voteCount).toBe(1);
    const list = await (await getHistoryList(ctx({ id: event.id }))).json();
    const card = list.data.find((e: { id: string }) => e.id === history.id).mvp;
    const cardRenamed = card.participants.find((p: { name: string }) => p.name.toLowerCase() === "sam");
    expect(cardRenamed.id).toBe(samPlayer.id);
    expect(cardRenamed.voteCount).toBe(1);

    // Guard: a ballot naming only Sam (drawn) must not resolve to undrawn
    // SAM's Player row (a different account) in a second event.
    const sam2User = await prisma.user.create({ data: { id: "u-sam-guard", name: "Sam A", email: "sg@test" } });
    const samUpper2User = await prisma.user.create({ data: { id: "u-sam-upper-guard", name: "Sam B", email: "sug@test" } });
    const event2 = await prisma.event.create({
      data: {
        title: "Guard", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history2 = await prisma.gameHistory.create({
      data: {
        eventId: event2.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game2 = await prisma.game.create({
      data: { createdAt: new Date(history2.createdAt.getTime() - 86_400_000), eventId: event2.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event2.id }, data: { currentGameId: game2.id } });
    const sam2 = await prisma.eventPlayer.create({ data: { eventId: event2.id, name: "Sam", userId: sam2User.id } });
    const samUpper2 = await prisma.eventPlayer.create({ data: { eventId: event2.id, name: "SAM", userId: samUpper2User.id } });
    const kim2 = await prisma.eventPlayer.create({ data: { eventId: event2.id, name: "Kim", userId: kimUser.id } });
    for (const [ep, team, slot] of [[sam2.id, "Foxes", 0], [samUpper2.id, null, 1], [kim2.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game2.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    const samUpper2Player = await prisma.player.create({ data: { eventId: event2.id, name: "SAM", userId: samUpper2User.id } });
    const guardBallot = await (await getMvp(ctx({ id: event2.id, historyId: history2.id }))).json();
    expect(guardBallot.participants.map((p: { name: string }) => p.name)).toEqual(["Sam", "Kim"]);
    expect(guardBallot.participants.find((p: { name: string }) => p.name === "Sam").id).toBe(sam2.id);
    expect(guardBallot.participants.find((p: { name: string }) => p.name === "Sam").id).not.toBe(samUpper2Player.id);
  });
});

describe("name-keyed votes tally on the resolved participant", () => {
  it("counts fresh and persisted name: votes on GET mvp and the history card", async () => {
    const seed = await seedDifferingGame();
    signIn({ id: seed.ana, name: "Ana" });
    expect((await castVote(ctx({ id: seed.eventId, historyId: seed.historyId }, "POST", { votedForName: "Cara" }))).status).toBe(200);
    const stored = await prisma.mvpVote.findFirstOrThrow({ where: { gameHistoryId: seed.historyId } });
    expect(stored.votedForPlayerId).toBe("name:Cara");

    // Persisted pre-resolution rows: a name:-keyed vote for Bob and a
    // by-EventPlayer-id vote for Dan, as stored before this reader change.
    const dan = await prisma.eventPlayer.findFirstOrThrow({ where: { eventId: seed.eventId, name: "Dan" } });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: seed.historyId, voterPlayerId: "seed-legacy-bob", voterName: "Legacy Voter",
        votedForPlayerId: "name:Bob", votedForName: "Bob",
      },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: seed.historyId, voterPlayerId: "seed-byid-dan", voterName: "Seed Voter",
        votedForPlayerId: dan.id, votedForName: "Dan",
      },
    });

    const ballot = await (await getMvp(ctx({ id: seed.eventId, historyId: seed.historyId }))).json();
    const countOf = (list: Array<{ name: string; voteCount: number }>, name: string) =>
      list.find((p) => p.name === name)?.voteCount;
    expect(countOf(ballot.participants, "Cara")).toBe(1);
    expect(countOf(ballot.participants, "Bob")).toBe(1);
    expect(countOf(ballot.participants, "Dan")).toBe(1);
    expect(countOf(ballot.participants, "Ana")).toBe(0);
    expect(ballot.mvp.map((m: { playerName: string }) => m.playerName)).toEqual(
      expect.arrayContaining(["Cara", "Bob", "Dan"]),
    );
    expect(ballot.mvp.find((m: { playerName: string }) => m.playerName === "Cara").voteCount).toBe(1);

    const list = await (await getHistoryList(ctx({ id: seed.eventId }))).json();
    const card = list.data.find((e: { id: string }) => e.id === seed.historyId).mvp;
    expect(countOf(card.participants, "Cara")).toBe(1);
    expect(countOf(card.participants, "Bob")).toBe(1);
    expect(countOf(card.participants, "Dan")).toBe(1);
    expect(countOf(card.participants, "Ana")).toBe(0);
  });
});

describe("name-path self-vote follows the exact ballot entry on a drawn Game", () => {
  it("lets Sam vote for SAM and SAM for Sam by exact name, still refusing one's own name", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-self", name: "Olga", email: "oslf@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-self", name: "Sam A", email: "sslf@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-sam-upper-self", name: "Sam B", email: "sulf@test" } });
    const kimUser = await prisma.user.create({ data: { id: "u-kim-self", name: "Kim", email: "kslf@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Self vote variants", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const sam = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } });
    const samUpper = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    const kim = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } });
    for (const [ep, team, slot] of [[sam.id, "Foxes", 0], [samUpper.id, "Foxes", 1], [kim.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }

    signIn({ id: samUser.id, name: "Sam A" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "SAM" }))).status).toBe(200);
    signIn({ id: samUpperUser.id, name: "Sam B" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Sam" }))).status).toBe(200);
    expect(await prisma.mvpVote.count({ where: { gameHistoryId: history.id } })).toBe(2);

    signIn({ id: samUser.id, name: "Sam A" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Sam" }))).status).toBe(400);
    signIn({ id: samUpperUser.id, name: "Sam B" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "SAM" }))).status).toBe(400);
    expect(await prisma.mvpVote.count({ where: { gameHistoryId: history.id } })).toBe(2);
  });

  it("still refuses a unique normalized spelling of one's own name on a drawn Game", async () => {
    const seed = await seedDifferingGame();
    signIn({ id: seed.ana, name: "Ana" });
    expect((await castVote(ctx({ id: seed.eventId, historyId: seed.historyId }, "POST", { votedForName: "ana" }))).status).toBe(400);
    expect((await castVote(ctx({ id: seed.eventId, historyId: seed.historyId }, "POST", { votedForName: "Ana" }))).status).toBe(400);
    expect(await prisma.mvpVote.count({ where: { gameHistoryId: seed.historyId } })).toBe(0);
  });

  it("keeps the normalized self-vote guard on a snapshot-only history", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-selflegacy", name: "Olga", email: "osl@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-selflegacy", name: "Sam A", email: "ssl@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-sam-upper-selflegacy", name: "Sam B", email: "sul@test" } });
    const next = new Date(Date.now() + 5 * 86_400_000);
    const event = await prisma.event.create({
      data: {
        title: "Snapshot only self vote", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: next, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Sam", order: 0 }, { name: "Kim", order: 1 }] },
          { team: "Lions", players: [{ name: "SAM", order: 0 }] },
        ]),
      },
    });
    const nextGame = await prisma.game.create({
      data: { eventId: event.id, dateTime: next, status: "upcoming", teamOneName: "Foxes", teamTwoName: "Lions" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: nextGame.id } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim" } });

    signIn({ id: samUser.id, name: "Sam A" });
    // No Game row disambiguates the case variants, so the normalized guard stands.
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "SAM" }))).status).toBe(400);
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Kim" }))).status).toBe(200);
  });
});

describe("chooser in production creation order", () => {
  const day = 86_400_000;
  const at = (base: Date, offsetMs: number) => new Date(base.getTime() + offsetMs);
  const ghostSnapshot = JSON.stringify([
    { team: "Foxes", players: [{ name: "Ghost Gary", order: 0 }] },
    { team: "Lions", players: [{ name: "Phantom Pia", order: 0 }] },
  ]);
  const louSnapshot = JSON.stringify([
    { team: "Foxes", players: [{ name: "Lou", order: 0 }] },
    { team: "Lions", players: [{ name: "Max", order: 0 }] },
  ]);

  it("snapshot predecessor does not adopt a later forward-drifted Game created before its history", async () => {
    const t0 = new Date(kickoff.getTime() - 40 * day);
    const wPre = new Date(kickoff.getTime() - 7 * day);
    const t2 = kickoff;
    const moved2 = new Date(t2.getTime() + 3_600_000);
    const t3 = new Date(moved2.getTime() + 7 * day);
    const owner = await prisma.user.create({ data: { id: "owner-prodord", name: "Olga", email: "opo@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-prodord", name: "Ana", email: "apo@test" } });
    const louUser = await prisma.user.create({ data: { id: "u-lou-prodord", name: "Lou", email: "lpo@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Production order", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
        dateTime: t3, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const pred = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: wPre, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: louSnapshot, createdAt: t0,
      },
    });
    // Production order: week 2's Game was created at scheduling, its played
    // history only materialised at settlement — after the Game.
    const game2 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: moved2, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, day),
      },
    });
    const history2 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: t2, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: ghostSnapshot, createdAt: at(t0, 2 * day),
      },
    });
    const game3 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: t3, status: "upcoming",
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, 3 * day),
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: moved2, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null, createdAt: at(t0, 3 * day + 60_000),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game3.id } });
    const ana = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } });
    const bob = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Lou", userId: louUser.id } });
    for (const [ep, team, slot] of [[ana.id, "Foxes", 0], [bob.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game2.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    const ev = { id: event.id, dateTime: t3, currentGameId: game3.id };
    const predHistory = { id: pred.id, dateTime: wPre, teamsSnapshot: louSnapshot };
    expect(await isSettledGameParticipant({ sessionUser: { id: anaUser.id, name: "Ana" }, event: ev, latestHistory: predHistory })).toBe(false);
    expect(await isSettledGameParticipant({ sessionUser: { id: louUser.id, name: "Lou" }, event: ev, latestHistory: predHistory })).toBe(true);
    expect(await isSettledGameParticipant({
      sessionUser: { id: anaUser.id, name: "Ana" }, event: ev,
      latestHistory: { id: history2.id, dateTime: t2, teamsSnapshot: ghostSnapshot },
    })).toBe(true);
    const predMvp = await (await getMvp(ctx({ id: event.id, historyId: pred.id }))).json();
    expect(predMvp.participants.map((p: { name: string }) => p.name)).toEqual(["Lou", "Max"]);
    const ownMvp = await (await getMvp(ctx({ id: event.id, historyId: history2.id }))).json();
    expect(ownMvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob"]);
    signIn({ id: anaUser.id, name: "Ana" });
    expect((await patchHistory(ctx({ id: event.id, historyId: pred.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);
    const anaList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(anaList.data.find((e: { id: string }) => e.id === pred.id).viewerCanEdit).toBe(false);
    signIn({ id: louUser.id, name: "Lou" });
    expect((await patchHistory(ctx({ id: event.id, historyId: pred.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);
  });

  it("two consecutive forward edits keep each occurrence on its own Game", async () => {
    const t0 = new Date(kickoff.getTime() - 60 * day);
    const t1 = new Date(kickoff.getTime() - 7 * day);
    const moved1 = new Date(t1.getTime() + 3_600_000);
    const t2 = new Date(t1.getTime() + 7 * day);
    const moved2 = new Date(t2.getTime() + 7_200_000);
    const t3 = new Date(moved2.getTime() + 7 * day);
    const owner = await prisma.user.create({ data: { id: "owner-fwd2", name: "Olga", email: "of2@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-fwd2", name: "Ana", email: "af2@test" } });
    const louUser = await prisma.user.create({ data: { id: "u-lou-fwd2", name: "Lou", email: "lf2@test" } });
    const eveUser = await prisma.user.create({ data: { id: "u-eve-fwd2", name: "Eve", email: "ef2@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Forward twice", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
        dateTime: t3, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const game1 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: moved1, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: t0,
      },
    });
    const history1 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: t1, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: ghostSnapshot, createdAt: at(t0, 10 * day),
      },
    });
    const game2 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: moved2, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, 11 * day),
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: moved1, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null, createdAt: at(t0, 11 * day + 60_000),
      },
    });
    const history2 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: t2, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: ghostSnapshot, createdAt: at(t0, 20 * day),
      },
    });
    const game3 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: t3, status: "upcoming",
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, 21 * day),
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: moved2, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null, createdAt: at(t0, 21 * day + 60_000),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game3.id } });
    const [ana, bob, lou, max, eve] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Lou", userId: louUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Max" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Eve", userId: eveUser.id } }),
    ]);
    for (const [gameId, ep] of [[game1.id, ana.id], [game1.id, bob.id], [game2.id, lou.id], [game2.id, max.id], [game3.id, eve.id]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId, eventPlayerId: ep, team: "Foxes", slot: 0, order: 0, status: "active" },
      });
    }
    // Bob/Max/Eve need distinct sides for a two-team lineup.
    await prisma.gameParticipant.updateMany({ where: { eventPlayerId: bob.id }, data: { team: "Lions" } });
    await prisma.gameParticipant.updateMany({ where: { eventPlayerId: max.id }, data: { team: "Lions" } });
    const ev = { id: event.id, dateTime: t3, currentGameId: game3.id };
    const h1 = { id: history1.id, dateTime: t1, teamsSnapshot: ghostSnapshot };
    const h2 = { id: history2.id, dateTime: t2, teamsSnapshot: ghostSnapshot };
    expect(await isSettledGameParticipant({ sessionUser: { id: anaUser.id, name: "Ana" }, event: ev, latestHistory: h1 })).toBe(true);
    expect(await isSettledGameParticipant({ sessionUser: { id: louUser.id, name: "Lou" }, event: ev, latestHistory: h1 })).toBe(false);
    expect(await isSettledGameParticipant({ sessionUser: { id: eveUser.id, name: "Eve" }, event: ev, latestHistory: h1 })).toBe(false);
    expect(await isSettledGameParticipant({ sessionUser: { id: louUser.id, name: "Lou" }, event: ev, latestHistory: h2 })).toBe(true);
    expect(await isSettledGameParticipant({ sessionUser: { id: anaUser.id, name: "Ana" }, event: ev, latestHistory: h2 })).toBe(false);
    const mvp1 = await (await getMvp(ctx({ id: event.id, historyId: history1.id }))).json();
    expect(mvp1.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob"]);
    const mvp2 = await (await getMvp(ctx({ id: event.id, historyId: history2.id }))).json();
    expect(mvp2.participants.map((p: { name: string }) => p.name)).toEqual(["Lou", "Max"]);
    signIn({ id: anaUser.id, name: "Ana" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);
    const anaList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(anaList.data.find((e: { id: string }) => e.id === history1.id).viewerCanEdit).toBe(true);
    signIn({ id: louUser.id, name: "Lou" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);
    const louList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(louList.data.find((e: { id: string }) => e.id === history1.id).viewerCanEdit).toBe(false);
    expect(louList.data.find((e: { id: string }) => e.id === history2.id).viewerCanEdit).toBe(true);
  });

  it("cross-cadence backward drift does not hand a later Game to a snapshot predecessor", async () => {
    const t0 = new Date(kickoff.getTime() - 60 * day);
    const w1 = kickoff;
    const between = new Date(w1.getTime() + 2 * day);
    const w2 = new Date(w1.getTime() + 7 * day);
    const w3 = new Date(w1.getTime() + 14 * day);
    const w4 = new Date(w1.getTime() + 21 * day);
    const owner = await prisma.user.create({ data: { id: "owner-cross", name: "Olga", email: "ocrx@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-cross", name: "Ana", email: "acr@test" } });
    const louUser = await prisma.user.create({ data: { id: "u-lou-cross", name: "Lou", email: "lcr@test" } });
    const eveUser = await prisma.user.create({ data: { id: "u-eve-cross", name: "Eve", email: "ecr@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Cross cadence", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
        dateTime: w4, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history1 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: louSnapshot, createdAt: t0,
      },
    });
    const game2 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w2, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, day),
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w2, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: ghostSnapshot, createdAt: at(t0, 10 * day),
      },
    });
    // Week 3's Game (created at the week-2 advance, after week 2 existed) was
    // re-timed to before week 2.
    const game3 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: between, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, 11 * day),
      },
    });
    const history3 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w3, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null, createdAt: at(t0, 20 * day),
      },
    });
    const game4 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w4, status: "upcoming",
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, 21 * day),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game4.id } });
    const [ana, bob, eve, frank] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Eve", userId: eveUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Frank" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Lou", userId: louUser.id } }),
    ]);
    for (const [gameId, ep, team] of [[game3.id, ana.id, "Foxes"], [game3.id, bob.id, "Lions"], [game2.id, eve.id, "Foxes"], [game2.id, frank.id, "Lions"]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId, eventPlayerId: ep, team, slot: 0, order: 0, status: "active" },
      });
    }
    const ev = { id: event.id, dateTime: w4, currentGameId: game4.id };
    const h1 = { id: history1.id, dateTime: w1, teamsSnapshot: louSnapshot };
    expect(await isSettledGameParticipant({ sessionUser: { id: anaUser.id, name: "Ana" }, event: ev, latestHistory: h1 })).toBe(false);
    expect(await isSettledGameParticipant({ sessionUser: { id: louUser.id, name: "Lou" }, event: ev, latestHistory: h1 })).toBe(true);
    expect(await isSettledGameParticipant({ sessionUser: { id: eveUser.id, name: "Eve" }, event: ev, latestHistory: h1 })).toBe(false);
    // Week 3 must not adopt another occurrence's Game either.
    expect(await isSettledGameParticipant({
      sessionUser: { id: anaUser.id, name: "Ana" }, event: ev,
      latestHistory: { id: history3.id, dateTime: w3, teamsSnapshot: null },
    })).toBe(false);
    const mvp1 = await (await getMvp(ctx({ id: event.id, historyId: history1.id }))).json();
    expect(mvp1.participants.map((p: { name: string }) => p.name)).toEqual(["Lou", "Max"]);
    signIn({ id: anaUser.id, name: "Ana" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);
    const anaList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(anaList.data.find((e: { id: string }) => e.id === history1.id).viewerCanEdit).toBe(false);
    signIn({ id: louUser.id, name: "Lou" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);
    const louList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(louList.data.find((e: { id: string }) => e.id === history1.id).viewerCanEdit).toBe(true);
  });
});

describe("by-id self-vote through an unlinked legacy Player row", () => {
  it("refuses the voter's own unlinked Player id while teammates may vote it", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-selfid", name: "Olga", email: "osid@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-selfid", name: "Ana", email: "asid@test" } });
    const bobUser = await prisma.user.create({ data: { id: "u-bob-selfid", name: "Bob", email: "bsid@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-selfid", name: "Sam A", email: "ssaid@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-selfid", name: "Sam B", email: "ssb@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Self id", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [ana, bob, sam, samUpper] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob", userId: bobUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } }),
    ]);
    for (const [ep, team, slot] of [[ana.id, "Foxes", 0], [bob.id, "Lions", 0], [sam.id, "Foxes", 1], [samUpper.id, "Lions", 1]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    // Legacy Player row for Ana with no linked account; Ana is linked only
    // via her EventPlayer row.
    const anaPlayer = await prisma.player.create({ data: { eventId: event.id, name: "Ana", userId: null } });

    signIn({ id: bobUser.id, name: "Bob" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: anaPlayer.id }))).status).toBe(200);
    signIn({ id: samUser.id, name: "Sam A" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: samUpper.id }))).status).toBe(200);
    signIn({ id: samUpperUser.id, name: "Sam B" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: sam.id }))).status).toBe(200);
    const before = await prisma.mvpVote.count({ where: { gameHistoryId: history.id } });
    signIn({ id: anaUser.id, name: "Ana" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: anaPlayer.id }))).status).toBe(400);
    expect(await prisma.mvpVote.count({ where: { gameHistoryId: history.id } })).toBe(before);
  });
});

describe("post-game banner for a case-renamed assigned player", () => {
  it("places the renamed viewer on their team, keeping undrawn and pair guards", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-banner-rename", name: "Olga", email: "obr@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-sam-banner", name: "Sam B", email: "sbanner@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Banner rename", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(kickoff.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const samUpper = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    const kim = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim" } });
    for (const [ep, team] of [[samUpper.id, "Foxes"], [kim.id, "Lions"]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot: 0, order: 0, status: "active" },
      });
    }
    await prisma.player.create({ data: { eventId: event.id, name: "Sam", userId: samUpperUser.id } });

    signIn({ id: samUpperUser.id, name: "Sam B" });
    const status = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(status.isPlayer).toBe(true);
    expect(status.viewerTeam).toBe(0);

    // Guards: an undrawn case-variant namesake stays unplaced, and a drawn
    // Sam/SAM pair each land on their own side (second event).
    const samUser = await prisma.user.create({ data: { id: "u-sam-banner2", name: "Sam A", email: "sbanner2@test" } });
    const event2 = await prisma.event.create({
      data: {
        title: "Banner pair", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event2.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game2 = await prisma.game.create({
      data: { createdAt: new Date(kickoff.getTime() - 86_400_000), eventId: event2.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event2.id }, data: { currentGameId: game2.id } });
    const sam = await prisma.eventPlayer.create({ data: { eventId: event2.id, name: "Sam", userId: samUser.id } });
    const samUpper2 = await prisma.eventPlayer.create({ data: { eventId: event2.id, name: "SAM", userId: samUpperUser.id } });
    const kim2 = await prisma.eventPlayer.create({ data: { eventId: event2.id, name: "Kim" } });
    for (const [ep, team, slot] of [[sam.id, "Foxes", 0], [samUpper2.id, null, 1], [kim2.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game2.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    signIn({ id: samUpperUser.id, name: "Sam B" });
    const undrawn = await (await getPostGameStatus(ctx({ id: event2.id }))).json();
    expect(undrawn.isPlayer).toBe(false);
    expect(undrawn.viewerTeam).toBeNull();
    await prisma.gameParticipant.update({ where: { gameId_eventPlayerId: { gameId: game2.id, eventPlayerId: samUpper2.id } }, data: { team: "Lions" } });
    signIn({ id: samUser.id, name: "Sam A" });
    expect((await (await getPostGameStatus(ctx({ id: event2.id }))).json()).viewerTeam).toBe(0);
    signIn({ id: samUpperUser.id, name: "Sam B" });
    const upperStatus = await (await getPostGameStatus(ctx({ id: event2.id }))).json();
    expect(upperStatus.isPlayer).toBe(true);
    expect(upperStatus.viewerTeam).toBe(1);
  });
});

describe("backward chooser does not adopt a later occurrence's Game (blocker 1)", () => {
  const day = 86_400_000;
  const at = (base: Date, offsetMs: number) => new Date(base.getTime() + offsetMs);
  const louSnapshot = JSON.stringify([
    { team: "Foxes", players: [{ name: "Lou", order: 0 }] },
    { team: "Lions", players: [{ name: "Max", order: 0 }] },
  ]);
  const ghostSnapshot = JSON.stringify([
    { team: "Foxes", players: [{ name: "Ghost Gary", order: 0 }] },
    { team: "Lions", players: [{ name: "Phantom Pia", order: 0 }] },
  ]);

  it("an upcoming later Game re-timed before a snapshot predecessor is not adopted there", async () => {
    const t0 = new Date(kickoff.getTime() - 60 * day);
    const w1 = kickoff;
    const w2 = new Date(w1.getTime() + 7 * day);
    const moved3 = new Date(w1.getTime() - 3_600_000);
    const owner = await prisma.user.create({ data: { id: "owner-bwdtheft", name: "Olga", email: "obt@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-bwdtheft", name: "Ana", email: "abt@test" } });
    const louUser = await prisma.user.create({ data: { id: "u-lou-bwdtheft", name: "Lou", email: "lbt@test" } });
    const eveUser = await prisma.user.create({ data: { id: "u-eve-bwdtheft", name: "Eve", email: "ebt@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Backward theft", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
        dateTime: moved3, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history1 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: louSnapshot, createdAt: t0,
      },
    });
    const game2 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w2, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, day),
      },
    });
    const history2 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w2, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: ghostSnapshot, createdAt: at(t0, 10 * day),
      },
    });
    // Week 3's Game, created when week 3 became current (after week 2
    // existed), then re-timed to before week 1 by a kickoff edit.
    const game3 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: moved3, status: "upcoming",
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, 20 * day),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game3.id } });
    const [ana, bob, eve, frank] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Eve", userId: eveUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Frank" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Lou", userId: louUser.id } }),
    ]);
    for (const [gameId, ep, team] of [[game3.id, ana.id, "Foxes"], [game3.id, bob.id, "Lions"], [game2.id, eve.id, "Foxes"], [game2.id, frank.id, "Lions"]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId, eventPlayerId: ep, team, slot: 0, order: 0, status: "active" },
      });
    }
    const ev = { id: event.id, dateTime: moved3, currentGameId: game3.id };
    const h1 = { id: history1.id, dateTime: w1, teamsSnapshot: louSnapshot };
    expect(await isSettledGameParticipant({ sessionUser: { id: anaUser.id, name: "Ana" }, event: ev, latestHistory: h1 })).toBe(false);
    expect(await isSettledGameParticipant({ sessionUser: { id: louUser.id, name: "Lou" }, event: ev, latestHistory: h1 })).toBe(true);
    expect(await isSettledGameParticipant({ sessionUser: { id: eveUser.id, name: "Eve" }, event: ev, latestHistory: h1 })).toBe(false);
    // Week 2 still resolves its own Game at its own time.
    expect(await isSettledGameParticipant({
      sessionUser: { id: eveUser.id, name: "Eve" }, event: ev,
      latestHistory: { id: history2.id, dateTime: w2, teamsSnapshot: ghostSnapshot },
    })).toBe(true);
    const mvp1 = await (await getMvp(ctx({ id: event.id, historyId: history1.id }))).json();
    expect(mvp1.participants.map((p: { name: string }) => p.name)).toEqual(["Lou", "Max"]);
    signIn({ id: anaUser.id, name: "Ana" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);
    const anaList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(anaList.data.find((e: { id: string }) => e.id === history1.id).viewerCanEdit).toBe(false);
    signIn({ id: louUser.id, name: "Lou" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);
  });

  it("the immediate next played Game re-timed before its predecessor is not adopted there", async () => {
    const t0 = new Date(kickoff.getTime() - 60 * day);
    const w1 = kickoff;
    const w2 = new Date(w1.getTime() + 7 * day);
    const moved2 = new Date(w1.getTime() - 3_600_000);
    const owner = await prisma.user.create({ data: { id: "owner-bwdtheft2", name: "Olga", email: "obt2@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-bwdtheft2", name: "Ana", email: "abt2@test" } });
    const louUser = await prisma.user.create({ data: { id: "u-lou-bwdtheft2", name: "Lou", email: "lbt2@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Backward theft played", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
        dateTime: moved2, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history1 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: louSnapshot, createdAt: t0,
      },
    });
    // Week 2's Game (created after week 1 existed), played, then re-timed
    // to before week 1.
    const game2 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: moved2, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, day),
      },
    });
    const history2 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w2, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: ghostSnapshot, createdAt: at(t0, 10 * day),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game2.id } });
    const [ana, bob] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Lou", userId: louUser.id } }),
    ]);
    for (const [ep, team] of [[ana.id, "Foxes"], [bob.id, "Lions"]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game2.id, eventPlayerId: ep, team, slot: 0, order: 0, status: "active" },
      });
    }
    const ev = { id: event.id, dateTime: moved2, currentGameId: game2.id };
    const h1 = { id: history1.id, dateTime: w1, teamsSnapshot: louSnapshot };
    expect(await isSettledGameParticipant({ sessionUser: { id: anaUser.id, name: "Ana" }, event: ev, latestHistory: h1 })).toBe(false);
    expect(await isSettledGameParticipant({ sessionUser: { id: louUser.id, name: "Lou" }, event: ev, latestHistory: h1 })).toBe(true);
    // Week 2 itself still resolves the re-timed Game as the current Game.
    expect(await isSettledGameParticipant({
      sessionUser: { id: anaUser.id, name: "Ana" }, event: ev,
      latestHistory: { id: history2.id, dateTime: w2, teamsSnapshot: ghostSnapshot },
    })).toBe(true);
    const mvp1 = await (await getMvp(ctx({ id: event.id, historyId: history1.id }))).json();
    expect(mvp1.participants.map((p: { name: string }) => p.name)).toEqual(["Lou", "Max"]);
    const mvp2 = await (await getMvp(ctx({ id: event.id, historyId: history2.id }))).json();
    expect(mvp2.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob"]);
    signIn({ id: anaUser.id, name: "Ana" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);
    const anaList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(anaList.data.find((e: { id: string }) => e.id === history1.id).viewerCanEdit).toBe(false);
    expect(anaList.data.find((e: { id: string }) => e.id === history2.id).viewerCanEdit).toBe(true);
  });
});

describe("snapshot-only by-id self-vote through an unlinked legacy Player row (blocker 3)", () => {
  it("refuses the voter's own unlinked Player id by-id while teammates may vote it", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-snapself", name: "Olga", email: "oss@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-snapself", name: "Sam A", email: "sss@test" } });
    const kimUser = await prisma.user.create({ data: { id: "u-kim-snapself", name: "Kim", email: "kss@test" } });
    const next = new Date(Date.now() + 5 * 86_400_000);
    const event = await prisma.event.create({
      data: {
        title: "Snapshot only by-id self vote", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: next, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Sam", order: 0 }, { name: "Kim", order: 1 }] },
          { team: "Lions", players: [{ name: "Lou", order: 0 }] },
        ]),
      },
    });
    const nextGame = await prisma.game.create({
      data: { eventId: event.id, dateTime: next, status: "upcoming", teamOneName: "Foxes", teamTwoName: "Lions" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: nextGame.id } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Lou" } });
    const samPlayer = await prisma.player.create({ data: { eventId: event.id, name: "Sam", userId: null } });

    signIn({ id: samUser.id, name: "Sam A" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: samPlayer.id }))).status).toBe(400);
    expect(await prisma.mvpVote.count({ where: { gameHistoryId: history.id } })).toBe(0);
    signIn({ id: kimUser.id, name: "Kim" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: samPlayer.id }))).status).toBe(200);
    signIn({ id: samUser.id, name: "Sam A" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Kim" }))).status).toBe(200);
  });
});

describe("hasVoted after a successful vote with an unlinked legacy Player row (blocker 4)", () => {
  it("reports true on both readers for Ana while her case-variant namesake stays false", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-hv", name: "Olga", email: "ohv@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-hv", name: "Ana", email: "ahv@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-hv", name: "Sam A", email: "shv@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-hv", name: "Sam B", email: "suhv@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Has voted legacy", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [ana, bob, sam, samUpper] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } }),
    ]);
    for (const [ep, team, slot] of [[ana.id, "Foxes", 0], [bob.id, "Lions", 0], [sam.id, "Foxes", 1], [samUpper.id, "Lions", 1]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    await prisma.player.create({ data: { eventId: event.id, name: "Ana", userId: null } });

    signIn({ id: anaUser.id, name: "Ana" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Bob" }))).status).toBe(200);
    expect((await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json()).hasVoted).toBe(true);
    const anaList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(anaList.data.find((e: { id: string }) => e.id === history.id).mvp.hasVoted).toBe(true);
    const status = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(status.myMvpComplete).toBe(true);

    // Sam votes; his case-variant namesake SAM has not.
    signIn({ id: samUser.id, name: "Sam A" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Bob" }))).status).toBe(200);
    signIn({ id: samUpperUser.id, name: "Sam B" });
    expect((await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json()).hasVoted).toBe(false);
    const upperList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(upperList.data.find((e: { id: string }) => e.id === history.id).mvp.hasVoted).toBe(false);
  });
});

describe("exact-cadence backward reschedule does not steal the predecessor (blocker 1)", () => {
  const day = 86_400_000;
  const at = (base: Date, offsetMs: number) => new Date(base.getTime() + offsetMs);
  const louSnapshot = JSON.stringify([
    { team: "Foxes", players: [{ name: "Lou", order: 0 }] },
    { team: "Lions", players: [{ name: "Max", order: 0 }] },
  ]);
  const ghostSnapshot = JSON.stringify([
    { team: "Foxes", players: [{ name: "Ghost Gary", order: 0 }] },
    { team: "Lions", players: [{ name: "Phantom Pia", order: 0 }] },
  ]);

  it("a later Game re-timed exactly onto a played predecessor is not adopted there", async () => {
    const t0 = new Date(kickoff.getTime() - 60 * day);
    const w1 = kickoff;
    const owner = await prisma.user.create({ data: { id: "owner-exacttheft", name: "Olga", email: "oet@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-exact", name: "Ana", email: "aet@test" } });
    const eveUser = await prisma.user.create({ data: { id: "u-eve-exact", name: "Eve", email: "eet@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Exact theft", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
        dateTime: w1, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    // Production order: G1 created when w1 became current, H1 materialised at
    // settlement; the next occurrence's G2 was created at the advance (after
    // H1 existed), then a kickoff edit moved it back exactly onto w1.
    const game1 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: t0,
      },
    });
    const history1 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: ghostSnapshot, createdAt: at(t0, 2 * day),
      },
    });
    const game2 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, 20 * day),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game2.id } });
    const [ana, bob, eve, frank] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Eve", userId: eveUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Frank" } }),
    ]);
    for (const [gameId, ep, team, slot] of [[game1.id, ana.id, "Foxes", 0], [game1.id, bob.id, "Lions", 0], [game2.id, eve.id, "Foxes", 0], [game2.id, frank.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    const ev = { id: event.id, dateTime: w1, currentGameId: game2.id };
    const h1 = { id: history1.id, dateTime: w1, teamsSnapshot: ghostSnapshot };
    expect(await isSettledGameParticipant({ sessionUser: { id: anaUser.id, name: "Ana" }, event: ev, latestHistory: h1 })).toBe(true);
    expect(await isSettledGameParticipant({ sessionUser: { id: eveUser.id, name: "Eve" }, event: ev, latestHistory: h1 })).toBe(false);
    const mvp1 = await (await getMvp(ctx({ id: event.id, historyId: history1.id }))).json();
    expect(mvp1.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob"]);
    signIn({ id: eveUser.id, name: "Eve" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);
    const eveList = await (await getHistoryList(ctx({ id: event.id }))).json();
    const eveEntry = eveList.data.find((e: { id: string }) => e.id === history1.id);
    expect(eveEntry.viewerCanEdit).toBe(false);
    expect(eveEntry.mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob"]);
    expect((JSON.parse(eveEntry.teamsSnapshot) as Array<{ players: Array<{ name: string }> }>).flatMap((t) => t.players.map((p) => p.name))).toEqual(["Ana", "Bob"]);
    signIn({ id: anaUser.id, name: "Ana" });
    const anaPatch = await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }));
    expect(anaPatch.status).toBe(200);
    // The write itself must land on the chooser's Game (G1), never on the
    // re-timed successor sharing the dateTime: G1 carries the score, G2 is
    // untouched, and the PATCH response serves G1's lineup.
    const anaPatchBody = await anaPatch.json();
    expect((JSON.parse(anaPatchBody.teamsSnapshot) as Array<{ players: Array<{ name: string }> }>).flatMap((t) => t.players.map((p) => p.name))).toEqual(["Ana", "Bob"]);
    expect(await prisma.game.findUniqueOrThrow({ where: { id: game1.id } })).toMatchObject({ scoreOne: 2, scoreTwo: 0 });
    expect(await prisma.game.findUniqueOrThrow({ where: { id: game2.id } })).toMatchObject({ scoreOne: 0, scoreTwo: 0 });
    // Teams and payments dual-writes follow the same mirror.
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", {
      teamsSnapshot: [
        { team: "Foxes", players: [{ name: "Ana", order: 0 }, { name: "Bob", order: 1 }] },
        { team: "Lions", players: [] },
      ],
      paymentsSnapshot: [{ playerName: "Ana", amount: 5, status: "paid" }],
    }))).status).toBe(200);
    const g1Bob = await prisma.gameParticipant.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game1.id, eventPlayerId: bob.id } },
    });
    expect(g1Bob.team).toBe("Foxes");
    const g2Rows = await prisma.gameParticipant.findMany({ where: { gameId: game2.id }, include: { eventPlayer: true } });
    expect(g2Rows.map((r) => [r.eventPlayer.name, r.team])).toEqual(expect.arrayContaining([["Eve", "Foxes"], ["Frank", "Lions"]]));
    expect(g2Rows).toHaveLength(2);
    expect(await prisma.gamePayment.findFirst({ where: { gameId: game1.id } })).toMatchObject({ amount: 5, status: "paid" });
    expect(await prisma.gamePayment.count({ where: { gameId: game2.id } })).toBe(0);
    const anaList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(anaList.data.find((e: { id: string }) => e.id === history1.id).viewerCanEdit).toBe(true);
  });

  it("a later Game re-timed exactly onto a snapshot-only predecessor is not adopted there", async () => {
    const t0 = new Date(kickoff.getTime() - 60 * day);
    const w1 = kickoff;
    const w2 = new Date(w1.getTime() + 7 * day);
    const owner = await prisma.user.create({ data: { id: "owner-exactsnap", name: "Olga", email: "oes@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-exactsnap", name: "Ana", email: "aes@test" } });
    const louUser = await prisma.user.create({ data: { id: "u-lou-exactsnap", name: "Lou", email: "les@test" } });
    const eveUser = await prisma.user.create({ data: { id: "u-eve-exactsnap", name: "Eve", email: "ees@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Exact snapshot theft", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
        dateTime: w1, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history1 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: louSnapshot, createdAt: t0,
      },
    });
    const game2 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w2, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, day),
      },
    });
    const history2 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w2, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: ghostSnapshot, createdAt: at(t0, 10 * day),
      },
    });
    const game3 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, 20 * day),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game3.id } });
    const [ana, bob, eve, frank] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Eve", userId: eveUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Frank" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Lou", userId: louUser.id } }),
    ]);
    for (const [gameId, ep, team] of [[game3.id, ana.id, "Foxes"], [game3.id, bob.id, "Lions"], [game2.id, eve.id, "Foxes"], [game2.id, frank.id, "Lions"]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId, eventPlayerId: ep, team, slot: 0, order: 0, status: "active" },
      });
    }
    const ev = { id: event.id, dateTime: w1, currentGameId: game3.id };
    const h1 = { id: history1.id, dateTime: w1, teamsSnapshot: louSnapshot };
    expect(await isSettledGameParticipant({ sessionUser: { id: anaUser.id, name: "Ana" }, event: ev, latestHistory: h1 })).toBe(false);
    expect(await isSettledGameParticipant({ sessionUser: { id: louUser.id, name: "Lou" }, event: ev, latestHistory: h1 })).toBe(true);
    // Week 2 still resolves its own Game at its own time.
    expect(await isSettledGameParticipant({
      sessionUser: { id: eveUser.id, name: "Eve" }, event: ev,
      latestHistory: { id: history2.id, dateTime: w2, teamsSnapshot: ghostSnapshot },
    })).toBe(true);
    const mvp1 = await (await getMvp(ctx({ id: event.id, historyId: history1.id }))).json();
    expect(mvp1.participants.map((p: { name: string }) => p.name)).toEqual(["Lou", "Max"]);
    signIn({ id: anaUser.id, name: "Ana" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);
    const anaList = await (await getHistoryList(ctx({ id: event.id }))).json();
    const anaEntry = anaList.data.find((e: { id: string }) => e.id === history1.id);
    expect(anaEntry.viewerCanEdit).toBe(false);
    expect((JSON.parse(anaEntry.teamsSnapshot) as Array<{ players: Array<{ name: string }> }>).flatMap((t) => t.players.map((p) => p.name))).toEqual(["Lou", "Max"]);
  });
});

describe("changing a vote after a linked Player row appears (blocker 2)", () => {
  it("keeps exactly one vote row and moves the tally to the new choice", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-voteswap2", name: "Olga", email: "ovs2@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-voteswap2", name: "Ana", email: "avs2@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Vote swap linking", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const game = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: new Date(kickoff.getTime() - 86_400_000),
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
        createdAt: new Date(kickoff.getTime() - 3_600_000),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [ana, bob, cara] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Cara" } }),
    ]);
    for (const [ep, team, slot] of [[ana.id, "Foxes", 0], [bob.id, "Lions", 0], [cara.id, "Foxes", 1]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }

    signIn({ id: anaUser.id, name: "Ana" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Bob" }))).status).toBe(200);
    // A linked Player row for Ana appears (roster add / priority confirm) with
    // no vote rewrite, so the next vote is stored under a different key.
    await prisma.player.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Cara" }))).status).toBe(200);

    const rows = await prisma.mvpVote.findMany({ where: { gameHistoryId: history.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].votedForName).toBe("Cara");
    const mvp = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    expect(mvp.participants.find((p: { name: string }) => p.name === "Bob").voteCount).toBe(0);
    expect(mvp.participants.find((p: { name: string }) => p.name === "Cara").voteCount).toBe(1);
  });
});

describe("post-game banner for an undrawn namesake with a legacy Player row (blocker 5)", () => {
  it("leaves viewerTeam null for undrawn SAM whose linked legacy row is spelled Sam", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-bannerundrawn", name: "Olga", email: "obu@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-bu", name: "Sam A", email: "sbu@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-bu", name: "Sam B", email: "subu@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Banner undrawn legacy", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(kickoff.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const sam = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } });
    const samUpper = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    const kim = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim" } });
    for (const [ep, team, slot] of [[sam.id, "Foxes", 0], [samUpper.id, null, 1], [kim.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    // The legacy row a case rename leaves behind, linked to SAM's account.
    await prisma.player.create({ data: { eventId: event.id, name: "Sam", userId: samUpperUser.id } });

    signIn({ id: samUpperUser.id, name: "Sam B" });
    const undrawn = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(undrawn.isPlayer).toBe(false);
    expect(undrawn.viewerTeam).toBeNull();
    signIn({ id: samUser.id, name: "Sam A" });
    const drawn = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(drawn.isPlayer).toBe(true);
    expect(drawn.viewerTeam).toBe(0);
  });
});

describe("advance-snapshot occurrence does not adopt the successor re-timed onto its time (blocker 2)", () => {
  const day = 86_400_000;
  const at = (base: Date, offsetMs: number) => new Date(base.getTime() + offsetMs);

  it("seats the outgoing Game's players, never the successor's, in production advance order", async () => {
    const t0 = new Date(kickoff.getTime() - 60 * day);
    const w1 = kickoff;
    const owner = await prisma.user.create({ data: { id: "owner-advthes", name: "Olga", email: "oat@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-advthes", name: "Ana", email: "aat@test" } });
    const eveUser = await prisma.user.create({ data: { id: "u-eve-advthes", name: "Eve", email: "eat@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Advance theft", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
        dateTime: w1, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    // Production advance order: w1's own Game first; at the advance the
    // successor Game is created and only then is the outgoing snapshot
    // history materialised — so the successor's createdAt precedes the
    // snapshot history's, and a kickoff edit then re-times the successor
    // exactly onto w1.
    const game1 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: t0,
      },
    });
    const game2 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, 5 * day),
      },
    });
    const snap = JSON.stringify([
      { team: "Foxes", players: [{ name: "Ana", order: 0 }] },
      { team: "Lions", players: [{ name: "Bob", order: 0 }] },
    ]);
    const historyAdv = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: snap, createdAt: at(t0, 10 * day),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game2.id } });
    const [ana, bob, eve, frank] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Eve", userId: eveUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Frank" } }),
    ]);
    for (const [gameId, ep, team, slot] of [[game1.id, ana.id, "Foxes", 0], [game1.id, bob.id, "Lions", 0], [game2.id, eve.id, "Foxes", 0], [game2.id, frank.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    const ev = { id: event.id, dateTime: w1, currentGameId: game2.id };
    const h = { id: historyAdv.id, dateTime: w1, teamsSnapshot: snap };
    expect(await isSettledGameParticipant({ sessionUser: { id: anaUser.id, name: "Ana" }, event: ev, latestHistory: h })).toBe(true);
    expect(await isSettledGameParticipant({ sessionUser: { id: eveUser.id, name: "Eve" }, event: ev, latestHistory: h })).toBe(false);
    const mvp = await (await getMvp(ctx({ id: event.id, historyId: historyAdv.id }))).json();
    expect(mvp.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob"]);
    signIn({ id: eveUser.id, name: "Eve" });
    expect((await patchHistory(ctx({ id: event.id, historyId: historyAdv.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);
    const eveList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(eveList.data.find((e: { id: string }) => e.id === historyAdv.id).viewerCanEdit).toBe(false);
    signIn({ id: anaUser.id, name: "Ana" });
    expect((await patchHistory(ctx({ id: event.id, historyId: historyAdv.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);
    expect(await prisma.game.findUniqueOrThrow({ where: { id: game2.id } })).toMatchObject({ scoreOne: 0, scoreTwo: 0 });
  });
});

describe("backfilled Games resolve in backfill creation order (blocker 3)", () => {
  const day = 86_400_000;
  const at = (base: Date, offsetMs: number) => new Date(base.getTime() + offsetMs);

  it("seats the drawn player from the durable roll and refuses the undrawn namesake", async () => {
    const t0 = new Date(kickoff.getTime() - 60 * day);
    const w1 = kickoff;
    const w2 = new Date(w1.getTime() + 7 * day);
    const w3 = new Date(w2.getTime() + 7 * day);
    const owner = await prisma.user.create({ data: { id: "owner-bf", name: "Olga", email: "obf@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-bf", name: "Sam A", email: "sbf@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-bf", name: "Sam B", email: "subf@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Backfilled", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
        dateTime: w3, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const snap = JSON.stringify([
      { team: "Foxes", players: [{ name: "Sam", order: 0 }] },
      { team: "Lions", players: [{ name: "Kim", order: 0 }] },
    ]);
    const history1 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: snap, createdAt: t0,
      },
    });
    const history2 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w2, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: snap, createdAt: at(t0, 10 * day),
      },
    });
    // A live upcoming Game for the current occurrence already exists when the
    // expand sweep runs: the backfilled Games are created after both
    // histories (and after that live Game), in occurrence order, with
    // participants drawn from each snapshot.
    const game3 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w3, status: "upcoming",
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, day),
      },
    });
    const game1 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, 30 * day),
      },
    });
    const game2 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w2, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, 31 * day),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game3.id } });
    const sam = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } });
    const kim = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim" } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    for (const [gameId, ep, team, slot] of [[game1.id, sam.id, "Foxes", 0], [game1.id, kim.id, "Lions", 0], [game2.id, sam.id, "Foxes", 0], [game2.id, kim.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    const ev = { id: event.id, dateTime: w3, currentGameId: game3.id };
    for (const h of [
      { id: history1.id, dateTime: w1, teamsSnapshot: snap },
      { id: history2.id, dateTime: w2, teamsSnapshot: snap },
    ]) {
      expect(await isSettledGameParticipant({ sessionUser: { id: samUser.id, name: "Sam A" }, event: ev, latestHistory: h })).toBe(true);
      expect(await isSettledGameParticipant({ sessionUser: { id: samUpperUser.id, name: "Sam B" }, event: ev, latestHistory: h })).toBe(false);
    }
    const mvp1 = await (await getMvp(ctx({ id: event.id, historyId: history1.id }))).json();
    expect(mvp1.participants.map((p: { name: string }) => p.name)).toEqual(["Sam", "Kim"]);
    signIn({ id: samUpperUser.id, name: "Sam B" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);
    signIn({ id: samUser.id, name: "Sam A" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);
  });
});

describe("final current-Game adoption carries the creation guard (blocker 4)", () => {
  const day = 86_400_000;
  const at = (base: Date, offsetMs: number) => new Date(base.getTime() + offsetMs);

  it("never hands a later-created current Game to the latest snapshot-only occurrence", async () => {
    const t0 = new Date(kickoff.getTime() - 60 * day);
    const w1 = kickoff;
    const w2 = new Date(w1.getTime() + 7 * day);
    const owner = await prisma.user.create({ data: { id: "owner-final", name: "Olga", email: "ofi@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-final", name: "Ana", email: "afi@test" } });
    const louUser = await prisma.user.create({ data: { id: "u-lou-final", name: "Lou", email: "lfi@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Final branch", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
        dateTime: w1, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const snap = JSON.stringify([
      { team: "Foxes", players: [{ name: "Lou", order: 0 }] },
      { team: "Lions", players: [{ name: "Max", order: 0 }] },
    ]);
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: snap, createdAt: t0,
      },
    });
    const history2 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w2, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: snap, createdAt: at(t0, 10 * day),
      },
    });
    // A later occurrence's Game, created after H2 existed, re-timed to w1 as
    // the played current Game with the Event moved to w1. No Game sits at w2.
    const game3 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, 20 * day),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game3.id } });
    const [ana, bob] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Lou", userId: louUser.id } }),
    ]);
    for (const [ep, team, slot] of [[ana.id, "Foxes", 0], [bob.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game3.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    const ev = { id: event.id, dateTime: w1, currentGameId: game3.id };
    const h2 = { id: history2.id, dateTime: w2, teamsSnapshot: snap };
    expect(await isSettledGameParticipant({ sessionUser: { id: anaUser.id, name: "Ana" }, event: ev, latestHistory: h2 })).toBe(false);
    expect(await isSettledGameParticipant({ sessionUser: { id: louUser.id, name: "Lou" }, event: ev, latestHistory: h2 })).toBe(true);
    const mvp2 = await (await getMvp(ctx({ id: event.id, historyId: history2.id }))).json();
    expect(mvp2.participants.map((p: { name: string }) => p.name)).toEqual(["Lou", "Max"]);
    signIn({ id: anaUser.id, name: "Ana" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history2.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);
    const anaList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(anaList.data.find((e: { id: string }) => e.id === history2.id).viewerCanEdit).toBe(false);
  });
});

describe("drawn Sam/SAM pair with SAM's legacy Sam Player row (blocker 5)", () => {
  it("offers Sam's own EventPlayer id, lets SAM vote for Sam, and awards Sam in My Stats", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-compound", name: "Olga", email: "oco@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-compound", name: "Sam A", email: "sco@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-compound", name: "Sam B", email: "subco@test" } });
    const kimUser = await prisma.user.create({ data: { id: "u-kim-compound", name: "Kim", email: "kco@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Compound", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [sam, samUpper, kim] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } }),
    ]);
    for (const [ep, team, slot] of [[sam.id, "Foxes", 0], [samUpper.id, "Lions", 0], [kim.id, "Foxes", 1]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    // SAM's pre-rename legacy Player row, still spelled Sam and linked to B.
    await prisma.player.create({ data: { eventId: event.id, name: "Sam", userId: samUpperUser.id } });
    await prisma.playerRating.create({
      data: { eventId: event.id, userId: samUser.id, name: "Sam", rating: 1500, gamesPlayed: 1, wins: 1, draws: 0, losses: 0 },
    });

    const ballot = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    const samEntry = ballot.participants.find((p: { name: string }) => p.name === "Sam");
    expect(samEntry.id).toBe(sam.id);

    signIn({ id: samUpperUser.id, name: "Sam B" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: samEntry.id }))).status).toBe(200);
    signIn({ id: kimUser.id, name: "Kim" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: samEntry.id }))).status).toBe(200);

    const after = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    expect(after.participants.find((p: { name: string }) => p.name === "Sam").voteCount).toBe(2);
    expect(after.mvp[0].playerName).toBe("Sam");

    signIn({ id: samUser.id, name: "Sam A" });
    const stats = await (await getMeStats(ctx({}))).json();
    expect(stats.summary.totalMvpAwards).toBe(1);
    expect(stats.events.find((e: { eventId: string }) => e.eventId === event.id)?.mvpAwards).toBe(1);
  });
});

describe("post-game banner for a drawn Sam/SAM pair with SAM's legacy row (blocker 6)", () => {
  it("places each drawn player on their own side", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-bannercompound", name: "Olga", email: "obc@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-bannercompound", name: "Sam A", email: "sbc@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-bannercompound", name: "Sam B", email: "subc@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Banner compound", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(kickoff.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [sam, samUpper] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } }),
    ]);
    for (const [ep, team, slot] of [[sam.id, "Foxes", 0], [samUpper.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    // SAM's pre-rename legacy Player row.
    await prisma.player.create({ data: { eventId: event.id, name: "Sam", userId: samUpperUser.id } });

    signIn({ id: samUpperUser.id, name: "Sam B" });
    const upper = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(upper.isPlayer).toBe(true);
    expect(upper.viewerTeam).toBe(1);
    signIn({ id: samUser.id, name: "Sam A" });
    const lower = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(lower.isPlayer).toBe(true);
    expect(lower.viewerTeam).toBe(0);
  });
});

describe("a sole backfill-shaped candidate that is the next occurrence's Game (blocker 1)", () => {
  const day = 86_400_000;
  const at = (base: Date, offsetMs: number) => new Date(base.getTime() + offsetMs);

  it("never lets one Game resolve for two occurrences", async () => {
    const t0 = new Date(kickoff.getTime() - 60 * day);
    const w1 = kickoff;
    const w2 = new Date(w1.getTime() + 7 * day);
    const owner = await prisma.user.create({ data: { id: "owner-doubleadopt", name: "Olga", email: "oda@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-doubleadopt", name: "Ana", email: "ada@test" } });
    const louUser = await prisma.user.create({ data: { id: "u-lou-doubleadopt", name: "Lou", email: "lda@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Double adoption", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
        dateTime: w1, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const louSnapshot = JSON.stringify([
      { team: "Foxes", players: [{ name: "Lou", order: 0 }] },
      { team: "Lions", players: [{ name: "Max", order: 0 }] },
    ]);
    const anaSnapshot = JSON.stringify([
      { team: "Foxes", players: [{ name: "Ana", order: 0 }] },
      { team: "Lions", players: [{ name: "Bob", order: 0 }] },
    ]);
    // Legacy H1 at w1: no Game of its own, score 2-1, created t0.
    const history1 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 2, scoreTwo: 1,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: louSnapshot, createdAt: t0,
      },
    });
    // The next occurrence's played Game at w2, created after H1, with the
    // same 2-1 scoreline; its history H2 materialised after it.
    const game = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w2, status: "played", scoreOne: 2, scoreTwo: 1,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, 20 * day),
      },
    });
    const history2 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w2, status: "played", scoreOne: 2, scoreTwo: 1,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: anaSnapshot, createdAt: at(t0, 21 * day),
      },
    });
    // The owner edits the kickoff exactly one cadence back: the current Game
    // and the Event move together to w1. No intermediate Game exists.
    await prisma.game.update({ where: { id: game.id }, data: { dateTime: w1 } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [ana, bob] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Lou", userId: louUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Max" } }),
    ]);
    for (const [ep, team] of [[ana.id, "Foxes"], [bob.id, "Lions"]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot: 0, order: 0, status: "active" },
      });
    }
    await prisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: ana.id, playerName: "Ana", amount: 5, status: "pending" },
    });

    const ev = { id: event.id, dateTime: w1, currentGameId: game.id };
    const h1 = { id: history1.id, dateTime: w1, teamsSnapshot: louSnapshot };
    const h2 = { id: history2.id, dateTime: w2, teamsSnapshot: anaSnapshot };
    // H1 keeps its snapshot seat; H2 still resolves the re-timed Game.
    expect(await isSettledGameParticipant({ sessionUser: { id: louUser.id, name: "Lou" }, event: ev, latestHistory: h1 })).toBe(true);
    expect(await isSettledGameParticipant({ sessionUser: { id: anaUser.id, name: "Ana" }, event: ev, latestHistory: h1 })).toBe(false);
    expect(await isSettledGameParticipant({ sessionUser: { id: anaUser.id, name: "Ana" }, event: ev, latestHistory: h2 })).toBe(true);
    const mvp1 = await (await getMvp(ctx({ id: event.id, historyId: history1.id }))).json();
    expect(mvp1.participants.map((p: { name: string }) => p.name)).toEqual(["Lou", "Max"]);
    const mvp2 = await (await getMvp(ctx({ id: event.id, historyId: history2.id }))).json();
    expect(mvp2.participants.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bob"]);

    signIn({ id: anaUser.id, name: "Ana" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 3, scoreTwo: 1 }))).status).toBe(403);
    const anaList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(anaList.data.find((e: { id: string }) => e.id === history1.id).viewerCanEdit).toBe(false);

    signIn({ id: louUser.id, name: "Lou" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", {
      scoreOne: 3, scoreTwo: 1,
      teamsSnapshot: [
        { team: "Foxes", players: [{ name: "Lou", order: 0 }] },
        { team: "Lions", players: [{ name: "Max", order: 0 }] },
      ],
      paymentsSnapshot: [{ playerName: "Lou", amount: 5, status: "paid" }],
    }))).status).toBe(200);
    // The PATCH mirrored to the history only: the next occurrence's Game,
    // its participants and its payments are untouched.
    expect(await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).toMatchObject({ scoreOne: 2, scoreTwo: 1 });
    const rows = await prisma.gameParticipant.findMany({ where: { gameId: game.id }, include: { eventPlayer: true } });
    expect(rows.map((r) => [r.eventPlayer.name, r.team]).sort()).toEqual([["Ana", "Foxes"], ["Bob", "Lions"]]);
    expect(await prisma.gamePayment.findMany({ where: { gameId: game.id } })).toMatchObject([
      { playerName: "Ana", amount: 5, status: "pending" },
    ]);
  });
});

describe("post-game banner payment roll when the chooser resolves none (blocker 2)", () => {
  const day = 86_400_000;
  const at = (base: Date, offsetMs: number) => new Date(base.getTime() + offsetMs);

  it("follows the snapshot, never the excluded successor's roll", async () => {
    const t0 = new Date(kickoff.getTime() - 60 * day);
    const w1 = kickoff;
    const w2 = new Date(w1.getTime() + 7 * day);
    const owner = await prisma.user.create({ data: { id: "owner-bannerpay", name: "Olga", email: "obp@test" } });
    const louUser = await prisma.user.create({ data: { id: "u-lou-bannerpay", name: "Lou", email: "lbp@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-bannerpay", name: "Ana", email: "abp@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Banner payments", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: false,
        dateTime: w2, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const paidSnapshot = JSON.stringify([
      { playerName: "Lou", amount: 5, status: "paid" },
      { playerName: "Max", amount: 5, status: "paid" },
    ]);
    // Snapshot-only latest history at w1, all paid in its frozen snapshot.
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 2, scoreTwo: 1,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Lou", order: 0 }] },
          { team: "Lions", players: [{ name: "Max", order: 0 }] },
        ]),
        paymentsSnapshot: paidSnapshot, createdAt: t0,
      },
    });
    // An intermediate upcoming Game at w2...
    const intermediate = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w2, status: "upcoming",
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, day),
      },
    });
    // ...and a successor re-timed exactly onto w1 carrying an unpaid roll
    // and a mismatched roster. The chooser resolves none for w1.
    const successor = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w1, status: "upcoming", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, 20 * day),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: intermediate.id } });
    const [lou, max, ana, bob] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Lou", userId: louUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Max" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
    ]);
    for (const [ep, team] of [[ana.id, "Foxes"], [bob.id, "Lions"]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: successor.id, eventPlayerId: ep, team, slot: 0, order: 0, status: "active" },
      });
    }
    await prisma.gamePayment.create({
      data: { gameId: successor.id, eventPlayerId: ana.id, playerName: "Ana", amount: 5, status: "pending" },
    });
    void lou; void max;

    signIn({ id: louUser.id, name: "Lou" });
    const status = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(status.isPlayer).toBe(true);
    expect(status.viewerTeam).toBe(0);
    expect(status.allPaid).toBe(true);
    expect(status.hasPendingPastPayments).toBe(false);
    expect(status.paymentsSnapshot).toEqual([
      { playerName: "Lou", amount: 5, status: "paid" },
      { playerName: "Max", amount: 5, status: "paid" },
    ]);
    expect(status.paidAggregate).toEqual({ paidCount: 2, totalCount: 2 });
  });
});

describe("a vote by SAM's legacy Sam Player id in the drawn pair (blocker 3)", () => {
  it("tallies to SAM on the ballot and the card and awards B in My Stats", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-legacyvote", name: "Olga", email: "olv@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-legacyvote", name: "Sam A", email: "slv@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-legacyvote", name: "Sam B", email: "sulv@test" } });
    const kimUser = await prisma.user.create({ data: { id: "u-kim-legacyvote", name: "Kim", email: "klv@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Legacy vote", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [sam, samUpper, kim] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } }),
    ]);
    for (const [ep, team, slot] of [[sam.id, "Foxes", 0], [samUpper.id, "Lions", 0], [kim.id, "Foxes", 1]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    // SAM's pre-rename legacy Player row, still spelled Sam and linked to B.
    const legacySam = await prisma.player.create({ data: { eventId: event.id, name: "Sam", userId: samUpperUser.id } });
    await prisma.playerRating.create({
      data: { eventId: event.id, userId: samUpperUser.id, name: "SAM", rating: 1500, gamesPlayed: 1, wins: 0, draws: 0, losses: 1 },
    });

    // SAM voting by his own legacy id is a self-vote.
    signIn({ id: samUpperUser.id, name: "Sam B" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: legacySam.id }))).status).toBe(400);

    signIn({ id: kimUser.id, name: "Kim" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: legacySam.id }))).status).toBe(200);

    const ballot = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    expect(ballot.participants.find((p: { name: string }) => p.name === "SAM").voteCount).toBe(1);
    expect(ballot.participants.find((p: { name: string }) => p.name === "Sam").voteCount).toBe(0);
    expect(ballot.mvp).toHaveLength(1);
    expect(ballot.mvp[0].playerName).toBe("SAM");
    expect(ballot.mvp[0].voteCount).toBe(1);

    const list = await (await getHistoryList(ctx({ id: event.id }))).json();
    const card = list.data.find((e: { id: string }) => e.id === history.id).mvp;
    expect(card.participants.find((p: { name: string }) => p.name === "SAM").voteCount).toBe(1);
    expect(card.participants.find((p: { name: string }) => p.name === "Sam").voteCount).toBe(0);
    expect(card.mvp[0].playerName).toBe("SAM");

    signIn({ id: samUpperUser.id, name: "Sam B" });
    const stats = await (await getMeStats(ctx({}))).json();
    expect(stats.summary.totalMvpAwards).toBe(1);
    expect(stats.events.find((e: { eventId: string }) => e.eventId === event.id)?.mvpAwards).toBe(1);
  });

  it("tallies to the snapshot entry when the legacy row's account is not on that ballot", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-snaplegacy", name: "Olga", email: "osl2@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-snaplegacy", name: "Sam A", email: "sssl@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-snaplegacy", name: "Sam B", email: "susl@test" } });
    const kimUser = await prisma.user.create({ data: { id: "u-kim-snaplegacy", name: "Kim", email: "ksl@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Snapshot legacy vote", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    // Snapshot-only occurrence: the ballot names Sam and Kim, no Game row.
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Sam", order: 0 }, { name: "Kim", order: 1 }] },
          { team: "Lions", players: [{ name: "Rob", order: 0 }] },
        ]),
      },
    });
    await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } }),
    ]);
    // SAM's pre-rename legacy Player row, resurrected as a vote target by id.
    const legacySam = await prisma.player.create({ data: { eventId: event.id, name: "Sam", userId: samUpperUser.id } });
    await prisma.playerRating.create({
      data: { eventId: event.id, userId: samUser.id, name: "Sam", rating: 1500, gamesPlayed: 1, wins: 1, draws: 0, losses: 0 },
    });

    signIn({ id: kimUser.id, name: "Kim" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: legacySam.id }))).status).toBe(200);

    const ballot = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    expect(ballot.participants.find((p: { name: string }) => p.name === "Sam").voteCount).toBe(1);
    expect(ballot.mvp[0].playerName).toBe("Sam");

    signIn({ id: samUser.id, name: "Sam A" });
    const stats = await (await getMeStats(ctx({}))).json();
    expect(stats.summary.totalMvpAwards).toBe(1);
  });
});

describe("drawn Sam's ballot entry when Sam's EventPlayer is unlinked (blocker 4)", () => {
  it("offers Sam's own EventPlayer id, tallies there, and awards nobody linked", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-unlinked", name: "Olga", email: "oun@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-unlinked", name: "Sam B", email: "subu@test" } });
    const kimUser = await prisma.user.create({ data: { id: "u-kim-unlinked", name: "Kim", email: "ku@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Unlinked Sam", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [sam, samUpper, kim] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } }),
    ]);
    for (const [ep, team, slot] of [[sam.id, "Foxes", 0], [samUpper.id, "Lions", 0], [kim.id, "Foxes", 1]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    // SAM's pre-rename legacy Player row; no Player row exists for Sam.
    const legacySam = await prisma.player.create({ data: { eventId: event.id, name: "Sam", userId: samUpperUser.id } });
    await prisma.playerRating.create({
      data: { eventId: event.id, userId: samUpperUser.id, name: "SAM", rating: 1500, gamesPlayed: 1, wins: 0, draws: 0, losses: 1 },
    });

    const ballot = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    const samEntry = ballot.participants.find((p: { name: string }) => p.name === "Sam");
    expect(samEntry.id).toBe(sam.id);
    expect(samEntry.id).not.toBe(legacySam.id);

    // SAM may vote for Sam by Sam's offered id — it is not SAM's own row.
    signIn({ id: samUpperUser.id, name: "Sam B" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: samEntry.id }))).status).toBe(200);
    signIn({ id: kimUser.id, name: "Kim" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForPlayerId: samEntry.id }))).status).toBe(200);

    const after = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    expect(after.participants.find((p: { name: string }) => p.name === "Sam").voteCount).toBe(2);
    expect(after.participants.find((p: { name: string }) => p.name === "SAM").voteCount).toBe(0);
    expect(after.mvp[0].playerName).toBe("Sam");

    // Sam's win is not awarded to SAM's account.
    signIn({ id: samUpperUser.id, name: "Sam B" });
    const stats = await (await getMeStats(ctx({}))).json();
    expect(stats.summary.totalMvpAwards).toBe(0);
  });
});

describe("snapshot bridge does not seat an undrawn case-variant namesake (blocker 1)", () => {
  const day = 86_400_000;
  const at = (base: Date, offsetMs: number) => new Date(base.getTime() + offsetMs);
  const samSnapshot = JSON.stringify([
    { team: "Foxes", players: [{ name: "Sam", order: 0 }] },
    { team: "Lions", players: [{ name: "Max", order: 0 }] },
  ]);
  const ghostSnapshot = JSON.stringify([
    { team: "Foxes", players: [{ name: "Ghost Gary", order: 0 }] },
    { team: "Lions", players: [{ name: "Phantom Pia", order: 0 }] },
  ]);

  it("refuses SAM on the snapshot-only predecessor while exact-case Sam passes", async () => {
    const t0 = new Date(kickoff.getTime() - 60 * day);
    const w1 = kickoff;
    const w2 = new Date(w1.getTime() + 7 * day);
    const owner = await prisma.user.create({ data: { id: "owner-bridge", name: "Olga", email: "obr@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-bridge", name: "Sam A", email: "sbr@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-bridge", name: "Sam B", email: "subr@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Bridge namesake", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
        dateTime: w1, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history1 = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: samSnapshot, createdAt: t0,
      },
    });
    const game2 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w2, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, day),
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: w2, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: ghostSnapshot, createdAt: at(t0, 10 * day),
      },
    });
    // The later occurrence's Game (SAM drawn) re-timed exactly onto w1: the
    // chooser refuses it for H1, so H1 stays on the snapshot bridge.
    const game3 = await prisma.game.create({
      data: {
        eventId: event.id, dateTime: w1, status: "played", scoreOne: 0, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", createdAt: at(t0, 20 * day),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game3.id } });
    const [, samUpper, rob] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Rob" } }),
    ]);
    for (const [gameId, ep, team] of [[game3.id, samUpper.id, "Foxes"], [game3.id, rob.id, "Lions"], [game2.id, rob.id, "Foxes"]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId, eventPlayerId: ep, team, slot: 0, order: 0, status: "active" },
      });
    }
    // SAM's pre-rename legacy Player row, still spelled Sam: it must not seat
    // him on the snapshot Sam either.
    await prisma.player.create({ data: { eventId: event.id, name: "Sam", userId: samUpperUser.id } });

    const ev = { id: event.id, dateTime: w1, currentGameId: game3.id };
    const h1 = { id: history1.id, dateTime: w1, teamsSnapshot: samSnapshot };
    expect(await isSettledGameParticipant({ sessionUser: { id: samUpperUser.id, name: "Sam B" }, event: ev, latestHistory: h1 })).toBe(false);
    expect(await isSettledGameParticipant({ sessionUser: { id: samUser.id, name: "Sam A" }, event: ev, latestHistory: h1 })).toBe(true);
    const occurrence = { key: history1.id, event: ev, latestHistory: h1 };
    expect((await settledGameEditorsByOccurrence([occurrence], samUpperUser.id)).get(history1.id)).toBe(false);
    expect((await settledGameEditorsByOccurrence([occurrence], samUser.id)).get(history1.id)).toBe(true);
    expect((await settledGameEligibleVotersByOccurrence([occurrence])).get(history1.id)).toBe(1);
    expect(await settledGamePlayer({ sessionUser: { id: samUpperUser.id, name: "Sam B" }, event: ev, latestHistory: h1 })).toBeNull();

    const mvp1 = await (await getMvp(ctx({ id: event.id, historyId: history1.id }))).json();
    expect(mvp1.participants.map((p: { name: string }) => p.name)).toEqual(["Sam", "Max"]);

    signIn({ id: samUpperUser.id, name: "Sam B" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);
    const samUpperList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(samUpperList.data.find((e: { id: string }) => e.id === history1.id).viewerCanEdit).toBe(false);

    signIn({ id: samUser.id, name: "Sam A" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history1.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);
    const samList = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(samList.data.find((e: { id: string }) => e.id === history1.id).viewerCanEdit).toBe(true);
  });

  it("refuses SAM's vote on a latest snapshot-only history while Sam's lands", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-bridgevote", name: "Olga", email: "obv@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-bridgevote", name: "Sam A", email: "sbv@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-bridgevote", name: "Sam B", email: "subv@test" } });
    const next = new Date(Date.now() + 5 * 86_400_000);
    const event = await prisma.event.create({
      data: {
        title: "Bridge vote namesake", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
        dateTime: next, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: samSnapshot,
      },
    });
    const nextGame = await prisma.game.create({
      data: { eventId: event.id, dateTime: next, status: "upcoming", teamOneName: "Foxes", teamTwoName: "Lions" },
    });
    const samUpper = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    await prisma.gameParticipant.create({
      data: { gameId: nextGame.id, eventPlayerId: samUpper.id, team: "Foxes", slot: 0, order: 0, status: "active" },
    });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Max" } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: nextGame.id } });

    signIn({ id: samUpperUser.id, name: "Sam B" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Max" }))).status).toBe(403);
    expect(await prisma.mvpVote.count({ where: { gameHistoryId: history.id } })).toBe(0);

    signIn({ id: samUser.id, name: "Sam A" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Max" }))).status).toBe(200);
    expect(await prisma.mvpVote.count({ where: { gameHistoryId: history.id } })).toBe(1);
  });

  it("still seats the renamed-only SAM when he is the event's only sam row", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-bridgerename", name: "Olga", email: "obrn@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-bridgerename", name: "Sam C", email: "subrn@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Bridge rename only", location: "Pitch", ownerId: owner.id, isRecurring: true, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: samSnapshot,
      },
    });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Max" } });

    const ev = { id: event.id, dateTime: kickoff, currentGameId: null };
    const h = { id: history.id, dateTime: kickoff, teamsSnapshot: samSnapshot };
    expect(await isSettledGameParticipant({ sessionUser: { id: samUpperUser.id, name: "Sam C" }, event: ev, latestHistory: h })).toBe(true);
    const occurrence = { key: history.id, event: ev, latestHistory: h };
    expect((await settledGameEditorsByOccurrence([occurrence], samUpperUser.id)).get(history.id)).toBe(true);

    signIn({ id: samUpperUser.id, name: "Sam C" });
    expect((await patchHistory(ctx({ id: event.id, historyId: history.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(200);
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Max" }))).status).toBe(200);
    const list = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(list.data.find((e: { id: string }) => e.id === history.id).viewerCanEdit).toBe(true);
  });
});

describe("a pre-fix vote stored under a legacy Player id tallies on the ballot (blocker 2)", () => {
  it("tallies to SAM in the drawn pair on both readers and awards B in My Stats", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-prefixvote", name: "Olga", email: "opv@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-prefixvote", name: "Sam A", email: "spv@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-prefixvote", name: "Sam B", email: "supv@test" } });
    const kimUser = await prisma.user.create({ data: { id: "u-kim-prefixvote", name: "Kim", email: "kpv@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Pre-fix legacy vote", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [sam, samUpper, kim] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } }),
    ]);
    for (const [ep, team, slot] of [[sam.id, "Foxes", 0], [samUpper.id, "Lions", 0], [kim.id, "Foxes", 1]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    const legacySam = await prisma.player.create({ data: { eventId: event.id, name: "Sam", userId: samUpperUser.id } });
    await prisma.playerRating.create({
      data: { eventId: event.id, userId: samUpperUser.id, name: "SAM", rating: 1500, gamesPlayed: 1, wins: 0, draws: 0, losses: 1 },
    });
    // Exactly what the old endpoint wrote for a by-id vote on that row.
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id, gameId: game.id,
        voterPlayerId: "name:Kim", voterName: "Kim",
        votedForPlayerId: legacySam.id, votedForName: "Sam",
      },
    });

    const ballot = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    expect(ballot.participants.find((p: { name: string }) => p.name === "SAM").voteCount).toBe(1);
    expect(ballot.participants.find((p: { name: string }) => p.name === "Sam").voteCount).toBe(0);
    expect(ballot.mvp).toHaveLength(1);
    expect(ballot.mvp[0].playerName).toBe("SAM");

    const list = await (await getHistoryList(ctx({ id: event.id }))).json();
    const card = list.data.find((e: { id: string }) => e.id === history.id).mvp;
    expect(card.participants.find((p: { name: string }) => p.name === "SAM").voteCount).toBe(1);
    expect(card.participants.find((p: { name: string }) => p.name === "Sam").voteCount).toBe(0);
    expect(card.mvp[0].playerName).toBe("SAM");

    signIn({ id: samUpperUser.id, name: "Sam B" });
    const stats = await (await getMeStats(ctx({}))).json();
    expect(stats.summary.totalMvpAwards).toBe(1);
  });

  it("tallies to the snapshot entry and awards its account when SAM is not on the ballot", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-prefixsnap", name: "Olga", email: "opsv@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-prefixsnap", name: "Sam A", email: "spsv@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-prefixsnap", name: "Sam B", email: "supsv@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Pre-fix snapshot vote", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Sam", order: 0 }, { name: "Kim", order: 1 }] },
          { team: "Lions", players: [{ name: "Rob", order: 0 }] },
        ]),
      },
    });
    await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim" } }),
    ]);
    const legacySam = await prisma.player.create({ data: { eventId: event.id, name: "Sam", userId: samUpperUser.id } });
    await prisma.playerRating.create({
      data: { eventId: event.id, userId: samUser.id, name: "Sam", rating: 1500, gamesPlayed: 1, wins: 1, draws: 0, losses: 0 },
    });
    await prisma.playerRating.create({
      data: { eventId: event.id, userId: samUpperUser.id, name: "SAM", rating: 1500, gamesPlayed: 1, wins: 0, draws: 0, losses: 1 },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id, gameId: null,
        voterPlayerId: "name:Kim", voterName: "Kim",
        votedForPlayerId: legacySam.id, votedForName: "Sam",
      },
    });

    const ballot = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    expect(ballot.participants.find((p: { name: string }) => p.name === "Sam").voteCount).toBe(1);
    expect(ballot.mvp[0].playerName).toBe("Sam");

    const list = await (await getHistoryList(ctx({ id: event.id }))).json();
    const card = list.data.find((e: { id: string }) => e.id === history.id).mvp;
    expect(card.participants.find((p: { name: string }) => p.name === "Sam").voteCount).toBe(1);
    expect(card.mvp[0].playerName).toBe("Sam");

    signIn({ id: samUser.id, name: "Sam A" });
    const statsA = await (await getMeStats(ctx({}))).json();
    expect(statsA.summary.totalMvpAwards).toBe(1);
    signIn({ id: samUpperUser.id, name: "Sam B" });
    const statsB = await (await getMeStats(ctx({}))).json();
    expect(statsB.summary.totalMvpAwards).toBe(0);
  });
});

describe("re-voting after a merge deletes the voter's Player row (blocker 3)", () => {
  it("keeps exactly one vote row and tallies only the new choice", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-mergevote", name: "Olga", email: "omv@test" } });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-mergevote", name: "Ana", email: "amv@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Merge re-vote", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: { createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0 },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [ana, bob, kim] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim" } }),
    ]);
    for (const [ep, team, slot] of [[ana.id, "Foxes", 0], [bob.id, "Lions", 0], [kim.id, "Foxes", 1]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    // Ana's linked legacy Player row: her first vote is stored under its id.
    await prisma.player.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } });

    signIn({ id: anaUser.id, name: "Ana" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Kim" }))).status).toBe(200);
    expect(await prisma.mvpVote.count({ where: { gameHistoryId: history.id } })).toBe(1);

    // The organizer merges Ana into "Ana B": the Player row is deleted and
    // voterName is rewritten, but voterPlayerId keeps the deleted row's id.
    await mergePlayerIdentity(prisma, event.id, "Ana", "Ana B", anaUser.id);

    signIn({ id: anaUser.id, name: "Ana B" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Bob" }))).status).toBe(200);

    const rows = await prisma.mvpVote.findMany({ where: { gameHistoryId: history.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].votedForName).toBe("Bob");

    const ballot = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    expect(ballot.totalVotes).toBe(1);
    expect(ballot.participants.find((p: { name: string }) => p.name === "Bob").voteCount).toBe(1);
    expect(ballot.participants.find((p: { name: string }) => p.name === "Kim").voteCount).toBe(0);
  });
});

describe("snapshot bridge disambiguates unlinked guest rows (finding 1)", () => {
  it("refuses linked SAM when an unlinked guest Sam shares the snapshot name", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-guestsam", name: "Olga", email: "ogs@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-guestsam", name: "Sam B", email: "sugs@test" } });
    const maxUser = await prisma.user.create({ data: { id: "u-max-guestsam", name: "Max", email: "mgs@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Guest bridge", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Sam", order: 0 }] },
          { team: "Lions", players: [{ name: "Max", order: 0 }] },
        ]),
      },
    });
    const [, samUpper] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam" } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Max", userId: maxUser.id } }),
    ]);
    const ev = { id: event.id, dateTime: kickoff, currentGameId: null };
    const h = { id: history.id, dateTime: kickoff, teamsSnapshot: history.teamsSnapshot };
    expect(await isSettledGameParticipant({ sessionUser: { id: samUpperUser.id, name: "Sam B" }, event: ev, latestHistory: h })).toBe(false);
    expect(await settledGamePlayer({ sessionUser: { id: samUpperUser.id, name: "Sam B" }, event: ev, latestHistory: h })).toBeNull();
    expect((await settledGameEditorsByOccurrence([{ key: history.id, event: ev, latestHistory: h }], samUpperUser.id)).get(history.id)).toBe(false);
    expect((await settledGameEligibleVotersByOccurrence([{ key: history.id, event: ev, latestHistory: h }])).get(history.id)).toBe(1);

    signIn({ id: samUpperUser.id, name: "Sam B" });
    const list = await (await getHistoryList(ctx({ id: event.id }))).json();
    expect(list.data.find((e: { id: string }) => e.id === history.id).viewerCanEdit).toBe(false);
    expect((await patchHistory(ctx({ id: event.id, historyId: history.id }, "PATCH", { scoreOne: 2, scoreTwo: 0 }))).status).toBe(403);
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Max" }))).status).toBe(403);
    void samUpper;
  });

  it("still seats the renamed-only viewer when no other sam-normalized row exists", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-guestrename", name: "Olga", email: "ogr@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-guestrename", name: "Sam C", email: "sugr@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Guest rename only", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Sam", order: 0 }] },
          { team: "Lions", players: [{ name: "Max", order: 0 }] },
        ]),
      },
    });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Max" } });
    const ev = { id: event.id, dateTime: kickoff, currentGameId: null };
    const h = { id: history.id, dateTime: kickoff, teamsSnapshot: history.teamsSnapshot };
    expect(await isSettledGameParticipant({ sessionUser: { id: samUpperUser.id, name: "Sam C" }, event: ev, latestHistory: h })).toBe(true);
  });
});

describe("merge of two identities that both voted keeps one vote (finding 2)", () => {
  for (const sourceForm of ["playerId", "name"] as const) {
    it(`drops the source vote when the target voted under its Player id (source ${sourceForm})`, async () => {
      const owner = await prisma.user.create({ data: { id: `owner-both-${sourceForm}`, name: "Olga", email: `ob-${sourceForm}@test` } });
      const anaUser = await prisma.user.create({ data: { id: `u-ana-both-${sourceForm}`, name: "Ana", email: `ab-${sourceForm}@test` } });
      const anaBUser = await prisma.user.create({ data: { id: `u-anab-both-${sourceForm}`, name: "Ana B", email: `abb-${sourceForm}@test` } });
      const event = await prisma.event.create({
        data: {
          title: `Both voted ${sourceForm}`, location: "Pitch", ownerId: owner.id, mvpEnabled: true,
          dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
        },
      });
      const history = await prisma.gameHistory.create({
        data: {
          eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
          teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
        },
      });
      const game = await prisma.game.create({
        data: {
          createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id,
          dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        },
      });
      await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
      const [ana, anaB, bob, kim] = await Promise.all([
        prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } }),
        prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana B", userId: anaBUser.id } }),
        prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } }),
        prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim" } }),
      ]);
      for (const [ep, team, slot] of [[ana.id, "Foxes", 0], [anaB.id, "Lions", 0], [bob.id, "Foxes", 1], [kim.id, "Lions", 1]] as const) {
        await prisma.gameParticipant.create({
          data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
        });
      }
      await prisma.player.create({ data: { eventId: event.id, name: "Ana B", userId: anaBUser.id } });
      if (sourceForm === "playerId") {
        await prisma.player.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } });
      }

      signIn({ id: anaBUser.id, name: "Ana B" });
      expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Bob" }))).status).toBe(200);
      signIn({ id: anaUser.id, name: "Ana" });
      expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Kim" }))).status).toBe(200);
      if (sourceForm === "name") {
        await prisma.player.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } });
      }
      const before = await prisma.mvpVote.findMany({ where: { gameHistoryId: history.id } });
      expect(before).toHaveLength(2);

      await mergePlayerIdentity(prisma, event.id, "Ana", "Ana B", anaBUser.id);
      const rows = await prisma.mvpVote.findMany({ where: { gameHistoryId: history.id } });
      expect(rows).toHaveLength(1);
      expect(rows[0].votedForName).toBe("Bob");
      const ballot = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
      expect(ballot.totalVotes).toBe(1);
      expect(ballot.participants.find((p: { name: string }) => p.name === "Bob").voteCount).toBe(1);
      expect(ballot.participants.find((p: { name: string }) => p.name === "Kim").voteCount).toBe(0);
    });
  }
});

describe("snapshot-only banner does not place a refused namesake (finding 3)", () => {
  it("leaves viewerTeam null for SAM while exact Sam and the renamed-only viewer keep their side", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-snapbanner", name: "Olga", email: "osbn@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-snapbanner", name: "Sam A", email: "ssbn@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-snapbanner", name: "Sam B", email: "subsn@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Snapshot banner namesake", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Sam", order: 0 }] },
          { team: "Lions", players: [{ name: "Kim", order: 0 }] },
        ]),
      },
    });
    await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } }),
    ]);

    signIn({ id: samUpperUser.id, name: "Sam B" });
    const samUpperStatus = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(samUpperStatus.isPlayer).toBe(false);
    expect(samUpperStatus.viewerTeam).toBeNull();
    signIn({ id: samUser.id, name: "Sam A" });
    const samStatus = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(samStatus.isPlayer).toBe(true);
    expect(samStatus.viewerTeam).toBe(0);

    const renameOwner = await prisma.user.create({ data: { id: "owner-snapbannerrename", name: "Olga", email: "osbr@test" } });
    const renameUser = await prisma.user.create({ data: { id: "u-samupper-snapbannerrename", name: "Sam C", email: "subsr@test" } });
    const renameEvent = await prisma.event.create({
      data: {
        title: "Snapshot banner renamed only", location: "Pitch", ownerId: renameOwner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: renameEvent.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Sam", order: 0 }] },
          { team: "Lions", players: [{ name: "Kim", order: 0 }] },
        ]),
      },
    });
    await prisma.eventPlayer.create({ data: { eventId: renameEvent.id, name: "SAM", userId: renameUser.id } });
    signIn({ id: renameUser.id, name: "Sam C" });
    const renamedStatus = await (await getPostGameStatus(ctx({ id: renameEvent.id }))).json();
    expect(renamedStatus.isPlayer).toBe(true);
    expect(renamedStatus.viewerTeam).toBe(0);
  });
});

describe("pre-fix snapshot-merge orphan retired on re-vote (finding 1)", () => {
  async function seedOrphanHistory(suffix: string) {
    const owner = await prisma.user.create({ data: { id: `owner-orphan-${suffix}`, name: "Olga", email: `oo-${suffix}@test` } });
    const anaUser = await prisma.user.create({ data: { id: `u-ana-orphan-${suffix}`, name: "Ana B", email: `ao-${suffix}@test` } });
    const kimUser = await prisma.user.create({ data: { id: `u-kim-orphan-${suffix}`, name: "Kim", email: `ko-${suffix}@test` } });
    const bobUser = await prisma.user.create({ data: { id: `u-bob-orphan-${suffix}`, name: "Bob", email: `bo-${suffix}@test` } });
    const event = await prisma.event.create({
      data: {
        title: `Orphan ${suffix}`, location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: {
        createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id,
        dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [ana, kim, bob] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana B", userId: anaUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob", userId: bobUser.id } }),
    ]);
    for (const [ep, team, slot] of [[ana.id, "Foxes", 0], [kim.id, "Foxes", 1], [bob.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    await prisma.player.create({ data: { eventId: event.id, name: "Ana B", userId: anaUser.id } });
    // The organizer merge that produced the pre-fix orphan is recorded in the
    // server-written event log: source "Ana" -> target "Ana B" for this user.
    await prisma.eventLog.create({
      data: {
        eventId: event.id, action: "player_merged", actor: "Olga", actorId: owner.id,
        details: JSON.stringify({ sourceName: "Ana", targetName: "Ana B", mergedUserId: anaUser.id }),
      },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id, gameId: null,
        voterPlayerId: `deleted-ana-player-${suffix}`, voterName: "Ana",
        votedForPlayerId: bob.id, votedForName: "Bob",
      },
    });
    return { event, history, anaUser, kimUser };
  }

  it("leaves exactly one row and tallies only the new choice after the renamed voter re-votes", async () => {
    const s = await seedOrphanHistory("revote");
    signIn({ id: s.anaUser.id, name: "Ana B" });
    expect((await castVote(ctx({ id: s.event.id, historyId: s.history.id }, "POST", { votedForName: "Kim" }))).status).toBe(200);
    const rows = await prisma.mvpVote.findMany({ where: { gameHistoryId: s.history.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].votedForName).toBe("Kim");
    const mvp = await (await getMvp(ctx({ id: s.event.id, historyId: s.history.id }))).json();
    expect(mvp.totalVotes).toBe(1);
    expect(mvp.participants.find((p: { name: string }) => p.name === "Kim").voteCount).toBe(1);
    expect(mvp.participants.find((p: { name: string }) => p.name === "Bob").voteCount).toBe(0);
    const list = await (await getHistoryList(ctx({ id: s.event.id }))).json();
    const card = list.data.find((e: { id: string }) => e.id === s.history.id).mvp;
    expect(card.totalVotes).toBe(1);
    expect(card.participants.find((p: { name: string }) => p.name === "Kim").voteCount).toBe(1);
    expect(card.participants.find((p: { name: string }) => p.name === "Bob").voteCount).toBe(0);
  });

  it("does not retire the orphan row when a different voter re-votes", async () => {
    const s = await seedOrphanHistory("other");
    signIn({ id: s.kimUser.id, name: "Kim" });
    expect((await castVote(ctx({ id: s.event.id, historyId: s.history.id }, "POST", { votedForName: "Bob" }))).status).toBe(200);
    const rows = await prisma.mvpVote.findMany({ where: { gameHistoryId: s.history.id } });
    expect(rows).toHaveLength(2);
    expect(rows.some((r) => r.voterName === "Ana" && r.voterPlayerId === "deleted-ana-player-other")).toBe(true);
    expect(rows.some((r) => r.voterName === "Kim")).toBe(true);
  });
});

describe("deleted legacy-id vote with legacy spelling on a renamed ballot (finding 2)", () => {
  it("tallies to the single renamed participant SAM and awards B in My Stats", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-delsam", name: "Olga", email: "ods@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-delsam", name: "Sam B", email: "suds@test" } });
    const kimUser = await prisma.user.create({ data: { id: "u-kim-delsam", name: "Kim", email: "kds@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Deleted legacy Sam", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: {
        createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id,
        dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [samUpper, kim] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } }),
    ]);
    for (const [ep, team, slot] of [[samUpper.id, "Foxes", 0], [kim.id, "Lions", 0]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    await prisma.playerRating.create({
      data: { eventId: event.id, userId: samUpperUser.id, name: "SAM", rating: 1500, gamesPlayed: 1, wins: 1, draws: 0, losses: 0 },
    });
    // Legacy Player row is gone (deleted by a pre-fix merge); only the vote residue remains.
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id, gameId: game.id,
        voterPlayerId: kim.id, voterName: "Kim",
        votedForPlayerId: "deleted-sam-player-id", votedForName: "Sam",
      },
    });

    const ballot = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    expect(ballot.participants.find((p: { name: string }) => p.name === "SAM").voteCount).toBe(1);
    expect(ballot.mvp).toHaveLength(1);
    expect(ballot.mvp[0].playerName).toBe("SAM");
    const list = await (await getHistoryList(ctx({ id: event.id }))).json();
    const card = list.data.find((e: { id: string }) => e.id === history.id).mvp;
    expect(card.participants.find((p: { name: string }) => p.name === "SAM").voteCount).toBe(1);
    expect(card.mvp[0].playerName).toBe("SAM");
    signIn({ id: samUpperUser.id, name: "Sam B" });
    const stats = await (await getMeStats(ctx({}))).json();
    expect(stats.summary.totalMvpAwards).toBe(1);
  });

  it("still lands a deleted-id Sam vote on the exact Sam entry in a drawn Sam/SAM pair", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-delpair", name: "Olga", email: "odp@test" } });
    const samUser = await prisma.user.create({ data: { id: "u-sam-delpair", name: "Sam A", email: "sdp@test" } });
    const samUpperUser = await prisma.user.create({ data: { id: "u-samupper-delpair", name: "Sam B", email: "sudp@test" } });
    const kimUser = await prisma.user.create({ data: { id: "u-kim-delpair", name: "Kim", email: "kdp@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Deleted Sam/SAM pair", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: {
        createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id,
        dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [sam, samUpper, kim] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Sam", userId: samUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "SAM", userId: samUpperUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim", userId: kimUser.id } }),
    ]);
    for (const [ep, team, slot] of [[sam.id, "Foxes", 0], [samUpper.id, "Lions", 0], [kim.id, "Foxes", 1]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id, gameId: game.id,
        voterPlayerId: kim.id, voterName: "Kim",
        votedForPlayerId: "deleted-sam-pair-id", votedForName: "Sam",
      },
    });
    const ballot = await (await getMvp(ctx({ id: event.id, historyId: history.id }))).json();
    expect(ballot.participants.find((p: { name: string }) => p.name === "Sam").voteCount).toBe(1);
    expect(ballot.participants.find((p: { name: string }) => p.name === "SAM").voteCount).toBe(0);
    expect(ballot.mvp[0].playerName).toBe("Sam");
  });
});

describe("self-editable account name cannot retire another voter's vote (security blocker 1)", () => {
  it("keeps voter B's name-keyed vote when voter A renames their account to B and re-votes", async () => {
    const owner = await prisma.user.create({ data: { id: "owner-renameatk", name: "Olga", email: "ora@test" } });
    const aliceUser = await prisma.user.create({ data: { id: "u-alice-renameatk", name: "Alice", email: "ara@test" } });
    const bobUser = await prisma.user.create({ data: { id: "u-bob-renameatk", name: "Bob", email: "bra@test" } });
    const event = await prisma.event.create({
      data: {
        title: "Rename attack", location: "Pitch", ownerId: owner.id, mvpEnabled: true,
        dateTime: kickoff, durationMinutes: 30, teamOneName: "Foxes", teamTwoName: "Lions",
      },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
        teamOneName: "Foxes", teamTwoName: "Lions", teamsSnapshot: null,
      },
    });
    const game = await prisma.game.create({
      data: {
        createdAt: new Date(history.createdAt.getTime() - 86_400_000), eventId: event.id,
        dateTime: kickoff, status: "played", scoreOne: 1, scoreTwo: 0,
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const [alice, bob, kim] = await Promise.all([
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: aliceUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob", userId: bobUser.id } }),
      prisma.eventPlayer.create({ data: { eventId: event.id, name: "Kim" } }),
    ]);
    for (const [ep, team, slot] of [[alice.id, "Foxes", 0], [bob.id, "Lions", 0], [kim.id, "Foxes", 1]] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order: slot, status: "active" },
      });
    }

    signIn({ id: bobUser.id, name: "Bob" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Kim" }))).status).toBe(200);
    const bobVote = await prisma.mvpVote.findFirstOrThrow({ where: { gameHistoryId: history.id, voterName: "Bob" } });
    expect(bobVote.voterPlayerId).toBe("name:Bob");

    // Alice renames her own account to Bob's roster name, then re-votes.
    await prisma.user.update({ where: { id: aliceUser.id }, data: { name: "Bob" } });
    signIn({ id: aliceUser.id, name: "Bob" });
    expect((await castVote(ctx({ id: event.id, historyId: history.id }, "POST", { votedForName: "Kim" }))).status).toBe(200);
    expect(await prisma.mvpVote.findUnique({ where: { id: bobVote.id } })).not.toBeNull();
    const rows = await prisma.mvpVote.findMany({ where: { gameHistoryId: history.id } });
    expect(rows).toHaveLength(2);
    expect(rows.some((r) => r.id === bobVote.id && r.voterPlayerId === "name:Bob")).toBe(true);
  });
});
