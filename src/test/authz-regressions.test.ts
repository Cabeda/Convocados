import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { authorizeEventMutation } from "~/lib/eventAuthz.server";
import { buildAccessCookie, hashPassword } from "~/lib/eventAccess";

import { syncGamePayments } from "~/lib/settlement.server";

import { PATCH as patchHistory } from "~/pages/api/events/[id]/history/[historyId]";
import { POST as createMatchEvent } from "~/pages/api/events/[id]/history/[historyId]/match-events";
import { DELETE as deleteMatchEvent } from "~/pages/api/events/[id]/history/[historyId]/match-events/[matchEventId]";
import { PUT as updateTeams } from "~/pages/api/events/[id]/teams";

import { POST as randomize } from "~/pages/api/events/[id]/randomize";
import { POST as undoRemove } from "~/pages/api/events/[id]/undo-remove";
import { POST as testWebhook } from "~/pages/api/events/[id]/webhooks/[webhookId]/test";
import { GET as webhookDeliveries } from "~/pages/api/events/[id]/webhooks/[webhookId]/deliveries";
import { POST as calendarToken } from "~/pages/api/me/calendar-token";
import { GET as settlementSummary, PUT as settleShare, DELETE as unsettleShareRoute } from "~/pages/api/events/[id]/payments/settlement";
import { PUT as updateTitle } from "~/pages/api/events/[id]/title";
import { PUT as archivePlayer } from "~/pages/api/events/[id]/archive-player";
import { POST as mergePlayer } from "~/pages/api/events/[id]/merge-player";
import { POST as markNoShow } from "~/pages/api/events/[id]/no-show";
import { DELETE as purgePlayer } from "~/pages/api/events/[id]/purge-player";
import { PUT as reorderPlayers } from "~/pages/api/events/[id]/reorder-players";
import { POST as resetPlayerOrder } from "~/pages/api/events/[id]/reset-player-order";
import { PUT as setReminderTimings } from "~/pages/api/events/[id]/reminder-timings";
import { PUT as setNotificationDefaults } from "~/pages/api/events/[id]/notification-defaults";
import { POST as castMvpVote } from "~/pages/api/events/[id]/history/[historyId]/mvp-vote";

/**
 * Authorization regressions.
 *
 * Policy: an event mutation requires owner/admin. Ownerless events are openly
 * manageable ONLY while unlisted (the link is the secret — this is the
 * no-account flow). Ownerless PUBLIC events (discoverable Open Pickups) and
 * owned events with a non-owner caller are rejected.
 */

let ownerId = "";
let otherUserId = "";
let ownerToken = "";
let otherToken = "";

async function seedUserWithToken(prefix: string) {
  const userId = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  await prisma.user.create({
    data: { id: userId, name: prefix, email: `${userId}@test.com`, emailVerified: false },
  });
  const clientId = `client-${userId}`;
  await prisma.oauthClient.create({
    data: { id: clientId, clientId, redirectUris: "https://example.com/callback" },
  });
  const token = `tok-${userId}`;
  await prisma.oauthAccessToken.create({
    data: { id: `at-${userId}`, token, clientId, userId, scopes: "write:events", expiresAt: new Date(Date.now() + 3_600_000) },
  });
  return { userId, token };
}

async function seedEvent(opts: { ownerId?: string | null; isPublic?: boolean; players?: string[]; accessPassword?: string } = {}) {
  const event = await prisma.event.create({
    data: {
      title: "Authz Event",
      location: "Pitch",
      dateTime: new Date(Date.now() + 86_400_000),
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      ownerId: opts.ownerId ?? null,
      isPublic: opts.isPublic ?? false,
      accessPassword: opts.accessPassword ?? null,
    },
  });
  let order = 0;
  for (const name of opts.players ?? []) {
    await prisma.player.create({ data: { name, eventId: event.id, order: order++ } });
  }
  return event;
}

