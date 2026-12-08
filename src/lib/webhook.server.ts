import { createHmac, randomUUID } from "crypto";
import { prisma } from "./db.server";
import { createLogger } from "./logger.server";
import { isOccurrenceScoped } from "./webhookEvents";
import type { WebhookEventType } from "./webhookEvents";

export type { WebhookEventType };

const log = createLogger("webhook");

export type WebhookOccurrence = {
  gameId: string | null;
  dateTime: string | null;
};

/**
 * The one occurrence resolver (ADR 0051): an Event's payloads name the Game
 * currently on the roster and its start. `syncOccurrenceTime` keeps that Game's
 * dateTime in step with Event.dateTime, so a rescheduled occurrence has one
 * start. Emitters that know a different occurrence — the cancelled Game, an
 * ended Game's debt — pass it explicitly and win over this default.
 */
export async function resolveWebhookOccurrence(eventId: string): Promise<WebhookOccurrence> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { currentGameId: true, dateTime: true },
  });
  return {
    gameId: event?.currentGameId ?? null,
    dateTime: event ? event.dateTime.toISOString() : null,
  };
}

const MAX_ATTEMPTS = 5;
const TIMEOUT_MS = 5000;
const BACKOFF_BASE_MS = 1000;
// WEBHOOK_BACKOFF_BASE_MS lets tests collapse the
// exponential wait (1+2+4+8s) to ~0 so retry-exhaustion tests don't burn
// 15s of real sleep each.
function backoffBaseMs(): number {
  const v = Number(process.env.WEBHOOK_BACKOFF_BASE_MS);
  return Number.isFinite(v) && v >= 0 ? v : BACKOFF_BASE_MS;
}

export function signPayload(payload: string, secret: string): string {
  return "sha256=" + createHmac("sha256", secret).update(payload).digest("hex");
}

interface WebhookPayloadData {
  playerName?: string;
  isActive?: boolean;
  spotsLeft?: number;
  /** Who performed the action: a player/user name, or "anonymous". */
  actor?: string;
  viaInvite?: boolean;
  inviteUrl?: string;
  /** The occurrence this fact describes (ADR 0051). */
  gameId?: string | null;
  dateTime?: string | null;
  [key: string]: unknown;
}

export async function fireWebhooks(
  eventId: string,
  eventType: WebhookEventType,
  data: WebhookPayloadData,
) {
  const subs = await prisma.webhookSubscription.findMany({
    where: { eventId },
  });

  const matching = subs.filter((sub) => {
    if (sub.disabled) return false;
    const subscribedEvents: string[] = JSON.parse(sub.events);
    return subscribedEvents.length === 0 || subscribedEvents.includes(eventType);
  });

  if (matching.length === 0) return;

  // Occurrence-scoped facts carry the resolver's default unless the emitter
  // named a specific occurrence (game_cancelled keeps the cancelled Game; an
  // ended Game's debt names itself).
  const webhookData = isOccurrenceScoped(eventType)
    ? { ...(await resolveWebhookOccurrence(eventId)), ...data }
    : data;

  const deliveryId = randomUUID();
  const payload = JSON.stringify({
    event: eventType,
    eventId,
    deliveryId,
    timestamp: new Date().toISOString(),
    data: webhookData,
  });

  await Promise.allSettled(
    matching.map((sub) => deliverWebhook(sub.id, sub.url, sub.secret, eventType, payload)),
  );
}

async function deliverWebhook(
  webhookId: string,
  url: string,
  secret: string | null,
  eventType: string,
  payload: string,
) {
  const delivery = await prisma.webhookDelivery.create({
    data: { webhookId, eventType, payload, status: "pending" },
  });

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "User-Agent": "Convocados-Webhook/1.0",
      };
      if (secret) {
        headers["X-Webhook-Signature"] = signPayload(payload, secret);
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

      const res = await fetch(url, {
        method: "POST",
        headers,
        body: payload,
        signal: controller.signal,
        // A 3xx could point at a private host validateWebhookUrl never saw.
        redirect: "manual",
      });
      clearTimeout(timeout);

      await prisma.webhookDelivery.update({
        where: { id: delivery.id },
        data: {
          attempts: attempt,
          lastAttempt: new Date(),
        },
      });

      if (res.ok) {
        await prisma.webhookDelivery.update({
          where: { id: delivery.id },
          data: { status: "success", deliveredAt: new Date() },
        });
        log.info({ url: url.slice(0, 60), attempt }, "Webhook delivered");
        return;
      }

      const errText = `HTTP ${res.status}`;
      await prisma.webhookDelivery.update({
        where: { id: delivery.id },
        data: { error: errText },
      });
      log.warn({ url: url.slice(0, 60), status: res.status, attempt }, "Webhook delivery failed with HTTP error");
    } catch (err) {
      const errMsg = err instanceof Error && err.name === "AbortError" ? "Timeout" : (err instanceof Error ? err.message : "Unknown error");
      await prisma.webhookDelivery.update({
        where: { id: delivery.id },
        data: {
          attempts: attempt,
          lastAttempt: new Date(),
          error: errMsg,
        },
      });
      log.warn({ url: url.slice(0, 60), error: errMsg, attempt }, "Webhook delivery failed");
    }

    // Exponential backoff before retry
    if (attempt < MAX_ATTEMPTS) {
      await new Promise((r) => setTimeout(r, backoffBaseMs() * Math.pow(2, attempt - 1)));
    }
  }

  // All attempts exhausted
  await prisma.webhookDelivery.update({
    where: { id: delivery.id },
    data: { status: "failed" },
  });
  log.error({ url: url.slice(0, 60), maxAttempts: MAX_ATTEMPTS }, "Webhook delivery exhausted all attempts");

  // Check health after failure
  await checkWebhookHealth(webhookId);
}

const CONSECUTIVE_FAILURES_THRESHOLD = 10;

/**
 * Auto-disable a webhook after N consecutive failed deliveries.
 */
export async function checkWebhookHealth(webhookId: string): Promise<void> {
  const recentDeliveries = await prisma.webhookDelivery.findMany({
    where: { webhookId },
    orderBy: { createdAt: "desc" },
    take: CONSECUTIVE_FAILURES_THRESHOLD,
    select: { status: true },
  });

  if (recentDeliveries.length < CONSECUTIVE_FAILURES_THRESHOLD) return;

  const allFailed = recentDeliveries.every((d) => d.status === "failed");
  if (allFailed) {
    await prisma.webhookSubscription.update({
      where: { id: webhookId },
      data: { disabled: true },
    });
    log.warn({ webhookId, threshold: CONSECUTIVE_FAILURES_THRESHOLD }, "Auto-disabled webhook after consecutive failures");
  }
}
