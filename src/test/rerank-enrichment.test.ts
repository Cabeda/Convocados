import { describe, it, expect, beforeEach, vi } from "vitest";

const state = vi.hoisted(() => ({ session: null as null | { user: { id: string; name: string } } }));

vi.mock("~/lib/db.server", async () => {
  const { PrismaClient } = await import("~/lib/prisma-client");
  return { prisma: new PrismaClient() };
});
vi.mock("~/lib/auth.helpers.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/auth.helpers.server")>();
  return {
    ...actual,
    getSession: vi.fn(async () => state.session),
    // checkOwnership closes over the module's own getSession binding, so it must
    // be mocked at the export too — mirroring notification-response-contract.test.ts.
    checkOwnership: vi.fn(async (_request: Request, ownerId: string | null) => ({
      isOwner: !!state.session && ownerId != null && state.session.user.id === ownerId,
      isAdmin: false,
      session: state.session,
    })),
  };
});

import { PrismaClient } from "@prisma/client";
import { GET as getAttendance } from "~/pages/api/events/[id]/attendance";
import { getSettlementSummary } from "~/lib/settlement.server";

const prisma = new PrismaClient();

function ctx(eventId: string) {
  return {
    request: new Request(`http://localhost/api/events/${eventId}/attendance`, { method: "GET" }),
    params: { id: eventId },
  } as any;
}

async function seedEvent(opts: { ownerId?: string | null; eloEnabled?: boolean } = {}) {
  const ownerId = opts.ownerId === undefined ? "owner-1" : opts.ownerId;
  if (ownerId) {
    await prisma.user.upsert({
      where: { id: ownerId },
      create: { id: ownerId, name: "Owner", email: `${ownerId}@test.com` },
      update: {},
    });
  }
  return prisma.event.create({
    data: {
      title: "Rerank enrichment", location: "Pitch", dateTime: new Date("2026-01-01T10:00:00Z"),
      ownerId,
      eloEnabled: opts.eloEnabled ?? true,
    },
  });
}

/** One played game so attendance has rows; ratings carry the reset endpoint's own count. */
async function seedAttendance(eventId: string, name: string, gamesPlayed: number | null) {
  const game = await prisma.game.create({
    data: { eventId, dateTime: new Date("2026-01-01T10:00:00Z"), status: "played", teamOneName: "A", teamTwoName: "B" },
  });
  await prisma.gameHistory.create({
    data: { eventId, dateTime: new Date("2026-01-01T10:00:00Z"), status: "played", teamOneName: "A", teamTwoName: "B" },
  });
  const ep = await prisma.eventPlayer.upsert({
    where: { eventId_name: { eventId, name } }, create: { eventId, name }, update: {},
  });
  await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ep.id, order: 0, team: "A" } });
  if (gamesPlayed !== null) {
    await prisma.playerRating.create({ data: { eventId, name, gamesPlayed } });
  }
  return ep;
}

/** One unsettled tracked game with a payer and one debtor, for the people rollup. */
async function seedSettlement(eventId: string, payer: string, debtor: string) {
  const payerEp = await prisma.eventPlayer.findFirstOrThrow({ where: { eventId, name: payer } });
  const debtorEp = await prisma.eventPlayer.findFirstOrThrow({ where: { eventId, name: debtor } });
  const game = await prisma.game.create({
    data: {
      eventId, dateTime: new Date("2026-01-01T10:00:00Z"), status: "played",
      paymentMode: "tracked", costTotalAmount: 10, payerEventPlayerId: payerEp.id,
    },
  });
  for (const [order, ep, status] of [[0, payerEp, "paid"], [1, debtorEp, "pending"]] as const) {
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ep.id, order, team: "A" } });
    await prisma.gamePayment.create({ data: { gameId: game.id, eventPlayerId: ep.id, playerName: ep.name, amount: 5, status } });
  }
}