function ctx(params: Record<string, string>, body: unknown, token?: string, method = "POST", cookie?: string) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (cookie) headers.cookie = cookie;
  const request = new Request("http://localhost/api/test", {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { request, params, url: new URL(request.url) } as any;
}

beforeEach(async () => {
  await resetApiRateLimitStore();
  await prisma.oauthAccessToken.deleteMany();
  await prisma.oauthClient.deleteMany();
  await prisma.teamMember.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.walletTransaction.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.player.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();

  ({ userId: ownerId, token: ownerToken } = await seedUserWithToken("owner"));
  ({ userId: otherUserId, token: otherToken } = await seedUserWithToken("other"));
});

/**
 * An Event with two played Games, two Roster players and a cost, so the summary
 * carries settlement rows on BOTH sides: in each Game one person paid and the
 * other owes. "payers only" therefore cannot pass vacuously — every payer also
 * has a debtor line in the other Game.
 */
async function seedSettableEvent(opts: { ownerId?: string | null; isPublic?: boolean }) {
  const event = await prisma.event.create({
    data: {
      title: "Settlement Event",
      location: "Pitch",
      dateTime: new Date(Date.now() - 3_600_000),
      maxPlayers: 10,
      ownerId: opts.ownerId ?? null,
      isPublic: opts.isPublic ?? false,
    },
  });
  const game = await prisma.game.create({
    data: { eventId: event.id, dateTime: event.dateTime, status: "upcoming" },
  });
  const earlierGame = await prisma.game.create({
    data: { eventId: event.id, dateTime: new Date(Date.now() - 7_200_000), status: "upcoming" },
  });
  await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
  const ana = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Ana" } });
  const bruno = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bruno" } });
  for (const [index, g] of [earlierGame, game].entries()) {
    for (const [order, ep] of [ana, bruno].entries()) {
      await prisma.gameParticipant.create({ data: { gameId: g.id, eventPlayerId: ep.id, order } });
    }
    // Each Game flips who paid, so both people are a payer AND a debtor.
    await prisma.game.update({
      where: { id: g.id },
      data: { paymentMode: "tracked", payerEventPlayerId: index === 0 ? bruno.id : ana.id },
    });
  }
  await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 60, currency: "EUR" } });
  await syncGamePayments(earlierGame.id, event.id);
  await syncGamePayments(game.id, event.id);
  // `game`'s debtor is Bruno (Ana paid it); `earlierGame`'s debtor is Ana.
  return { event, game, earlierGame, anaId: ana.id, brunoId: bruno.id };
}

describe("randomize authorization", () => {
  it("rejects an anonymous caller on an owned event", async () => {
    const event = await seedEvent({ ownerId, players: ["Alice", "Bob"] });
    expect((await randomize(ctx({ id: event.id }, {}))).status).toBe(403);
  });

  it("rejects a non-owner on an owned event", async () => {
    const event = await seedEvent({ ownerId, players: ["Alice", "Bob"] });
    expect((await randomize(ctx({ id: event.id }, {}, otherToken))).status).toBe(403);
  });

  it("allows the owner", async () => {
    const event = await seedEvent({ ownerId, players: ["Alice", "Bob"] });
    expect((await randomize(ctx({ id: event.id }, {}, ownerToken))).status).toBe(200);
  });

  it("allows anyone on an ownerless UNLISTED event (no-account flow)", async () => {
    const event = await seedEvent({ ownerId: null, isPublic: false, players: ["Alice", "Bob"] });
    expect((await randomize(ctx({ id: event.id }, {}))).status).toBe(200);
  });

  it("rejects mutations on an ownerless PUBLIC event until adopted", async () => {
    const event = await seedEvent({ ownerId: null, isPublic: true, players: ["Alice", "Bob"] });
    expect((await randomize(ctx({ id: event.id }, {}))).status).toBe(403);
  });
});

describe("undo-remove authorization (was unauthenticated)", () => {
  it("rejects anonymous on an owned event", async () => {
    const event = await seedEvent({ ownerId });
    const res = await undoRemove(ctx({ id: event.id }, { name: "Bob", order: 0, userId: null, removedAt: Date.now() }));
    expect(res.status).toBe(403);
  });

  it("allows the owner", async () => {
    const event = await seedEvent({ ownerId });
    const res = await undoRemove(ctx({ id: event.id }, { name: "Bob", order: 0, userId: null, removedAt: Date.now() }, ownerToken));
    expect(res.status).toBe(200);
  });
});

describe("webhook routes authorization (were unauthenticated)", () => {
  it("rejects anonymous webhook test on an owned event", async () => {
    const event = await seedEvent({ ownerId });
    expect((await testWebhook(ctx({ id: event.id, webhookId: "wh-1" }, undefined))).status).toBe(403);
  });

  it("rejects anonymous delivery log read on an owned event", async () => {
    const event = await seedEvent({ ownerId });
    expect((await webhookDeliveries(ctx({ id: event.id, webhookId: "wh-1" }, undefined, undefined, "GET"))).status).toBe(403);
  });
});

describe("title authorization (ownerless-public guard)", () => {
  it("rejects a title change on an ownerless public event", async () => {
    const event = await seedEvent({ ownerId: null, isPublic: true });
    expect((await updateTitle(ctx({ id: event.id }, { title: "Hacked" }, undefined, "PUT"))).status).toBe(403);
  });

  it("allows the owner", async () => {
    const event = await seedEvent({ ownerId });
    expect((await updateTitle(ctx({ id: event.id }, { title: "Renamed" }, ownerToken, "PUT"))).status).toBe(200);
  });
});

describe("calendar-token event scope authorization (IDOR fix)", () => {
  it("rejects anonymous", async () => {
    const event = await seedEvent({ ownerId });
    expect((await calendarToken(ctx({}, { scope: "event", eventId: event.id }))).status).toBe(401);
  });

  it("rejects an authenticated user who is not part of the event", async () => {
    const event = await seedEvent({ ownerId });
    expect((await calendarToken(ctx({}, { scope: "event", eventId: event.id }, otherToken))).status).toBe(403);
  });

  it("issues a feed token to the owner", async () => {
    const event = await seedEvent({ ownerId });
    expect((await calendarToken(ctx({}, { scope: "event", eventId: event.id }, ownerToken))).status).toBe(200);
  });
});

