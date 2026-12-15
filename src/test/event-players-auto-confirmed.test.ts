/**
 * ADR 0018 — the event payload must mark auto-confirmations.
 *
 * `applyAutoConfirm` writes `status: "yes"` with `respondedAt` /
 * `respondedByUserId` null: an explicit-shaped yes nobody answered. The roster
 * reads that distinction from the `players` payload (`autoConfirmed`), so an
 * organizer can tell a regular who never answered from someone who tapped
 * "I'm in". Seeded in one game: one auto row, one explicit yes, and the rows
 * that must not be marked (pending, declined-without-a-responder, no row at
 * all, and an auto row on a past game).
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { GET as getEvent } from "~/pages/api/events/[id]/index";

const DAY = 24 * 3600_000;

function ctx(eventId: string) {
  return {
    params: { id: eventId },
    request: new Request(`http://localhost/api/events/${eventId}`, {
      headers: { cookie: "" },
    }),
  } as any;
}

async function seedParticipant(
  eventId: string,
  gameId: string,
  name: string,
  order: number,
) {
  const ep = await prisma.eventPlayer.create({ data: { eventId, name } });
  await prisma.gameParticipant.create({
    data: { gameId, eventPlayerId: ep.id, order },
  });
  return ep;
}

async function seedEventWithGame() {
  const owner = await prisma.user.create({
    data: { id: "owner-acp", name: "Owner", email: "owner-acp@test.com", emailVerified: true },
  });
  const future = new Date(Date.now() + DAY);
  const event = await prisma.event.create({
    data: {
      id: "ev-acp",
      title: "Auto Confirm Payload",
      location: "Pitch",
      dateTime: future,
      timezone: "UTC",
      maxPlayers: 10,
      ownerId: owner.id,
    },
  });
  const game = await prisma.game.create({
    data: { eventId: event.id, dateTime: future, status: "scheduled" },
  });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
  return { event, game };
}

beforeEach(async () => {
  await prisma.rsvp.deleteMany();
  await prisma.playerInvite.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.game.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
  await prisma.account.deleteMany();
});

describe("GET /api/events/[id] — autoConfirmed on the players payload", () => {
  it("marks only the current-game yes-with-no-responder row", async () => {
    const { event, game } = await seedEventWithGame();
    const answeredAt = new Date(Date.now() - 3600_000);

    const auto = await seedParticipant(event.id, game.id, "Auto", 0);
    const explicit = await seedParticipant(event.id, game.id, "Explicit", 1);
    const pending = await seedParticipant(event.id, game.id, "Pending", 2);
    const declined = await seedParticipant(event.id, game.id, "Declined", 3);
    await seedParticipant(event.id, game.id, "NoRow", 4);
    const pastOnly = await seedParticipant(event.id, game.id, "PastOnly", 5);

    await prisma.rsvp.create({
      data: { eventPlayerId: auto.id, gameId: game.id, status: "yes", respondedAt: null },
    });
    await prisma.rsvp.create({
      data: { eventPlayerId: explicit.id, gameId: game.id, status: "yes", respondedAt: answeredAt },
    });
    await prisma.rsvp.create({
      data: { eventPlayerId: pending.id, gameId: game.id, status: null, respondedAt: null },
    });
    await prisma.rsvp.create({
      data: { eventPlayerId: declined.id, gameId: game.id, status: "no", respondedAt: null },
    });
    // An auto row on a past occurrence must not leak into the current game.
    const pastGame = await prisma.game.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() - 7 * DAY),
        status: "played",
      },
    });
    await prisma.rsvp.create({
      data: { eventPlayerId: pastOnly.id, gameId: pastGame.id, status: "yes", respondedAt: null },
    });

    const res = await getEvent(ctx(event.id));
    expect(res.status).toBe(200);
    const body = await res.json();
    const byName = new Map<string, boolean>();
    for (const p of body.players as { name: string; autoConfirmed: boolean }[]) {
      byName.set(p.name, p.autoConfirmed);
    }

    expect(byName.get("Auto")).toBe(true);
    expect(byName.get("Explicit")).toBe(false);
    expect(byName.get("Pending")).toBe(false);
    expect(byName.get("Declined")).toBe(false);
    expect(byName.get("NoRow")).toBe(false);
    expect(byName.get("PastOnly")).toBe(false);
    expect(body.players.filter((p: { autoConfirmed: boolean }) => p.autoConfirmed)).toHaveLength(1);
  });

  it("carries autoConfirmed: false for every player when there is no current game", async () => {
    const owner = await prisma.user.create({
      data: { id: "owner-acp-legacy", name: "Owner", email: "owner-acp-legacy@test.com", emailVerified: true },
    });
    const event = await prisma.event.create({
      data: {
        id: "ev-acp-legacy",
        title: "Legacy Roster",
        location: "Pitch",
        dateTime: new Date(Date.now() + DAY),
        timezone: "UTC",
        maxPlayers: 10,
        ownerId: owner.id,
      },
    });
    await prisma.player.create({ data: { eventId: event.id, name: "Legacy" } });

    const res = await getEvent(ctx(event.id));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.players).toHaveLength(1);
    expect(body.players[0].name).toBe("Legacy");
    expect(body.players[0].autoConfirmed).toBe(false);
  });
});
