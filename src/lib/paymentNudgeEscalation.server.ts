/**
 * ADR 0018 — Payment nudge escalation (3 stages + organizer alert).
 *
 * Stage 0: not started (payment just became pending after game ended)
 * Stage 1: soft nudge — "You owe 5.00€ — tap to pay" (fires at game end / first cron pass)
 * Stage 2: follow-up — "Still pending — 5.00€ for [Game]" (fires +48h after stage 1)
 * Stage 3: social proof — "8/10 have paid. You're one of 2 who haven't." (fires +5 days after game)
 * After stage 3 + 7 days: organizer alert — stops nudging debtor, notifies owner.
 *
 * ponytail: simple time-based progression, no state machine. Upgrade path: per-event
 * escalation timing config if groups want faster/slower cadence.
 *
 * Debt discovery reads the occurrence Game's GamePayment roll (ADR 0016) —
 * the legacy EventCost/PlayerPayment join is gone (retarget: 5rhgs71k).
 */
import { prisma } from "./db.server";
import { sendPushToUser } from "./push.server";
import { getNotificationPrefs, wantsPaymentReminderPush } from "./notificationPrefs.server";
import { effectiveGameCost } from "./settlement.server";
import { fireWebhooks } from "./webhook.server";
import { resolvePaymentDetails } from "./paymentDetailsResolve.server";
import { createLogger } from "./logger.server";
import { formatMoney, toCents } from "./money";

const log = createLogger("payment-nudge");

/** Timing: hours after game end for each stage transition */
const STAGE_1_DELAY_H = 0;    // immediately after game (post-game cron fires it)
const STAGE_2_DELAY_H = 48;   // +48h after stage 1
const STAGE_3_DELAY_H = 120;  // +5 days after game end
const ORGANIZER_ALERT_DELAY_H = 168; // +7 days after game end

export interface EscalationResult {
  stage1Sent: string[];
  stage2Sent: string[];
  stage3Sent: string[];
  organizerAlerts: string[];
}

/**
 * Process all pending payment nudge escalations.
 * Called from the cron endpoint.
 */