describe("settlement cross-event guard", () => {
  it("rejects a gameId that belongs to a different event", async () => {
    const eventA = await seedEvent({ ownerId });
    const eventB = await seedEvent({ ownerId: otherUserId });
    const gameB = await prisma.game.create({ data: { eventId: eventB.id, dateTime: new Date(), status: "upcoming" } });
    const res = await settleShare(ctx({ id: eventA.id }, { gameId: gameB.id, eventPlayerId: "x" }, ownerToken, "PUT"));
    expect(res.status).toBe(400);
  });
});

/**
 * Root Event mutation routes must answer the authorization question the shared
 * module answers, rather than re-deriving it (GH-1405). Each call sends an empty
 * body, so `afterGate` is the status the route reaches on its own once
 * authorization is out of the way — a 403 there means the gate is still
 * hand-rolled and the caller never got past it.
 */
const ROOT_EVENT_MUTATIONS = [
  {
    route: "PUT archive-player",
    denied: "Only the event owner or admin can archive players.",
    afterGate: 400,
    call: (id: string, token?: string) => archivePlayer(ctx({ id }, {}, token, "PUT")),
  },
  {
    route: "POST merge-player",
    denied: "Only the event owner or admin can merge players.",
    afterGate: 400,
    call: (id: string, token?: string) => mergePlayer(ctx({ id }, {}, token, "POST")),
  },
  {
    route: "POST no-show",
    denied: "Only owner/admin can mark no-shows.",
    afterGate: 400,
    call: (id: string, token?: string) => markNoShow(ctx({ id }, {}, token, "POST")),
  },
  {
    route: "DELETE purge-player",
    denied: "Only the event owner or admin can do this.",
    afterGate: 400,
    call: (id: string, token?: string) => purgePlayer(ctx({ id }, {}, token, "DELETE")),
  },
  {
    route: "PUT reorder-players",
    denied: "Only the event owner can reorder players.",
    afterGate: 400,
    call: (id: string, token?: string) => reorderPlayers(ctx({ id }, {}, token, "PUT")),
  },
  {
    route: "POST reset-player-order",
    denied: "Only the event owner can reset player order.",
    afterGate: 200,
    call: (id: string, token?: string) => resetPlayerOrder(ctx({ id }, {}, token, "POST")),
  },
  {
    route: "PUT reminder-timings",
    denied: "Forbidden",
    afterGate: 400,
    call: (id: string, token?: string) => setReminderTimings(ctx({ id }, {}, token, "PUT")),
  },
  {
    route: "PUT notification-defaults",
    denied: "Forbidden",
    afterGate: 200,
    call: (id: string, token?: string) => setNotificationDefaults(ctx({ id }, {}, token, "PUT")),
  },
  {
    route: "PATCH history",
    denied: "Only the event owner or a participant can edit this.",
    afterGate: 200,
    call: async (id: string, token?: string) => {
      // The route requires a signed-in caller, so the ownerless link-holder case
      // uses a token: the link is the capability, not anonymity.
      const bearer = token ?? otherToken;
      const event = await prisma.event.findUniqueOrThrow({ where: { id } });
      const history = await prisma.gameHistory.create({
        data: {
          eventId: id,
          dateTime: event.dateTime,
          status: "played",
          teamOneName: "Ninjas",
          teamTwoName: "Gunas",
          teamsSnapshot: JSON.stringify([
            { team: "Ninjas", players: [] },
            { team: "Gunas", players: [] },
          ]),
        },
      });
      return patchHistory(ctx({ id, historyId: history.id }, {}, bearer, "PATCH"));
    },
  },
];

describe("root Event mutation routes ask one authorization question", () => {
  for (const { route, denied, afterGate, call } of ROOT_EVENT_MUTATIONS) {
    it(`${route} lets an ownerless UNLISTED event through the gate`, async () => {
      const event = await seedEvent({ ownerId: null, isPublic: false });
      expect((await call(event.id)).status).toBe(afterGate);
    });

    it(`${route} still rejects a stranger on an owned event`, async () => {
      const event = await seedEvent({ ownerId });
      const res = await call(event.id, otherToken);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: denied });
    });

    it(`${route} still accepts the owner`, async () => {
      const event = await seedEvent({ ownerId });
      expect((await call(event.id, ownerToken)).status).toBe(afterGate);
    });
  }
});

