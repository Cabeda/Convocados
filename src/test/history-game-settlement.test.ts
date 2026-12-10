/**
 * History / game-detail payments must read the durable per-game settlement
 * (GamePayment) instead of the stale legacy GameHistory.paymentsSnapshot.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn().mockResolvedValue(null),
  checkOwnership: vi.fn().mockResolvedValue({ isOwner: true, isAdmin: false, session: null }),
  checkEventAdmin: vi.fn().mockResolvedValue(false),
}));

import { GET as getHistoryEntry } from "~/pages/api/events/[id]/history/[historyId]";
import { GET as getHistoryList } from "~/pages/api/events/[id]/history/index";
import {
  getGameSettlement,
  getSettlementSummary,
  getWrapUpGameSettlement,
  setPaymentConfig,
  syncGamePayments,
} from "~/lib/settlement.server";
import { summarizePayments } from "~/lib/paymentSummary";
import { buildAccessCookie, hashPassword } from "~/lib/eventAccess";

function ctx(params: Record<string, string>) {
  return { request: new Request("http://localhost/api/test"), params } as any;
}

function listCtx(eventId: string, cookie?: string) {
  const request = new Request(`http://localhost/api/events/${eventId}/history?limit=10`, {
    method: "GET",
    headers: cookie ? { cookie } : undefined,
  });
  return { request, params: { id: eventId } } as any;
}

function singleCtx(eventId: string, historyId: string, cookie?: string) {
  const request = new Request(`http://localhost/api/events/${eventId}/history/${historyId}`, {
    method: "GET",
    headers: cookie ? { cookie } : undefined,
  });
  return { request, params: { id: eventId, historyId } } as any;
}

async function lockEvent(eventId: string) {
  const hashed = hashPassword("secret");
  await prisma.event.update({ where: { id: eventId }, data: { accessPassword: hashed } });
  return buildAccessCookie(null, eventId, hashed).split(";")[0];
}

async function seedEventWithGame(opts: {
  cost?: number;
  players?: string[];
  mode?: "tracked" | "untracked";
  withPayer?: boolean;
} = {}) {
  const cost = opts.cost ?? 60;
  const event = await prisma.event.create({
    data: {
      title: "History Settlement Event",
      location: "Pitch",
      dateTime: new Date("2026-09-07T18:00:00Z"),
      maxPlayers: 10,
      showCompetitiveData: true,
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
    },
  });
  const game = await prisma.game.create({
    data: { eventId: event.id, dateTime: event.dateTime, status: "played", teamOneName: "Ninjas", teamTwoName: "Gunas" },
  });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });

  const names = opts.players ?? ["Ana", "Bruno", "Carla"];
  for (let i = 0; i < names.length; i++) {
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: names[i] } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ep.id, order: i } });
  }
  const teamA = await prisma.teamResult.create({ data: { eventId: event.id, name: "Ninjas" } });
  const teamB = await prisma.teamResult.create({ data: { eventId: event.id, name: "Gunas" } });
  await prisma.teamMember.create({
    data: { teamResultId: teamA.id, name: names[0], order: 0 },
  });
  await prisma.teamMember.create({
    data: { teamResultId: teamB.id, name: names[1] ?? names[0], order: 0 },
  });
  // Every participant is on a team: only lineup players owe.
  if (names[2]) {
    await prisma.teamMember.create({
      data: { teamResultId: teamB.id, name: names[2], order: 1 },
    });
  }
  await prisma.eventCost.create({
    data: { eventId: event.id, totalAmount: cost, currency: "EUR" },
  });
  await syncGamePayments(game.id, event.id);

  if (opts.mode === "untracked") {
    await setPaymentConfig(event.id, game.id, { mode: "untracked" });
  } else if (opts.withPayer) {
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { eventId: event.id, name: "Ana" } });
    await setPaymentConfig(event.id, game.id, { mode: "tracked", payerEventPlayerId: ana.id });
  }

  return { event, game };
}

beforeEach(async () => {
  await resetRateLimitStore();
  await resetApiRateLimitStore();
  await prisma.gamePayment.deleteMany();
  await prisma.walletTransaction.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.player.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("GET /api/events/[id]/history/[historyId] — game settlement", () => {
  it("returns GamePayment statuses, ignoring the stale GameHistory snapshot", async () => {
    const { event, game } = await seedEventWithGame({ withPayer: true });
    // Stale legacy snapshot says only Carla paid; the real rows say Ana (payer) paid.
    const gh = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: game.dateTime,
        status: "played",
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        source: "live",
        paymentsSnapshot: JSON.stringify([{ playerName: "Carla", amount: 6, status: "paid" }]),
      },
    });

    const res = await getHistoryEntry(ctx({ id: event.id, historyId: gh.id }));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.paymentConfig?.gameId).toBe(game.id);
    const byName = new Map<string, { status: string; amount: number }>(
      (JSON.parse(body.paymentsSnapshot) as Array<{ playerName: string; status: string; amount: number }>)
        .map((p) => [p.playerName, { status: p.status, amount: p.amount }]),
    );
    expect(byName.get("Ana")?.status).toBe("paid"); // auto-settled payer
    expect(byName.get("Bruno")?.status).toBe("pending");
    expect(byName.get("Carla")?.status).toBe("pending");
    // The stale snapshot must be gone.
    expect(byName.has("Carla") && byName.get("Carla")?.status).not.toBe("paid");
  });

  it("returns the settlement config when addressed by Game id (not GameHistory)", async () => {
    const { event, game } = await seedEventWithGame();
    const res = await getHistoryEntry(ctx({ id: event.id, historyId: game.id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.paymentConfig?.gameId).toBe(game.id);
    // teamsSnapshot must be a parseable array, not a double-encoded string.
    const teams = JSON.parse(body.teamsSnapshot);
    expect(Array.isArray(teams)).toBe(true);
  });

  it("keeps the legacy snapshot for a historical entry with no Game", async () => {
    const event = await prisma.event.create({
      data: { title: "Backfill", location: "Pitch", dateTime: new Date("2025-01-01T18:00:00Z"), showCompetitiveData: true },
    });
    const gh = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: event.dateTime,
        status: "played",
        teamOneName: "A",
        teamTwoName: "B",
        source: "historical",
        paymentsSnapshot: JSON.stringify([{ playerName: "Legacy", amount: 5, status: "paid" }]),
      },
    });

    const res = await getHistoryEntry(ctx({ id: event.id, historyId: gh.id }));
    const body = await res.json();
    expect(body.paymentConfig).toBeNull();
    expect(JSON.parse(body.paymentsSnapshot)).toEqual([{ playerName: "Legacy", amount: 5, status: "paid" }]);
  });

  it("returns a null snapshot for untracked games", async () => {
    const { event, game } = await seedEventWithGame({ mode: "untracked" });
    const res = await getHistoryEntry(ctx({ id: event.id, historyId: game.id }));
    const body = await res.json();
    expect(body.paymentConfig?.mode).toBe("untracked");
    expect(body.paymentsSnapshot).toBeNull();
  });
});

describe("a stood-down payer reads Vacant on both history surfaces", () => {
  it("serves the shared settlement projection from the list and the detail", async () => {
    const { event, game } = await seedEventWithGame({ withPayer: true });
    const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { eventId: event.id, name: "Ana" } });
    // ADR 0055: the id stays, the role is Vacant. The auto-settled payer row is
    // still in GamePayment, and no surface may present it as money in.
    await prisma.game.update({ where: { id: game.id }, data: { payerStoodDownAt: new Date() } });
    const gh = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: game.dateTime,
        status: "played",
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        source: "live",
      },
    });

    const expected = await getGameSettlement(event.id, game.id);
    expect(expected?.payerName).toBeNull();

    const listRes = await getHistoryList(listCtx(event.id));
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    const entry = listBody.data.find((e: { id: string }) => e.id === gh.id);
    expect(entry?.paymentConfig).toEqual(expected);

    const detailRes = await getHistoryEntry(singleCtx(event.id, gh.id));
    expect(detailRes.status).toBe(200);
    const detailBody = await detailRes.json();
    expect(detailBody.paymentConfig).toEqual(expected);

    for (const config of [entry.paymentConfig, detailBody.paymentConfig]) {
      expect(config.payerName).toBeNull();
      expect(config.payerIsPlayer).toBe(false);
      expect(config.rows.some((r: { isPayer: boolean }) => r.isPayer)).toBe(false);
      expect(config.rows.find((r: { eventPlayerId: string }) => r.eventPlayerId === ana.id)).toMatchObject({
        status: "pending",
      });
    }
  });
});

/** A stood-down payer whose only other share was settled by hand. */
async function seedStoodDownGame() {
  const { event, game } = await seedEventWithGame({ players: ["Ana", "Carla"], withPayer: true });
  const ana = await prisma.eventPlayer.findFirstOrThrow({ where: { eventId: event.id, name: "Ana" } });
  const carla = await prisma.eventPlayer.findFirstOrThrow({ where: { eventId: event.id, name: "Carla" } });
  // Money the group already handed over by hand keeps its status through the
  // stand-down; only the auto-settled payer share reverts to pending.
  await prisma.gamePayment.update({
    where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: carla.id } },
    data: { status: "paid", paidAt: new Date(), markedBy: "owner" },
  });
  await prisma.game.update({ where: { id: game.id }, data: { payerStoodDownAt: new Date() } });
  return { event, game, ana, carla };
}

