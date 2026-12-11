/**
 * ADR 0018 — Organizer daily digest.
 *
 * For owners/admins with digestMode=true, sends a single daily summary
 * instead of individual Tier 2 notifications. Critical events still break through.
 *
 * ponytail: runs once per cron cycle (5-minute maintenance tick). Checks if the
 * current time matches the user's digestTime (±30min window) and claims the day
 * with digestLastSentAt before sending, so at most one digest goes out per day.
 * Upgrade path: per-event digest vs global; timezone-aware scheduling.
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

/**
 * Process organizer digests. Called from the cron.
 * Finds owners/admins with digestMode=true whose digestTime matches now (±30min).
 */
export async function processOrganizerDigests(): Promise<DigestResult> {
  const now = new Date();
  const currentMM = now.getMinutes();
  // The cron ticks every 5 minutes, so the ±30-min window matches thirteen
  // times. A digest already sent since the start of today is not sent again.
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  const result: DigestResult = { sent: [] };

  const digestUsers = await prisma.notificationPreferences.findMany({
    // A stale digestMode row set while push was off must not bring the summary
    // back: the global mute wins over the digest switch.
    where: { digestMode: true, pushEnabled: true },
    select: { userId: true, digestTime: true },
  });

  for (const du of digestUsers) {
    const [hh, mm] = (du.digestTime || "09:00").split(":").map(Number);
    // Check if we're within the 30-min window
    const targetMin = hh * 60 + mm;
    const currentMin = now.getHours() * 60 + currentMM;
    const diff = Math.abs(currentMin - targetMin);
    if (diff > 30 && diff < (24 * 60 - 30)) continue; // not in window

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

    // Claim today's digest with a compare-and-swap: the first tick inside the
    // window wins, the rest find digestLastSentAt already today and skip.
    const claimed = await prisma.notificationPreferences.updateMany({
      where: {
        userId: du.userId,
        OR: [{ digestLastSentAt: null }, { digestLastSentAt: { lt: startOfDay } }],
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
        .updateMany({ where: { userId: du.userId, digestLastSentAt: { gte: startOfDay } }, data: { digestLastSentAt: null } })
        .catch(() => {});
      log.error({ userId: du.userId, err }, "Failed to send organizer digest");
    }
  }

  return result;
}
