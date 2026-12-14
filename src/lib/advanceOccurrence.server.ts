import { Prisma, prisma } from "./db.server";
import { anchorDayOf, parseRecurrenceRule, serializeRecurrenceRule, nextOccurrence } from "./recurrence";
import { fireWebhooks } from "./webhook.server";
import { autoPriorityEnroll } from "./priority.server";
import { cancelEventJobs, scheduleEventReminders } from "./scheduler.server";
import { seedGamePayer, syncGamePayments } from "./settlement.server";
import { applyAutoConfirm } from "./autoConfirm.server";
import { gamePhase } from "./gameStatus";
import { syncCurrentGamePhase } from "./gameStatus.server";
import { createLogger } from "./logger.server";

const log = createLogger("advanceOccurrence");

/**
 * Outcome of an advance attempt:
 * - "advanced"   — this caller won the CAS and the occurrence moved forward
 * - "concurrent" — another caller advanced it first (state already moved)
 * - "not-due"    — guards failed (archived, not recurring, future, bad rule)
 */
export type AdvanceResult = "advanced" | "concurrent" | "not-due";

export type EventForAdvance = Prisma.EventGetPayload<{
  include: { teamResults: { include: { members: true } } };
}>;

export type OccurrenceEvent = {
  id: string;
  isRecurring: boolean;
  dateTime: Date;
  durationMinutes: number;
  currentGameId?: string | null;
};

export type OccurrenceTimeData = {
  dateTime?: Date;
  durationMinutes?: number;
  timezone?: string;
  recurrenceRule?: string | null;
  title?: string;
  location?: string;
  sport?: string;
  maxPlayers?: number;
  isPublic?: boolean;
};

/**
 * Persist an occurrence-time edit and the deadline the advance sweep reads in
 * one UPDATE (#1798), then move the current Game and re-arm reminders.
 *
 * `nextResetAt` is a stored copy of `dateTime + durationMinutes`. Writing it in
 * a second statement leaves a window where the sweep reads the new `dateTime`
 * with the old, already-due deadline and advances the occurrence the organizer
 * just moved — the phantom game this issue is about. Recurring Events own a
 * deadline; every occurrence-time edit goes through here.
 */
export async function updateOccurrenceTime(
  event: OccurrenceEvent,
  data: OccurrenceTimeData,
): Promise<void> {
  const dateTime = data.dateTime ?? event.dateTime;
  const durationMinutes = data.durationMinutes ?? event.durationMinutes;
  // Only an occurrence-time edit owns the deadline. A title or timezone edit
  // must not arm a legacy recurring Event whose nextResetAt is still null: the
  // sweep would treat it as due and advance an occurrence nobody moved.
  const occurrenceChanged =
    data.dateTime !== undefined || data.durationMinutes !== undefined;
  const nextResetAt =
    event.isRecurring && occurrenceChanged
      ? new Date(dateTime.getTime() + durationMinutes * 60_000)
      : null;

  await prisma.event.update({
    where: { id: event.id },
    data: { ...data, ...(nextResetAt ? { nextResetAt } : {}) },
  });

  await syncOccurrenceTime(event, {
    dateTime: data.dateTime,
    durationMinutes: data.durationMinutes,
  });
}

/**
 * Move a moved occurrence's reminder jobs and current Game with it.
 *
 * Call after `updateOccurrenceTime` has stored the Event's new time and
 * deadline. The current Game row is the live instant for the home pay prompt,
 * the invitation inbox, invite expiry, payer instructions and the history
 * mirror, so a moved occurrence must move it too. Played is revivable — an
 * explicit edit re-times the Game and derives its phase from the new clock
 * (#2002) — but a cancellation is terminal: the cancelled Game and the
 * GameHistory snapshot taken at cancel time record a skipped occurrence, so
 * neither date moves.
 */
