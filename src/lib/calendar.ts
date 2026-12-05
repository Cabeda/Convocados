/**
 * Generate .ics (iCalendar) content for an event.
 * RFC 5545 compliant.
 */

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
}

function formatIcsDate(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function escapeIcs(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
}

function buildRrule(r: RecurrenceInfo, start: Date): string {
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
  // A legacy rule with no anchorDay falls back to DTSTART's day, matching
  // nextOccurrence (#1788).
  if (r.freq === "monthly") {
    const rawAnchor = typeof r.anchorDay === "number" && Number.isFinite(r.anchorDay)
      ? r.anchorDay
      : start.getUTCDate();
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
  const start = formatIcsDate(event.dateTime);
  // Default duration: 1.5 hours
  const end = formatIcsDate(new Date(event.dateTime.getTime() + 90 * 60 * 1000));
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
    `DTSTART:${start}`,
    `DTEND:${end}`,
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
    lines.push(`RRULE:${buildRrule(event.recurrence, event.dateTime)}`);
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

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Convocados//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcs(feedName)}`,
    `X-WR-TIMEZONE:UTC`,
  ];

  for (const event of events) {
    const start = formatIcsDate(event.dateTime);
    const end = formatIcsDate(new Date(event.dateTime.getTime() + 90 * 60 * 1000));

    lines.push(
      "BEGIN:VEVENT",
      `UID:${event.id}@convocados`,
      `DTSTAMP:${now}`,
      `DTSTART:${start}`,
      `DTEND:${end}`,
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
      lines.push(`RRULE:${buildRrule(event.recurrence, event.dateTime)}`);
    }

    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");

  return lines.join("\r\n") + "\r\n";
}

/**
 * Build a Google Calendar "Add Event" URL.
 */
export function googleCalendarUrl(event: CalendarEvent): string {
  const start = formatIcsDate(event.dateTime);
  const end = formatIcsDate(new Date(event.dateTime.getTime() + 90 * 60 * 1000));

  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: event.title,
    dates: `${start}/${end}`,
  });

  if (event.location) params.set("location", event.location);
  if (event.url) params.set("details", `Join: ${event.url}`);
  if (event.recurrence) params.set("recur", `RRULE:${buildRrule(event.recurrence, event.dateTime)}`);

  return `https://www.google.com/calendar/render?${params.toString()}`;
}
