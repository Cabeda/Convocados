/**
 * Payment overhaul — settlement model, config, dual-write and privacy.
 * Tests the lib functions directly plus the API routes (auth mocked to owner).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

const mockGetSession = vi.fn().mockResolvedValue(null);
vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: (...args: any[]) => mockGetSession(...args),
  checkOwnership: vi.fn().mockResolvedValue({ isOwner: true, isAdmin: false, session: null }),
  checkEventAdmin: vi.fn().mockResolvedValue(false),
}));

import { checkOwnership } from "~/lib/auth.helpers.server";

vi.mock("~/lib/webhook.server", () => ({
  fireWebhooks: vi.fn().mockResolvedValue(undefined),
}));

import { fireWebhooks } from "~/lib/webhook.server";
import { getOutstandingBalance } from "~/lib/balance.server";
import { resolvePaymentDetails } from "~/lib/paymentDetailsResolve.server";
import { payerPaymentDetailsPath } from "~/lib/paymentDetailsLink";

import {
  syncGamePayments,
  setPaymentConfig,
  settleShare,
  unsettleShare,
  bulkSettleGame,
  bulkUnsettleGame,
  selfReportSent,
  getSettlementSummary,
  getGameSettlement,
  getWrapUpGameSettlement,
  shareFor,
  isGameParticipant,
  isGamePayer,
  lineupNamesFromSnapshot,
} from "~/lib/settlement.server";
import { PATCH as setConfig } from "~/pages/api/events/[id]/payments/config";
import { GET as getSummary, PUT as settle, DELETE as unsettle } from "~/pages/api/events/[id]/payments/settlement";
import { PUT as bulkSettle } from "~/pages/api/events/[id]/payments/settlement/bulk";
import { POST as selfReport } from "~/pages/api/events/[id]/payments/settlement/self-report";
import { GET as getCurrentGame } from "~/pages/api/events/[id]/payments/game";
import { PUT as setCost } from "~/pages/api/events/[id]/cost";
import { PATCH as patchHistory } from "~/pages/api/events/[id]/history/[historyId]";

function ctx(params: Record<string, string>, body?: unknown, method = "GET") {
  const request = new Request("http://localhost/api/test", {
    method: body !== undefined ? method : "GET",
    headers: { "content-type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { request, params } as any;
}

async function seedEvent(opts: { players?: string[]; cost?: number; ownerId?: string } = {}) {
  const ownerId = opts.ownerId ?? "owner-settlement";
  await prisma.user.upsert({
    where: { id: ownerId },
    update: {},
    create: { id: ownerId, name: "Owner", email: `${ownerId}@test.com` },
  });
  const event = await prisma.event.create({
    data: {
      title: "Settlement Event",
      location: "Pitch",
      dateTime: new Date(Date.now() - 3600_000),
      maxPlayers: 10,
      ownerId,
    },
  });
  const game = await prisma.game.create({ data: { eventId: event.id, dateTime: event.dateTime, status: "upcoming" } });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });

  const names = opts.players ?? ["Ana", "Bruno", "Carla"];
  for (let i = 0; i < names.length; i++) {
    const ep = await prisma.eventPlayer.create({
      data: { eventId: event.id, name: names[i], userId: null },
    });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: ep.id, order: i },
    });
  }

  if (opts.cost !== undefined) {
    await prisma.eventCost.create({
      data: { eventId: event.id, totalAmount: opts.cost, currency: "EUR" },
    });
  }

  return { event, game };
}

async function linkUser(name: string, userId: string) {
  await prisma.user.upsert({
    where: { id: userId },
    create: { id: userId, name, email: `${userId}@test.com`, emailVerified: false },
    update: {},
  });
  const ep = await prisma.eventPlayer.findFirstOrThrow({ where: { name } });
  await prisma.eventPlayer.update({ where: { id: ep.id }, data: { userId } });
}

beforeEach(async () => {
  mockGetSession.mockResolvedValue(null);
  vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: null });
  vi.mocked(fireWebhooks).mockClear();
  await resetRateLimitStore();
  await resetApiRateLimitStore();
  await prisma.gamePayment.deleteMany();
  await prisma.walletTransaction.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.player.deleteMany();
  await prisma.rsvp.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("shareFor", () => {
  it("splits total across participants (payer + no-shows count)", () => {
    expect(shareFor(60, 3)).toBe(20);
    expect(shareFor(60, 0)).toBe(0);
    expect(shareFor(10, 3)).toBe(3.33);
  });

  it("uses maxPlayers (required slots) as the denominator — not the current roster size", () => {
    // 50 total, 5-5 game (10 required), only 3 signed up → €5 each, not 50/3.
    expect(shareFor(50, 3, 10)).toBe(5);
    expect(shareFor(50, 8, 10)).toBe(5);
    expect(shareFor(60, 3, 2)).toBe(30); // bench doesn't lower the share
    expect(shareFor(50, 0, 10)).toBe(0);
  });
});

describe("effectiveGameCost overrides", () => {
  it("per-game cost override wins over the EventCost template", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await prisma.game.update({ where: { id: game.id }, data: { costTotalAmount: 90, costCurrency: "USD" } });
    await syncGamePayments(game.id, event.id);
    const rows = await prisma.gamePayment.findMany({ where: { gameId: game.id } });
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.amount === 9)).toBe(true); // 90 / maxPlayers(10)
  });

  it("no cost → no payment rows", async () => {
    const { event, game } = await seedEvent();
    await syncGamePayments(game.id, event.id);
    expect(await prisma.gamePayment.count({ where: { gameId: game.id } })).toBe(0);
  });

  it("untracked mode → no rows even with a cost", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await setPaymentConfig(event.id, game.id, { mode: "untracked" });
    await syncGamePayments(game.id, event.id);
    expect(await prisma.gamePayment.count({ where: { gameId: game.id } })).toBe(0);
  });
});

describe("syncGamePayments", () => {
  it("creates a pending row per participant at the share", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);

    const rows = await prisma.gamePayment.findMany({ where: { gameId: game.id }, orderBy: { playerName: "asc" } });
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.status === "pending")).toBe(true);
    expect(rows.every((r) => r.amount === 6)).toBe(true); // 60 / maxPlayers(10)
  });

  it("splits by maxPlayers, not the current roster size (3 of 10 → 50/10 each)", async () => {
    const { event, game } = await seedEvent({ cost: 50 }); // 3 players, maxPlayers 10
    await syncGamePayments(game.id, event.id);
    const rows = await prisma.gamePayment.findMany({ where: { gameId: game.id } });
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.amount === 5)).toBe(true); // 50 / 10, not 50 / 3
  });

  it("auto-settles the payer's own row", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });

    const anaRow = await prisma.gamePayment.findFirstOrThrow({ where: { gameId: game.id, eventPlayerId: ana.id } });
    expect(anaRow.status).toBe("paid");
    expect(anaRow.method).toBe("payer");

    const others = await prisma.gamePayment.findMany({ where: { gameId: game.id, status: "pending" } });
    expect(others).toHaveLength(2);
  });

  it("credits the payer's own share and moves the credit with the role", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await linkUser("Ana", "ana-settlement");
    await linkUser("Bruno", "bruno-settlement");
    await syncGamePayments(game.id, event.id);

    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    const bruno = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Bruno" } });

    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });
    expect((await getOutstandingBalance(event.id, "Ana")).amount).toBe(0);
    expect((await getOutstandingBalance(event.id, "Bruno")).amount).toBe(6);

    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: bruno.id });
    expect((await getOutstandingBalance(event.id, "Ana")).amount).toBe(6);
    expect((await getOutstandingBalance(event.id, "Bruno")).amount).toBe(0);
  });

  it("creates rows when switching untracked → tracked in one call", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await setPaymentConfig(event.id, game.id, { mode: "untracked" });
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });

    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });

    const rows = await prisma.gamePayment.findMany({ where: { gameId: game.id } });
    expect(rows).toHaveLength(3);
    const anaRow = rows.find((r) => r.eventPlayerId === ana.id);
    expect(anaRow!.status).toBe("paid");
    expect(anaRow!.method).toBe("payer");
  });

  it("reverses the charge debits and payer credit when the game goes untracked", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await linkUser("Ana", "ana-settlement");
    await linkUser("Bruno", "bruno-settlement");
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });

    await setPaymentConfig(event.id, game.id, { mode: "untracked" });

    expect((await getOutstandingBalance(event.id, "Ana")).amount).toBe(0);
    expect((await getOutstandingBalance(event.id, "Bruno")).amount).toBe(0);
    expect(await prisma.walletTransaction.count({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "per_game_share" },
    })).toBe(0);
    expect(await prisma.walletTransaction.count({
      where: { eventId: event.id, eventInstanceId: game.id, markedById: "payer-auto" },
    })).toBe(0);
  });

  it("treats a stood-down payer as Vacant in every money surface", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await linkUser("Ana", "ana-settlement");
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });
    await prisma.user.update({
      where: { id: "ana-settlement" },
      data: {
        paymentDetails: JSON.stringify([{ type: "mbway", value: "912345678" }]),
        sharePaymentDetails: true,
      },
    });
    await prisma.game.update({ where: { id: game.id }, data: { payerStoodDownAt: new Date() } });

    const summary = await getSettlementSummary(event.id, { role: "owner" });
    expect(summary.games[0]?.payerName).toBeNull();
    expect(summary.people.some((p) => p.name === "Ana" && p.owedToAmount > 0)).toBe(false);

    const current = await getGameSettlement(event.id, game.id);
    expect(current!.payerName).toBeNull();
    expect(current!.payerIsPlayer).toBe(false);

    const details = await resolvePaymentDetails(event.id, game.id);
    expect(details.source).not.toBe("payer");
  });

  it("does nothing for a cancelled game, so a reversal is never un-archived", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const archivedAt = new Date();
    await prisma.gamePayment.updateMany({ where: { gameId: game.id }, data: { archivedAt } });
    await prisma.game.update({ where: { id: game.id }, data: { status: "cancelled" } });

    await syncGamePayments(game.id, event.id);

    const rows = await prisma.gamePayment.findMany({ where: { gameId: game.id } });
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.archivedAt !== null)).toBe(true);
  });

  it("charges team-assigned participants even when their queue order is past the bench", async () => {
    // Moving a bench player onto a team leaves their join order past maxPlayers.
    // When no frozen lineup is available, team membership is the authoritative
    // "who played" signal — order alone would silently drop them from the roll.
    const { event, game } = await seedEvent({ players: ["Alice", "Bob", "Cara", "Dan"], cost: 20 });
    await prisma.event.update({ where: { id: event.id }, data: { maxPlayers: 2 } });
    const eps = await prisma.eventPlayer.findMany({
      where: { eventId: event.id, name: { in: ["Cara", "Dan"] } },
    });
    await prisma.gameParticipant.updateMany({
      where: { gameId: game.id, eventPlayerId: { in: eps.map((e) => e.id) } },
      data: { team: "Gunas", slot: 0 },
    });

    await syncGamePayments(game.id, event.id);

    const active = await prisma.gamePayment.findMany({
      where: { gameId: game.id, archivedAt: null },
      orderBy: { playerName: "asc" },
    });
    expect(active.map((r) => r.playerName)).toEqual(["Cara", "Dan"]);
  });

  it("banner names the same players as the charged roll when a bench player moved onto a team", async () => {
    // The roll gained the team-membership branch but the banner still stopped at
    // the order-only fallback, so in the state #1714 was written for the durable
    // roll charged Cara/Dan while the banner listed Alice/Bob.
    const { event, game } = await seedEvent({ players: ["Alice", "Bob", "Cara", "Dan"], cost: 20 });
    await prisma.event.update({ where: { id: event.id }, data: { maxPlayers: 2 } });
    const eps = await prisma.eventPlayer.findMany({
      where: { eventId: event.id, name: { in: ["Cara", "Dan"] } },
    });
    await prisma.gameParticipant.updateMany({
      where: { gameId: game.id, eventPlayerId: { in: eps.map((e) => e.id) } },
      data: { team: "Gunas", slot: 0 },
    });

    await syncGamePayments(game.id, event.id);

    const charged = await prisma.gamePayment.findMany({
      where: { gameId: game.id, archivedAt: null },
      orderBy: { playerName: "asc" },
    });
    const banner = await getGameSettlement(event.id, game.id);

    expect(charged.map((r) => r.playerName)).toEqual(["Cara", "Dan"]);
    expect(banner!.rows.map((r) => r.name).sort()).toEqual(charged.map((r) => r.playerName));
  });

  it("keeps the queue-order fallback before teams are drawn (no lineup, no team)", async () => {
    const { event, game } = await seedEvent({ players: ["Alice", "Bob", "Cara", "Dan"], cost: 20 });
    await prisma.event.update({ where: { id: event.id }, data: { maxPlayers: 2 } });

    await syncGamePayments(game.id, event.id);

    const charged = await prisma.gamePayment.findMany({
      where: { gameId: game.id, archivedAt: null },
      orderBy: { playerName: "asc" },
    });
    const banner = await getGameSettlement(event.id, game.id);

    expect(charged.map((r) => r.playerName)).toEqual(["Alice", "Bob"]);
    expect(banner!.rows.map((r) => r.name)).toEqual(["Alice", "Bob"]);
  });

  it("archives rows for participants who leave", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await prisma.gameParticipant.updateMany({
      where: { gameId: game.id, eventPlayerId: ana.id },
      data: { archivedAt: new Date() },
    });
    await syncGamePayments(game.id, event.id);

    const active = await prisma.gamePayment.findMany({ where: { gameId: game.id, archivedAt: null } });
    const archived = await prisma.gamePayment.findMany({ where: { gameId: game.id, archivedAt: { not: null } } });
    expect(active).toHaveLength(2);
    expect(archived).toHaveLength(1);
    expect(active.every((r) => r.amount === 6)).toBe(true); // 60 / maxPlayers(10) — roster shrink doesn't change it
  });
});

describe("setPaymentConfig", () => {
  it("untracked clears rows and removes the payer", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });

    await setPaymentConfig(event.id, game.id, { mode: "untracked" });
    const g = await prisma.game.findUniqueOrThrow({ where: { id: game.id } });
    expect(g.paymentMode).toBe("untracked");
    expect(g.payerEventPlayerId).toBeNull();
    expect(await prisma.gamePayment.count({ where: { gameId: game.id } })).toBe(0);
  });

  it("allows tracked without a payer (awaiting-payer state) and clears the payer", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });

    await setPaymentConfig(event.id, game.id, { mode: "tracked" });
    const g = await prisma.game.findUniqueOrThrow({ where: { id: game.id } });
    expect(g.paymentMode).toBe("tracked");
    expect(g.payerEventPlayerId).toBeNull();
    expect(g.payerExternalName).toBeNull();
    // Clearing the payer reverts their auto-settled row.
    const anaRow = await prisma.gamePayment.findFirstOrThrow({ where: { gameId: game.id, eventPlayerId: ana.id } });
    expect(anaRow.status).toBe("pending");
  });

  it("rejects both a player and an external payer at once", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await expect(setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id, payerExternalName: "Venue" }))
      .rejects.toThrow(/at most one payer/);
  });

  it("accepts an external payer name", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerExternalName: "Venue Staff" });
    const g = await prisma.game.findUniqueOrThrow({ where: { id: game.id } });
    expect(g.payerExternalName).toBe("Venue Staff");
    expect(g.paymentMode).toBe("tracked");
  });

  it("reverts the old player-payer's auto-paid row when the payer changes", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    const bruno = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Bruno" } });

    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });
    const anaRow = await prisma.gamePayment.findFirstOrThrow({ where: { gameId: game.id, eventPlayerId: ana.id } });
    expect(anaRow.status).toBe("paid");
    expect(anaRow.method).toBe("payer");

    // Switch payer to Bruno → Ana reverts to pending debtor.
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: bruno.id });
    const anaAfter = await prisma.gamePayment.findFirstOrThrow({ where: { gameId: game.id, eventPlayerId: ana.id } });
    const brunoAfter = await prisma.gamePayment.findFirstOrThrow({ where: { gameId: game.id, eventPlayerId: bruno.id } });
    expect(anaAfter.status).toBe("pending");
    expect(anaAfter.method).toBeNull();
    expect(brunoAfter.status).toBe("paid");
    expect(brunoAfter.method).toBe("payer");

    // Switch to an external payer → Bruno also reverts to pending.
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerExternalName: "Venue" });
    const brunoExternal = await prisma.gamePayment.findFirstOrThrow({ where: { gameId: game.id, eventPlayerId: bruno.id } });
    expect(brunoExternal.status).toBe("pending");
    expect(brunoExternal.method).toBeNull();
  });

  it("treats a blank external payer name as awaiting-payer (clears payer)", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });

    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerExternalName: "  " });
    const g = await prisma.game.findUniqueOrThrow({ where: { id: game.id } });
    expect(g.payerEventPlayerId).toBeNull();
    expect(g.payerExternalName).toBeNull();
  });

  it("rejects a payer from a different event", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    const other = await prisma.event.create({ data: { title: "Other", location: "X", dateTime: new Date() } });
    const otherPlayer = await prisma.eventPlayer.create({ data: { eventId: other.id, name: "Z" } });
    await expect(setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: otherPlayer.id }))
      .rejects.toThrow(/not a participant/);
  });
});

describe("settleShare + ledger dual-write", () => {
  it("marks paid and writes a payment_received ledger credit at the share", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });

    await settleShare(event.id, game.id, ana.id, "owner-settlement");

    const row = await prisma.gamePayment.findUniqueOrThrow({ where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: ana.id } } });
    expect(row.status).toBe("paid");
    expect(row.markedBy).toBe("owner-settlement");

    const tx = await prisma.walletTransaction.findFirstOrThrow({ where: { eventId: event.id, reason: "payment_received" } });
    expect(tx.amountCents).toBe(600); // €6 = 60 / maxPlayers(10)
    expect(tx.statusAfter).toBe("paid");
  });

  it("reverts a settled share and removes the ledger credit", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });

    await settleShare(event.id, game.id, ana.id, "owner-settlement");
    expect(await prisma.walletTransaction.count({ where: { eventId: event.id, reason: "payment_received" } })).toBe(1);

    await unsettleShare(event.id, game.id, ana.id);

    const row = await prisma.gamePayment.findUniqueOrThrow({ where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: ana.id } } });
    expect(row.status).toBe("pending");
    expect(row.paidAt).toBeNull();
    expect(await prisma.walletTransaction.count({ where: { eventId: event.id, reason: "payment_received" } })).toBe(0);
  });

  it("rejects reverting the payer's auto-settled share", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });

    await expect(unsettleShare(event.id, game.id, ana.id)).rejects.toThrow(/auto-settled/);
  });
});

describe("bulkSettleGame", () => {
  it("settles every debtor share", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });

    const updated = await bulkSettleGame(event.id, game.id, "owner-settlement");
    expect(updated).toBe(2);
    const pending = await prisma.gamePayment.count({ where: { gameId: game.id, status: { not: "paid" } } });
    expect(pending).toBe(0);
  });
});

describe("bulkUnsettleGame", () => {
  it("reverts settled shares", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });
    await bulkSettleGame(event.id, game.id, "owner-settlement");

    const payments = await prisma.gamePayment.findMany({ where: { gameId: game.id } });
    const ids = payments.map((p) => p.eventPlayerId);
    const reverted = await bulkUnsettleGame(event.id, game.id, ids);
    expect(reverted).toBeGreaterThan(0);
  });
});

describe("selfReportSent", () => {
  it("moves pending → sent", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await selfReportSent(game.id, ana.id);
    const row = await prisma.gamePayment.findUniqueOrThrow({ where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: ana.id } } });
    expect(row.status).toBe("sent");
  });
});

describe("getSettlementSummary (privacy)", () => {
  it("manager sees debtor names and all people", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });

    const s = await getSettlementSummary(event.id, { role: "owner", userId: "owner-settlement" });
    expect(s.games).toHaveLength(1);
    expect(s.games[0].debtorNames.sort()).toEqual(["Bruno", "Carla"]);
    expect(s.games[0].payerName).toBe("Ana");
    expect(s.totals.totalOwedTo).toBe(12); // Bruno + Carla owe €6 each
    expect(s.people.some((p) => p.name === "Ana" && p.isPayer)).toBe(true);
  });

  it("player sees receivers + own debt only, no other debtor names", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });
    await linkUser("Bruno", "user-bruno");

    const s = await getSettlementSummary(event.id, { role: "player", userId: "user-bruno" });
    expect(s.games[0].debtorNames).toEqual([]);
    const brunoPerson = s.people.find((p) => p.name === "Bruno");
    expect(brunoPerson?.owedAmount).toBe(6); // 60 / maxPlayers(10)
    expect(brunoPerson?.isPayer).toBe(false);
    const anaPerson = s.people.find((p) => p.name === "Ana");
    expect(anaPerson?.isPayer).toBe(true);
    // Carla (another debtor) must not appear for Bruno.
    expect(s.people.some((p) => p.name === "Carla")).toBe(false);
  });

  it("settled games drop off the page", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });
    await bulkSettleGame(event.id, game.id, "owner-settlement");

    const s = await getSettlementSummary(event.id, { role: "owner", userId: "owner-settlement" });
    expect(s.games).toHaveLength(0);
    expect(s.totals.unsettledGames).toBe(0);
  });

  it("untracked games are excluded from the summary", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await setPaymentConfig(event.id, game.id, { mode: "untracked" });
    const s = await getSettlementSummary(event.id, { role: "owner", userId: "owner-settlement" });
    expect(s.games).toHaveLength(0);
    expect(s.people).toHaveLength(0);
  });

  it("external payer appears as a receiver", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerExternalName: "Venue" });
    const s = await getSettlementSummary(event.id, { role: "owner", userId: "owner-settlement" });
    const venue = s.people.find((p) => p.name === "Venue");
    expect(venue?.isPayer).toBe(true);
    expect(venue?.isPlayer).toBe(false);
    expect(venue?.owedToAmount).toBe(18); // 3 debtors × €6 = 60 / maxPlayers(10)
  });

  it("flags the game as the viewer's to settle when the viewer is the payer (#1236)", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });
    await linkUser("Ana", "user-ana");

    const s = await getSettlementSummary(event.id, { role: "player", userId: "user-ana" });
    expect(s.games[0].viewerIsPayer).toBe(true);
  });

  it("does not flag the game for a viewer who is not the payer (#1236)", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });
    await linkUser("Bruno", "user-bruno");

    const s = await getSettlementSummary(event.id, { role: "player", userId: "user-bruno" });
    expect(s.games[0].viewerIsPayer).toBe(false);
  });

  it("the player-payer sees every unpaid row and debtor name, so they can settle each one", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });
    await linkUser("Ana", "user-ana");

    const s = await getSettlementSummary(event.id, { role: "player", userId: "user-ana" });
    const pending = s.games[0].rows.filter((r) => r.status === "pending");
    expect(pending.map((r) => r.name).sort()).toEqual(["Bruno", "Carla"]);
    expect(s.games[0].debtorNames.sort()).toEqual(["Bruno", "Carla"]);
  });

  it("a non-payer player still sees only their own row", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });
    await linkUser("Bruno", "user-bruno");

    const s = await getSettlementSummary(event.id, { role: "player", userId: "user-bruno" });
    expect(s.games[0].rows.map((r) => r.name)).toEqual(["Bruno"]);
  });

  it("a payer who stood down loses the debtor rows", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });
    await linkUser("Ana", "user-ana");
    await prisma.game.update({ where: { id: game.id }, data: { payerStoodDownAt: new Date() } });

    const s = await getSettlementSummary(event.id, { role: "player", userId: "user-ana" });
    expect(s.games[0].viewerIsPayer).toBe(false);
    expect(s.games[0].rows.map((r) => r.name)).not.toContain("Bruno");
  });
});

describe("getSettlementSummary excludes cancelled and future games", () => {
  it("excludes a cancelled game", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });
    await prisma.game.update({ where: { id: game.id }, data: { status: "cancelled" } });

    const s = await getSettlementSummary(event.id, { role: "owner", userId: "owner-settlement" });
    expect(s.games).toHaveLength(0);
    expect(s.totals.unsettledGames).toBe(0);
  });

  it("excludes a future (upcoming) game but keeps a past game", async () => {
    const { event, game } = await seedEvent({ cost: 60 }); // past upcoming game
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });

    // A future recurrence with pending payments must NOT appear.
    const futureGame = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() + 7 * 24 * 3600_000), status: "upcoming" },
    });
    for (const name of ["Ana", "Bruno", "Carla"]) {
      const ep = await prisma.eventPlayer.findFirstOrThrow({ where: { name } });
      await prisma.gameParticipant.create({ data: { gameId: futureGame.id, eventPlayerId: ep.id, order: 0 } });
    }
    await syncGamePayments(futureGame.id, event.id);

    const s = await getSettlementSummary(event.id, { role: "owner", userId: "owner-settlement" });
    expect(s.games).toHaveLength(1);
    expect(s.games[0].gameId).toBe(game.id);
  });
});

describe("spec alignment", () => {
  it("shares by maxPlayers — bench overflow doesn't lower the per-player price", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await prisma.event.update({ where: { id: event.id }, data: { maxPlayers: 2 } });
    await syncGamePayments(game.id, event.id);
    const rows = await prisma.gamePayment.findMany({ where: { gameId: game.id } });
    expect(rows).toHaveLength(2); // only the 2 starting slots are charged
    expect(rows.every((r) => r.amount === 30)).toBe(true); // 60 / maxPlayers(2)
  });

  it("freezes a played game's share amounts (cost override does not rewrite them)", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id); // 3 rows @ €6 (60 / maxPlayers 10)
    await prisma.game.update({ where: { id: game.id }, data: { status: "played", costTotalAmount: 90 } });
    await syncGamePayments(game.id, event.id);

    const rows = await prisma.gamePayment.findMany({ where: { gameId: game.id, archivedAt: null } });
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.amount === 6)).toBe(true); // frozen — not recomputed to 9
  });

  it("charges a played game's newly added player at the frozen share, not today's cost", async () => {
    const { event, game } = await seedEvent({ cost: 20, players: ["Ana", "Bruno", "Cara", "Dan"] });
    await prisma.event.update({ where: { id: event.id }, data: { maxPlayers: 2 } });
    await syncGamePayments(game.id, event.id); // Ana + Bruno @ €10 (20 / maxPlayers 2)

    await prisma.game.update({ where: { id: game.id }, data: { status: "played" } });
    const beforeRows = await prisma.gamePayment.findMany({
      where: { gameId: game.id, archivedAt: null },
      orderBy: { playerName: "asc" },
      select: { playerName: true, amount: true },
    });
    const beforeDebits = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "per_game_share", direction: "debit" },
      orderBy: { userId: "asc" },
      select: { userId: true, amountCents: true },
    });
    expect(beforeRows).toHaveLength(2);
    expect(beforeRows.every((r) => r.amount === 10)).toBe(true);

    // An organizer corrects the price after the game.
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });
    const costRes = await setCost(ctx({ id: event.id }, { totalAmount: 30, currency: "EUR" }, "PUT"));
    expect(costRes.status).toBe(200);

    // A teams edit moves bench player Cara onto a team, re-running the sync.
    const snapshot = [
      { team: "Reds", players: [{ name: "Ana", order: 0 }, { name: "Bruno", order: 1 }] },
      { team: "Blues", players: [{ name: "Cara", order: 0 }] },
    ];
    const patchRes = await patchHistory(
      ctx({ id: event.id, historyId: game.id }, { teamsSnapshot: snapshot }, "PATCH"),
    );
    expect(patchRes.status).toBe(200);

    const active = await prisma.gamePayment.findMany({
      where: { gameId: game.id, archivedAt: null },
      orderBy: { playerName: "asc" },
      select: { playerName: true, amount: true },
    });
    expect(active.map((r) => r.playerName)).toEqual(["Ana", "Bruno", "Cara"]);
    expect(active.every((r) => r.amount === 10)).toBe(true); // frozen at 20 / 2, not 30 / 2

    // The fix cannot re-price a settled game: existing rows and debits are untouched.
    for (const row of beforeRows) {
      expect(active.find((r) => r.playerName === row.playerName)).toMatchObject({ amount: row.amount });
    }
    const afterDebits = await prisma.walletTransaction.findMany({
      where: { eventId: event.id, eventInstanceId: game.id, reason: "per_game_share", direction: "debit" },
      orderBy: { userId: "asc" },
      select: { userId: true, amountCents: true },
    });
    for (const debit of beforeDebits) expect(afterDebits).toContainEqual(debit);
    expect(
      await prisma.walletTransaction.count({
        where: { eventId: event.id, eventInstanceId: game.id, reason: "cost_adjustment" },
      }),
    ).toBe(0);
  });

  it("ignores an archived row's stale amount when charging a played game's new player", async () => {
    const { event, game } = await seedEvent({ cost: 20, players: ["Ana", "Bruno", "Cara"] });
    await prisma.event.update({ where: { id: event.id }, data: { maxPlayers: 2 } });
    await syncGamePayments(game.id, event.id); // Ana + Bruno @ €10

    // Bruno is the only starter now, so Ana's row is archived pre-game.
    const bruno = await prisma.eventPlayer.findFirstOrThrow({ where: { eventId: event.id, name: "Bruno" } });
    await prisma.gameParticipant.update({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: bruno.id } },
      data: { team: "Reds" },
    });
    await syncGamePayments(game.id, event.id);
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });
    const costRes = await setCost(ctx({ id: event.id }, { totalAmount: 30, currency: "EUR" }, "PUT"));
    expect(costRes.status).toBe(200); // Bruno's active row becomes €15, Ana's archived row stays €10

    await prisma.game.update({ where: { id: game.id }, data: { status: "played" } });
    const snapshot = [
      { team: "Reds", players: [{ name: "Bruno", order: 0 }] },
      { team: "Blues", players: [{ name: "Cara", order: 0 }] },
    ];
    const patchRes = await patchHistory(
      ctx({ id: event.id, historyId: game.id }, { teamsSnapshot: snapshot }, "PATCH"),
    );
    expect(patchRes.status).toBe(200);

    const active = await prisma.gamePayment.findMany({
      where: { gameId: game.id, archivedAt: null },
      orderBy: { playerName: "asc" },
      select: { playerName: true, amount: true },
    });
    expect(active.map((r) => r.playerName)).toEqual(["Bruno", "Cara"]);
    expect(active.every((r) => r.amount === 15)).toBe(true); // not Ana's stale archived €10
  });

  it("charges a played game's new player the base amount of a heterogeneous roll", async () => {
    const { event, game } = await seedEvent({ cost: 20, players: ["Ana", "Bruno", "Cara"] });
    await prisma.event.update({ where: { id: event.id }, data: { maxPlayers: 2 } });
    await syncGamePayments(game.id, event.id); // Ana + Bruno @ €10
    await prisma.game.update({ where: { id: game.id }, data: { status: "played" } });

    // The organizer waives Ana to €0, then adds bench player Cara to the teams.
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });
    const waived = [{ playerName: "Ana", amount: 0, status: "paid" }, { playerName: "Bruno", amount: 10, status: "pending" }];
    const paidRes = await patchHistory(
      ctx({ id: event.id, historyId: game.id }, { paymentsSnapshot: waived }, "PATCH"),
    );
    expect(paidRes.status).toBe(200);

    const snapshot = [
      { team: "Reds", players: [{ name: "Ana", order: 0 }, { name: "Bruno", order: 1 }] },
      { team: "Blues", players: [{ name: "Cara", order: 0 }] },
    ];
    const patchRes = await patchHistory(
      ctx({ id: event.id, historyId: game.id }, { teamsSnapshot: snapshot }, "PATCH"),
    );
    expect(patchRes.status).toBe(200);

    const active = await prisma.gamePayment.findMany({
      where: { gameId: game.id, archivedAt: null },
      orderBy: { playerName: "asc" },
      select: { playerName: true, amount: true },
    });
    expect(active.map((r) => r.playerName)).toEqual(["Ana", "Bruno", "Cara"]);
    expect(active.find((r) => r.playerName === "Cara")!.amount).toBe(10); // base share, not Ana's €0
  });

  it("charges a played game's new player the base share when most of the roll was waived", async () => {
    const { event, game } = await seedEvent({ cost: 30, players: ["Ana", "Bruno", "Dan", "Cara"] });
    await prisma.event.update({ where: { id: event.id }, data: { maxPlayers: 3 } });
    await syncGamePayments(game.id, event.id); // Ana + Bruno + Dan @ €10
    await prisma.game.update({ where: { id: game.id }, data: { status: "played" } });

    // The organizer waives two of the three players to €0, so the roll is
    // [0, 0, 10]. The waiver majority must not set the newcomer's price.
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });
    const waived = [
      { playerName: "Ana", amount: 0, status: "paid" },
      { playerName: "Bruno", amount: 0, status: "paid" },
      { playerName: "Dan", amount: 10, status: "pending" },
    ];
    const paidRes = await patchHistory(
      ctx({ id: event.id, historyId: game.id }, { paymentsSnapshot: waived }, "PATCH"),
    );
    expect(paidRes.status).toBe(200);

    const snapshot = [
      { team: "Reds", players: [{ name: "Ana", order: 0 }, { name: "Bruno", order: 1 }, { name: "Dan", order: 2 }] },
      { team: "Blues", players: [{ name: "Cara", order: 0 }] },
    ];
    const patchRes = await patchHistory(
      ctx({ id: event.id, historyId: game.id }, { teamsSnapshot: snapshot }, "PATCH"),
    );
    expect(patchRes.status).toBe(200);

    const active = await prisma.gamePayment.findMany({
      where: { gameId: game.id, archivedAt: null },
      orderBy: { playerName: "asc" },
      select: { playerName: true, amount: true },
    });
    expect(active.map((r) => r.playerName)).toEqual(["Ana", "Bruno", "Cara", "Dan"]);
    expect(active.find((r) => r.playerName === "Cara")!.amount).toBe(10); // base share, not the waived €0
  });

  it("falls back to the history snapshot's base amount when the played game has no roll rows", async () => {
    const { event, game } = await seedEvent({ cost: 20, players: ["Ana", "Bruno"] });
    await prisma.event.update({ where: { id: event.id }, data: { maxPlayers: 2 } });
    await prisma.game.update({ where: { id: game.id }, data: { status: "played" } });
    await prisma.eventCost.update({ where: { eventId: event.id }, data: { totalAmount: 30 } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: game.dateTime,
        teamOneName: "Reds",
        teamTwoName: "Blues",
        teamsSnapshot: JSON.stringify([
          { team: "Reds", players: [{ name: "Ana", order: 0 }, { name: "Bruno", order: 1 }] },
          { team: "Blues", players: [] },
        ]),
        paymentsSnapshot: JSON.stringify([
          { playerName: "Ana", amount: 0, status: "paid" },
          { playerName: "Bruno", amount: 10, status: "pending" },
        ]),
      },
    });

    await syncGamePayments(game.id, event.id);

    const rows = await prisma.gamePayment.findMany({
      where: { gameId: game.id, archivedAt: null },
      orderBy: { playerName: "asc" },
      select: { playerName: true, amount: true },
    });
    expect(rows.map((r) => r.playerName)).toEqual(["Ana", "Bruno"]);
    expect(rows.every((r) => r.amount === 10)).toBe(true); // frozen snapshot €10, not today's €15
  });

  it("does not leak other debtors' rows to a player", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });
    await linkUser("Bruno", "user-bruno");

    const s = await getSettlementSummary(event.id, { role: "player", userId: "user-bruno" });
    expect(s.games[0].rows.map((r) => r.name)).toEqual(["Bruno"]); // only own row
    expect(s.games[0].debtorNames).toEqual([]);
  });

  it("settleShare rejects double-settling an already-paid share", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await settleShare(event.id, game.id, ana.id, "owner-settlement");
    await expect(settleShare(event.id, game.id, ana.id, "owner-settlement")).rejects.toThrow(/already settled/);
    expect(await prisma.walletTransaction.count({ where: { eventId: event.id, reason: "payment_received" } })).toBe(1);
  });

  it("settlement GET denies a logged-in non-participant", async () => {
    const { event } = await seedEvent({ cost: 60 });
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: false, isAdmin: false, session: null });
    mockGetSession.mockResolvedValue({ user: { id: "stranger", name: "Stranger" } });
    const res = await getSummary(ctx({ id: event.id }));
    expect(res.status).toBe(403);
  });

  it("payments/game GET denies a logged-in non-participant", async () => {
    const { event } = await seedEvent({ cost: 60 });
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: false, isAdmin: false, session: null });
    mockGetSession.mockResolvedValue({ user: { id: "stranger", name: "Stranger" } });
    const res = await getCurrentGame(ctx({ id: event.id }));
    expect(res.status).toBe(403);
  });
});

describe("error paths", () => {
  it("settleShare rejects an unknown payment", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await expect(settleShare(event.id, game.id, "missing-id", "owner-settlement"))
      .rejects.toThrow(/Payment not found/);
  });

  it("selfReportSent rejects when not pending", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await settleShare(event.id, game.id, ana.id, "owner-settlement");
    await expect(selfReportSent(game.id, ana.id)).rejects.toThrow(/when status is pending/);
  });
});

describe("settlement API routes", () => {
  it("carries the Event's own currency, so a non-EUR Event never renders as EUR", async () => {
    // Every amount in the summary is bare (no symbol), so the response MUST carry
    // the currency — otherwise the surface falls back to EUR and a USD Event
    // displays "25.00€".
    const { event } = await seedEvent({ cost: 60 });
    await prisma.eventCost.update({ where: { eventId: event.id }, data: { currency: "USD" } });
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: null });

    const res = await getSummary(ctx({ id: event.id }));
    expect(res.status).toBe(200);
    expect((await res.json()).currency).toBe("USD");
  });

  it("defaults to EUR when the Event has no cost row at all", async () => {
    const { event } = await seedEvent();
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: null });

    const res = await getSummary(ctx({ id: event.id }));
    expect((await res.json()).currency).toBe("EUR");
  });

  it("GET requires authentication", async () => {
    // The route's decision flows through `checkOwnership` (via the shared
    // authorization seam), so the scenario must state it — the file's beforeEach
    // defaults to "is the owner", which is not this test's subject.
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: false, isAdmin: false, session: null });
    const { event } = await seedEvent();
    const res = await getSummary(ctx({ id: event.id }));
    expect(res.status).toBe(401);
  });

  it("PATCH config allows tracked without a payer (awaiting-payer)", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });
    const res = await setConfig(ctx({ id: event.id }, { gameId: game.id, mode: "tracked" }, "PATCH"));
    expect(res.status).toBe(200);
  });

  it("PATCH config sets an external payer and GET reflects it", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });

    const res = await setConfig(
      ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerExternalName: "Venue" }, "PATCH"),
    );
    expect(res.status).toBe(200);

    const summary = await getSummary(ctx({ id: event.id }));
    const json = await summary.json();
    expect(json.games[0].payerName).toBe("Venue");
    expect(json.games[0].payerIsPlayer).toBe(false);
  });

  it("PATCH config saves the chosen roster payer as the Event default when asked", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });

    const res = await setConfig(
      ctx(
        { id: event.id },
        { gameId: game.id, mode: "tracked", payerEventPlayerId: ana.id, saveAsDefault: true },
        "PATCH",
      ),
    );
    expect(res.status).toBe(200);

    const fresh = await prisma.event.findUniqueOrThrow({ where: { id: event.id } });
    expect(fresh.defaultPayerEventPlayerId).toBe(ana.id);
    expect(fresh.defaultPayerExternalName).toBeNull();
  });

  it("PATCH config saves an external payer as the Event default when asked", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });

    const res = await setConfig(
      ctx(
        { id: event.id },
        { gameId: game.id, mode: "tracked", payerExternalName: "Venue staff", saveAsDefault: true },
        "PATCH",
      ),
    );
    expect(res.status).toBe(200);

    const fresh = await prisma.event.findUniqueOrThrow({ where: { id: event.id } });
    expect(fresh.defaultPayerExternalName).toBe("Venue staff");
    expect(fresh.defaultPayerEventPlayerId).toBeNull();
  });

  it("PATCH config refuses to save both payer kinds as the Event default", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });

    const res = await setConfig(
      ctx(
        { id: event.id },
        {
          gameId: game.id,
          mode: "tracked",
          payerEventPlayerId: ana.id,
          payerExternalName: "Venue staff",
          saveAsDefault: true,
        },
        "PATCH",
      ),
    );
    expect(res.status).toBe(400);

    const fresh = await prisma.event.findUniqueOrThrow({ where: { id: event.id } });
    expect(fresh.defaultPayerEventPlayerId).toBeNull();
    expect(fresh.defaultPayerExternalName).toBeNull();
  });

  it("PATCH config only lets the owner save the Event default", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    mockGetSession.mockResolvedValue({ user: { id: "admin-settlement", name: "Admin" } });
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: false, isAdmin: true, session: null });

    const res = await setConfig(
      ctx(
        { id: event.id },
        { gameId: game.id, mode: "tracked", payerEventPlayerId: ana.id, saveAsDefault: true },
        "PATCH",
      ),
    );
    expect(res.status).toBe(403);

    const fresh = await prisma.event.findUniqueOrThrow({ where: { id: event.id } });
    expect(fresh.defaultPayerEventPlayerId).toBeNull();
    const gameAfter = await prisma.game.findUniqueOrThrow({ where: { id: game.id } });
    expect(gameAfter.payerEventPlayerId).toBeNull();
  });

  it("PUT settle marks a share paid", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });

    const res = await settle(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: ana.id }, "PUT"));
    expect(res.status).toBe(200);
    const row = await prisma.gamePayment.findUniqueOrThrow({ where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: ana.id } } });
    expect(row.status).toBe("paid");
  });

  it("POST self-report only works on own share", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    mockGetSession.mockResolvedValue({ user: { id: "user-bruno", name: "Bruno" } });
    await linkUser("Bruno", "user-bruno");
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });

    const forbidden = await selfReport(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: ana.id }, "POST"));
    expect(forbidden.status).toBe(403);

    const bruno = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Bruno" } });
    const ok = await selfReport(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: bruno.id }, "POST"));
    expect(ok.status).toBe(200);
  });

  it("bulk settle route settles a game", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });

    const res = await bulkSettle(ctx({ id: event.id }, { gameId: game.id }, "PUT"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.updated).toBe(3);
  });

  it("bulk settle route settles the current game and a past game of the same event", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const past = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() - 7 * 86400_000), status: "played" },
    });
    const players = await prisma.eventPlayer.findMany({ where: { eventId: event.id } });
    for (let i = 0; i < players.length; i++) {
      await prisma.gameParticipant.create({ data: { gameId: past.id, eventPlayerId: players[i].id, order: i } });
    }
    await syncGamePayments(past.id, event.id);
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });

    const currentRes = await bulkSettle(ctx({ id: event.id }, { gameId: game.id }, "PUT"));
    expect(currentRes.status).toBe(200);
    expect((await currentRes.json()).updated).toBe(3);

    const pastRes = await bulkSettle(ctx({ id: event.id }, { gameId: past.id }, "PUT"));
    expect(pastRes.status).toBe(200);
    expect((await pastRes.json()).updated).toBe(3);

    expect(await prisma.gamePayment.count({ where: { gameId: game.id, status: "paid" } })).toBe(3);
    expect(await prisma.gamePayment.count({ where: { gameId: past.id, status: "paid" } })).toBe(3);
  });

  it("bulk settle route rejects a gameId from another event and leaves that event's payments untouched", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    const victim = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    await syncGamePayments(victim.game.id, victim.event.id);
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });

    const res = await bulkSettle(ctx({ id: event.id }, { gameId: victim.game.id }, "PUT"));
    expect(res.status).toBe(400);

    const victimRows = await prisma.gamePayment.findMany({ where: { gameId: victim.game.id } });
    expect(victimRows).toHaveLength(3);
    expect(victimRows.every((r) => r.status === "pending")).toBe(true);
  });

  it("config route rejects a game from another event", async () => {
    const { event } = await seedEvent({ cost: 60 });
    const other = await prisma.event.create({ data: { title: "Other", location: "X", dateTime: new Date() } });
    const otherGame = await prisma.game.create({ data: { eventId: other.id, dateTime: new Date() } });
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });

    const res = await setConfig(
      ctx({ id: event.id }, { gameId: otherGame.id, mode: "tracked", payerExternalName: "X" }, "PATCH"),
    );
    expect(res.status).toBe(400);
  });

  it("config route rejects when no active game", async () => {
    const { event } = await seedEvent({ cost: 60 });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: null } });
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });
    const res = await setConfig(ctx({ id: event.id }, { mode: "tracked", payerExternalName: "X" }, "PATCH"));
    expect(res.status).toBe(400);
  });

  it("settle route rejects missing ids", async () => {
    const { event } = await seedEvent({ cost: 60 });
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });
    const res = await settle(ctx({ id: event.id }, { gameId: "", eventPlayerId: "" }, "PUT"));
    expect(res.status).toBe(400);
  });

  it("settlement GET returns 404 for a missing event", async () => {
    const res = await getSummary(ctx({ id: "does-not-exist" }));
    expect(res.status).toBe(404);
  });

  it("setting a cost creates payment rows for existing participants", async () => {
    const { event } = await seedEvent({ players: ["Ana", "Bruno"] }); // no cost yet
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });

    const res = await setCost(ctx({ id: event.id }, { totalAmount: 60, currency: "EUR" }, "PUT"));
    expect(res.status).toBe(200);

    const game = await prisma.game.findFirstOrThrow({ where: { eventId: event.id } });
    const rows = await prisma.gamePayment.findMany({ where: { gameId: game.id } });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.amount === 6)).toBe(true); // 60 / maxPlayers(10)
  });

  it("current-game settlement derives rows from participants (picker never empty)", async () => {
    const { event } = await seedEvent({ players: ["Ana", "Bruno"] }); // no cost, no payment rows
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });

    const res = await getCurrentGame(ctx({ id: event.id }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.hasCost).toBe(false);
    expect(json.rows.map((r: { name: string }) => r.name)).toEqual(["Ana", "Bruno"]);
    expect(json.rows.every((r: { status: string }) => r.status === "pending")).toBe(true);
  });
});

describe("game_payer_set webhook (#1359)", () => {
  /** A game that has already ended, with an event-level payment method. */
  async function seedEndedGameWithMethods() {
    const { event, game } = await seedEvent({ cost: 60 });
    await prisma.game.update({
      where: { id: game.id },
      data: { status: "played", dateTime: new Date(Date.now() - 86400_000) },
    });
    await prisma.eventCost.update({
      where: { eventId: event.id },
      data: { paymentMethods: JSON.stringify([{ type: "mbway", value: "912345678" }]) },
    });
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });
    return { event, game };
  }

  it("fires with who to pay, how to pay them, and the share", async () => {
    const { event, game } = await seedEndedGameWithMethods();
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });

    const res = await setConfig(
      ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerEventPlayerId: ana.id }, "PATCH"),
    );

    expect(res.status).toBe(200);
    expect(fireWebhooks).toHaveBeenCalledWith(
      event.id,
      "game_payer_set",
      expect.objectContaining({
        gameId: game.id,
        payerName: "Ana",
        payerEventPlayerId: ana.id,
        payerUserId: null,
        paymentMethods: [{ type: "mbway", value: "912345678" }],
        amountPerPlayer: 6, // 60 / maxPlayers(10)
        currency: "EUR",
      }),
    );
  });

  it("sends the payer's own shared details instead of the event's", async () => {
    const { event, game } = await seedEndedGameWithMethods();
    await linkUser("Ana", "user-ana-shared");
    await prisma.user.update({
      where: { id: "user-ana-shared" },
      data: {
        sharePaymentDetails: true,
        paymentDetails: JSON.stringify([{ type: "revolut_tag", value: "ana" }]),
      },
    });
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });

    await setConfig(
      ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerEventPlayerId: ana.id }, "PATCH"),
    );

    expect(fireWebhooks).toHaveBeenCalledWith(
      event.id,
      "game_payer_set",
      expect.objectContaining({ paymentMethods: [{ type: "revolut_tag", value: "ana" }] }),
    );
  });

  it("does not inherit the organizer account when the payer has not consented", async () => {
    const { event, game } = await seedEndedGameWithMethods();
    await linkUser("Ana", "user-ana-private");
    await prisma.user.update({
      where: { id: "user-ana-private" },
      data: {
        sharePaymentDetails: false,
        paymentDetails: JSON.stringify([{ type: "revolut_tag", value: "ana" }]),
      },
    });
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });

    await setConfig(
      ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerEventPlayerId: ana.id }, "PATCH"),
    );

    expect(fireWebhooks).toHaveBeenCalledWith(
      event.id,
      "game_payer_set",
      expect.objectContaining({ paymentMethods: [] }),
    );
  });

  it("tells the incoming payer they are collecting", async () => {
    const { event, game } = await seedEndedGameWithMethods();
    await linkUser("Ana", "user-ana-notified");
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });

    await setConfig(
      ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerEventPlayerId: ana.id }, "PATCH"),
    );

    const job = await prisma.notificationJob.findFirst({
      where: { eventId: event.id, type: "payer_assigned" },
      orderBy: { createdAt: "desc" },
    });
    expect(job).not.toBeNull();
    const payload = JSON.parse(job!.payload);
    expect(payload.recipientUserIds).toEqual(["user-ana-notified"]);
    expect(payload.key).toBe("payerAssignedBody");
    // The push must carry the same link the payer card uses, or the two can
    // drift and the tap lands nowhere (#1722).
    expect(payload.url).toBe(payerPaymentDetailsPath("user-ana-notified"));
  });

  it("tells the displaced payer who took over", async () => {
    const { event, game } = await seedEndedGameWithMethods();
    await linkUser("Ana", "user-ana-first");
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setConfig(
      ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerEventPlayerId: ana.id }, "PATCH"),
    );

    const other = await prisma.eventPlayer.findFirstOrThrow({ where: { name: { not: "Ana" } } });
    await linkUser(other.name, "user-other-takes");
    await setConfig(
      ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerEventPlayerId: other.id }, "PATCH"),
    );

    const job = await prisma.notificationJob.findFirst({
      where: { eventId: event.id, type: "payer_changed" },
      orderBy: { createdAt: "desc" },
    });
    expect(job).not.toBeNull();
    expect(JSON.parse(job!.payload).recipientUserIds).toEqual(["user-ana-first"]);
  });

  it("carries the payer's account id when the payer is linked", async () => {
    const { event, game } = await seedEndedGameWithMethods();
    await linkUser("Ana", "user-ana");
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });

    await setConfig(
      ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerEventPlayerId: ana.id }, "PATCH"),
    );

    expect(fireWebhooks).toHaveBeenCalledWith(
      event.id,
      "game_payer_set",
      expect.objectContaining({ payerEventPlayerId: ana.id, payerUserId: "user-ana" }),
    );
  });

  it("does not fire for a cancelled game", async () => {
    const { event, game } = await seedEndedGameWithMethods();
    await prisma.game.update({ where: { id: game.id }, data: { status: "cancelled" } });
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });

    const res = await setConfig(
      ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerEventPlayerId: ana.id }, "PATCH"),
    );

    expect(res.status).toBe(200);
    expect(fireWebhooks).not.toHaveBeenCalledWith(event.id, "game_payer_set", expect.anything());
  });

  it("fires before the game too, saying it has not ended, so the group hears who is collecting as it happens", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await prisma.game.update({
      where: { id: game.id },
      data: { status: "upcoming", dateTime: new Date(Date.now() + 86400_000) },
    });
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });

    const res = await setConfig(
      ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerEventPlayerId: ana.id }, "PATCH"),
    );

    expect(res.status).toBe(200);
    expect(fireWebhooks).toHaveBeenCalledWith(
      event.id,
      "game_payer_set",
      expect.objectContaining({ gameId: game.id, payerName: "Ana", gameEnded: false }),
    );
  });

  it("says the game has ended once it has", async () => {
    const { event, game } = await seedEndedGameWithMethods();
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });

    await setConfig(
      ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerEventPlayerId: ana.id }, "PATCH"),
    );

    expect(fireWebhooks).toHaveBeenCalledWith(
      event.id,
      "game_payer_set",
      expect.objectContaining({ gameEnded: true }),
    );
  });

  it("does not fire when the game has no payer (untracked)", async () => {
    const { event, game } = await seedEndedGameWithMethods();

    const res = await setConfig(
      ctx({ id: event.id }, { gameId: game.id, mode: "untracked" }, "PATCH"),
    );

    expect(res.status).toBe(200);
    expect(fireWebhooks).not.toHaveBeenCalledWith(event.id, "game_payer_set", expect.anything());
  });

  it("prefers the temporary payment-method override over the event methods", async () => {
    const { event, game } = await seedEndedGameWithMethods();
    await prisma.eventCost.update({
      where: { eventId: event.id },
      data: { tempPaymentMethods: JSON.stringify([{ type: "revolut_tag", value: "ana" }]) },
    });
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });

    await setConfig(
      ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerEventPlayerId: ana.id }, "PATCH"),
    );

    expect(fireWebhooks).toHaveBeenCalledWith(
      event.id,
      "game_payer_set",
      expect.objectContaining({ paymentMethods: [{ type: "revolut_tag", value: "ana" }] }),
    );
  });

  it("falls back to the event methods when the override is an empty string", async () => {
    const { event, game } = await seedEndedGameWithMethods();
    await prisma.eventCost.update({
      where: { eventId: event.id },
      data: { tempPaymentMethods: "" },
    });
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });

    await setConfig(
      ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerEventPlayerId: ana.id }, "PATCH"),
    );

    expect(fireWebhooks).toHaveBeenCalledWith(
      event.id,
      "game_payer_set",
      expect.objectContaining({ paymentMethods: [{ type: "mbway", value: "912345678" }] }),
    );
  });

  it("does not re-fire when the same payer is saved again", async () => {
    const { event, game } = await seedEndedGameWithMethods();
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    const body = { gameId: game.id, mode: "tracked", payerEventPlayerId: ana.id };

    await setConfig(ctx({ id: event.id }, body, "PATCH"));
    vi.mocked(fireWebhooks).mockClear();
    await setConfig(ctx({ id: event.id }, body, "PATCH"));

    expect(fireWebhooks).not.toHaveBeenCalledWith(event.id, "game_payer_set", expect.anything());
  });

  it("fires again when the payer changes on an ended game", async () => {
    const { event, game } = await seedEndedGameWithMethods();
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    const bruno = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Bruno" } });

    await setConfig(ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerEventPlayerId: ana.id }, "PATCH"));
    vi.mocked(fireWebhooks).mockClear();
    await setConfig(ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerEventPlayerId: bruno.id }, "PATCH"));

    expect(fireWebhooks).toHaveBeenCalledWith(
      event.id,
      "game_payer_set",
      expect.objectContaining({ payerName: "Bruno", payerEventPlayerId: bruno.id }),
    );
  });

  it("fires with an external payer and a null roster id", async () => {
    const { event, game } = await seedEndedGameWithMethods();

    await setConfig(
      ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerExternalName: "Venue" }, "PATCH"),
    );

    expect(fireWebhooks).toHaveBeenCalledWith(
      event.id,
      "game_payer_set",
      expect.objectContaining({ payerName: "Venue", payerEventPlayerId: null, payerUserId: null }),
    );
  });

  it("does not fire when the game has no cost", async () => {
    const { event, game } = await seedEvent(); // no cost
    await prisma.game.update({
      where: { id: game.id },
      data: { status: "played", dateTime: new Date(Date.now() - 86400_000) },
    });
    mockGetSession.mockResolvedValue({ user: { id: "owner-settlement", name: "Owner" } });
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });

    const res = await setConfig(
      ctx({ id: event.id }, { gameId: game.id, mode: "tracked", payerEventPlayerId: ana.id }, "PATCH"),
    );

    expect(res.status).toBe(200);
    expect(fireWebhooks).not.toHaveBeenCalledWith(event.id, "game_payer_set", expect.anything());
  });
});

