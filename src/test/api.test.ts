import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { toDateTimeLocalValue } from "~/lib/timezones";

// Mock auth helpers — default to unauthenticated, tests override as needed
const mockGetSession = vi.fn().mockResolvedValue(null);
vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: (...args: any[]) => mockGetSession(...args),
  checkOwnership: vi.fn().mockResolvedValue({ isOwner: true, isAdmin: false, session: null }),
  checkEventAdmin: vi.fn().mockResolvedValue(false),
}));

// Mock geocoding — event creation calls resolveLocation() for the location
// text, which would otherwise make a real network request to Nominatim on
// every handler call. Tests must be offline and deterministic.
vi.mock("~/lib/geocode", () => ({
  resolveLocation: vi.fn(),
}));

// Import route handlers directly — they're plain async functions
import { POST as createEvent } from "~/pages/api/events/index";
import { resolveLocation } from "~/lib/geocode";
import { GET as getEvent } from "~/pages/api/events/[id]/index";
import { POST as addPlayer, DELETE as deletePlayer, PATCH as setPosition } from "~/pages/api/events/[id]/players";
import { POST as randomize } from "~/pages/api/events/[id]/randomize";
import { PUT as saveTeams } from "~/pages/api/events/[id]/teams";
import { PUT as saveTeamNames } from "~/pages/api/events/[id]/team-names";
import { GET as getKnownPlayers } from "~/pages/api/events/[id]/known-players";
import { PUT as updateSport } from "~/pages/api/events/[id]/sport";
import { GET as getPublicEvents } from "~/pages/api/events/public";
import { getCurrentGameSettlement, syncGamePayments } from "~/lib/settlement.server";
import { perPlayerShare } from "~/lib/gameCost";