describe("settlement entry points", () => {
  it("lets an unauthenticated link holder read an ownerless UNLISTED Event's summary — payers only", async () => {
    // Product decision 2026-10-15: on a no-account Event the share link IS the
    // capability, so a link holder may read the settlement summary — but only the
    // basic view. Not the manager view, and nothing an admin would administer.
    const { event } = await seedSettableEvent({ ownerId: null, isPublic: false });
    const res = await settlementSummary(ctx({ id: event.id }, undefined, undefined, "GET"));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.viewerRole).toBe("player");
    // Receivers stay public; who owes whom is not.
    expect(body.people.map((p: { name: string }) => p.name).sort()).toEqual(["Ana", "Bruno"]);
    expect(body.people.every((p: { isPayer: boolean }) => p.isPayer)).toBe(true);
    // THE assertion: every person's debtor lines are dropped, so a link holder
    // learns who paid but never what the others still owe.
    expect(body.people.flatMap((p: { lines: Array<{ role: string }> }) => p.lines).map((l: { role: string }) => l.role))
      .toEqual(["payer", "payer"]);
    expect(body.games.every((g: { debtorNames: string[] }) => g.debtorNames.length === 0)).toBe(true);
    expect(body.games.every((g: { rows: unknown[] }) => g.rows.length === 0)).toBe(true);
    // The aggregates too: a link holder has no identity, so no amount owed is
    // theirs to read — not the per-game total, not the debtor count, not the
    // running total. "Payers only" without these is a leak the body would hide.
    expect(body.games.every((g: { total: number }) => g.total === 0)).toBe(true);
    expect(body.games.every((g: { debtorCount: number }) => g.debtorCount === 0)).toBe(true);
    expect(body.people.every((p: { owedAmount: number }) => p.owedAmount === 0)).toBe(true);
    // The other side of the ledger: `owedToAmount` and the payer lines' `amount`
    // are how "these people still owe Ana" is spelled, and PaymentsPage renders
    // exactly that string. Zeroing only what people owe leaves the leak intact.
    expect(body.people.every((p: { owedToAmount: number }) => p.owedToAmount === 0)).toBe(true);
    expect(body.people.flatMap((p: { lines: Array<{ amount: number }> }) => p.lines.map((l) => l.amount))
      .every((a: number) => a === 0)).toBe(true);
    expect(body.totals.totalOwed).toBe(0);
    expect(body.totals.totalOwedTo).toBe(0);
  });

  it("still gives a manager with no roster row every aggregate", async () => {
    // An owner who never joined their own Event has no EventPlayer. Without the
    // isManager term, `isUnidentified` treats them as a link holder and zeroes
    // the aggregates they are supposed to see in full.
    const { event } = await seedSettableEvent({ ownerId });
    const res = await settlementSummary(ctx({ id: event.id }, undefined, ownerToken, "GET"));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.viewerRole).toBe("owner");
    expect(body.totals.totalOwed).toBeGreaterThan(0);
    expect(body.totals.totalOwedTo).toBeGreaterThan(0);
  });

  it("still refuses a link holder when the Event is password-protected", async () => {
    // `accessPassword` is bcrypt-hashed, so a non-null value is the fact under
    // test, not the password itself. A password-protected Event has already said
    // the link is not sufficient, so the share-link read must not bypass it.
    const { event } = await seedSettableEvent({ ownerId: null, isPublic: false });
    await prisma.event.update({ where: { id: event.id }, data: { accessPassword: "hashed" } });

    const res = await settlementSummary(ctx({ id: event.id }, undefined, undefined, "GET"));

    expect(res.status).toBe(401);
  });

  it("still gives an owner the full manager view (debtor names and debtor lines)", async () => {
    // Guards the link-holder grant from widening into the admin view.
    const { event } = await seedSettableEvent({ ownerId });
    const res = await settlementSummary(ctx({ id: event.id }, undefined, ownerToken, "GET"));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.viewerRole).toBe("owner");
    expect(body.games.flatMap((g: { debtorNames: string[] }) => g.debtorNames).sort()).toEqual(["Ana", "Bruno"]);
    expect(body.people.flatMap((p: { lines: Array<{ role: string }> }) => p.lines).map((l: { role: string }) => l.role).sort())
      .toEqual(["debtor", "debtor", "payer", "payer"]);
  });

  it("still rejects an ownerless PUBLIC Event (openness there is not a secret)", async () => {
    const { event } = await seedSettableEvent({ ownerId: null, isPublic: true });
    expect((await settlementSummary(ctx({ id: event.id }, undefined, undefined, "GET"))).status).toBe(401);
    expect((await settlementSummary(ctx({ id: event.id }, undefined, otherToken, "GET"))).status).toBe(403);
  });

  it("lets an ownerless UNLISTED Event settle a share", async () => {
    const { event, game, brunoId } = await seedSettableEvent({ ownerId: null, isPublic: false });
    const res = await settleShare(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: brunoId }, undefined, "PUT"));
    expect(res.status).toBe(200);
    const row = await prisma.gamePayment.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: brunoId } },
    });
    expect(row.status).toBe("paid");
  });

  it("lets the payer of an owned Event see who owes and settle then revert one share (real authz, no owner role)", async () => {
    const { event, game, anaId, brunoId } = await seedSettableEvent({ ownerId });
    // Ana paid `game`; give her an account that is neither owner nor admin.
    const { userId: anaUserId, token: anaToken } = await seedUserWithToken("ana-payer");
    await prisma.eventPlayer.update({ where: { id: anaId }, data: { userId: anaUserId } });

    const summary = await (await settlementSummary(ctx({ id: event.id }, undefined, anaToken, "GET"))).json();
    expect(summary.viewerRole).toBe("player");
    const view = summary.games.find((g: { gameId: string }) => g.gameId === game.id);
    expect(view.viewerIsPayer).toBe(true);
    expect(view.rows.map((r: { name: string }) => r.name)).toContain("Bruno");

    const put = await settleShare(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: brunoId }, anaToken, "PUT"));
    expect(put.status).toBe(200);
    const paid = await prisma.gamePayment.findUniqueOrThrow({
      where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId: brunoId } },
    });
    expect(paid.status).toBe("paid");
    expect(paid.markedBy).toBe(anaUserId);

    const del = await unsettleShareRoute(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: brunoId }, anaToken, "DELETE"));
    expect(del.status).toBe(200);
  });

  it("still rejects a stranger on an owned Event", async () => {
    const { event, game, brunoId } = await seedSettableEvent({ ownerId });
    expect((await settlementSummary(ctx({ id: event.id }, undefined, otherToken, "GET"))).status).toBe(403);
    expect((await settleShare(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: brunoId }, otherToken, "PUT"))).status).toBe(403);
  });

  it("still rejects a non-owner on an owned Event without a token", async () => {
    const { event, game, brunoId } = await seedSettableEvent({ ownerId });
    expect((await settlementSummary(ctx({ id: event.id }, undefined, undefined, "GET"))).status).toBe(401);
    expect((await settleShare(ctx({ id: event.id }, { gameId: game.id, eventPlayerId: brunoId }, undefined, "PUT"))).status).toBe(403);
  });
});

