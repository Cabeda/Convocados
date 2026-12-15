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
 * Debt discovery reads ended occurrence Games through paymentDebt.server.ts:
 * a recurrence reset moves Event.dateTime forward, so it cannot date the chase.
 */
import { prisma } from "./db.server";
import { sendPushToUser, type PushText } from "./push.server";
import { createT } from "./i18n";
import { getNotificationPrefs, wantsPaymentReminderPush } from "./notificationPrefs.server";
import { findEndedPaymentOccurrences } from "./paymentDebt.server";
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
 * Whom a debtor is told to pay: the Game's payer, unless the role is Vacant. Null reads as "nobody has said", and
 * the nudge falls back to the text that does not name anyone.
 */
async function collectorName(gameId: string): Promise<string | null> {
  const game = await prisma.game.findUnique({
    where: { id: gameId },
    select: { paymentMode: true, payerStoodDownAt: true, payerExternalName: true, payerEventPlayer: { select: { name: true } } },
  });
  if (!game || game.paymentMode === "untracked" || game.payerStoodDownAt) return null;
  return game.payerEventPlayer?.name ?? game.payerExternalName?.trim() ?? null;
}

/** A push body as the English fallback plus the key each device renders in its own language. */
function nudgeText(key: PushText["key"], params: Record<string, string>): { body: string; i18n: PushText } {
  return { body: createT("en")(key, params), i18n: { key, params } };
}

/**
 * Take a stage for ourselves before saying anything about it. The cron and the occurrence's post-game job can reach
 * the same debtor in the same moment; only the one whose compare-and-swap lands sends the push.
 */
async function claimStage(eventId: string, userId: string, from: number, data: Record<string, unknown>): Promise<boolean> {
  const won = await prisma.paymentNudgeStage.updateMany({ where: { eventId, userId, stage: from, organiserAlert: false }, data });
  return won.count === 1;
}

export interface EscalationScope {
  /** Only this event: the occurrence's post-game job calls it the moment the game ends. */
  eventId?: string;
}

/**
 * Process all pending payment nudge escalations.
 * Called from the cron endpoint, and for one event from its post-game job.
 */
