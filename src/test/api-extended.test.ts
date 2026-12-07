import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { auth } from "~/lib/auth.server";
import { buildAccessCookie, hashPassword } from "~/lib/eventAccess";

const prisma = new PrismaClient();

// Import route handlers
import { GET as getHealth } from "~/pages/api/health";
import { PUT as updateBalanced } from "~/pages/api/events/[id]/balanced";
import { PUT as updateVisibility } from "~/pages/api/events/[id]/visibility";
import { PUT as updateElo } from "~/pages/api/events/[id]/elo";
import { PUT as updateHideEloInTeams } from "~/pages/api/events/[id]/hide-elo-in-teams";
import { PUT as updateLocation } from "~/pages/api/events/[id]/location";
import { PUT as updateTitle } from "~/pages/api/events/[id]/title";
import { POST as claimOwnership, DELETE as relinquishOwnership } from "~/pages/api/events/[id]/claim";
import { POST as transferOwnership } from "~/pages/api/events/[id]/transfer";
import { GET as getStatus } from "~/pages/api/events/[id]/status";
import { GET as getHistory } from "~/pages/api/events/[id]/history/index";
import { GET as getRatings } from "~/pages/api/events/[id]/ratings/index";
import { POST as recalculateRatings } from "~/pages/api/events/[id]/ratings/recalculate";
import { GET as getCalendar } from "~/pages/api/events/[id]/calendar";
import { GET as getCalendarIcs } from "~/pages/api/events/[id]/calendar.ics";
import { GET as getVapidKey } from "~/pages/api/push/vapid-public-key";
import { GET as getUserProfile, PATCH as patchUserProfile } from "~/pages/api/users/[id]";
import { GET as getMyGames } from "~/pages/api/me/games";
import { PUT as saveTeamNames } from "~/pages/api/events/[id]/team-names";
import { PUT as updateSport } from "~/pages/api/events/[id]/sport";

// ── Helpers ──────────────────────────────────────────────────────────────────

