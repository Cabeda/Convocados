/**
 * SEO utilities: Schema.org JSON-LD, Open Graph, and Twitter Card meta tags.
 */

interface EventJsonLdInput {
  id: string;
  title: string;
  location: string;
  dateTime: Date;
  sport: string;
  maxPlayers: number;
  playerCount: number;
  url: string;
}

/**
 * JSON.stringify does not escape `</script>`. Emitted raw into a
 * `<script type="application/ld+json">` block it closes the tag, and the rest
 * of a user-supplied title becomes markup. Escape the HTML-significant
 * characters as JSON unicode escapes: JSON.parse decodes them back, while the
 * HTML parser never sees a closing tag.
 */
function stringifyForScript(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<>&]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** Generate Schema.org SportsEvent JSON-LD string */
export function generateEventJsonLd(event: EventJsonLdInput): string {
  return stringifyForScript({
    "@context": "https://schema.org",
    "@type": "SportsEvent",
    name: event.title,
    startDate: event.dateTime.toISOString(),
    endDate: new Date(event.dateTime.getTime() + 90 * 60 * 1000).toISOString(),
    location: {
      "@type": "Place",
      name: event.location || "TBD",
    },
    url: event.url,
    eventStatus: "https://schema.org/EventScheduled",
    eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    maximumAttendeeCapacity: event.maxPlayers,
    remainingAttendeeCapacity: Math.max(0, event.maxPlayers - event.playerCount),
    organizer: {
      "@type": "Organization",
      name: "Convocados",
      url: "https://convocados.cabeda.dev",
    },
  });
}

interface EventHeadInput extends EventJsonLdInput {
  /** bcrypt hash when the event is password-locked; null/undefined otherwise. */
  accessPassword?: string | null;
}

interface EventHead {
  /**
   * JSON-LD for link-accessible events. Withheld when the event is
   * password-locked so capacity/location never leak in the page head.
   */
  jsonLd: string | null;
  /**
   * `<link rel="alternate" type="application/json">` target. The event page is
   * a JS-only shell, so agents must be pointed at the JSON representation of
   * the same resource (see ADR 0034).
   */
  alternateJson: string;
}

/** Head metadata decisions for an event page (JSON-LD + JSON alternate link). */
export function generateEventHead(event: EventHeadInput): EventHead {
  return {
    jsonLd: event.accessPassword ? null : generateEventJsonLd(event),
    alternateJson: `/api/events/${event.id}`,
  };
}

interface EventDescriptionInput {
  location: string;
  playerCount: number;
  maxPlayers: number;
  /** True when the event is password-locked; location and headcount are then withheld. */
  locked: boolean;
}

/** The one description a locked Event may expose in its page head. */
export const LOCKED_EVENT_DESCRIPTION = "Password required to view this event.";

/**
 * Page meta description for an Event. A password-locked Event withholds its
 * location and headcount, matching the JSON API, JSON-LD and SSR summary, so a
 * shared link cannot leak what the owner deliberately locked.
 */
export function buildEventDescription(event: EventDescriptionInput): string {
  if (event.locked) return LOCKED_EVENT_DESCRIPTION;

  const spotsLeft = Math.max(0, event.maxPlayers - event.playerCount);
  return `${event.location || "Game"} · ${event.playerCount}/${event.maxPlayers} players · ${spotsLeft} spot(s) left`;
}

interface MetaTagInput {
  title: string;
  description: string;
  url: string;
  /** Event id, when known: enables the per-event og:image preview card. */
  id?: string;
  dateTime?: Date;
  location?: string;
  playerCount?: number;
  maxPlayers?: number;
}

interface MetaTag {
  property: string;
  content: string;
}

/** Generate Open Graph + Twitter Card meta tags */
export function generateEventMetaTags(event: MetaTagInput): MetaTag[] {
  // The preview image is what a WhatsApp paste shows before anyone taps: with
  // an id it is the per-event card (/api/og/events/[id]); without one there is
  // no card to point at, so omit og:image rather than guess.
  const image = event.id ? `${new URL(event.url).origin}/api/og/events/${event.id}` : null;
  return [
    { property: "og:title", content: event.title },
    { property: "og:description", content: event.description },
    { property: "og:url", content: event.url },
    { property: "og:type", content: "website" },
    { property: "og:site_name", content: "Convocados" },
    ...(image ? [{ property: "og:image", content: image }, { property: "og:image:alt", content: event.title }] : []),
    { property: "twitter:card", content: image ? "summary_large_image" : "summary" },
    { property: "twitter:title", content: event.title },
    { property: "twitter:description", content: event.description },
    ...(image ? [{ property: "twitter:image", content: image }] : []),
  ];
}
