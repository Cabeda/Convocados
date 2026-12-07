/**
 * ADR 0051 contract: every occurrence-scoped webhook names its occurrence.
 *
 * The Issue that created this file (#1771) exists because nine emitters passed
 * `data` straight to `fireWebhooks`, so roster, RSVP, recruitment and payment
 * facts carried no `gameId` and a subscriber could not tell two occurrences of
 * a recurring game apart. These tests pin the one resolver and the
 * classification that the emitters now share, and keep the public docs honest.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "~/lib/db.server";
import {
  EVENT_SCOPED_EVENT_TYPES,
  OCCURRENCE_SCOPED_EVENT_TYPES,
  WEBHOOK_EVENT_TYPES,
  isOccurrenceScoped,
} from "~/lib/webhookEvents";
import { fireWebhooks, resolveWebhookOccurrence } from "~/lib/webhook.server";

const OCCURRENCE_START = new Date("2026-03-15T13:30:00.000Z");
const MOVED_START = new Date("2026-03-22T09:00:00.000Z");

async function seedEventWithOccurrence(dateTime: Date = OCCURRENCE_START) {
  const event = await prisma.event.create({
    data: { title: "Recurring Game", location: "Pitch", dateTime },
  });
  const game = await prisma.game.create({
    data: { eventId: event.id, dateTime, status: "upcoming" },
  });
  await prisma.event.update({
    where: { id: event.id },
    data: { currentGameId: game.id },
  });
  return { event, game };
}

async function subscribeAll(eventId: string) {
  await prisma.webhookSubscription.create({
    data: { eventId, url: "https://example.com/hook", events: JSON.stringify([]) },
  });
}

/** Last payload fireWebhooks handed to fetch. */
function lastPayload(mockFetch: ReturnType<typeof vi.fn>) {
  const call = mockFetch.mock.calls.at(-1);
  if (!call) throw new Error("fireWebhooks made no HTTP request");
  return JSON.parse((call[1] as { body: string }).body);
}

let mockFetch: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  await prisma.webhookDelivery.deleteMany();
  await prisma.webhookSubscription.deleteMany();
  await prisma.game.deleteMany();
  await prisma.event.deleteMany();
  mockFetch = vi.fn().mockResolvedValue(new Response("OK", { status: 200 }));
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("webhook type classification", () => {
  it("places every declared type in exactly one scope", () => {
    const classified = [...EVENT_SCOPED_EVENT_TYPES, ...OCCURRENCE_SCOPED_EVENT_TYPES];

    expect(new Set(classified).size).toBe(classified.length);
    expect([...classified].sort()).toEqual([...WEBHOOK_EVENT_TYPES].sort());
  });

  it("answers isOccurrenceScoped from the occurrence list", () => {
    for (const eventType of WEBHOOK_EVENT_TYPES) {
      const expected = (OCCURRENCE_SCOPED_EVENT_TYPES as readonly string[]).includes(eventType);
      expect(isOccurrenceScoped(eventType), eventType).toBe(expected);
    }
  });
});

