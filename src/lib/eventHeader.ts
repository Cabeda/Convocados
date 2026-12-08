import type { createT, Locale } from "./i18n";
import type { RecurrenceRule } from "./recurrence";
import { COMMON_TIMEZONES, dateFormatTag } from "./timezones";

/**
 * What the ⋮ sheet on the event page offers, as data: one list per group, in
 * reading order. Pure so every visibility rule is a unit test, not a click-through.
 */
export type MenuItemId =
  | "ics" | "gcal" | "cancel"
  | "history" | "seasons" | "attendance" | "log" | "ratings" | "payments" | "watch"
  | "notifications" | "lineup" | "settings" | "transfer" | "follow" | "edit";

export type MenuGroupId = "game" | "back" | "you" | "manage";

export interface MenuGroup { id: MenuGroupId; items: MenuItemId[] }

export interface MenuInput {
  /** Owner or event admin. */
  canEdit: boolean;
  /** The event's owner, who alone may hand it over. An admin cannot. */
  isOwner: boolean;
  isOwnerless: boolean;
  isAuthenticated: boolean;
  /** Skill ratings are enabled for this event. */
  ratingsOn: boolean;
  /** The game has not ended yet, so a calendar entry still makes sense. */
  calendarOpen: boolean;
  /** The game is over or repeats, so there is attendance to look at. */
  showAttendance: boolean;
  /** Phone with teams drawn: the watch scorer can start. */
  canWatch: boolean;
  isCancelled: boolean;
  /** The lineup can still be managed: false once the game has ended, when corrections move to the history editor. */
  lineupOpen?: boolean;
  /** Follow is offered (not on a cancelled game). It is in the sheet as well as the title row, so a phone user finds it twice. */
  canFollow?: boolean;
  /**
   * The payments page would show something to this viewer. A signed-out viewer of an owned game, or a
   * stranger, gets only "sign in" or "players only" there, so the row is left out rather than leading nowhere.
   */
  paymentsReachable: boolean;
}

export function menuGroups(i: MenuInput): MenuGroup[] {
  const game: MenuItemId[] = [
    ...(i.calendarOpen ? (["ics", "gcal"] as const) : []),
  ];
  const back: MenuItemId[] = [
    "history", "seasons",
    ...(i.showAttendance ? (["attendance"] as const) : []),
    "log",
    ...(i.canEdit && !i.isOwnerless && i.ratingsOn ? (["ratings"] as const) : []),
    ...(i.paymentsReachable ? (["payments"] as const) : []),
    ...(i.canWatch ? (["watch"] as const) : []),
  ];
  const you: MenuItemId[] = [...(i.canFollow ? (["follow"] as const) : []), ...(i.isAuthenticated ? (["notifications"] as const) : [])];
  // Cancel game is the destructive row: last, away from the calendar rows it used to sit beside.
  const manage: MenuItemId[] = i.canEdit
    ? [
      "edit", ...(i.lineupOpen === false ? [] : (["lineup"] as const)), "settings",
      ...(i.isOwner ? (["transfer"] as const) : []), ...(i.isCancelled ? [] : (["cancel"] as const)),
    ]
    : [];
  const groups: MenuGroup[] = [
    { id: "game", items: game }, { id: "back", items: back },
    { id: "you", items: you }, { id: "manage", items: manage },
  ];
  return groups.filter((g) => g.items.length > 0);
}

/** Who may ask the server for the price: the same people it will answer (see `canReadEventFinances`). */
export function canViewPrice(i: { canEdit: boolean; isParticipant: boolean; isOwnerless: boolean; isPublic: boolean }): boolean {
  return i.canEdit || i.isParticipant || (i.isOwnerless && !i.isPublic);
}

/**
 * What a repeating game is called in the header's pill: "Weekly", "Every 2 weeks", "Every day"…
 * A one-off has no pill, so it returns null. The when of the next game is the next-game block's job, not the header's.
 */
export function repeatLabel(rule: RecurrenceRule | null, t: ReturnType<typeof createT>): string | null {
  if (!rule) return null;
  const { freq, interval } = rule;
  if (freq === "weekly") return interval === 1 ? t("headerWeekly") : t("everyNWeeks", { n: interval });
  if (freq === "daily") return interval === 1 ? t("everyDay") : t("everyNDays", { n: interval });
  if (freq === "yearly") return interval === 1 ? t("everyYear") : t("everyNYears", { n: interval });
  return interval === 1 ? t("everyMonth") : t("everyNMonths", { n: interval });
}

/** Sentence case in the viewer's language: Intl gives "monday" or "segunda-feira" in some locales. */
export const sentenceCase = (s: string, locale: Locale) => s.charAt(0).toLocaleUpperCase(dateFormatTag(locale)) + s.slice(1);

/**
 * The venue and the address of a free-text location: "Campo da Luz, Lisboa" is "Campo da Luz" with "Lisboa" under it,
 * and a link is its host. The first comma-separated part is the name people know the place by.
 */
export interface VenueParts { venue: string; address: string | null }

export function venueParts(location: string): VenueParts {
  const text = location.trim();
  if (/^https?:\/\//i.test(text)) {
    try { return { venue: new URL(text).hostname.replace(/^www\./, ""), address: null }; } catch { /* not a URL after all: say it as written */ }
  }
  const comma = text.indexOf(",");
  if (comma <= 0) return { venue: text, address: null };
  const rest = text.slice(comma + 1).trim();
  return { venue: text.slice(0, comma).trim(), address: rest || null };
}

/** The link a place opens: the address itself when it is one, else a map search for it. */
export const mapsHref = (location: string) =>
  /^https?:\/\//i.test(location) ? location : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}`;

/**
 * The viewer is in another time zone than the game: the name of the game's, so "16:43" is not misread.
 * Null when they match (or the game has no zone of its own), which is nearly always.
 */
export function foreignTimezoneLabel(eventTimezone: string | null | undefined, viewerTimezone: string): string | null {
  if (!eventTimezone || eventTimezone === "UTC" || eventTimezone === viewerTimezone) return null;
  return COMMON_TIMEZONES.find((tz) => tz.value === eventTimezone)?.label ?? eventTimezone;
}
