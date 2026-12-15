import { describe, it, expect } from "vitest";
import { formatDateInTz, dateFormatTag, toDateTimeLocalValue, fromDateTimeLocalValue, detectTimezone, isValidIanaTimezone, wallClockMinutesInTimezone } from "~/lib/timezones";

describe("dateFormatTag", () => {
  it("resolves every app locale to its BCP-47 formatting tag", () => {
    // One table, six locales. A new locale must be added here, not at a call site.
    expect(dateFormatTag("en")).toBe("en-GB");
    expect(dateFormatTag("pt")).toBe("pt-PT");
    expect(dateFormatTag("es")).toBe("es-ES");
    expect(dateFormatTag("fr")).toBe("fr-FR");
    expect(dateFormatTag("de")).toBe("de-DE");
    expect(dateFormatTag("it")).toBe("it-IT");
  });

  it("renders a non-English locale differently from English", () => {
    const options = { weekday: "short", month: "short", day: "numeric" } as const;
    const gameDate = new Date("2024-07-15T19:00:00Z");
    const en = formatDateInTz(gameDate, "en", "UTC", options);
    const es = formatDateInTz(gameDate, "es", "UTC", options);
    expect(en).not.toBe(es);
  });
});

describe("formatDateInTz", () => {
  // 2024-07-15T19:00:00Z — summer, so Europe/Lisbon is UTC+1 (WEST)
  const summerUtc = new Date("2024-07-15T19:00:00Z");

  // 2024-01-15T19:00:00Z — winter, so Europe/Lisbon is UTC+0 (WET)
  const winterUtc = new Date("2024-01-15T19:00:00Z");

  it("formats time in the event timezone, not browser local", () => {
    // 19:00 UTC in Europe/Lisbon during summer (UTC+1) should show 20:00
    const result = formatDateInTz(summerUtc, "en", "Europe/Lisbon", {
      hour: "2-digit", minute: "2-digit",
    });
    expect(result).toContain("20:00");
  });

  it("formats time in UTC when timezone is UTC", () => {
    const result = formatDateInTz(summerUtc, "en", "UTC", {
      hour: "2-digit", minute: "2-digit",
    });
    expect(result).toContain("19:00");
  });

  it("formats winter time correctly for Europe/Lisbon (UTC+0)", () => {
    // 19:00 UTC in winter Lisbon (UTC+0) should show 19:00
    const result = formatDateInTz(winterUtc, "en", "Europe/Lisbon", {
      hour: "2-digit", minute: "2-digit",
    });
    expect(result).toContain("19:00");
  });

  it("formats time in America/New_York (UTC-4 summer)", () => {
    // 19:00 UTC in summer New York (UTC-4) should show 15:00
    const result = formatDateInTz(summerUtc, "en", "America/New_York", {
      hour: "2-digit", minute: "2-digit",
    });
    expect(result).toContain("15:00");
  });

  it("includes date parts when requested", () => {
    const result = formatDateInTz(summerUtc, "en", "UTC", {
      weekday: "short", month: "short", day: "numeric",
    });
    expect(result).toContain("Mon");
    expect(result).toContain("15");
    expect(result).toContain("Jul");
  });

  it("falls back to UTC for empty timezone string", () => {
    const result = formatDateInTz(summerUtc, "en", "", {
      hour: "2-digit", minute: "2-digit",
    });
    expect(result).toContain("19:00");
  });
});