// Minimal Astro APIContext factory
function ctx(params: Record<string, string>, body?: unknown, queryString?: string) {
  const urlStr = `http://localhost/api/test${queryString ? `?${queryString}` : ""}`;
  const request = new Request(urlStr, {
    method: body !== undefined ? "POST" : "GET",
    headers: { "content-type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { request, params, url: new URL(urlStr) } as any;
}

function putCtx(params: Record<string, string>, body: unknown) {
  const request = new Request("http://localhost/api/test", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { request, params } as any;
}

// Helper: create a real event in the DB and return its id
async function seedEvent(overrides: Partial<{
  title: string; location: string; dateTime: Date;
  teamOneName: string; teamTwoName: string;
}> = {}) {
  const event = await prisma.event.create({
    data: {
      title: overrides.title ?? "Test Event",
      location: overrides.location ?? "Pitch A",
      dateTime: overrides.dateTime ?? new Date(Date.now() + 86400_000),
      teamOneName: overrides.teamOneName ?? "Ninjas",
      teamTwoName: overrides.teamTwoName ?? "Gunas",
    },
  });
  return event.id;
}

beforeEach(async () => {
  mockGetSession.mockResolvedValue(null);
  vi.mocked(resolveLocation).mockResolvedValue(null);
  await resetRateLimitStore();
  await resetApiRateLimitStore();
  await prisma.gameHistory.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

// ─── POST /api/events ────────────────────────────────────────────────────────

describe("POST /api/events", () => {
  const future = new Date(Date.now() + 86400_000).toISOString();

  it("creates an event and returns its id", async () => {
    const res = await createEvent(ctx({}, {
      title: "Friday Footy", location: "Pitch B", dateTime: future,
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBeTruthy();
  });

  it("returns 400 when title is missing", async () => {
    const res = await createEvent(ctx({}, { location: "Pitch B", dateTime: future }));
    expect(res.status).toBe(400);
  });

  it("creates event without location (location is optional)", async () => {
    const res = await createEvent(ctx({}, { title: "X", dateTime: future }));
    expect(res.status).toBe(200);
  });

  it("stores the city the form sends, normalised (#1445)", async () => {
    const res = await createEvent(ctx({}, {
      title: "City Given", location: "Pitch B, wherever", dateTime: future, city: "  LISBOA ",
    }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.city).toBe("Lisboa");
  });

  it("guesses the city from the location when none is sent (#1445)", async () => {
    vi.mocked(resolveLocation).mockResolvedValueOnce(null as any);
    const res = await createEvent(ctx({}, {
      title: "Guessed City", location: "Campo Maior, lisboa", dateTime: future,
    }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.city).toBe("Lisboa");
  });

  it("stores no city when the organizer clears the field (#1445)", async () => {
    const res = await createEvent(ctx({}, {
      title: "No City", location: "Campo Maior, Lisboa", dateTime: future, city: "",
    }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.city).toBeNull();
  });

  it("returns 400 when dateTime is missing", async () => {
    const res = await createEvent(ctx({}, { title: "X", location: "Y" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 for invalid dateTime", async () => {
    const res = await createEvent(ctx({}, { title: "X", location: "Y", dateTime: "not-a-date" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 for past dateTime", async () => {
    const res = await createEvent(ctx({}, {
      title: "X", location: "Y", dateTime: new Date(Date.now() - 1000).toISOString(),
    }));
    expect(res.status).toBe(400);
  });

  it("defaults a signed-in organiser's new event to public (discoverable)", async () => {
    await prisma.user.create({
      data: { id: "user-1", name: "Org", email: "org@test.com", emailVerified: true },
    });
    mockGetSession.mockResolvedValueOnce({ user: { id: "user-1", name: "Org" } } as any);
    const res = await createEvent(ctx({}, {
      title: "Open Game", location: "Pitch", dateTime: future,
    }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.isPublic).toBe(true);
  });

  it("keeps an anonymous new event unlisted (ownerless-public is not editable)", async () => {
    const res = await createEvent(ctx({}, {
      title: "Anonymous Game", location: "Pitch", dateTime: future,
    }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.isPublic).toBe(false);
  });

  it("honours an explicit isPublic: false from a signed-in organiser", async () => {
    await prisma.user.create({
      data: { id: "user-1", name: "Org", email: "org@test.com", emailVerified: true },
    });
    mockGetSession.mockResolvedValueOnce({ user: { id: "user-1", name: "Org" } } as any);
    const res = await createEvent(ctx({}, {
      title: "Private Game", location: "Pitch", dateTime: future, isPublic: false,
    }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.isPublic).toBe(false);
  });

  it("creates a recurring event with recurrenceRule", async () => {
    const res = await createEvent(ctx({}, {
      title: "Weekly Game", location: "Pitch C", dateTime: future,
      isRecurring: true, recurrenceFreq: "weekly", recurrenceInterval: 1, recurrenceByDay: "TU",
    }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.recurrenceRule).toBeTruthy();
    expect(event?.nextResetAt).toBeTruthy();
  });

  it("sets nextResetAt to dateTime + durationMinutes (not hardcoded 1h)", async () => {
    const res = await createEvent(ctx({}, {
      title: "Padel Game", location: "Court 1", dateTime: future,
      sport: "padel", // padel defaults to 90 min
      isRecurring: true, recurrenceFreq: "weekly", recurrenceInterval: 1,
    }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event).toBeTruthy();
    // nextResetAt should be dateTime + 90 minutes (padel duration), not dateTime + 60 minutes
    const expectedResetAt = new Date(event!.dateTime.getTime() + 90 * 60 * 1000);
    expect(event!.nextResetAt!.getTime()).toBe(expectedResetAt.getTime());
  });

  it("converts datetime-local value using timezone on creation", async () => {
    // Send a datetime-local value (no Z suffix) with a timezone
    // 2030-07-15T20:00 in Europe/Lisbon (summer, UTC+1) should be stored as 2030-07-15T19:00:00Z
    const res = await createEvent(ctx({}, {
      title: "Lisbon Game", location: "Pitch",
      dateTime: "2030-07-15T20:00",
      timezone: "Europe/Lisbon",
    }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event!.dateTime.toISOString()).toBe("2030-07-15T19:00:00.000Z");
    expect(event!.timezone).toBe("Europe/Lisbon");
  });

  it("normalizes a spring-forward gap forward when creating an event", async () => {
    // 2027-03-28T01:30 does not exist in Europe/Lisbon (01:00 WET -> 02:00 WEST).
    // Forward normalization stores 01:30Z, which reopens as 02:30 WEST.
    const res = await createEvent(ctx({}, {
      title: "Lisbon DST Game", location: "Pitch",
      dateTime: "2027-03-28T01:30",
      timezone: "Europe/Lisbon",
    }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event!.dateTime.toISOString()).toBe("2027-03-28T01:30:00.000Z");
    expect(toDateTimeLocalValue(event!.dateTime, event!.timezone)).toBe("2027-03-28T02:30");
  });

  it("uses default team names when not provided", async () => {
    const res = await createEvent(ctx({}, { title: "X", location: "Y", dateTime: future }));
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.teamOneName).toBe("Ninjas");
    expect(event?.teamTwoName).toBe("Gunas");
  });

  it("returns 429 after rate limit is exceeded", async () => {
    const ip = `test-rate-limit-${Date.now()}`;
    const makeReq = () => {
      const request = new Request("http://localhost/api/test", {
        method: "POST",
        headers: { "content-type": "application/json", "fly-client-ip": ip },
        body: JSON.stringify({ title: "X", location: "Y", dateTime: future }),
      });
      return { request, params: {} } as any;
    };
    // Exhaust the limit (10 per hour)
    for (let i = 0; i < 10; i++) await createEvent(makeReq());
    const res = await createEvent(makeReq());
    expect(res.status).toBe(429);
  }, 30000);
});

// ─── GET /api/events/[id] ────────────────────────────────────────────────────

describe("GET /api/events/[id]", () => {
  it("returns event data", async () => {
    const id = await seedEvent();
    const res = await getEvent(ctx({ id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe(id);
    expect(body.title).toBe("Test Event");
  });

  it("returns 404 for unknown id", async () => {
    const res = await getEvent(ctx({ id: "nonexistent-id" }));
    expect(res.status).toBe(404);
  });

  it("serves an unlisted event by link without leaking PII to anonymous readers", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Unlisted", location: "Pitch",
        dateTime: new Date(Date.now() + 86400_000),
        isPublic: false,
      },
    });
    await prisma.player.createMany({
      data: [{ name: "Alice", eventId: event.id }],
    });

    const res = await getEvent(ctx({ id: event.id }));
    expect(res.status).toBe(200);
    const body = await res.json();

    // isPublic governs discovery, not access: an unlisted event is still
    // readable by id. But the anonymous payload must never carry account
    // emails, the password hash, or per-player payment data.
    expect(body.id).toBe(event.id);
    expect(body.players.map((p: { name: string }) => p.name)).toContain("Alice");
    expect(body.accessPassword).toBeUndefined();
    expect(body.declined).toEqual([]);
    expect(body.invited).toEqual([]);
    expect(body.postGameStatus).toBeNull();

    const keys = new Set<string>();
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") {
        for (const [k, v] of Object.entries(value)) {
          keys.add(k);
          walk(v);
        }
      }
    };
    walk(body);
    expect(keys.has("email")).toBe(false);
    expect(keys.has("accessPassword")).toBe(false);
  });

  it("includes postGameStatus in the payload so the UI can gate the banner on load", async () => {
    const id = await seedEvent();

    // Anonymous viewers never see the banner — no status block in the payload.
    const anonRes = await getEvent(ctx({ id }));
    expect(anonRes.status).toBe(200);
    expect((await anonRes.json()).postGameStatus ?? null).toBeNull();

    mockGetSession.mockResolvedValue({ user: { id: "test-user-1", name: "Test User" } });
    const res = await getEvent(ctx({ id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.postGameStatus).toBeTruthy();
    expect(typeof body.postGameStatus.gameEnded).toBe("boolean");
    // checkOwnership mock resolves owner — banner audience confirmed server-side.
    expect(body.postGameStatus.isParticipant).toBe(true);
  });

  it("carries the active Season so the post-game Ranking tile can open it", async () => {
    const id = await seedEvent();
    const read = async () => (await (await getEvent(ctx({ id }))).json()).activeSeason;
    expect(await read()).toBeNull();

    const now = Date.now();
    const season = await prisma.season.create({
      data: {
        eventId: id, name: "Spring Season", status: "active",
        registrationOpensAt: new Date(now - 86400_000), registrationClosesAt: new Date(now + 86400_000),
      },
    });
    // Neither of these is an active Season covering today: one is future registration, one is completed.
    await prisma.season.createMany({
      data: [
        { eventId: id, name: "Future Season", status: "registration", registrationOpensAt: new Date(now + 30 * 86400_000), registrationClosesAt: new Date(now + 60 * 86400_000) },
        { eventId: id, name: "Completed", status: "completed", registrationOpensAt: new Date(now - 86400_000), registrationClosesAt: new Date(now + 86400_000) },
      ],
    });

    expect(await read()).toEqual({ id: season.id, name: "Spring Season" });
  });

  it("publishes the competition lock for an active or under-review Season", async () => {
    const id = await seedEvent();
    const read = async () => (await (await getEvent(ctx({ id }))).json()).competitionLocked;
    expect(await read()).toBe(false);

    const now = Date.now();
    const season = await prisma.season.create({
      data: {
        eventId: id, name: "Locking Season", status: "active",
        registrationOpensAt: new Date(now - 86400_000), registrationClosesAt: new Date(now + 86400_000),
      },
    });
    expect(await read()).toBe(true);

    // Under review is the other status that locks the competition endpoint.
    await prisma.season.update({ where: { id: season.id }, data: { status: "review" } });
    expect(await read()).toBe(true);

    // A completed Season does not lock it.
    await prisma.season.update({ where: { id: season.id }, data: { status: "completed" } });
    expect(await read()).toBe(false);
  });

  it("tells even a signed-out viewer whether there is a last game to recap", async () => {
    const id = await seedEvent();
    const read = async () => (await (await getEvent(ctx({ id }))).json()).hasLastGame;
    expect(await read()).toBe(false);

    await prisma.gameHistory.create({ data: { eventId: id, dateTime: new Date(Date.now() - 86400_000 * 7), status: "played", teamOneName: "Ninjas", teamTwoName: "Gunas", teamsSnapshot: "[]" } });
    expect(await read()).toBe(true);

    // The newest history being a cancelled game means there is nothing to recap (same rule as the recap itself).
    await prisma.gameHistory.create({ data: { eventId: id, dateTime: new Date(Date.now() - 86400_000), status: "cancelled", teamOneName: "Ninjas", teamTwoName: "Gunas", teamsSnapshot: "[]" } });
    expect(await read()).toBe(false);
  });

  it("performs lazy recurrence reset when nextResetAt is in the past", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Recurring", location: "Pitch", dateTime: new Date(Date.now() - 7200_000),
        teamOneName: "Ninjas", teamTwoName: "Gunas",
        isRecurring: true,
        recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1 }),
        nextResetAt: new Date(Date.now() - 3600_000), // 1 hour ago
      },
    });
    const res = await getEvent(ctx({ id: event.id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.wasReset).toBe(true);
    // dateTime should have advanced
    expect(new Date(body.dateTime).getTime()).toBeGreaterThan(event.dateTime.getTime());
  });

  it("sets nextResetAt to newDateTime + durationMinutes after recurrence reset", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Recurring Padel", location: "Court",
        dateTime: new Date(Date.now() - 7200_000), // 2h ago
        teamOneName: "A", teamTwoName: "B",
        isRecurring: true,
        durationMinutes: 90, // padel-length game
        recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1 }),
        nextResetAt: new Date(Date.now() - 3600_000), // 1h ago
      },
    });
    const res = await getEvent(ctx({ id: event.id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.wasReset).toBe(true);
    // nextResetAt should be newDateTime + 90 minutes (durationMinutes), not + 60 minutes
    const newDateTime = new Date(body.dateTime);
    const expectedResetAt = new Date(newDateTime.getTime() + 90 * 60 * 1000);
    const actualResetAt = new Date(body.nextResetAt);
    expect(actualResetAt.getTime()).toBe(expectedResetAt.getTime());
  });

  it("resets a recurring event whose DateTime columns are stored as INTEGER (legacy pre-better-sqlite3 rows)", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Legacy Recurring", location: "Pitch",
        dateTime: new Date(Date.now() - 7200_000),
        teamOneName: "A", teamTwoName: "B",
        isRecurring: true,
        recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1 }),
        nextResetAt: new Date(Date.now() - 3600_000),
      },
    });
    // Simulate legacy storage: rows written by Prisma 6's built-in SQLite
    // connector hold DateTime as INTEGER epoch-ms. If the reset CAS binds the
    // comparison value in a different format (ISO8601 text), updateMany claims
    // 0 rows and the lazy reset silently no-ops.
    const rewritten = await prisma.$executeRawUnsafe(
      "UPDATE Event SET dateTime = ?, nextResetAt = ? WHERE id = ?",
      event.dateTime.getTime(), event.nextResetAt!.getTime(), event.id,
    );
    expect(rewritten).toBe(1);
    const res = await getEvent(ctx({ id: event.id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.wasReset).toBe(true);
    expect(new Date(body.dateTime).getTime()).toBeGreaterThan(event.dateTime.getTime());
  });

  it("creates a history snapshot on reset without an edit-window field", async () => {
    const oldDateTime = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000); // 7 days ago
    const event = await prisma.event.create({
      data: {
        title: "Weekly Game", location: "Pitch",
        dateTime: oldDateTime,
        teamOneName: "A", teamTwoName: "B",
        isRecurring: true,
        recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1 }),
        nextResetAt: new Date(Date.now() - 3600_000),
      },
    });
    const res = await getEvent(ctx({ id: event.id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.wasReset).toBe(true);

    const history = await prisma.gameHistory.findFirst({ where: { eventId: event.id } });
    expect(history).toBeTruthy();
    expect(history?.dateTime.toISOString()).toBe(oldDateTime.toISOString());
  });

  it("includes user image on linked players and null for guests (legacy branch)", async () => {
    const id = await seedEvent();
    await prisma.user.create({
      data: { id: "u-img", name: "Alice", email: "alice-img@t.com", emailVerified: true, image: "https://example.com/alice.jpg" },
    });
    await prisma.player.createMany({
      data: [
        { name: "Alice", eventId: id, userId: "u-img", order: 0 },
        { name: "Guest", eventId: id, userId: null, order: 1 },
      ],
    });
    const res = await getEvent(ctx({ id }));
    const body = await res.json();
    const byName = Object.fromEntries(body.players.map((p: any) => [p.name, p]));
    expect(byName["Alice"].image).toBe("https://example.com/alice.jpg");
    expect(byName["Guest"].image).toBeNull();
  });

  it("includes user image on players in the currentGameId (GameParticipant) branch", async () => {
    const id = await seedEvent();
    await prisma.user.create({
      data: { id: "u-gp", name: "Carol", email: "carol-gp@t.com", emailVerified: true, image: "https://example.com/carol.jpg" },
    });
    const game = await prisma.game.create({
      data: { eventId: id, dateTime: new Date(Date.now() + 86400_000), status: "upcoming" },
    });
    await prisma.event.update({ where: { id }, data: { currentGameId: game.id } });
    const ep = await prisma.eventPlayer.create({ data: { eventId: id, name: "Carol", userId: "u-gp" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ep.id, order: 0 } });
    const res = await getEvent(ctx({ id }));
    const body = await res.json();
    const byName = Object.fromEntries(body.players.map((p: any) => [p.name, p]));
    expect(byName["Carol"].image).toBe("https://example.com/carol.jpg");
  });
});

// ─── POST /api/events/[id]/players ──────────────────────────────────────────

/** An event with a current game, which is what makes the modern roster exist. */
async function seedEventWithGame(): Promise<string> {
  const id = await seedEvent();
  const game = await prisma.game.create({
    data: { eventId: id, dateTime: new Date(Date.now() + 86400_000), status: "upcoming" },
  });
  await prisma.event.update({ where: { id }, data: { currentGameId: game.id } });
  return id;
}

describe("player position preference (#1448)", () => {
  it("stores the position sent when adding a player", async () => {
    const id = await seedEventWithGame();
    const res = await addPlayer(ctx({ id }, { name: "Keeper", position: "GK" }));
    expect(res.status).toBe(200);

    const row = await prisma.eventPlayer.findFirst({ where: { eventId: id, name: "Keeper" } });
    expect(row?.position).toBe("GK");
  });

  it("stores no position when none is sent", async () => {
    const id = await seedEventWithGame();
    await addPlayer(ctx({ id }, { name: "Plain" }));

    const row = await prisma.eventPlayer.findFirst({ where: { eventId: id, name: "Plain" } });
    expect(row?.position).toBeNull();
  });

  it("refuses free text as a position", async () => {
    const id = await seedEventWithGame();
    const res = await addPlayer(ctx({ id }, { name: "Nope", position: "midfield" }));
    expect(res.status).toBe(400);
    expect(await prisma.eventPlayer.findFirst({ where: { eventId: id, name: "Nope" } })).toBeNull();
  });

  it("changes and clears the position on an existing row", async () => {
    const id = await seedEventWithGame();
    await addPlayer(ctx({ id }, { name: "Striker", position: "DEF" }));

    const changed = await setPosition(putCtx({ id }, { name: "Striker", position: "FWD" }));
    expect(changed.status).toBe(200);
    expect((await prisma.eventPlayer.findFirst({ where: { eventId: id, name: "Striker" } }))?.position).toBe("FWD");

    const cleared = await setPosition(putCtx({ id }, { name: "Striker", position: null }));
    expect(cleared.status).toBe(200);
    expect((await prisma.eventPlayer.findFirst({ where: { eventId: id, name: "Striker" } }))?.position).toBeNull();
  });

  it("returns 400 for an unknown position and 404 for an unknown player", async () => {
    const id = await seedEventWithGame();
    await addPlayer(ctx({ id }, { name: "Real" }));

    expect((await setPosition(putCtx({ id }, { name: "Real", position: "GK " }))).status).toBe(400);
    expect((await setPosition(putCtx({ id }, { name: "Ghost", position: "GK" }))).status).toBe(404);
  });

  it("serves the position on the roster payload", async () => {
    const id = await seedEventWithGame();
    await addPlayer(ctx({ id }, { name: "Shown", position: "MID" }));

    const body = await (await getEvent(ctx({ id }))).json();
    const row = (body.players as Array<{ name: string; position: string | null }>).find((p) => p.name === "Shown");
    expect(row?.position).toBe("MID");
  });
});

describe("POST /api/events/[id]/players", () => {
  it("adds a player", async () => {
    const id = await seedEvent();
    const res = await addPlayer(ctx({ id }, { name: "Alice" }));
    expect(res.status).toBe(200);
    const players = await prisma.player.findMany({ where: { eventId: id } });
    expect(players).toHaveLength(1);
    expect(players[0].name).toBe("Alice");
  });

  it("rejects adding a player when the current Game is cancelled", async () => {
    const id = await seedEvent();
    const game = await prisma.game.create({
      data: { eventId: id, dateTime: new Date(Date.now() + 86400_000), status: "cancelled" },
    });
    await prisma.event.update({ where: { id }, data: { currentGameId: game.id } });

    const res = await addPlayer(ctx({ id }, { name: "Alice" }));
    expect(res.status).toBe(409);
  });

  it("marks a name-only add as anonymous (no account to notify)", async () => {
    const id = await seedEvent();
    const res = await addPlayer(ctx({ id }, { name: "GuestGuy" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.anonymous).toBe(true);
  });

  it("does not mark an email-linked add as anonymous", async () => {
    const user = await prisma.user.create({
      data: { id: "u-anon-flag", name: "LinkedUser", email: "linked@t.com", emailVerified: true },
    });
    const id = await seedEvent();
    const res = await addPlayer(ctx({ id }, { name: user.name, email: user.email }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.anonymous).toBe(false);
  });

  it("returns 404 for unknown event", async () => {
    const res = await addPlayer(ctx({ id: "bad-id" }, { name: "Alice" }));
    expect(res.status).toBe(404);
  });

  it("returns 400 when name is empty", async () => {
    const id = await seedEvent();
    const res = await addPlayer(ctx({ id }, { name: "  " }));
    expect(res.status).toBe(400);
  });

  it("returns 409 for duplicate player name", async () => {
    const id = await seedEvent();
    await addPlayer(ctx({ id }, { name: "Bob" }));
    const res = await addPlayer(ctx({ id }, { name: "Bob" }));
    expect(res.status).toBe(409);
  });

  it("returns 403 when the game has already ended (roster locked on the event page)", async () => {
    // One-off event whose kickoff + duration are in the past — the roster is frozen.
    const id = await seedEvent({ dateTime: new Date(Date.now() - 7200_000) });
    const res = await addPlayer(ctx({ id }, { name: "Alice" }));
    expect(res.status).toBe(403);
    const players = await prisma.player.findMany({ where: { eventId: id } });
    expect(players).toHaveLength(0);
  });

  it("re-adding a soft-archived player un-archives them and places them at the end of the list", async () => {
    const id = await seedEvent();
    // Add three players: Alice (order 0), Bob (order 1), Charlie (order 2)
    await prisma.player.createMany({
      data: [
        { name: "Alice", eventId: id, order: 0 },
        { name: "Bob", eventId: id, order: 1 },
        { name: "Charlie", eventId: id, order: 2 },
      ],
    });
    // Soft-archive Bob directly (simulating DELETE /players behaviour).
    await prisma.player.updateMany({
      where: { eventId: id, name: "Bob" },
      data: { archivedAt: new Date() },
    });

    // Re-add Bob → should un-archive, not 409.
    const res = await addPlayer(ctx({ id }, { name: "Bob" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.reactivated).toBe(true);
    expect(body.resolvedName).toBe("Bob");

    // Bob is at the END of the list (queue mental model — joining = enqueue).
    const players = await prisma.player.findMany({
      where: { eventId: id, archivedAt: null },
      orderBy: { order: "asc" },
    });
    expect(players.map((p) => p.name)).toEqual(["Alice", "Charlie", "Bob"]);
    expect(players.find((p) => p.name === "Bob")?.archivedAt).toBeNull();
  });

  it("re-adding a player does not bump the current occupant of the original slot", async () => {
    const id = await seedEvent(); // maxPlayers: 5
    // Alice is at order 0. She leaves (gets archived).
    const alice = await prisma.player.create({
      data: { name: "Alice", eventId: id, order: 0 },
    });
    await prisma.player.update({
      where: { id: alice.id },
      data: { archivedAt: new Date() },
    });

    // Dave takes her slot (order 0).
    await prisma.player.create({ data: { name: "Dave", eventId: id, order: 0 } });

    // Alice re-joins. She goes to the end; Dave stays at order 0.
    const res = await addPlayer(ctx({ id }, { name: "Alice" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.reactivated).toBe(true);

    const players = await prisma.player.findMany({
      where: { eventId: id, archivedAt: null },
      orderBy: { order: "asc" },
    });
    expect(players.find((p) => p.name === "Dave")?.order).toBe(0);
    expect(players.find((p) => p.name === "Alice")?.order).toBe(1);
  });

  it("auto-randomizes teams when active player count reaches maxPlayers", async () => {
    // Create event with maxPlayers = 4 (small for test speed)
    const event = await prisma.event.create({
      data: { title: "Auto Rand", location: "Field", dateTime: new Date(Date.now() + 86400_000), teamOneName: "A", teamTwoName: "B", maxPlayers: 4 },
    });
    const id = event.id;

    // Add 3 players — no teams should exist yet
    await addPlayer(ctx({ id }, { name: "P1" }));
    await addPlayer(ctx({ id }, { name: "P2" }));
    await addPlayer(ctx({ id }, { name: "P3" }));
    let teams = await prisma.teamResult.findMany({ where: { eventId: id }, include: { members: true } });
    expect(teams).toHaveLength(0);

    // Add 4th player — should auto-randomize
    await addPlayer(ctx({ id }, { name: "P4" }));
    teams = await prisma.teamResult.findMany({ where: { eventId: id }, include: { members: true } });
    expect(teams).toHaveLength(2);
    const allMembers = teams.flatMap(t => t.members.map(m => m.name)).sort();
    expect(allMembers).toEqual(["P1", "P2", "P3", "P4"]);
  });

  it("does not auto-randomize if teams already exist", async () => {
    const event = await prisma.event.create({
      data: { title: "No Re-auto", location: "Field", dateTime: new Date(Date.now() + 86400_000), teamOneName: "A", teamTwoName: "B", maxPlayers: 3 },
    });
    const id = event.id;

    // Add 2 players and manually randomize
    await addPlayer(ctx({ id }, { name: "P1" }));
    await addPlayer(ctx({ id }, { name: "P2" }));
    await randomize(ctx({ id }, {}));

    // Teams exist now
    let teams = await prisma.teamResult.findMany({ where: { eventId: id }, include: { members: true } });
    expect(teams).toHaveLength(2);
    const membersBefore = teams.flatMap(t => t.members.map(m => m.name)).sort();

    // Add 3rd player (fills to maxPlayers) — should NOT re-randomize, just add to smaller team
    await addPlayer(ctx({ id }, { name: "P3" }));
    teams = await prisma.teamResult.findMany({ where: { eventId: id }, include: { members: true } });
    const membersAfter = teams.flatMap(t => t.members.map(m => m.name)).sort();
    expect(membersAfter).toEqual(["P1", "P2", "P3"]);
    // Original members should still be on their original teams
    expect(membersBefore.every(m => membersAfter.includes(m))).toBe(true);
  });

  it("re-activated player is added to existing teams", async () => {
    const event = await prisma.event.create({
      data: { title: "Re-add Teams", location: "Field", dateTime: new Date(Date.now() + 86400_000), teamOneName: "A", teamTwoName: "B", maxPlayers: 4 },
    });
    const id = event.id;

    // Add 3 players and randomize
    await addPlayer(ctx({ id }, { name: "P1" }));
    await addPlayer(ctx({ id }, { name: "P2" }));
    await addPlayer(ctx({ id }, { name: "P3" }));
    await randomize(ctx({ id }, {}));

    // Archive P3
    await prisma.player.updateMany({ where: { eventId: id, name: "P3" }, data: { archivedAt: new Date() } });
    // Remove P3 from teams
    await prisma.teamMember.deleteMany({ where: { name: "P3" } });

    // Re-add P3 — should be placed back into teams
    const res = await addPlayer(ctx({ id }, { name: "P3" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.reactivated).toBe(true);

    const teams = await prisma.teamResult.findMany({ where: { eventId: id }, include: { members: true } });
    const allMembers = teams.flatMap(t => t.members.map(m => m.name));
    expect(allMembers).toContain("P3");
  });
});

// ─── DELETE /api/events/[id]/players ────────────────────────────────────────

describe("DELETE /api/events/[id]/players", () => {
  it("archives a player by id", async () => {
    const id = await seedEvent();
    await prisma.player.create({ data: { name: "Carol", eventId: id } });
    const player = await prisma.player.findFirst({ where: { eventId: id } });

    const request = new Request("http://localhost/api/test", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ playerId: player!.id }),
    });
    const res = await deletePlayer({ request, params: { id } } as any);
    expect(res.status).toBe(200);
    // Soft-archive: the row is preserved with archivedAt set, but excluded from the active list.
    const remaining = await prisma.player.findMany({ where: { eventId: id, archivedAt: null } });
    expect(remaining).toHaveLength(0);
    const archived = await prisma.player.findFirst({ where: { eventId: id } });
    expect(archived?.archivedAt).not.toBeNull();
  });

  it("bench position notification excludes archived players from count", async () => {
    const id = await seedEvent();
    await prisma.event.update({ where: { id }, data: { maxPlayers: 2 } });

    // Two active players fill the roster
    await prisma.player.createMany({
      data: [
        { name: "Alice", eventId: id, order: 0 },
        { name: "Bob", eventId: id, order: 1 },
      ],
    });
    // Three archived (removed) players — should NOT inflate bench position
    await prisma.player.createMany({
      data: [
        { name: "Gone1", eventId: id, order: 10, archivedAt: new Date() },
        { name: "Gone2", eventId: id, order: 11, archivedAt: new Date() },
        { name: "Gone3", eventId: id, order: 12, archivedAt: new Date() },
      ],
    });

    // Clean notification jobs before adding the bench player
    await prisma.notificationJob.deleteMany();

    // Carol joins — she's the 1st bench player (position #1), not #4
    const res = await addPlayer(ctx({ id }, { name: "Carol" }));
    expect(res.status).toBe(200);

    // Verify the notification payload has correct bench position
    const job = await prisma.notificationJob.findFirst({
      where: { eventId: id, type: "player_joined_bench" },
    });
    expect(job).not.toBeNull();
    const payload = JSON.parse(job!.payload);
    expect(payload.params.position).toBe("1");
  });
});

// ─── POST /api/events/[id]/randomize ────────────────────────────────────────

describe("POST /api/events/[id]/randomize", () => {
  it("randomizes players into teams", async () => {
    const id = await seedEvent();
    await prisma.player.createMany({
      data: ["Alice", "Bob", "Carol", "Dave"].map((name) => ({ name, eventId: id })),
    });
    const res = await randomize(ctx({ id }));
    expect(res.status).toBe(200);
    const teams = await prisma.teamResult.findMany({ where: { eventId: id }, include: { members: true } });
    expect(teams).toHaveLength(2);
    const totalMembers = teams.reduce((s, t) => s + t.members.length, 0);
    expect(totalMembers).toBe(4);
  });

  it("returns 404 for unknown event", async () => {
    const res = await randomize(ctx({ id: "bad-id" }));
    expect(res.status).toBe(404);
  });

  it("returns 400 with fewer than 2 players", async () => {
    const id = await seedEvent();
    await prisma.player.create({ data: { name: "Solo", eventId: id } });
    const res = await randomize(ctx({ id }));
    expect(res.status).toBe(400);
  });

  it("excludes bench players from team randomization", async () => {
    const id = await seedEvent();
    await prisma.event.update({ where: { id }, data: { maxPlayers: 4 } });

    await prisma.player.createMany({
      data: [
        { name: "Alice", eventId: id, order: 0 },
        { name: "Bob", eventId: id, order: 1 },
        { name: "Carol", eventId: id, order: 2 },
        { name: "Dave", eventId: id, order: 3 },
        { name: "Eve", eventId: id, order: 4 },
        { name: "Frank", eventId: id, order: 5 },
      ],
    });

    const res = await randomize(ctx({ id }));
    expect(res.status).toBe(200);

    const teams = await prisma.teamResult.findMany({
      where: { eventId: id },
      include: { members: true },
    });

    const totalMembers = teams.reduce((s, t) => s + t.members.length, 0);

    expect(totalMembers).toBe(4);

    const allNames = teams.flatMap((t) => t.members.map((m) => m.name));
    expect(allNames).toContain("Alice");
    expect(allNames).toContain("Bob");
    expect(allNames).toContain("Carol");
    expect(allNames).toContain("Dave");
    expect(allNames).not.toContain("Eve");
    expect(allNames).not.toContain("Frank");
  });
});

// ─── PUT /api/events/[id]/teams ──────────────────────────────────────────────

describe("PUT /api/events/[id]/teams", () => {
  beforeEach(() => {
    mockGetSession.mockResolvedValue({ user: { id: "test-user-1", name: "Test User" } });
  });

  it("saves team assignments", async () => {
    const id = await seedEvent();
    await prisma.player.createMany({
      data: [
        { name: "Alice", eventId: id, order: 0 },
        { name: "Bob", eventId: id, order: 1 },
        { name: "Carol", eventId: id, order: 2 },
      ],
    });
    const matches = [
      { team: "Ninjas", players: [{ name: "Alice", order: 0 }, { name: "Bob", order: 1 }] },
      { team: "Gunas", players: [{ name: "Carol", order: 0 }] },
    ];
    const res = await saveTeams(putCtx({ id }, { matches }));
    expect(res.status).toBe(200);
    const teams = await prisma.teamResult.findMany({ where: { eventId: id }, include: { members: true } });
    expect(teams).toHaveLength(2);
  });

  it("rejects bench players in team assignments", async () => {
    const id = await seedEvent();
    await prisma.event.update({ where: { id }, data: { maxPlayers: 2 } });
    await prisma.player.createMany({
      data: [
        { name: "Alice", eventId: id, order: 0 },
        { name: "Bob", eventId: id, order: 1 },
        { name: "Carol", eventId: id, order: 2 },
      ],
    });

    const matches = [
      { team: "Ninjas", players: [{ name: "Alice", order: 0 }] },
      { team: "Gunas", players: [{ name: "Carol", order: 0 }] },
    ];

    const res = await saveTeams(putCtx({ id }, { matches }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("Carol");
  });

  it("accepts active players with non-contiguous order values (gaps from archives)", async () => {
    const id = await seedEvent();
    await prisma.event.update({ where: { id }, data: { maxPlayers: 4 } });
    // After archiving/re-adding, order values can have gaps (0, 1, 5, 7)
    // but these are still the first 4 active players
    await prisma.player.createMany({
      data: [
        { name: "Alice", eventId: id, order: 0 },
        { name: "Bob", eventId: id, order: 1 },
        { name: "Carol", eventId: id, order: 5 },
        { name: "Dave", eventId: id, order: 7 },
        { name: "Eve", eventId: id, order: 9 }, // bench
      ],
    });

    // Carol and Dave are active (positions 3 & 4) despite order > maxPlayers
    const matches = [
      { team: "Ninjas", players: [{ name: "Alice", order: 0 }, { name: "Carol", order: 1 }] },
      { team: "Gunas", players: [{ name: "Bob", order: 0 }, { name: "Dave", order: 1 }] },
    ];

    const res = await saveTeams(putCtx({ id }, { matches }));
    expect(res.status).toBe(200);
  });
});

// ─── PUT /api/events/[id]/team-names ────────────────────────────────────────

describe("PUT /api/events/[id]/team-names", () => {
  it("updates team names", async () => {
    const id = await seedEvent();
    const res = await saveTeamNames(putCtx({ id }, { teamOneName: "Eagles", teamTwoName: "Lions" }));
    expect(res.status).toBe(200);
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.teamOneName).toBe("Eagles");
    expect(event?.teamTwoName).toBe("Lions");
  });

  it("falls back to defaults when names are empty", async () => {
    const id = await seedEvent();
    await saveTeamNames(putCtx({ id }, { teamOneName: "", teamTwoName: "" }));
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.teamOneName).toBe("Ninjas");
    expect(event?.teamTwoName).toBe("Gunas");
  });

  it("falls back to defaults when names are null/undefined", async () => {
    const id = await seedEvent();
    await saveTeamNames(putCtx({ id }, {}));
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.teamOneName).toBe("Ninjas");
    expect(event?.teamTwoName).toBe("Gunas");
  });
});

// ─── Additional branch coverage ──────────────────────────────────────────────

describe("POST /api/events branch coverage", () => {
  const future = new Date(Date.now() + 86400_000).toISOString();

  it("reads IP from x-forwarded-for when fly-client-ip is absent", async () => {
    const request = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "1.2.3.4, 5.6.7.8" },
      body: JSON.stringify({ title: "X", location: "Y", dateTime: future }),
    });
    const res = await createEvent({ request, params: {} } as any);
    expect(res.status).toBe(200);
  });

  it("stores custom team names", async () => {
    const res = await createEvent(ctx({}, {
      title: "X", location: "Y", dateTime: future,
      teamOneName: "Wolves", teamTwoName: "Bears",
    }));
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.teamOneName).toBe("Wolves");
    expect(event?.teamTwoName).toBe("Bears");
  });

  it("creates recurring event with non-numeric interval (defaults to 1)", async () => {
    const res = await createEvent(ctx({}, {
      title: "X", location: "Y", dateTime: future,
      isRecurring: true, recurrenceFreq: "weekly", recurrenceInterval: "bad",
    }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    const rule = JSON.parse(event?.recurrenceRule ?? "{}");
    expect(rule.interval).toBe(1);
  });

  it("creates recurring event without byDay", async () => {
    const request = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "content-type": "application/json", "fly-client-ip": `unique-${Date.now()}-noday` },
      body: JSON.stringify({ title: "X", location: "Y", dateTime: future,
        isRecurring: true, recurrenceFreq: "monthly", recurrenceInterval: 1 }),
    });
    const res = await createEvent({ request, params: {} } as any);
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    const rule = JSON.parse(event?.recurrenceRule ?? "{}");
    expect(rule.byDay).toBeUndefined();
  });
});

describe("POST /api/events/[id]/players branch coverage", () => {
  it("rethrows non-P2002 errors", async () => {
    const id = await seedEvent();
    // Mock prisma.player.create to throw a generic error
    const original = prisma.player.create;
    (prisma.player as any).create = vi.fn().mockRejectedValueOnce(new Error("DB connection lost"));
    try {
      await expect(addPlayer(ctx({ id }, { name: "Alice" }))).rejects.toThrow("DB connection lost");
    } finally {
      (prisma.player as any).create = original;
    }
  });
});

// ─── GET /api/events/[id]/known-players ─────────────────────────────────────

describe("GET /api/events/[id]/known-players", () => {
  async function seedEventPlayer(eventId: string, name: string, gamesPlayed = 1, userId?: string | null) {
    await prisma.eventPlayer.create({
      data: { eventId, name, gamesPlayed, userId: userId ?? undefined },
    });
  }

  // Account-linked identities (userId, image, followers) are visible only to the
  // owner, an admin or an invitee, even on an unlocked Event.
  async function asEventOwner(eventId: string) {
    await prisma.user.create({
      data: { id: "kp-owner", name: "kp-owner", email: "kp-owner@test.com", emailVerified: true },
    });
    await prisma.event.update({ where: { id: eventId }, data: { ownerId: "kp-owner" } });
    mockGetSession.mockResolvedValue({ user: { id: "kp-owner", name: "" } } as any);
  }

  it("returns 404 for unknown event", async () => {
    const res = await getKnownPlayers(ctx({ id: "nonexistent" }));
    expect(res.status).toBe(404);
  });

  it("returns empty array when no history exists", async () => {
    const id = await seedEvent();
    const res = await getKnownPlayers(ctx({ id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.players).toEqual([]);
  });

  it("extracts player names from EventPlayer table", async () => {
    const id = await seedEvent();
    await seedEventPlayer(id, "Alice");
    await seedEventPlayer(id, "Bob");
    await seedEventPlayer(id, "Carol");
    const res = await getKnownPlayers(ctx({ id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.players).toHaveLength(3);
    expect(body.players.map((p: any) => p.name).sort()).toEqual(["Alice", "Bob", "Carol"]);
  });

  it("sorts by frequency (most games first)", async () => {
    const id = await seedEvent();
    await seedEventPlayer(id, "Alice", 2);
    await seedEventPlayer(id, "Bob", 1);
    await seedEventPlayer(id, "Carol", 1);
    const res = await getKnownPlayers(ctx({ id }));
    const body = await res.json();
    expect(body.players[0].name).toBe("Alice");
    expect(body.players[0].gamesPlayed).toBe(2);
  });

  it("returns a player with few games beyond the top 30 (SS regression)", async () => {
    const id = await seedEvent();
    // 35 regulars outrank a one-game anonymous player when sorted by games.
    for (let i = 0; i < 35; i++) {
      await seedEventPlayer(id, `Regular ${i}`, 35 - i);
    }
    // SS played once: EventPlayer.gamesPlayed is stale (0), PlayerRating knows better.
    await seedEventPlayer(id, "SS", 0);
    await prisma.playerRating.create({
      data: { eventId: id, name: "SS", rating: 969, gamesPlayed: 1 },
    });
    const res = await getKnownPlayers(ctx({ id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    const ss = body.players.find((p: any) => p.name === "SS");
    expect(ss).toBeDefined();
    expect(ss.gamesPlayed).toBe(1);
    expect(ss.userId).toBeNull();
  });

  it("filters by q before limiting, so a rare name is findable", async () => {
    const id = await seedEvent();
    for (let i = 0; i < 35; i++) {
      await seedEventPlayer(id, `Regular ${i}`, 35 - i);
    }
    await seedEventPlayer(id, "SS", 0);
    const res = await getKnownPlayers(ctx({ id }, undefined, "q=SS"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.players.map((p: any) => p.name)).toEqual(["SS"]);
  });

  it("excludes current players from suggestions", async () => {
    const id = await seedEvent();
    await prisma.player.createMany({ data: [{ name: "Alice", eventId: id }] });
    await seedEventPlayer(id, "Alice");
    await seedEventPlayer(id, "Bob");
    await seedEventPlayer(id, "Carol");
    const res = await getKnownPlayers(ctx({ id }));
    const body = await res.json();
    const names = body.players.map((p: any) => p.name);
    expect(names).not.toContain("Alice");
    expect(names).toContain("Bob");
    expect(names).toContain("Carol");
  });

  it("skips malformed JSON in teamsSnapshot (no-op — legacy test)", async () => {
    // This test is no longer relevant — EventPlayer has no JSON to parse.
    // Kept as a no-op to avoid renumbering.
    const id = await seedEvent();
    await seedEventPlayer(id, "Bob");
    await seedEventPlayer(id, "Carol");
    const res = await getKnownPlayers(ctx({ id }));
    const body = await res.json();
    expect(body.players).toHaveLength(2);
  });

  it("skips cancelled history entries", async () => {
    // EventPlayer-based: cancelled games don't create EventPlayers, so nothing to filter.
    const id = await seedEvent();
    const res = await getKnownPlayers(ctx({ id }));
    const body = await res.json();
    expect(body.players).toEqual([]);
  });

  it("skips entries with null teamsSnapshot", async () => {
    // EventPlayer-based: no JSON involved. Empty event → empty result.
    const id = await seedEvent();
    const res = await getKnownPlayers(ctx({ id }));
    const body = await res.json();
    expect(body.players).toEqual([]);
  });

  it("skips empty player names", async () => {
    const id = await seedEvent();
    // EventPlayer has a NOT NULL name constraint, so empty names can't be created.
    await seedEventPlayer(id, "Bob");
    const res = await getKnownPlayers(ctx({ id }));
    const body = await res.json();
    expect(body.players).toHaveLength(1);
    expect(body.players[0].name).toBe("Bob");
  });

  it("annotates suggestions with userId when name matches a registered user", async () => {
    const id = await seedEvent();
    await asEventOwner(id);
    await prisma.user.create({
      data: { id: "u-goncalo", name: "Gonçalo", email: "g-base@t.com", emailVerified: true },
    });
    await seedEventPlayer(id, "Gonçalo", 1, "u-goncalo");
    await seedEventPlayer(id, "Bob");
    const res = await getKnownPlayers(ctx({ id }));
    const body = await res.json();
    const byName = Object.fromEntries(body.players.map((p: any) => [p.name, p]));
    expect(byName["Gonçalo"].userId).toBe("u-goncalo");
    expect(byName["Bob"].userId).toBeNull();
  });

  it("matches user accounts accent- and case-insensitively for userId annotation", async () => {
    const id = await seedEvent();
    await asEventOwner(id);
    await prisma.user.create({
      data: { id: "u-g", name: "Gonçalo", email: "g-acc@t.com", emailVerified: true },
    });
    // EventPlayer created with exact name but userId already set
    await seedEventPlayer(id, "GONCALO", 1, "u-g");
    const res = await getKnownPlayers(ctx({ id }));
    const body = await res.json();
    expect(body.players).toHaveLength(1);
    expect(body.players[0].userId).toBe("u-g");
  });

  it("leaves userId null when multiple users share the name", async () => {
    const id = await seedEvent();
    await prisma.user.create({
      data: { id: "u-1", name: "Gonçalo", email: "g-dup1@t.com", emailVerified: true },
    });
    await prisma.user.create({
      data: { id: "u-2", name: "Gonçalo", email: "g-dup2@t.com", emailVerified: true },
    });
    // Anonymous EventPlayer (no userId linked)
    await seedEventPlayer(id, "Gonçalo");
    const res = await getKnownPlayers(ctx({ id }));
    const body = await res.json();
    expect(body.players[0].userId).toBeNull();
  });

  it("annotates suggestions with profile image for linked EventPlayers", async () => {
    const id = await seedEvent();
    await asEventOwner(id);
    await prisma.user.create({
      data: { id: "u-kp", name: "Gonçalo", email: "kp-img@t.com", emailVerified: true, image: "https://example.com/goncalo.jpg" },
    });
    await seedEventPlayer(id, "Gonçalo", 1, "u-kp");
    const res = await getKnownPlayers(ctx({ id }));
    const body = await res.json();
    expect(body.players[0].image).toBe("https://example.com/goncalo.jpg");
  });

  it("leaves image null for anonymous suggestions", async () => {
    const id = await seedEvent();
    await seedEventPlayer(id, "Bob");
    const res = await getKnownPlayers(ctx({ id }));
    const body = await res.json();
    expect(body.players[0].userId).toBeNull();
    expect(body.players[0].image).toBeNull();
  });

  it("annotates suggestions with profile image for follower-derived names", async () => {
    const id = await seedEvent();
    await asEventOwner(id);
    await prisma.user.create({
      data: { id: "u-fol", name: "Follower", email: "fol-img@t.com", emailVerified: true, image: "https://example.com/follower.jpg" },
    });
    await prisma.eventFollow.create({ data: { eventId: id, userId: "u-fol" } });
    const res = await getKnownPlayers(ctx({ id }));
    const body = await res.json();
    const byName = Object.fromEntries(body.players.map((p: any) => [p.name, p]));
    expect(byName["Follower"].image).toBe("https://example.com/follower.jpg");
  });
});

// ─── POST /api/events — sport field ─────────────────────────────────────────

describe("POST /api/events — sport field", () => {
  const future = new Date(Date.now() + 86400_000).toISOString();

  function sportCtx(body: unknown) {
    const request = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "content-type": "application/json", "fly-client-ip": `sport-test-${Date.now()}` },
      body: JSON.stringify(body),
    });
    return { request, params: {}, url: new URL("http://localhost/api/test") } as any;
  }

  it("creates event with default sport when not provided", async () => {
    const res = await createEvent(sportCtx({ title: "X", dateTime: future }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    expect(id).toBeTruthy();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.sport).toBe("football-5v5");
  });

  it("creates event with custom sport", async () => {
    const res = await createEvent(sportCtx({ title: "Padel Game", dateTime: future, sport: "padel" }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    expect(id).toBeTruthy();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.sport).toBe("padel");
  });

  it("truncates sport to 50 chars", async () => {
    const longSport = "a".repeat(100);
    const res = await createEvent(sportCtx({ title: "X", dateTime: future, sport: longSport }));
    expect(res.status).toBe(200);
    const { id } = await res.json();
    expect(id).toBeTruthy();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.sport.length).toBeLessThanOrEqual(50);
  });
});

// ─── PUT /api/events/[id]/sport ─────────────────────────────────────────────

describe("PUT /api/events/[id]/sport", () => {
  it("updates sport and resets maxPlayers to sport default", async () => {
    const id = await seedEvent();
    const res = await updateSport(putCtx({ id }, { sport: "padel" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.sport).toBe("padel");
    expect(body.maxPlayers).toBe(4);

    const event = await prisma.event.findUnique({ where: { id } });
    expect(event?.sport).toBe("padel");
    expect(event?.maxPlayers).toBe(4);
  });

  it("updates to football-7v7 and sets maxPlayers to 14", async () => {
    const id = await seedEvent();
    const res = await updateSport(putCtx({ id }, { sport: "football-7v7" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.sport).toBe("football-7v7");
    expect(body.maxPlayers).toBe(14);
  });

  it("returns 404 for unknown event", async () => {
    const res = await updateSport(putCtx({ id: "nonexistent" }, { sport: "padel" }));
    expect(res.status).toBe(404);
  });

  it("returns 400 when sport is empty", async () => {
    const id = await seedEvent();
    const res = await updateSport(putCtx({ id }, { sport: "" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when sport is missing", async () => {
    const id = await seedEvent();
    const res = await updateSport(putCtx({ id }, {}));
    expect(res.status).toBe(400);
  });

  it("uses default maxPlayers for unknown sport id", async () => {
    const id = await seedEvent();
    const res = await updateSport(putCtx({ id }, { sport: "unknown-sport" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.maxPlayers).toBe(10); // falls back to first preset default
  });

  it("notifies bench players when sport change increases maxPlayers", async () => {
    // Start with padel (maxPlayers=4), add 5 players so one is on bench
    const event = await prisma.event.create({
      data: {
        title: "Bench Promo Test", location: "Court",
        dateTime: new Date(Date.now() + 86400_000),
        sport: "padel", maxPlayers: 4,
      },
    });
    const user = await prisma.user.create({
      data: { id: `bench-user-${Date.now()}`, name: "Bench Player", email: `bench-${Date.now()}@test.com`, emailVerified: false },
    });
    // Add 5 players (order 0-4); player at order 4 is on the bench (maxPlayers=4)
    for (let i = 0; i < 5; i++) {
      await prisma.player.create({
        data: {
          eventId: event.id,
          name: `Player ${i}`,
          order: i,
          userId: i === 4 ? user.id : null,
        },
      });
    }
    // Change sport to football (maxPlayers=10) — bench player should be promoted
    const res = await updateSport(putCtx({ id: event.id }, { sport: "football" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.maxPlayers).toBe(10);
    // Verify notification was enqueued for the promoted player
    const jobs = await prisma.notificationJob.findMany({
      where: { eventId: event.id, type: "bench_promoted_capacity" },
    });
    expect(jobs.length).toBe(1);
  });

  it("re-syncs the payment roll when maxPlayers changes (#1746)", async () => {
    // A sport swap rewrites maxPlayers, the denominator of the per-player
    // share. The GamePayment roll and its ledger debits must follow, or the
    // payer collects the old price while the cost UI shows the new one.
    const event = await prisma.event.create({
      data: {
        title: "Sport reprice", location: "Court",
        dateTime: new Date(Date.now() + 86400_000),
        sport: "futsal", maxPlayers: 10,
      },
    });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() + 86400_000), status: "upcoming" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 60, currency: "EUR" } });
    for (let i = 0; i < 10; i++) {
      const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: `Player ${i}` } });
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep.id, order: i, status: "active" },
      });
    }
    await syncGamePayments(game.id, event.id);

    const before = await prisma.gamePayment.findMany({ where: { gameId: game.id, archivedAt: null } });
    expect(before).toHaveLength(10);
    expect(before.every((r) => r.amount === 6)).toBe(true);
    const debitsBefore = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "per_game_share", direction: "debit" },
    });
    expect(debitsBefore).toHaveLength(10);
    expect(debitsBefore.every((d) => d.amountCents === 600)).toBe(true);

    const res = await updateSport(putCtx({ id: event.id }, { sport: "padel" }));
    expect(res.status).toBe(200);

    const after = await prisma.gamePayment.findMany({ where: { gameId: game.id, archivedAt: null } });
    expect(after).toHaveLength(4);
    expect(after.every((r) => r.amount === 15)).toBe(true);
    const debitsAfter = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "per_game_share", direction: "debit" },
    });
    expect(debitsAfter).toHaveLength(4);
    expect(debitsAfter.every((d) => d.amountCents === 1500)).toBe(true);

    // The settlement banner and the cost UI derive their per-player price from
    // the same maxPlayers, so they must agree with the payment roll.
    const updated = await prisma.event.findUniqueOrThrow({ where: { id: event.id } });
    const cost = await prisma.eventCost.findUniqueOrThrow({ where: { eventId: event.id } });
    const costShare = perPlayerShare(cost.totalAmount, updated.maxPlayers);
    const settlement = await getCurrentGameSettlement(event.id);
    expect(settlement?.rows).toHaveLength(4);
    expect(settlement?.rows.every((r) => r.amount === costShare)).toBe(true);
    expect(after.every((r) => r.amount === costShare)).toBe(true);
  });

  it("does not rewrite the payment roll of a played current game (#1746)", async () => {
    // A played game's shares are frozen (spec point 4). Changing the sport after
    // the game ended must not archive paid rows or move their charges.
    const event = await prisma.event.create({
      data: {
        title: "Played sport change", location: "Court",
        dateTime: new Date(Date.now() - 86400_000),
        sport: "futsal", maxPlayers: 10,
      },
    });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() - 86400_000), status: "upcoming" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 60, currency: "EUR" } });
    for (let i = 0; i < 10; i++) {
      const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: `Player ${i}` } });
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep.id, order: i, status: "active" },
      });
    }
    await syncGamePayments(game.id, event.id);
    await prisma.game.update({ where: { id: game.id }, data: { status: "played" } });

    const res = await updateSport(putCtx({ id: event.id }, { sport: "padel" }));
    expect(res.status).toBe(200);

    const rows = await prisma.gamePayment.findMany({ where: { gameId: game.id, archivedAt: null } });
    expect(rows).toHaveLength(10);
    expect(rows.every((r) => r.amount === 6)).toBe(true);
    const debits = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "per_game_share", direction: "debit" },
    });
    expect(debits).toHaveLength(10);
    expect(debits.every((d) => d.amountCents === 600)).toBe(true);
  });

  it("re-prices the payer's credit when a sport change rewrites the share (#1746)", async () => {
    // The payer fronts the whole cost including their own share, so the charge
    // debit needs a matching credit. A reprice must move both legs or the payer
    // shows the difference as outstanding debt and the join gate blocks them.
    const event = await prisma.event.create({
      data: {
        title: "Sport reprice with payer", location: "Court",
        dateTime: new Date(Date.now() + 86400_000),
        sport: "futsal", maxPlayers: 10,
      },
    });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() + 86400_000), status: "upcoming" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 60, currency: "EUR" } });
    const eventPlayers = [];
    for (let i = 0; i < 10; i++) {
      const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: `Player ${i}` } });
      eventPlayers.push(ep);
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep.id, order: i, status: "active" },
      });
    }
    await prisma.game.update({ where: { id: game.id }, data: { payerEventPlayerId: eventPlayers[0].id } });
    await syncGamePayments(game.id, event.id);

    const creditBefore = await prisma.walletTransaction.findFirstOrThrow({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "payment_received", direction: "credit" },
    });
    expect(creditBefore.amountCents).toBe(600);

    const res = await updateSport(putCtx({ id: event.id }, { sport: "padel" }));
    expect(res.status).toBe(200);

    const payerDebit = await prisma.walletTransaction.findFirstOrThrow({
      where: {
        eventId: event.id, eventInstanceId: game.id, reason: "per_game_share",
        direction: "debit", userId: creditBefore.userId,
      },
    });
    expect(payerDebit.amountCents).toBe(1500);
    const creditAfter = await prisma.walletTransaction.findFirstOrThrow({
      where: {
        eventId: event.id, eventInstanceId: game.id, reason: "payment_received",
        direction: "credit", userId: creditBefore.userId,
      },
    });
    expect(creditAfter.amountCents).toBe(1500);
    // The payer fronted the venue and their own share is covered: net zero.
    expect(payerDebit.amountCents - creditAfter.amountCents).toBe(0);
  });

  it("freezes the roll of a game that ended by the clock while status lags (#1746)", async () => {
    // An ended game stays frozen even while its stored status says upcoming.
    const endedAt = new Date(Date.now() - 86400_000);
    const event = await prisma.event.create({
      data: {
        title: "Ended sport change", location: "Court",
        dateTime: endedAt, sport: "futsal", maxPlayers: 10,
      },
    });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: endedAt, status: "upcoming" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 60, currency: "EUR" } });
    const eventPlayers = [];
    for (let i = 0; i < 10; i++) {
      const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: `Player ${i}` } });
      eventPlayers.push(ep);
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep.id, order: i, status: "active" },
      });
    }
    await prisma.game.update({ where: { id: game.id }, data: { payerEventPlayerId: eventPlayers[0].id } });
    await syncGamePayments(game.id, event.id);

    const creditBefore = await prisma.walletTransaction.findFirstOrThrow({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "payment_received", direction: "credit" },
    });
    expect(creditBefore.amountCents).toBe(600);

    const res = await updateSport(putCtx({ id: event.id }, { sport: "padel" }));
    expect(res.status).toBe(200);

    const rows = await prisma.gamePayment.findMany({ where: { gameId: game.id, archivedAt: null } });
    expect(rows).toHaveLength(10);
    expect(rows.every((r) => r.amount === 6)).toBe(true);
    const debits = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "per_game_share", direction: "debit" },
    });
    expect(debits).toHaveLength(10);
    expect(debits.every((d) => d.amountCents === 600)).toBe(true);
    const credits = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "payment_received", direction: "credit" },
    });
    expect(credits).toHaveLength(1);
    expect(credits[0].amountCents).toBe(600);
  });

  it("does not rewrite the payment roll of a cancelled current game (#1746)", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Cancelled sport change", location: "Court",
        dateTime: new Date(Date.now() + 86400_000), sport: "futsal", maxPlayers: 10,
      },
    });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() + 86400_000), status: "upcoming" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 60, currency: "EUR" } });
    for (let i = 0; i < 10; i++) {
      const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: `Player ${i}` } });
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep.id, order: i, status: "active" },
      });
    }
    await syncGamePayments(game.id, event.id);
    await prisma.game.update({ where: { id: game.id }, data: { status: "cancelled" } });

    const res = await updateSport(putCtx({ id: event.id }, { sport: "padel" }));
    expect(res.status).toBe(200);

    const rows = await prisma.gamePayment.findMany({ where: { gameId: game.id, archivedAt: null } });
    expect(rows).toHaveLength(10);
    expect(rows.every((r) => r.amount === 6)).toBe(true);
    const debits = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "per_game_share", direction: "debit" },
    });
    expect(debits).toHaveLength(10);
    expect(debits.every((d) => d.amountCents === 600)).toBe(true);
  });

  it("deletes the payer's auto credit when a reprice archives the payer (#1746)", async () => {
    // The payer fell off the lineup; their debit is reversed, so the credit must go too.
    const event = await prisma.event.create({
      data: {
        title: "Sport reprice archived payer", location: "Court",
        dateTime: new Date(Date.now() + 86400_000), sport: "futsal", maxPlayers: 10,
      },
    });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() + 86400_000), status: "upcoming" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 60, currency: "EUR" } });
    const eventPlayers = [];
    for (let i = 0; i < 10; i++) {
      const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: `Player ${i}` } });
      eventPlayers.push(ep);
      await prisma.gameParticipant.create({
        data: { gameId: game.id, eventPlayerId: ep.id, order: i, status: "active" },
      });
    }
    // Payer at order 4: inside the old 10, outside the new 4.
    await prisma.game.update({ where: { id: game.id }, data: { payerEventPlayerId: eventPlayers[4].id } });
    await syncGamePayments(game.id, event.id);

    const creditBefore = await prisma.walletTransaction.findFirstOrThrow({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "payment_received", direction: "credit" },
    });
    expect(creditBefore.amountCents).toBe(600);

    const res = await updateSport(putCtx({ id: event.id }, { sport: "padel" }));
    expect(res.status).toBe(200);

    const payerRow = await prisma.gamePayment.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: eventPlayers[4].id } },
    });
    expect(payerRow.archivedAt).not.toBeNull();
    // Both legs of the payer's own share are gone: no debit, no auto credit.
    const payerLedger = await prisma.walletTransaction.findMany({
      where: {
        userId: creditBefore.userId,
        eventInstanceId: game.id,
        reason: { in: ["per_game_share", "payment_received"] },
      },
    });
    expect(payerLedger).toHaveLength(0);
    // The four remaining players still carry the full new share.
    const active = await prisma.gamePayment.findMany({ where: { gameId: game.id, archivedAt: null } });
    expect(active).toHaveLength(4);
    expect(active.every((r) => r.amount === 15)).toBe(true);
  });
});