describe("lineup-only charging", () => {
  it("ignores a bench player who is absent from the lineup", async () => {
    const { event, game } = await seedEvent({ cost: 60 }); // Ana, Bruno, Carla (order 0..2)
    const bench = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bench Guy" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bench.id, order: 10 } });

    await syncGamePayments(game.id, event.id);

    const names = (await prisma.gamePayment.findMany({ where: { gameId: game.id } })).map((r) => r.playerName);
    expect(names).not.toContain("Bench Guy");
    expect(names.sort()).toEqual(["Ana", "Bruno", "Carla"]);
  });

  it("charges a lineup player even when their queue order is on the bench", async () => {
    const { event, game } = await seedEvent({ cost: 60, players: ["Ana", "Bruno", "Carla", "Dina"] });
    await prisma.event.update({ where: { id: event.id }, data: { maxPlayers: 2 } });
    // Dina is order 3 (bench by order) but was assigned to a team — she played.
    const teamA = await prisma.teamResult.create({ data: { eventId: event.id, name: "A" } });
    const teamB = await prisma.teamResult.create({ data: { eventId: event.id, name: "B" } });
    await prisma.teamMember.createMany({
      data: [
        { teamResultId: teamA.id, name: "Ana", order: 0 },
        { teamResultId: teamB.id, name: "Dina", order: 0 },
      ],
    });

    await syncGamePayments(game.id, event.id);

    const names = (await prisma.gamePayment.findMany({ where: { gameId: game.id, archivedAt: null } }))
      .map((r) => r.playerName)
      .sort();
    expect(names).toEqual(["Ana", "Dina"]);
  });

  it("excludes a stale bench row from the wrap-up banner (frozen lineup is authoritative)", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    const bench = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bench Guy" } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bench.id, order: 10 } });
    await prisma.game.update({ where: { id: game.id }, data: { status: "played" } });
    await syncGamePayments(game.id, event.id);
    // Simulate a row created before the fix: revive a pending bench row.
    await prisma.gamePayment.upsert({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: bench.id } },
      create: { gameId: game.id, eventPlayerId: bench.id, playerName: "Bench Guy", amount: 6, status: "pending" },
      update: { status: "pending", archivedAt: null },
    });
    // The frozen lineup for the played game does not include the bench player.
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: game.dateTime,
        status: "played",
        teamOneName: "A",
        teamTwoName: "B",
        source: "live",
        teamsSnapshot: JSON.stringify([
          { team: "A", players: [{ name: "Ana", order: 0 }] },
          { team: "B", players: [{ name: "Bruno", order: 0 }, { name: "Carla", order: 1 }] },
        ]),
      },
    });

    const wrap = await getWrapUpGameSettlement(event.id);
    expect(wrap?.rows.map((r) => r.name)).not.toContain("Bench Guy");
  });
});

