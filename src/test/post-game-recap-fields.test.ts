import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { GET as getPostGameStatus } from "~/pages/api/events/[id]/post-game-status";
import { getSession, checkOwnership } from "~/lib/auth.helpers.server";

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn().mockResolvedValue(null),
  checkOwnership: vi.fn(),
}));

const mockGetSession = vi.mocked(getSession);
const mockCheckOwnership = vi.mocked(checkOwnership);

function ctx(params: Record<string, string>) {
  const url = "http://localhost/api/test";
  return { request: new Request(url, { method: "GET" }), params, url: new URL(url) } as any;
}

const kickoff = new Date(Date.now() - 3 * 3600_000);

async function seedLastGame(opts: { status?: string; scored?: boolean } = {}) {
  const event = await prisma.event.create({
    data: { title: "Recap", location: "Pitch", dateTime: new Date(Date.now() + 5 * 86_400_000), isRecurring: true, teamOneName: "Foxes", teamTwoName: "Lions" },
  });
  await prisma.gameHistory.create({
    data: {
      eventId: event.id, dateTime: kickoff, status: opts.status ?? "played",
      scoreOne: opts.scored === false ? null : 5, scoreTwo: opts.scored === false ? null : 3,
      teamOneName: "Foxes", teamTwoName: "Lions",
      teamsSnapshot: JSON.stringify([
        { team: "Foxes", players: [{ name: "Ana", order: 0 }] },
        { team: "Lions", players: [{ name: "Rui", order: 0 }] },
      ]),
    },
  });
  return event;
}

beforeEach(async () => {
  vi.clearAllMocks();
  mockGetSession.mockResolvedValue(null);
  await resetRateLimitStore();
  await resetApiRateLimitStore();
  for (const m of ["seasonRankSnapshot", "seasonMembership", "crew", "season", "mvpVote", "gamePayment", "gameParticipant", "game", "eventPlayer", "playerPayment", "eventCost", "gameHistory", "teamResult", "player", "event", "user"] as const) {
    await (prisma[m] as any).deleteMany();
  }
});

