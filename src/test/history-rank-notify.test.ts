/**
 * Score-save path must push each account-linked player who played a counted
 * Game their Season Rank movement, deep-linking to the explainer URL.
 * See ADR 0031 and src/lib/seasonRankNotify.server.ts.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn(),
  checkOwnership: vi.fn(),
}));

vi.mock("~/lib/eventLog.server", () => ({
  logEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/lib/push.server", () => ({
  sendPushToUser: vi.fn().mockResolvedValue(undefined),
}));

import { PATCH as patchHistory } from "~/pages/api/events/[id]/history/[historyId]";
import { checkOwnership, getSession } from "~/lib/auth.helpers.server";
import { sendPushToUser } from "~/lib/push.server";
import { getViewerGameRank } from "~/lib/seasonRank.server";
import { notifySeasonRankChanges } from "~/lib/seasonRankNotify.server";
import { buildRankExplainerHref } from "~/lib/rankExplainer";
import { TIER_NAMES } from "~/lib/seasonRank";

const mockPush = vi.mocked(sendPushToUser);

function patchCtx(params: Record<string, string>, body: unknown) {
  const request = new Request("http://localhost/api/test", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { request, params } as any;
}

interface SeedResult {
  eventId: string;
  seasonId: string;
  targetId: string;
  targetDateTime: Date;
  targetSnapshot: string;
  userAId: string;
  userBId: string;
}

async function seed(opts: { priorGames?: number; targetFriendly?: boolean; targetScored?: boolean; targetDrawn?: boolean; prefsA?: { pushEnabled: boolean }; localeA?: string } = {}) {
  const owner = await prisma.user.create({ data: { id: "u-owner", name: "Owner", email: "owner@test" } });
  const userA = await prisma.user.create({ data: { id: "u-A", name: "A", email: "a@test" } });
  const userB = await prisma.user.create({ data: { id: "u-B", name: "B", email: "b@test" } });

  const event = await prisma.event.create({
    data: {
      title: "Rank Event",
      location: "Pitch",
      dateTime: new Date("2026-01-01T00:00:00Z"),
      maxPlayers: 10,
      ownerId: owner.id,
      eloEnabled: true,
      rankEnabled: true,
    },
  });

  // Skill Ratings exist but play no part in Season Rank any more.
  await prisma.playerRating.create({ data: { eventId: event.id, name: "A", rating: 1000, gamesPlayed: 5 } });
  await prisma.playerRating.create({ data: { eventId: event.id, name: "B", rating: 1100, gamesPlayed: 5 } });

  const season = await prisma.season.create({
    data: {
      eventId: event.id,
      name: "S1",
      registrationOpensAt: new Date("2026-01-01T00:00:00Z"),
      registrationClosesAt: new Date("2026-02-01T00:00:00Z"),
      status: "active",
    },
  });

  for (const [user, name] of [[userA, "A"], [userB, "B"]] as const) {
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name, userId: user.id } });
    await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: ep.id, userId: user.id, status: "active" } });
  }

  const snapshot = JSON.stringify([
    { team: "T1", players: [{ name: "A", order: 0 }] },
    { team: "T2", players: [{ name: "B", order: 0 }] },
  ]);

  // Prior games go to B (3 RP each); a loss never takes RP away, it just pays 0.
  for (let i = 0; i < (opts.priorGames ?? 0); i++) {
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date(`2026-01-0${2 + i}T00:00:00Z`),
        status: "played",
        isFriendly: false,
        scoreOne: 0,
        scoreTwo: 1,
        teamOneName: "T1",
        teamTwoName: "T2",
        teamsSnapshot: snapshot,
      },
    });
  }

  const targetDateTime = new Date(`2026-01-0${2 + (opts.priorGames ?? 0)}T00:00:00Z`);
  const target = await prisma.gameHistory.create({
    data: {
      eventId: event.id,
      dateTime: targetDateTime,
      status: "played",
      isFriendly: opts.targetFriendly ?? false,
      scoreOne: opts.targetScored || opts.targetDrawn ? 1 : null,
      scoreTwo: opts.targetDrawn ? 1 : opts.targetScored ? 0 : null,
      teamOneName: "T1",
      teamTwoName: "T2",
      teamsSnapshot: snapshot,
    },
  });

  if (opts.prefsA) {
    await prisma.notificationPreferences.create({
      data: { userId: userA.id, pushEnabled: opts.prefsA.pushEnabled },
    });
  }
  if (opts.localeA) {
    await prisma.appPushToken.create({
      data: { userId: userA.id, token: `tok-${userA.id}`, platform: "android", locale: opts.localeA },
    });
  }

  return {
    eventId: event.id,
    seasonId: season.id,
    targetId: target.id,
    targetDateTime,
    targetSnapshot: snapshot,
    userAId: userA.id,
    userBId: userB.id,
  } satisfies SeedResult;
}

beforeEach(async () => {
  await resetApiRateLimitStore();
  vi.clearAllMocks();
  await prisma.seasonRankSnapshot.deleteMany();
  await prisma.seasonMembership.deleteMany();
  await prisma.crew.deleteMany();
  await prisma.season.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.player.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.notificationPreferences.deleteMany();
  await prisma.eventFollow.deleteMany();
  await prisma.appPushToken.deleteMany();
  await prisma.pushSubscription.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();

  vi.mocked(getSession).mockResolvedValue({ user: { id: "u-owner", name: "Owner" } } as any);
  vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: { user: { id: "u-owner", name: "Owner" } } } as any);
});

function pushCallFor(userId: string) {
  return mockPush.mock.calls.find((call) => call[0] === userId);
}

function countedGame(seedResult: SeedResult) {
  return {
    dateTime: seedResult.targetDateTime,
    status: "played",
    isFriendly: false,
    scoreOne: 1,
    scoreTwo: 0,
    teamsSnapshot: seedResult.targetSnapshot,
  };
}

describe("PATCH /api/events/[id]/history/[historyId] — Season Rank push", () => {
  it("pushes the winner +3 RP with the explainer URL and plain rank fields, and the loser nothing", async () => {
    const seedResult = await seed({ priorGames: 2, localeA: "pt" });

    const res = await patchHistory(
      patchCtx({ id: seedResult.eventId, historyId: seedResult.targetId }, { scoreOne: 1, scoreTwo: 0 }),
    );
    expect(res.status).toBe(200);

    await vi.waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));

    const gameShape = {
      dateTime: seedResult.targetDateTime,
      status: "played",
      isFriendly: false,
      scoreOne: 1,
      scoreTwo: 0,
      teamsSnapshot: seedResult.targetSnapshot,
    };

    const rankA = await getViewerGameRank(seedResult.eventId, gameShape, "A");
    const rankB = await getViewerGameRank(seedResult.eventId, gameShape, "B");
    expect(rankA).toMatchObject({ provisional: false, delta: 3, before: 0, after: 3 });
    // B lost: the game paid 0 RP, so nothing moved.
    expect(rankB).toMatchObject({ delta: 0, before: 6, after: 6 });

    const callA = pushCallFor(seedResult.userAId)!;
    expect(pushCallFor(seedResult.userBId)).toBeUndefined();

    const expectedUrlA = buildRankExplainerHref(seedResult.eventId, {
      seasonId: rankA!.seasonId,
      rank: rankA!.after,
      delta: rankA!.delta,
      outcome: 1,
      place: rankA!.place,
    });
    expect(callA[3]).toBe(expectedUrlA);
    expect(callA[3]).toContain(`seasonId=${seedResult.seasonId}`);
    expect(callA[3]).toContain("rank=3");
    expect(callA[3]).toContain("delta=3");
    expect(callA[3]).toContain("outcome=1");

    // Per-recipient locale: A uses pt.
    expect(callA[1]).toBe("Classificação da Época atualizada");
    expect(callA[2]).toBe(`+3 RP → 3 (${TIER_NAMES[rankA!.tierAfter]})`);
    // i18n-free fields, so a client can say it in its own words.
    expect(callA[4]).toEqual({
      type: "season_rank",
      delta: "3",
      rankAfter: "3",
      place: String(rankA!.place),
      tierAfter: String(rankA!.tierAfter),
      tierName: TIER_NAMES[rankA!.tierAfter],
    });
  });

  it("pushes both players +1 RP for a draw, each with their own outcome", async () => {
    const seedResult = await seed({ priorGames: 2 });

    const res = await patchHistory(
      patchCtx({ id: seedResult.eventId, historyId: seedResult.targetId }, { scoreOne: 2, scoreTwo: 2 }),
    );
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(mockPush).toHaveBeenCalledTimes(2));

    const callA = pushCallFor(seedResult.userAId)!;
    const callB = pushCallFor(seedResult.userBId)!;
    expect(callA[2]).toBe(`+1 RP → 1 (${TIER_NAMES[0]})`);
    expect(callB[2]).toMatch(/^\+1 RP → 7 \(/);
    expect(callA[3]).toContain("outcome=0.5");
    expect(callB[3]).toContain("outcome=0.5");
    expect(callB[4]).toMatchObject({ delta: "1", rankAfter: "7" });
  });

  it("does not push when the game is friendly (non-counting)", async () => {
    const seedResult = await seed({ priorGames: 2, targetFriendly: true });

    const res = await patchHistory(
      patchCtx({ id: seedResult.eventId, historyId: seedResult.targetId }, { scoreOne: 1, scoreTwo: 0 }),
    );
    expect(res.status).toBe(200);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("respects global push preferences", async () => {
    const seedResult = await seed({ priorGames: 2, prefsA: { pushEnabled: false } });

    const res = await patchHistory(
      patchCtx({ id: seedResult.eventId, historyId: seedResult.targetId }, { scoreOne: 1, scoreTwo: 1 }),
    );
    expect(res.status).toBe(200);

    await vi.waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));
    expect(pushCallFor(seedResult.userAId)).toBeUndefined();
    expect(pushCallFor(seedResult.userBId)).toBeDefined();
  });

  it("does not push twice when a score is re-saved", async () => {
    const seedResult = await seed({ priorGames: 2 });

    await patchHistory(patchCtx({ id: seedResult.eventId, historyId: seedResult.targetId }, { scoreOne: 1, scoreTwo: 0 }));
    await vi.waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));

    mockPush.mockClear();
    const res = await patchHistory(
      patchCtx({ id: seedResult.eventId, historyId: seedResult.targetId }, { scoreOne: 2, scoreTwo: 0 }),
    );
    expect(res.status).toBe(200);
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe("notifySeasonRankChanges (direct)", () => {
  it("announces RP from the very first game: there is no provisional state", async () => {
    const seedResult = await seed({ priorGames: 0, targetScored: true });

    await notifySeasonRankChanges(seedResult.eventId, countedGame(seedResult));

    // B lost: the game paid 0 RP, so there is nothing to announce.
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(pushCallFor(seedResult.userBId)).toBeUndefined();
    const callA = pushCallFor(seedResult.userAId)!;
    expect(callA[2]).toBe(`+3 RP → 3 (${TIER_NAMES[1]})`);
    expect(callA[2]).not.toContain("unlocks");
  });

  it("skips a player who muted post-game for the event", async () => {
    const seedResult = await seed({ priorGames: 2, targetDrawn: true });
    await prisma.eventFollow.create({
      data: { eventId: seedResult.eventId, userId: seedResult.userAId, mutePostGame: true },
    });

    await notifySeasonRankChanges(seedResult.eventId, countedGame(seedResult));

    expect(pushCallFor(seedResult.userAId)).toBeUndefined();
    expect(pushCallFor(seedResult.userBId)).toBeDefined();
  });

  it("honours the event admin post-game default", async () => {
    const seedResult = await seed({ priorGames: 2, targetDrawn: true });
    await prisma.event.update({
      where: { id: seedResult.eventId },
      data: { notificationDefaults: JSON.stringify({ mutePostGame: true }) },
    });

    await notifySeasonRankChanges(seedResult.eventId, countedGame(seedResult));

    expect(mockPush).not.toHaveBeenCalled();
  });

  it("no-ops on a malformed teamsSnapshot", async () => {
    const seedResult = await seed({ priorGames: 2 });

    await notifySeasonRankChanges(seedResult.eventId, { ...countedGame(seedResult), teamsSnapshot: "{not-json" });

    expect(mockPush).not.toHaveBeenCalled();
  });

  it("notifies the drawn Game lineup, not the frozen snapshot's names", async () => {
    const seedResult = await seed({ priorGames: 0, targetScored: true });

    // D was drawn into the played Game (winning side) but is absent from the
    // frozen snapshot; Ghost is named by the snapshot but never played.
    const userD = await prisma.user.create({ data: { id: "u-D", name: "D", email: "d@test" } });
    const userGhost = await prisma.user.create({ data: { id: "u-Ghost", name: "Ghost", email: "ghost@test" } });
    const epD = await prisma.eventPlayer.create({ data: { eventId: seedResult.eventId, name: "D", userId: userD.id } });
    await prisma.eventPlayer.create({ data: { eventId: seedResult.eventId, name: "Ghost", userId: userGhost.id } });
    const epA = await prisma.eventPlayer.findFirstOrThrow({ where: { eventId: seedResult.eventId, name: "A" } });
    const epB = await prisma.eventPlayer.findFirstOrThrow({ where: { eventId: seedResult.eventId, name: "B" } });
    const target = await prisma.gameHistory.findUniqueOrThrow({ where: { id: seedResult.targetId } });
    const game = await prisma.game.create({
      data: {
        eventId: seedResult.eventId,
        dateTime: seedResult.targetDateTime,
        status: "played",
        scoreOne: 1,
        scoreTwo: 0,
        teamOneName: "T1",
        teamTwoName: "T2",
        // Production order: the Game exists before its history materialises.
        createdAt: new Date(target.createdAt.getTime() - 86_400_000),
      },
    });
    await prisma.event.update({ where: { id: seedResult.eventId }, data: { currentGameId: game.id } });
    for (const [ep, team, slot, order] of [
      [epA.id, "T1", 0, 0],
      [epD.id, "T1", 1, 1],
      [epB.id, "T2", 0, 2],
    ] as const) {
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep, team, slot, order, status: "active" },
      });
    }
    const snapshotWithGhost = JSON.stringify([
      { team: "T1", players: [{ name: "A", order: 0 }, { name: "Ghost", order: 1 }] },
      { team: "T2", players: [{ name: "B", order: 0 }] },
    ]);

    await notifySeasonRankChanges(seedResult.eventId, {
      ...countedGame(seedResult),
      id: seedResult.targetId,
      createdAt: target.createdAt,
      teamsSnapshot: snapshotWithGhost,
    });

    // A and D both won the played Game (+3 RP); B lost (0 RP, nothing to
    // announce) and Ghost, snapshot-only, was never in the audience.
    expect(mockPush).toHaveBeenCalledTimes(2);
    expect(pushCallFor(userD.id)?.[2]).toContain("+3 RP");
    expect(pushCallFor(seedResult.userAId)).toBeDefined();
    expect(pushCallFor(seedResult.userBId)).toBeUndefined();
    expect(pushCallFor(userGhost.id)).toBeUndefined();
  });

  it("no-ops when no player in the snapshot is account-linked", async () => {
    const seedResult = await seed({ priorGames: 2 });
    const snapshot = JSON.stringify([
      { team: "T1", players: [{ name: "Ghost", order: 0 }] },
      { team: "T2", players: [{ name: "Nobody", order: 0 }] },
    ]);

    await notifySeasonRankChanges(seedResult.eventId, { ...countedGame(seedResult), teamsSnapshot: snapshot });

    expect(mockPush).not.toHaveBeenCalled();
  });

  it("swallows a per-player push failure and continues", async () => {
    const seedResult = await seed({ priorGames: 2, targetDrawn: true });
    mockPush.mockRejectedValueOnce(new Error("push down"));

    await notifySeasonRankChanges(seedResult.eventId, countedGame(seedResult));

    expect(mockPush).toHaveBeenCalledTimes(2);
  });

  it("swallows an unexpected failure before dispatch", async () => {
    const seedResult = await seed({ priorGames: 2 });
    const spy = vi.spyOn(prisma.eventPlayer, "findMany").mockRejectedValueOnce(new Error("db down"));

    await expect(notifySeasonRankChanges(seedResult.eventId, countedGame(seedResult))).resolves.toBeUndefined();

    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    expect(mockPush).not.toHaveBeenCalled();
  });
});
