import { describe, it, expect, beforeEach, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

const testPrisma = new PrismaClient();

const mockGetSession = vi.fn();
const mockAuthenticateRequest = vi.fn();

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: (...args: any[]) => mockGetSession(...args),
  checkOwnership: vi.fn(),
}));

vi.mock("~/lib/authenticate.server", () => ({
  authenticateRequest: (...args: any[]) => mockAuthenticateRequest(...args),
}));

vi.mock("~/lib/db.server", async () => {
  const { PrismaClient: PC } = await import("~/lib/prisma-client");
  const p = new PC();
  return { prisma: p };
});

import { POST as subscribePush, DELETE as unsubscribePush } from "~/pages/api/push/subscribe";
import { POST as legacySubscribe, DELETE as legacyUnsubscribe } from "~/pages/api/events/[id]/push";
import { GET as getFollow, POST as followEvent, PUT as putFollow, DELETE as unfollowEvent } from "~/pages/api/events/[id]/follow";
import { buildDeviceCookie, DEVICE_COOKIE, newDeviceId, parseDeviceCookie } from "~/lib/deviceIdentity.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

function ctx(params: Record<string, string>, body?: unknown, method = "POST", cookie?: string) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cookie) headers.cookie = cookie;
  const request = new Request("http://localhost/api/test", {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { request, params } as any;
}

function deleteCtx(params: Record<string, string>, body?: unknown, cookie?: string) {
  return ctx(params, body, "DELETE", cookie);
}

/** The Cookie header pair a browser would send back after following an event. */
function deviceCookie(deviceId: string) {
  return buildDeviceCookie(deviceId).split(";")[0];
}

function putCtx(params: Record<string, string>, body: unknown) {
  return ctx(params, body, "PUT");
}

async function seedEvent(id = "evt-sub-1") {
  await testPrisma.event.upsert({
    where: { id },
    create: { id, title: "Push Test", location: "Here", dateTime: new Date(), teamOneName: "A", teamTwoName: "B" },
    update: {},
  });
  return id;
}

const userId = "user-push-test-1";

beforeEach(async () => {
  await testPrisma.deviceEventFollow.deleteMany();
  await testPrisma.eventFollow.deleteMany();
  await testPrisma.pushSubscription.deleteMany();
  await testPrisma.player.deleteMany();
  await testPrisma.event.deleteMany();
  await testPrisma.session.deleteMany();
  await testPrisma.account.deleteMany();
  await testPrisma.user.deleteMany();
  await testPrisma.user.create({ data: { id: userId, name: "Tester", email: "tester@test.com" } });
  await resetApiRateLimitStore();
  mockGetSession.mockReset();
  mockGetSession.mockResolvedValue({ user: { id: userId, name: "Tester" } });
  mockAuthenticateRequest.mockReset();
  mockAuthenticateRequest.mockResolvedValue(null);
});

// ─── POST /api/push/subscribe ────────────────────────────────────────────────

describe("POST /api/push/subscribe", () => {
  it("registers a push subscription", async () => {
    const res = await subscribePush(ctx({}, { endpoint: "https://push.example.com/s1", keys: { p256dh: "k", auth: "a" } }));
    expect(res.status).toBe(200);
    const sub = await testPrisma.pushSubscription.findFirst({ where: { userId } });
    expect(sub?.endpoint).toBe("https://push.example.com/s1");
  });

  it("registers a device-scoped subscription for a signed-out caller with a signed cookie", async () => {
    mockGetSession.mockResolvedValue(null);
    const deviceId = newDeviceId();
    const res = await subscribePush(ctx({}, { endpoint: "https://push.example.com/s2", keys: { p256dh: "k", auth: "a" } }, "POST", deviceCookie(deviceId)));
    expect(res.status).toBe(200);
    const sub = await testPrisma.pushSubscription.findFirst({ where: { deviceId } });
    expect(sub?.endpoint).toBe("https://push.example.com/s2");
    expect(sub?.userId).toBeNull();
  });

  it("mints a signed device cookie when an anonymous caller has none", async () => {
    mockGetSession.mockResolvedValue(null);
    const res = await subscribePush(ctx({}, { endpoint: "https://push.example.com/new-device", keys: { p256dh: "k", auth: "a" } }));
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${DEVICE_COOKIE}=`);
    expect(setCookie).toContain("HttpOnly");
    const deviceId = parseDeviceCookie(setCookie.split(";")[0]);
    expect(deviceId).not.toBeNull();
    expect(await testPrisma.pushSubscription.findFirst({ where: { deviceId } })).not.toBeNull();
    expect(await testPrisma.pushSubscription.count({ where: { userId } })).toBe(0);
  });

  it("rejects a tampered device cookie by minting a fresh device", async () => {
    mockGetSession.mockResolvedValue(null);
    const res = await subscribePush(ctx({}, { endpoint: "https://push.example.com/tampered", keys: { p256dh: "k", auth: "a" } }, "POST", `${DEVICE_COOKIE}=not-a-device`));
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain(`${DEVICE_COOKIE}=`);
  });

  it("caps device subscriptions at ten, independently of user subscriptions", async () => {
    mockGetSession.mockResolvedValue(null);
    const deviceId = newDeviceId();
    for (let i = 0; i < 10; i++) await testPrisma.pushSubscription.create({ data: { deviceId, endpoint: `https://push.example.com/device-cap-${i}`, p256dh: "k", auth: "a" } });
    const res = await subscribePush(ctx({}, { endpoint: "https://push.example.com/device-cap-over", keys: { p256dh: "k", auth: "a" } }, "POST", deviceCookie(deviceId)));
    expect(res.status).toBe(429);
  });

  it("returns 400 for invalid subscription", async () => {
    const res = await subscribePush(ctx({}, { endpoint: "", keys: {} }));
    expect(res.status).toBe(400);
  });

  it("stores pt locale", async () => {
    await subscribePush(ctx({}, { endpoint: "https://push.example.com/pt", keys: { p256dh: "k", auth: "a" }, locale: "pt-BR" }));
    const sub = await testPrisma.pushSubscription.findFirst({ where: { userId } });
    expect(sub?.locale).toBe("pt");
  });

  it("upserts existing subscription", async () => {
    const payload = { endpoint: "https://push.example.com/upsert", keys: { p256dh: "k1", auth: "a1" } };
    await subscribePush(ctx({}, payload));
    await subscribePush(ctx({}, { ...payload, keys: { p256dh: "k2", auth: "a2" } }));
    const subs = await testPrisma.pushSubscription.findMany({ where: { userId } });
    expect(subs).toHaveLength(1);
    expect(subs[0].p256dh).toBe("k2");
  });

  it("caps user subscriptions at ten but still refreshes an existing endpoint", async () => {
    for (let i = 0; i < 10; i++) await testPrisma.pushSubscription.create({ data: { userId, endpoint: `https://push.example.com/user-cap-${i}`, p256dh: "k", auth: "a" } });
    const deviceId = newDeviceId();
    for (let i = 0; i < 10; i++) await testPrisma.pushSubscription.create({ data: { deviceId, endpoint: `https://push.example.com/device-cap-${i}`, p256dh: "k", auth: "a" } });
    const over = await subscribePush(ctx({}, { endpoint: "https://push.example.com/device-cap-0", keys: { p256dh: "k", auth: "a" } }, "POST", deviceCookie(deviceId)));
    expect(over.status).toBe(429);
    expect(await testPrisma.pushSubscription.count({ where: { userId } })).toBe(10);
    expect(await testPrisma.pushSubscription.count({ where: { deviceId } })).toBe(10);
    const refresh = await subscribePush(ctx({}, { endpoint: "https://push.example.com/user-cap-0", keys: { p256dh: "new", auth: "new" } }));
    expect(refresh.status).toBe(200);
  });
});

// ─── anonymous-to-signed-in adoption ────────────────────────────────────────

describe("anonymous push subscription adoption", () => {
  it("moves a device subscription to the signed-in user and clears the device row", async () => {
    const deviceId = newDeviceId();
    await testPrisma.pushSubscription.create({ data: { deviceId, endpoint: "https://push.example.com/adopt", p256dh: "k1", auth: "a1" } });
    const res = await subscribePush(ctx({}, { endpoint: "https://push.example.com/adopt", keys: { p256dh: "k2", auth: "a2" } }, "POST", deviceCookie(deviceId)));
    expect(res.status).toBe(200);
    expect(await testPrisma.pushSubscription.count({ where: { deviceId } })).toBe(0);
    const subs = await testPrisma.pushSubscription.findMany({ where: { userId } });
    expect(subs).toHaveLength(1);
    expect(subs[0].endpoint).toBe("https://push.example.com/adopt");
    expect(subs[0].p256dh).toBe("k2");
  });

  it("ignores a device cookie that has no subscriptions when signed in", async () => {
    const deviceId = newDeviceId();
    const res = await subscribePush(ctx({}, { endpoint: "https://push.example.com/no-device-rows", keys: { p256dh: "k", auth: "a" } }, "POST", deviceCookie(deviceId)));
    expect(res.status).toBe(200);
    expect(await testPrisma.pushSubscription.count({ where: { userId } })).toBe(1);
  });

  it("dedupes an endpoint the user already subscribes to", async () => {
    const deviceId = newDeviceId();
    await testPrisma.pushSubscription.create({ data: { userId, endpoint: "https://push.example.com/adopt-dup", p256dh: "user", auth: "user" } });
    await testPrisma.pushSubscription.create({ data: { deviceId, endpoint: "https://push.example.com/adopt-dup", p256dh: "device", auth: "device" } });
    const res = await subscribePush(ctx({}, { endpoint: "https://push.example.com/adopt-dup", keys: { p256dh: "new", auth: "new" } }, "POST", deviceCookie(deviceId)));
    expect(res.status).toBe(200);
    expect(await testPrisma.pushSubscription.count({ where: { deviceId } })).toBe(0);
    const subs = await testPrisma.pushSubscription.findMany({ where: { userId } });
    expect(subs).toHaveLength(1);
    expect(subs[0].p256dh).toBe("new");
  });
});

// ─── DELETE /api/push/subscribe ──────────────────────────────────────────────

describe("DELETE /api/push/subscribe", () => {
  it("removes a subscription", async () => {
    await testPrisma.pushSubscription.create({
      data: { userId, endpoint: "https://push.example.com/del", p256dh: "k", auth: "a", locale: "en" },
    });
    const res = await unsubscribePush(deleteCtx({}, { endpoint: "https://push.example.com/del" }));
    expect(res.status).toBe(200);
    const subs = await testPrisma.pushSubscription.findMany({ where: { userId } });
    expect(subs).toHaveLength(0);
  });

  it("removes a device subscription by its signed cookie without touching other devices", async () => {
    mockGetSession.mockResolvedValue(null);
    const deviceId = newDeviceId();
    const otherDeviceId = newDeviceId();
    await testPrisma.pushSubscription.create({ data: { deviceId, endpoint: "https://push.example.com/device-del", p256dh: "k", auth: "a" } });
    await testPrisma.pushSubscription.create({ data: { deviceId: otherDeviceId, endpoint: "https://push.example.com/device-del", p256dh: "k", auth: "a" } });
    const res = await unsubscribePush(deleteCtx({}, { endpoint: "https://push.example.com/device-del" }, deviceCookie(deviceId)));
    expect(res.status).toBe(200);
    expect(await testPrisma.pushSubscription.count({ where: { deviceId } })).toBe(0);
    expect(await testPrisma.pushSubscription.count({ where: { deviceId: otherDeviceId } })).toBe(1);
  });

  it("is idempotent when an anonymous caller names no device", async () => {
    mockGetSession.mockResolvedValue(null);
    const res = await unsubscribePush(deleteCtx({}, { endpoint: "https://push.example.com/x" }));
    expect(res.status).toBe(200);
  });

  it("returns 400 for missing endpoint", async () => {
    const res = await unsubscribePush(deleteCtx({}, {}));
    expect(res.status).toBe(400);
  });
});

// ─── POST /api/events/[id]/push (legacy) ────────────────────────────────────

describe("POST /api/events/[id]/push (legacy)", () => {
  it("subscribes, auto-follows the event, and adopts the device subscription", async () => {
    const id = await seedEvent();
    const res = await legacySubscribe(ctx({ id }, { endpoint: "https://push.example.com/leg1", keys: { p256dh: "k", auth: "a" }, locale: "en" }));
    expect(res.status).toBe(200);
    const follow = await testPrisma.eventFollow.findUnique({ where: { eventId_userId: { eventId: id, userId } } });
    expect(follow).not.toBeNull();
    const deviceId = newDeviceId();
    await testPrisma.pushSubscription.create({ data: { deviceId, endpoint: "https://push.example.com/leg-adopt", p256dh: "d", auth: "d" } });
    const adopted = await legacySubscribe(ctx({ id }, { endpoint: "https://push.example.com/leg-adopt", keys: { p256dh: "k", auth: "a" } }, "POST", deviceCookie(deviceId)));
    expect(adopted.status).toBe(200);
    expect(await testPrisma.pushSubscription.count({ where: { deviceId } })).toBe(0);
    expect(await testPrisma.pushSubscription.count({ where: { userId } })).toBe(2);
  });

  it("returns 404 for unknown event", async () => {
    const res = await legacySubscribe(ctx({ id: "nonexistent" }, { endpoint: "https://push.example.com/x", keys: { p256dh: "k", auth: "a" } }));
    expect(res.status).toBe(404);
  });

  it("registers device push and a device follow for a signed-out caller", async () => {
    mockGetSession.mockResolvedValue(null);
    const id = await seedEvent();
    const deviceId = newDeviceId();
    const res = await legacySubscribe(
      ctx({ id }, { endpoint: "https://push.example.com/leg-device", keys: { p256dh: "k", auth: "a" } }, "POST", deviceCookie(deviceId)),
    );
    expect(res.status).toBe(200);
    expect(await testPrisma.pushSubscription.findFirst({ where: { deviceId } })).not.toBeNull();
    expect(await testPrisma.deviceEventFollow.findUnique({ where: { eventId_deviceId: { eventId: id, deviceId } } })).not.toBeNull();
    expect(await testPrisma.eventFollow.count()).toBe(0);
  });

  it("returns 400 for invalid subscription", async () => {
    const id = await seedEvent();
    const res = await legacySubscribe(ctx({ id }, { endpoint: "", keys: {} }));
    expect(res.status).toBe(400);
  });
});

// ─── DELETE /api/events/[id]/push (legacy) ───────────────────────────────────

describe("DELETE /api/events/[id]/push (legacy)", () => {
  it("removes subscription", async () => {
    await testPrisma.pushSubscription.create({
      data: { userId, endpoint: "https://push.example.com/leg-del", p256dh: "k", auth: "a", locale: "en" },
    });
    const res = await legacyUnsubscribe(deleteCtx({}, { endpoint: "https://push.example.com/leg-del" }));
    expect(res.status).toBe(200);
  });

  it("removes a device subscription named by the signed cookie", async () => {
    mockGetSession.mockResolvedValue(null);
    const deviceId = newDeviceId();
    await testPrisma.pushSubscription.create({ data: { deviceId, endpoint: "https://push.example.com/leg-device-del", p256dh: "k", auth: "a" } });
    const res = await legacyUnsubscribe(deleteCtx({}, { endpoint: "https://push.example.com/leg-device-del" }, deviceCookie(deviceId)));
    expect(res.status).toBe(200);
    expect(await testPrisma.pushSubscription.count({ where: { deviceId } })).toBe(0);
  });

  it("is idempotent when an anonymous caller names no device", async () => {
    mockGetSession.mockResolvedValue(null);
    const res = await legacyUnsubscribe(deleteCtx({}, { endpoint: "x" }));
    expect(res.status).toBe(200);
  });

  it("returns 400 for missing endpoint", async () => {
    const res = await legacyUnsubscribe(deleteCtx({}, {}));
    expect(res.status).toBe(400);
  });
});

// ─── single-owner XOR constraint ────────────────────────────────────────────

describe("PushSubscription owner constraint", () => {
  it("rejects a row that names both or neither owner", async () => {
    await expect(testPrisma.pushSubscription.create({ data: { userId, deviceId: newDeviceId(), endpoint: "https://push.example.com/xor-both", p256dh: "k", auth: "a" } })).rejects.toThrow();
    await expect(testPrisma.pushSubscription.create({ data: { endpoint: "https://push.example.com/xor-neither", p256dh: "k", auth: "a" } })).rejects.toThrow();
  });
});

// ─── GET/POST/DELETE /api/events/[id]/follow ─────────────────────────────────

describe("GET /api/events/[id]/follow", () => {
  it("returns following:false when not authenticated", async () => {
    mockGetSession.mockResolvedValue(null);
    const id = await seedEvent();
    const res = await getFollow(ctx({ id }, undefined, "GET"));
    expect(res.status).toBe(200);
    expect((await res.json()).following).toBe(false);
  });

  it("returns following:true when user follows the event", async () => {
    const id = await seedEvent();
    await testPrisma.eventFollow.create({ data: { eventId: id, userId } });
    const res = await getFollow(ctx({ id }, undefined, "GET"));
    expect(res.status).toBe(200);
    expect((await res.json()).following).toBe(true);
  });

  it("returns following:false when user does not follow", async () => {
    const id = await seedEvent();
    const res = await getFollow(ctx({ id }, undefined, "GET"));
    expect(res.status).toBe(200);
    expect((await res.json()).following).toBe(false);
  });
});

describe("POST /api/events/[id]/follow", () => {
  it("follows an event", async () => {
    const id = await seedEvent();
    const res = await followEvent(ctx({ id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.following).toBe(true);
    const follow = await testPrisma.eventFollow.findUnique({ where: { eventId_userId: { eventId: id, userId } } });
    expect(follow).not.toBeNull();
  });

  it("follows as a device when not authenticated, without touching EventFollow", async () => {
    mockGetSession.mockResolvedValue(null);
    const id = await seedEvent();
    const res = await followEvent(ctx({ id }));
    expect(res.status).toBe(200);
    expect(await testPrisma.deviceEventFollow.count({ where: { eventId: id } })).toBe(1);
    expect(await testPrisma.eventFollow.count()).toBe(0);
  });

  it("returns 404 for nonexistent event", async () => {
    const res = await followEvent(ctx({ id: "nonexistent" }));
    expect(res.status).toBe(404);
  });
});

describe("DELETE /api/events/[id]/follow", () => {
  it("unfollows an event", async () => {
    const id = await seedEvent();
    await testPrisma.eventFollow.create({ data: { eventId: id, userId } });
    const res = await unfollowEvent(deleteCtx({ id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.following).toBe(false);
    const follow = await testPrisma.eventFollow.findUnique({ where: { eventId_userId: { eventId: id, userId } } });
    expect(follow).toBeNull();
  });

  it("is idempotent for a signed-out caller who names no device", async () => {
    mockGetSession.mockResolvedValue(null);
    const res = await unfollowEvent(deleteCtx({ id: "x" }));
    expect(res.status).toBe(200);
    expect((await res.json()).following).toBe(false);
  });
});

// ─── PUT /api/events/[id]/follow (per-event notification overrides) ──────────

describe("PUT /api/events/[id]/follow", () => {
  it("updates notification overrides", async () => {
    const id = await seedEvent();
    await testPrisma.eventFollow.create({ data: { eventId: id, userId } });
    const res = await putFollow(putCtx({ id }, { mutePlayerActivity: true, muteReminders: null }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.mutePlayerActivity).toBe(true);
    expect(body.muteReminders).toBe(null);
    expect(body.mutePostGame).toBe(null);
  });

  it("returns 404 when not following", async () => {
    const id = await seedEvent();
    const res = await putFollow(putCtx({ id }, { mutePlayerActivity: true }));
    expect(res.status).toBe(404);
  });

  it("returns 401 when unauthenticated", async () => {
    mockGetSession.mockResolvedValue(null);
    const res = await putFollow(putCtx({ id: "x" }, { mutePlayerActivity: true }));
    expect(res.status).toBe(401);
  });

  it("returns 400 for invalid field type", async () => {
    const id = await seedEvent();
    await testPrisma.eventFollow.create({ data: { eventId: id, userId } });
    const res = await putFollow(putCtx({ id }, { mutePlayerActivity: "yes" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when no valid fields provided", async () => {
    const id = await seedEvent();
    await testPrisma.eventFollow.create({ data: { eventId: id, userId } });
    const res = await putFollow(putCtx({ id }, { invalid: true }));
    expect(res.status).toBe(400);
  });
});

// ─── GET /api/events/[id]/follow returns overrides ───────────────────────────

describe("GET /api/events/[id]/follow with overrides", () => {
  it("returns override values when set", async () => {
    const id = await seedEvent();
    await testPrisma.eventFollow.create({ data: { eventId: id, userId, mutePostGame: true } });
    const res = await getFollow(ctx({ id }, undefined, "GET"));
    const body = await res.json();
    expect(body.following).toBe(true);
    expect(body.mutePostGame).toBe(true);
    expect(body.mutePlayerActivity).toBe(null);
  });
});
