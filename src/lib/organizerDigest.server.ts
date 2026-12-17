/**
 * ADR 0018 — Organizer daily digest.
 *
 * For owners/admins with digestMode=true, sends a single daily summary
 * instead of individual Tier 2 notifications. Critical events still break through.
 *
 * ponytail: runs once per cron cycle (5-minute maintenance tick). Checks if the
 * current time matches the user's digestTime and claims the window with
 * digestLastSentAt before sending, so at most one digest goes out per window.
 * Rows with a saved zone use [target, target+30min) in that zone and wrap
 * midnight; legacy rows keep the old server-local ±30min reading.
 * Upgrade path: per-event digest vs global.
 */
import { prisma } from "./db.server";
import { getRosterCapacity } from "./roster.server";
import { sendPushToUser } from "./push.server";
import { createT, type Locale, type TranslationKey } from "./i18n";
import { createLogger } from "./logger.server";

const log = createLogger("organizer-digest");

export interface DigestResult {
  sent: string[];
}

export interface DigestWindow {
  /** True when the current wall-clock minute is in [target, target + 30). */
  inWindow: boolean;
  /** Instant the window opened — the once-a-day claim boundary. */
  opensAt: Date;
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const zonedFormatters = new Map<string, Intl.DateTimeFormat>();

/** The browser's IANA zone is the only zone database the runtime carries. */
function zonedParts(at: Date, timeZone: string): ZonedParts | null {
  try {
    let formatter = zonedFormatters.get(timeZone);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
      });
      zonedFormatters.set(timeZone, formatter);
    }
    const parts = formatter.formatToParts(at);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
    // `hour` can read "24" at midnight in some ICU builds.
    return {
      year: get("year"), month: get("month"), day: get("day"),
      hour: get("hour") % 24, minute: get("minute"), second: get("second"),
    };
  } catch {
    // A hand-edited row must not take down the whole cron tick.
    return null;
  }
}

