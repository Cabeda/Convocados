import { describe, it, expect } from "vitest";
import { generateIcsFeed } from "../lib/calendar";
import { nextOccurrence, type RecurrenceRule } from "../lib/recurrence";
import { fromDateTimeLocalValue } from "../lib/timezones";

/**
 * Expand a TZID-anchored monthly clamp rule the way a calendar client does:
 * select the last present BYMONTHDAY in each local month, starting from the
 * DTSTART month. Returns local YYYY-MM-DD dates.
 */
function expandMonthlyLocalDays(ics: string, monthOffsets: number[]): string[] {
  const dtstart = ics.match(/DTSTART;TZID=[^:]+:(\d{4})(\d{2})(\d{2})T\d{6}/);
  const rrule = ics.match(/BYMONTHDAY=([\d,]+);BYSETPOS=(-?\d+)/);
  expect(dtstart).not.toBeNull();
  expect(rrule).not.toBeNull();
  const startYear = Number(dtstart![1]);
  const startMonth = Number(dtstart![2]); // 1-based
  const candidateDays = rrule![1].split(",").map(Number);
  const setPos = Number(rrule![2]);

  return monthOffsets.map((offset) => {
    const index = startMonth - 1 + offset;
    const year = startYear + Math.floor(index / 12);
    const month = ((index % 12) + 12) % 12; // 0-based
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const present = candidateDays.filter((day) => day <= daysInMonth);
    const day = present[present.length + setPos];
    return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  });
}

