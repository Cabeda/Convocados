import { formatDateInTz } from "~/lib/timezones";
import type { Locale } from "~/lib/i18n";

export interface EventShareDetails {
  title: string;
  dateTime: Date;
  timezone: string;
  location?: string | null;
  maxPlayers: number;
  playerCount: number;
  url: string;
}

export function buildEventShareText(
  details: EventShareDetails,
  locale: Locale,
  labels: { spotsLeft: (n: number) => string; full: string },
): string {
  const spotsLeft = details.maxPlayers - details.playerCount;
  const formattedDate = formatDateInTz(details.dateTime, locale, details.timezone, {
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
  });

  return [
    `⚽ ${details.title}`,
    `📅 ${formattedDate}`,
    details.location && `📍 ${details.location}`,
    spotsLeft > 0 ? `👥 ${labels.spotsLeft(spotsLeft)}` : `👥 ${labels.full}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export interface ResultShareInput {
  teamOneName: string;
  teamTwoName: string;
  scoreOne: number | null;
  scoreTwo: number | null;
  /** Season the game counted in; absent when it did not count. */
  seasonName?: string | null;
  /** RP this game paid the viewer (3/1/0); only shown with a score. */
  delta?: number | null;
  /** The viewer's shared Place in the Season after this game. */
  place?: number | null;
  /** Tier name after this game (e.g. "Gold"), from the caller's i18n table. */
  tierName?: string | null;
}

/** The result, plus what it paid the viewer — the text the recap's share tile sends. */
export function buildResultShareText(input: ResultShareInput): string {
  const { teamOneName, teamTwoName, scoreOne, scoreTwo } = input;
  const lines = [`${teamOneName} ${scoreOne ?? "–"}–${scoreTwo ?? "–"} ${teamTwoName}`];
  // A payout exists only once the score lands; a scoreless game must never
  // claim points it has not paid yet.
  if (scoreOne !== null && scoreTwo !== null && input.seasonName) {
    const parts: string[] = [];
    if (input.delta !== null && input.delta !== undefined) parts.push(input.delta > 0 ? `+${input.delta} RP` : `${input.delta} RP`);
    if (input.tierName) parts.push(input.tierName);
    if (input.place !== null && input.place !== undefined && input.place > 0) parts.push(`#${input.place}`);
    if (parts.length > 0) lines.push(`${input.seasonName}: ${parts.join(" · ")}`);
  }
  return lines.join("\n");
}

/** WhatsApp deep link carrying the text and the game URL. */
export function whatsAppShareUrl(text: string, url: string): string {
  return `https://wa.me/?text=${encodeURIComponent(`${text}\n${url}`)}`;
}

/**
 * The address people should pass on: the page itself, never its query. A link with `?inviteToken`
 * opens a password-locked game, so it must not travel in a share.
 */
export function shareableUrl(location: Pick<Location, "origin" | "pathname">): string {
  return `${location.origin}${location.pathname}`;
}

export type ShareOutcome = "shared" | "copied" | "dismissed";

/**
 * Open the native share sheet, falling back to the clipboard when the platform has no
 * Web Share API. "dismissed" means the person closed the sheet: nothing was shared or copied.
 * A clipboard refusal is thrown so the caller can say how to copy by hand.
 */
export async function shareEvent(payload: { title: string; text: string; url: string }): Promise<ShareOutcome> {
  if (typeof navigator !== "undefined" && navigator.share) {
    try {
      await navigator.share(payload);
      return "shared";
    } catch (e) {
      if ((e as { name?: string })?.name === "AbortError") return "dismissed";
      // The share sheet itself failed: fall through to the clipboard.
    }
  }

  await navigator.clipboard.writeText(payload.url);
  return "copied";
}