describe("a stood-down payer is not money in on any money surface", () => {
  it("serves the same paymentsSnapshot from the list and the detail", async () => {
    const { event, game } = await seedStoodDownGame();
    const gh = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: game.dateTime,
        status: "played",
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        source: "live",
      },
    });

    const listBody = await (await getHistoryList(listCtx(event.id))).json();
    const entry = listBody.data.find((e: { id: string }) => e.id === gh.id);
    const detailBody = await (await getHistoryEntry(singleCtx(event.id, gh.id))).json();

    expect(entry.paymentsSnapshot).toBe(detailBody.paymentsSnapshot);
    const snapshot = JSON.parse(entry.paymentsSnapshot) as Array<{ playerName: string; status: string }>;
    expect(snapshot.find((r) => r.playerName === "Ana")).toMatchObject({ status: "pending" });
    expect(snapshot.find((r) => r.playerName === "Carla")).toMatchObject({ status: "paid" });
  });

  it("keeps the stood-down share owed on the payments page roll", async () => {
    const { event, game, ana, carla } = await seedStoodDownGame();

    const summary = await getSettlementSummary(event.id, { role: "owner" });
    const gameView = summary.games.find((g) => g.gameId === game.id);
    // Before the rule, the auto-settled share made the game look settled and it
    // dropped off the page while the history card still showed money owed.
    expect(gameView).toBeTruthy();
    expect(gameView!.payerName).toBeNull();
    expect(gameView!.paidCount).toBe(1);
    expect(gameView!.rows.find((r) => r.eventPlayerId === ana.id)).toMatchObject({ status: "pending", isPayer: false });
    expect(gameView!.rows.find((r) => r.eventPlayerId === carla.id)).toMatchObject({ status: "paid" });
  });

  it("does not announce the post-game wrap-up as settled", async () => {
    const { event, game, ana } = await seedStoodDownGame();

    const wrapUp = await getWrapUpGameSettlement(event.id);
    expect(wrapUp?.gameId).toBe(game.id);
    expect(wrapUp!.payerName).toBeNull();
    expect(wrapUp!.rows.find((r) => r.eventPlayerId === ana.id)).toMatchObject({ status: "pending", isPayer: false });
    // The only share left is the withdrawn payer's, so the banner must ask.
    expect(summarizePayments(wrapUp!.rows).allPaid).toBe(false);
  });

  it("keeps the retained payer on an empty save from the Vacant dialog", async () => {
    const { event, game, ana } = await seedStoodDownGame();

    // The list's dialog opens with no payer selected and re-saves `tracked` with
    // no payer (ADR 0055: the id stays so the Owner knows who to ask back).
    await setPaymentConfig(event.id, game.id, { mode: "tracked" });

    const after = await prisma.game.findUniqueOrThrow({ where: { id: game.id } });
    expect(after.payerEventPlayerId).toBe(ana.id);
    expect(after.payerStoodDownAt).toBeInstanceOf(Date);
    const anaRow = await prisma.gamePayment.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: ana.id } },
    });
    expect(anaRow.status).toBe("pending");
    expect(anaRow.method).toBeNull();
  });
});

