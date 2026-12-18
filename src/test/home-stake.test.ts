import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { GET } from "~/pages/api/me/home";
import { getSession } from "~/lib/auth.helpers.server";
import { authenticateRequest } from "~/lib/authenticate.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/auth.helpers.server")>();
  return { ...actual, getSession: vi.fn() };
});
vi.mock("~/lib/authenticate.server", () => ({ authenticateRequest: vi.fn() }));

const mockGetSession = vi.mocked(getSession);
const mockAuthenticateRequest = vi.mocked(authenticateRequest);
const DAY = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  // These tables are not cleared by the older me-home suite; the stake reads them.
  await prisma.seasonRankSnapshot.deleteMany();
  await prisma.seasonMembership.deleteMany();
  await prisma.crew.deleteMany();
  await prisma.season.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.eventFollow.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.eventAdmin.deleteMany();
  await prisma.event.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();
  resetRateLimitStore();
  resetApiRateLimitStore();
  vi.clearAllMocks();
});

function ctx() {
  return {
    request: new Request("http://localhost/api/me/home", { method: "GET" }),
    params: {},
    url: new URL("http://localhost/api/me/home"),
  } as any;
}

async function seedUser(id: string) {
  return prisma.user.create({
    data: { id, name: id, email: `${id}@test.com`, emailVerified: true },
  });
}

function authAs(userId: string) {
  mockAuthenticateRequest.mockResolvedValue(null);
  mockGetSession.mockResolvedValue({ user: { id: userId, name: "Viewer" } } as any);
}

function history(at: Date) {
  return {
    dateTime: at,
    status: "played",
    isFriendly: false,
    scoreOne: 1,
    scoreTwo: 0,
    teamOneName: "T1",
    teamTwoName: "T2",
    teamsSnapshot: JSON.stringify([
      { team: "T1", players: [{ name: "Viewer", order: 0 }] },
      { team: "T2", players: [{ name: "Rival", order: 0 }] },
    ]),
  };
}

async function seedSeason(
  eventId: string,
  opts: { status?: string; from?: number; to?: number } = {},
) {
  return prisma.season.create({
    data: {
      eventId,
      name: "Autumn Season",
      status: opts.status ?? "active",
      registrationOpensAt: new Date(Date.now() + (opts.from ?? -10) * DAY),
      registrationClosesAt: new Date(Date.now() + (opts.to ?? 20) * DAY),
    },
  });
}

async function seedViewer(eventId: string, userId: string, crewId: string | null = null) {
  const ep = await prisma.eventPlayer.create({ data: { eventId, name: "Viewer", userId } });
  await prisma.eventPlayer.create({ data: { eventId, name: "Rival" } });
  if (crewId) {
    await prisma.seasonMembership.create({
      data: { seasonId: (await prisma.season.findFirst({ where: { eventId } }))!.id, eventPlayerId: ep.id, userId, crewId },
    });
  }
  return ep;
}

async function seedWin(eventId: string, at: Date) {
  await prisma.gameHistory.create({ data: { eventId, ...history(at) } });
}

async function upcomingEvent(title: string, rankEnabled = true) {
  return prisma.event.create({
    data: {
      title,
      location: "Pitch",
      dateTime: new Date(Date.now() + 2 * DAY),
      maxPlayers: 10,
      rankEnabled,
    },
  });
}

async function homeStake() {
  const res = await GET(ctx());
  const body = await res.json();
  return body.stake as Record<string, unknown> | null;
}

