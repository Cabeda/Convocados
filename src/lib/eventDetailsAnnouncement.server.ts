import { enqueueNotification, drainNotificationQueue } from "./notificationQueue.server";
import { fireWebhooks } from "./webhook.server";
import { createLogger } from "./logger.server";
import { getRosterCapacity } from "./roster.server";

const log = createLogger("event-details-announcement");

export interface EventDetailsSubject {
  id: string;
  title: string;
  maxPlayers: number;
  currentGameId: string | null;
}

/**
 * Tell the group an Event's time or place changed: fire the reschedule webhook,
 * enqueue one event_details push, then drain. Every route and MCP tool that
 * changes a detail calls this instead of keeping its own copy of the block.
 */
export async function announceEventDetailsChange(
  event: EventDetailsSubject,
  senderClientId?: string | null,
): Promise<void> {
  fireWebhooks(event.id, "game_rescheduled", {}).catch(() => {});

  const { spotsLeft } = await getRosterCapacity(event.id, event.maxPlayers, event.currentGameId);
  await enqueueNotification(event.id, "event_details", {
    title: event.title,
    key: "notifyEventDetailsChanged",
    params: { title: event.title },
    url: `/events/${event.id}`,
    spotsLeft,
  }, senderClientId ?? undefined);

  if (!process.env.VITEST) {
    await drainNotificationQueue().catch((err) => {
      log.error({ eventId: event.id, err }, "Failed to drain notification queue");
    });
  }
}