describe("password-locked events gate history finances", () => {
  it("hides the list's payment config and snapshot from anonymous callers, serves them with ev_access", async () => {
    const { event } = await seedEventWithGame({ withPayer: true });
    const cookie = await lockEvent(event.id);

    const anonymous = await getHistoryList(listCtx(event.id));
    expect(anonymous.status).toBe(200);
    const anonymousBody = await anonymous.json();
    expect(anonymousBody.data[0].paymentConfig).toBeNull();
    expect(anonymousBody.data[0].paymentsSnapshot).toBeNull();

    const granted = await getHistoryList(listCtx(event.id, cookie));
    expect(granted.status).toBe(200);
    const grantedBody = await granted.json();
    expect(grantedBody.data[0].paymentConfig).not.toBeNull();
    expect(grantedBody.data[0].paymentsSnapshot).not.toBeNull();
  });

  it("hides the single entry's payment config and snapshot from anonymous callers, serves them with ev_access", async () => {
    const { event, game } = await seedEventWithGame({ withPayer: true });
    const gh = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: game.dateTime,
        status: "played",
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        source: "live",
      },
    });
    const cookie = await lockEvent(event.id);

    for (const historyId of [gh.id, game.id]) {
      const anonymous = await getHistoryEntry(singleCtx(event.id, historyId));
      expect(anonymous.status).toBe(200);
      const anonymousBody = await anonymous.json();
      expect(anonymousBody.paymentConfig).toBeNull();
      expect(anonymousBody.paymentsSnapshot).toBeNull();

      const granted = await getHistoryEntry(singleCtx(event.id, historyId, cookie));
      expect(granted.status).toBe(200);
      const grantedBody = await granted.json();
      expect(grantedBody.paymentConfig).not.toBeNull();
      expect(grantedBody.paymentsSnapshot).not.toBeNull();
    }
  });

  it("answers 404 for an entry id that belongs to a different Event (both branches)", async () => {
    // The gate is decided for the Event in the URL, so the row must be scoped
    // to it too: otherwise the grant for one Event reads another Event's rows.
    const locked = await seedEventWithGame({ withPayer: true });
    const gh = await prisma.gameHistory.create({
      data: {
        eventId: locked.event.id,
        dateTime: locked.game.dateTime,
        status: "played",
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        source: "live",
      },
    });
    await lockEvent(locked.event.id);
    // An unlocked, ownerless Event the anonymous caller may read finances from.
    const other = await seedEventWithGame();

    for (const foreignId of [gh.id, locked.game.id]) {
      const res = await getHistoryEntry(singleCtx(other.event.id, foreignId));
      expect(res.status).toBe(404);
    }
  });
});