describe("password-locked Event mutations (#1727)", () => {
  async function seedHistoryEntry(eventId: string, teamsSnapshot?: string) {
    const event = await prisma.event.findUniqueOrThrow({ where: { id: eventId } });
    return prisma.gameHistory.create({
      data: {
        eventId,
        dateTime: event.dateTime,
        status: "played",
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        teamsSnapshot: teamsSnapshot ?? JSON.stringify([
          { team: "Ninjas", players: [] },
          { team: "Gunas", players: [] },
        ]),
      },
    });
  }

  it("PATCH history refuses score, teams and payments on a locked Event", async () => {
    const event = await seedEvent({ ownerId: null, isPublic: false, accessPassword: hashPassword("secret") });
    const history = await seedHistoryEntry(event.id);
    const bodies = [
      { scoreOne: 9, scoreTwo: 0 },
      { teamsSnapshot: [{ team: "Ninjas", players: [{ name: "Mallory", order: 0 }] }] },
      { paymentsSnapshot: [{ playerName: "Mallory", amount: 0, status: "paid" }] },
    ];
    for (const body of bodies) {
      const res = await patchHistory(ctx({ id: event.id, historyId: history.id }, body, otherToken, "PATCH"));
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ locked: true });
    }
    const row = await prisma.gameHistory.findUniqueOrThrow({ where: { id: history.id } });
    expect(row.scoreOne).toBeNull();
    expect(row.teamsSnapshot).toBe(history.teamsSnapshot);
    expect(row.paymentsSnapshot).toBeNull();
  });

  it("PATCH history refuses a settled participant on a locked owned Event", async () => {
    const event = await seedEvent({ ownerId, accessPassword: hashPassword("secret") });
    const history = await seedHistoryEntry(
      event.id,
      JSON.stringify([
        { team: "Ninjas", players: [{ name: "other", order: 0 }] },
        { team: "Gunas", players: [] },
      ]),
    );
    const bodies = [
      { scoreOne: 9, scoreTwo: 0 },
      { teamsSnapshot: [{ team: "Ninjas", players: [{ name: "Mallory", order: 0 }] }] },
      { paymentsSnapshot: [{ playerName: "Mallory", amount: 0, status: "paid" }] },
    ];
    for (const body of bodies) {
      const res = await patchHistory(ctx({ id: event.id, historyId: history.id }, body, otherToken, "PATCH"));
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ locked: true });
    }
    const row = await prisma.gameHistory.findUniqueOrThrow({ where: { id: history.id } });
    expect(row.scoreOne).toBeNull();
    expect(row.teamsSnapshot).toBe(history.teamsSnapshot);
    expect(row.paymentsSnapshot).toBeNull();
  });

  it("PATCH history denies before materialising a snapshot for a played live Game", async () => {
    const event = await seedEvent({ ownerId: null, isPublic: false, accessPassword: hashPassword("secret") });
    const game = await prisma.game.create({ data: { eventId: event.id, dateTime: new Date(), status: "played" } });
    const res = await patchHistory(ctx({ id: event.id, historyId: game.id }, { scoreOne: 9, scoreTwo: 0 }, otherToken, "PATCH"));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ locked: true });
    expect(await prisma.gameHistory.count({ where: { eventId: event.id } })).toBe(0);
  });

  it("PUT teams refuses a roster player who never unlocked the Event", async () => {
    const event = await seedEvent({ ownerId: null, isPublic: false, accessPassword: hashPassword("secret") });
    await prisma.player.create({ data: { eventId: event.id, name: "Other", order: 0, userId: otherUserId } });
    const res = await updateTeams(ctx({ id: event.id }, { matches: [] }, otherToken, "PUT"));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ locked: true });
    expect(await prisma.teamResult.count({ where: { eventId: event.id } })).toBe(0);
  });

  it("POST match-events refuses a participant who never unlocked the Event", async () => {
    const event = await seedEvent({ ownerId: null, isPublic: false, accessPassword: hashPassword("secret") });
    const history = await seedHistoryEntry(
      event.id,
      JSON.stringify([
        { team: "Ninjas", players: [{ name: "other", order: 0 }] },
        { team: "Gunas", players: [] },
      ]),
    );

    const res = await createMatchEvent(ctx(
      { id: event.id, historyId: history.id },
      { type: "goal", team: "one", scorerName: "other", minute: 1 },
      otherToken,
      "POST",
    ));

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ locked: true });
    expect(await prisma.matchEvent.count({ where: { gameHistoryId: history.id } })).toBe(0);
    const row = await prisma.gameHistory.findUniqueOrThrow({ where: { id: history.id } });
    expect(row.scoreOne).toBeNull();
    expect(row.scoreTwo).toBeNull();
  });

  it("DELETE match-events refuses a participant who never unlocked the Event", async () => {
    const event = await seedEvent({ ownerId: null, isPublic: false, accessPassword: hashPassword("secret") });
    const history = await seedHistoryEntry(
      event.id,
      JSON.stringify([
        { team: "Ninjas", players: [{ name: "other", order: 0 }] },
        { team: "Gunas", players: [] },
      ]),
    );
    const goal = await prisma.matchEvent.create({
      data: { gameHistoryId: history.id, type: "goal", team: "one", scorerName: "other", minute: 1 },
    });
    await prisma.gameHistory.update({ where: { id: history.id }, data: { scoreOne: 1, scoreTwo: 0 } });

    const res = await deleteMatchEvent(ctx(
      { id: event.id, historyId: history.id, matchEventId: goal.id },
      undefined,
      otherToken,
      "DELETE",
    ));

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ locked: true });
    expect(await prisma.matchEvent.count({ where: { gameHistoryId: history.id } })).toBe(1);
    const row = await prisma.gameHistory.findUniqueOrThrow({ where: { id: history.id } });
    expect(row.scoreOne).toBe(1);
    expect(row.scoreTwo).toBe(0);
  });

  it("admits the owner, an admin and an access-cookie holder on a locked Event", async () => {
    const event = await seedEvent({ ownerId, accessPassword: hashPassword("secret") });
    const history = await seedHistoryEntry(event.id);

    expect((await patchHistory(ctx({ id: event.id, historyId: history.id }, { scoreOne: 1, scoreTwo: 0 }, ownerToken, "PATCH"))).status).toBe(200);

    await prisma.eventAdmin.create({ data: { eventId: event.id, userId: otherUserId } });
    expect((await patchHistory(ctx({ id: event.id, historyId: history.id }, { scoreOne: 2, scoreTwo: 0 }, otherToken, "PATCH"))).status).toBe(200);

    const { token: cookieToken } = await seedUserWithToken("cookie");
    const cookie = buildAccessCookie(null, event.id, event.accessPassword!);
    expect((await patchHistory(ctx({ id: event.id, historyId: history.id }, { scoreOne: 3, scoreTwo: 0 }, cookieToken, "PATCH", cookie))).status).toBe(200);
  });

  it("still lets an invitee write history on a locked Event without an access cookie", async () => {
    const event = await seedEvent({ ownerId, accessPassword: hashPassword("secret") });
    const history = await seedHistoryEntry(event.id);
    await prisma.eventInvite.create({ data: { eventId: event.id, userId: otherUserId } });

    const res = await patchHistory(ctx({ id: event.id, historyId: history.id }, { scoreOne: 2, scoreTwo: 1 }, otherToken, "PATCH"));

    expect(res.status).toBe(200);
    const row = await prisma.gameHistory.findUniqueOrThrow({ where: { id: history.id } });
    expect(row.scoreOne).toBe(2);
    expect(row.scoreTwo).toBe(1);
  });

  it("still lets a participant log a goal on an UNLOCKED Event and a cookie holder on a locked one", async () => {
    const unlocked = await seedEvent({ ownerId: null, isPublic: false });
    await prisma.eventPlayer.create({ data: { eventId: unlocked.id, name: "other", userId: otherUserId } });
    const unlockedHistory = await seedHistoryEntry(
      unlocked.id,
      JSON.stringify([
        { team: "Ninjas", players: [{ name: "other", order: 0 }] },
        { team: "Gunas", players: [] },
      ]),
    );
    expect((await createMatchEvent(ctx(
      { id: unlocked.id, historyId: unlockedHistory.id },
      { type: "goal", team: "one", scorerName: "other", minute: 1 },
      otherToken,
      "POST",
    ))).status).toBe(201);

    const locked = await seedEvent({ ownerId: null, isPublic: false, accessPassword: hashPassword("secret") });
    const lockedHistory = await seedHistoryEntry(locked.id);
    const { token: cookieToken } = await seedUserWithToken("cookie");
    const cookie = buildAccessCookie(null, locked.id, locked.accessPassword!);
    expect((await createMatchEvent(ctx(
      { id: locked.id, historyId: lockedHistory.id },
      { type: "goal", team: "one", scorerName: "Alice", minute: 1 },
      cookieToken,
      "POST",
      cookie,
    ))).status).toBe(201);
  });

  it("still lets a settled participant edit history on an UNLOCKED Event", async () => {
    const event = await seedEvent({ ownerId });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "other", userId: otherUserId } });
    const history = await seedHistoryEntry(
      event.id,
      JSON.stringify([{ team: "Ninjas", players: [{ name: "other", order: 0 }] }, { team: "Gunas", players: [] }]),
    );
    expect((await patchHistory(ctx({ id: event.id, historyId: history.id }, { scoreOne: 1, scoreTwo: 0 }, otherToken, "PATCH"))).status).toBe(200);
  });

  it("still lets a settled participant edit a just-ended Game with no history snapshot on an UNLOCKED Event", async () => {
    const event = await seedEvent({ ownerId });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: event.dateTime, status: "played" },
    });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "other", userId: otherUserId } });
    const teamOne = await prisma.teamResult.create({ data: { eventId: event.id, name: "Ninjas" } });
    const teamTwo = await prisma.teamResult.create({ data: { eventId: event.id, name: "Gunas" } });
    await prisma.teamMember.create({ data: { teamResultId: teamOne.id, name: "other", order: 0 } });
    await prisma.teamMember.create({ data: { teamResultId: teamTwo.id, name: "Alice", order: 0 } });
    expect(await prisma.gameHistory.count({ where: { eventId: event.id } })).toBe(0);

    const res = await patchHistory(ctx({ id: event.id, historyId: game.id }, { scoreOne: 3, scoreTwo: 1 }, otherToken, "PATCH"));

    expect(res.status).toBe(200);
    const row = await prisma.gameHistory.findFirstOrThrow({ where: { eventId: event.id } });
    expect(row.scoreOne).toBe(3);
    expect(row.scoreTwo).toBe(1);
    // #2341: no frozen snapshot is stored; "other" landed on the Game's roll.
    expect(row.teamsSnapshot).toBeNull();
    const other = await prisma.gameParticipant.findFirst({
      where: { gameId: game.id, eventPlayer: { name: "other" } },
    });
    expect(other!.team).toBe("Ninjas");
  });

  it("refuses a renamed outsider on the live game's first save and lets the linked player save it", async () => {
    // The lazy first save has no history row, so its participant check must be
    // the linked roster row, not the account name (#1723).
    const { userId: anaUserId, token: anaToken } = await seedUserWithToken("ana");
    const event = await seedEvent({ ownerId });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: event.dateTime, status: "played" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const ana = await prisma.eventPlayer.create({
      data: { eventId: event.id, name: "Ana", userId: anaUserId },
    });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: ana.id, status: "active", order: 0 },
    });

    // Bruno renames himself to the roster name; he is not linked to any seat.
    await prisma.user.update({ where: { id: otherUserId }, data: { name: "Ana" } });
    expect(
      (await patchHistory(ctx({ id: event.id, historyId: game.id }, { scoreOne: 0, scoreTwo: 9 }, otherToken, "PATCH"))).status,
    ).toBe(403);
    expect(await prisma.gameHistory.count({ where: { eventId: event.id } })).toBe(0);

    expect(
      (await patchHistory(ctx({ id: event.id, historyId: game.id }, { scoreOne: 3, scoreTwo: 1 }, anaToken, "PATCH"))).status,
    ).toBe(200);
  });

  it("still lets a roster player update teams on an UNLOCKED Event", async () => {
    const event = await seedEvent({ ownerId });
    await prisma.player.create({ data: { eventId: event.id, name: "Other", order: 0, userId: otherUserId } });
    expect((await updateTeams(ctx({ id: event.id }, { matches: [] }, otherToken, "PUT"))).status).toBe(200);
  });

  it("still refuses a signed-in non-player updating teams on an ownerless UNLOCKED Event", async () => {
    const event = await seedEvent({ ownerId: null, isPublic: false });
    const res = await updateTeams(ctx({ id: event.id }, { matches: [] }, otherToken, "PUT"));
    expect(res.status).toBe(403);
    expect(await prisma.teamResult.count({ where: { eventId: event.id } })).toBe(0);
  });
});