export async function syncOccurrenceTime(
  event: OccurrenceEvent,
  changes: { dateTime?: Date; durationMinutes?: number },
): Promise<void> {
  const dateTime = changes.dateTime ?? event.dateTime;
  const durationMinutes = changes.durationMinutes ?? event.durationMinutes;

  const timeChanged =
    dateTime.getTime() !== event.dateTime.getTime() ||
    durationMinutes !== event.durationMinutes;

  if (timeChanged) {
    // The occurrence the organizer just moved is the clock the phase reads, so
    // an explicit move may reset the current Game backwards.
    if (event.currentGameId) {
      const game = await prisma.game.findUnique({
        where: { id: event.currentGameId },
        select: { id: true, status: true },
      });
      // A cancelled Game records the occurrence that was skipped: re-timing it
      // would detach the GameHistory snapshot taken at cancel time from its
      // mirror match and rewrite a result nobody can play. Leave it alone.
      if (game && game.status !== "cancelled") {
        // An explicit edit re-times the Game, so classify from the new clock
        // rather than the reader's sticky "played": a Game moved into the live
        // window (or extended past now) must become visible again.
        const phase = gamePhase({ dateTime, status: null }, durationMinutes);
        await prisma.game.update({
          where: { id: game.id },
          data: { dateTime, status: phase },
        });
      }
    }
    try {
      await cancelEventJobs(event.id);
      await scheduleEventReminders(event.id, dateTime, durationMinutes);
    } catch {
      // A scheduling failure must not fail the edit itself.
    }
  }
}

export type AdvanceOccurrenceTxResult =
  | { status: "advanced"; newDateTime: Date; newGameId: string; oldGameId: string | null }
  | { status: "concurrent" | "not-due" };

/**
 * The one write boundary for rolling an occurrence forward (#1759): claim the
 * deadline with a CAS, create the replacement Game, mark the outgoing Game and
 * swap the pointer, all on the caller's transaction client. A throw between
 * them rolls the claim back instead of spending it.
 *
 * `markOldGameAs: null` leaves the outgoing Game alone (the cancel path has
 * already marked it cancelled); the default marks it played (ADR 0016).
 */
export async function advanceOccurrenceTx(
  tx: Prisma.TransactionClient,
  event: EventForAdvance,
  options: { now?: Date; markOldGameAs?: "played" | null } = {},
): Promise<AdvanceOccurrenceTxResult> {
  if (!event.isRecurring) return { status: "not-due" };
  // The lazy/cron advance path guards nextResetAt before calling here; the
  // cancel path can legitimately carry null (a legacy recurring Event) and
  // claims it exactly as before.
  const rule = parseRecurrenceRule(event.recurrenceRule);
  if (!rule) return { status: "not-due" };

  const now = options.now ?? new Date();
  // Rules created before #1788 carry no anchorDay. Backfill it from the current
  // occurrence before the write-back below replaces that date, so a month-end
  // series keeps its day instead of drifting onto the clamped one forever.
  const needsAnchor =
    (rule.freq === "monthly" || rule.freq === "yearly") && rule.anchorDay === undefined;
  const effectiveRule = needsAnchor
    ? { ...rule, anchorDay: anchorDayOf(event.dateTime, event.timezone) }
    : rule;
  const newDateTime = nextOccurrence(event.dateTime, effectiveRule, now, event.timezone);
  const newNextResetAt = new Date(newDateTime.getTime() + event.durationMinutes * 60 * 1000);

  // Atomically claim the reset — only one concurrent caller gets count=1.
  const claimed = await tx.event.updateMany({
    where: { id: event.id, nextResetAt: event.nextResetAt },
    data: {
      nextResetAt: newNextResetAt,
      ...(needsAnchor ? { recurrenceRule: serializeRecurrenceRule(effectiveRule) } : {}),
    },
  });
  if (claimed.count === 0) return { status: "concurrent" };

  // ADR 0016: create the replacement Game, mark the outgoing Game and swap the
  // pointer. ADR 0055: one shared seed decides the payer/mode for a new Game —
  // the previous occurrence first, then the Event default.
  const oldGameId = event.currentGameId;
  const seed = await seedGamePayer(event, oldGameId, tx);
  const newGame = await tx.game.create({
    data: {
      eventId: event.id,
      dateTime: newDateTime,
      status: "upcoming",
      ...seed,
    },
  });
  if (oldGameId && options.markOldGameAs !== null) {
    await tx.game.update({
      where: { id: oldGameId },
      data: { status: options.markOldGameAs ?? "played" },
    });
  }
  await tx.event.update({
    where: { id: event.id },
    data: { currentGameId: newGame.id },
  });

  return { status: "advanced", newDateTime, newGameId: newGame.id, oldGameId };
}

