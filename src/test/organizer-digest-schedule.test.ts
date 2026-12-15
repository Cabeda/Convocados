/**
 * #2309 — the digest schedule itself.
 *
 * digestTime is a wall clock in the user's zone (`digestTimezone`), and the
 * window opens AT that time: [target, target+30min), wrapping midnight. The
 * pre-fix server read the time on its own clock (a Lisbon 09:00 arrived at
 * 09:00 UTC) inside a symmetric ±30min window claimed by the earliest tick
 * (so even a UTC user was reached around 08:30). These pin the pure schedule
 * helpers; the DB-backed path through `processOrganizerDigests` is covered in
 * organizer-digest.test.ts.
 */
import { describe, it, expect, vi } from "vitest";

const mockSendPush = vi.fn().mockResolvedValue(undefined);
vi.mock("~/lib/push.server", () => ({ sendPushToUser: (...args: unknown[]) => mockSendPush(...args) }));

vi.mock("~/lib/logger.server", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { isDigestDue, digestWindowStart } from "~/lib/organizerDigest.server";

const at = (iso: string) => new Date(iso);

describe("isDigestDue — the user's zone, not the server's", () => {
  it("fires at 09:00 Lisbon summer time, which is 08:00 UTC", () => {
    const now = at("2026-07-15T08:00:00Z"); // 09:00 WEST
    expect(isDigestDue(now, "09:00", "Europe/Lisbon")).toBe(true);
    expect(isDigestDue(now, "09:00", "UTC")).toBe(false);
    expect(isDigestDue(now, "08:00", "UTC")).toBe(true);
  });

  it("tracks DST: 09:00 Lisbon winter time is 09:00 UTC", () => {
    const now = at("2026-01-15T09:00:00Z"); // 09:00 WET
    expect(isDigestDue(now, "09:00", "Europe/Lisbon")).toBe(true);
    expect(isDigestDue(now, "09:00", "UTC")).toBe(true);
  });

  it("holds a half-hour offset zone", () => {
    const now = at("2026-07-15T03:35:00Z"); // 09:05 IST (UTC+5:30)
    expect(isDigestDue(now, "09:00", "Asia/Kolkata")).toBe(true);
    expect(isDigestDue(now, "09:00", "UTC")).toBe(false);
  });
});

describe("isDigestDue — the window opens at the chosen time, never before", () => {
  it("is not due 25 minutes early (the old symmetric window fired at 08:30 for 09:00)", () => {
    expect(isDigestDue(at("2026-01-15T08:35:00Z"), "09:00", "UTC")).toBe(false);
    expect(isDigestDue(at("2026-01-15T08:59:00Z"), "09:00", "UTC")).toBe(false);
  });

  it("is due from the chosen minute until 30 minutes after it, exclusive", () => {
    expect(isDigestDue(at("2026-01-15T09:00:00Z"), "09:00", "UTC")).toBe(true);
    expect(isDigestDue(at("2026-01-15T09:29:00Z"), "09:00", "UTC")).toBe(true);
    expect(isDigestDue(at("2026-01-15T09:30:00Z"), "09:00", "UTC")).toBe(false);
    expect(isDigestDue(at("2026-01-15T11:00:00Z"), "09:00", "UTC")).toBe(false);
  });
});

describe("isDigestDue — midnight wrap", () => {
  it("a 23:50 choice fires before and after midnight, then closes", () => {
    expect(isDigestDue(at("2026-01-15T23:50:00Z"), "23:50", "UTC")).toBe(true);
    expect(isDigestDue(at("2026-01-15T23:59:00Z"), "23:50", "UTC")).toBe(true);
    expect(isDigestDue(at("2026-01-16T00:10:00Z"), "23:50", "UTC")).toBe(true);
    expect(isDigestDue(at("2026-01-16T00:19:00Z"), "23:50", "UTC")).toBe(true);
    expect(isDigestDue(at("2026-01-16T00:20:00Z"), "23:50", "UTC")).toBe(false);
  });

  it("a 00:10 choice fires after midnight, not the evening before", () => {
    expect(isDigestDue(at("2026-01-15T23:50:00Z"), "00:10", "UTC")).toBe(false);
    expect(isDigestDue(at("2026-01-16T00:10:00Z"), "00:10", "UTC")).toBe(true);
    expect(isDigestDue(at("2026-01-16T00:39:00Z"), "00:10", "UTC")).toBe(true);
    expect(isDigestDue(at("2026-01-16T00:40:00Z"), "00:10", "UTC")).toBe(false);
  });

  it("wraps in the user's zone, not UTC's", () => {
    // 23:10Z in July is 00:10 the next day in Lisbon — inside a 23:50 choice.
    expect(isDigestDue(at("2026-07-15T23:10:00Z"), "23:50", "Europe/Lisbon")).toBe(true);
    expect(isDigestDue(at("2026-07-15T23:10:00Z"), "23:50", "UTC")).toBe(false);
  });
});

describe("digestWindowStart — the once-a-day claim anchors here", () => {
  it("is today's chosen time for a mid-day choice", () => {
    expect(digestWindowStart(at("2026-01-15T09:05:00Z"), "09:00", "UTC").toISOString()).toBe("2026-01-15T09:00:00.000Z");
  });

  it("is yesterday evening for the after-midnight ticks of a 23:50 choice", () => {
    // Anchoring at zoned midnight instead would let the 00:10 tick claim a
    // second copy of the same window.
    expect(digestWindowStart(at("2026-01-16T00:10:00Z"), "23:50", "UTC").toISOString()).toBe("2026-01-15T23:50:00.000Z");
    expect(digestWindowStart(at("2026-01-15T23:55:00Z"), "23:50", "UTC").toISOString()).toBe("2026-01-15T23:50:00.000Z");
  });

  it("is the same evening's chosen time in the user's zone", () => {
    // 00:10 WEST on Jul 16 = 23:10Z Jul 15; the 23:50 WEST window opened 22:50Z Jul 15.
    expect(digestWindowStart(at("2026-07-15T23:10:00Z"), "23:50", "Europe/Lisbon").toISOString()).toBe("2026-07-15T22:50:00.000Z");
    // 09:05 WEST = 08:05Z; window opened 09:00 WEST = 08:00Z.
    expect(digestWindowStart(at("2026-07-15T08:05:00Z"), "09:00", "Europe/Lisbon").toISOString()).toBe("2026-07-15T08:00:00.000Z");
  });
});

describe("isDigestDue — legacy and malformed values", () => {
  it("reads a null or bogus zone as the server zone (the pre-fix behaviour)", () => {
    const now = new Date();
    const serverLocal = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    expect(isDigestDue(now, serverLocal, null)).toBe(true);
    expect(isDigestDue(now, serverLocal, undefined)).toBe(true);
    expect(isDigestDue(now, serverLocal, "Bogus/Zone")).toBe(true);
  });

  it("falls back to 09:00 for a malformed stored time", () => {
    expect(isDigestDue(at("2026-01-15T09:05:00Z"), "25:99", "UTC")).toBe(true);
    expect(isDigestDue(at("2026-01-15T09:05:00Z"), "", "UTC")).toBe(true);
    expect(isDigestDue(at("2026-01-15T10:00:00Z"), "25:99", "UTC")).toBe(false);
  });
});
