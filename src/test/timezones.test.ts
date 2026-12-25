import { describe, it, expect } from "vitest";
import { formatDateInTz, dateFormatTag, toDateTimeLocalValue, fromDateTimeLocalValue, detectTimezone } from "~/lib/timezones";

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

  it("converts a valid post-transition Lisbon spring time to its exact instant", () => {
    // 02:30 WEST (UTC+1) on 2024-03-31 = 01:30 UTC
    const result = fromDateTimeLocalValue("2024-03-31T02:30", "Europe/Lisbon");
    expect(result).toBe("2024-03-31T01:30:00.000Z");
  });

  it("normalizes a Lisbon spring-forward gap forward, not backward", () => {
    // 01:30 WET does not exist on 2026-03-29 (clocks jump 01:00 -> 02:00).
    // Forward normalization gives 02:30 WEST = 01:30 UTC, not 00:30 WET.
    const result = fromDateTimeLocalValue("2026-03-29T01:30", "Europe/Lisbon");
    expect(result).toBe("2026-03-29T01:30:00.000Z");
    expect(toDateTimeLocalValue(new Date(result), "Europe/Lisbon")).toBe("2026-03-29T02:30");
  });

  it("normalizes a New York spring-forward gap forward by the same rule", () => {
    // 02:30 EST does not exist on 2024-03-10 (clocks jump 02:00 -> 03:00).
    // Forward normalization gives 03:30 EDT = 07:30 UTC.
    const result = fromDateTimeLocalValue("2024-03-10T02:30", "America/New_York");
    expect(result).toBe("2024-03-10T07:30:00.000Z");
    expect(toDateTimeLocalValue(new Date(result), "America/New_York")).toBe("2024-03-10T03:30");
  });

  it("normalizes another positive-offset European zone's spring gap forward", () => {
    // 02:30 CET does not exist on 2026-03-29 (clocks jump 02:00 -> 03:00).
    // Forward normalization gives 03:30 CEST = 01:30 UTC.
    const result = fromDateTimeLocalValue("2026-03-29T02:30", "Europe/Madrid");
    expect(result).toBe("2026-03-29T01:30:00.000Z");
    expect(toDateTimeLocalValue(new Date(result), "Europe/Madrid")).toBe("2026-03-29T03:30");
  });

  it("normalizes a southern-hemisphere spring gap forward", () => {
    // 02:30 AEST does not exist on 2026-10-04 in Australia/Sydney
    // (clocks jump 02:00 -> 03:00). Forward gives 03:30 AEDT = 16:30Z on Oct 3.
    const result = fromDateTimeLocalValue("2026-10-04T02:30", "Australia/Sydney");
    expect(result).toBe("2026-10-03T16:30:00.000Z");
    expect(toDateTimeLocalValue(new Date(result), "Australia/Sydney")).toBe("2026-10-04T03:30");
  });

  it("keeps the earlier instant for a US DST fall back ambiguity", () => {
    // 2024-11-03T01:30 occurs twice in America/New_York: 05:30Z (EDT) and 06:30Z (EST)
    const result = fromDateTimeLocalValue("2024-11-03T01:30", "America/New_York");
    expect(result).toBe("2024-11-03T05:30:00.000Z");
  });
});
