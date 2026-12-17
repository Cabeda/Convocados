import { describe, it, expect } from "vitest";
import { generateIcs, googleCalendarUrl } from "../lib/calendar";

describe("generateIcs", () => {
  const event = {
    id: "test-123",
    title: "Tuesday 5-a-side",
    location: "Riverside Astro, Pitch 2",
    dateTime: new Date("2026-03-24T19:00:00Z"),
    url: "https://convocados.fly.dev/events/test-123",
    description: "Convocados game",
  };

  it("produces valid iCalendar output", () => {
    const ics = generateIcs(event);
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("END:VCALENDAR");
    expect(ics).toContain("BEGIN:VEVENT");
    expect(ics).toContain("END:VEVENT");
    expect(ics).toContain("SUMMARY:Tuesday 5-a-side");
    expect(ics).toContain("LOCATION:Riverside Astro\\, Pitch 2");
    expect(ics).toContain("UID:test-123@convocados");
    expect(ics).toContain("URL:https://convocados.fly.dev/events/test-123");
  });

  it("uses 1.5 hour default duration", () => {
    const ics = generateIcs(event);
    // Start: 20260324T190000Z, End: 20260324T203000Z (1.5h later)
    expect(ics).toContain("DTSTART:20260324T190000Z");
    expect(ics).toContain("DTEND:20260324T203000Z");
  });

  it("omits location when empty", () => {
    const ics = generateIcs({ ...event, location: "" });
    expect(ics).not.toContain("LOCATION:");
  });

  it("escapes special characters", () => {
    const ics = generateIcs({ ...event, title: "Game; with, special\\chars\nnewline" });
    expect(ics).toContain("SUMMARY:Game\\; with\\, special\\\\chars\\nnewline");
  });

  it("includes RRULE for weekly recurrence", () => {
    const ics = generateIcs({
      ...event,
      recurrence: { freq: "weekly", interval: 1, byDay: "TU" },
    });
    expect(ics).toContain("RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=TU");
  });

  it("includes RRULE for monthly recurrence", () => {
    const ics = generateIcs({
      ...event,
      recurrence: { freq: "monthly", interval: 2 },
    });
    expect(ics).toContain("RRULE:FREQ=MONTHLY;INTERVAL=2");
    expect(ics).not.toContain("BYDAY");
  });

  it("clamps a month-end monthly series to the last day of shorter months", () => {
    const ics = generateIcs({
      ...event,
      dateTime: new Date("2026-01-31T19:00:00Z"),
      recurrence: { freq: "monthly", interval: 1, anchorDay: 31 },
    });
    expect(ics).toContain("DTSTART:20260131T190000Z");
    expect(ics).toContain("RRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=28,29,30,31;BYSETPOS=-1");
  });

  it("clamps the 30th to February's last day without moving 31-day months", () => {
    const ics = generateIcs({
      ...event,
      recurrence: { freq: "monthly", interval: 2, anchorDay: 30 },
    });
    expect(ics).toContain("RRULE:FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=28,29,30;BYSETPOS=-1");
  });

  it("anchors a legacy monthly rule without anchorDay to DTSTART's day", () => {
    const ics = generateIcs({
      ...event,
      dateTime: new Date("2026-01-31T19:00:00Z"),
      recurrence: { freq: "monthly", interval: 1 },
    });
    expect(ics).toContain("RRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=28,29,30,31;BYSETPOS=-1");
  });

  it("leaves mid-month monthly series unaffected", () => {
    const ics = generateIcs({
      ...event,
      recurrence: { freq: "monthly", interval: 1, anchorDay: 15 },
    });
    expect(ics).toContain("RRULE:FREQ=MONTHLY;INTERVAL=1");
    expect(ics).not.toContain("BYMONTHDAY");
  });

  it("emits a TZID DTSTART for a zoned event", () => {
    const zoned = {
      ...event,
      timezone: "America/New_York",
      dateTime: new Date("2026-03-24T23:00:00Z"), // 19:00 EDT
    };
    const ics = generateIcs(zoned);
    expect(ics).toContain("DTSTART;TZID=America/New_York:20260324T190000");
    expect(ics).toContain("DTEND;TZID=America/New_York:20260324T203000");
    expect(ics).not.toContain("DTSTART:20260324T230000Z");
    // A second call for the same zone reuses the validation.
    expect(generateIcs(zoned)).toContain("DTSTART;TZID=America/New_York:20260324T190000");
  });

  it("anchors a legacy monthly rule to the event's local day, not the UTC day", () => {
    const ics = generateIcs({
      ...event,
      timezone: "Asia/Tokyo",
      dateTime: new Date("2026-01-30T22:00:00Z"), // 31 Jan, 07:00 JST
      recurrence: { freq: "monthly", interval: 1 },
    });
    expect(ics).toContain("DTSTART;TZID=Asia/Tokyo:20260131T070000");
    expect(ics).toContain("RRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=28,29,30,31;BYSETPOS=-1");
  });

  it("falls back to UTC output for an invalid timezone", () => {
    const invalid = { ...event, timezone: "Not/AZone" };
    const ics = generateIcs(invalid);
    expect(ics).toContain("DTSTART:20260324T190000Z");
    expect(ics).not.toContain("TZID=");
    // The rejected zone is remembered, so a second call still falls back.
    expect(generateIcs(invalid)).toContain("DTSTART:20260324T190000Z");
  });

  it("omits RRULE when no recurrence", () => {
    const ics = generateIcs(event);
    expect(ics).not.toContain("RRULE");
  });
});

