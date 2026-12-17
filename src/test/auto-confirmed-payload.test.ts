/**
 * ADR 0018 / #2310 — the event payload tells an assumed "yes" from an answered
 * one. applyAutoConfirm writes status="yes" with null respondedAt; every explicit
 * RSVP write stamps respondedAt. The read side must flag only the former, for
 * the current game only, without touching the write side.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

const mockGetSession = vi.fn().mockResolvedValue(null);
vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: (...args: any[]) => mockGetSession(...args),
  checkOwnership: vi.fn().mockResolvedValue({ isOwner: false, isAdmin: false, session: null }),
  checkEventAdmin: vi.fn().mockResolvedValue(false),
}));
vi.mock("~/lib/logger.server", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("~/lib/geocode", () => ({ resolveLocation: vi.fn() }));

import { GET as getEvent } from "~/pages/api/events/[id]/index";
import { upsertRsvpDirect } from "~/lib/rsvp.server";

function ctx(id: string) {
  const request = new Request("http://localhost/api/test", { method: "GET", headers: { "content-type": "application/json" } });
  return { request, params: { id }, url: new URL("http://localhost/api/test") } as any;
}

function eid() { return `e-${Math.random().toString(36).slice(2, 10)}`; }

async function seedEvent(withGame: boolean) {
  const event = await prisma.event.create({
    data: { id: eid(), title: "Game", location: "Pitch", dateTime: new Date(Date.now() + 48 * 3600_000) },
  });
  if (!withGame) return { event, gameId: null as string | null };
  const game = await prisma.game.create({ data: { eventId: event.id, dateTime: event.dateTime } });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
  return { event, gameId: game.id };
}

/** Legacy Player row (event-level identity) + EventPlayer + active GameParticipant. */
async function addActivePlayer(eventId: string, gameId: string, name: string, order: number) {
  await prisma.player.create({ data: { eventId, name, order } });
  const ep = await prisma.eventPlayer.create({ data: { eventId, name } });
  await prisma.gameParticipant.create({ data: { gameId, eventPlayerId: ep.id, order } });
  return ep;
}

async function flagByName(eventId: string): Promise<Map<string, boolean>> {
  const body = await (await getEvent(ctx(eventId))).json();
  return new Map((body.players as Array<{ name: string; autoConfirmed: boolean }>).map((p) => [p.name, p.autoConfirmed]));
}

beforeEach(async () => {
  mockGetSession.mockResolvedValue(null);
  await resetRateLimitStore();
  await resetApiRateLimitStore();
  await prisma.rsvp.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.player.deleteMany();
  await prisma.game.deleteMany();
  await prisma.event.deleteMany();
});

describe("GET /api/events/{id} — autoConfirmed on the players payload", () => {
  it("marks only the auto-confirmed row when an auto row and an explicit yes share the game", async () => {
    const { event, gameId } = await seedEvent(true);
    const auto = await addActivePlayer(event.id, gameId!, "Auto Regular", 0);
    const answered = await addActivePlayer(event.id, gameId!, "Answered Friend", 1);
    // Exactly the rows applyAutoConfirm and an explicit answer write.
    await prisma.rsvp.create({ data: { eventPlayerId: auto.id, gameId: gameId!, status: "yes" } });
    await prisma.rsvp.create({ data: { eventPlayerId: answered.id, gameId: gameId!, status: "yes", respondedAt: new Date() } });

    const flags = await flagByName(event.id);
    expect(flags.get("Auto Regular")).toBe(true);
    expect(flags.get("Answered Friend")).toBe(false);
  });

  it("does not mark declined, pending, no-row, or an auto row on a past game", async () => {
    const { event, gameId } = await seedEvent(true);
    const past = await prisma.game.create({ data: { eventId: event.id, dateTime: new Date(Date.now() - 7 * 86400_000) } });
    const declined = await addActivePlayer(event.id, gameId!, "Declined", 0);
    const pending = await addActivePlayer(event.id, gameId!, "Pending", 1);
    const noRow = await addActivePlayer(event.id, gameId!, "No Row", 2);
    const pastAuto = await addActivePlayer(event.id, gameId!, "Past Auto", 3);
    await prisma.rsvp.create({ data: { eventPlayerId: declined.id, gameId: gameId!, status: "no", respondedAt: new Date() } });
    await prisma.rsvp.create({ data: { eventPlayerId: pending.id, gameId: gameId!, status: null } });
    await prisma.rsvp.create({ data: { eventPlayerId: pastAuto.id, gameId: past.id, status: "yes" } });
    // noRow intentionally has no Rsvp row at all.

    const flags = await flagByName(event.id);
    expect(flags.get("Declined")).toBe(false);
    expect(flags.get("Pending")).toBe(false);
    expect(flags.get("No Row")).toBe(false);
    expect(flags.get("Past Auto")).toBe(false);
  });

  it("leaves every player unmarked when the event has no current game", async () => {
    const { event } = await seedEvent(false);
    await prisma.player.create({ data: { eventId: event.id, name: "Legacy", order: 0 } });

    expect((await flagByName(event.id)).get("Legacy")).toBe(false);
  });

  it("clears the marker when the player answers over an auto-confirmation", async () => {
    const { event, gameId } = await seedEvent(true);
    const ep = await addActivePlayer(event.id, gameId!, "Now Answered", 0);
    await prisma.rsvp.create({ data: { eventPlayerId: ep.id, gameId: gameId!, status: "yes" } });
    expect((await flagByName(event.id)).get("Now Answered")).toBe(true);

    // The unchanged shared write path stamps respondedAt, so the row is explicit.
    await upsertRsvpDirect(ep.id, gameId!, "yes");
    expect((await flagByName(event.id)).get("Now Answered")).toBe(false);
  });
});