describe("generateIcsFeed", () => {
  const events = [
    {
      id: "evt-1",
      title: "Tuesday 5-a-side",
      location: "Riverside Astro, Pitch 2",
      dateTime: new Date("2026-03-24T19:00:00Z"),
      url: "https://convocados.fly.dev/events/evt-1",
      description: "Convocados game — Tuesday 5-a-side",
    },
    {
      id: "evt-2",
      title: "Thursday Futsal",
      location: "Sports Hall",
      dateTime: new Date("2026-03-26T20:00:00Z"),
      url: "https://convocados.fly.dev/events/evt-2",
      description: "Convocados game — Thursday Futsal",
    },
  ];

  it("produces valid iCalendar with multiple VEVENTs", () => {
    const ics = generateIcsFeed(events, "My Games");
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("END:VCALENDAR");
    // Two events
    const veventCount = (ics.match(/BEGIN:VEVENT/g) || []).length;
    expect(veventCount).toBe(2);
    expect(ics).toContain("UID:evt-1@convocados");
    expect(ics).toContain("UID:evt-2@convocados");
    expect(ics).toContain("SUMMARY:Tuesday 5-a-side");
    expect(ics).toContain("SUMMARY:Thursday Futsal");
  });

  it("includes feed name as X-WR-CALNAME", () => {
    const ics = generateIcsFeed(events, "My Games");
    expect(ics).toContain("X-WR-CALNAME:My Games");
  });

  it("handles empty event list", () => {
    const ics = generateIcsFeed([], "Empty Feed");
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("END:VCALENDAR");
    expect(ics).not.toContain("BEGIN:VEVENT");
  });

  it("includes RRULE for recurring events in feed", () => {
    const recurring = [
      {
        ...events[0],
        recurrence: { freq: "weekly" as const, interval: 1, byDay: "TU" },
      },
    ];
    const ics = generateIcsFeed(recurring, "Recurring");
    expect(ics).toContain("RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=TU");
  });

  it("emits the clamped February occurrence for a Jan-31 monthly series", () => {
    const monthEnd = [
      {
        id: "month-end",
        title: "Month-end game",
        location: "",
        dateTime: new Date("2026-01-31T19:00:00Z"),
        recurrence: { freq: "monthly" as const, interval: 1, anchorDay: 31 },
      },
    ];
    const ics = generateIcsFeed(monthEnd, "Month-end");
    expect(ics).toContain("DTSTART:20260131T190000Z");
    expect(ics).toContain("RRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=28,29,30,31;BYSETPOS=-1");

    // Expand the pinned RRULE the way Google/Apple Calendar do: BYMONTHDAY
    // lists the candidate days, BYSETPOS=-1 takes the last one present.
    const match = ics.match(/BYMONTHDAY=([\d,]+);BYSETPOS=(-?\d+)/);
    expect(match).not.toBeNull();
    const candidateDays = match![1].split(",").map(Number);
    const setPos = Number(match![2]);
    const lastOfMonth = (month: number) => new Date(Date.UTC(2026, month, 0)).getUTCDate();
    const select = (month: number) => {
      const present = candidateDays.filter((d) => d <= lastOfMonth(month));
      return present[present.length + setPos];
    };

    expect(select(2)).toBe(28); // February clamps to its last day
    expect(select(3)).toBe(31); // March returns to the series' anchor
  });

  it("keeps local month-end dates for a negative-offset timezone (America/New_York)", () => {
    // 31 Jan 2027, 19:00 EST is stored as 1 Feb 2027, 00:00 UTC. A UTC RRULE
    // with BYMONTHDAY would clamp on the wrong calendar and move February to
    // the 27th local; a TZID VEVENT clamps on the event's own calendar.
    const base = new Date("2027-02-01T00:00:00Z");
    const rule: RecurrenceRule = { freq: "monthly", interval: 1, anchorDay: 31 };
    const ics = generateIcsFeed(
      [{ id: "ny-month-end", title: "Month-end game", location: "", dateTime: base, timezone: "America/New_York", recurrence: rule }],
      "Month-end",
    );

    expect(ics).toContain("DTSTART;TZID=America/New_York:20270131T190000");
    expect(ics).toContain("RRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=28,29,30,31;BYSETPOS=-1");
    expect(expandMonthlyLocalDays(ics, [1, 2])).toEqual(["2027-02-28", "2027-03-31"]);

    // The local February occurrence is the instant the app schedules.
    const february = nextOccurrence(base, rule, base, "America/New_York");
    expect(february.toISOString()).toBe(fromDateTimeLocalValue("2027-02-28T19:00", "America/New_York"));
  });

  it("keeps local month-end dates for a positive-offset timezone (Asia/Tokyo)", () => {
    // 31 Jan 2027, 07:00 JST is stored as 30 Jan 2027, 22:00 UTC. The UTC day
    // is 30, so without a TZID the clamp would pick 28 Feb UTC = 1 Mar local.
    const base = new Date("2027-01-30T22:00:00Z");
    const rule: RecurrenceRule = { freq: "monthly", interval: 1, anchorDay: 31 };
    const ics = generateIcsFeed(
      [{ id: "tokyo-month-end", title: "Month-end game", location: "", dateTime: base, timezone: "Asia/Tokyo", recurrence: rule }],
      "Month-end",
    );

    expect(ics).toContain("DTSTART;TZID=Asia/Tokyo:20270131T070000");
    expect(ics).toContain("RRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=28,29,30,31;BYSETPOS=-1");
    expect(expandMonthlyLocalDays(ics, [1, 2])).toEqual(["2027-02-28", "2027-03-31"]);

    const february = nextOccurrence(base, rule, base, "Asia/Tokyo");
    expect(february.toISOString()).toBe(fromDateTimeLocalValue("2027-02-28T07:00", "Asia/Tokyo"));
  });

  it("localizes each VEVENT to its own timezone", () => {
    const mixed = [
      { ...events[0], timezone: "America/New_York" },
      { ...events[1], timezone: "Asia/Tokyo" },
    ];
    const ics = generateIcsFeed(mixed, "Mixed");
    expect(ics).toContain("DTSTART;TZID=America/New_York:20260324T150000");
    expect(ics).toContain("DTSTART;TZID=Asia/Tokyo:20260327T050000");
    // No single event timezone describes the whole feed.
    expect(ics).toContain("X-WR-TIMEZONE:UTC");
  });

  it("uses correct date format", () => {
    const ics = generateIcsFeed([events[0]], "Test");
    expect(ics).toContain("DTSTART:20260324T190000Z");
    expect(ics).toContain("DTEND:20260324T203000Z");
  });

  it("includes location and description", () => {
    const ics = generateIcsFeed([events[0]], "Test");
    expect(ics).toContain("LOCATION:Riverside Astro\\, Pitch 2");
    expect(ics).toContain("DESCRIPTION:Convocados game");
  });

  it("includes URL for each event", () => {
    const ics = generateIcsFeed(events, "Test");
    expect(ics).toContain("URL:https://convocados.fly.dev/events/evt-1");
    expect(ics).toContain("URL:https://convocados.fly.dev/events/evt-2");
  });

  it("omits optional fields when not provided", () => {
    const minimal = [{ id: "m-1", title: "Game", location: "", dateTime: new Date("2026-04-01T18:00:00Z") }];
    const ics = generateIcsFeed(minimal, "Minimal");
    expect(ics).not.toContain("LOCATION:");
    expect(ics).not.toContain("DESCRIPTION:");
    expect(ics).not.toContain("URL:");
    expect(ics).not.toContain("RRULE:");
  });
});