// The authorization seam's own rule (ADR 0035 + ADR 0052). Pinned here, at the
// seam, because every route that adopts it inherits the answer — a hole in this
// function was a hole in 55 route handlers at once.
describe("authorizeEventMutation — an ownerless unlisted Event is opened by the link, unless it set a password", () => {
  const anon = () => new Request("http://localhost/api/events/e1");

  it("opens the Event to a bare link holder when no password is set", async () => {
    const authz = await authorizeEventMutation(anon(), {
      id: "e1",
      ownerId: null,
      isPublic: false,
      accessPassword: null,
    });
    expect(authz.role).toBe("ownerless-open");
    expect(authz.allowed).toBe(true);
  });

  it("refuses a bare link holder when the Event set a password", async () => {
    const authz = await authorizeEventMutation(anon(), {
      id: "e1",
      ownerId: null,
      isPublic: false,
      accessPassword: "bcrypt-hash",
    });
    expect(authz.allowed).toBe(false);
    expect(authz.role).toBe("forbidden");
    // The client can tell a password lock from an ownership denial, so it can
    // route the user to the password prompt instead of reporting "ask the owner".
    expect(authz.reason).toBe("password_required");
  });

  it("admits a caller carrying the password's access cookie", async () => {
    const authz = await authorizeEventMutation(
      new Request("http://localhost/api/events/e1", {
        headers: { cookie: buildAccessCookie(null, "e1", "bcrypt-hash") },
      }),
      { id: "e1", ownerId: null, isPublic: false, accessPassword: "bcrypt-hash" },
    );
    expect(authz.role).toBe("ownerless-open");
  });

  it("never opens an ownerless PUBLIC Event — it is discoverable, so openness is not a secret", async () => {
    const authz = await authorizeEventMutation(anon(), {
      id: "e1",
      ownerId: null,
      isPublic: true,
      accessPassword: null,
    });
    expect(authz.allowed).toBe(false);
  });
});

