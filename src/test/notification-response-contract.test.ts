// Pins each notification route's live payload to its declared OpenAPI response schema.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { openApiSpec } from "../lib/openapi";
import { renderApiClient } from "../lib/api/generate";
import { DEFAULTS } from "~/lib/notificationPrefsDefaults";
import type { ApiResponse } from "~/lib/api/client";

const testPrisma = new PrismaClient();
const mocks = vi.hoisted(() => ({ getSession: vi.fn(), authenticateRequest: vi.fn(), checkOwnership: vi.fn() }));

vi.mock("~/lib/auth.helpers.server", () => ({ getSession: mocks.getSession, checkOwnership: mocks.checkOwnership, checkEventAdmin: vi.fn() }));
vi.mock("~/lib/authenticate.server", () => ({ authenticateRequest: mocks.authenticateRequest, requireScope: vi.fn() }));
vi.mock("~/lib/logger.server", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }), logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("~/lib/db.server", async () => {
  const { PrismaClient: PC } = await import("~/lib/prisma-client");
  return { prisma: new PC() };
});

import { GET as getFeed, POST as markRead } from "~/pages/api/me/notifications";
import { GET as getPrefs, PUT as putPrefs } from "~/pages/api/me/notification-preferences";
import { GET as getDefaults, PUT as putDefaults } from "~/pages/api/events/[id]/notification-defaults";

const userId = "user-notif-contract";
interface Schema { properties?: Record<string, Schema>; required?: readonly string[]; items?: Schema; }