describe("fireWebhooks occurrence resolution", () => {
  it("carries gameId and dateTime on every occurrence-scoped type", async () => {
    const { event, game } = await seedEventWithOccurrence();
    await subscribeAll(event.id);

    const missing: string[] = [];
    for (const eventType of OCCURRENCE_SCOPED_EVENT_TYPES) {
      mockFetch.mockClear();
      await fireWebhooks(event.id, eventType, {});
      const { data } = lastPayload(mockFetch);
      if (data.gameId !== game.id || data.dateTime !== OCCURRENCE_START.toISOString()) {
        missing.push(`${eventType}: gameId=${data.gameId} dateTime=${data.dateTime}`);
      }
    }

    expect(missing).toEqual([]);
  });

  it("leaves event-scoped facts without an occurrence", async () => {
    const { event } = await seedEventWithOccurrence();
    await subscribeAll(event.id);

    for (const eventType of EVENT_SCOPED_EVENT_TYPES) {
      mockFetch.mockClear();
      await fireWebhooks(event.id, eventType, {});
      const { data } = lastPayload(mockFetch);
      expect(data, eventType).not.toHaveProperty("gameId");
      expect(data, eventType).not.toHaveProperty("dateTime");
    }
  });

  it("keeps an occurrence the emitter named explicitly", async () => {
    const { event, game } = await seedEventWithOccurrence();
    await subscribeAll(event.id);

    await fireWebhooks(event.id, "game_cancelled", {
      gameId: "cancelled-game-id",
      dateTime: "2026-03-01T10:00:00.000Z",
      isRecurring: true,
    });

    const { data } = lastPayload(mockFetch);
    expect(data.gameId).toBe("cancelled-game-id");
    expect(data.dateTime).toBe("2026-03-01T10:00:00.000Z");
    expect(data.gameId).not.toBe(game.id);
  });

  it("resolves the same start the current Game carries after a reschedule", async () => {
    const { event, game } = await seedEventWithOccurrence();
    const { syncOccurrenceTime } = await import("~/lib/advanceOccurrence.server");
    const before = await prisma.event.findUniqueOrThrow({ where: { id: event.id } });

    // The route updates Event.dateTime, then hands the pre-update Event to
    // syncOccurrenceTime; the stale copy is what lets it see the change.
    await prisma.event.update({ where: { id: event.id }, data: { dateTime: MOVED_START } });
    await syncOccurrenceTime(before, { dateTime: MOVED_START });

    const currentGame = await prisma.game.findUniqueOrThrow({ where: { id: game.id } });
    // The resolver reads Event.dateTime; the explicit emitters read Game.dateTime.
    // A reschedule must leave both naming one instant (#2002 keeps them in step).
    expect(currentGame.dateTime.toISOString()).toBe(MOVED_START.toISOString());
    await expect(resolveWebhookOccurrence(event.id)).resolves.toEqual({
      gameId: game.id,
      dateTime: MOVED_START.toISOString(),
    });
  });
});

describe("webhook payload documentation", () => {
  const docs = fs.readFileSync(
    path.join(process.cwd(), "src/pages/docs/api/webhooks.astro"),
    "utf8",
  );

  function payloadRow(eventType: string): string {
    // The event-type table above also uses <code>; scope to the payload table.
    const start = docs.indexOf("<h3>Payload fields by event type</h3>");
    const payloadTable = docs.slice(start, docs.indexOf("</table>", start));
    const row = payloadTable.match(
      new RegExp(`<tr><td><code>${eventType}</code></td><td>([\\s\\S]*?)</td></tr>`),
    );
    expect(row, `docs payload row for ${eventType}`).not.toBeNull();
    return row![1];
  }

  it("documents gameId and dateTime for every occurrence-scoped type", () => {
    const undocumented = OCCURRENCE_SCOPED_EVENT_TYPES.filter((eventType) => {
      const row = payloadRow(eventType);
      return !row.includes("<code>gameId</code>") || !row.includes("<code>dateTime</code>");
    });

    expect(undocumented).toEqual([]);
  });

  it("does not claim occurrence fields for event-scoped types", () => {
    const overclaimed = EVENT_SCOPED_EVENT_TYPES.filter((eventType) => {
      const row = payloadRow(eventType);
      return row.includes("<code>gameId</code>") || row.includes("<code>dateTime</code>");
    });

    expect(overclaimed).toEqual([]);
  });

  it("shows gameId and dateTime in the sample payload", () => {
    const sample = docs.slice(
      docs.indexOf("<h2>Webhook payload</h2>"),
      docs.indexOf("<h3>Payload fields by event type</h3>"),
    );

    expect(sample).toContain('"gameId"');
    expect(sample).toContain('"dateTime"');
  });
});