describe("GET /api/me/home — Home stake card (#2382)", () => {
  it("returns the viewer's RP, tier, Place, Crew place and RP to next tier", async () => {
    const user = await seedUser("u-stake");
    authAs(user.id);
    const event = await upcomingEvent("Stake game");
    const season = await seedSeason(event.id);
    const crew = await prisma.crew.create({ data: { seasonId: season.id, name: "The Crew" } });
    await seedViewer(event.id, user.id, crew.id);
    await seedWin(event.id, new Date(Date.now() - 3 * DAY));

    const stake = await homeStake();
    expect(stake).toMatchObject({
      eventId: event.id,
      seasonId: season.id,
      seasonName: "Autumn Season",
      rp: 3,
      place: 1,
      crewPlace: 1,
      crewName: "The Crew",
    });
    expect(typeof stake!.tier).toBe("number");
    expect(typeof stake!.tierName).toBe("string");
    expect(stake!.rpToNextTier).toBeGreaterThan(0);
    expect(typeof stake!.nextTierName).toBe("string");
  });

  it("leaves Crew place null for a viewer with no Crew", async () => {
    const user = await seedUser("u-uncrewed");
    authAs(user.id);
    const event = await upcomingEvent("Uncrewed game");
    await seedSeason(event.id);
    await seedViewer(event.id, user.id);
    await seedWin(event.id, new Date(Date.now() - 3 * DAY));

    const stake = await homeStake();
    expect(stake).not.toBeNull();
    expect(stake!.crewPlace).toBeNull();
    expect(stake!.crewName).toBeNull();
  });

  it("reports no next tier when the viewer is at the top Tier", async () => {
    const user = await seedUser("u-top");
    authAs(user.id);
    const event = await upcomingEvent("Top tier game");
    await seedSeason(event.id);
    await seedViewer(event.id, user.id);
    for (let i = 0; i < 8; i++) {
      await seedWin(event.id, new Date(Date.now() - (10 - i) * DAY));
    }

    const stake = await homeStake();
    expect(stake).not.toBeNull();
    expect(stake!.rp).toBe(24);
    expect(stake!.rpToNextTier).toBeNull();
    expect(stake!.nextTierName).toBeNull();
  });

  it("hides the card when no Season covers the next game", async () => {
    const user = await seedUser("u-no-season");
    authAs(user.id);
    const event = await upcomingEvent("No season game");
    await seedViewer(event.id, user.id);

    expect(await homeStake()).toBeNull();
  });

  it("hides the card when the covering Season is not active", async () => {
    const user = await seedUser("u-completed");
    authAs(user.id);
    const event = await upcomingEvent("Completed season game");
    await seedSeason(event.id, { status: "completed" });
    await seedViewer(event.id, user.id);

    expect(await homeStake()).toBeNull();
  });

  it("hides the card when Rank is disabled for the Event", async () => {
    const user = await seedUser("u-rank-off");
    authAs(user.id);
    const event = await upcomingEvent("Rank off game", false);
    await seedSeason(event.id);
    await seedViewer(event.id, user.id);
    await seedWin(event.id, new Date(Date.now() - 3 * DAY));

    expect(await homeStake()).toBeNull();
  });

  it("hides the card when the viewer has no standing in the table", async () => {
    const user = await seedUser("u-outside");
    authAs(user.id);
    const event = await upcomingEvent("Outside game");
    await seedSeason(event.id);
    // The viewer owns the Event (so it is Up next) but is not in the table.
    await prisma.event.update({ where: { id: event.id }, data: { ownerId: user.id } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Rival" } });
    await seedWin(event.id, new Date(Date.now() - 3 * DAY));

    expect(await homeStake()).toBeNull();
  });

  it("falls through to a later Up-next game when the soonest has no active Season", async () => {
    const user = await seedUser("u-fallthrough");
    authAs(user.id);
    const soon = await prisma.event.create({
      data: {
        title: "Soon, no season",
        location: "Pitch",
        dateTime: new Date(Date.now() + DAY),
        maxPlayers: 10,
      },
    });
    await prisma.eventPlayer.create({ data: { eventId: soon.id, name: "Viewer", userId: user.id } });
    const later = await upcomingEvent("Later, with season");
    const season = await seedSeason(later.id);
    await seedViewer(later.id, user.id);
    await seedWin(later.id, new Date(Date.now() - 3 * DAY));

    const stake = await homeStake();
    expect(stake).toMatchObject({ eventId: later.id, seasonId: season.id, rp: 3 });
  });

  it("returns no stake when Up next is empty", async () => {
    const user = await seedUser("u-empty");
    authAs(user.id);
    expect(await homeStake()).toBeNull();
  });
});
