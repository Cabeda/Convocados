import type { Locale } from "./i18n";

/**
 * Returns a curated list of IANA timezone identifiers with display labels.
 * Used in timezone pickers across the app.
 */
export const COMMON_TIMEZONES = [
  { value: "UTC", label: "UTC" },
  { value: "Europe/London", label: "London (GMT/BST)" },
  { value: "Europe/Lisbon", label: "Lisbon (WET/WEST)" },
  { value: "Europe/Madrid", label: "Madrid (CET/CEST)" },
  { value: "Europe/Paris", label: "Paris (CET/CEST)" },
  { value: "Europe/Berlin", label: "Berlin (CET/CEST)" },
  { value: "Europe/Rome", label: "Rome (CET/CEST)" },
  { value: "Europe/Amsterdam", label: "Amsterdam (CET/CEST)" },
  { value: "Europe/Brussels", label: "Brussels (CET/CEST)" },
  { value: "Europe/Warsaw", label: "Warsaw (CET/CEST)" },
  { value: "Europe/Stockholm", label: "Stockholm (CET/CEST)" },
  { value: "Europe/Helsinki", label: "Helsinki (EET/EEST)" },
  { value: "Europe/Athens", label: "Athens (EET/EEST)" },
  { value: "Europe/Bucharest", label: "Bucharest (EET/EEST)" },
  { value: "Europe/Istanbul", label: "Istanbul (TRT)" },
  { value: "Europe/Moscow", label: "Moscow (MSK)" },
  { value: "America/New_York", label: "New York (ET)" },
  { value: "America/Chicago", label: "Chicago (CT)" },
  { value: "America/Denver", label: "Denver (MT)" },
  { value: "America/Los_Angeles", label: "Los Angeles (PT)" },
  { value: "America/Sao_Paulo", label: "São Paulo (BRT)" },
  { value: "America/Argentina/Buenos_Aires", label: "Buenos Aires (ART)" },
  { value: "America/Mexico_City", label: "Mexico City (CST/CDT)" },
  { value: "America/Toronto", label: "Toronto (ET)" },
  { value: "America/Vancouver", label: "Vancouver (PT)" },
  { value: "Africa/Johannesburg", label: "Johannesburg (SAST)" },
  { value: "Africa/Lagos", label: "Lagos (WAT)" },
  { value: "Africa/Cairo", label: "Cairo (EET)" },
  { value: "Asia/Dubai", label: "Dubai (GST)" },
  { value: "Asia/Kolkata", label: "India (IST)" },
  { value: "Asia/Singapore", label: "Singapore (SGT)" },
  { value: "Asia/Tokyo", label: "Tokyo (JST)" },
  { value: "Asia/Shanghai", label: "Shanghai (CST)" },
  { value: "Asia/Seoul", label: "Seoul (KST)" },
  { value: "Australia/Sydney", label: "Sydney (AEST/AEDT)" },
  { value: "Australia/Melbourne", label: "Melbourne (AEST/AEDT)" },
  { value: "Pacific/Auckland", label: "Auckland (NZST/NZDT)" },
] as const;

export type TimezoneValue = (typeof COMMON_TIMEZONES)[number]["value"];

/** Detect the user's local IANA timezone, falling back to UTC */
export function detectTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/**
 * `Intl` needs a full BCP-47 tag; the app's `Locale` is a bare language code.
 * The mapping lives here so no caller has to invent one — when that lived at
 * the call site, ten surfaces collapsed every non-English locale to `en-GB`.
 */
const DATE_FORMAT_TAGS: Record<Locale, string> = {
  en: "en-GB",
  pt: "pt-PT",
  es: "es-ES",
  fr: "fr-FR",
  de: "de-DE",
  it: "it-IT",
};

/** The BCP-47 tag `Intl` formats this app locale in. */
export function dateFormatTag(locale: Locale): string {
  return DATE_FORMAT_TAGS[locale];
}

/**
 * Format a Date in a specific IANA timezone using toLocaleString.
 * Passes `timeZone` into the Intl options so the formatted output reflects
 * the event's timezone rather than the browser's local timezone.
 */
export function formatDateInTz(
  date: Date,
  locale: Locale,
  timezone: string,
  options: Intl.DateTimeFormatOptions = {},
): string {
  return date.toLocaleString(dateFormatTag(locale), { ...options, timeZone: timezone || "UTC" });
}

/**
 * Convert a UTC Date to a `datetime-local` input value (YYYY-MM-DDTHH:mm)
 * in the given IANA timezone.
 *
 * We use Intl.DateTimeFormat to extract the date/time parts in the target
 * timezone, then assemble them into the format expected by `<input type="datetime-local">`.
 */
export function toDateTimeLocalValue(date: Date, timezone: string): string {
  const tz = timezone || "UTC";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "00";

  // en-CA gives YYYY-MM-DD ordering; hour may be "24" at midnight in some engines
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")}T${hour}:${get("minute")}`;
}

/** Wall-clock fields of [date] in [tz], expressed as a pseudo-UTC timestamp. */
function civilMillisInTz(date: Date, tz: string): number {
  const [datePart, timePart] = toDateTimeLocalValue(date, tz).split("T");
  const [year, month, day] = datePart.split("-").map(Number);
  const [hour, minute] = timePart.split(":").map(Number);
  return Date.UTC(year, month - 1, day, hour, minute);
}

/**
 * Convert a `datetime-local` input value (YYYY-MM-DDTHH:mm) in a given IANA
 * timezone back to a UTC ISO string suitable for the API.
 *
 * Collects the UTC offsets the zone uses near the entered wall time, then
 * picks the earliest instant whose local clock reproduces the input. A
 * nonexistent spring-forward time has no such instant: interpreting it with
 * the smaller (pre-transition) offset normalizes it forward by the gap size,
 * preserving the entered minutes in every zone.
 */
export function fromDateTimeLocalValue(localValue: string, timezone: string): string {
  const tz = timezone || "UTC";

  const [datePart, timePart] = localValue.split("T");
  const [year, month, day] = datePart.split("-").map(Number);
  const [hour, minute] = timePart.split(":").map(Number);

  // Pseudo-UTC timestamp holding the entered wall-clock fields.
  const naiveUtc = Date.UTC(year, month - 1, day, hour, minute);

  // Estimate the instant using the offset at the naive UTC guess, then sample
  // offsets around it (±2h) so a nearby DST transition is captured on both
  // sides regardless of the sign of the zone's UTC offset.
  const HOUR = 3600000;
  const seed = civilMillisInTz(new Date(naiveUtc), tz) - naiveUtc;
  const estimated = naiveUtc - seed;
  const offsets = new Set<number>();
  for (const delta of [-2, -1, 0, 1, 2]) {
    const guess = estimated + delta * HOUR;
    offsets.add(civilMillisInTz(new Date(guess), tz) - guess);
  }

  const candidates = [...offsets]
    .map((offset) => new Date(naiveUtc - offset))
    .sort((a, b) => a.getTime() - b.getTime());

  // Valid local time: earliest instant rendering it (first occurrence of a
  // fall-back ambiguity). Verified by formatting so a transition on either
  // side of the naive guess cannot shift the instant by an hour.
  const exact = candidates.find((c) => toDateTimeLocalValue(c, tz) === localValue);
  if (exact) return exact.toISOString();

  // Spring-forward gap: normalize forward using the pre-transition offset.
  return new Date(naiveUtc - Math.min(...offsets)).toISOString();
}