function schema(path: string, method: "get" | "post" | "put"): Schema {
  const op = (openApiSpec.paths as Record<string, any>)[path]?.[method];
  expect(op, `${method.toUpperCase()} ${path} missing from the description`).toBeDefined();
  const declared = op.responses?.["200"]?.content?.["application/json"]?.schema;
  expect(declared, `${method.toUpperCase()} ${path} must declare a 200 JSON schema`).toBeDefined();
  return declared as Schema;
}
const keys = (s: Schema) => Object.keys(s.properties ?? {}).sort();
const required = (s: Schema) => [...(s.required ?? [])].sort();
/** The rendered operation block, so `response:` is asserted on the right operation. */
function block(output: string, key: string): string {
  const start = output.indexOf(`  ${JSON.stringify(key)}: {`);
  expect(start, `${key} missing from the generated client`).toBeGreaterThanOrEqual(0);
  const next = output.indexOf('\n  "', start + 1);
  return output.slice(start, next === -1 ? undefined : next);
}
function ctx(path: string, method = "GET", id?: string, body?: unknown) {
  const request = new Request(`http://localhost${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  return { request, ...(id ? { params: { id } } : {}) } as any;
}

beforeEach(async () => {
  await testPrisma.eventLog.deleteMany();
  await testPrisma.player.deleteMany();
  await testPrisma.inAppNotification.deleteMany();
  await testPrisma.notificationPreferences.deleteMany();
  await testPrisma.event.deleteMany();
  await testPrisma.session.deleteMany();
  await testPrisma.account.deleteMany();
  await testPrisma.user.deleteMany();
  await testPrisma.user.create({ data: { id: userId, name: "Tester", email: "notif-contract@test.com" } });
  mocks.getSession.mockReset().mockResolvedValue({ user: { id: userId, name: "Tester" } });
  mocks.authenticateRequest.mockReset().mockResolvedValue(null);
  mocks.checkOwnership.mockReset().mockResolvedValue({ isOwner: false, isAdmin: false, session: null });
});

describe("notification response contracts", () => {
  it("matches the declared feed schema, including fields the UI reads", async () => {
    const event = await testPrisma.event.create({ data: { title: "Game", location: "Pitch", dateTime: new Date(), ownerId: null } });
    await testPrisma.inAppNotification.create({ data: { userId, type: "player_joined", title: "Game", body: "Ana joined", url: "/events/e1", eventId: event.id } });
    const res = await getFeed(ctx("/api/me/notifications"));
    expect(res.status).toBe(200);
    const body = await res.json();
    const feed = schema("/api/me/notifications", "get");

    expect(Object.keys(body).sort()).toEqual(keys(feed));
    expect(required(feed)).toEqual(Object.keys(body).sort());
    const row = feed.properties?.notifications?.items;
    expect(row, "notifications must declare its row schema").toBeDefined();
    expect(Object.keys(body.notifications[0]).sort()).toEqual(keys(row!));
    expect(required(row!)).toEqual(Object.keys(body.notifications[0]).sort());
    expect(body.notifications[0]).toMatchObject({ eventId: event.id, readAt: null });
  });

  it("returns exactly the declared mark-read acknowledgement", async () => {
    const res = await markRead(ctx("/api/me/notifications", "POST", undefined, {}));
    expect(res.status).toBe(200);
    const body = await res.json();
    const declared = schema("/api/me/notifications", "post");

    expect(Object.keys(body)).toEqual(["ok"]);
    expect(required(declared)).toEqual(["ok"]);
    expect(typeof body.ok).toBe("boolean");
  });

  it("declares every field both preference branches return", async () => {
    const read = await getPrefs(ctx("/api/me/notification-preferences"));
    const defaultsBody = await read.json();
    const get = schema("/api/me/notification-preferences", "get");

    // ADR 0018: the no-row branch answers the digest time column default too,
    // so both branches return the same shape. #2309 adds its zone (null until
    // the user saves a summary time in a browser).
    expect(Object.keys(defaultsBody).sort()).toEqual([...Object.keys(DEFAULTS), "userId", "digestTime", "digestTimezone"].sort());
    expect(defaultsBody.digestTimezone).toBeNull();
    for (const field of Object.keys(defaultsBody)) expect(get.properties?.[field], `GET schema must declare ${field}`).toBeDefined();
    for (const field of required(get)) expect(defaultsBody).toHaveProperty(field);
    for (const field of Object.keys(DEFAULTS)) expect(required(get)).toContain(field);

    const written = await putPrefs(ctx("/api/me/notification-preferences", "PUT", undefined, { pushEnabled: false }));
    const storedBody = await written.json();
    const put = schema("/api/me/notification-preferences", "put");
    expect(Object.keys(storedBody).sort()).toEqual(keys(put));
    for (const field of required(put)) expect(storedBody).toHaveProperty(field);
    expect(storedBody.pushEnabled).toBe(false);
  });

  it("declares the event mute flags GET and PUT return", async () => {
    const event = await testPrisma.event.create({
      data: { title: "Game", location: "Pitch", dateTime: new Date(), ownerId: null, notificationDefaults: JSON.stringify({ mutePostGame: true, muteReminders: true }) },
    });
    const read = await getDefaults(ctx("/api/events/{id}/notification-defaults", "GET", event.id));
    const readBody = await read.json();
    const get = schema("/api/events/{id}/notification-defaults", "get");
    expect(Object.keys(readBody).sort()).toEqual(["mutePostGame", "muteReminders"]);
    for (const field of Object.keys(readBody)) expect(get.properties?.[field], `GET schema must declare ${field}`).toBeDefined();
    expect(required(get)).toEqual([]);

    const written = await putDefaults(ctx("/api/events/{id}/notification-defaults", "PUT", event.id, { mutePlayerActivity: true }));
    const writtenBody = await written.json();
    const put = schema("/api/events/{id}/notification-defaults", "put");
    expect(writtenBody).toEqual({ mutePostGame: true, muteReminders: true, mutePlayerActivity: true });
    for (const field of Object.keys(writtenBody)) expect(put.properties?.[field], `PUT schema must declare ${field}`).toBeDefined();
  });

  it("renders and types a response for every notification operation", () => {
    const output = renderApiClient();
    for (const operation of [
      "GET /api/me/notifications",
      "POST /api/me/notifications",
      "GET /api/me/notification-preferences",
      "PUT /api/me/notification-preferences",
      "GET /api/events/{id}/notification-defaults",
      "PUT /api/events/{id}/notification-defaults",
    ]) {
      expect(block(output, operation), `${operation} must type its response`).toContain("response:");
    }
    expect(block(output, "GET /api/me/notifications")).toContain("readAt: string | null;");
    expect(block(output, "GET /api/me/notifications")).toContain("unreadCount: number;");
    expect(block(output, "GET /api/me/notification-preferences")).toContain("emailEnabled: boolean;");

    const feed: ApiResponse<"GET /api/me/notifications"> = {
      notifications: [{ id: "n1", type: "player_joined", title: "Game", body: "Ana joined", url: null, eventId: null, readAt: null, createdAt: "2026-01-01T00:00:00.000Z" }],
      unreadCount: 1,
      archivedCount: 0,
      nextCursor: null,
      hasMore: false,
    };
    const unreadCount: number = feed.unreadCount;
    expect(unreadCount).toBe(1);
  });
});
