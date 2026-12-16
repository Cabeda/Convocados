import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { POST } from "~/pages/api/events/[id]/merge-player";
import { POST as POST_APPROVE } from "~/pages/api/events/[id]/history/[historyId]/approve-elo";
import { checkOwnership, getSession } from "~/lib/auth.helpers.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { occurrenceRoster } from "~/lib/gameRoster.server";
import { backfillUnifiedModel } from "~/lib/backfillUnified.server";
import { GET as getHistoryList } from "~/pages/api/events/[id]/history/index";
import { GET as getHistoryEntry } from "~/pages/api/events/[id]/history/[historyId]";

vi.mock("~/lib/auth.helpers.server", () => ({
  checkOwnership: vi.fn(),
  checkEventAdmin: vi.fn().mockResolvedValue(false),
  getSession: vi.fn(),
}));

const mockCheckOwnership = vi.mocked(checkOwnership);

function getCtx(eventId: string, historyId?: string) {
  const request = new Request("http://localhost/api/test", { method: "GET" });
  return { request, params: historyId ? { id: eventId, historyId } : { id: eventId } } as any;
}

function snapshotNames(raw: string | Array<{ players: Array<{ name: string }> }> | null): string[] {
  const teams = typeof raw === "string" ? JSON.parse(raw || "[]") : (raw ?? []);
  return (teams as Array<{ players: Array<{ name: string }> }>)
    .flatMap((team) => team.players.map((player) => player.name));
}