export async function processPaymentEscalation(scope: EscalationScope = {}): Promise<EscalationResult> {
  const now = new Date();
  const result: EscalationResult = { stage1Sent: [], stage2Sent: [], stage3Sent: [], organizerAlerts: [] };

  const openEvents = await findEndedPaymentOccurrences(now, scope.eventId);
  const activeUsersByEvent = new Map<string, Set<string>>();
  // One nudge per Event+user quotes the whole debt in that currency: a user can
  // owe on more than one ended occurrence of the same Event, and quoting only
  // the occurrence the loop happened to reach understates it.
  const owedByUserCurrency = new Map<string, number>();
  for (const o of openEvents) {
    for (const p of o.payments) {
      if (p.status === "paid" || !p.userId) continue;
      const key = `${o.eventId}::${p.userId}::${o.currency}`;
      owedByUserCurrency.set(key, (owedByUserCurrency.get(key) ?? 0) + p.amount);
    }
  }
  for (const o of openEvents) {
    const users = activeUsersByEvent.get(o.eventId) ?? new Set<string>();
    o.payments.forEach((p) => p.status !== "paid" && p.userId && users.add(p.userId));
    activeUsersByEvent.set(o.eventId, users);
  }

  for (const occurrence of openEvents) {
    const event = { ...occurrence, id: occurrence.eventId, title: occurrence.eventTitle, currentGameId: occurrence.gameId };
    // The debt belongs to this ended Game, not to whatever Event.currentGameId
    // points at by the time the webhook is delivered: the advance sweep may roll
    // the Event forward between the debt read and the fire-and-forget send.
    const occurrenceFields = {
      gameId: occurrence.gameId,
      dateTime: occurrence.gameDateTime.toISOString(),
    };
    const hoursSinceEnd = (now.getTime() - event.gameEnd.getTime()) / (60 * 60 * 1000);
    const gamePayments = event.payments;
    // Per-Game override → EventCost template → EUR (settlement's rule).
    const currency = event.currency;
    // Where the money goes, resolved once per event (ADR 0055) so every nudge
    // in this run names the same account the announcement did.
    const { methods: paymentMethods } = await resolvePaymentDetails(event.id, event.currentGameId);
    // Who to pay, named in the push so the debtor knows before opening it.
    const payerName = await collectorName(event.currentGameId);
    const totalPayments = gamePayments.length;
    const paidCount = gamePayments.filter((p) => p.status === "paid").length;

    // Users with a still-unsettled payment on this event. Trackers for anyone
    // else (paid since the last tick) are stale and removed below so a future
    // debt starts cleanly at stage 0.
    const activeUserIds = activeUsersByEvent.get(event.id) ?? new Set<string>();
    const eventDebtorNames: string[] = [];
    const eventSelfReportedNames: string[] = [];
    const eventOrganizerAlerts: string[] = [];
    // Batch the group-facing nudge fact per stage: every debtor still gets their
    // own push, but the event's webhook fires once per stage instead of once per
    // debtor (which flooded group relays like the WhatsApp integration).
    const nudgedByStage = new Map<1 | 2 | 3, { amountCents: number; names: string[] }>();
    // One group-facing payment_nudge per stage per ended occurrence. Names stay
    // behind showDebtorNames; keep the singular field for one debtor so
    // existing subscribers keep their payload, and list them when there are many.
    // Flushed in `finally` so an error on a later debtor cannot drop the facts
    // of debtors already claimed and pushed in this pass.
    const flushNudgeWebhooks = () => {
      for (const [stage, { amountCents, names }] of nudgedByStage) {
        fireWebhooks(event.id, "payment_nudge", {
          ...occurrenceFields,
          stage,
          amountCents,
          currency,
          // Absent, not empty, when nothing is known: a subscriber must never
          // render "pay via []" for an event nobody configured.
          ...(paymentMethods.length > 0 ? { paymentMethods } : {}),
          ...(names.length === 1 ? { playerName: names[0] } : names.length > 1 ? { playerNames: names } : {}),
        }).catch(() => {});
      }
    };

    try {
      for (const payment of gamePayments) {
        if (payment.status === "paid") continue;
        const userId = payment.userId;
        if (!userId) continue;
        activeUserIds.add(userId);
        // The whole same-currency debt on this Event, not just this occurrence.
        const owed = owedByUserCurrency.get(`${event.id}::${userId}::${currency}`) ?? payment.amount;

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

        // Paced by the previous send: an old occurrence elsewhere on the Event
        // must not advance a fresh debt one stage per 5-minute tick.
        const hoursSinceLastSent = tracker.lastSentAt
          ? (now.getTime() - tracker.lastSentAt.getTime()) / (60 * 60 * 1000)
          : Number.POSITIVE_INFINITY;

        // Prefs gate the push only — the escalation stage, the webhook fact and
        // the organizer alert are domain facts and run regardless of the
        // debtor's channel choices (ADR 0051).
        const prefs = await getNotificationPrefs(userId);
        const wantsPush = wantsPaymentReminderPush(prefs);

        const url = `/events/${event.id}?action=pay`;

        // Collect the group-facing nudge fact per stage; names only when
        // showDebtorNames (group privacy is domain policy, not a client concern).
        // A self-reported payer gets no nudge webhook either: the payload carries
        // no status, so a subscriber could only relay the accusation this Change
        // removed.
        const recordNudgeWebhook = (stage: 1 | 2 | 3) => {
          if (selfReported) return;
          const entry = nudgedByStage.get(stage) ?? { amountCents: 0, names: [] };
          entry.amountCents += Math.round(owed * 100);
          if (event.showDebtorNames) entry.names.push(payment.playerName);
          nudgedByStage.set(stage, entry);
        };

        // Stage progression based on time since game end. Each stage is claimed before it is sent.
        const amount = formatMoney(toCents(owed), currency);
        if (tracker.stage === 0 && hoursSinceEnd >= STAGE_1_DELAY_H) {
          // Stage 1: soft nudge
          if (!(await claimStage(event.id, userId, 0, { stage: 1, lastSentAt: now }))) continue;
          if (wantsPush && !selfReported) {
            const text = payerName
              ? nudgeText("payNudgeStage1Payer", { amount, payer: payerName })
              : nudgeText("payNudgeStage1", { amount });
            await sendPushToUser(userId, event.title, text.body, url, undefined, text.i18n);
          }
          result.stage1Sent.push(`${userId}:${event.id}`);
          recordNudgeWebhook(1);
        } else if (tracker.stage === 1 && hoursSinceEnd >= STAGE_2_DELAY_H && hoursSinceLastSent >= STAGE_2_DELAY_H) {
          // Stage 2: follow-up
          if (!(await claimStage(event.id, userId, 1, { stage: 2, lastSentAt: now }))) continue;
          if (wantsPush && !selfReported) {
            const text = payerName
              ? nudgeText("payNudgeStage2Payer", { amount, payer: payerName, title: event.title })
              : nudgeText("payNudgeStage2", { amount, title: event.title });
            await sendPushToUser(userId, event.title, text.body, url, undefined, text.i18n);
          }
          result.stage2Sent.push(`${userId}:${event.id}`);
          recordNudgeWebhook(2);
        } else if (tracker.stage === 2 && hoursSinceEnd >= STAGE_3_DELAY_H && hoursSinceLastSent >= STAGE_3_DELAY_H - STAGE_2_DELAY_H) {
          // Stage 3: social proof
          if (!(await claimStage(event.id, userId, 2, { stage: 3, lastSentAt: now }))) continue;
          if (wantsPush && !selfReported) {
            const text = nudgeText("payNudgeStage3", { paid: String(paidCount), total: String(totalPayments), unpaid: String(totalPayments - paidCount) });
            await sendPushToUser(userId, event.title, text.body, url, undefined, text.i18n);
          }
          result.stage3Sent.push(`${userId}:${event.id}`);
          recordNudgeWebhook(3);
        } else if (tracker.stage === 3 && hoursSinceEnd >= ORGANIZER_ALERT_DELAY_H && hoursSinceLastSent >= ORGANIZER_ALERT_DELAY_H - STAGE_3_DELAY_H) {
          // Organizer alert — stop nudging, tell the owner
          if (!(await claimStage(event.id, userId, 3, { organiserAlert: true }))) continue;
          result.organizerAlerts.push(`${userId}:${event.id}`);
          eventOrganizerAlerts.push(`${userId}:${event.id}`);
          // A self-reported payer is awaiting the organizer's confirmation, not
          // delinquent: tell the owner to confirm instead of naming them unpaid.
          if (selfReported) eventSelfReportedNames.push(payment.playerName);
          else eventDebtorNames.push(payment.playerName);
        }
      }
    } finally {
      flushNudgeWebhooks();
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
        ...occurrenceFields,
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
  const activeEventIds = new Set(openEvents.map((o) => o.eventId));
  const trackedEventIds = await prisma.paymentNudgeStage
    .findMany({ where: scope.eventId ? { eventId: scope.eventId } : {}, select: { eventId: true } })
    .then((rows) => [...new Set(rows.map((r) => r.eventId))])
    .catch(() => [] as string[]);
  for (const eventId of trackedEventIds) {
    if (!activeEventIds.has(eventId)) {
      await prisma.paymentNudgeStage.deleteMany({ where: { eventId } }).catch(() => {});
    }
  }

  return result;
}