function asUtcMillis(p: ZonedParts): number {
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/**
 * UTC instant of a wall-clock time on a local date. On a fall-back the same
 * wall clock occurs twice; verification keeps both instants and we return the
 * first (earliest), so the claim boundary does not move when the hour repeats.
 * A time inside a spring-forward gap matches nothing and returns null.
 */
function wallTimeToUtc(target: ZonedParts, timeZone: string): Date | null {
  const wallAsUtc = asUtcMillis({ ...target, second: 0 });
  const matches = new Set<number>();
  // Zone offsets span roughly -12h..+14h; probing across that range also finds
  // the two offsets on either side of a transition near the chosen time.
  for (let h = -12; h <= 14; h++) {
    const probe = new Date(wallAsUtc + h * 3_600_000);
    const seen = zonedParts(probe, timeZone);
    if (!seen) return null;
    const candidate = wallAsUtc - (asUtcMillis(seen) - probe.getTime());
    const check = zonedParts(new Date(candidate), timeZone);
    if (check && asUtcMillis(check) === wallAsUtc) matches.add(candidate);
  }
  if (matches.size === 0) return null;
  return new Date(Math.min(...matches));
}

/**
 * Resolve a digest time against an instant. A saved zone is interpreted in that
 * zone, with a window opening at the chosen time and wrapping midnight; a
 * legacy row keeps the old server-local ±30min window and start-of-day claim.
 */
export function digestWindow(now: Date, digestTime: string, timeZone?: string | null): DigestWindow {
  const [hh, mm] = (digestTime || "09:00").split(":").map(Number);
  const targetMin = (hh || 0) * 60 + (mm || 0);
  // Anchor the opening to the minute boundary so ticks at different seconds in
  // the same minute agree on the claim boundary.
  const minuteStart = new Date(Math.floor(now.getTime() / 60_000) * 60_000);

  if (timeZone) {
    const zoned = zonedParts(now, timeZone);
    if (zoned) {
      const currentMin = zoned.hour * 60 + zoned.minute;
      const elapsed = (((currentMin - targetMin) % 1440) + 1440) % 1440;
      // The window opened at the chosen wall clock on the local date whose
      // clock is past it: today, or yesterday when it wrapped past midnight.
      const openingMs = Date.UTC(zoned.year, zoned.month - 1, zoned.day);
      const openingDay = new Date(openingMs - (currentMin < targetMin ? 86_400_000 : 0));
      const anchored = wallTimeToUtc({
        year: openingDay.getUTCFullYear(), month: openingDay.getUTCMonth() + 1,
        day: openingDay.getUTCDate(), hour: hh || 0, minute: mm || 0, second: 0,
      }, timeZone);
      return {
        inWindow: elapsed < 30,
        // A spring-forward gap has no such instant; keep the minute-anchored
        // reading so a corrupt or transitioning zone cannot throw the tick.
        opensAt: anchored ?? new Date(minuteStart.getTime() - elapsed * 60_000),
      };
    }
  }

  const currentMin = now.getHours() * 60 + now.getMinutes();
  const diff = Math.abs(currentMin - targetMin);
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  return { inWindow: !(diff > 30 && diff < (24 * 60 - 30)), opensAt: startOfDay };
}

/**
 * Process organizer digests. Called from the cron.
 * Finds owners/admins with digestMode=true whose digestTime window is open now.
 */
export async function processOrganizerDigests(): Promise<DigestResult> {
  const now = new Date();
  const result: DigestResult = { sent: [] };

  const digestUsers = await prisma.notificationPreferences.findMany({
    // A stale digestMode row set while push was off must not bring the summary
    // back: the global mute wins over the digest switch.
    where: { digestMode: true, pushEnabled: true },
    select: { userId: true, digestTime: true, digestTimezone: true },
  });

  for (const du of digestUsers) {
    const window = digestWindow(now, du.digestTime || "09:00", du.digestTimezone);
    if (!window.inWindow) continue;

    // Find events this user owns or admins
    const ownedEvents = await prisma.event.findMany({
      where: {
        ownerId: du.userId,
        archivedAt: null,
        dateTime: { gt: now }, // only upcoming
      },
      select: { id: true, title: true, maxPlayers: true, dateTime: true, currentGameId: true },
    });

    const adminEvents = await prisma.eventAdmin.findMany({
      where: { userId: du.userId },
      include: {
        event: {
          select: { id: true, title: true, maxPlayers: true, dateTime: true, currentGameId: true, archivedAt: true },
        },
      },
    });
    const adminUpcoming = adminEvents
      .filter((a) => !a.event.archivedAt && a.event.dateTime > now)
      .map((a) => a.event);

    const allEvents = [...ownedEvents, ...adminUpcoming];
    // Dedup by id
    const seen = new Set<string>();
    const events = allEvents.filter((e) => { if (seen.has(e.id)) return false; seen.add(e.id); return true; });

    if (events.length === 0) continue;

    // Build the facts once, then render the copy per device language below:
    // the summary is the switch's only output, and it must not arrive in
    // English on a Portuguese phone.
    const rows: Array<{ title: string; have: number; max: number; open: number; pending: number; toConfirm: number }> = [];
    for (const event of events) {
      const playerCount = (await getRosterCapacity(event.id, event.maxPlayers, event.currentGameId)).totalCount;
      const spotsLeft = Math.max(0, event.maxPlayers - playerCount);

      // Pending payments — ADR 0016: the current Game's GamePayment roll
      // replaces the legacy EventCost/PlayerPayment counts.
      let pendingPayments = 0;
      let sentPayments = 0;
      if (event.currentGameId) {
        pendingPayments = await prisma.gamePayment.count({
          where: {
            gameId: event.currentGameId,
            status: "pending",
            archivedAt: null,
            // A cancelled game never incurs a payment obligation (ADR 0009).
            game: { status: { not: "cancelled" } },
          },
        });
        sentPayments = await prisma.gamePayment.count({
          where: {
            gameId: event.currentGameId,
            status: "sent",
            archivedAt: null,
            game: { status: { not: "cancelled" } },
          },
        });
      }

      rows.push({
        title: event.title,
        have: playerCount,
        max: event.maxPlayers,
        open: spotsLeft,
        pending: pendingPayments,
        toConfirm: sentPayments,
      });
    }

    const localize = (locale: Locale) => {
      const t = createT(locale);
      const count = (n: number, one: TranslationKey, many: TranslationKey) => t(n === 1 ? one : many, { n: String(n) });
      const lines = rows.map((r) => {
        let line = `${r.title}: ${r.have}/${r.max}`;
        if (r.open > 0) line += ` (${count(r.open, "digestPushOpenOne", "digestPushOpenMany")})`;
        if (r.pending > 0) line += ` · ${count(r.pending, "digestPushPendingOne", "digestPushPendingMany")}`;
        if (r.toConfirm > 0) line += ` · ${count(r.toConfirm, "digestPushToConfirmOne", "digestPushToConfirmMany")}`;
        return line;
      });
      return {
        title: t(rows.length === 1 ? "digestPushTitleOne" : "digestPushTitleMany", { n: String(rows.length) }),
        body: lines.join("\n"),
      };
    };
    const english = localize("en");

    // Claim this window with a compare-and-swap: the first tick inside it wins.
    // The boundary is the window's opening instant, so a 23:50 summary is not
    // sent again by the same window's 00:10 tick after midnight.
    const claimed = await prisma.notificationPreferences.updateMany({
      where: {
        userId: du.userId,
        OR: [{ digestLastSentAt: null }, { digestLastSentAt: { lt: window.opensAt } }],
      },
      data: { digestLastSentAt: now },
    });
    if (claimed.count === 0) continue;

    try {
      await sendPushToUser(du.userId, english.title, english.body, "/dashboard", undefined, undefined, localize);
      result.sent.push(du.userId);
    } catch (err) {
      // Release the claim so the next tick in the window can retry rather than
      // losing the day's only summary to a transient push failure.
      await prisma.notificationPreferences
        .updateMany({ where: { userId: du.userId, digestLastSentAt: { gte: window.opensAt } }, data: { digestLastSentAt: null } })
        .catch(() => {});
      log.error({ userId: du.userId, err }, "Failed to send organizer digest");
    }
  }

  return result;
}