describe("toDateTimeLocalValue", () => {
  // 2024-07-15T19:00:00Z — summer
  const summerUtc = new Date("2024-07-15T19:00:00Z");

  it("converts UTC date to event timezone for datetime-local input", () => {
    // 19:00 UTC in Europe/Lisbon summer (UTC+1) → 2024-07-15T20:00
    const result = toDateTimeLocalValue(summerUtc, "Europe/Lisbon");
    expect(result).toBe("2024-07-15T20:00");
  });

  it("returns UTC time when timezone is UTC", () => {
    const result = toDateTimeLocalValue(summerUtc, "UTC");
    expect(result).toBe("2024-07-15T19:00");
  });

  it("handles America/New_York (UTC-4 summer)", () => {
    // 19:00 UTC → 15:00 EDT
    const result = toDateTimeLocalValue(summerUtc, "America/New_York");
    expect(result).toBe("2024-07-15T15:00");
  });

  it("handles date rollover across timezone boundary", () => {
    // 2024-07-16T01:00:00Z in Asia/Tokyo (UTC+9) → 2024-07-16T10:00
    const date = new Date("2024-07-16T01:00:00Z");
    const result = toDateTimeLocalValue(date, "Asia/Tokyo");
    expect(result).toBe("2024-07-16T10:00");
  });

  it("handles date rollback across timezone boundary", () => {
    // 2024-07-16T02:00:00Z in America/Los_Angeles (UTC-7 summer) → 2024-07-15T19:00
    const date = new Date("2024-07-16T02:00:00Z");
    const result = toDateTimeLocalValue(date, "America/Los_Angeles");
    expect(result).toBe("2024-07-15T19:00");
  });

  it("falls back to UTC for empty timezone", () => {
    const result = toDateTimeLocalValue(summerUtc, "");
    expect(result).toBe("2024-07-15T19:00");
  });

  it("winter Europe/Lisbon (UTC+0) keeps same time", () => {
    const winterUtc = new Date("2024-01-15T19:00:00Z");
    const result = toDateTimeLocalValue(winterUtc, "Europe/Lisbon");
    expect(result).toBe("2024-01-15T19:00");
  });
});

describe("isValidIanaTimezone", () => {
  it("accepts IANA names the digest zone field carries", () => {
    expect(isValidIanaTimezone("Europe/Lisbon")).toBe(true);
    expect(isValidIanaTimezone("UTC")).toBe(true);
    expect(isValidIanaTimezone("America/New_York")).toBe(true);
  });

  it("rejects empty, unknown and non-string values", () => {
    expect(isValidIanaTimezone("")).toBe(false);
    expect(isValidIanaTimezone("Mars/Olympus_Mons")).toBe(false);
    expect(isValidIanaTimezone(null)).toBe(false);
    expect(isValidIanaTimezone(undefined)).toBe(false);
    expect(isValidIanaTimezone(42)).toBe(false);
  });
});

describe("wallClockMinutesInTimezone", () => {
  // 2026-07-15T08:00Z is 09:00 in summer Lisbon (WEST, UTC+1) — the #2309 case.
  const lisbonNineAm = new Date("2026-07-15T08:00:00Z");

  it("reads the wall clock in the given zone, not the host zone", () => {
    expect(wallClockMinutesInTimezone(lisbonNineAm, "Europe/Lisbon")).toBe(9 * 60);
    expect(wallClockMinutesInTimezone(lisbonNineAm, "UTC")).toBe(8 * 60);
    expect(wallClockMinutesInTimezone(lisbonNineAm, "America/New_York")).toBe(4 * 60);
  });

  it("falls back to UTC for an empty or unknown zone", () => {
    expect(wallClockMinutesInTimezone(lisbonNineAm, "")).toBe(8 * 60);
    expect(wallClockMinutesInTimezone(lisbonNineAm, "Bogus/Zone")).toBe(8 * 60);
  });

  it("is 0 at zoned midnight, never 1440", () => {
    expect(wallClockMinutesInTimezone(new Date("2026-01-15T00:00:00Z"), "UTC")).toBe(0);
    expect(wallClockMinutesInTimezone(new Date("2026-07-14T23:00:00Z"), "Europe/Lisbon")).toBe(0);
  });
});

describe("detectTimezone", () => {
  it("returns a non-empty string", () => {
    const tz = detectTimezone();
    expect(tz).toBeTruthy();
    expect(typeof tz).toBe("string");
  });

  it("falls back to UTC when Intl.DateTimeFormat throws", () => {
    const original = Intl.DateTimeFormat;
    // @ts-expect-error - mocking Intl.DateTimeFormat to throw
    Intl.DateTimeFormat = function () {
      throw new Error("Timezone not supported");
    };
    try {
      const tz = detectTimezone();
      expect(tz).toBe("UTC");
    } finally {
      Intl.DateTimeFormat = original;
    }
  });

  it("falls back to UTC when resolvedOptions returns no timeZone", () => {
    const original = Intl.DateTimeFormat;
    // @ts-expect-error - mocking resolvedOptions
    Intl.DateTimeFormat = function () {
      return { resolvedOptions: () => ({ timeZone: undefined }) };
    };
    try {
      const tz = detectTimezone();
      expect(tz).toBe("UTC");
    } finally {
      Intl.DateTimeFormat = original;
    }
  });
});