function ctx(eventId: string, body: any, ownership: { isOwner: boolean; isAdmin: boolean }) {
  mockCheckOwnership.mockResolvedValue({ ...ownership, session: { user: { id: "owner", name: "Owner" } } } as any);
  return {
    params: { id: eventId },
    request: new Request(`http://localhost/api/events/${eventId}/merge-player`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  } as any;
}

function approveCtx(eventId: string, historyId: string) {
  vi.mocked(getSession).mockResolvedValue({ user: { id: "owner", name: "Owner" } } as any);
  return {
    params: { id: eventId, historyId },
    request: new Request(`http://localhost/api/events/${eventId}/history/${historyId}/approve-elo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }),
  } as any;
}

async function seedEvent(overrides: Record<string, unknown> = {}) {
  return prisma.event.create({
    data: { title: "Test", location: "Pitch", dateTime: new Date(Date.now() + 86400_000), maxPlayers: 10, ...overrides },
  });
}

beforeEach(async () => {
  await prisma.mvpVote.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.teamMember.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
  resetRateLimitStore();
  resetApiRateLimitStore();
  vi.clearAllMocks();
});

describe("POST /api/events/[id]/merge-player", () => {
  it("rejects non-admin/owner", async () => {
    const event = await seedEvent({ isPublic: true });
    const res = await POST(ctx(event.id, { sourceName: "A", targetName: "B" }, { isOwner: false, isAdmin: false }));
    expect(res.status).toBe(403);
  });

  it("rejects same source and target", async () => {
    const event = await seedEvent();
    const res = await POST(ctx(event.id, { sourceName: "A", targetName: "A" }, { isOwner: true, isAdmin: false }));
    expect(res.status).toBe(400);
  });

  it("rejects when neither player has a rating", async () => {
    const event = await seedEvent();
    const res = await POST(ctx(event.id, { sourceName: "Ghost", targetName: "Also Ghost" }, { isOwner: true, isAdmin: false }));
    expect(res.status).toBe(404);
  });

  it("merges source into target: deletes the source rating and keeps the target's account", async () => {
    const user = await prisma.user.create({ data: { id: "u1", name: "Gonçalo Silva", email: "g@t.com", emailVerified: true } });
    const event = await seedEvent({ eloEnabled: false });

    // Source: anonymous "Gonçalo" played 2 games
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo", rating: 1050, gamesPlayed: 2, wins: 1, losses: 1 } });

    // Target: linked "Gonçalo Silva" played 1 game
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo Silva", userId: user.id, rating: 1020, gamesPlayed: 1, wins: 1 } });

    // GameHistory with source name in snapshot
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date("2026-01-01"),
        teamOneName: "A",
        teamTwoName: "B",
        scoreOne: 3,
        scoreTwo: 1,
        teamsSnapshot: JSON.stringify([
          { team: "A", players: [{ name: "Gonçalo", order: 0 }, { name: "Other", order: 1 }] },
          { team: "B", players: [{ name: "Rival", order: 0 }] },
        ]),
        eloProcessed: true,
      },
    });

    const res = await POST(ctx(event.id, { sourceName: "Gonçalo", targetName: "Gonçalo Silva" }, { isOwner: true, isAdmin: false }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.mergedInto).toBe("Gonçalo Silva");

    // Source rating deleted
    const sourceRating = await prisma.playerRating.findUnique({ where: { eventId_name: { eventId: event.id, name: "Gonçalo" } } });
    expect(sourceRating).toBeNull();

    // Target rating recalculated (now includes the merged game)
    const targetRating = await prisma.playerRating.findUnique({ where: { eventId_name: { eventId: event.id, name: "Gonçalo Silva" } } });
    expect(targetRating!.userId).toBe(user.id);
  });

  it("merges a snapshot-only occurrence: the recalculated ELO and the roster read use the durable lineup", async () => {
    const user = await prisma.user.create({ data: { id: "u1", name: "Gonçalo Silva", email: "g@t.com", emailVerified: true } });
    const event = await seedEvent();

    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo", rating: 1050, gamesPlayed: 1 } });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo Silva", userId: user.id, rating: 1020 } });

    // A played occurrence that only exists as a frozen snapshot (pre-backfill).
    const snapshot = JSON.stringify([
      { team: "A", players: [{ name: "Gonçalo", order: 0 }, { name: "Other", order: 1 }] },
      { team: "B", players: [{ name: "Rival", order: 0 }, { name: "Second Rival", order: 1 }] },
    ]);
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date("2026-02-01"),
        status: "played",
        teamOneName: "A",
        teamTwoName: "B",
        scoreOne: 3,
        scoreTwo: 1,
        teamsSnapshot: snapshot,
        eloProcessed: true,
      },
    });

    const res = await POST(ctx(event.id, { sourceName: "Gonçalo", targetName: "Gonçalo Silva" }, { isOwner: true, isAdmin: false }));
    expect(res.status).toBe(200);

    // The route recalculates ELO from the durable lineup: the merged-away name
    // must not come back as a rating row.
    expect(
      await prisma.playerRating.findUnique({ where: { eventId_name: { eventId: event.id, name: "Gonçalo" } } }),
    ).toBeNull();
    const targetRating = await prisma.playerRating.findUnique({
      where: { eventId_name: { eventId: event.id, name: "Gonçalo Silva" } },
    });
    expect(targetRating?.userId).toBe(user.id);
    expect(targetRating?.gamesPlayed).toBe(1);

    // The roster read for the past occurrence must not show the merged-away name.
    const roster = await occurrenceRoster(event.id, { dateTime: history.dateTime, teamsSnapshot: snapshot });
    expect(roster.names).not.toContain("Gonçalo");
    expect(roster.names).toContain("Gonçalo Silva");

    // The frozen bytes are residue: they stay exactly as written.
    const frozen = await prisma.gameHistory.findUnique({ where: { id: history.id } });
    expect(frozen!.teamsSnapshot).toBe(snapshot);
  });

  it("approves ELO from the durable lineup after a merge, not the frozen snapshot", async () => {
    const user = await prisma.user.create({ data: { id: "u1", name: "Gonçalo Silva", email: "g@t.com", emailVerified: true } });
    const event = await seedEvent({ eloEnabled: false });

    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo", rating: 1050, gamesPlayed: 1 } });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo Silva", userId: user.id, rating: 1020 } });

    const snapshot = JSON.stringify([
      { team: "A", players: [{ name: "Gonçalo", order: 0 }, { name: "Other", order: 1 }] },
      { team: "B", players: [{ name: "Rival", order: 0 }] },
    ]);
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date("2026-02-10"),
        status: "played",
        teamOneName: "A",
        teamTwoName: "B",
        scoreOne: 3,
        scoreTwo: 1,
        teamsSnapshot: snapshot,
        source: "historical",
        eloProcessed: false,
      },
    });

    const merge = await POST(ctx(event.id, { sourceName: "Gonçalo", targetName: "Gonçalo Silva" }, { isOwner: true, isAdmin: false }));
    expect(merge.status).toBe(200);
    expect((await prisma.gameHistory.findUnique({ where: { id: history.id } }))!.eloProcessed).toBe(false);

    const res = await POST_APPROVE(approveCtx(event.id, history.id));
    expect(res.status).toBe(200);

    // The response serves the durable lineup, not the frozen snapshot: the
    // merged-away source name must not re-render (and be saved back).
    const body = await res.json() as { teams: Array<{ players: Array<{ name: string }> }> | null };
    const servedNames = (body.teams ?? []).flatMap((t) => t.players.map((p) => p.name));
    expect(servedNames).not.toContain("Gonçalo");
    expect(servedNames).toContain("Gonçalo Silva");

    // The target owns the game; the merged-away name is credited nothing.
    expect(
      await prisma.playerRating.findUnique({ where: { eventId_name: { eventId: event.id, name: "Gonçalo" } } }),
    ).toBeNull();
    const target = await prisma.playerRating.findUnique({
      where: { eventId_name: { eventId: event.id, name: "Gonçalo Silva" } },
    });
    expect(target?.userId).toBe(user.id);
    expect(target?.gamesPlayed).toBe(1);
  });

  it("carries a drawn source spot onto a bench target row instead of dropping the played game", async () => {
    const event = await seedEvent({ eloEnabled: false });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date("2026-02-10"), status: "played", scoreOne: 2, scoreTwo: 1 },
    });
    const source = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Source" } });
    const target = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Target" } });
    await prisma.player.create({ data: { eventId: event.id, name: "Source" } });
    await prisma.player.create({ data: { eventId: event.id, name: "Target" } });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Source", rating: 1000 } });
    const other = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Other" } });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: source.id, team: "A", slot: 2, order: 3, status: "active" },
    });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: target.id, team: null, slot: 0, order: 0, status: "active" },
    });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: other.id, team: "B", slot: 0, order: 0, status: "active" },
    });

    const res = await POST(ctx(event.id, { sourceName: "Source", targetName: "Target" }, { isOwner: true, isAdmin: false }));
    expect(res.status).toBe(200);

    const rows = await prisma.gameParticipant.findMany({ where: { gameId: game.id, eventPlayerId: target.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].team).toBe("A");
    expect(rows[0].slot).toBe(2);
    expect(rows[0].order).toBe(3);
  });

  it("rewrites name-derived MVP vote ids on merge so a re-vote cannot duplicate", async () => {
    const event = await seedEvent({ eloEnabled: false });
    await prisma.player.create({ data: { eventId: event.id, name: "Source" } });
    await prisma.player.create({ data: { eventId: event.id, name: "Target" } });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Source", rating: 1000 } });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date("2026-02-10"), status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 1, scoreTwo: 0,
      },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id, voterPlayerId: "name:Source", voterName: "Source",
        votedForPlayerId: "name:Other", votedForName: "Other",
      },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id, voterPlayerId: "name:Pal", voterName: "Pal",
        votedForPlayerId: "name:Source", votedForName: "Source",
      },
    });

    const res = await POST(ctx(event.id, { sourceName: "Source", targetName: "Target" }, { isOwner: true, isAdmin: false }));
    expect(res.status).toBe(200);

    const votes = await prisma.mvpVote.findMany({ where: { gameHistoryId: history.id }, orderBy: { voterName: "asc" } });
    expect(votes).toHaveLength(2);
    expect(votes.find((v) => v.voterName === "Target")?.voterPlayerId).toBe("name:Target");
    expect(votes.find((v) => v.voterName === "Pal")?.votedForName).toBe("Target");
    expect(votes.find((v) => v.voterName === "Pal")?.votedForPlayerId).toBe("name:Target");
  });

  it("does not serve the merged-away name from the snapshot when the occurrence's roll is empty", async () => {
    const user = await prisma.user.create({ data: { id: "u1", name: "Gonçalo Silva", email: "g@t.com", emailVerified: true } });
    const event = await seedEvent({ eloEnabled: false });
    // Legacy occurrence whose only identity is the frozen snapshot: the source
    // name has a rating but no durable EventPlayer/participant row.
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo", rating: 1000 } });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo Silva", userId: user.id, rating: 1000 } });

    const dateTime = new Date("2026-03-02");
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime, status: "played", teamOneName: "A", teamTwoName: "B" },
    });
    const snapshot = JSON.stringify([
      { team: "A", players: [{ name: "Gonçalo", order: 0 }] },
      { team: "B", players: [{ name: "Rival", order: 0 }] },
    ]);
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime, status: "played",
        teamOneName: "A", teamTwoName: "B", teamsSnapshot: snapshot,
      },
    });

    const res = await POST(ctx(event.id, { sourceName: "Gonçalo", targetName: "Gonçalo Silva" }, { isOwner: true, isAdmin: false }));
    expect(res.status).toBe(200);

    // The Game has no durable roll, and its snapshot is residue: the roster read
    // must not serve the merged-away name back.
    const roster = await occurrenceRoster(event.id, { gameId: game.id, teamsSnapshot: snapshot });
    expect(roster.fromGame).toBe(true);
    expect(roster.names).not.toContain("Gonçalo");
    expect(await prisma.eventPlayer.findFirst({ where: { eventId: event.id, name: "Gonçalo" } })).toBeNull();
  });

  it("serves only the target name in the past lineup after merging the only participant", async () => {
    const user = await prisma.user.create({ data: { id: "u1", name: "Gonçalo Silva", email: "g@t.com", emailVerified: true } });
    const event = await seedEvent({ eloEnabled: false });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo", rating: 1000 } });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo Silva", userId: user.id, rating: 1000 } });

    const dateTime = new Date("2026-03-04");
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime, status: "played", teamOneName: "A", teamTwoName: "B" },
    });
    const sourceEp = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Gonçalo" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: sourceEp.id, order: 0, team: "A" } });
    const snapshot = JSON.stringify([
      { team: "A", players: [{ name: "Gonçalo", order: 0 }] },
      { team: "B", players: [{ name: "Rival", order: 0 }] },
    ]);
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime, status: "played",
        teamOneName: "A", teamTwoName: "B", scoreOne: 1, scoreTwo: 0, teamsSnapshot: snapshot,
      },
    });

    const res = await POST(ctx(event.id, { sourceName: "Gonçalo", targetName: "Gonçalo Silva" }, { isOwner: true, isAdmin: false }));
    expect(res.status).toBe(200);

    // The card renders the served lineup: it must be the durable roll (now
    // renamed to the target), never the unscrubbed frozen copy.
    const listRes = await getHistoryList(getCtx(event.id));
    expect(listRes.status).toBe(200);
    const list = await listRes.json();
    const listEntry = list.data.find((entry: any) => entry.dateTime === dateTime.toISOString());
    expect(listEntry).toBeTruthy();
    expect(snapshotNames(listEntry.teams)).toEqual(["Gonçalo Silva"]);
    // eloUpdates replay the durable lineup too, never the merged-away name.
    expect((listEntry.eloUpdates ?? []).map((u: any) => u.name)).not.toContain("Gonçalo");

    const detailRes = await getHistoryEntry(getCtx(event.id, history.id));
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json();
    expect(snapshotNames(detail.teams)).toEqual(["Gonçalo Silva"]);
    expect((detail.eloUpdates ?? []).map((u: any) => u.name)).not.toContain("Gonçalo");
  });

  it("inherits userId from source when target has none", async () => {
    const user = await prisma.user.create({ data: { id: "u1", name: "Gonçalo Silva", email: "g@t.com", emailVerified: true } });
    const event = await seedEvent();

    // Source has userId (was linked before)
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo", userId: user.id, rating: 1050, gamesPlayed: 3 } });
    // Target is anonymous
    await prisma.playerRating.create({ data: { eventId: event.id, name: "G. Silva", rating: 1000, gamesPlayed: 1 } });

    const res = await POST(ctx(event.id, { sourceName: "Gonçalo", targetName: "G. Silva" }, { isOwner: true, isAdmin: false }));
    expect(res.status).toBe(200);

    const targetRating = await prisma.playerRating.findUnique({ where: { eventId_name: { eventId: event.id, name: "G. Silva" } } });
    expect(targetRating!.userId).toBe(user.id);
  });

  it("renames a legacy unlinked MvpVote on merge", async () => {
    const event = await seedEvent();
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo", rating: 1000 } });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo Silva", rating: 1000 } });

    const game = await prisma.game.create({ data: { eventId: event.id, dateTime: new Date(), status: "played" } });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: game.dateTime,
        teamOneName: "A",
        teamTwoName: "B",
        teamsSnapshot: JSON.stringify([
          { team: "A", players: [{ name: "Gonçalo", order: 0 }] },
          { team: "B", players: [{ name: "Voter", order: 0 }] },
        ]),
      },
    });

    await prisma.mvpVote.create({
      data: { gameHistoryId: history.id, voterPlayerId: "p1", voterName: "Voter", votedForPlayerId: "p2", votedForName: "Gonçalo" },
    });

    const res = await POST(ctx(event.id, { sourceName: "Gonçalo", targetName: "Gonçalo Silva" }, { isOwner: true, isAdmin: false }));
    expect(res.status).toBe(200);

    const vote = await prisma.mvpVote.findFirst({ where: { gameHistoryId: history.id } });
    expect(vote!.votedForName).toBe("Gonçalo Silva");
  });

  it("deletes source Player record if present", async () => {
    const event = await seedEvent();
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo", rating: 1000 } });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo Silva", rating: 1000 } });
    await prisma.player.create({ data: { name: "Gonçalo", eventId: event.id, order: 0 } });

    const res = await POST(ctx(event.id, { sourceName: "Gonçalo", targetName: "Gonçalo Silva" }, { isOwner: true, isAdmin: false }));
    expect(res.status).toBe(200);

    const sourcePlayer = await prisma.player.findFirst({ where: { eventId: event.id, name: "Gonçalo" } });
    expect(sourcePlayer).toBeNull();
  });

  it("does not leave ghost EventPlayer/GameParticipant for the source name", async () => {
    const user = await prisma.user.create({ data: { id: "u1", name: "Gonçalo Silva", email: "g@t.com", emailVerified: true } });
    const event = await seedEvent();
    await prisma.event.update({ where: { id: event.id }, data: { ownerId: null } });

    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo", rating: 1000 } });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo Silva", userId: user.id, rating: 1000 } });

    const game = await prisma.game.create({ data: { eventId: event.id, dateTime: new Date() } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });

    const sourceEp = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Gonçalo" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: sourceEp.id, order: 0 } });
    // Both identities own a row for this game: the duplicate rule must collapse them.
    const targetEpRow = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Gonçalo Silva", userId: user.id } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: targetEpRow.id, order: 1 } });
    await prisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: sourceEp.id, playerName: "Gonçalo", amount: 5, status: "pending" },
    });
    await prisma.gameHistory.create({
      data: { eventId: event.id, dateTime: game.dateTime, teamOneName: "A", teamTwoName: "B" },
    });

    const res = await POST(ctx(event.id, { sourceName: "Gonçalo", targetName: "Gonçalo Silva" }, { isOwner: true, isAdmin: false }));
    expect(res.status).toBe(200);

    // No ghost EventPlayer for source name
    const ghostEp = await prisma.eventPlayer.findUnique({
      where: { eventId_name: { eventId: event.id, name: "Gonçalo" } },
    });
    expect(ghostEp).toBeNull();

    // Target EventPlayer absorbs the GameParticipant
    const targetEp = await prisma.eventPlayer.findUnique({
      where: { eventId_name: { eventId: event.id, name: "Gonçalo Silva" } },
    });
    expect(targetEp).not.toBeNull();
    expect(targetEp!.userId).toBe(user.id);

    const participant = await prisma.gameParticipant.findFirst({
      where: { gameId: game.id },
      include: { eventPlayer: { select: { name: true } } },
    });
    expect(participant).not.toBeNull();
    expect(participant!.eventPlayer.name).toBe("Gonçalo Silva");

    // One durable row per game, and no durable row carries the merged-away name.
    expect(await prisma.gameParticipant.count({ where: { gameId: game.id } })).toBe(1);
    expect(await prisma.gamePayment.count({ where: { gameId: game.id, playerName: "Gonçalo Silva" } })).toBe(1);
    expect(await prisma.gamePayment.count({ where: { OR: [{ playerName: "Gonçalo" }, { eventPlayer: { name: "Gonçalo" } }] } })).toBe(0);
  });

  it("does not resurrect the merged-away identity when the expand runs again", async () => {
    const user = await prisma.user.create({ data: { id: "u1", name: "Gonçalo Silva", email: "g@t.com", emailVerified: true } });
    const event = await seedEvent({ eloEnabled: false });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo", rating: 1000 } });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo Silva", userId: user.id, rating: 1000 } });

    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date("2026-03-01"), status: "played", teamOneName: "A", teamTwoName: "B" },
    });
    const sourceEp = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Gonçalo" } });
    const targetEp = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Gonçalo Silva", userId: user.id } });
    await prisma.gameParticipant.createMany({
      data: [
        { gameId: game.id, eventPlayerId: sourceEp.id, order: 0, team: "A" },
        { gameId: game.id, eventPlayerId: targetEp.id, order: 0, team: "B" },
      ],
    });
    await prisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: sourceEp.id, playerName: "Gonçalo", amount: 5, status: "pending" },
    });
    const snapshot = JSON.stringify([
      { team: "A", players: [{ name: "Gonçalo", order: 0 }] },
      { team: "B", players: [{ name: "Gonçalo Silva", order: 0 }] },
    ]);
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: game.dateTime, status: "played",
        teamOneName: "A", teamTwoName: "B", teamsSnapshot: snapshot,
        paymentsSnapshot: JSON.stringify([{ playerName: "Gonçalo", amount: 5, status: "pending" }]),
      },
    });

    const res = await POST(ctx(event.id, { sourceName: "Gonçalo", targetName: "Gonçalo Silva" }, { isOwner: true, isAdmin: false }));
    expect(res.status).toBe(200);

    // The next expand (a later claim/merge/purge, or the cron job) must not
    // recreate the merged-away identity from the frozen snapshot.
    await backfillUnifiedModel({ eventId: event.id });

    expect(await prisma.eventPlayer.findFirst({ where: { eventId: event.id, name: "Gonçalo" } })).toBeNull();
    expect(await prisma.gameParticipant.count({ where: { gameId: game.id, eventPlayer: { name: "Gonçalo" } } })).toBe(0);
    expect(await prisma.gameParticipant.count({ where: { gameId: game.id, eventPlayer: { name: "Gonçalo Silva" } } })).toBe(1);
    expect(await prisma.gamePayment.count({ where: { gameId: game.id, playerName: "Gonçalo" } })).toBe(0);
    expect(await prisma.gamePayment.count({ where: { gameId: game.id, playerName: "Gonçalo Silva" } })).toBe(1);
  });

  it("renames source EventPlayer to target when target has no EventPlayer yet", async () => {
    const event = await seedEvent();
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo", rating: 1000 } });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo Silva", rating: 1000 } });

    const game = await prisma.game.create({ data: { eventId: event.id, dateTime: new Date() } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Gonçalo" } });

    const res = await POST(ctx(event.id, { sourceName: "Gonçalo", targetName: "Gonçalo Silva" }, { isOwner: true, isAdmin: false }));
    expect(res.status).toBe(200);

    const ghostEp = await prisma.eventPlayer.findUnique({
      where: { eventId_name: { eventId: event.id, name: "Gonçalo" } },
    });
    expect(ghostEp).toBeNull();

    const targetEp = await prisma.eventPlayer.findUnique({
      where: { eventId_name: { eventId: event.id, name: "Gonçalo Silva" } },
    });
    expect(targetEp).not.toBeNull();
  });

  it("reassigns source children to target and drops overlapping game rows", async () => {
    const user = await prisma.user.create({ data: { id: "u1", name: "Gonçalo Silva", email: "g@t.com", emailVerified: true } });
    const event = await seedEvent();
    await prisma.event.update({ where: { id: event.id }, data: { ownerId: null } });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo", rating: 1000 } });
    await prisma.playerRating.create({ data: { eventId: event.id, name: "Gonçalo Silva", userId: user.id, rating: 1000 } });

    const game = await prisma.game.create({ data: { eventId: event.id, dateTime: new Date() } });
    const otherGame = await prisma.game.create({ data: { eventId: event.id, dateTime: new Date(Date.now() + 86400_000) } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });

    const sourceEp = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Gonçalo" } });
    const targetEp = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Gonçalo Silva", userId: user.id } });

    // Source participates in both games; target already in `game` → overlap
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: sourceEp.id, order: 0 } });
    await prisma.gameParticipant.create({ data: { gameId: otherGame.id, eventPlayerId: sourceEp.id, order: 0 } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: targetEp.id, order: 1 } });
    // Source has an RSVP answer to move + a payment to move + an overlapping RSVP to drop
    await prisma.rsvp.create({ data: { eventPlayerId: sourceEp.id, gameId: otherGame.id, status: "yes" } });
    await prisma.rsvp.create({ data: { eventPlayerId: sourceEp.id, gameId: game.id, status: "no" } });
    // Target already answered on `game` → source's overlapping rsvp is dropped
    await prisma.rsvp.create({ data: { eventPlayerId: targetEp.id, gameId: game.id, status: "yes" } });
    await prisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: sourceEp.id, playerName: "Gonçalo", amount: 5, status: "paid" },
    });

    const res = await POST(ctx(event.id, { sourceName: "Gonçalo", targetName: "Gonçalo Silva" }, { isOwner: true, isAdmin: false }));
    expect(res.status).toBe(200);

    // Overlapping game: source row dropped, target's row kept
    const gameParticipants = await prisma.gameParticipant.findMany({
      where: { gameId: game.id },
      include: { eventPlayer: { select: { name: true } } },
    });
    expect(gameParticipants).toHaveLength(1);
    expect(gameParticipants[0].eventPlayer.name).toBe("Gonçalo Silva");

    // Non-overlapping game: source participant moved to target
    const otherParticipants = await prisma.gameParticipant.findMany({
      where: { gameId: otherGame.id },
      include: { eventPlayer: { select: { name: true } } },
    });
    expect(otherParticipants).toHaveLength(1);
    expect(otherParticipants[0].eventPlayer.name).toBe("Gonçalo Silva");

    // RSVP moved to target
    const rsvp = await prisma.rsvp.findFirst({ where: { gameId: otherGame.id } });
    expect(rsvp?.eventPlayerId).toBe(targetEp.id);
    expect(rsvp?.status).toBe("yes");

    // Payment moved to target
    const payment = await prisma.gamePayment.findFirst({ where: { gameId: game.id } });
    expect(payment?.eventPlayerId).toBe(targetEp.id);

    // Ghost EventPlayer removed
    const ghost = await prisma.eventPlayer.findUnique({
      where: { eventId_name: { eventId: event.id, name: "Gonçalo" } },
    });
    expect(ghost).toBeNull();
  });
});