describe("lineupNamesFromSnapshot", () => {
  it("reads player names and tolerates malformed input", () => {
    expect([...lineupNamesFromSnapshot(JSON.stringify([{ team: "A", players: [{ name: "Ana" }] }]))]).toEqual(["Ana"]);
    expect(lineupNamesFromSnapshot(null).size).toBe(0);
    expect(lineupNamesFromSnapshot("not json").size).toBe(0);
    expect(lineupNamesFromSnapshot("[]").size).toBe(0);
  });
});

describe("getWrapUpGameSettlement", () => {
  it("returns the played game's payment rows for the wrap-up banner", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await prisma.game.update({ where: { id: game.id }, data: { status: "played" } });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });

    const wrap = await getWrapUpGameSettlement(event.id);
    expect(wrap?.gameId).toBe(game.id);
    expect(wrap?.payerName).toBe("Ana");
    expect(wrap?.rows).toHaveLength(3);
    expect(wrap?.rows.find((r) => r.name === "Ana")?.isPayer).toBe(true);
  });

  it("returns an empty untracked settlement for an untracked game with a cost (each one pays own share)", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await prisma.game.update({ where: { id: game.id }, data: { status: "played" } });
    await setPaymentConfig(event.id, game.id, { mode: "untracked" });

    const wrap = await getWrapUpGameSettlement(event.id);
    expect(wrap?.gameId).toBe(game.id);
    expect(wrap?.mode).toBe("untracked");
    expect(wrap?.rows).toEqual([]);
  });

  it("returns null for an untracked game without a cost", async () => {
    const { event, game } = await seedEvent(); // no cost
    await prisma.game.update({ where: { id: game.id }, data: { status: "played" } });
    await setPaymentConfig(event.id, game.id, { mode: "untracked" });

    const wrap = await getWrapUpGameSettlement(event.id);
    expect(wrap).toBeNull();
  });
});

