/**
 * ADR 0018 — Organizer daily digest.
 *
 * For owners/admins with digestMode=true, sends a single daily summary
 * instead of individual Tier 2 notifications. Critical events still break through.
 *
 * ponytail: runs once per cron cycle (5-minute maintenance tick). Checks if the
 * current time in the user's own zone has reached their digestTime and claims
 * the window with digestLastSentAt before sending, so at most one digest goes
 * out per window. Upgrade path: per-event digest vs global.
 */
import { prisma } from "./db.server";
import { getRosterCapacity } from "./roster.server";
import { sendPushToUser } from "./push.server";
import { createT, type Locale, type TranslationKey } from "./i18n";
import { createLogger } from "./logger.server";
import {
  detectTimezone,
  fromDateTimeLocalValue,
  isValidIanaTimezone,
  toDateTimeLocalValue,
  wallClockMinutesInTimezone,
} from "./timezones";

const log = createLogger("organizer-digest");

export interface DigestResult {
  sent: string[];
}

/**
 * How long after digestTime a tick may still claim the day. The window opens
 * AT the chosen wall-clock time — never before it — and stays open this long
 * so a skipped or failed 5-minute tick retries instead of losing the summary.
 */
export const DIGEST_WINDOW_MINUTES = 30;

/** digestTime as written by the API is HH:MM; anything else in the column (legacy/manual rows) reads as the 09:00 default. */
function parseDigestMinutes(digestTime: string | null | undefined): number {
  const [hh, mm] = String(digestTime ?? "").split(":").map(Number);
  return Number.isInteger(hh) && Number.isInteger(mm) && hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59
    ? hh * 60 + mm
    : 9 * 60;
}

/**
 * The zone digestTime is expressed in. Rows written before the zone was
 * captured hold null — and a stored value `Intl` rejects is no better — so
 * both keep the pre-fix reading (the server's own zone) until the user next
 * saves a summary time, which always carries the browser's zone with it.
 */
function effectiveDigestTimezone(timezone: string | null | undefined): string {
  return isValidIanaTimezone(timezone) ? timezone : detectTimezone();
}

/**
 * Is `now` inside the digest window for a wall-clock `digestTime` in `timezone`?
 * The window is [digestTime, digestTime + 30min) on that zone's clock, computed
 * circularly, so 23:50 still fires at 00:10 and 00:10 does not fire the evening
 * before. Pure; `processOrganizerDigests` is the only caller.
 */
export function isDigestDue(now: Date, digestTime: string, timezone: string | null | undefined): boolean {
  const targetMin = parseDigestMinutes(digestTime);
  const currentMin = wallClockMinutesInTimezone(now, effectiveDigestTimezone(timezone));
  const sinceTarget = (currentMin - targetMin + 24 * 60) % (24 * 60);
  return sinceTarget < DIGEST_WINDOW_MINUTES;
}

/**
 * The instant the current window opened: digestTime on the zoned calendar day
 * the window belongs to. For a 23:50 choice reached at 00:10, that is the
 * previous evening — anchoring the once-a-day claim here (not at zoned
 * midnight) is what stops the post-midnight tick sending a second copy.
 * Only meaningful while `isDigestDue` holds.
 */
export function digestWindowStart(now: Date, digestTime: string, timezone: string | null | undefined): Date {
  const tz = effectiveDigestTimezone(timezone);
  const targetMin = parseDigestMinutes(digestTime);
  const local = toDateTimeLocalValue(now, tz);
  let datePart = local.slice(0, 10);
  if (wallClockMinutesInTimezone(now, tz) < targetMin) {
    // Past zoned midnight but inside yesterday's late-evening window.
    const [year, month, day] = datePart.split("-").map(Number);
    datePart = new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
  }
  const hh = String(Math.floor(targetMin / 60)).padStart(2, "0");
  const mm = String(targetMin % 60).padStart(2, "0");
  return new Date(fromDateTimeLocalValue(`${datePart}T${hh}:${mm}`, tz));
}

/**
 * Process organizer digests. Called from the cron.
 * Finds owners/admins with digestMode=true whose digestTime has been reached
 * in their own zone. `now` is injectable so the schedule is testable without
 * freezing the wall clock.
 */
export async function processOrganizerDigests(now: Date = new Date()): Promise<DigestResult> {
  const result: DigestResult = { sent: [] };

  const digestUsers = await prisma.notificationPreferences.findMany({
    // A stale digestMode row set while push was off must not bring the summary
    // back: the global mute wins over the digest switch.
    where: { digestMode: true, pushEnabled: true },
    select: { userId: true, digestTime: true, digestTimezone: true },
  });

  for (const du of digestUsers) {
    if (!isDigestDue(now, du.digestTime, du.digestTimezone)) continue;
    const windowStart = digestWindowStart(now, du.digestTime, du.digestTimezone);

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

    // Claim this window's digest with a compare-and-swap: the first tick inside
    // the window wins, later ticks in the same window — including the ones past
    // zoned midnight — find digestLastSentAt at/after the window opened and skip.
    const claimed = await prisma.notificationPreferences.updateMany({
      where: {
        userId: du.userId,
        OR: [{ digestLastSentAt: null }, { digestLastSentAt: { lt: windowStart } }],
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
        .updateMany({ where: { userId: du.userId, digestLastSentAt: { gte: windowStart } }, data: { digestLastSentAt: null } })
        .catch(() => {});
      log.error({ userId: du.userId, err }, "Failed to send organizer digest");
    }
  }

  return result;
}
