import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "~/lib/db.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import {
  SPORT_PRESETS,
  getSportPreset,
  getDefaultDurationMinutes,
} from "~/lib/sports";
import { gamePhase, isGameEnded } from "~/lib/gameStatus";
import { POST as createEvent } from "~/pages/api/events/index";
import { GET as getEvent } from "~/pages/api/events/[id]/index";
import { PUT as updateDuration } from "~/pages/api/events/[id]/duration";

// Mock geocoding — event creation calls resolveLocation() for the location
// text, which would otherwise make a real network request to Nominatim on
// every handler call. Tests must be offline and deterministic.
vi.mock("~/lib/geocode", () => ({
  resolveLocation: vi.fn().mockResolvedValue(null),
}));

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

beforeEach(async () => {
  await resetRateLimitStore();
  await resetApiRateLimitStore();
  await prisma.gameHistory.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
});

// ── Sport duration defaults ─────────────────────────────────────────────────

describe("SPORT_PRESETS — defaultDurationMinutes", () => {
  it("every preset has a defaultDurationMinutes >= 30", () => {
    for (const preset of SPORT_PRESETS) {
      expect(preset.defaultDurationMinutes).toBeGreaterThanOrEqual(30);
    }
  });

  it("football-5v5 defaults to 60 min", () => {
    expect(getSportPreset("football-5v5").defaultDurationMinutes).toBe(60);
  });

  it("football-7v7 defaults to 70 min", () => {
    expect(getSportPreset("football-7v7").defaultDurationMinutes).toBe(70);
  });

  it("football-11v11 defaults to 90 min", () => {
    expect(getSportPreset("football-11v11").defaultDurationMinutes).toBe(90);
  });

  it("futsal defaults to 60 min", () => {
    expect(getSportPreset("futsal").defaultDurationMinutes).toBe(60);
  });

  it("basketball defaults to 48 min", () => {
    expect(getSportPreset("basketball").defaultDurationMinutes).toBe(48);
  });

  it("volleyball defaults to 60 min", () => {
    expect(getSportPreset("volleyball").defaultDurationMinutes).toBe(60);
  });

  it("tennis-singles defaults to 90 min", () => {
    expect(getSportPreset("tennis-singles").defaultDurationMinutes).toBe(90);
  });

  it("tennis-doubles defaults to 90 min", () => {
    expect(getSportPreset("tennis-doubles").defaultDurationMinutes).toBe(90);
  });

  it("padel defaults to 90 min", () => {
    expect(getSportPreset("padel").defaultDurationMinutes).toBe(90);
  });

  it("other defaults to 60 min", () => {
    expect(getSportPreset("other").defaultDurationMinutes).toBe(60);
  });
});

describe("getDefaultDurationMinutes", () => {
  it("returns correct duration for known sports", () => {
    expect(getDefaultDurationMinutes("football-5v5")).toBe(60);
    expect(getDefaultDurationMinutes("basketball")).toBe(48);
    expect(getDefaultDurationMinutes("padel")).toBe(90);
  });

  it("returns default for unknown sport", () => {
    expect(getDefaultDurationMinutes("curling")).toBe(SPORT_PRESETS[0].defaultDurationMinutes);
  });
});

// ── gamePhase helper ───────────────────────────────────────────────────────

describe("gamePhase", () => {
  const start = new Date("2027-01-01T19:00:00Z");
  const at = (offsetMs: number) => new Date(start.getTime() + offsetMs);

  it("derives upcoming, in_progress and played from kickoff + duration", () => {
    expect(gamePhase({ dateTime: start }, 60, at(-1))).toBe("upcoming");
    expect(gamePhase({ dateTime: start }, 60, at(1))).toBe("in_progress");
    expect(gamePhase({ dateTime: start }, 60, at(60 * 60_000 - 1))).toBe("in_progress");
    expect(gamePhase({ dateTime: start.toISOString() }, 60, at(60 * 60_000))).toBe("played");
  });

  it("keeps a started played, never a rescheduled one, and always cancellation", () => {
    expect(gamePhase({ dateTime: start, status: "played" }, 60, at(1))).toBe("played");
    expect(gamePhase({ dateTime: start, status: "played" }, 60, at(-60 * 60_000))).toBe("upcoming");
    expect(gamePhase({ dateTime: start, status: "cancelled" }, 60, at(-1))).toBe("cancelled");
    expect(gamePhase({ dateTime: start, status: "cancelled" }, 60, at(120 * 60_000))).toBe("cancelled");
  });
});

// ── isGameEnded helper ──────────────────────────────────────────────────────

describe("isGameEnded", () => {
  it("returns false when game is in the future", () => {
    const dateTime = new Date(Date.now() + 2 * 60 * 60 * 1000); // 2h from now
    expect(isGameEnded(dateTime, 60)).toBe(false);
  });

  it("returns false when game started but duration not elapsed", () => {
    const dateTime = new Date(Date.now() - 30 * 60 * 1000); // started 30 min ago
    expect(isGameEnded(dateTime, 60)).toBe(false);
  });

  it("returns true when game started and duration has elapsed", () => {
    const dateTime = new Date(Date.now() - 90 * 60 * 1000); // started 90 min ago
    expect(isGameEnded(dateTime, 60)).toBe(true);
  });

  it("returns true exactly at the boundary (dateTime + duration = now)", () => {
    const dateTime = new Date(Date.now() - 60 * 60 * 1000); // started exactly 60 min ago
    expect(isGameEnded(dateTime, 60)).toBe(true);
  });

  it("handles string dateTime input", () => {
    const dateTime = new Date(Date.now() - 120 * 60 * 1000).toISOString();
    expect(isGameEnded(dateTime, 60)).toBe(true);
  });

  it("handles zero duration (ended as soon as it started)", () => {
    const dateTime = new Date(Date.now() - 1000); // 1 second ago
    expect(isGameEnded(dateTime, 0)).toBe(true);
  });
});

