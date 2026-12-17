import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { GET } from "~/pages/api/me/home";
import { PUT as updateDateTime } from "~/pages/api/events/[id]/datetime";
import { getSession } from "~/lib/auth.helpers.server";
import { authenticateRequest } from "~/lib/authenticate.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/auth.helpers.server")>();
  return { ...actual, getSession: vi.fn() };
});

vi.mock("~/lib/authenticate.server", () => ({
  authenticateRequest: vi.fn(),
}));

const mockGetSession = vi.mocked(getSession);
const mockAuthenticateRequest = vi.mocked(authenticateRequest);

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

beforeEach(async () => {
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.eventFollow.deleteMany();
  await prisma.player.deleteMany();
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

async function seedUser(id = "user-home-1") {
  return prisma.user.create({
    data: { id, name: "Home User", email: `${id}@test.com`, emailVerified: true },
  });
}

function authAs(userId: string) {
  mockAuthenticateRequest.mockResolvedValue(null);
  mockGetSession.mockResolvedValue({ user: { id: userId, name: "Home User" } } as any);
}

interface SeedOpts {
  title?: string;
  dateTime?: Date;
  isPublic?: boolean;
  ownerId?: string | null;
  status?: string;
  maxPlayers?: number;
  sport?: string;
  durationMinutes?: number;
  latitude?: number;
  longitude?: number;
}

async function seedEvent(opts: SeedOpts = {}) {
  const event = await prisma.event.create({
    data: {
      title: opts.title ?? "Game",
      location: "Pitch",
      dateTime: opts.dateTime ?? new Date(Date.now() + DAY),
      maxPlayers: opts.maxPlayers ?? 10,
      isPublic: opts.isPublic ?? false,
      ownerId: opts.ownerId ?? null,
      ...(opts.sport ? { sport: opts.sport } : {}),
      ...(opts.durationMinutes !== undefined ? { durationMinutes: opts.durationMinutes } : {}),
      ...(opts.latitude !== undefined ? { latitude: opts.latitude } : {}),
      ...(opts.longitude !== undefined ? { longitude: opts.longitude } : {}),
    },
  });
  if (opts.status) {
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: event.dateTime, status: opts.status },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
  }
  return event;
}

describe("GET /api/me/home", () => {
  it("returns 401 when not authenticated", async () => {
    mockAuthenticateRequest.mockResolvedValue(null);
    mockGetSession.mockResolvedValue(null);
    const res = await GET(ctx());
    expect(res.status).toBe(401);
  });

  it("returns owned upcoming events in upNext", async () => {
    const user = await seedUser();
    authAs(user.id);
    await seedEvent({ title: "My Owned", ownerId: user.id });
    const res = await GET(ctx());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.upNext.map((g: { title: string }) => g.title)).toEqual(["My Owned"]);
    expect(Array.isArray(body.actions)).toBe(true);
  });

  it("includes events the user plays (EventPlayer.userId) and admins", async () => {
    const user = await seedUser();
    authAs(user.id);
    const playing = await seedEvent({ title: "Playing" });
    await prisma.eventPlayer.create({ data: { eventId: playing.id, name: "Home User", userId: user.id } });
    const admin = await seedEvent({ title: "Adminning" });
    await prisma.eventAdmin.create({ data: { eventId: admin.id, userId: user.id } });
    const res = await GET(ctx());
    const body = await res.json();
    const byTitle = new Map(body.upNext.map((g: { title: string; relation: string }) => [g.title, g]));
    expect(byTitle.get("Playing")).toMatchObject({ relation: "player" });
    expect(byTitle.get("Adminning")).toMatchObject({ relation: "admin" });
  });

  it("reports declined RSVP and pending invitation player state", async () => {
    const user = await seedUser();
    authAs(user.id);
    const declined = await seedEvent({ title: "Declined", status: "upcoming" });
    const declinedGame = await prisma.game.findFirstOrThrow({ where: { eventId: declined.id } });
    const declinedPlayer = await prisma.eventPlayer.create({ data: { eventId: declined.id, name: "Home User", userId: user.id } });
    await prisma.rsvp.create({ data: { eventPlayerId: declinedPlayer.id, gameId: declinedGame.id, status: "no", respondedAt: new Date() } });

    const pending = await seedEvent({ title: "Pending", status: "upcoming" });
    const pendingGame = await prisma.game.findFirstOrThrow({ where: { eventId: pending.id } });
    const pendingPlayer = await prisma.eventPlayer.create({ data: { eventId: pending.id, name: "Home User", userId: user.id } });
    await prisma.gameParticipant.create({ data: { gameId: pendingGame.id, eventPlayerId: pendingPlayer.id, status: "pending" } });

    const res = await GET(ctx());
    const body = await res.json();
    expect(body.upNext.find((g: { title: string }) => g.title === "Declined")).toMatchObject({ relation: "player", playerState: "out" });
    expect(body.upNext.find((g: { title: string }) => g.title === "Pending")).toMatchObject({ relation: "player", playerState: "pending" });
  });

  it("returns organizer relation for owned upcoming events", async () => {
    const user = await seedUser();
    authAs(user.id);
    await seedEvent({ title: "My Owned", ownerId: user.id });
    const res = await GET(ctx());
    const body = await res.json();
    expect(body.upNext.find((g: { title: string }) => g.title === "My Owned")).toMatchObject({ relation: "organizer" });
  });

  it("exposes currentGameId on an upNext item with a current game", async () => {
    const user = await seedUser();
    authAs(user.id);
    const event = await seedEvent({ title: "With Game", ownerId: user.id, status: "upcoming" });
    const game = await prisma.game.findFirstOrThrow({ where: { eventId: event.id } });

    const body = await (await GET(ctx())).json();

    expect(body.upNext).toHaveLength(1);
    expect(body.upNext[0].currentGameId).toBe(game.id);
  });

  it("exposes an explicit null currentGameId when the event has no current game", async () => {
    const user = await seedUser();
    authAs(user.id);
    await seedEvent({ title: "No Game", ownerId: user.id });

    const body = await (await GET(ctx())).json();

    expect(body.upNext).toHaveLength(1);
    expect(body.upNext[0]).toHaveProperty("currentGameId", null);
  });

  it("exposes currentGameId on an in-progress upNext item", async () => {
    const user = await seedUser();
    authAs(user.id);
    const live = await seedEvent({
      title: "Live",
      ownerId: user.id,
      dateTime: new Date(Date.now() - 10 * 60 * 1000),
      status: "upcoming",
    });
    const game = await prisma.game.findFirstOrThrow({ where: { eventId: live.id } });

    const body = await (await GET(ctx())).json();

    expect(body.upNext[0]).toMatchObject({ status: "in_progress", currentGameId: game.id });
  });

  it("exposes one currentGameId per deduped event the user owns, admins and plays", async () => {
    const user = await seedUser();
    authAs(user.id);
    const event = await seedEvent({ title: "All Roles", ownerId: user.id, status: "upcoming" });
    await prisma.eventAdmin.create({ data: { eventId: event.id, userId: user.id } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Home User", userId: user.id } });
    const game = await prisma.game.findFirstOrThrow({ where: { eventId: event.id } });

    const body = await (await GET(ctx())).json();

    expect(body.upNext).toHaveLength(1);
    expect(body.upNext[0]).toMatchObject({ id: event.id, currentGameId: game.id });
  });

  it("excludes past events and events the user is not involved in", async () => {
    const user = await seedUser();
    authAs(user.id);
    await seedEvent({ title: "Past", ownerId: user.id, dateTime: new Date(Date.now() - DAY) });
    await seedEvent({ title: "Someone Else", ownerId: null });
    const res = await GET(ctx());
    const body = await res.json();
    expect(body.upNext).toEqual([]);
  });

  it("pins a game that kicked off 10 minutes ago, then orders by kickoff ascending", async () => {
    const user = await seedUser();
    authAs(user.id);
    await seedEvent({ title: "Later", ownerId: user.id, dateTime: new Date(Date.now() + 3 * DAY) });
    await seedEvent({ title: "Sooner", ownerId: user.id, dateTime: new Date(Date.now() + DAY) });
    await seedEvent({
      title: "Live",
      ownerId: user.id,
      dateTime: new Date(Date.now() - 10 * 60 * 1000),
      // A status a production write path can produce; the phase comes from
      // kickoff + duration, not from a seeded "in_progress".
      status: "upcoming",
    });
    const res = await GET(ctx());
    const body = await res.json();
    expect(body.upNext.map((g: { title: string }) => g.title)).toEqual(["Live", "Sooner", "Later"]);
    expect(body.upNext[0].status).toBe("in_progress");
  });

  it("records a game as played after kickoff + duration, even with no score", async () => {
    const user = await seedUser();
    authAs(user.id);
    const ended = await seedEvent({
      title: "Finished",
      ownerId: user.id,
      dateTime: new Date(Date.now() - 2 * HOUR),
      durationMinutes: 60,
      status: "upcoming",
    });
    const res = await GET(ctx());
    expect(res.status).toBe(200);
    const game = await prisma.game.findFirstOrThrow({ where: { eventId: ended.id } });
    expect(game.status).toBe("played");
  });

  it("keeps a rescheduled game Up next when its old Game clock is in the past", async () => {
    const user = await seedUser();
    authAs(user.id);
    const event = await seedEvent({
      title: "Postponed",
      ownerId: user.id,
      // The occurrence the organizer moved to, the clock the card shows.
      dateTime: new Date(Date.now() + DAY),
    });
    // The current Game still points at the old, rained-out kickoff.
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() - 2 * HOUR), status: "upcoming" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });

    const res = await GET(ctx());
    const body = await res.json();
    expect(body.upNext.map((g: { title: string }) => g.title)).toContain("Postponed");
    expect((await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe("upcoming");
  });

  it("caps upNext at 3", async () => {
    const user = await seedUser();
    authAs(user.id);
    for (let i = 0; i < 5; i++) {
      await seedEvent({ title: `Game ${i}`, ownerId: user.id, dateTime: new Date(Date.now() + (i + 1) * DAY) });
    }
    const res = await GET(ctx());
    const body = await res.json();
    expect(body.upNext).toHaveLength(3);
  });

  it("returns soonest upcoming public events in discover, excluding involved ones", async () => {
    const user = await seedUser();
    authAs(user.id);
    await seedEvent({ title: "Mine", ownerId: user.id, isPublic: true, dateTime: new Date(Date.now() + DAY) });
    await seedEvent({ title: "Public Later", isPublic: true, dateTime: new Date(Date.now() + 4 * DAY) });
    await seedEvent({ title: "Public Sooner", isPublic: true, dateTime: new Date(Date.now() + 2 * DAY) });
    await seedEvent({ title: "Private", isPublic: false, dateTime: new Date(Date.now() + DAY) });
    await seedEvent({ title: "Public Past", isPublic: true, dateTime: new Date(Date.now() - DAY) });
    const res = await GET(ctx());
    const body = await res.json();
    expect(body.discover.map((g: { title: string }) => g.title)).toEqual(["Public Sooner", "Public Later"]);
  });

  it("excludes full public events from discover (no spots remaining)", async () => {
    const user = await seedUser();
    authAs(user.id);
    const full = await seedEvent({
      title: "Full",
      isPublic: true,
      maxPlayers: 2,
      dateTime: new Date(Date.now() + DAY),
    });
    await prisma.player.createMany({
      data: [
        { name: "A", eventId: full.id },
        { name: "B", eventId: full.id },
      ],
    });
    await seedEvent({ title: "Open", isPublic: true, maxPlayers: 4, dateTime: new Date(Date.now() + 2 * DAY) });
    const res = await GET(ctx());
    const body = await res.json();
    expect(body.discover.map((g: { title: string }) => g.title)).toEqual(["Open"]);
  });

  it("excludes events the user follows from discover", async () => {
    const user = await seedUser();
    authAs(user.id);
    const followed = await seedEvent({ title: "Followed", isPublic: true, dateTime: new Date(Date.now() + DAY) });
    await prisma.eventFollow.create({ data: { userId: user.id, eventId: followed.id } });
    await seedEvent({ title: "Open", isPublic: true, dateTime: new Date(Date.now() + 2 * DAY) });
    const res = await GET(ctx());
    const body = await res.json();
    expect(body.discover.map((g: { title: string }) => g.title)).toEqual(["Open"]);
  });

  it("does not count archived legacy Player rows toward spotsLeft", async () => {
    const user = await seedUser();
    authAs(user.id);
    const event = await seedEvent({
      title: "Open",
      isPublic: true,
      maxPlayers: 4,
      dateTime: new Date(Date.now() + DAY),
    });
    await prisma.player.createMany({
      data: [
        { name: "Active", eventId: event.id },
        { name: "Gone", eventId: event.id, archivedAt: new Date() },
      ],
    });
    const res = await GET(ctx());
    const body = await res.json();
    expect(body.discover).toHaveLength(1);
    expect(body.discover[0].playerCount).toBe(1);
    expect(body.discover[0].spotsLeft).toBe(3);
  });

  it("caps discover at 3", async () => {
    const user = await seedUser();
    authAs(user.id);
    for (let i = 0; i < 5; i++) {
      await seedEvent({ title: `Public ${i}`, isPublic: true, dateTime: new Date(Date.now() + (i + 1) * DAY) });
    }
    const res = await GET(ctx());
    const body = await res.json();
    expect(body.discover).toHaveLength(3);
  });

  it("ranks discover by distance to the user's inferred region", async () => {
    const user = await seedUser();
    authAs(user.id);
    // The user's own game is in Porto → the inferred origin is Porto.
    await seedEvent({ title: "Mine", ownerId: user.id, latitude: 41.15, longitude: -8.61 });
    // Far but sooner (Lisbon); near but later (Porto).
    await seedEvent({ title: "Far Sooner", isPublic: true, dateTime: new Date(Date.now() + DAY), latitude: 38.72, longitude: -9.14 });
    await seedEvent({ title: "Near Later", isPublic: true, dateTime: new Date(Date.now() + 3 * DAY), latitude: 41.16, longitude: -8.62 });
    const res = await GET(ctx());
    const body = await res.json();
    expect(body.discover.map((g: { title: string }) => g.title)).toEqual(["Near Later", "Far Sooner"]);
  });

  it("prefers the sports the user plays (distance bonus)", async () => {
    const user = await seedUser();
    authAs(user.id);
    await seedEvent({ title: "My Padel", ownerId: user.id, sport: "padel", latitude: 41.15, longitude: -8.61 });
    // ~0 km, but not a sport the user plays.
    await seedEvent({ title: "Football Near", isPublic: true, sport: "football-5v5", latitude: 41.15, longitude: -8.61 });
    // ~2.8 km, but the user's sport → ranks first via the match bonus.
    await seedEvent({ title: "Padel Farther", isPublic: true, sport: "padel", latitude: 41.17, longitude: -8.63 });
    const res = await GET(ctx());
    const body = await res.json();
    expect(body.discover.map((g: { title: string }) => g.title)).toEqual(["Padel Farther", "Football Near"]);
  });

  it("falls back to soonest-first when the user has no located games", async () => {
    const user = await seedUser();
    authAs(user.id);
    await seedEvent({ title: "Mine", ownerId: user.id });
    await seedEvent({ title: "Sooner", isPublic: true, dateTime: new Date(Date.now() + DAY) });
    await seedEvent({ title: "Later", isPublic: true, dateTime: new Date(Date.now() + 4 * DAY) });
    const res = await GET(ctx());
    const body = await res.json();
    expect(body.discover.map((g: { title: string }) => g.title)).toEqual(["Sooner", "Later"]);
  });

  it("suggests adding games when the viewer plays in an event they don't own", async () => {
    const user = await seedUser();
    authAs(user.id);
    const other = await seedUser("other-user");
    const event = await seedEvent({ title: "Someone Else's", ownerId: other.id });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Home User", userId: user.id } });
    const res = await GET(ctx());
    const body = await res.json();
    expect(body.suggestAddGames).toBe(true);
  });

  it("does not suggest adding games when the viewer only owns games", async () => {
    const user = await seedUser();
    authAs(user.id);
    await seedEvent({ title: "Mine", ownerId: user.id });
    const res = await GET(ctx());
    const body = await res.json();
    expect(body.suggestAddGames).toBe(false);
  });

  it("suggests adding games when the viewer owns no active events", async () => {
    const user = await seedUser();
    authAs(user.id);
    await seedEvent({ title: "Someone Else's", ownerId: null });
    const res = await GET(ctx());
    const body = await res.json();
    expect(body.suggestAddGames).toBe(true);
  });

  it("suggests adding games for a followed-only event when the viewer owns nothing", async () => {
    const user = await seedUser();
    authAs(user.id);
    const other = await seedUser("other-user");
    const event = await seedEvent({ title: "Followed", ownerId: other.id });
    await prisma.eventFollow.create({ data: { userId: user.id, eventId: event.id } });
    const res = await GET(ctx());
    const body = await res.json();
    expect(body.suggestAddGames).toBe(true);
  });

  it("surfaces pending invitations addressed to the viewer", async () => {
    const user = await seedUser();
    const owner = await seedUser("inviter-user");
    authAs(user.id);
    const event = await prisma.event.findUniqueOrThrow({ where: { id: (await seedEvent({ title: "Invited Me", ownerId: owner.id, status: "upcoming" })).id } });
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Home User", userId: user.id } });
    await prisma.playerInvite.create({
      data: {
        gameId: event.currentGameId!,
        eventPlayerId: ep.id,
        invitedByUserId: owner.id,
        token: "tok-invite-1",
        status: "pending",
      },
    });

    const res = await GET(ctx());
    const body = await res.json();
    expect(body.invitations).toHaveLength(1);
    expect(body.invitations[0].eventId).toBe(event.id);
    expect(body.invitations[0].eventTitle).toBe("Invited Me");
    expect(body.invitations[0].token).toBe("tok-invite-1");
    expect(body.invitations[0].invitedByName).toBe(owner.name);
  });

  it("keeps a pending invitation after the Event is moved later", async () => {
    const user = await seedUser();
    const owner = await seedUser("inviter-user");
    authAs(user.id);
    const event = await prisma.event.findUniqueOrThrow({
      where: { id: (await seedEvent({
        title: "Invited Later",
        ownerId: null,
        dateTime: new Date(Date.now() - HOUR),
        status: "upcoming",
      })).id },
    });
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Home User", userId: user.id } });
    await prisma.playerInvite.create({
      data: {
        gameId: event.currentGameId!,
        eventPlayerId: ep.id,
        invitedByUserId: owner.id,
        token: "tok-moved",
        status: "pending",
      },
    });

    // The Game is still in the past, so the invite is hidden before the move.
    expect((await (await GET(ctx())).json()).invitations).toHaveLength(0);

    const moved = new Date(Date.now() + DAY).toISOString();
    const res = await updateDateTime({
      request: new Request("http://localhost/api/test", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dateTime: moved }),
      }),
      params: { id: event.id },
    } as any);
    expect(res.status).toBe(200);

    const body = await (await GET(ctx())).json();
    expect(body.invitations).toHaveLength(1);
    expect(body.invitations[0].eventId).toBe(event.id);
    expect(body.invitations[0].token).toBe("tok-moved");
  });

  it("omits invitations for other people and accepted ones", async () => {
    const user = await seedUser();
    const owner = await seedUser("inviter-user");
    const someone = await seedUser("someone-else");
    authAs(user.id);
    const event = await prisma.event.findUniqueOrThrow({ where: { id: (await seedEvent({ title: "Not Mine", ownerId: owner.id, status: "upcoming" })).id } });
    const otherEp = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Someone", userId: someone.id } });
    await prisma.playerInvite.create({
      data: { gameId: event.currentGameId!, eventPlayerId: otherEp.id, invitedByUserId: owner.id, token: "tok-other", status: "pending" },
    });
    const mineEp = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Home User", userId: user.id } });
    await prisma.playerInvite.create({
      data: { gameId: event.currentGameId!, eventPlayerId: mineEp.id, invitedByUserId: owner.id, token: "tok-mine", status: "accepted" },
    });

    const res = await GET(ctx());
    const body = await res.json();
    expect(body.invitations).toEqual([]);
  });

  it("reports recent direct roster adds so the viewer notices them", async () => {
    const user = await seedUser();
    const owner = await seedUser("adder-user");
    authAs(user.id);
    const event = await prisma.event.findUniqueOrThrow({ where: { id: (await seedEvent({ title: "Added Me", ownerId: owner.id, status: "upcoming" })).id } });
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Home User", userId: user.id } });
    await prisma.gameParticipant.create({
      data: { gameId: event.currentGameId!, eventPlayerId: ep.id, status: "active" },
    });

    const res = await GET(ctx());
    const body = await res.json();
    expect(body.rosterAdds.map((r: { eventId: string }) => r.eventId)).toContain(event.id);
    expect(body.rosterAdds[0].eventTitle).toBe("Added Me");
  });

  it("does not report pending invitees as direct roster adds", async () => {
    const user = await seedUser();
    const owner = await seedUser("adder-user");
    authAs(user.id);
    const event = await prisma.event.findUniqueOrThrow({ where: { id: (await seedEvent({ title: "Pending Only", ownerId: owner.id, status: "upcoming" })).id } });
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Home User", userId: user.id } });
    await prisma.gameParticipant.create({
      data: { gameId: event.currentGameId!, eventPlayerId: ep.id, status: "pending" },
    });

    const res = await GET(ctx());
    const body = await res.json();
    expect(body.rosterAdds).toEqual([]);
  });

  it("does not report the viewer's own events as roster adds", async () => {
    const user = await seedUser();
    authAs(user.id);
    const event = await prisma.event.findUniqueOrThrow({ where: { id: (await seedEvent({ title: "My Own", ownerId: user.id, status: "upcoming" })).id } });
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Home User", userId: user.id } });
    await prisma.gameParticipant.create({
      data: { gameId: event.currentGameId!, eventPlayerId: ep.id, status: "active" },
    });

    const res = await GET(ctx());
    const body = await res.json();
    expect(body.rosterAdds).toEqual([]);
  });

  it("returns a null stake when the next game has no active Season", async () => {
    const user = await seedUser();
    authAs(user.id);
    await seedEvent({ title: "Plain", ownerId: user.id });

    const body = await (await GET(ctx())).json();
    expect(body.stake).toBeNull();
  });

  it("exposes the viewer's Season stake for the next game", async () => {
    const user = await seedUser();
    authAs(user.id);
    const event = await seedEvent({ title: "League", ownerId: user.id });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Home User", userId: user.id } });
    await prisma.season.create({
      data: {
        eventId: event.id,
        name: "Summer",
        status: "active",
        registrationOpensAt: new Date(Date.now() - 20 * DAY),
        registrationClosesAt: new Date(Date.now() + 20 * DAY),
        expectedGames: 8,
      },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() - 10 * DAY),
        status: "played",
        scoreOne: 3,
        scoreTwo: 0,
        teamOneName: "A",
        teamTwoName: "B",
        teamsSnapshot: JSON.stringify([
          { team: "A", players: [{ name: "Home User", order: 0 }] },
          { team: "B", players: [{ name: "Other", order: 0 }] },
        ]),
      },
    });

    const body = await (await GET(ctx())).json();
    expect(body.stake).toMatchObject({
      eventId: event.id,
      seasonName: "Summer",
      rp: 3,
      tier: 1,
      tierName: "Silver",
      place: 1,
      crew: null,
    });
  });
});