/**
 * Advance a due recurring occurrence (issue #1176): the single CAS reset path
 * shared by the lazy reset (event GET) and the eager cron sweep. Winning the
 * `nextResetAt` compare-and-swap guarantees exactly one snapshot per
 * occurrence regardless of which trigger fires first.
 *
 * On win: snapshot teams+payments into GameHistory, roll the Game pointer
 * (ADR 0016), reset per-occurrence flags/state, re-arm reminders, then fire
 * game_reset webhook + priority/auto-confirm side effects (non-blocking).
 * Archived events are frozen: never advanced, never re-armed.
 */
export async function advanceDueRecurringEvent(
  event: EventForAdvance,
): Promise<AdvanceResult> {
  if (event.archivedAt) return "not-due";
  // Keep the current Game's phase in step on the lazy advance path; archived
  // Events are frozen above.
  await syncCurrentGamePhase(event);
  if (!event.isRecurring || !event.nextResetAt) return "not-due";
  const now = new Date();
  if (event.nextResetAt > now) return "not-due";
  // A stale deadline can sit in the past while the occurrence it belongs to is
  // still ahead (a reschedule or duration edit that missed the deadline). Only
  // advance an occurrence that has actually started, never a future one.
  if (event.dateTime > now) return "not-due";
  const rule = parseRecurrenceRule(event.recurrenceRule);
  if (!rule) return "not-due";

  // Claim, create, mark-old and swap share one transaction (#1759): a throw
  // during the roll-back would otherwise spend the claim and skip the week.
  const advanced = await prisma.$transaction((tx) =>
    advanceOccurrenceTx(tx, event, { now }),
  );
  if (advanced.status !== "advanced") return advanced.status;
  const { newDateTime, newGameId, oldGameId } = advanced;

  const teamsSnapshot =
    event.teamResults.length > 0
      ? JSON.stringify(
          event.teamResults.map((tr) => ({
            team: tr.name,
            formation: tr.formation,
            players: tr.members.map((m) => ({ name: m.name, order: m.order, slot: m.slot })),
          })),
        )
      : null;

  // Snapshot payments before reset. A current-Game Event's live roll is the
  // outgoing Game's GamePayment rows (#2173); pre-Game legacy rows remain the
  // fallback until the model drop (#1987).
  const eventCost = await prisma.eventCost.findUnique({
    where: { eventId: event.id },
    include: { payments: true },
  });
  type SnapshotPayment = { playerName: string; amount: number; status: string; method: string | null };
  const outgoingPayments: SnapshotPayment[] = oldGameId
    ? await prisma.gamePayment.findMany({
        where: { gameId: oldGameId, archivedAt: null },
        orderBy: { playerName: "asc" },
        select: { playerName: true, amount: true, status: true, method: true },
      })
    : [];
  const legacyPayments: SnapshotPayment[] = (eventCost?.payments ?? []).map((p) => ({
    playerName: p.playerName,
    amount: p.amount,
    status: p.status,
    method: p.method,
  }));
  const snapshotPayments = outgoingPayments.length > 0 ? outgoingPayments : legacyPayments;
  const paymentsSnapshot =
    snapshotPayments.length > 0
      ? JSON.stringify(
          snapshotPayments.map((p) => ({
            playerName: p.playerName,
            amount: p.amount,
            status: p.status,
            method: p.method,
          })),
        )
      : null;

  // The outgoing Game's live score is frozen into the history snapshot below.
  const oldGame = oldGameId ? await prisma.game.findUnique({ where: { id: oldGameId }, select: { scoreOne: true, scoreTwo: true, scoreSets: true } }) : null;
  const liveScore = oldGame && (oldGame.scoreOne !== null || oldGame.scoreTwo !== null || oldGame.scoreSets !== null) ? { scoreOne: oldGame.scoreOne ?? 0, scoreTwo: oldGame.scoreTwo ?? 0, ...(oldGame.scoreSets ? { scoreSets: oldGame.scoreSets } : {}) } : null;

  // Payment overhaul: reconcile the new game's payment rows (no-op until
  // the roster is populated, but keeps carried-over payments in sync).
  syncGamePayments(newGameId, event.id).catch(() => {});

  // ADR 0016: keep GameHistory for backward compat (read-only fallback),
  // but NO destructive deletes. Players/Teams/RSVPs stay intact on the old Game.
  // Guard against a duplicate snapshot: one may already exist if a score was
  // saved on the played Game before the reset ran (history PATCH materialises
  // a GameHistory on demand).
  const existingSnapshot = await prisma.gameHistory.findFirst({
    where: { eventId: event.id, dateTime: event.dateTime },
    select: { id: true, scoreOne: true, scoreTwo: true, scoreSets: true },
  });
  // Only fill a snapshot a first save left blank; never overwrite a result it already recorded.
  const snapshotBlank = !!existingSnapshot && existingSnapshot.scoreOne === null && existingSnapshot.scoreTwo === null && existingSnapshot.scoreSets === null;
  await prisma.$transaction([
    ...(existingSnapshot
      ? [
          ...(liveScore && snapshotBlank
            ? [prisma.gameHistory.update({ where: { id: existingSnapshot.id }, data: liveScore })]
            : []),
        ]
      : [
          prisma.gameHistory.create({
            data: {
              eventId: event.id,
              dateTime: event.dateTime,
              teamOneName: event.teamOneName,
              teamTwoName: event.teamTwoName,
              teamsSnapshot,
              paymentsSnapshot,
              ...(liveScore ?? {}),
            },
          }),
        ]),
    // Clear the legacy per-occurrence payment rows (pre-Game fallback until
    // #1987). GamePayment rows stay on the outgoing Game as frozen history;
    // the replacement Game starts with an empty roll.
    ...(eventCost
      ? [
          prisma.playerPayment.deleteMany({ where: { eventCostId: eventCost.id } }),
          prisma.eventCost.update({
            where: { id: eventCost.id },
            data: { tempPaymentMethods: null, tempPaymentDetails: null },
          }),
        ]
      : []),
    // Clear team members for the new game (teams are snapshotted in GameHistory above)
    ...event.teamResults.map((tr) =>
      prisma.teamMember.deleteMany({ where: { teamResultId: tr.id } }),
    ),
    // ReminderLog is keyed per Event/type, not per occurrence. Without this
    // delete the new Game inherits the old one's "already sent" rows and every
    // reminder channel stays muted for the rest of the series.
    prisma.reminderLog.deleteMany({ where: { eventId: event.id } }),
    prisma.event.update({
      where: { id: event.id },
      data: {
        dateTime: newDateTime,
        rsvpCutoffSent: false,
        rsvpSummarySent: false,
        recruitment48hSent: false,
        recruitment24hSent: false,
        fewSpotsLeftNotified: false,
      },
    }),
  ]);

  // Re-arm reminders for the new occurrence (awaited: callers — notably the
  // cron sweep — must not report success before jobs exist again).
  await cancelEventJobs(event.id);
  await scheduleEventReminders(event.id, newDateTime, event.durationMinutes);

  // Fire game_reset webhook (non-blocking)
  fireWebhooks(event.id, "game_reset", {
    newDateTime: newDateTime.toISOString(),
  }).catch(() => {});

  // Auto-enroll priority players for the new occurrence (non-blocking)
  autoPriorityEnroll(event.id).catch(() => {});

  // ADR 0018: Auto-confirm regulars for the new occurrence (non-blocking)
  applyAutoConfirm(event.id).catch(() => {});

  log.info(
    { eventId: event.id, newDateTime: newDateTime.toISOString() },
    "advanced recurring occurrence",
  );
  return "advanced";
}