describe("post-game-status: recap fields", () => {
  it("reports which team the viewer played for", async () => {
    const event = await seedLastGame();
    mockGetSession.mockResolvedValue({ user: { id: "u-rui", name: "Rui" } } as any);
    mockCheckOwnership.mockResolvedValue(null as any);
    const json = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(json.viewerTeam).toBe(1);
  });

  it("matches the viewer's name case-insensitively", async () => {
    const event = await seedLastGame();
    mockGetSession.mockResolvedValue({ user: { id: "u-ana", name: " ANA " } } as any);
    mockCheckOwnership.mockResolvedValue(null as any);
    expect((await (await getPostGameStatus(ctx({ id: event.id }))).json()).viewerTeam).toBe(0);
  });

  it("reports the viewer's Game side when the frozen snapshot duplicates them (#2334)", async () => {
    const event = await prisma.event.create({
      data: { title: "Recap dup", location: "Pitch", dateTime: new Date(Date.now() + 5 * 86_400_000), isRecurring: true, teamOneName: "Foxes", teamTwoName: "Lions" },
    });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-dup", name: "Ana", email: "ana-dup@example.com", emailVerified: true } });
    const anaEp = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } });
    const bobEp = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: kickoff, status: "played", teamOneName: "Foxes", teamTwoName: "Lions", scoreOne: 5, scoreTwo: 3 },
    });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 0, team: "Foxes" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: anaEp.id, order: 0, team: "Lions" } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played",
        scoreOne: 5, scoreTwo: 3, teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Ana", order: 0 }, { name: "Bob", order: 1 }] },
          { team: "Lions", players: [{ name: "Ana", order: 0 }] },
        ]),
      },
    });
    mockGetSession.mockResolvedValue({ user: { id: "u-ana-dup", name: "Ana" } } as any);
    mockCheckOwnership.mockResolvedValue(null as any);
    const json = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    // The frozen snapshot puts Ana on both sides (unparseable); the drawn
    // Game puts her on Lions, so the viewer team is the Game side, not null
    // and not the snapshot's first-listed side.
    expect(json.viewerTeam).toBe(1);
  });

  it("has no viewerTeam for a duplicate-player snapshot with no Game (#2334)", async () => {
    const event = await prisma.event.create({
      data: { title: "Recap dup no-game", location: "Pitch", dateTime: new Date(Date.now() + 5 * 86_400_000), isRecurring: true, teamOneName: "Foxes", teamTwoName: "Lions" },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played",
        scoreOne: 5, scoreTwo: 3, teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Ana", order: 0 }] },
          { team: "Lions", players: [{ name: "Ana", order: 0 }, { name: "Rui", order: 1 }] },
        ]),
      },
    });
    mockGetSession.mockResolvedValue({ user: { id: "u-ana-dup-nogame", name: "Ana" } } as any);
    mockCheckOwnership.mockResolvedValue(null as any);
    const json = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    // No Game to fall back to and the snapshot is unparseable: no side is
    // credited (replay/standings skip the game too), while who played is
    // still counted from the snapshot names.
    expect(json.viewerTeam).toBeNull();
    expect(json.lastGamePlayerCount).toBe(2);
  });

  it("has no viewerTeam for an undrawn Game whose frozen snapshot duplicates the viewer (#2334)", async () => {
    const event = await prisma.event.create({
      data: { title: "Recap dup undrawn", location: "Pitch", dateTime: new Date(Date.now() + 5 * 86_400_000), isRecurring: true, teamOneName: "Foxes", teamTwoName: "Lions" },
    });
    const anaUser = await prisma.user.create({ data: { id: "u-ana-dup-undrawn", name: "Ana", email: "ana-dup-undrawn@example.com", emailVerified: true } });
    const anaEp = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: anaUser.id } });
    const bobEp = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob" } });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: kickoff, status: "played", teamOneName: "Foxes", teamTwoName: "Lions", scoreOne: 5, scoreTwo: 3 },
    });
    // No team assignment: the Game never drew sides, so there is no Game
    // side to fall back to — and the frozen snapshot that would be borrowed
    // for display duplicates Ana onto both sides.
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: anaEp.id, order: 0 } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bobEp.id, order: 1 } });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: kickoff, status: "played",
        scoreOne: 5, scoreTwo: 3, teamOneName: "Foxes", teamTwoName: "Lions",
        teamsSnapshot: JSON.stringify([
          { team: "Foxes", players: [{ name: "Ana", order: 0 }] },
          { team: "Lions", players: [{ name: "Ana", order: 0 }, { name: "Bob", order: 1 }] },
        ]),
      },
    });
    mockGetSession.mockResolvedValue({ user: { id: "u-ana-dup-undrawn", name: "Ana" } } as any);
    mockCheckOwnership.mockResolvedValue(null as any);
    const json = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(json.viewerTeam).toBeNull();
  });

  it("has no viewerTeam for someone who did not play", async () => {
    const event = await seedLastGame();
    mockGetSession.mockResolvedValue({ user: { id: "u-zed", name: "Zed" } } as any);
    mockCheckOwnership.mockResolvedValue(null as any);
    expect((await (await getPostGameStatus(ctx({ id: event.id }))).json()).viewerTeam).toBeNull();
  });

  it("has no viewerTeam for a signed-out viewer, but still reports the result", async () => {
    const event = await seedLastGame();
    const json = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(json.viewerTeam).toBeNull();
    expect(json.scoreOne).toBe(5);
    expect(json.scoreTwo).toBe(3);
  });

  it("reports when the last game was played", async () => {
    const event = await seedLastGame();
    const json = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(json.lastGameDateTime).toBe(kickoff.toISOString());
  });

  it("has no last game when the event has not been played yet", async () => {
    const event = await prisma.event.create({ data: { title: "New", location: "P", dateTime: new Date(Date.now() + 86_400_000) } });
    const json = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(json.lastGameDateTime).toBeNull();
    expect(json.viewerTeam).toBeNull();
  });

  it("keeps the cancelled payload neutral (no last game, no viewerTeam)", async () => {
    const event = await seedLastGame({ status: "cancelled" });
    const json = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(json.lastGameDateTime).toBeNull();
    expect(json.viewerTeam).toBeNull();
  });

  it("treats an ended one-off with no history row as a last game (kickoff = event date)", async () => {
    const ended = new Date(Date.now() - 3 * 3600_000);
    const event = await prisma.event.create({ data: { title: "One-off", location: "P", dateTime: ended } });
    const json = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(json.lastGameDateTime).toBe(ended.toISOString());
    expect(json.hasScore).toBe(false);
    expect(json.latestHistoryId).toBeNull();
  });

  it("matches the viewer through their linked player when the account name differs", async () => {
    const event = await seedLastGame();
    await prisma.user.create({ data: { id: "u-link", name: "anab99", email: "anab@example.com", emailVerified: true } });
    await prisma.player.create({ data: { eventId: event.id, name: "Rui", userId: "u-link" } });
    mockGetSession.mockResolvedValue({ user: { id: "u-link", name: "anab99" } } as any);
    mockCheckOwnership.mockResolvedValue(null as any);
    const json = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(json.isPlayer).toBe(true);
    expect(json.viewerTeam).toBe(1);
    expect(json.viewerNames).toEqual(expect.arrayContaining(["anab99", "Rui"]));
  });

  it("includes the linked roster name of the payment rows in viewerNames", async () => {
    const event = await seedLastGame();
    await prisma.user.create({ data: { id: "u-ep", name: "Account", email: "acc@example.com", emailVerified: true } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: "u-ep" } });
    mockGetSession.mockResolvedValue({ user: { id: "u-ep", name: "Account" } } as any);
    mockCheckOwnership.mockResolvedValue(null as any);
    const json = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(json.viewerNames).toEqual(expect.arrayContaining(["Account", "Ana"]));
    expect(json.viewerTeam).toBe(0);
  });

  it("has no viewerNames for a signed-out viewer", async () => {
    const event = await seedLastGame();
    expect((await (await getPostGameStatus(ctx({ id: event.id }))).json()).viewerNames).toEqual([]);
  });

  it("reports whether the collector has payment details to show", async () => {
    const event = await prisma.event.create({
      data: { title: "Pay", location: "P", dateTime: kickoff, teamOneName: "Foxes", teamTwoName: "Lions" },
    });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: kickoff, status: "played", payerExternalName: "Maria" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const ana = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ana.id, order: 0 } });
    await prisma.gamePayment.create({ data: { gameId: game.id, eventPlayerId: ana.id, playerName: "Ana", amount: 5, status: "pending" } });
    const cost = await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 10, currency: "EUR" } });

    expect((await (await getPostGameStatus(ctx({ id: event.id }))).json()).payerHasPaymentDetails).toBe(false);

    await prisma.eventCost.update({ where: { id: cost.id }, data: { paymentMethods: JSON.stringify([{ type: "mbway", value: "911111111" }]) } });
    expect((await (await getPostGameStatus(ctx({ id: event.id }))).json()).payerHasPaymentDetails).toBe(true);
  });

  it("hands the payer's ways to be paid only to someone who is part of the game", async () => {
    const event = await prisma.event.create({
      data: { title: "Pay", location: "P", dateTime: kickoff, teamOneName: "Foxes", teamTwoName: "Lions" },
    });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: kickoff, status: "played", payerExternalName: "Maria" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const ana = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: "u-ana-m" } }).catch(async () => {
      await prisma.user.create({ data: { id: "u-ana-m", name: "Ana", email: "ana-m@example.com", emailVerified: true } });
      return prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana", userId: "u-ana-m" } });
    });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ana.id, order: 0 } });
    await prisma.gamePayment.create({ data: { gameId: game.id, eventPlayerId: ana.id, playerName: "Ana", amount: 5, status: "pending" } });
    await prisma.eventCost.create({
      data: { eventId: event.id, totalAmount: 10, currency: "EUR", paymentMethods: JSON.stringify([{ type: "mbway", value: "911111111" }, { type: "revolut_link", value: "https://revolut.me/maria" }]) },
    });

    // A signed-out visitor learns that there are details, never what they are.
    const visitor = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(visitor.payerHasPaymentDetails).toBe(true);
    expect(visitor).not.toHaveProperty("payerPaymentMethods");

    // A player of that game gets them, to open or copy.
    mockGetSession.mockResolvedValue({ user: { id: "u-ana-m", name: "Ana" } } as any);
    mockCheckOwnership.mockResolvedValue(null as any);
    const player = await (await getPostGameStatus(ctx({ id: event.id }))).json();
    expect(player.payerPaymentMethods).toEqual([
      { type: "mbway", value: "911111111" },
      { type: "revolut_link", value: "https://revolut.me/maria" },
    ]);

    // The poll leaves them out, like every field that cannot change while the page is open.
    const poll = await (await getPostGameStatus({ request: new Request("http://localhost/api/test?poll=1"), params: { id: event.id } } as any)).json();
    expect(poll).not.toHaveProperty("payerPaymentMethods");
  });

  it("counts how many people played the last game", async () => {
    const event = await seedLastGame();
    expect((await (await getPostGameStatus(ctx({ id: event.id }))).json()).lastGamePlayerCount).toBe(2);
  });

