import { describe, it, expect, beforeEach, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { prisma } from "~/lib/db.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import {
  startIdempotencySweep,
  stopIdempotencySweep,
  sweepExpiredCacheEntries,
  storeCachedResponse,
  getCachedResponse,
  hasConflictingEntry,
  hashPayload,
  canonicalizeBody,
  resetIdempotencyCache,
  idempotencyCacheSize,
  makeCacheKey,
  _cacheForTests as cache,
} from "~/lib/idempotency";

const mockGetSession = vi.fn().mockResolvedValue(null);
vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: (...args: any[]) => mockGetSession(...args),
  checkOwnership: vi.fn().mockResolvedValue({ isOwner: true, isAdmin: false, session: null }),
  checkEventAdmin: vi.fn().mockResolvedValue(false),
}));

import { POST as addPlayer } from "~/pages/api/events/[id]/players";

const PLAYER_FIELDS = ["name", "linkToAccount", "email", "position"] as const;
const RSVP_FIELDS = ["status"] as const;

function ctxWithHeaders(params: Record<string, string>, body: unknown, headers: Record<string, string> = {}) {
  const request = new Request("http://localhost/api/test", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { request, params, url: new URL("http://localhost/api/test") } as any;
}

function ctxNoHeader(params: Record<string, string>, body: unknown) {
  return ctxWithHeaders(params, body, {});
}

async function seedEvent() {
  const event = await prisma.event.create({
    data: {
      title: "Test Event",
      location: "Pitch A",
      dateTime: new Date(Date.now() + 86400_000),
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
    },
  });
  return event.id;
}

beforeEach(async () => {
  mockGetSession.mockResolvedValue(null);
  await resetRateLimitStore();
  await resetApiRateLimitStore();
  await prisma.gameHistory.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("Idempotency middleware on POST /api/events/[id]/players", () => {
  // Pinning regression: position was silently dropped by the hardcoded canonicalizer,
  // so a key retry with a different position replayed the old response instead of 422.
  it("returns 422 and does not replay when same key changes only position", async () => {
    const eventId = await seedEvent();
    const key = "test-key-position-1";
    const res1 = await addPlayer(ctxWithHeaders({ id: eventId }, { name: "Alice", position: "GK" }, { "Idempotency-Key": key }));
    expect(res1.status).toBe(200);

    const res2 = await addPlayer(ctxWithHeaders({ id: eventId }, { name: "Alice", position: "FWD" }, { "Idempotency-Key": key }));
    expect(res2.status).toBe(422);
    const body2 = await res2.json();
    expect(body2.error).toMatch(/different payload/i);

    const rows = await prisma.eventPlayer.findMany({ where: { eventId, name: "Alice" } });
    expect(rows).toHaveLength(1);
    expect(rows[0].position).toBe("GK");
  });

  it("runs the handler when no Idempotency-Key header is present (back-compat)", async () => {
    const eventId = await seedEvent();
    const res = await addPlayer(ctxNoHeader({ id: eventId }, { name: "Alice" }));
    expect(res.status).toBe(200);
    const player = await prisma.player.findUnique({ where: { eventId_name: { eventId, name: "Alice" } } });
    expect(player).not.toBeNull();
  });

  it("replays the cached response when same key + same body is sent twice", async () => {
    const eventId = await seedEvent();
    const key = "test-key-replay-1";
    const body = { name: "Bob" };
    const res1 = await addPlayer(ctxWithHeaders({ id: eventId }, body, { "Idempotency-Key": key }));
    expect(res1.status).toBe(200);
    const body1 = await res1.json();
    const res2 = await addPlayer(ctxWithHeaders({ id: eventId }, body, { "Idempotency-Key": key }));
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    expect(body2).toEqual(body1);
    // Only one Player row was created — the second request was a replay.
    const count = await prisma.player.count({ where: { eventId, name: "Bob" } });
    expect(count).toBe(1);
  });

  it("returns 422 when same key is reused with a different payload", async () => {
    const eventId = await seedEvent();
    const key = "test-key-mismatch-1";
    const res1 = await addPlayer(ctxWithHeaders({ id: eventId }, { name: "Charlie" }, { "Idempotency-Key": key }));
    expect(res1.status).toBe(200);
    const res2 = await addPlayer(ctxWithHeaders({ id: eventId }, { name: "DifferentName" }, { "Idempotency-Key": key }));
    expect(res2.status).toBe(422);
    const body2 = await res2.json();
    expect(body2.error).toMatch(/different payload/i);
  });

  it("treats names that differ only in whitespace as the same payload", async () => {
    const eventId = await seedEvent();
    const key = "test-key-whitespace-1";
    const res1 = await addPlayer(ctxWithHeaders({ id: eventId }, { name: "Dana" }, { "Idempotency-Key": key }));
    expect(res1.status).toBe(200);
    const res2 = await addPlayer(ctxWithHeaders({ id: eventId }, { name: "  Dana  " }, { "Idempotency-Key": key }));
    expect(res2.status).toBe(200);
  });

  it("distinguishes requests that differ in linkToAccount (same key, different body)", async () => {
    const eventId = await seedEvent();
    const key = "test-key-linktoacct-1";
    const res1 = await addPlayer(ctxWithHeaders({ id: eventId }, { name: "Eve", linkToAccount: true }, { "Idempotency-Key": key }));
    expect(res1.status).toBe(200);
    const res2 = await addPlayer(ctxWithHeaders({ id: eventId }, { name: "Eve", linkToAccount: false }, { "Idempotency-Key": key }));
    expect(res2.status).toBe(422);
  });

  it("does not cache 4xx error responses — same key can retry and succeed", async () => {
    const eventId = await seedEvent();
    const key = "test-key-retry-1";
    // First: empty name returns 400
    const res1 = await addPlayer(ctxWithHeaders({ id: eventId }, { name: "" }, { "Idempotency-Key": key }));
    expect(res1.status).toBe(400);
    // Second: same key + valid name should succeed (4xx is not cached)
    const res2 = await addPlayer(ctxWithHeaders({ id: eventId }, { name: "Frank" }, { "Idempotency-Key": key }));
    expect(res2.status).toBe(200);
  });

  it("two different events with the same Idempotency-Key do not collide", async () => {
    const eventA = await seedEvent();
    const eventBRecord = await prisma.event.create({
      data: {
        title: "Other Event",
        location: "Pitch B",
        dateTime: new Date(Date.now() + 86400_000),
        teamOneName: "A",
        teamTwoName: "B",
      },
    });
    const eventB = eventBRecord.id;
    const key = "shared-key-events-1";
    const res1 = await addPlayer(ctxWithHeaders({ id: eventA }, { name: "Grace" }, { "Idempotency-Key": key }));
    const res2 = await addPlayer(ctxWithHeaders({ id: eventB }, { name: "Grace" }, { "Idempotency-Key": key }));
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    const a = await prisma.player.count({ where: { eventId: eventA, name: "Grace" } });
    const b = await prisma.player.count({ where: { eventId: eventB, name: "Grace" } });
    expect(a).toBe(1);
    expect(b).toBe(1);
  });
});

describe("Idempotency canonicalization", () => {
  const canonicalize = (body: Record<string, unknown>, fields: readonly string[] = PLAYER_FIELDS) =>
    canonicalizeBody(body, fields);
  const payloadHash = (body: Record<string, unknown>, fields: readonly string[] = PLAYER_FIELDS) =>
    hashPayload(body, fields);

  it("trims whitespace from name", () => {
    expect(canonicalize({ name: "  Alice  " })).toBe(canonicalize({ name: "Alice" }));
  });

  it("lowercases email", () => {
    expect(canonicalize({ name: "X", email: "A@B.COM" })).toBe(canonicalize({ name: "X", email: "a@b.com" }));
  });

  it("omits absent optional fields", () => {
    expect(canonicalize({ name: "X", position: null, email: "  " })).toBe(canonicalize({ name: "X" }));
  });

  it("treats linkToAccount: true vs absent as different", () => {
    expect(canonicalize({ name: "X", linkToAccount: true })).not.toBe(canonicalize({ name: "X" }));
  });

  it("includes allowlisted fields such as position", () => {
    expect(canonicalize({ name: "Alice", position: "GK" })).not.toBe(canonicalize({ name: "Alice", position: "FWD" }));
  });

  it("leaves non-string name and email values untouched", () => {
    expect(canonicalize({ name: 42, email: 7 })).toBe('{"email":7,"name":42}');
  });

  it("ignores fields outside the route allowlist", () => {
    expect(canonicalize({ name: "X", ignored: "a" })).toBe(canonicalize({ name: "X", ignored: "b" }));
  });

  it("canonicalizes a route-specific status allowlist", () => {
    expect(payloadHash({ status: "yes", extra: 1 }, RSVP_FIELDS)).toBe(payloadHash({ status: "yes", extra: 2 }, RSVP_FIELDS));
    expect(payloadHash({ status: "yes" }, RSVP_FIELDS)).not.toBe(payloadHash({ status: "no" }, RSVP_FIELDS));
  });

  it("canonicalization is stable across key order", () => {
    expect(canonicalize({ name: "X", linkToAccount: true, email: "a@b.c" })).toBe(
      canonicalize({ email: "a@b.c", linkToAccount: true, name: "X" }),
    );
  });

  it("hash function returns sha256 hex", () => {
    const h = payloadHash({ name: "X" });
    expect(h).toMatch(/^[a-f0-9]{64}$/);
  });
});

// ── Timer lifecycle and cache sweep ──────────────────────────────────────────

describe("Idempotency cache lifecycle", () => {
  beforeEach(() => {
    stopIdempotencySweep();
    resetIdempotencyCache();
  });

  it("storeCachedResponse stores 2xx responses", () => {
    storeCachedResponse("k1", "hash1", 200, '{"ok":true}', "application/json");
    expect(idempotencyCacheSize()).toBe(1);
  });

  it("storeCachedResponse ignores non-2xx responses", () => {
    storeCachedResponse("k1", "hash1", 400, '{"error":"bad"}', "application/json");
    storeCachedResponse("k2", "hash2", 500, '{"error":"fail"}', "application/json");
    expect(idempotencyCacheSize()).toBe(0);
  });

  it("getCachedResponse returns cached entry for matching hash", () => {
    storeCachedResponse("k1", "hash1", 201, '{"id":"1"}', "application/json");
    const result = getCachedResponse("k1", "hash1");
    expect(result).not.toBeNull();
    expect(result!.status).toBe(201);
    expect(result!.body).toBe('{"id":"1"}');
  });

  it("getCachedResponse returns null on miss", () => {
    expect(getCachedResponse("nonexistent", "hash1")).toBeNull();
  });

  it("getCachedResponse returns null on payload hash mismatch", () => {
    storeCachedResponse("k1", "hash1", 200, "{}", "application/json");
    expect(getCachedResponse("k1", "different-hash")).toBeNull();
  });

  it("getCachedResponse returns null and evicts expired entries", () => {
    // Manually insert an expired entry
    cache.set("expired-key", {
      status: 200,
      body: "{}",
      contentType: "application/json",
      payloadHash: "h",
      expiresAt: Date.now() - 1000,
    });
    expect(getCachedResponse("expired-key", "h")).toBeNull();
    expect(cache.has("expired-key")).toBe(false);
  });

  it("hasConflictingEntry detects reused key with different payload", () => {
    storeCachedResponse("k1", "hash1", 200, "{}", "application/json");
    expect(hasConflictingEntry("k1", "hash2")).toBe(true);
    expect(hasConflictingEntry("k1", "hash1")).toBe(false);
  });

  it("hasConflictingEntry returns false for expired entries", () => {
    cache.set("old", {
      status: 200,
      body: "{}",
      contentType: "application/json",
      payloadHash: "h1",
      expiresAt: Date.now() - 1,
    });
    expect(hasConflictingEntry("old", "h2")).toBe(false);
  });

  it("sweepExpiredCacheEntries removes only expired entries", () => {
    storeCachedResponse("fresh", "h1", 200, "{}", "application/json");
    cache.set("stale", {
      status: 200,
      body: "{}",
      contentType: "application/json",
      payloadHash: "h2",
      expiresAt: Date.now() - 1,
    });
    const dropped = sweepExpiredCacheEntries();
    expect(dropped).toBe(1);
    expect(idempotencyCacheSize()).toBe(1);
    expect(cache.has("fresh")).toBe(true);
  });

  it("startIdempotencySweep is idempotent — calling twice is a no-op", () => {
    startIdempotencySweep(100);
    startIdempotencySweep(100); // should not throw or create a second timer
    stopIdempotencySweep();
  });

  it("sweep timer actually fires and evicts expired entries", async () => {
    cache.set("will-expire", {
      status: 200,
      body: "{}",
      contentType: "application/json",
      payloadHash: "h",
      expiresAt: Date.now() + 50, // expires in 50ms
    });
    startIdempotencySweep(30); // sweep every 30ms
    await new Promise((r) => setTimeout(r, 120));
    stopIdempotencySweep();
    expect(cache.has("will-expire")).toBe(false);
  });

  it("makeCacheKey incorporates path, userId, and raw key", () => {
    const key = makeCacheKey("abc", "/api/events/1/players", "user-42");
    expect(key).toBe("/api/events/1/players::user-42::abc");
    const anonKey = makeCacheKey("abc", "/api/events/1/players", null);
    expect(anonKey).toBe("/api/events/1/players::anon::abc");
    expect(key).not.toBe(anonKey);
  });
});

describe("Idempotency payload hash guardrail", () => {
  function routeFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      return entry.isDirectory() ? routeFiles(full) : entry.name.endsWith(".ts") ? [full] : [];
    });
  }

  it("no API route computes its own sha256 hash for Idempotency-Key", () => {
    const apiDir = join(dirname(fileURLToPath(import.meta.url)), "..", "pages", "api");
    const files = routeFiles(apiDir);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      if (!/Idempotency-Key|IDEMPOTENCY_HEADER/.test(source)) continue;
      if (/\bcreateHash\s*\(/.test(source)) {
        throw new Error(`${file} computes its own hash; use hashPayload from src/lib/idempotency`);
      }
      expect(source).toMatch(/\bhashPayload\s*\(/);
    }
  });
});