export async function processPaymentEscalation(): Promise<EscalationResult> {
  const now = new Date();
  const result: EscalationResult = { stage1Sent: [], stage2Sent: [], stage3Sent: [], organizerAlerts: [] };

  // Events whose occurrence has ended and still has an occurrence Game —
  // unsettled rows are loaded from GamePayment in a second pass (Event has no
  // currentGame relation, only currentGameId).
  const candidateEvents = await prisma.event.findMany({
    where: {
      dateTime: { lt: now },
      currentGameId: { not: null },
      archivedAt: null,
    },
    select: {
      id: true,
      title: true,
      dateTime: true,
      durationMinutes: true,
      ownerId: true,
      currentGameId: true,
      showDebtorNames: true,
    },
  });
  const candidateGameIds = candidateEvents
    .map((e) => e.currentGameId)
    .filter((id): id is string => id !== null);
  const gamesById = new Map(
    (await prisma.game.findMany({
      where: {
        id: { in: candidateGameIds },
        status: { not: "cancelled" },
        payments: { some: { status: { in: ["pending", "sent"] }, archivedAt: null } },
      },
      select: {
        id: true,
        payments: {
          where: { archivedAt: null },
          select: {
            status: true,
            amount: true,
            playerName: true,
            eventPlayer: { select: { userId: true } },
          },
        },
      },
    })).map((g) => [g.id, g] as const),
  );

  const openEvents = candidateEvents.filter(
    (e) => e.currentGameId !== null && gamesById.has(e.currentGameId),
  );

  for (const event of openEvents) {
    if (!event.currentGameId) continue;
    const gameEnd = new Date(event.dateTime.getTime() + event.durationMinutes * 60_000);
    if (now < gameEnd) continue;
    const hoursSinceEnd = (now.getTime() - gameEnd.getTime()) / (60 * 60 * 1000);
    const gamePayments = gamesById.get(event.currentGameId)?.payments ?? [];
    // Per-Game override → EventCost template → EUR (settlement's rule).
    const currency = (await effectiveGameCost(event.currentGameId, event.id)).currency;
    // Where the money goes, resolved once per event (ADR 0055) so every nudge
    // in this run names the same account the announcement did.
    const { methods: paymentMethods } = await resolvePaymentDetails(event.id, event.currentGameId);
    const totalPayments = gamePayments.length;
    const paidCount = gamePayments.filter((p) => p.status === "paid").length;

    // Users with a still-unsettled payment on this event. Trackers for anyone
    // else (paid since the last tick) are stale and removed below so a future
    // debt starts cleanly at stage 0.
    const activeUserIds = new Set<string>();
    const eventDebtorNames: string[] = [];
    const eventSelfReportedNames: string[] = [];
    const eventOrganizerAlerts: string[] = [];

    for (const payment of gamePayments) {
      if (payment.status === "paid") continue;
      const userId = payment.eventPlayer?.userId;
      if (!userId) continue;
      activeUserIds.add(userId);

      // `sent` is the payer's self-report; the outstanding step is the
      // organizer's confirmation, so no stage — and not the organizer alert —
      // may nudge or name them as delinquent.
      const selfReported = payment.status === "sent";

      // Get or create nudge stage tracker
      const tracker = await prisma.paymentNudgeStage.upsert({
        where: { eventId_userId: { eventId: event.id, userId } },
        create: { eventId: event.id, userId, stage: 0 },
        update: {},
      });

      // Already alerted organizer — done with this player
      if (tracker.organiserAlert) continue;

      // Prefs gate the push only — the escalation stage, the webhook fact and
      // the organizer alert are domain facts and run regardless of the
      // debtor's channel choices (ADR 0051).
      const prefs = await getNotificationPrefs(userId);
      const wantsPush = wantsPaymentReminderPush(prefs);

      const url = `/events/${event.id}?action=pay`;

      // Lean webhook fact per nudge; names only when showDebtorNames (group
      // privacy is domain policy, not a client concern). A self-reported payer
      // gets no nudge webhook either: the payload carries no status, so a
      // subscriber could only relay the accusation this Change removed.
      const fireNudgeWebhook = (stage: 1 | 2 | 3) => {
        if (selfReported) return;
        return fireWebhooks(event.id, "payment_nudge", {
          stage,
          amountCents: Math.round(payment.amount * 100),
          currency,
          // Absent, not empty, when nothing is known: a subscriber must never
          // render "pay via []" for an event nobody configured.
          ...(paymentMethods.length > 0 ? { paymentMethods } : {}),
          ...(event.showDebtorNames ? { playerName: payment.playerName } : {}),
        }).catch(() => {});
      };

      // Stage progression based on time since game end
      if (tracker.stage === 0 && hoursSinceEnd >= STAGE_1_DELAY_H) {
        // Stage 1: soft nudge
        if (wantsPush && !selfReported) await sendPushToUser(userId, event.title, `💸 You owe ${formatMoney(toCents(payment.amount), currency)} — tap to pay`, url);
        await prisma.paymentNudgeStage.update({
          where: { eventId_userId: { eventId: event.id, userId } },
          data: { stage: 1, lastSentAt: now },
        });
        result.stage1Sent.push(`${userId}:${event.id}`);
        fireNudgeWebhook(1);
      } else if (tracker.stage === 1 && hoursSinceEnd >= STAGE_2_DELAY_H) {
        // Stage 2: follow-up
        if (wantsPush && !selfReported) await sendPushToUser(userId, event.title, `⏰ Still pending — ${formatMoney(toCents(payment.amount), currency)} for ${event.title}`, url);
        await prisma.paymentNudgeStage.update({
          where: { eventId_userId: { eventId: event.id, userId } },
          data: { stage: 2, lastSentAt: now },
        });
        result.stage2Sent.push(`${userId}:${event.id}`);
        fireNudgeWebhook(2);
      } else if (tracker.stage === 2 && hoursSinceEnd >= STAGE_3_DELAY_H) {
        // Stage 3: social proof
        const unpaidCount = totalPayments - paidCount;
        const body = `${paidCount}/${totalPayments} players have paid. You're one of ${unpaidCount} who haven't.`;
        if (wantsPush && !selfReported) await sendPushToUser(userId, event.title, body, url);
        await prisma.paymentNudgeStage.update({
          where: { eventId_userId: { eventId: event.id, userId } },
          data: { stage: 3, lastSentAt: now },
        });
        result.stage3Sent.push(`${userId}:${event.id}`);
        fireNudgeWebhook(3);
      } else if (tracker.stage === 3 && hoursSinceEnd >= ORGANIZER_ALERT_DELAY_H) {
        // Organizer alert — stop nudging, tell the owner
        await prisma.paymentNudgeStage.update({
          where: { eventId_userId: { eventId: event.id, userId } },
          data: { organiserAlert: true },
        });
        result.organizerAlerts.push(`${userId}:${event.id}`);
        eventOrganizerAlerts.push(`${userId}:${event.id}`);
        // A self-reported payer is awaiting the organizer's confirmation, not
        // delinquent: tell the owner to confirm instead of naming them unpaid.
        if (selfReported) eventSelfReportedNames.push(payment.playerName);
        else eventDebtorNames.push(payment.playerName);
      }
    }

    // Drop trackers for users with no remaining unsettled payment on this
    // event (they paid since the last tick). Scoped to linked userIds seen
    // above — never compare userId against playerName (different domains).
    // Empty active set means no linked user still owes: clear all trackers.
    await prisma.paymentNudgeStage.deleteMany({
      where: activeUserIds.size > 0
        ? { eventId: event.id, userId: { notIn: [...activeUserIds] } }
        : { eventId: event.id },
    }).catch(() => {}); // ponytail: best-effort cleanup, not critical

    // Fire payment_organizer_alert webhook (non-blocking) — the escalation
    // fact exists regardless of who receives the push, so a self-reported-only
    // event still tells the owner to confirm receipt.
    if (eventOrganizerAlerts.length > 0) {
      fireWebhooks(event.id, "payment_organizer_alert", {
        unpaidCount: eventDebtorNames.length,
        ...(event.showDebtorNames ? { unpaidNames: eventDebtorNames } : {}),
        // Additive, and only when a payer actually self-reported: a debtor-only
        // event keeps the payload it always had.
        ...(eventSelfReportedNames.length > 0
          ? {
              selfReportedCount: eventSelfReportedNames.length,
              ...(event.showDebtorNames ? { selfReportedNames: eventSelfReportedNames } : {}),
            }
          : {}),
      }).catch(() => {});
    }

    // Send organizer alert as a batch (one notification for all stage-3-expired
    // payments per event). Self-reported payers get a confirmation ask, never
    // the "still haven't paid" accusation reserved for genuine debtors.
    if (event.ownerId && eventOrganizerAlerts.length > 0) {
      const nameList = (names: string[]) =>
        `${names.slice(0, 3).join(", ")}${names.length > 3 ? ` +${names.length - 3} more` : ""}`;
      const parts: string[] = [];
      if (eventDebtorNames.length > 0) {
        parts.push(`${eventDebtorNames.length} player(s) still haven't paid after a week: ${nameList(eventDebtorNames)}`);
      }
      if (eventSelfReportedNames.length > 0) {
        parts.push(`${eventSelfReportedNames.length} player(s) say they've sent payment — confirm receipt: ${nameList(eventSelfReportedNames)}`);
      }
      await sendPushToUser(
        event.ownerId,
        event.title,
        parts.join(" "),
        `/events/${event.id}?action=confirm-payment`,
      ).catch((err) => log.error({ err, eventId: event.id }, "Failed to send organizer payment alert"));
    }
  }

  // Sweep trackers for events with no remaining unsettled payment at all.
  // Such events never enter the loop above, so without this their trackers
  // would linger after the debt is fully settled.
  const trackedEventIds = await prisma.paymentNudgeStage
    .findMany({ select: { eventId: true } })
    .then((rows) => [...new Set(rows.map((r) => r.eventId))])
    .catch(() => [] as string[]);
  for (const eventId of trackedEventIds) {
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { currentGameId: true },
    }).catch(() => null);
    let stillOwing = false;
    if (event?.currentGameId) {
      stillOwing = (await prisma.gamePayment.count({
        where: { gameId: event.currentGameId, status: { in: ["pending", "sent"] }, archivedAt: null },
      }).catch(() => 0)) > 0;
    }
    if (!stillOwing) {
      await prisma.paymentNudgeStage.deleteMany({ where: { eventId } }).catch(() => {});
    }
  }

  return result;
}
