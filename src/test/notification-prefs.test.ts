import { describe, it, expect, beforeEach, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

const testPrisma = new PrismaClient();

// Mock auth helpers
const mockGetSession = vi.fn();
const mockCheckOwnership = vi.fn();
vi.mock("~/lib/auth.helpers.server", async () => {
  const actual = await vi.importActual<any>("~/lib/auth.helpers.server");
  return {
    ...actual,
    getSession: (...args: any[]) => mockGetSession(...args),
    checkOwnership: (...args: any[]) => mockCheckOwnership(...args),
  };
});

// Mock logger
vi.mock("~/lib/logger.server", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// Ensure route handlers use the same prisma client
vi.mock("~/lib/db.server", async () => {
  const { PrismaClient: PC } = await import("~/lib/prisma-client");
  const p = new PC();
  return { prisma: p };
});

// Import route handlers AFTER mocking
import { GET, PUT } from "~/pages/api/me/notification-preferences";
import { PUT as putAutoConfirm } from "~/pages/api/events/[id]/auto-confirm";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

// Import helper functions (these don't need DB mocking — they use the mocked prisma)
import { wantsEmailReminder, wantsPushReminder, wantsGameInviteEmail, wantsWeeklySummary, wantsPushWithOverrides, wantsPushForJobType, type NotificationPrefs } from "~/lib/notificationPrefs.server";

// ── Helpers ──────────────────────────────────────────────────────────────────

function getCtx() {
  const request = new Request("http://localhost/api/me/notification-preferences", { method: "GET" });
  return { request, params: {} } as any;
}

function putCtx(body: unknown) {
  const request = new Request("http://localhost/api/me/notification-preferences", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { request, params: {} } as any;
}

function putCtxRaw(rawBody: string) {
  const request = new Request("http://localhost/api/me/notification-preferences", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: rawBody,
  });
  return { request, params: {} } as any;
}

async function seedUser(overrides: Record<string, unknown> = {}) {
  const id = `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return testPrisma.user.create({
    data: {
      id,
      name: "Test User",
      email: `${id}@test.com`,
      emailVerified: false,
      ...overrides,
    },
  });
}

function mockAuth(userId: string) {
  mockGetSession.mockResolvedValue({
    user: { id: userId, name: "Test User", email: `${userId}@test.com` },
  });
}

function mockAnonymous() {
  mockGetSession.mockResolvedValue(null);
}

beforeEach(async () => {
  vi.clearAllMocks();
  mockAnonymous();
  mockCheckOwnership.mockResolvedValue({ isOwner: true, isAdmin: false, session: null });
  resetRateLimitStore();
  resetApiRateLimitStore();
  await testPrisma.notificationPreferences.deleteMany();
  await testPrisma.eventAdmin.deleteMany();
  await testPrisma.event.deleteMany();
  await testPrisma.session.deleteMany();
  await testPrisma.account.deleteMany();
  await testPrisma.user.deleteMany();
});

// ─── GET /api/me/notification-preferences ───────────────────────────────────

describe("GET /api/me/notification-preferences", () => {
  it("returns 401 for unauthenticated users", async () => {
    mockAnonymous();
    const res = await GET(getCtx());
    expect(res.status).toBe(401);
  });

  it("returns defaults when no preferences are stored", async () => {
    const user = await seedUser();
    mockAuth(user.id);

    const res = await GET(getCtx());
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.userId).toBe(user.id);
    expect(body.emailEnabled).toBe(false);
    expect(body.pushEnabled).toBe(true);
    expect(body.gameInviteEmail).toBe(false);
    expect(body.gameReminderEmail).toBe(false);
    expect(body.weeklySummaryEmail).toBe(false);
    expect(body.reminder24h).toBe(true);
    expect(body.reminder2h).toBe(true);
    expect(body.reminder1h).toBe(false);
    expect(body.digestMode).toBe(false);
    expect(body.digestTime).toBe("09:00");
    expect(body.digestTimezone).toBeNull();
  });

  it("returns stored preferences when they exist", async () => {
    const user = await seedUser();
    mockAuth(user.id);

    await testPrisma.notificationPreferences.create({
      data: {
        userId: user.id,
        emailEnabled: false,
        pushEnabled: true,
        gameInviteEmail: false,
        gameInvitePush: true,
        gameReminderEmail: false,
        gameReminderPush: true,
        weeklySummaryEmail: true,
        reminder24h: false,
        reminder2h: true,
        reminder1h: true,
      },
    });

    const res = await GET(getCtx());
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.emailEnabled).toBe(false);
    expect(body.gameInviteEmail).toBe(false);
    expect(body.weeklySummaryEmail).toBe(true);
    expect(body.reminder1h).toBe(true);
  });
});

// ─── PUT /api/me/notification-preferences ───────────────────────────────────

describe("PUT /api/me/notification-preferences", () => {
  it("returns 401 for unauthenticated users", async () => {
    mockAnonymous();
    const res = await PUT(putCtx({ emailEnabled: false }));
    expect(res.status).toBe(401);
  });

  it("returns 400 for invalid JSON", async () => {
    const user = await seedUser();
    mockAuth(user.id);

    const res = await PUT(putCtxRaw("not json"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("Invalid JSON");
  });

  it("returns 400 when no valid fields provided", async () => {
    const user = await seedUser();
    mockAuth(user.id);

    const res = await PUT(putCtx({ unknownField: true }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("No valid fields");
  });

  it("returns 400 when field value is not boolean", async () => {
    const user = await seedUser();
    mockAuth(user.id);

    const res = await PUT(putCtx({ emailEnabled: "yes" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("must be a boolean");
  });

  it("creates preferences on first update (upsert)", async () => {
    const user = await seedUser();
    mockAuth(user.id);

    const res = await PUT(putCtx({ emailEnabled: false, weeklySummaryEmail: true }));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.emailEnabled).toBe(false);
    expect(body.weeklySummaryEmail).toBe(true);
    // Other fields should be defaults
    expect(body.pushEnabled).toBe(true);
    expect(body.gameReminderEmail).toBe(false);
  });

  it("updates existing preferences (partial update)", async () => {
    const user = await seedUser();
    mockAuth(user.id);

    // Create initial prefs
    await testPrisma.notificationPreferences.create({
      data: {
        userId: user.id,
        emailEnabled: true,
        pushEnabled: true,
        gameInviteEmail: true,
        gameInvitePush: true,
        gameReminderEmail: true,
        gameReminderPush: true,
        weeklySummaryEmail: false,
        reminder24h: true,
        reminder2h: true,
        reminder1h: false,
      },
    });

    // Update only one field
    const res = await PUT(putCtx({ reminder1h: true }));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.reminder1h).toBe(true);
    // Other fields unchanged
    expect(body.emailEnabled).toBe(true);
    expect(body.weeklySummaryEmail).toBe(false);
  });

  // ADR 0018: digestMode/digestTime were read by organizerDigest.server.ts and
  // the reminders cron, but no writer accepted them, so the digest scanned zero
  // rows forever. The preferences route is the writer.
  it("stores digestMode and digestTime", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const res = await PUT(putCtx({ digestMode: true, digestTime: "18:30" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.digestMode).toBe(true);
    expect(body.digestTime).toBe("18:30");
    const stored = await testPrisma.notificationPreferences.findUnique({ where: { userId: user.id } });
    expect(stored!.digestMode).toBe(true);
    expect(stored!.digestTime).toBe("18:30");
  });

  it("rejects a digestTime that is not HH:MM", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    for (const digestTime of ["25:00", "9:00", "18:60", "evening", 930]) {
      const res = await PUT(putCtx({ digestTime }));
      expect(res.status, `digestTime=${digestTime}`).toBe(400);
    }
  });

  // #2309: digestTime is a wall clock; the zone it was picked in is stored
  // with it so the cron does not read it on the server's clock.
  it("stores digestTimezone alongside digestTime", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const res = await PUT(putCtx({ digestMode: true, digestTime: "09:00", digestTimezone: "Europe/Lisbon" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.digestTime).toBe("09:00");
    expect(body.digestTimezone).toBe("Europe/Lisbon");
    const stored = await testPrisma.notificationPreferences.findUnique({ where: { userId: user.id } });
    expect(stored!.digestTimezone).toBe("Europe/Lisbon");
  });

  it("rejects a digestTimezone that is not an IANA timezone", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    for (const digestTimezone of ["Mars/Olympus_Mons", "", 42]) {
      const res = await PUT(putCtx({ digestTime: "09:00", digestTimezone }));
      expect(res.status, `digestTimezone=${digestTimezone}`).toBe(400);
    }
  });

  it("accepts digestTimezone on its own and preserves it across later partial updates", async () => {
    const user = await seedUser();
    mockAuth(user.id);
    const first = await PUT(putCtx({ digestTimezone: "Europe/Lisbon" }));
    expect(first.status).toBe(200);

    // A later write that does not mention the zone (e.g. an Android boolean
    // toggle) must leave it alone, not reset the digest to the server zone.
    const second = await PUT(putCtx({ digestTime: "18:30", pushEnabled: false }));
    expect(second.status).toBe(200);
    const stored = await testPrisma.notificationPreferences.findUnique({ where: { userId: user.id } });
    expect(stored!.digestTime).toBe("18:30");
    expect(stored!.digestTimezone).toBe("Europe/Lisbon");
  });
});

// ─── Helper functions (pure logic) ─────────────────────────────────────────

describe("notificationPrefs helpers", () => {
  const allEnabled: NotificationPrefs = {
    emailEnabled: true,
    pushEnabled: true,
    gameInviteEmail: true,
    gameInvitePush: true,
    gameReminderEmail: true,
    gameReminderPush: true,
    playerActivityPush: true,
    eventDetailsPush: true,
    postGamePush: true,
    weeklySummaryEmail: true,
    paymentReminderEmail: true,
    paymentReminderPush: true,
    invitesEnabled: true,
    digestMode: false,
    reminder24h: true,
    reminder2h: true,
    reminder1h: true,
  };

  const allDisabled: NotificationPrefs = {
    emailEnabled: false,
    pushEnabled: false,
    gameInviteEmail: false,
    gameInvitePush: false,
    gameReminderEmail: false,
    gameReminderPush: false,
    playerActivityPush: false,
    eventDetailsPush: false,
    postGamePush: false,
    weeklySummaryEmail: false,
    paymentReminderEmail: false,
    paymentReminderPush: false,
    invitesEnabled: false,
    digestMode: false,
    reminder24h: false,
    reminder2h: false,
    reminder1h: false,
  };

  // ADR 0018: digest mode replaces Tier 2 pushes only for the Event's organizer.
  it("digest mode suppresses non-critical Tier 2 pushes for the organizer, never a player", () => {
    const digest = { ...allEnabled, digestMode: true };
    expect(wantsPushForJobType(digest, "player_joined", true)).toBe(false);
    expect(wantsPushForJobType(digest, "reminder", true)).toBe(false);
    expect(wantsPushForJobType(digest, "player_joined", false)).toBe(true);
    expect(wantsPushForJobType(digest, "reminder", false)).toBe(true);
    expect(wantsPushForJobType(digest, "game_full", true)).toBe(true);
    expect(wantsPushForJobType(digest, "spot_available", true)).toBe(true);
    expect(wantsPushForJobType(digest, "payment_self_reported", true)).toBe(true);
  });

  describe("wantsEmailReminder", () => {
    it("returns true when all relevant flags are enabled", () => {
      expect(wantsEmailReminder(allEnabled, "24h")).toBe(true);
      expect(wantsEmailReminder(allEnabled, "2h")).toBe(true);
      expect(wantsEmailReminder(allEnabled, "1h")).toBe(true);
    });

    it("returns false when emailEnabled is off", () => {
      const prefs = { ...allEnabled, emailEnabled: false };
      expect(wantsEmailReminder(prefs, "24h")).toBe(false);
    });

    it("returns false when gameReminderEmail is off", () => {
      const prefs = { ...allEnabled, gameReminderEmail: false };
      expect(wantsEmailReminder(prefs, "24h")).toBe(false);
    });

    it("returns false when specific reminder type is off", () => {
      const prefs = { ...allEnabled, reminder24h: false };
      expect(wantsEmailReminder(prefs, "24h")).toBe(false);
      expect(wantsEmailReminder(prefs, "2h")).toBe(true);
    });
  });

  describe("wantsPushReminder", () => {
    it("returns true when all relevant flags are enabled", () => {
      expect(wantsPushReminder(allEnabled, "24h")).toBe(true);
    });

    it("returns false when pushEnabled is off", () => {
      const prefs = { ...allEnabled, pushEnabled: false };
      expect(wantsPushReminder(prefs, "24h")).toBe(false);
    });

    it("returns false when gameReminderPush is off", () => {
      const prefs = { ...allEnabled, gameReminderPush: false };
      expect(wantsPushReminder(prefs, "2h")).toBe(false);
    });
  });

  describe("wantsGameInviteEmail", () => {
    it("returns true when both flags are on", () => {
      expect(wantsGameInviteEmail(allEnabled)).toBe(true);
    });

    it("returns false when emailEnabled is off", () => {
      expect(wantsGameInviteEmail({ ...allEnabled, emailEnabled: false })).toBe(false);
    });

    it("returns false when gameInviteEmail is off", () => {
      expect(wantsGameInviteEmail({ ...allEnabled, gameInviteEmail: false })).toBe(false);
    });
  });

  describe("wantsWeeklySummary", () => {
    it("returns true when both flags are on", () => {
      expect(wantsWeeklySummary(allEnabled)).toBe(true);
    });

    it("returns false when emailEnabled is off", () => {
      expect(wantsWeeklySummary({ ...allEnabled, emailEnabled: false })).toBe(false);
    });

    it("returns false when weeklySummaryEmail is off (default)", () => {
      expect(wantsWeeklySummary(allDisabled)).toBe(false);
    });
  });
});

describe("wantsPushWithOverrides", () => {
  const prefs: NotificationPrefs = {
    emailEnabled: true, pushEnabled: true, gameInviteEmail: true, gameInvitePush: true,
    gameReminderEmail: true, gameReminderPush: true, playerActivityPush: true,
    eventDetailsPush: true, postGamePush: true, weeklySummaryEmail: true,
    paymentReminderEmail: true, paymentReminderPush: true,
    invitesEnabled: true,
    digestMode: false,
    reminder24h: true, reminder2h: true, reminder1h: true,
  };

  it("returns global preference when override is null", () => {
    const overrides = { mutePlayerActivity: null, muteReminders: null, mutePostGame: null, muteEventDetails: null };
    expect(wantsPushWithOverrides(prefs, "player_joined", overrides)).toBe(true);
  });

  it("mutes when per-event override is true", () => {
    const overrides = { mutePlayerActivity: true, muteReminders: null, mutePostGame: null, muteEventDetails: null };
    expect(wantsPushWithOverrides(prefs, "player_joined", overrides)).toBe(false);
  });

  it("force-enables when per-event override is false even if global is off", () => {
    const disabledPrefs = { ...prefs, playerActivityPush: false };
    const overrides = { mutePlayerActivity: false, muteReminders: null, mutePostGame: null, muteEventDetails: null };
    expect(wantsPushWithOverrides(disabledPrefs, "player_joined", overrides)).toBe(true);
  });

  it("respects pushEnabled=false regardless of overrides", () => {
    const noPush = { ...prefs, pushEnabled: false };
    const overrides = { mutePlayerActivity: false, muteReminders: null, mutePostGame: null, muteEventDetails: null };
    expect(wantsPushWithOverrides(noPush, "player_joined", overrides)).toBe(false);
  });

  it("handles null overrides (no follow record)", () => {
    expect(wantsPushWithOverrides(prefs, "post_game", null)).toBe(true);
  });

  it("mutes post_game independently from reminders", () => {
    const overrides = { mutePlayerActivity: null, muteReminders: null, mutePostGame: true, muteEventDetails: null };
    expect(wantsPushWithOverrides(prefs, "post_game", overrides)).toBe(false);
    expect(wantsPushWithOverrides(prefs, "reminder", overrides)).toBe(true);
  });
});

// ─── PUT /api/events/[id]/auto-confirm ───────────────────────────────────────

function autoConfirmCtx(eventId: string, body: unknown) {
  const request = new Request(`http://localhost/api/events/${eventId}/auto-confirm`, {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return { request, params: { id: eventId } } as any;
}

async function seedAutoEvent(id = "evt-auto-1") {
  const owner = await seedUser();
  return testPrisma.event.create({
    data: { id, title: "Auto Game", location: "Pitch", dateTime: new Date(), maxPlayers: 10, ownerId: owner.id, isRecurring: true },
  });
}

function asEventRole(isOwner = true, isAdmin = false) {
  mockCheckOwnership.mockResolvedValue({ isOwner, isAdmin, session: null });
}

describe("PUT /api/events/[id]/auto-confirm", () => {
  it("stores enabled and threshold for the event owner", async () => {
    const event = await seedAutoEvent();
    const enabled = await putAutoConfirm(autoConfirmCtx(event.id, { autoConfirmEnabled: true }));
    expect(enabled.status).toBe(200);
    expect(await enabled.json()).toEqual({ autoConfirmEnabled: true, autoConfirmThreshold: 3 });
    expect((await testPrisma.event.findUnique({ where: { id: event.id } }))!.autoConfirmEnabled).toBe(true);
    const threshold = await putAutoConfirm(autoConfirmCtx(event.id, { autoConfirmThreshold: 5 }));
    expect(threshold.status).toBe(200);
    expect((await threshold.json()).autoConfirmThreshold).toBe(5);
  });
  it("rejects an invalid threshold, flag, or empty update", async () => {
    const event = await seedAutoEvent();
    for (const body of [
      { autoConfirmThreshold: 1 }, { autoConfirmThreshold: 6 }, { autoConfirmThreshold: 2.5 },
      { autoConfirmThreshold: "3" }, { autoConfirmEnabled: "yes" }, {},
    ]) {
      const res = await putAutoConfirm(autoConfirmCtx(event.id, body));
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });
  it("returns 404 for a missing event", async () => {
    const res = await putAutoConfirm(autoConfirmCtx("missing-event", { autoConfirmEnabled: true }));
    expect(res.status).toBe(404);
  });
  it("returns 403 for a non-owner non-admin, and lets an event admin through", async () => {
    const event = await seedAutoEvent();
    asEventRole(false, false);
    expect((await putAutoConfirm(autoConfirmCtx(event.id, { autoConfirmEnabled: true }))).status).toBe(403);
    asEventRole(false, true);
    expect((await putAutoConfirm(autoConfirmCtx(event.id, { autoConfirmEnabled: true }))).status).toBe(200);
  });
});