beforeEach(async () => {
  state.session = null;
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("GET /attendance re-rank enrichment", () => {
  it("gives a manager the PlayerRating count and the ≤3 gate (not attendance appearances)", async () => {
    const event = await seedEvent();
    await seedAttendance(event.id, "Rookie", 2);
    await seedAttendance(event.id, "Veteran", 9);
    state.session = { user: { id: "owner-1", name: "Owner" } };

    const body = await (await getAttendance(ctx(event.id))).json() as any;
    const rookie = body.players.find((p: any) => p.name === "Rookie");
    const veteran = body.players.find((p: any) => p.name === "Veteran");
    expect(rookie.ratingGamesPlayed).toBe(2);
    expect(rookie.canRerank).toBe(true);
    expect(veteran.ratingGamesPlayed).toBe(9);
    expect(veteran.canRerank).toBe(false);
  });

  it("never offers the trigger to a non-manager or when ratings are off", async () => {
    const event = await seedEvent();
    await seedAttendance(event.id, "Rookie", 1);

    let body = await (await getAttendance(ctx(event.id))).json() as any;
    expect(body.players[0].ratingGamesPlayed).toBeNull();
    expect(body.players[0].canRerank).toBe(false);

    const off = await seedEvent({ eloEnabled: false });
    await seedAttendance(off.id, "Rookie", 1);
    state.session = { user: { id: "owner-1", name: "Owner" } };
    body = await (await getAttendance(ctx(off.id))).json() as any;
    expect(body.players[0].ratingGamesPlayed).toBeNull();
    expect(body.players[0].canRerank).toBe(false);
  });

  it("excludes the manager's own row", async () => {
    const event = await seedEvent();
    const own = await seedAttendance(event.id, "Owner", 0);
    await prisma.eventPlayer.update({ where: { id: own.id }, data: { userId: "owner-1" } });
    await seedAttendance(event.id, "Rookie", 0);
    state.session = { user: { id: "owner-1", name: "Owner" } };

    const body = await (await getAttendance(ctx(event.id))).json() as any;
    expect(body.players.find((p: any) => p.name === "Owner").canRerank).toBe(false);
    expect(body.players.find((p: any) => p.name === "Rookie").canRerank).toBe(true);
  });
});

describe("settlement people re-rank enrichment", () => {
  it("marks only the eligible row for a manager, with ratings on", async () => {
    const event = await seedEvent();
    await seedAttendance(event.id, "Ana", 1);
    await seedAttendance(event.id, "Bruno", 8);
    await seedSettlement(event.id, "Ana", "Bruno");

    const summary = await getSettlementSummary(event.id, { role: "owner", userId: "owner-1" });
    const ana = summary.people.find((p) => p.name === "Ana")!;
    const bruno = summary.people.find((p) => p.name === "Bruno")!;
    expect(ana.ratingGamesPlayed).toBe(1);
    expect(ana.canRerank).toBe(true);
    expect(bruno.ratingGamesPlayed).toBe(8);
    expect(bruno.canRerank).toBe(false);
  });

  it("leaves null/false for a player and when ratings are off", async () => {
    const event = await seedEvent();
    await seedAttendance(event.id, "Ana", 1);
    await seedAttendance(event.id, "Bruno", 0);
    await seedSettlement(event.id, "Ana", "Bruno");

    let summary = await getSettlementSummary(event.id, { role: "player", userId: "owner-1" });
    expect(summary.people.every((p) => p.ratingGamesPlayed === null && !p.canRerank)).toBe(true);

    const off = await seedEvent({ eloEnabled: false });
    await seedAttendance(off.id, "Ana", 1);
    await seedAttendance(off.id, "Bruno", 0);
    await seedSettlement(off.id, "Ana", "Bruno");
    summary = await getSettlementSummary(off.id, { role: "owner", userId: "owner-1" });
    expect(summary.people.every((p) => p.ratingGamesPlayed === null && !p.canRerank)).toBe(true);
  });
});