describe("googleCalendarUrl", () => {
  const event = {
    id: "test-123",
    title: "Tuesday 5-a-side",
    location: "Riverside Astro",
    dateTime: new Date("2026-03-24T19:00:00Z"),
    url: "https://convocados.fly.dev/events/test-123",
  };

  it("returns a Google Calendar URL", () => {
    const url = googleCalendarUrl(event);
    expect(url).toContain("https://www.google.com/calendar/render");
    expect(url).toContain("text=Tuesday+5-a-side");
    expect(url).toContain("location=Riverside+Astro");
    expect(url).toContain("20260324T190000Z");
  });

  it("includes event link in details", () => {
    const url = googleCalendarUrl(event);
    expect(url).toContain("details=");
    expect(url).toContain("convocados.fly.dev");
  });

  it("includes recur param for recurring events", () => {
    const url = googleCalendarUrl({
      ...event,
      recurrence: { freq: "weekly", interval: 1, byDay: "TU" },
    });
    expect(url).toContain("recur=");
    expect(url).toContain("FREQ%3DWEEKLY");
    expect(url).toContain("BYDAY%3DTU");
  });

  it("omits recur param for non-recurring events", () => {
    const url = googleCalendarUrl(event);
    expect(url).not.toContain("recur=");
  });

  it("emits ctz and a floating local DTSTART for a zoned event", () => {
    const params = new URL(googleCalendarUrl({
      ...event,
      timezone: "America/New_York",
      dateTime: new Date("2026-03-24T23:00:00Z"), // 19:00 EDT
    })).searchParams;
    expect(params.get("ctz")).toBe("America/New_York");
    expect(params.get("dates")).toBe("20260324T190000/20260324T203000");
    expect(params.get("dates")).not.toContain("Z");
  });

  it("anchors a New York month-end series to the local civil day", () => {
    const params = new URL(googleCalendarUrl({
      ...event,
      timezone: "America/New_York",
      dateTime: new Date("2026-02-01T00:00:00Z"), // 31 Jan, 19:00 EST
      recurrence: { freq: "monthly", interval: 1, anchorDay: 31 },
    })).searchParams;
    expect(params.get("ctz")).toBe("America/New_York");
    expect(params.get("dates")).toBe("20260131T190000/20260131T203000");
    expect(params.get("recur")).toBe(
      "RRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=28,29,30,31;BYSETPOS=-1",
    );
  });

  it("anchors a Tokyo month-end series to the local civil day", () => {
    const params = new URL(googleCalendarUrl({
      ...event,
      timezone: "Asia/Tokyo",
      dateTime: new Date("2026-01-30T22:00:00Z"), // 31 Jan, 07:00 JST
      recurrence: { freq: "monthly", interval: 1 },
    })).searchParams;
    expect(params.get("ctz")).toBe("Asia/Tokyo");
    expect(params.get("dates")).toBe("20260131T070000/20260131T083000");
    expect(params.get("recur")).toBe(
      "RRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=28,29,30,31;BYSETPOS=-1",
    );
  });

  it("keeps a New York weekly game at the same local time across DST", () => {
    const weekly = { freq: "weekly", interval: 1, byDay: "TU" } as const;
    const summer = new URL(googleCalendarUrl({
      ...event, timezone: "America/New_York",
      dateTime: new Date("2026-07-14T23:00:00Z"), recurrence: weekly, // 19:00 EDT
    })).searchParams;
    const winter = new URL(googleCalendarUrl({
      ...event, timezone: "America/New_York",
      dateTime: new Date("2026-01-14T00:00:00Z"), recurrence: weekly, // 19:00 EST
    })).searchParams;
    expect(summer.get("ctz")).toBe("America/New_York");
    expect(winter.get("ctz")).toBe("America/New_York");
    expect(summer.get("dates")).toBe("20260714T190000/20260714T203000");
    expect(winter.get("dates")).toBe("20260113T190000/20260113T203000");
    expect(summer.get("recur")).toBe("RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=TU");
    expect(winter.get("recur")).toBe("RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=TU");
  });

  it("keeps UTC dates and no ctz for UTC, missing and invalid zones", () => {
    for (const timezone of [undefined, "UTC", "Not/AZone"]) {
      const params = new URL(googleCalendarUrl({ ...event, timezone })).searchParams;
      expect(params.get("dates")).toBe("20260324T190000Z/20260324T203000Z");
      expect(params.has("ctz")).toBe(false);
    }
  });
});