/**
 * A settled game's edit rights are keyed to the linked EventPlayer (userId),
 * never to User.name — which its owner can freely rename (#1723). Bruno renames
 * himself to Ana and must not inherit her seat on the game.
 */
describe("settled-game participation by userId, not User.name", () => {
  it("denies a renamed outsider on score, teams, payments and MVP, and still admits the linked player", async () => {
    const ana = await seedUserWithToken("ana");
    const bruno = await seedUserWithToken("bruno");
    await prisma.user.update({ where: { id: bruno.userId }, data: { name: "Ana" } });

    const event = await prisma.event.create({
      data: {
        title: "Settled game",
        location: "Pitch",
        dateTime: new Date(Date.now() - 3_600_000),
        durationMinutes: 60,
        teamOneName: "Reds",
        teamTwoName: "Blues",
        ownerId,
        isPublic: true,
        mvpEnabled: true,
      },
    });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: event.dateTime, status: "played", paymentMode: "tracked" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    const anaPlayer = await prisma.eventPlayer.create({
      data: { eventId: event.id, name: "Ana", userId: ana.userId },
    });
    const carlaPlayer = await prisma.eventPlayer.create({
      data: { eventId: event.id, name: "Carla" },
    });
    await prisma.eventPlayer.create({
      data: { eventId: event.id, name: "Bruno", userId: bruno.userId },
    });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: anaPlayer.id, order: 0, status: "active" },
    });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: carlaPlayer.id, order: 1, status: "active" },
    });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: event.dateTime,
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        teamsSnapshot: JSON.stringify([
          { team: "Reds", players: [{ name: "Ana", order: 0 }] },
          { team: "Blues", players: [{ name: "Carla", order: 0 }] },
        ]),
      },
    });
    const params = { id: event.id, historyId: history.id };

    const score = await patchHistory(ctx(params, { scoreOne: 0, scoreTwo: 9 }, bruno.token, "PATCH"));
    expect(score.status).toBe(403);

    const teams = await patchHistory(ctx(params, {
      teamsSnapshot: [{ team: "Reds", players: [{ name: "Ana", order: 0 }] }],
    }, bruno.token, "PATCH"));
    expect(teams.status).toBe(403);

    const payments = await patchHistory(ctx(params, {
      paymentsSnapshot: [{ playerName: "Ana", amount: 0, status: "paid" }],
    }, bruno.token, "PATCH"));
    expect(payments.status).toBe(403);

    const vote = await castMvpVote(ctx(params, { votedForPlayerId: "name:Carla" }, bruno.token, "POST"));
    expect(vote.status).toBe(403);

    const goal = await createMatchEvent(ctx(params, { type: "goal", team: "one", scorerName: "Ana" }, bruno.token, "POST"));
    expect(goal.status).toBe(403);

    const existing = await prisma.matchEvent.create({
      data: { gameHistoryId: history.id, type: "goal", team: "one", scorerName: "Ana" },
    });
    const removed = await deleteMatchEvent(
      ctx({ ...params, matchEventId: existing.id }, undefined, bruno.token, "DELETE"),
    );
    expect(removed.status).toBe(403);

    // Control: the EventPlayer actually linked to Ana still settles the game.
    const allowed = await patchHistory(ctx(params, { scoreOne: 0, scoreTwo: 9 }, ana.token, "PATCH"));
    expect(allowed.status).toBe(200);
    const allowedGoal = await createMatchEvent(ctx(params, { type: "goal", team: "one", scorerName: "Ana" }, ana.token, "POST"));
    expect(allowedGoal.status).toBe(201);
  });
});
