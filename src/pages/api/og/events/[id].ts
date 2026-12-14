import type { APIRoute } from "astro";
import { prisma } from "~/lib/db.server";
import { activeParticipantsWhere } from "~/lib/activeParticipants.server";

/**
 * The link-preview card for an event: what WhatsApp shows when the game link
 * is pasted. Deliberately text-only SVG (no image dependency); a
 * password-locked event gets the generic card so the preview leaks nothing
 * the lock exists to hide. Wording follows the scraper's Accept-Language
 * when it sends one (WhatsApp's crawler usually does not — English then).
 *
 * shortcut: SVG, not PNG — several scrapers only rasterize PNG/JPEG. Upgrade
 * to a rasterizer (satori/sharp) when the preview demonstrably does not render.
 */

type OgLocale = "en" | "pt" | "es" | "fr" | "de" | "it";
const STRINGS: Record<OgLocale, { tagline: string; spots: (n: number) => string; balanced: string; genericSub: string }> = {
  en: { tagline: "Organize your game in 30 seconds", spots: (n) => (n === 1 ? "1 spot left" : `${n} spots left`), balanced: "balanced teams", genericSub: "A game is waiting for you" },
  pt: { tagline: "Organiza o teu jogo em 30 segundos", spots: (n) => (n === 1 ? "1 lugar livre" : `${n} lugares livres`), balanced: "equipas equilibradas", genericSub: "Um jogo espera por ti" },
  es: { tagline: "Organiza tu partido en 30 segundos", spots: (n) => (n === 1 ? "1 plaza libre" : `${n} plazas libres`), balanced: "equipos equilibrados", genericSub: "Un partido te espera" },
  fr: { tagline: "Organise ton match en 30 secondes", spots: (n) => (n === 1 ? "1 place libre" : `${n} places libres`), balanced: "équipes équilibrées", genericSub: "Un match t'attend" },
  de: { tagline: "Organisiere dein Spiel in 30 Sekunden", spots: (n) => (n === 1 ? "1 Platz frei" : `${n} Plätze frei`), balanced: "ausgeglichene Teams", genericSub: "Ein Spiel wartet auf dich" },
  it: { tagline: "Organizza la tua partita in 30 secondi", spots: (n) => (n === 1 ? "1 posto libero" : `${n} posti liberi`), balanced: "squadre equilibrate", genericSub: "Una partita ti aspetta" },
};
const LOCALE_TAGS: Record<OgLocale, string> = { en: "en-GB", pt: "pt-PT", es: "es-ES", fr: "fr-FR", de: "de-DE", it: "it-IT" };

function pickLocale(request: Request): OgLocale {
  // Honour the client's stated order: walk the header's language ranges in
  // order and take the first we support — English only as the fallback, never
  // matched early just because it appears later as someone's fallback.
  const ranges = (request.headers.get("accept-language") ?? "")
    .split(",")
    .map((part) => part.split(";")[0].trim().toLowerCase().split("-")[0]);
  for (const range of ranges) {
    if (range in STRINGS) return range as OgLocale;
  }
  return "en";
}

const escapeXml = (s: string) =>
  s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c] ?? c);

/** Word-wrap into at most two lines, ellipsis on overflow — 1200px at 56px bold fits ~32 chars/line. */
function wrapTitle(title: string): string[] {
  const words = title.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const attempt = current ? `${current} ${word}` : word;
    if (attempt.length <= 32 || !current) {
      current = attempt.length > 32 ? `${attempt.slice(0, 31)}…` : attempt;
    } else if (lines.length === 0) {
      lines.push(current);
      current = word.length > 32 ? `${word.slice(0, 31)}…` : word;
    } else {
      break;
    }
    if (lines.length === 2) break;
  }
  if (current && lines.length < 2) lines.push(current);
  if (lines.length === 2 && words.join(" ").length > lines.join(" ").length + 1) {
    lines[1] = `${lines[1].replace(/…?$/, "")}…`;
  }
  return lines.length > 0 ? lines : ["Convocados"];
}

/** Truncate at a word boundary so the text never ends mid-word. */
function truncateWords(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, Math.max(0, max - 1));
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 8 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

function card(title: string, sub: string | null, tagline: string): string {
  const titleLines = wrapTitle(title).map((line, i) =>
    `<text x="80" y="${210 + i * 68}" font-family="Arial, sans-serif" font-size="56" font-weight="bold" fill="#ffffff">${escapeXml(line)}</text>`);
  const subY = 210 + titleLines.length * 68 + 16;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#14261c"/>
  <rect x="0" y="520" width="1200" height="110" fill="#0d1a13"/>
  ${titleLines.join("\n  ")}
  ${sub ? `<text x="80" y="${subY}" font-family="Arial, sans-serif" font-size="34" fill="#b9d6c5">${escapeXml(sub)}</text>` : ""}
  <text x="80" y="590" font-family="Arial, sans-serif" font-size="36" font-weight="bold" fill="#7fc7a4">Convocados</text>
  <text x="80" y="470" font-family="Arial, sans-serif" font-size="30" fill="#7fc7a4">${escapeXml(tagline)}</text>
</svg>`;
}

export const GET: APIRoute = async ({ params, request }) => {
  const words = STRINGS[pickLocale(request)];
  const id = params.id;
  let body: string;
  try {
    const event = id
      ? await prisma.event.findUnique({
          where: { id },
          select: { id: true, title: true, location: true, dateTime: true, timezone: true, maxPlayers: true, accessPassword: true, balanced: true, currentGameId: true },
        })
      : null;
    if (!event || event.accessPassword) {
      body = card("Convocados", words.genericSub, words.tagline);
    } else {
      // Spots left from the same roster the event page counts (ADR 0016 seam):
      // current-game active participants, legacy non-archived rows as fallback.
      const playerCount = event.currentGameId
        ? await prisma.gameParticipant.count({ where: activeParticipantsWhere(event.currentGameId) })
        : await prisma.player.count({ where: { eventId: event.id, archivedAt: null } });
      const spots = Math.max(0, event.maxPlayers - playerCount);
      const when = new Intl.DateTimeFormat(LOCALE_TAGS[pickLocale(request)], {
        weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: event.timezone || undefined,
      }).format(event.dateTime);
      // Budget by rendered width over the WHOLE line (~64 chars fits 1120px at
      // 34px): non-English when+suffix alone can reach ~64 chars, so the budget
      // must cover them too — the suffix (spots + balanced) is the conversion
      // line and always survives; the location truncates first, at a word edge.
      const suffix = [words.spots(spots), event.balanced ? words.balanced : null].filter(Boolean).join(" · ");
      const locationBudget = 64 - when.length - suffix.length - 6;
      const location = locationBudget >= 8 ? truncateWords(event.location, locationBudget) : "";
      const sub = [when, location, suffix].filter(Boolean).join(" · ");
      body = card(event.title, sub, words.tagline);
    }
  } catch {
    body = card("Convocados", words.genericSub, words.tagline);
  }
  return new Response(body, {
    headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=300" },
  });
};