describe("fromDateTimeLocalValue", () => {
  it("converts Lisbon summer time to UTC (UTC+1 → subtract 1h)", () => {
    // 20:00 Lisbon summer (UTC+1) → 19:00 UTC
    const result = fromDateTimeLocalValue("2024-07-15T20:00", "Europe/Lisbon");
    expect(result).toBe("2024-07-15T19:00:00.000Z");
  });

  it("converts Lisbon winter time to UTC (UTC+0 → same)", () => {
    // 19:00 Lisbon winter (UTC+0) → 19:00 UTC
    const result = fromDateTimeLocalValue("2024-01-15T19:00", "Europe/Lisbon");
    expect(result).toBe("2024-01-15T19:00:00.000Z");
  });

  it("converts UTC to UTC (no change)", () => {
    const result = fromDateTimeLocalValue("2024-07-15T19:00", "UTC");
    expect(result).toBe("2024-07-15T19:00:00.000Z");
  });

  it("converts New York summer time to UTC (UTC-4 → add 4h)", () => {
    // 15:00 EDT (UTC-4) → 19:00 UTC
    const result = fromDateTimeLocalValue("2024-07-15T15:00", "America/New_York");
    expect(result).toBe("2024-07-15T19:00:00.000Z");
  });

  it("handles date rollover (Tokyo UTC+9)", () => {
    // 10:00 JST (UTC+9) → 01:00 UTC same day
    const result = fromDateTimeLocalValue("2024-07-16T10:00", "Asia/Tokyo");
    expect(result).toBe("2024-07-16T01:00:00.000Z");
  });

  it("handles date rollback (LA UTC-7 summer)", () => {
    // 19:00 PDT (UTC-7) on Jul 15 → 02:00 UTC on Jul 16
    const result = fromDateTimeLocalValue("2024-07-15T19:00", "America/Los_Angeles");
    expect(result).toBe("2024-07-16T02:00:00.000Z");
  });

  it("falls back to UTC for empty timezone", () => {
    const result = fromDateTimeLocalValue("2024-07-15T19:00", "");
    expect(result).toBe("2024-07-15T19:00:00.000Z");
  });

  it("round-trips with toDateTimeLocalValue", () => {
    const original = new Date("2024-07-15T19:00:00.000Z");
    const timezones = ["Europe/Lisbon", "America/New_York", "Asia/Tokyo", "UTC", "America/Los_Angeles"];
    for (const tz of timezones) {
      const local = toDateTimeLocalValue(original, tz);
      const backToUtc = fromDateTimeLocalValue(local, tz);
      expect(backToUtc).toBe(original.toISOString());
    }
  });

  it("round-trips winter dates correctly", () => {
    const original = new Date("2024-01-15T19:00:00.000Z");
    const timezones = ["Europe/Lisbon", "America/New_York", "Asia/Tokyo", "UTC"];
    for (const tz of timezones) {
      const local = toDateTimeLocalValue(original, tz);
      const backToUtc = fromDateTimeLocalValue(local, tz);
      expect(backToUtc).toBe(original.toISOString());
    }
  });

  it("handles DST boundary edge case with ±1h adjustments", () => {
    // Spring forward: 2024-03-31T02:30 in Europe/Lisbon does not exist
    // The function should find the correct UTC time by adjusting
    const result = fromDateTimeLocalValue("2024-03-31T02:30", "Europe/Lisbon");
    expect(result).toBeTruthy();
    expect(result).toContain("T");
  });

  it("handles US DST spring forward boundary", () => {
    // 2024-03-10T02:30 does not exist in America/New_York (spring forward)
    const result = fromDateTimeLocalValue("2024-03-10T02:30", "America/New_York");
    expect(result).toBeTruthy();
    expect(result).toContain("T");
  });

  it("handles US DST fall back boundary", () => {
    // 2024-11-03T01:30 is ambiguous in America/New_York (fall back)
    const result = fromDateTimeLocalValue("2024-11-03T01:30", "America/New_York");
    expect(result).toBeTruthy();
    // Should produce a valid ISO string
    expect(new Date(result).toISOString()).toBe(result);
  });
});
