/**
 * Cadence rollover (ADR 0059). The Season calendar is kept ahead of the
 * clock by a sweep (`/api/cron/season-cadence`) and when an admin picks a
 * cadence, never by a page read. A Season created late still covers its whole
 * window (ADR 0037), so no Game is ever orphaned.
 */
import { prisma } from "~/lib/db.server";
import { createLogger } from "~/lib/logger.server";
import { enqueueNotification } from "~/lib/notificationQueue.server";
import { seasonWindowsOverlapByDay } from "~/lib/seasonSetup.server";
import { cadencePeriodsFrom, parseSeasonCadence } from "~/lib/seasonCadence";
import { CURRENT_RULE_VERSION } from "~/lib/leaderboard";

const log = createLogger("season-cadence");

/** How many periods ahead to guarantee: the current one plus the next. */
const HORIZON = 2;

/** Admins are warned this long before a Season opens, to set up the crews. */
export const PREP_LEAD_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export async function ensureCadenceSeasons(eventId: string, now = new Date()): Promise<number> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { seasonCadence: true, eloEnabled: true, balanced: true },
  });
  const cadence = parseSeasonCadence(event?.seasonCadence);
  // Seasons need Elo and balanced teams (same rule as creating one by hand).
  if (!cadence || !event?.eloEnabled || !event.balanced) return 0;

  const periods = cadencePeriodsFrom(cadence, now, HORIZON);
  const seasons = await prisma.season.findMany({
    where: { eventId },
    select: { id: true, status: true, registrationOpensAt: true, registrationClosesAt: true },
  });
  // A Season the organizer cancelled is a skipped period: the calendar must not
  // bring it back. (They can still create that window by hand.)
  const skipped = new Set(
    seasons
      .filter((season) => season.status === "cancelled")
      .map((season) => `${season.registrationOpensAt.toISOString()}|${season.registrationClosesAt.toISOString()}`),
  );
  const existing = seasons.filter((season) => season.status !== "cancelled");

  let created = 0;
  for (const period of periods) {
    // Respect any window already on the event (manual or from a previous
    // cadence): the cadence fills the gaps, it never rewrites history.
    if (skipped.has(`${period.opensAt.toISOString()}|${period.closesAt.toISOString()}`)) continue;
    const window = { registrationOpensAt: period.opensAt, registrationClosesAt: period.closesAt };
    if (existing.some((season) => seasonWindowsOverlapByDay(window, season))) continue;

    const season = await prisma.season.create({
      data: { eventId, name: period.name, ...window, ruleVersion: CURRENT_RULE_VERSION },
    });
    created += 1;
    existing.push({
      id: season.id,
      status: season.status,
      registrationOpensAt: season.registrationOpensAt,
      registrationClosesAt: season.registrationClosesAt,
    });

    // Two concurrent callers can both pass the check above. Keep the first
    // row for a given opening day and drop the duplicate we just created.
    const sameStart = await prisma.season.findMany({
      where: { eventId, status: { not: "cancelled" }, registrationOpensAt: period.opensAt },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true },
    });
    if (sameStart[0] && sameStart[0].id !== season.id) {
      await prisma.season.delete({ where: { id: season.id } });
      created -= 1;
    }
  }
  return created;
}

/**
 * Tell the people who run the event that a Season opens soon and its crews are
 * still to be set up. One warning per Season: `prepNotifiedAt` is the latch,
 * claimed before the send so a concurrent sweep cannot double-send.
 */
export async function notifyUpcomingSeasons(eventId: string, now = new Date()): Promise<number> {
  const horizon = new Date(now.getTime() + PREP_LEAD_DAYS * DAY_MS);
  const upcoming = await prisma.season.findMany({
    where: {
      eventId,
      status: "registration",
      prepNotifiedAt: null,
      registrationOpensAt: { gt: now, lte: horizon },
    },
    select: { id: true, name: true, registrationOpensAt: true },
  });
  if (upcoming.length === 0) return 0;

  const [event, admins] = await Promise.all([
    prisma.event.findUnique({ where: { id: eventId }, select: { ownerId: true } }),
    prisma.eventAdmin.findMany({ where: { eventId }, select: { userId: true } }),
  ]);
  const recipients = new Set<string>(admins.map((admin: { userId: string }) => admin.userId));
  if (event?.ownerId) recipients.add(event.ownerId);

  let notified = 0;
  for (const season of upcoming) {
    const claim = await prisma.season.updateMany({
      where: { id: season.id, prepNotifiedAt: null },
      data: { prepNotifiedAt: now },
    });
    if (claim.count === 0 || recipients.size === 0) continue;
    await enqueueNotification(eventId, "season_prep", {
      title: season.name,
      key: "seasonPrepBody",
      params: { season: season.name },
      url: `/events/${eventId}/seasons/${season.id}`,
      spotsLeft: 0,
      recipientUserIds: [...recipients],
    });
    notified += 1;
  }
  return notified;
}

export interface CadenceSweepResult {
  examined: number;
  created: number;
  notified: number;
  failed: number;
}

/** One pass over every live event that picked a cadence (few, and each pass is idempotent). */
export async function runSeasonCadenceSweep(now = new Date()): Promise<CadenceSweepResult> {
  const events = await prisma.event.findMany({
    where: { seasonCadence: { not: null }, archivedAt: null },
    select: { id: true },
    orderBy: { id: "asc" },
  });

  const result: CadenceSweepResult = { examined: events.length, created: 0, notified: 0, failed: 0 };
  for (const event of events) {
    try {
      result.created += await ensureCadenceSeasons(event.id, now);
      result.notified += await notifyUpcomingSeasons(event.id, now);
    } catch (err) {
      result.failed += 1;
      log.error({ eventId: event.id, err }, "season cadence sweep failed for event");
    }
  }
  return result;
}