// ─── GET /api/events/public ─────────────────────────────────────────────────

describe("GET /api/events/public", () => {
  it("returns empty array when no public events exist", async () => {
    const res = await getPublicEvents(ctx({}));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual([]);
    expect(body.hasMore).toBe(false);
    expect(body.nextCursor).toBeNull();
  });

  it("returns only public events", async () => {
    await prisma.event.create({
      data: {
        title: "Public Game", location: "Pitch A",
        dateTime: new Date(Date.now() + 86400_000),
        isPublic: true,
      },
    });
    await prisma.event.create({
      data: {
        title: "Private Game", location: "Pitch B",
        dateTime: new Date(Date.now() + 86400_000),
        isPublic: false,
      },
    });
    const res = await getPublicEvents(ctx({}));
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].title).toBe("Public Game");
  });

  it("omits an event whose current Game is cancelled", async () => {
    const cancelledId = await seedEvent({ title: "Cancelled Game" });
    await prisma.event.update({ where: { id: cancelledId }, data: { isPublic: true } });
    const game = await prisma.game.create({
      data: { eventId: cancelledId, dateTime: new Date(Date.now() + 86400_000), status: "cancelled" },
    });
    await prisma.event.update({ where: { id: cancelledId }, data: { currentGameId: game.id } });

    const liveId = await seedEvent({ title: "Live Game" });
    await prisma.event.update({ where: { id: liveId }, data: { isPublic: true } });

    const res = await getPublicEvents(ctx({}));
    const body = await res.json();
    const ids = body.data.map((event: { id: string }) => event.id);
    expect(ids).toContain(liveId);
    expect(ids).not.toContain(cancelledId);
  });

  it("exposes the city, and still lists an event that has none (#1445)", async () => {
    await prisma.event.create({
      data: {
        title: "With City", location: "Pitch A, Lisboa", city: "Lisboa",
        dateTime: new Date(Date.now() + 86400_000),
        isPublic: true,
      },
    });
    await prisma.event.create({
      data: {
        title: "Without City", location: "Somewhere",
        dateTime: new Date(Date.now() + 86400_000),
        isPublic: true,
      },
    });
    const res = await getPublicEvents(ctx({}));
    const body = await res.json();
    const byTitle = Object.fromEntries(body.data.map((e: any) => [e.title, e]));
    expect(byTitle["With City"].city).toBe("Lisboa");
    expect(byTitle["Without City"]).toBeDefined();
    expect(byTitle["Without City"].city).toBeNull();
  });

  it("includes sport field in response", async () => {
    await prisma.event.create({
      data: {
        title: "Padel Match", location: "Court 1",
        dateTime: new Date(Date.now() + 86400_000),
        isPublic: true, sport: "padel",
      },
    });
    const res = await getPublicEvents(ctx({}));
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].sport).toBe("padel");
  });

  it("keeps public games independent of the retired court provider", async () => {
    await prisma.event.create({ data: { title: "Padel", location: "Local club", dateTime: new Date(Date.now() + 86400_000), isPublic: true, sport: "padel" } });
    const res = await getPublicEvents(ctx({}));
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).toMatchObject({ title: "Padel", sport: "padel", location: "Local club" });
    expect(body.data[0]).not.toHaveProperty("source");
    expect(body.data[0]).not.toHaveProperty("playtomicTenantName");
  });

  it("includes playerCount and spotsLeft", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Game", location: "Pitch",
        dateTime: new Date(Date.now() + 86400_000),
        isPublic: true, maxPlayers: 4,
      },
    });
    await prisma.player.createMany({
      data: [
        { name: "Alice", eventId: event.id },
        { name: "Bob", eventId: event.id },
      ],
    });
    const res = await getPublicEvents(ctx({}));
    const body = await res.json();
    expect(body.data[0].playerCount).toBe(2);
    expect(body.data[0].spotsLeft).toBe(2);
  });

  it("returns spotsLeft as 0 when full", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Full Game", location: "Pitch",
        dateTime: new Date(Date.now() + 86400_000),
        isPublic: true, maxPlayers: 2,
      },
    });
    await prisma.player.createMany({
      data: [
        { name: "Alice", eventId: event.id },
        { name: "Bob", eventId: event.id },
        { name: "Carol", eventId: event.id },
      ],
    });
    const res = await getPublicEvents(ctx({}));
    const body = await res.json();
    expect(body.data[0].spotsLeft).toBe(0);
  });

  it("supports cursor-based pagination", async () => {
    // Create 3 public events
    for (let i = 0; i < 3; i++) {
      await prisma.event.create({
        data: {
          title: `Game ${i}`, location: "Pitch",
          dateTime: new Date(Date.now() + (i + 1) * 86400_000),
          isPublic: true,
        },
      });
    }
    // Fetch first page with limit=2
    const res1 = await getPublicEvents(ctx({}, undefined, "limit=2"));
    const page1 = await res1.json();
    expect(page1.data).toHaveLength(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    // Fetch second page using cursor
    const res2 = await getPublicEvents(ctx({}, undefined, `limit=2&cursor=${page1.nextCursor}`));
    const page2 = await res2.json();
    expect(page2.data).toHaveLength(1);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();
  });

  it("excludes past events (only upcoming are joinable)", async () => {
    await prisma.event.create({
      data: {
        title: "Past Game", location: "Pitch",
        dateTime: new Date(Date.now() - 86400_000),
        isPublic: true,
      },
    });
    await prisma.event.create({
      data: {
        title: "Future Game", location: "Pitch",
        dateTime: new Date(Date.now() + 86400_000),
        isPublic: true,
      },
    });
    const res = await getPublicEvents(ctx({}));
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].title).toBe("Future Game");
  });

  it("keeps full events in the public listing (joinability is a Discover rule)", async () => {
    const full = await prisma.event.create({
      data: {
        title: "Full Game", location: "Pitch",
        dateTime: new Date(Date.now() + 86400_000),
        isPublic: true, maxPlayers: 1,
      },
    });
    await prisma.player.create({ data: { name: "Alice", eventId: full.id } });
    const res = await getPublicEvents(ctx({}));
    const body = await res.json();
    expect(body.data.map((e: { title: string }) => e.title)).toEqual(["Full Game"]);
  });

  it("orders upcoming events soonest-first", async () => {
    await prisma.event.create({
      data: {
        title: "Later", location: "Pitch",
        dateTime: new Date(Date.now() + 3 * 86400_000),
        isPublic: true,
      },
    });
    await prisma.event.create({
      data: {
        title: "Sooner", location: "Pitch",
        dateTime: new Date(Date.now() + 86400_000),
        isPublic: true,
      },
    });
    const res = await getPublicEvents(ctx({}));
    const body = await res.json();
    expect(body.data.map((e: { title: string }) => e.title)).toEqual(["Sooner", "Later"]);
  });
});

