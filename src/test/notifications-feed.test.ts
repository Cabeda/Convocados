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

  it("breaks timestamp ties on id so pages never overlap", async () => {
    // createMany stamps @default(now()) once per statement, so an organizer's
    // bulk rows routinely share a createdAt: the tiebreak is the paging.
    const at = new Date("2026-01-05T10:00:00Z");
    await testPrisma.inAppNotification.createMany({
      data: ["tie-a", "tie-b", "tie-c"].map((body) => ({
        userId, type: "player_joined", title: "Game", body, createdAt: at,
      })),
    });
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 3; i++) {
      const page = await (await GET(getCtx(`?limit=2${cursor ? `&cursor=${cursor}` : ""}`))).json();
      seen.push(...page.notifications.map((n: any) => n.body));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(3);
    expect(new Set(seen).size).toBe(3);
    expect(seen.sort()).toEqual(["tie-a", "tie-b", "tie-c"]);
  });

  it("still pages when the cursor row was archived, in both views", async () => {
    const rows = await Promise.all(["c1", "c2", "c3"].map((body, i) =>
      testPrisma.inAppNotification.create({
        data: { userId, type: "player_joined", title: "Game", body, createdAt: new Date(2026, 0, 10 + i) },
      })));
    const page1 = await (await GET(getCtx("?limit=1"))).json();
    expect(page1.notifications.map((n: any) => n.body)).toEqual(["c3"]);
    // Archive the cursor row itself, then page past it.
    await testPrisma.inAppNotification.update({
      where: { id: rows[2].id }, data: { archivedAt: new Date(), readAt: new Date() },
    });
    const page2 = await (await GET(getCtx(`?limit=1&cursor=${page1.nextCursor}`))).json();
    // The cursor row left the inbox, so the inbox shows the rows below it in
    // ORDER — never the archived one, and never a restart from the top.
    expect(page2.notifications.map((n: any) => n.body)).toEqual(["c2"]);
    const archived = await (await GET(getCtx(`?archived=true&limit=1&cursor=${page1.nextCursor}`))).json();
    expect(archived.notifications.map((n: any) => n.body)).toEqual([]);
  });

  it("clamps an unusable limit instead of failing", async () => {
    await testPrisma.inAppNotification.createMany({
      data: Array.from({ length: 3 }, (_, i) => ({
        userId, type: "player_joined", title: "Game", body: `l${i}`, createdAt: new Date(2026, 1, 1 + i),
      })),
    });
    for (const bad of ["abc", "0", "-5", "1000"]) {
      const res = await GET(getCtx(`?limit=${bad}`));
      expect(res.status, `limit=${bad}`).toBe(200);
      const page = await res.json();
      expect(page.notifications.length, `limit=${bad}`).toBeGreaterThan(0);
      expect(page.notifications.length, `limit=${bad}`).toBeLessThanOrEqual(50);
    }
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

  it("never archives or restores another user's rows with no ids", async () => {
    const other = "user-notif-other-1";
    await testPrisma.user.create({ data: { id: other, name: "Other", email: "other@test.com" } });
    const mine = await testPrisma.inAppNotification.create({
      data: { userId, type: "player_joined", title: "Game", body: "mine" },
    });
    const theirsUnread = await testPrisma.inAppNotification.create({
      data: { userId: other, type: "player_joined", title: "Game", body: "theirs unread" },
    });
    const theirsArchived = await testPrisma.inAppNotification.create({
      data: { userId: other, type: "player_left", title: "Game", body: "theirs archived", archivedAt: new Date() },
    });

    // Clear inbox: the caller's rows only.
    expect((await POST(postCtx({ action: "archive" }))).status).toBe(200);
    const afterArchive = await testPrisma.inAppNotification.findMany({
      where: { id: { in: [mine.id, theirsUnread.id, theirsArchived.id] } },
      select: { id: true, archivedAt: true },
    });
    const byId = new Map(afterArchive.map((r) => [r.id, r.archivedAt]));
    expect(byId.get(mine.id)).not.toBeNull();
    expect(byId.get(theirsUnread.id)).toBeNull();
    expect(byId.get(theirsArchived.id)).not.toBeNull();

    // Restore all: again only the caller's.
    expect((await POST(postCtx({ action: "unarchive" }))).status).toBe(200);
    const afterRestore = await testPrisma.inAppNotification.findMany({
      where: { id: { in: [mine.id, theirsUnread.id, theirsArchived.id] } },
      select: { id: true, archivedAt: true },
    });
    const restored = new Map(afterRestore.map((r) => [r.id, r.archivedAt]));
    expect(restored.get(mine.id)).toBeNull();
    expect(restored.get(theirsUnread.id)).toBeNull();
    expect(restored.get(theirsArchived.id)).not.toBeNull();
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