describe("share settlement authorization (payer or manager only)", () => {
  // The helper is still the single "took part in this game" answer; settlement
  // no longer grants authority on it (#2277).
  it("isGameParticipant is true for a player on the game and false for a stranger", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await linkUser("Ana", "user-ana");
    expect(await isGameParticipant(event.id, game.id, "user-ana")).toBe(true);
    expect(await isGameParticipant(event.id, game.id, "stranger")).toBe(false);
    expect(await isGameParticipant(event.id, game.id, "")).toBe(false);
  });

  it("isGameParticipant stays true for the player-payer after their participant row is archived", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });
    await linkUser("Ana", "user-ana");
    await prisma.gameParticipant.updateMany({
      where: { gameId: game.id, eventPlayerId: ana.id },
      data: { archivedAt: new Date() },
    });
    expect(await isGameParticipant(event.id, game.id, "user-ana")).toBe(true);
  });

  it("isGamePayer is true only for the standing player-payer", async () => {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    await linkUser("Ana", "user-ana");
    await linkUser("Bruno", "user-bruno");
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });

    expect(await isGamePayer(event.id, game.id, "user-ana")).toBe(true);
    expect(await isGamePayer(event.id, game.id, "user-bruno")).toBe(false);
    expect(await isGamePayer(event.id, game.id, "stranger")).toBe(false);
    expect(await isGamePayer(event.id, game.id, "")).toBe(false);

    // A stand-down keeps the id for history but vacates the authority.
    await prisma.game.update({ where: { id: game.id }, data: { payerStoodDownAt: new Date() } });
    expect(await isGamePayer(event.id, game.id, "user-ana")).toBe(false);
  });

  async function seedParticipantGame() {
    const { event, game } = await seedEvent({ cost: 60 });
    await syncGamePayments(game.id, event.id);
    await linkUser("Ana", "user-ana");
    await linkUser("Bruno", "user-bruno");
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Ana" } });
    const bruno = await prisma.eventPlayer.findFirstOrThrow({ where: { name: "Bruno" } });
    // Caller is a lineup participant who is NOT the payer — the #2277 abuser.
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: false, isAdmin: false, session: null });
    mockGetSession.mockResolvedValue({ user: { id: "user-ana", name: "Ana" } });
    return { event, game, ana, bruno };
  }

  const receivedFor = (eventId: string, gameId: string, userId: string) =>
    prisma.walletTransaction.count({
      where: { eventId, eventInstanceId: gameId, reason: "payment_received", userId },
    });

  it("refuses a non-payer participant settling their own share", async () => {
    const { event, game, ana } = await seedParticipantGame();

    const res = await settle(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: ana.id }, "PUT"));

    expect(res.status).toBe(403);
    const row = await prisma.gamePayment.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: ana.id } },
    });
    expect(row.status).toBe("pending");
    expect(await receivedFor(event.id, game.id, "user-ana")).toBe(0);
  });

  it("refuses a non-payer participant settling another debtor's share", async () => {
    const { event, game, bruno } = await seedParticipantGame();

    const res = await settle(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: bruno.id }, "PUT"));

    expect(res.status).toBe(403);
    const row = await prisma.gamePayment.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: bruno.id } },
    });
    expect(row.status).toBe("pending");
    expect(await receivedFor(event.id, game.id, "user-bruno")).toBe(0);
  });

  it("refuses a non-payer participant reverting a settled share", async () => {
    const { event, game, bruno } = await seedParticipantGame();
    // The owner settles first, so the revert has a real ledger credit to protect.
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: null });
    expect((await settle(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: bruno.id }, "PUT"))).status).toBe(200);
    expect(await receivedFor(event.id, game.id, "user-bruno")).toBe(1);

    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: false, isAdmin: false, session: null });
    expect((await unsettle(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: bruno.id }, "DELETE"))).status).toBe(403);

    const row = await prisma.gamePayment.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: bruno.id } },
    });
    expect(row.status).toBe("paid");
    expect(await receivedFor(event.id, game.id, "user-bruno")).toBe(1);
  });

  it("lets the standing payer settle and revert a debtor's share without an owner role", async () => {
    const { event, game, ana, bruno } = await seedParticipantGame();
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });

    const put = await settle(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: bruno.id }, "PUT"));
    expect(put.status).toBe(200);
    const paid = await prisma.gamePayment.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: bruno.id } },
    });
    expect(paid.status).toBe("paid");
    expect(paid.markedBy).toBe("user-ana");
    expect(await receivedFor(event.id, game.id, "user-bruno")).toBe(1);

    const del = await unsettle(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: bruno.id }, "DELETE"));
    expect(del.status).toBe(200);
    const reverted = await prisma.gamePayment.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: bruno.id } },
    });
    expect(reverted.status).toBe("pending");
    expect(await receivedFor(event.id, game.id, "user-bruno")).toBe(0);
  });

  it("refuses a payer who has stood down", async () => {
    const { event, game, ana, bruno } = await seedParticipantGame();
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });
    await prisma.game.update({ where: { id: game.id }, data: { payerStoodDownAt: new Date() } });

    expect((await settle(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: bruno.id }, "PUT"))).status).toBe(403);
    expect(await receivedFor(event.id, game.id, "user-bruno")).toBe(0);
  });

  it("still lets the owner settle a debtor's share", async () => {
    const { event, game, bruno } = await seedParticipantGame();
    vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: null });

    const res = await settle(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: bruno.id }, "PUT"));

    expect(res.status).toBe(200);
    const row = await prisma.gamePayment.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: bruno.id } },
    });
    expect(row.status).toBe("paid");
    expect(await receivedFor(event.id, game.id, "user-bruno")).toBe(1);
  });

  it("rejects a logged-in stranger", async () => {
    const { event, game, ana } = await seedParticipantGame();
    mockGetSession.mockResolvedValue({ user: { id: "stranger", name: "Stranger" } });

    const res = await settle(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: ana.id }, "PUT"));

    expect(res.status).toBe(403);
    const row = await prisma.gamePayment.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: ana.id } },
    });
    expect(row.status).toBe("pending");
  });
});