describe("GET /api/events/[id] — team balance", () => {
  function assertNoPrivateRatings(value: unknown): void {
    if (Array.isArray(value)) {
      value.forEach(assertNoPrivateRatings);
    } else if (value !== null && typeof value === "object") {
      for (const [key, nested] of Object.entries(value)) {
        expect(key.toLowerCase()).not.toMatch(/^(elo|rating)$/);
        assertNoPrivateRatings(nested);
      }
    } else if (typeof value === "number" || typeof value === "string") {
      // Ratings may leak as numbers or numeric strings. CUID substrings are
      // identifiers, so searching the complete serialized JSON is incorrect.
      expect([1300, 1000]).not.toContain(Number(value));
    }
  }

  async function seedDrawn(eloEnabled: boolean, extra: { id?: string; showCompetitiveData?: boolean; hideEloInTeams?: boolean; ownerId?: string } = {}) {
    const event = await prisma.event.create({
      data: { title: "Drawn", location: "Pitch", dateTime: new Date(Date.now() + 86400_000), eloEnabled, ...extra },
    });
    await prisma.player.createMany({ data: [{ name: "Strong", eventId: event.id, order: 0 }, { name: "Weak", eventId: event.id, order: 1 }] });
    await prisma.playerRating.createMany({ data: [{ eventId: event.id, name: "Strong", rating: 1300 }, { eventId: event.id, name: "Weak", rating: 1000 }] });
    await prisma.teamResult.create({ data: { name: "Ninjas", eventId: event.id, members: { create: [{ name: "Strong", order: 0 }] } } });
    await prisma.teamResult.create({ data: { name: "Gunas", eventId: event.id, members: { create: [{ name: "Weak", order: 0 }] } } });
    return event;
  }

  it("reports each side's win chance without exposing any player's rating", async () => {
    const event = await seedDrawn(true, { id: "balance-1300-1000" });
    const body = await (await getEvent(ctx({ id: event.id }))).json();
    expect(body.teamBalance.percent[0] + body.teamBalance.percent[1]).toBe(100);
    expect(body.teamBalance.percent[0]).toBeGreaterThan(80); // 300-point gap
    expect(body.teamBalance.balanced).toBe(false);
    expect(body.id).toBe("balance-1300-1000");
    assertNoPrivateRatings(body);
  });

  it.each([1300, 1000, "1300", "1000", { elo: 1200 }, { nested: [{ rating: 1200 }] }, { nested: [{ hidden: 1300 }] }])(
    "the privacy assertion rejects actual rating data %j", value => {
      expect(() => assertNoPrivateRatings(value)).toThrow();
    },
  );

  it("still shows when per-player ratings are hidden in teams: it carries no single rating", async () => {
    const event = await seedDrawn(true, { hideEloInTeams: true });
    const body = await (await getEvent(ctx({ id: event.id }))).json();
    expect(body.teamBalance).not.toBeNull();
  });

  it("is hidden from players when the event hides competitive data", async () => {
    const event = await seedDrawn(true, { showCompetitiveData: false });
    const body = await (await getEvent(ctx({ id: event.id }))).json();
    expect(body.teamBalance).toBeNull();
  });

  it("is still shown to the organizer when competitive data is hidden", async () => {
    const owner = await prisma.user.create({ data: { id: "u-balance-owner", name: "Org", email: "org-balance@test" } });
    const event = await seedDrawn(true, { showCompetitiveData: false, ownerId: owner.id });
    mockGetSession.mockResolvedValue({ user: { id: owner.id, name: "Org" } });
    const body = await (await getEvent(ctx({ id: event.id }))).json();
    expect(body.teamBalance).not.toBeNull();
  });

  it("is null when ratings are not tracked for the event", async () => {
    const event = await seedDrawn(false);
    const body = await (await getEvent(ctx({ id: event.id }))).json();
    expect(body.teamBalance).toBeNull();
  });
});
