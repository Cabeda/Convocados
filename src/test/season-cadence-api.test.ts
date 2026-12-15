import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { APIContext } from "astro";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { PUT as putCadence } from "~/pages/api/events/[id]/season-cadence";
import { GET as listSeasons } from "~/pages/api/events/[id]/seasons/index";
import { POST as cronCadence } from "~/pages/api/cron/season-cadence";

const mockGetSession = vi.fn();
const mockCheckEventAdmin = vi.fn();

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: (...args: unknown[]) => mockGetSession(...args),
  checkEventAdmin: (...args: unknown[]) => mockCheckEventAdmin(...args),
}));

const OWNER = "cadence-api-owner";
const STRANGER = "cadence-api-stranger";

function put(eventId: string, body: unknown) {
  const request = new Request("http://localhost/api/events/x/season-cadence", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { request, params: { id: eventId }, url: new URL(request.url) } as unknown as APIContext;
}

async function seedEvent(competitive = true) {
  await prisma.user.upsert({ where: { id: OWNER }, update: {}, create: { id: OWNER, name: "Owner", email: `${OWNER}@example.test` } });
  return prisma.event.create({
    data: {
      title: "Cadence API",
      location: "Pitch",
      dateTime: new Date("2027-01-01T00:00:00Z"),
      ownerId: OWNER,
      eloEnabled: competitive,
      balanced: competitive,
    },
  });
}

beforeEach(async () => {
  resetApiRateLimitStore();
  mockGetSession.mockResolvedValue({ user: { id: OWNER } });
  mockCheckEventAdmin.mockResolvedValue(false);
  await prisma.season.deleteMany({ where: { event: { title: "Cadence API" } } });
  await prisma.event.deleteMany({ where: { title: "Cadence API" } });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await prisma.season.deleteMany({ where: { event: { title: "Cadence API" } } });
  await prisma.event.deleteMany({ where: { title: "Cadence API" } });
});

describe("PUT /api/events/{id}/season-cadence", () => {
  it("saves the cadence and creates the current and next Season", async () => {
    const event = await seedEvent();
    const res = await putCadence(put(event.id, { cadence: "yearly" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ seasonCadence: "yearly", created: 2 });
    expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seasonCadence).toBe("yearly");
    expect(await prisma.season.count({ where: { eventId: event.id } })).toBe(2);
  });

  it("turning it off keeps the Seasons already made", async () => {
    const event = await seedEvent();
    await putCadence(put(event.id, { cadence: "yearly" }));
    const res = await putCadence(put(event.id, { cadence: null }));
    expect(await res.json()).toEqual({ seasonCadence: null, created: 0 });
    expect(await prisma.season.count({ where: { eventId: event.id } })).toBe(2);
  });

  it("lets an event admin set it", async () => {
    const event = await seedEvent();
    mockGetSession.mockResolvedValue({ user: { id: STRANGER } });
    mockCheckEventAdmin.mockResolvedValue(true);
    expect((await putCadence(put(event.id, { cadence: "quarterly" }))).status).toBe(200);
  });

  it("rejects anonymous callers with 401 and strangers with 403", async () => {
    const event = await seedEvent();
    mockGetSession.mockResolvedValue(null);
    expect((await putCadence(put(event.id, { cadence: "yearly" }))).status).toBe(401);
    mockGetSession.mockResolvedValue({ user: { id: STRANGER } });
    expect((await putCadence(put(event.id, { cadence: "yearly" }))).status).toBe(403);
  });

  it("rejects an unknown cadence, bad JSON and a missing event", async () => {
    const event = await seedEvent();
    expect((await putCadence(put(event.id, { cadence: "monthly" }))).status).toBe(400);
    expect((await putCadence(put(event.id, {}))).status).toBe(400);
    expect((await putCadence(put(event.id, "{nope"))).status).toBe(400);
    expect((await putCadence(put("missing-event", { cadence: "yearly" }))).status).toBe(404);
  });

  it("refuses a cadence on an event without Elo and balanced teams", async () => {
    const event = await seedEvent(false);
    const res = await putCadence(put(event.id, { cadence: "yearly" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Season registration requires ELO and balanced teams.",
      code: "season_requires_rankings",
    });
  });
});

describe("GET /api/events/{id}/seasons", () => {
  it("reports the chosen cadence", async () => {
    const event = await seedEvent();
    await putCadence(put(event.id, { cadence: "portuguese-league" }));
    const request = new Request("http://localhost/api/events/x/seasons");
    const res = await listSeasons({ request, params: { id: event.id } } as unknown as APIContext);
    const body = await res.json();
    expect(body.seasonCadence).toBe("portuguese-league");
    expect(body.seasons).toHaveLength(2);
  });
});

describe("POST /api/cron/season-cadence", () => {
  const cron = (secret?: string) => ({
    request: new Request("http://localhost/api/cron/season-cadence", {
      method: "POST",
      headers: secret ? { authorization: `Bearer ${secret}` } : {},
    }),
  }) as unknown as APIContext;

  it("rejects 401 without the secret (fail-closed)", async () => {
    expect((await cronCadence(cron())).status).toBe(401);
  });

  it("runs the sweep with the secret", async () => {
    vi.stubEnv("CRON_SECRET", "cadence-secret");
    const res = await cronCadence(cron("cadence-secret"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, failed: 0 });
  });
});
