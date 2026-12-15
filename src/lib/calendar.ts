/**
 * Generate .ics (iCalendar) content for an event.
 * Zoned events carry an IANA TZID and UTC events a trailing Z, so recurrence
 * fields expand on the same calendar as the event's anchor.
 */

import { anchorDayOf } from "./recurrence";

interface RecurrenceInfo {
  freq: "daily" | "weekly" | "monthly" | "yearly";
  interval: number;
  byDay?: string; // "MO" | "TU" | "MO,WE,FR" etc.
  /** Day-of-month a monthly series is anchored to (1-31), matching
   *  RecurrenceRule.anchorDay. A 31 anchors the series to month-end and clamps
   *  to Feb 28 instead of letting RFC 5545 skip the month. */
  anchorDay?: number;
}

interface CalendarEvent {
  id: string;
  title: string;
  location: string;
  dateTime: Date;
  description?: string;
  url?: string;
  recurrence?: RecurrenceInfo | null;
  /** IANA timezone the event is scheduled in. When it is not UTC the VEVENT is
   *  emitted with a TZID, so recurrence fields such as BYMONTHDAY are expanded
   *  on the event's civil calendar rather than on UTC. Without this, a local
   *  month-end anchor and the UTC DTSTART disagree and the clamped month-end
   *  lands on the wrong local day. */
  timezone?: string;
}

const validTimezoneCache = new Map<string, boolean>();

/** Return the timezone to write as TZID, or null for UTC / invalid values. */
function zonedTimezone(timezone?: string): string | null {
  if (!timezone || timezone === "UTC") return null;
  const cached = validTimezoneCache.get(timezone);
  if (cached !== undefined) return cached ? timezone : null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    validTimezoneCache.set(timezone, true);
    return timezone;
  } catch {
    validTimezoneCache.set(timezone, false);
    return null;
  }
}

function formatIcsDate(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** The wall-clock time in [timeZone], formatted as iCalendar date-time. */
function formatIcsLocalDate(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}${get("month")}${get("day")}T${hour}${get("minute")}${get("second")}`;
}

function icsDateTime(property: string, date: Date, timeZone: string | null): string {
  return timeZone
    ? `${property};TZID=${timeZone}:${formatIcsLocalDate(date, timeZone)}`
    : `${property}:${formatIcsDate(date)}`;
}

function escapeIcs(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
}

function buildRrule(r: RecurrenceInfo, start: Date, timezone?: string): string {
  const parts = [`FREQ=${r.freq.toUpperCase()}`, `INTERVAL=${r.interval}`];
  if (r.freq === "weekly" && r.byDay) {
    parts.push(`BYDAY=${r.byDay}`);
  }
  // RFC 5545 skips a BYMONTHDAY that a short month does not have, so an
  // unclamped monthly series anchored to the 31st would omit February (the
  // series' own arithmetic clamps to Feb 28, #1788). Listing the candidate
  // days and taking the last one (BYSETPOS=-1) yields min(anchorDay,
  // daysInMonth) for every month: the 31st stays month-end, the 30th stays the
  // 30th in 31-day months and clamps in February, and days 1-28 need no clamp.
  // The anchor must be the event's civil day because the enclosing VEVENT is
  // emitted with a TZID; a UTC anchor would clamp on the wrong calendar.
  if (r.freq === "monthly") {
    const rawAnchor = typeof r.anchorDay === "number" && Number.isFinite(r.anchorDay)
      ? r.anchorDay
      : anchorDayOf(start, timezone);
    const anchorDay = Math.min(31, Math.max(1, Math.floor(rawAnchor)));
    if (anchorDay >= 29) {
      const candidateDays = Array.from(
        { length: anchorDay - 27 },
        (_, i) => 28 + i,
      );
      parts.push(`BYMONTHDAY=${candidateDays.join(",")}`, "BYSETPOS=-1");
    }
  }
  return parts.join(";");
}

export function generateIcs(event: CalendarEvent): string {
  const timezone = zonedTimezone(event.timezone);
  const now = formatIcsDate(new Date());

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Convocados//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${event.id}@convocados`,
    `DTSTAMP:${now}`,
    icsDateTime("DTSTART", event.dateTime, timezone),
    icsDateTime("DTEND", new Date(event.dateTime.getTime() + 90 * 60 * 1000), timezone),
    `SUMMARY:${escapeIcs(event.title)}`,
  ];

  if (event.location) {
    lines.push(`LOCATION:${escapeIcs(event.location)}`);
  }
  if (event.description) {
    lines.push(`DESCRIPTION:${escapeIcs(event.description)}`);
  }
  if (event.url) {
    lines.push(`URL:${event.url}`);
  }
  if (event.recurrence) {
    lines.push(`RRULE:${buildRrule(event.recurrence, event.dateTime, timezone ?? undefined)}`);
  }

  lines.push("END:VEVENT", "END:VCALENDAR");

  return lines.join("\r\n") + "\r\n";
}