// ── Database: durationMinutes field ─────────────────────────────────────────

describe("Event.durationMinutes in database", () => {
  it("defaults to 60 when not specified", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Test",
        location: "Pitch A",
        dateTime: new Date(Date.now() + 86400_000),
        teamOneName: "A",
        teamTwoName: "B",
      },
    });
    expect(event.durationMinutes).toBe(60);
  });

  it("can be set to a custom value", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Test",
        location: "Pitch A",
        dateTime: new Date(Date.now() + 86400_000),
        teamOneName: "A",
        teamTwoName: "B",
        durationMinutes: 90,
      },
    });
    expect(event.durationMinutes).toBe(90);
  });

  it("can be updated", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Test",
        location: "Pitch A",
        dateTime: new Date(Date.now() + 86400_000),
        teamOneName: "A",
        teamTwoName: "B",
      },
    });
    const updated = await prisma.event.update({
      where: { id: event.id },
      data: { durationMinutes: 120 },
    });
    expect(updated.durationMinutes).toBe(120);
  });
});

// ── API: event creation populates durationMinutes from sport ────────────────

describe("POST /api/events — durationMinutes", () => {
  it("sets durationMinutes from sport default on creation", async () => {
    const res = await createEvent(
      ctx({}, {
        title: "Padel Game",
        location: "Court 1",
        dateTime: new Date(Date.now() + 86400_000).toISOString(),
        sport: "padel",
      }),
    );
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event!.durationMinutes).toBe(90);
  });

  it("sets 60 min for football-5v5 by default", async () => {
    const res = await createEvent(
      ctx({}, {
        title: "Football",
        location: "Pitch",
        dateTime: new Date(Date.now() + 86400_000).toISOString(),
        sport: "football-5v5",
      }),
    );
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event!.durationMinutes).toBe(60);
  });

  it("sets 48 min for basketball", async () => {
    const res = await createEvent(
      ctx({}, {
        title: "Hoops",
        location: "Gym",
        dateTime: new Date(Date.now() + 86400_000).toISOString(),
        sport: "basketball",
      }),
    );
    const { id } = await res.json();
    const event = await prisma.event.findUnique({ where: { id } });
    expect(event!.durationMinutes).toBe(48);
  });
});

// ── API: GET /api/events/:id returns durationMinutes ────────────────────────

describe("GET /api/events/:id — durationMinutes", () => {
  it("returns durationMinutes in the response", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Test",
        location: "Pitch",
        dateTime: new Date(Date.now() + 86400_000),
        teamOneName: "A",
        teamTwoName: "B",
        durationMinutes: 70,
      },
    });
    const res = await getEvent(ctx({ id: event.id }));
    const json = await res.json();
    expect(json.durationMinutes).toBe(70);
  });
});

// ── API: PUT /api/events/:id/duration ───────────────────────────────────────

describe("PUT /api/events/:id/duration", () => {
  it("updates durationMinutes", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Test",
        location: "Pitch",
        dateTime: new Date(Date.now() + 86400_000),
        teamOneName: "A",
        teamTwoName: "B",
      },
    });
    const res = await updateDuration(putCtx({ id: event.id }, { durationMinutes: 120 }));
    expect(res.status).toBe(200);
    const updated = await prisma.event.findUnique({ where: { id: event.id } });
    expect(updated!.durationMinutes).toBe(120);
  });

  it("rejects invalid duration (< 0)", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Test",
        location: "Pitch",
        dateTime: new Date(Date.now() + 86400_000),
        teamOneName: "A",
        teamTwoName: "B",
      },
    });
    const res = await updateDuration(putCtx({ id: event.id }, { durationMinutes: -10 }));
    expect(res.status).toBe(400);
  });

  it("rejects duration > 600", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Test",
        location: "Pitch",
        dateTime: new Date(Date.now() + 86400_000),
        teamOneName: "A",
        teamTwoName: "B",
      },
    });
    const res = await updateDuration(putCtx({ id: event.id }, { durationMinutes: 700 }));
    expect(res.status).toBe(400);
  });

  it("returns 404 for non-existent event", async () => {
    const res = await updateDuration(putCtx({ id: "nonexistent" }, { durationMinutes: 60 }));
    expect(res.status).toBe(404);
  });
});

// ── Web/Wear phase parity ───────────────────────────────────────────────────

const WEAR_UTIL = "android-app/wear/src/main/java/dev/convocados/wear/util/DateTimeUtil.kt";
const WEAR_GAMES_SCREEN = "android-app/wear/src/main/java/dev/convocados/wear/ui/screen/games/GamesScreen.kt";
const readRepoFile = (file: string) => readFileSync(path.resolve(process.cwd(), file), "utf8");

describe("web and Wear agree on a game's phase", () => {
  it("phases from the Event duration on both sides, not a sport default", () => {
    const util = readRepoFile(WEAR_UTIL);
    expect(util).toMatch(/durationMinutes: Int = sportDurationMinutes\(sport\)/);
    expect(util).toMatch(/start\.plus\(durationMinutes\.toLong\(\), ChronoUnit\.MINUTES\)/);
    expect(readRepoFile(WEAR_GAMES_SCREEN)).toMatch(/gameListTimeState\(.*game\.durationMinutes\)/);
  });
});
