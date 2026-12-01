/**
 * ADR 0051: occurrence-scoped webhook facts must carry the occurrence they
 * describe. A subscriber keys dedupe on (eventId, gameId); without a gameId a
 * recurring event collapses every occurrence into one.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "~/lib/db.server";
import { fireWebhooks } from "~/lib/webhook.server";
import {
  WEBHOOK_EVENT_TYPES,
  EVENT_SCOPED_EVENT_TYPES,
  OCCURRENCE_SCOPED_EVENT_TYPES,
  isOccurrenceScoped,
} from "~/lib/webhookEvents";

async function seedEventWithGame() {
  const event = await prisma.event.create({
    data: {
      title: "Occurrence Contract",
      location: "Pitch A",
      dateTime: new Date(Date.now() + 86400_000),
    },
  });
  const game = await prisma.game.create({
    data: { eventId: event.id, dateTime: event.dateTime },
  });
  await prisma.event.update({
    where: { id: event.id },
    data: { currentGameId: game.id },
  });
  return { event, game };
}

async function subscribe(eventId: string) {
  await prisma.webhookSubscription.create({
    data: {
      eventId,
      url: "https://example.com/hook",
      events: JSON.stringify([]),
    },
  });
}

function payloadOf(fetchMock: ReturnType<typeof vi.fn>) {
  const [, opts] = fetchMock.mock.calls[0];
  return JSON.parse(opts.body);
}

beforeEach(async () => {
  await prisma.webhookDelivery.deleteMany();
  await prisma.webhookSubscription.deleteMany();
  await prisma.game.deleteMany();
  await prisma.event.deleteMany();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("webhook occurrence contract", () => {
  it("classifies every declared event type as exactly one of occurrence or event scoped", () => {
    const classified = [...EVENT_SCOPED_EVENT_TYPES, ...OCCURRENCE_SCOPED_EVENT_TYPES];
    expect(new Set(classified).size).toBe(classified.length);
    expect([...classified].sort()).toEqual([...WEBHOOK_EVENT_TYPES].sort());

    for (const type of WEBHOOK_EVENT_TYPES) {
      const expected = (OCCURRENCE_SCOPED_EVENT_TYPES as readonly string[]).includes(type);
      expect(isOccurrenceScoped(type)).toBe(expected);
    }
  });

  it("emits the resolver's gameId and dateTime for every occurrence-scoped type", async () => {
    vi.stubEnv("WEBHOOK_BACKOFF_BASE_MS", "1");
    const { event, game } = await seedEventWithGame();
    await subscribe(event.id);
    const mockFetch = vi.fn().mockResolvedValue(new Response("OK", { status: 200 }));
    vi.stubGlobal("fetch", mockFetch);

    const missing: string[] = [];
    for (const type of OCCURRENCE_SCOPED_EVENT_TYPES) {
      mockFetch.mockClear();
      await fireWebhooks(event.id, type, {});
      const { data } = payloadOf(mockFetch);
      if (data.gameId !== game.id) missing.push(`${type}: gameId=${String(data.gameId)}`);
      if (data.dateTime !== event.dateTime.toISOString()) {
        missing.push(`${type}: dateTime=${String(data.dateTime)}`);
      }
    }

    expect(missing).toEqual([]);
  }, 60_000);

  it("does not add occurrence fields to event-scoped facts", async () => {
    vi.stubEnv("WEBHOOK_BACKOFF_BASE_MS", "1");
    const { event } = await seedEventWithGame();
    await subscribe(event.id);
    const mockFetch = vi.fn().mockResolvedValue(new Response("OK", { status: 200 }));
    vi.stubGlobal("fetch", mockFetch);

    for (const type of EVENT_SCOPED_EVENT_TYPES) {
      mockFetch.mockClear();
      await fireWebhooks(event.id, type, {});
      const { data } = payloadOf(mockFetch);
      expect(data.gameId).toBeUndefined();
      expect(data.dateTime).toBeUndefined();
    }
  }, 60_000);

  it("keeps the occurrence an emitter names explicitly", async () => {
    vi.stubEnv("WEBHOOK_BACKOFF_BASE_MS", "1");
    const { event } = await seedEventWithGame();
    await subscribe(event.id);
    const mockFetch = vi.fn().mockResolvedValue(new Response("OK", { status: 200 }));
    vi.stubGlobal("fetch", mockFetch);

    await fireWebhooks(event.id, "game_cancelled", {
      gameId: "cancelled-game",
      dateTime: "2026-01-01T18:00:00.000Z",
    });

    const { data } = payloadOf(mockFetch);
    expect(data.gameId).toBe("cancelled-game");
    expect(data.dateTime).toBe("2026-01-01T18:00:00.000Z");
  }, 60_000);

  it("documents gameId and dateTime for every occurrence-scoped type", () => {
    const docs = fs.readFileSync(
      path.join(process.cwd(), "src/pages/docs/api/webhooks.astro"),
      "utf8",
    );
    const payloadTable = docs.slice(
      docs.indexOf("<h3>Payload fields by event type</h3>"),
      docs.indexOf("<h2>Signature verification</h2>"),
    );
    const rows = new Map<string, string>();
    for (const match of payloadTable.matchAll(
      /<tr><td><code>([a-z_]+)<\/code><\/td><td>([\s\S]*?)<\/td><\/tr>/g,
    )) {
      rows.set(match[1], match[2]);
    }

    const undocumented = OCCURRENCE_SCOPED_EVENT_TYPES.filter((type) => {
      const fields = rows.get(type) ?? "";
      return !fields.includes("<code>gameId</code>") || !fields.includes("<code>dateTime</code>");
    });
    expect(undocumented).toEqual([]);

    const unlisted = WEBHOOK_EVENT_TYPES.filter((type) => !rows.has(type));
    expect(unlisted).toEqual([]);

    // The sample payload must model the same contract as the table.
    const sample = docs.slice(
      docs.indexOf("<h2>Webhook payload</h2>"),
      docs.indexOf("<h3>Payload fields by event type</h3>"),
    );
    expect(sample).toContain('"gameId"');
    expect(sample).toContain('"dateTime"');
  });
});