function ctx(params: Record<string, string>, body?: unknown, method = "GET", queryString?: string) {
  const urlStr = `http://localhost/api/test${queryString ? `?${queryString}` : ""}`;
  const request = new Request(urlStr, {
    method: body !== undefined ? (method === "GET" ? "POST" : method) : method,
    headers: { "content-type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { request, params, url: new URL(urlStr) } as any;
}

function putCtx(params: Record<string, string>, body: unknown) {
  return ctx(params, body, "PUT");
}

function patchCtx(params: Record<string, string>, body: unknown) {
  return ctx(params, body, "PATCH");
}

function deleteCtx(params: Record<string, string>, body?: unknown) {
  const request = new Request("http://localhost/api/test", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { request, params } as any;
}

async function seedEvent(overrides: Record<string, unknown> = {}) {
  const event = await prisma.event.create({
    data: {
      title: "Test Event",
      location: "Pitch A",
      dateTime: new Date(Date.now() + 86400_000),
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      ...overrides,
    },
  });
  return event.id;
}

async function seedUser(overrides: Record<string, unknown> = {}) {
  const id = `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const user = await prisma.user.create({
    data: {
      id,
      name: "Test User",
      email: `${id}@test.com`,
      emailVerified: false,
      ...overrides,
    },
  });
  return user;
}

async function seedHistory(eventId: string, overrides: Record<string, unknown> = {}) {
  return prisma.gameHistory.create({
    data: {
      eventId,
      dateTime: new Date(),
      status: "played",
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      ...overrides,
    },
  });
}

beforeEach(async () => {
  await resetRateLimitStore();
  await resetApiRateLimitStore();
  await prisma.pushSubscription.deleteMany();
  await prisma.webhookSubscription.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.player.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ─── GET /api/health ─────────────────────────────────────────────────────────

describe("GET /api/health", () => {
  it("returns ok status", async () => {
    const res = await getHealth(ctx({}));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ok");
  });
});

// ─── PUT /api/events/[id]/balanced ───────────────────────────────────────────

describe("PUT /api/events/[id]/balanced", () => {
  it("toggles balanced mode", async () => {
    const id = await seedEvent();
    const res = await updateBalanced(putCtx({ id }, { balanced: true }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.balanced).toBe(true);
  });

  it("returns 404 for unknown event", async () => {
    const res = await updateBalanced(putCtx({ id: "nonexistent" }, { balanced: true }));
    expect(res.status).toBe(404);
  });

  it("returns 403 when event has owner and request is not from owner", async () => {
    const user = await seedUser();
    const id = await seedEvent({ ownerId: user.id });
    const res = await updateBalanced(putCtx({ id }, { balanced: true }));
    expect(res.status).toBe(403);
  });
});

// ─── PUT /api/events/[id]/elo ─────────────────────────────────────────────────

describe("PUT /api/events/[id]/elo", () => {
  it("toggles ELO enabled", async () => {
    const id = await seedEvent();
    const res = await updateElo(putCtx({ id }, { eloEnabled: false }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.eloEnabled).toBe(false);
  });

  it("disabling ELO also disables balanced", async () => {
    const id = await seedEvent();
    await updateBalanced(putCtx({ id }, { balanced: true }));
    const res = await updateElo(putCtx({ id }, { eloEnabled: false }));
    expect(res.status).toBe(200);
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event!.balanced).toBe(false);
    expect(event!.eloEnabled).toBe(false);
  });

  it("returns 404 for unknown event", async () => {
    const res = await updateElo(putCtx({ id: "nonexistent" }, { eloEnabled: true }));
    expect(res.status).toBe(404);
  });

  it("returns 403 when event has owner and request is not from owner", async () => {
    const user = await seedUser();
    const id = await seedEvent({ ownerId: user.id });
    const res = await updateElo(putCtx({ id }, { eloEnabled: false }));
    expect(res.status).toBe(403);
  });
});

// ─── PUT /api/events/[id]/hide-elo-in-teams ──────────────────────────────────

describe("PUT /api/events/[id]/hide-elo-in-teams", () => {
  it("toggles hideEloInTeams", async () => {
    const id = await seedEvent();
    const res = await updateHideEloInTeams(putCtx({ id }, { hideEloInTeams: true }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.hideEloInTeams).toBe(true);
  });

  it("returns 404 for unknown event", async () => {
    const res = await updateHideEloInTeams(putCtx({ id: "nonexistent" }, { hideEloInTeams: true }));
    expect(res.status).toBe(404);
  });

  it("returns 403 when event has owner and request is not from owner", async () => {
    const user = await seedUser();
    const id = await seedEvent({ ownerId: user.id });
    const res = await updateHideEloInTeams(putCtx({ id }, { hideEloInTeams: true }));
    expect(res.status).toBe(403);
  });

  it("disabling ELO resets hideEloInTeams to the safe default", async () => {
    const id = await seedEvent();
    await updateHideEloInTeams(putCtx({ id }, { hideEloInTeams: false }));
    await updateElo(putCtx({ id }, { eloEnabled: false }));
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event!.hideEloInTeams).toBe(true);
    expect(event!.eloEnabled).toBe(false);
  });
});

// ─── PUT /api/events/[id]/visibility ─────────────────────────────────────────

describe("PUT /api/events/[id]/visibility", () => {
  it("toggles public visibility", async () => {
    const id = await seedEvent();
    const res = await updateVisibility(putCtx({ id }, { isPublic: true }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isPublic).toBe(true);
  });

  it("returns 404 for unknown event", async () => {
    const res = await updateVisibility(putCtx({ id: "nonexistent" }, { isPublic: true }));
    expect(res.status).toBe(404);
  });

  it("returns 403 when event has owner and request is not from owner", async () => {
    const user = await seedUser();
    const id = await seedEvent({ ownerId: user.id });
    const res = await updateVisibility(putCtx({ id }, { isPublic: true }));
    expect(res.status).toBe(403);
  });
});

// ─── PUT /api/events/[id]/location ───────────────────────────────────────────

describe("PUT /api/events/[id]/location", () => {
  it("updates location", async () => {
    const id = await seedEvent();
    const res = await updateLocation(putCtx({ id }, { location: "New Pitch" }));
    expect(res.status).toBe(200);
  });

  it("returns 404 for unknown event", async () => {
    const res = await updateLocation(putCtx({ id: "nonexistent" }, { location: "X" }));
    expect(res.status).toBe(404);
  });

  it("returns 403 when event has owner and request is not from owner", async () => {
    const user = await seedUser();
    const id = await seedEvent({ ownerId: user.id });
    const res = await updateLocation(putCtx({ id }, { location: "X" }));
    expect(res.status).toBe(403);
  });
});

// ─── PUT /api/events/[id]/title ──────────────────────────────────────────────

describe("PUT /api/events/[id]/title", () => {
  it("updates title", async () => {
    const id = await seedEvent();
    const res = await updateTitle(putCtx({ id }, { title: "New Title" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.title).toBe("New Title");
  });

  it("returns 404 for unknown event", async () => {
    const res = await updateTitle(putCtx({ id: "nonexistent" }, { title: "X" }));
    expect(res.status).toBe(404);
  });

  it("returns 400 for empty title", async () => {
    const id = await seedEvent();
    const res = await updateTitle(putCtx({ id }, { title: "   " }));
    expect(res.status).toBe(400);
  });

  it("returns 403 when event has owner and request is not from owner", async () => {
    const user = await seedUser();
    const id = await seedEvent({ ownerId: user.id });
    const res = await updateTitle(putCtx({ id }, { title: "X" }));
    expect(res.status).toBe(403);
  });
});

// ─── POST /api/events/[id]/claim ─────────────────────────────────────────────

describe("POST /api/events/[id]/claim", () => {
  it("returns 401 for unauthenticated user", async () => {
    const id = await seedEvent();
    const res = await claimOwnership(ctx({ id }, {}));
    expect(res.status).toBe(401);
  });
});

// ─── DELETE /api/events/[id]/claim ───────────────────────────────────────────

describe("DELETE /api/events/[id]/claim", () => {
  it("returns 401 for unauthenticated user", async () => {
    const user = await seedUser();
    const id = await seedEvent({ ownerId: user.id });
    const res = await relinquishOwnership(deleteCtx({ id }));
    expect(res.status).toBe(401);
  });
});

// ─── POST /api/events/[id]/transfer ──────────────────────────────────────────

describe("POST /api/events/[id]/transfer", () => {
  it("returns 404 for unknown event", async () => {
    const res = await transferOwnership(ctx({ id: "nonexistent" }, { targetUserId: "x" }));
    expect(res.status).toBe(404);
  });

  it("returns 403 for non-owner", async () => {
    const user = await seedUser();
    const id = await seedEvent({ ownerId: user.id });
    const res = await transferOwnership(ctx({ id }, { targetUserId: "x" }));
    expect(res.status).toBe(403);
  });
});

// ─── GET /api/events/[id]/status ─────────────────────────────────────────────

describe("GET /api/events/[id]/status", () => {
  it("returns event status with player breakdown", async () => {
    const id = await seedEvent({ maxPlayers: 2 });
    await prisma.player.createMany({
      data: [
        { name: "Alice", eventId: id },
        { name: "Bob", eventId: id },
        { name: "Charlie", eventId: id },
      ],
    });
    const res = await getStatus(ctx({ id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.players.active).toHaveLength(2);
    expect(body.players.bench).toHaveLength(1);
    expect(body.players.total).toBe(3);
    expect(body.players.spotsLeft).toBe(0);
  });

  it("returns 404 for unknown event", async () => {
    const res = await getStatus(ctx({ id: "nonexistent" }));
    expect(res.status).toBe(404);
  });
});

// ─── GET /api/events/[id]/history ────────────────────────────────────────────

describe("GET /api/events/[id]/history", () => {
  it("returns history entries", async () => {
    const id = await seedEvent();
    await seedHistory(id, {
      scoreOne: 3,
      scoreTwo: 2,
      teamsSnapshot: JSON.stringify([
        { team: "A", players: [{ name: "Alice", order: 0 }] },
        { team: "B", players: [{ name: "Bob", order: 0 }] },
      ]),
    });
    const res = await getHistory(ctx({ id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].editable).toBeUndefined();
  });

  it("returns 404 for unknown event", async () => {
    const res = await getHistory(ctx({ id: "nonexistent" }));
    expect(res.status).toBe(404);
  });

  it("handles cancelled games in history (no edit-window field)", async () => {
    const id = await seedEvent();
    await seedHistory(id, {
      status: "cancelled",
    });
    const res = await getHistory(ctx({ id }));
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].editable).toBeUndefined();
    expect(body.data[0].editableUntil).toBeUndefined();
  });
});

// ─── PATCH /api/events/[id]/history/[historyId] ──────────────────────────────
// Tests moved to auth-api.test.ts (endpoint now requires authentication)

// ─── GET /api/events/[id]/ratings ────────────────────────────────────────────

describe("GET /api/events/[id]/ratings", () => {
  it("returns ratings for the event owner", async () => {
    const user = await seedUser();
    const id = await seedEvent({ ownerId: user.id });
    await prisma.playerRating.create({
      data: { eventId: id, name: "Alice", rating: 1050, gamesPlayed: 5, wins: 3, draws: 1, losses: 1 },
    });
    vi.spyOn(auth.api, "getSession").mockResolvedValue({ user: { id: user.id, name: "Test User" } } as any);
    const res = await getRatings(ctx({ id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].name).toBe("Alice");
    expect(body.data[0].rating).toBe(1050);
  });

  it("returns 404 for unknown event", async () => {
    const res = await getRatings(ctx({ id: "nonexistent" }));
    expect(res.status).toBe(404);
  });

  it("returns 403 for a plain player (Skill Rating is owner/admin only)", async () => {
    const id = await seedEvent({ balanced: true } as any);
    await prisma.playerRating.create({
      data: { eventId: id, name: "Bob", rating: 1100, gamesPlayed: 3, wins: 2, draws: 0, losses: 1 },
    });
    await prisma.playerRating.create({
      data: { eventId: id, name: "Carol", rating: 950, gamesPlayed: 3, wins: 1, draws: 0, losses: 2 },
    });
    // No auth headers — simulates a non-owner viewing the event
    const res = await getRatings(ctx({ id }));
    expect(res.status).toBe(403);
  });
});

// ─── GET /api/events/[id]/calendar ───────────────────────────────────────────

describe("GET /api/events/[id]/calendar", () => {
  it("returns .ics file for event", async () => {
    const id = await seedEvent();
    const res = await getCalendar(ctx({ id }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/calendar");
    const body = await res.text();
    expect(body).toContain("BEGIN:VCALENDAR");
    expect(body).toContain("BEGIN:VEVENT");
    expect(body).toContain("END:VCALENDAR");
  });

  it("returns 404 for unknown event", async () => {
    const res = await getCalendar(ctx({ id: "nonexistent" }));
    expect(res.status).toBe(404);
  });

  it("includes recurrence rule for recurring events", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Weekly Game", location: "Pitch",
        dateTime: new Date(Date.now() + 86400_000),
        isRecurring: true,
        recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1, byDay: "TU" }),
      },
    });
    const res = await getCalendar(ctx({ id: event.id }));
    const body = await res.text();
    expect(body).toContain("RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=TU");
  });
});

describe("GET /api/events/[id]/calendar — password-locked events", () => {
  function cookieCtx(params: Record<string, string>, setCookie: string) {
    const request = new Request("http://localhost/api/test", {
      headers: { cookie: setCookie.split(";")[0] },
    });
    return { request, params } as any;
  }

  async function seedLockedEvent() {
    const owner = await seedUser();
    const storedPassword = hashPassword("secret");
    const id = await seedEvent({
      ownerId: owner.id,
      accessPassword: storedPassword,
      title: "Secret Event",
      location: "Secret Pitch",
    });
    return { id, owner, storedPassword };
  }

  it("denies an anonymous caller without leaking title, location or schedule", async () => {
    const { id } = await seedLockedEvent();

    const res = await getCalendar(ctx({ id }));

    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = await res.text();
    expect(body).not.toContain("Secret Event");
    expect(body).not.toContain("Secret Pitch");
    expect(body).not.toContain("DTSTART");
  });

  it("serves the owner", async () => {
    const { id, owner } = await seedLockedEvent();
    vi.spyOn(auth.api, "getSession").mockResolvedValue({ user: { id: owner.id } } as any);

    const res = await getCalendar(ctx({ id }));

    expect(res.status).toBe(200);
    expect(await res.text()).toContain("LOCATION:Secret Pitch");
  });

  it("serves an event admin", async () => {
    const { id } = await seedLockedEvent();
    const admin = await seedUser();
    await prisma.eventAdmin.create({ data: { eventId: id, userId: admin.id } });
    vi.spyOn(auth.api, "getSession").mockResolvedValue({ user: { id: admin.id } } as any);

    expect((await getCalendar(ctx({ id }))).status).toBe(200);
  });

  it("serves an invitee", async () => {
    const { id } = await seedLockedEvent();
    const invitee = await seedUser();
    await prisma.eventInvite.create({ data: { eventId: id, userId: invitee.id } });
    vi.spyOn(auth.api, "getSession").mockResolvedValue({ user: { id: invitee.id } } as any);

    expect((await getCalendar(ctx({ id }))).status).toBe(200);
  });

  it("serves a caller holding the ev_access cookie", async () => {
    const { id, storedPassword } = await seedLockedEvent();
    const cookie = buildAccessCookie(null, id, storedPassword);

    const res = await getCalendar(cookieCtx({ id }, cookie));

    expect(res.status).toBe(200);
    expect(await res.text()).toContain("LOCATION:Secret Pitch");
  });

  it("serves a caller holding an event-scoped calendar token", async () => {
    const { id } = await seedLockedEvent();
    const user = await seedUser();
    const token = await prisma.calendarToken.create({
      data: { token: "locked-event-token", userId: user.id, scope: "event", scopeId: id },
    });

    const res = await getCalendar(ctx({ id }, undefined, "GET", `token=${token.token}`));

    expect(res.status).toBe(200);
  });

  it("rejects a token scoped to a different event", async () => {
    const { id } = await seedLockedEvent();
    const user = await seedUser();
    const otherEvent = await seedEvent();
    const token = await prisma.calendarToken.create({
      data: { token: "other-event-token", userId: user.id, scope: "event", scopeId: otherEvent },
    });

    const res = await getCalendar(ctx({ id }, undefined, "GET", `token=${token.token}`));

    expect(res.status).toBe(403);
  });

  it("stops serving the feed after the token is revoked", async () => {
    const { id } = await seedLockedEvent();
    const user = await seedUser();
    const token = await prisma.calendarToken.create({
      data: { token: "revoked-calendar-token", userId: user.id, scope: "event", scopeId: id },
    });
    expect((await getCalendar(ctx({ id }, undefined, "GET", `token=${token.token}`))).status).toBe(200);

    await prisma.calendarToken.delete({ where: { token: token.token } });

    expect((await getCalendar(ctx({ id }, undefined, "GET", `token=${token.token}`))).status).toBe(403);
  });
});

describe("GET /api/events/[id]/calendar.ics — revoked token", () => {
  it("stops a locked event's feed once the token is revoked", async () => {
    const user = await seedUser();
    const id = await seedEvent({ accessPassword: hashPassword("secret") });
    const token = await prisma.calendarToken.create({
      data: { token: "revoked-ics-token", userId: user.id, scope: "event", scopeId: id },
    });
    expect((await getCalendarIcs(ctx({ id }, undefined, "GET", `token=${token.token}`))).status).toBe(200);

    await prisma.calendarToken.delete({ where: { token: token.token } });

    expect((await getCalendarIcs(ctx({ id }, undefined, "GET", `token=${token.token}`))).status).toBe(403);
  });
});

// ─── POST /api/events/[id]/ratings/recalculate ───────────────────────────────

describe("POST /api/events/[id]/ratings/recalculate", () => {
  it("recalculates ratings from history", async () => {
    const user = await seedUser();
    const id = await seedEvent({ ownerId: user.id });
    const teams = [
      { team: "A", players: [{ name: "Alice", order: 0 }] },
      { team: "B", players: [{ name: "Bob", order: 0 }] },
    ];
    await seedHistory(id, {
      scoreOne: 3,
      scoreTwo: 1,
      teamsSnapshot: JSON.stringify(teams),
    });
    vi.spyOn(auth.api, "getSession").mockResolvedValue({ user: { id: user.id, name: "Test User" } } as any);
    const res = await recalculateRatings(ctx({ id }, {}));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.gamesProcessed).toBe(1);
    // Verify ratings were created
    const ratings = await prisma.playerRating.findMany({ where: { eventId: id } });
    expect(ratings).toHaveLength(2);
  });

  it("returns 404 for unknown event", async () => {
    const res = await recalculateRatings(ctx({ id: "nonexistent" }, {}));
    expect(res.status).toBe(404);
  });
});

// ─── GET /api/push/vapid-public-key ──────────────────────────────────────────

describe("GET /api/push/vapid-public-key", () => {
  it("returns the VAPID public key", async () => {
    const res = await getVapidKey(ctx({}));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveProperty("publicKey");
  });
});

// ─── GET /api/users/[id] ────────────────────────────────────────────────────

describe("GET /api/users/[id]", () => {
  it("returns user profile with games", async () => {
    const user = await seedUser();
    await seedEvent({ ownerId: user.id, isPublic: true });
    const res = await getUserProfile(ctx({ id: user.id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.user.name).toBe("Test User");
    expect(body.owned).toHaveLength(1);
    expect(body.stats.ownedGames).toBe(1);
    expect(body.isOwnProfile).toBe(false);
    // Email should not be visible to anonymous
    expect(body.user.email).toBeUndefined();
  });

  it("returns 404 for unknown user", async () => {
    const res = await getUserProfile(ctx({ id: "nonexistent" }));
    expect(res.status).toBe(404);
  });

  it("filters out private events for anonymous viewers", async () => {
    const user = await seedUser();
    await seedEvent({ ownerId: user.id, isPublic: false });
    await seedEvent({ ownerId: user.id, isPublic: true });
    const res = await getUserProfile(ctx({ id: user.id }));
    const body = await res.json();
    // Only public event visible
    expect(body.owned).toHaveLength(1);
    expect(body.stats.ownedGames).toBe(1);
  });

  it("includes joined events", async () => {
    const user = await seedUser();
    const eventId = await seedEvent({ isPublic: true });
    await prisma.player.create({ data: { name: user.name, eventId, userId: user.id } });
    const res = await getUserProfile(ctx({ id: user.id }));
    const body = await res.json();
    expect(body.joined).toHaveLength(1);
  });
});

// ─── PATCH /api/users/[id] ──────────────────────────────────────────────────

describe("PATCH /api/users/[id]", () => {
  it("returns 403 for unauthenticated user", async () => {
    const user = await seedUser();
    const res = await patchUserProfile(patchCtx({ id: user.id }, { name: "New Name" }));
    expect(res.status).toBe(403);
  });
});

// ─── GET /api/me/games ──────────────────────────────────────────────────────

describe("GET /api/me/games", () => {
  it("returns 401 for unauthenticated user", async () => {
    const res = await getMyGames(ctx({}));
    expect(res.status).toBe(401);
  });
});

// ─── PUT /api/events/[id]/team-names — ownership branches ───────────────────

describe("PUT /api/events/[id]/team-names ownership", () => {
  it("returns 404 for unknown event", async () => {
    const res = await saveTeamNames(putCtx({ id: "nonexistent" }, { teamOneName: "A", teamTwoName: "B" }));
    expect(res.status).toBe(404);
  });

  it("returns 403 when event has owner and request is not from owner", async () => {
    const user = await seedUser();
    const id = await seedEvent({ ownerId: user.id });
    const res = await saveTeamNames(putCtx({ id }, { teamOneName: "A", teamTwoName: "B" }));
    expect(res.status).toBe(403);
  });
});

// ─── PUT /api/events/[id]/sport — ownership branches ────────────────────────

describe("PUT /api/events/[id]/sport ownership", () => {
  it("returns 403 when event has owner and request is not from owner", async () => {
    const user = await seedUser();
    const id = await seedEvent({ ownerId: user.id });
    const res = await updateSport(putCtx({ id }, { sport: "padel" }));
    expect(res.status).toBe(403);
  });
});