describe("everyone on the roster hears who is collecting", () => {
  async function seedUpcoming() {
    const { event, game } = await seedEvent({ cost: 60, players: ["Ana", "Bruno", "Carla", "Dinis"] });
    await prisma.game.update({ where: { id: game.id }, data: { dateTime: new Date(Date.now() + 86400_000) } });
    for (const [name, id] of [["Ana", "u-ana"], ["Bruno", "u-bruno"], ["Carla", "u-carla"]] as const) {
      await linkUser(name, id);
    }
    // Dinis is on the roster under a name only: no account to notify.
    const player = (name: string) => prisma.eventPlayer.findFirstOrThrow({ where: { name } });
    return { event, game, player };
  }

  const collecting = async (eventId: string) => {
    const jobs = await prisma.notificationJob.findMany({
      where: { eventId, type: "payer_collecting" },
      orderBy: { createdAt: "asc" },
    });
    return jobs.map((j) => JSON.parse(j.payload) as { recipientUserIds: string[]; key: string; params: Record<string, string>; url: string });
  };

  it("tells every other player with an account when a player says they are collecting", async () => {
    const { event, game, player } = await seedUpcoming();
    const ana = await player("Ana");

    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id }, { actorUserId: "u-ana" });

    const [job] = await collecting(event.id);
    expect(job.recipientUserIds.sort()).toEqual(["u-bruno", "u-carla"]);
    expect(job.key).toBe("payerCollectingBody");
    expect(job.params).toEqual({ name: "Ana", title: "Settlement Event" });
    expect(job.url).toBe(`/events/${event.id}`);
  });

  it("tells everyone but the pick when an organizer names the collector", async () => {
    const { event, game, player } = await seedUpcoming();
    const bruno = await player("Bruno");

    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: bruno.id }, { actorUserId: "owner-settlement" });

    const [job] = await collecting(event.id);
    // Bruno gets "you are collecting"; the rest get "Bruno is collecting". The organizer is not on the roster.
    expect(job.recipientUserIds.sort()).toEqual(["u-ana", "u-carla"]);
  });

  it("leaves the displaced and the incoming payer to their own messages", async () => {
    const { event, game, player } = await seedUpcoming();
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: (await player("Ana")).id }, { actorUserId: "u-ana" });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: (await player("Bruno")).id }, { actorUserId: "u-bruno" });

    const jobs = await collecting(event.id);
    expect(jobs).toHaveLength(2);
    expect(jobs[1].recipientUserIds).toEqual(["u-carla"]);
    expect(jobs[1].params.name).toBe("Bruno");
  });

  it("names an external collector too", async () => {
    const { event, game } = await seedUpcoming();

    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerExternalName: "Club bar" }, { actorUserId: "owner-settlement" });

    const [job] = await collecting(event.id);
    expect(job.params.name).toBe("Club bar");
    expect(job.recipientUserIds.sort()).toEqual(["u-ana", "u-bruno", "u-carla"]);
  });

  it("skips someone who left the roster, and leaves mutes to the drain", async () => {
    const { event, game, player } = await seedUpcoming();
    await prisma.gameParticipant.updateMany({
      where: { gameId: game.id, eventPlayerId: (await player("Bruno")).id },
      data: { archivedAt: new Date() },
    });

    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: (await player("Ana")).id }, { actorUserId: "u-ana" });

    const [job] = await collecting(event.id);
    expect(job.recipientUserIds).toEqual(["u-carla"]);
    // Mutes (a person's own, the Event default, a forced un-mute) are the audience seam's call, not ours.
    expect((job as { applyMutes?: boolean }).applyMutes).toBe(true);
  });

  it("tells nobody about a payer set on a cancelled game", async () => {
    const { event, game, player } = await seedUpcoming();
    await prisma.game.update({ where: { id: game.id }, data: { status: "cancelled" } });

    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: (await player("Ana")).id }, { actorUserId: "owner-settlement" });

    const jobs = await prisma.notificationJob.findMany({
      where: { eventId: event.id, type: { in: ["payer_collecting", "payer_assigned", "payer_changed"] } },
    });
    expect(jobs).toEqual([]);
  });

  it("says nothing about a save that changes nothing", async () => {
    const { event, game, player } = await seedUpcoming();
    const ana = await player("Ana");
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id }, { actorUserId: "u-ana" });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id }, { actorUserId: "u-ana" });

    expect(await collecting(event.id)).toHaveLength(1);
  });
});
