import { describe, it, expect, beforeEach, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

const testPrisma = new PrismaClient();

const mockGetSession = vi.fn();
const mockAuthenticateRequest = vi.fn();

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: (...args: any[]) => mockGetSession(...args),
}));

vi.mock("~/lib/authenticate.server", () => ({
  authenticateRequest: (...args: any[]) => mockAuthenticateRequest(...args),
}));

vi.mock("~/lib/db.server", async () => {
  const { PrismaClient: PC } = await import("~/lib/prisma-client");
  const p = new PC();
  return { prisma: p };
});

import { GET, POST } from "~/pages/api/me/notifications";

const userId = "user-notif-test-1";

function getCtx(query = "") {
  const request = new Request(`http://localhost/api/me/notifications${query}`, { method: "GET" });
  return { request } as any;
}

function postCtx(body: unknown) {
  const request = new Request("http://localhost/api/me/notifications/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { request } as any;
}

beforeEach(async () => {
  await testPrisma.inAppNotification.deleteMany();
  await testPrisma.session.deleteMany();
  await testPrisma.account.deleteMany();
  await testPrisma.user.deleteMany();
  await testPrisma.user.create({ data: { id: userId, name: "Tester", email: "notif@test.com" } });
  mockGetSession.mockReset();
  mockGetSession.mockResolvedValue({ user: { id: userId, name: "Tester" } });
  mockAuthenticateRequest.mockReset();
  mockAuthenticateRequest.mockResolvedValue(null);
});

describe("GET /api/me/notifications", () => {
  it("returns empty feed for new user", async () => {
    const res = await GET(getCtx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.notifications).toHaveLength(0);
    expect(body.unreadCount).toBe(0);
  });

  it("returns notifications ordered by createdAt desc", async () => {
    await testPrisma.inAppNotification.createMany({
      data: [
        { userId, type: "player_joined", title: "Game", body: "A joined", createdAt: new Date("2026-01-01") },
        { userId, type: "player_left", title: "Game", body: "B left", createdAt: new Date("2026-01-02") },
      ],
    });
    const res = await GET(getCtx());
    const body = await res.json();
    expect(body.notifications).toHaveLength(2);
    expect(body.notifications[0].body).toBe("B left");
    expect(body.unreadCount).toBe(2);
  });

  it("returns 401 when unauthenticated", async () => {
    mockGetSession.mockResolvedValue(null);
    const res = await GET(getCtx());
    expect(res.status).toBe(401);
  });
});

describe("POST /api/me/notifications (mark read)", () => {
  it("marks specific notifications as read", async () => {
    const n = await testPrisma.inAppNotification.create({
      data: { userId, type: "game_full", title: "Game", body: "Full" },
    });
    const res = await POST(postCtx({ ids: [n.id] }));
    expect(res.status).toBe(200);
    const updated = await testPrisma.inAppNotification.findUnique({ where: { id: n.id } });
    expect(updated?.readAt).not.toBeNull();
  });

  it("rejects a malformed body with 400 and changes no rows", async () => {
    await testPrisma.inAppNotification.createMany({
      data: [
        { userId, type: "reminder", title: "G", body: "B" },
        { userId, type: "spot_available", title: "G", body: "C" },
      ],
    });
    const raw = (text: string) => ({
      request: new Request("http://localhost/api/me/notifications/read", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: text,
      }),
    } as any);
    for (const text of ["not-json", "", "null", "[]", "42", '"x"']) {
      const res = await POST(raw(text));
      expect(res.status, `body ${JSON.stringify(text)}`).toBe(400);
    }
    expect(await testPrisma.inAppNotification.count({ where: { userId, readAt: null } })).toBe(2);
  });

  it("marks all as read when no ids provided", async () => {
    await testPrisma.inAppNotification.createMany({
      data: [
        { userId, type: "reminder", title: "G", body: "B" },
        { userId, type: "spot_available", title: "G", body: "C" },
      ],
    });
    const res = await POST(postCtx({}));
    expect(res.status).toBe(200);
    const unread = await testPrisma.inAppNotification.count({ where: { userId, readAt: null } });
    expect(unread).toBe(0);
  });

  it("returns 401 when unauthenticated", async () => {
    mockGetSession.mockResolvedValue(null);
    const res = await POST(postCtx({}));
    expect(res.status).toBe(401);
  });
});