/**
 * Generate a multi-event .ics feed (VCALENDAR with multiple VEVENTs).
 * Suitable for calendar subscription feeds.
 */
export function generateIcsFeed(
  events: CalendarEvent[],
  feedName: string,
): string {
  const now = formatIcsDate(new Date());
  const zonedTimezones = new Set<string>();
  for (const event of events) {
    const timezone = zonedTimezone(event.timezone);
    if (timezone) zonedTimezones.add(timezone);
  }
  const feedTimezone = zonedTimezones.size === 1 ? [...zonedTimezones][0] : "UTC";

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Convocados//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcs(feedName)}`,
    `X-WR-TIMEZONE:${feedTimezone}`,
  ];

  for (const event of events) {
    const timezone = zonedTimezone(event.timezone);

    lines.push(
      "BEGIN:VEVENT",
      `UID:${event.id}@convocados`,
      `DTSTAMP:${now}`,
      icsDateTime("DTSTART", event.dateTime, timezone),
      icsDateTime("DTEND", new Date(event.dateTime.getTime() + 90 * 60 * 1000), timezone),
      `SUMMARY:${escapeIcs(event.title)}`,
    );

    if (event.location) {
      lines.push(`LOCATION:${escapeIcs(event.location)}`);
    }
    if (event.description) {
      lines.push(`DESCRIPTION:${escapeIcs(event.description)}`);
    }
    if (event.url) {
      lines.push(`URL:${event.url}`);
    }
    if (event.recurrence) {
      lines.push(`RRULE:${buildRrule(event.recurrence, event.dateTime, timezone ?? undefined)}`);
    }

    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");

  return lines.join("\r\n") + "\r\n";
}

/**
 * Build a Google Calendar "Add Event" URL. A zoned event carries floating
 * local dates with ctz — the Google analogue of an ICS TZID — so the RRULE
 * expands on the event's civil calendar (month-end clamp, DST wall time);
 * UTC, missing and invalid zones keep UTC dates and no ctz.
 */
export function googleCalendarUrl(event: CalendarEvent): string {
  const timezone = zonedTimezone(event.timezone);
  const endDate = new Date(event.dateTime.getTime() + 90 * 60 * 1000);
  const start = timezone ? formatIcsLocalDate(event.dateTime, timezone) : formatIcsDate(event.dateTime);
  const end = timezone ? formatIcsLocalDate(endDate, timezone) : formatIcsDate(endDate);

  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: event.title,
    dates: `${start}/${end}`,
  });

  if (timezone) params.set("ctz", timezone);
  if (event.location) params.set("location", event.location);
  if (event.url) params.set("details", `Join: ${event.url}`);
  if (event.recurrence) params.set("recur", `RRULE:${buildRrule(event.recurrence, event.dateTime, timezone ?? undefined)}`);

  return `https://www.google.com/calendar/render?${params.toString()}`;
}