describe("post-game-status: Season Rank (RP are Season points)", () => {
  async function seedSeason(eventId: string) {
    const season = await prisma.season.create({
      data: {
        eventId,
        name: "Spring",
        status: "active",
        registrationOpensAt: new Date(Date.now() - 30 * 86_400_000),
        registrationClosesAt: new Date(Date.now() + 30 * 86_400_000),
      },
    });
    for (const [id, name] of [["u-ana", "Ana"], ["u-rui", "Rui"]] as const) {
      await prisma.user.create({ data: { id, name, email: `${id}@example.com` } });
      const player = await prisma.eventPlayer.create({ data: { eventId, name, userId: id } });
      await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: player.id, userId: id, status: "active" } });
    }
    return season;
  }

  it("reports the winner's exact +3 RP, Place and standing", async () => {
    const event = await seedLastGame();
    const season = await seedSeason(event.id);
    mockGetSession.mockResolvedValue({ user: { id: "u-ana", name: "Ana" } } as any);
    mockCheckOwnership.mockResolvedValue(null as any);

    const json = await (await getPostGameStatus(ctx({ id: event.id }))).json();

    expect(json.seasonRank).toMatchObject({
      seasonId: season.id,
      counted: true,
      delta: 3,
      before: 0,
      after: 3,
      place: 1,
      placeBefore: 1,
      provisional: false,
      gamesThisSeason: 1,
    });
    expect(json.rankStanding).toMatchObject({ seasonId: season.id, rank: 3, place: 1, provisional: false, gamesThisSeason: 1 });
  });

  it("reports a loss as 0 RP and the Place it left the player in", async () => {
    const event = await seedLastGame();
    await seedSeason(event.id);
    mockGetSession.mockResolvedValue({ user: { id: "u-rui", name: "Rui" } } as any);
    mockCheckOwnership.mockResolvedValue(null as any);

    const json = await (await getPostGameStatus(ctx({ id: event.id }))).json();

    expect(json.seasonRank).toMatchObject({ delta: 0, before: 0, after: 0, place: 2 });
    expect(json.rankStanding).toMatchObject({ rank: 0, place: 2 });
  });
});
});