describe("GET /api/me/notifications pagination and archived view", () => {
  it("paginates by cursor without overlap", async () => {
    await testPrisma.inAppNotification.createMany({
      data: [
        { userId, type: "player_joined", title: "Game", body: "one", createdAt: new Date("2026-01-01") },
        { userId, type: "player_joined", title: "Game", body: "two", createdAt: new Date("2026-01-02") },
        { userId, type: "player_joined", title: "Game", body: "three", createdAt: new Date("2026-01-03") },
      ],
    });
    const page1 = await (await GET(getCtx("?limit=2"))).json();
    expect(page1.notifications.map((n: any) => n.body)).toEqual(["three", "two"]);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBe(page1.notifications[1].id);
    const page2 = await (await GET(getCtx(`?limit=2&cursor=${page1.nextCursor}`))).json();
    expect(page2.notifications.map((n: any) => n.body)).toEqual(["one"]);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();
  });

  it("hides archived rows from the inbox and shows them in the archived view", async () => {
    const inbox = await testPrisma.inAppNotification.create({
      data: { userId, type: "player_joined", title: "Game", body: "in inbox" },
    });
    const archived = await testPrisma.inAppNotification.create({
      data: { userId, type: "player_left", title: "Game", body: "cleared", archivedAt: new Date() },
    });
    const inboxFeed = await (await GET(getCtx())).json();
    expect(inboxFeed.notifications.map((n: any) => n.id)).toEqual([inbox.id]);
    expect(inboxFeed.archivedCount).toBe(1);
    expect(inboxFeed.unreadCount).toBe(1);

    const archivedFeed = await (await GET(getCtx("?archived=true"))).json();
    expect(archivedFeed.notifications.map((n: any) => n.id)).toEqual([archived.id]);
    expect(archivedFeed.archivedCount).toBe(1);
    expect(archivedFeed.unreadCount).toBe(1);
  });
});

describe("POST /api/me/notifications archive actions", () => {
  it("archives every inbox notification when no ids are given (clear inbox)", async () => {
    await testPrisma.inAppNotification.createMany({
      data: [
        { userId, type: "player_joined", title: "Game", body: "a" },
        { userId, type: "player_left", title: "Game", body: "b" },
      ],
    });
    const res = await POST(postCtx({ action: "archive" }));
    expect(res.status).toBe(200);
    expect(await testPrisma.inAppNotification.count({ where: { userId, archivedAt: null } })).toBe(0);
    expect(await testPrisma.inAppNotification.count({ where: { userId, archivedAt: { not: null } } })).toBe(2);
  });

  it("archives only the given ids", async () => {
    const keep = await testPrisma.inAppNotification.create({ data: { userId, type: "t", title: "G", body: "keep" } });
    const clear = await testPrisma.inAppNotification.create({ data: { userId, type: "t", title: "G", body: "clear" } });
    const res = await POST(postCtx({ action: "archive", ids: [clear.id] }));
    expect(res.status).toBe(200);
    expect((await testPrisma.inAppNotification.findUnique({ where: { id: keep.id } }))?.archivedAt).toBeNull();
    expect((await testPrisma.inAppNotification.findUnique({ where: { id: clear.id } }))?.archivedAt).not.toBeNull();
  });

  it("archiving an unread row stamps readAt so the bell badge drops at once", async () => {
    const row = await testPrisma.inAppNotification.create({ data: { userId, type: "t", title: "G", body: "unread" } });
    const res = await POST(postCtx({ action: "archive", ids: [row.id] }));
    expect(res.status).toBe(200);
    const archived = await testPrisma.inAppNotification.findUnique({ where: { id: row.id } });
    expect(archived?.archivedAt).not.toBeNull();
    expect(archived?.readAt).not.toBeNull();
    const inboxFeed = await (await GET(getCtx())).json();
    expect(inboxFeed.unreadCount).toBe(0);
  });

  it("archive then unarchive keeps the row read (never returns as new)", async () => {
    const row = await testPrisma.inAppNotification.create({ data: { userId, type: "t", title: "G", body: "roundtrip" } });
    await POST(postCtx({ action: "archive", ids: [row.id] }));
    await POST(postCtx({ action: "unarchive", ids: [row.id] }));
    const restored = await testPrisma.inAppNotification.findUnique({ where: { id: row.id } });
    expect(restored?.archivedAt).toBeNull();
    expect(restored?.readAt).not.toBeNull();
    const inboxFeed = await (await GET(getCtx())).json();
    expect(inboxFeed.unreadCount).toBe(0);
  });

  it("restores archived notifications with the unarchive action", async () => {
    const row = await testPrisma.inAppNotification.create({
      data: { userId, type: "t", title: "G", body: "back", archivedAt: new Date() },
    });
    const res = await POST(postCtx({ action: "unarchive", ids: [row.id] }));
    expect(res.status).toBe(200);
    expect((await testPrisma.inAppNotification.findUnique({ where: { id: row.id } }))?.archivedAt).toBeNull();
  });

  it("rejects an unknown action and malformed ids", async () => {
    expect((await POST(postCtx({ action: "delete" }))).status).toBe(400);
    expect((await POST(postCtx({ action: "archive", ids: "n1" }))).status).toBe(400);
  });

  it("never archives another user's notification", async () => {
    await testPrisma.user.create({ data: { id: "other-user", name: "Other", email: "other@test.com" } });
    const other = await testPrisma.inAppNotification.create({
      data: { userId: "other-user", type: "t", title: "G", body: "theirs" },
    });
    await POST(postCtx({ action: "archive", ids: [other.id] }));
    expect((await testPrisma.inAppNotification.findUnique({ where: { id: other.id } }))?.archivedAt).toBeNull();
  });
});
