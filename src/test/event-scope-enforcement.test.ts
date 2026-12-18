import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { authorizeEventMutation } from "~/lib/eventAuthz.server";
import { PUT as cancelGame } from "~/pages/api/events/[id]/cancel";
import { PUT as updatePayments } from "~/pages/api/events/[id]/payments";
import { PUT as updateTitle } from "~/pages/api/events/[id]/title";
import { PUT as updateDateTime } from "~/pages/api/events/[id]/datetime";
import { DELETE as deleteHistory } from "~/pages/api/events/[id]/history/[historyId]";
import { POST as addMatchEvent } from "~/pages/api/events/[id]/history/[historyId]/match-events";
import { DELETE as deleteMatchEvent } from "~/pages/api/events/[id]/history/[historyId]/match-events/[matchEventId]";
import { POST as knowVote } from "~/pages/api/events/[id]/know-player/index";
import { POST as knowDismiss } from "~/pages/api/events/[id]/know-player/dismiss";

vi.mock("~/lib/notificationQueue.server", () => ({
  enqueueNotification: vi.fn().mockResolvedValue(undefined),
  drainNotificationQueue: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/lib/scheduler.server", () => ({
  cancelEventJobs: vi.fn().mockResolvedValue(undefined),
  scheduleEventReminders: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/lib/webhook.server", () => ({
  fireWebhooks: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/lib/priority.server", () => ({
  autoPriorityEnroll: vi.fn().mockResolvedValue(undefined),
}));

/**
 * A bearer token is scoped: authorizing a client for `openid read:events` must
 * not let it cancel a Game or move money. Session cookies carry `["*"]`, so
 * they keep full access. See src/lib/eventAuthz.server.ts.
 */

let ownerId = "";
let ownerToken = "";
let paymentsToken = "";
let readToken = "";
let participantId = "";
let participantReadToken = "";

async function seedUser(prefix: string) {
  const userId = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  await prisma.user.create({
    data: { id: userId, name: prefix, email: `${userId}@test.com`, emailVerified: false },
  });
  return userId;
}

async function mintToken(userId: string, scopes: string) {
  const clientId = `client-${userId}-${Math.random().toString(36).slice(2, 7)}`;
  await prisma.oauthClient.create({
    data: { id: clientId, clientId, redirectUris: "https://example.com/callback" },
  });
  const token = `tok-${clientId}`;
  await prisma.oauthAccessToken.create({
    data: {
      id: `at-${clientId}`,
      token,
      clientId,
      userId,
      scopes,
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  return token;
}

async function seedEvent(owner: string | null) {
  return prisma.event.create({
    data: {
      title: "Scope Event",
      location: "Pitch",
      dateTime: new Date(Date.now() + 86_400_000),
      durationMinutes: 60,
      maxPlayers: 4,
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      ownerId: owner,
      isPublic: false,
    },
  });
}

async function seedUpcomingGame(eventId: string) {
  const game = await prisma.game.create({
    data: { eventId, dateTime: new Date(Date.now() + 86_400_000), status: "upcoming" },
  });
  await prisma.event.update({ where: { id: eventId }, data: { currentGameId: game.id } });
  return game;
}

async function seedCost(eventId: string, linkedUserId?: string) {
  const cost = await prisma.eventCost.create({
    data: { eventId, totalAmount: 30, currency: "EUR" },
  });
  await prisma.playerPayment.create({
    data: { eventCostId: cost.id, playerName: "Ana", amount: 10, status: "pending" },
  });
  if (linkedUserId) {
    await prisma.player.create({
      data: { eventId, name: "Ana", userId: linkedUserId, order: 0 },
    });
  }
  return cost;
}

function putCtx(eventId: string, token: string, body?: unknown) {
  return ctxFor("PUT", eventId, token, body);
}

function ctxFor(method: string, eventId: string, token: string, body?: unknown) {
  return {
    request: new Request("http://localhost/api/test", {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    params: { id: eventId },
    url: new URL("http://localhost/api/test"),
  } as any;
}

/** A link holder: no bearer, no cookie — the share link is the capability. */
function anonymousPutCtx(eventId: string, body?: unknown) {
  return {
    request: new Request("http://localhost/api/test", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    params: { id: eventId },
    url: new URL("http://localhost/api/test"),
  } as any;
}

beforeEach(async () => {
  await resetApiRateLimitStore();
  await prisma.walletTransaction.deleteMany();
  await prisma.eventLog.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.playerInvite.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.player.deleteMany();
  await prisma.playerPayment.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.event.deleteMany();
  await prisma.oauthAccessToken.deleteMany();
  await prisma.oauthClient.deleteMany();
  await prisma.user.deleteMany();

  ownerId = await seedUser("owner");
  ownerToken = await mintToken(ownerId, "write:events");
  paymentsToken = await mintToken(ownerId, "manage:payments");
  readToken = await mintToken(ownerId, "openid read:events");
  participantId = await seedUser("participant");
  participantReadToken = await mintToken(participantId, "openid read:events");
});

describe("event mutation scope enforcement", () => {
  it("denies a read:events token at the seam even when its user owns the Event", async () => {
    const event = await seedEvent(ownerId);
    const authz = await authorizeEventMutation(putCtx(event.id, readToken).request as Request, event);
    expect(authz).toMatchObject({
      allowed: false,
      role: "forbidden",
      reason: "insufficient_scope",
    });
  });

  it("refuses to cancel a Game with a read:events token", async () => {
    const event = await seedEvent(ownerId);
    const game = await seedUpcomingGame(event.id);

    const res = await cancelGame(putCtx(event.id, readToken));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("insufficient_scope");
    expect((await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe("upcoming");
  });

  it("refuses a payments PUT with a read:events token, even for the Owner", async () => {
    const event = await seedEvent(ownerId);
    const cost = await seedCost(event.id);
    const res = await updatePayments(
      putCtx(event.id, readToken, { playerName: "Ana", status: "sent" }),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("insufficient_scope");
    expect(
      (await prisma.playerPayment.findUniqueOrThrow({
        where: { eventCostId_playerName: { eventCostId: cost.id, playerName: "Ana" } },
      })).status,
    ).toBe("pending");
  });

  it("refuses title, datetime and history DELETE with a read:events token", async () => {
    const event = await seedEvent(ownerId);
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: event.dateTime,
        status: "played",
        isFriendly: false,
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
      },
    });

    const title = await updateTitle(putCtx(event.id, readToken, { title: "Hijacked" }));
    expect(title.status).toBe(403);
    expect((await title.json()).error).toBe("insufficient_scope");

    const datetime = await updateDateTime(
      putCtx(event.id, readToken, { dateTime: new Date(Date.now() + 172_800_000).toISOString() }),
    );
    expect(datetime.status).toBe(403);
    expect((await datetime.json()).error).toBe("insufficient_scope");

    const historyRes = await deleteHistory({
      request: putCtx(event.id, readToken).request,
      params: { id: event.id, historyId: history.id },
      url: new URL("http://localhost/api/test"),
    } as any);
    expect(historyRes.status).toBe(403);
    expect((await historyRes.json()).error).toBe("insufficient_scope");

    expect((await prisma.event.findUniqueOrThrow({ where: { id: event.id } })).title).toBe("Scope Event");
    expect(await prisma.gameHistory.findUnique({ where: { id: history.id } })).not.toBeNull();
  });

  it("refuses goal POST and DELETE with a read:events token", async () => {
    const event = await seedEvent(ownerId);
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: event.dateTime,
        status: "played",
        isFriendly: false,
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
      },
    });

    const post = await addMatchEvent({
      request: ctxFor("POST", event.id, readToken, { type: "goal", team: "one" }).request,
      params: { id: event.id, historyId: history.id },
      url: new URL("http://localhost/api/test"),
    } as any);
    expect(post.status).toBe(403);
    expect((await post.json()).error).toBe("insufficient_scope");
    expect(await prisma.matchEvent.count({ where: { gameHistoryId: history.id } })).toBe(0);

    const goal = await prisma.matchEvent.create({
      data: { gameHistoryId: history.id, type: "goal", team: "one" },
    });
    const del = await deleteMatchEvent({
      request: ctxFor("DELETE", event.id, readToken).request,
      params: { id: event.id, historyId: history.id, matchEventId: goal.id },
      url: new URL("http://localhost/api/test"),
    } as any);
    expect(del.status).toBe(403);
    expect((await del.json()).error).toBe("insufficient_scope");
    expect(await prisma.matchEvent.findUnique({ where: { id: goal.id } })).not.toBeNull();
  });

  it("lets a read-only token read through the seam, because a GET is not a mutation", async () => {
    // The seam has ~50 callers including GETs (the webhook delivery log, the
    // settlement read). Refusing a read:events token there would refuse the read
    // the consent screen granted.
    const event = await seedEvent(ownerId);
    const authz = await authorizeEventMutation(ctxFor("GET", event.id, readToken).request as Request, event);
    expect(authz).toMatchObject({ allowed: true, role: "owner" });
  });

  it("lets a manage:webhooks token write its webhook", async () => {
    // Every advertised management scope is a write; only a reads-only token is
    // refused. Pins the capability the consent screen named.
    const webhooksToken = await mintToken(ownerId, "manage:webhooks");
    const event = await seedEvent(ownerId);
    const authz = await authorizeEventMutation(
      ctxFor("POST", event.id, webhooksToken).request as Request,
      event,
    );
    expect(authz).toMatchObject({ allowed: true, role: "owner" });
  });

  it("still treats a bearer token carrying the * scope as full access", async () => {
    const fullToken = await mintToken(ownerId, "*");
    const event = await seedEvent(ownerId);
    const game = await seedUpcomingGame(event.id);
    expect((await cancelGame(putCtx(event.id, fullToken))).status).toBe(200);
    expect((await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe("cancelled");
  });

  it("still lets a no-bearer link holder rename an ownerless unlisted Event", async () => {
    // The seam must not treat the absence of a bearer as insufficient scope: a
    // link holder carries no token at all, and locking them out would break the
    // no-account flow.
    const event = await seedEvent(null);
    const res = await updateTitle(anonymousPutCtx(event.id, { title: "Link Holder Renamed" }));
    expect(res.status).toBe(200);
    expect((await prisma.event.findUniqueOrThrow({ where: { id: event.id } })).title).toBe(
      "Link Holder Renamed",
    );
  });

  it("lets a manage:payments token perform the payment write it exists for", async () => {
    // `EVENT_MUTATION_WRITE_SCOPES` accepts either scope; this pins the
    // manage:payments half so dropping it cannot ship green.
    const event = await seedEvent(ownerId);
    const cost = await seedCost(event.id);
    const res = await updatePayments(
      putCtx(event.id, paymentsToken, { playerName: "Ana", status: "paid" }),
    );
    expect(res.status).toBe(200);
    expect(
      (await prisma.playerPayment.findUniqueOrThrow({
        where: { eventCostId_playerName: { eventCostId: cost.id, playerName: "Ana" } },
      })).status,
    ).toBe("paid");
  });

  it("refuses a linked participant's self-report with a read:events token", async () => {
    const event = await seedEvent(ownerId);
    const cost = await seedCost(event.id, participantId);
    const res = await updatePayments(
      putCtx(event.id, participantReadToken, { playerName: "Ana", status: "sent" }),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("insufficient_scope");
    expect(
      (await prisma.playerPayment.findUniqueOrThrow({
        where: { eventCostId_playerName: { eventCostId: cost.id, playerName: "Ana" } },
      })).status,
    ).toBe("pending");
  });

  it("still lets an Owner holding write:events cancel and mark a payment paid", async () => {
    const event = await seedEvent(ownerId);
    const game = await seedUpcomingGame(event.id);
    expect((await cancelGame(putCtx(event.id, ownerToken))).status).toBe(200);
    expect((await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe("cancelled");

    const second = await seedEvent(ownerId);
    const cost = await seedCost(second.id);
    expect(
      (await updatePayments(putCtx(second.id, ownerToken, { playerName: "Ana", status: "paid" }))).status,
    ).toBe(200);
    expect(
      (await prisma.playerPayment.findUniqueOrThrow({
        where: { eventCostId_playerName: { eventCostId: cost.id, playerName: "Ana" } },
      })).status,
    ).toBe("paid");
  });

  it("refuses a read:events participant token on both know-player write routes, but lets a write token vote", async () => {
    const event = await seedEvent(ownerId);
    await seedCost(event.id, participantId); // linked legacy Player "Ana" for the participant
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Boss" } });
    await prisma.playerRating.create({
      data: { eventId: event.id, name: "Boss", rating: 1100, gamesPlayed: 5 },
    });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Jay" } });

    const voteBody = { candidateName: "Jay", anchorName: "Boss", choice: "candidate" };
    const denied = await knowVote(ctxFor("POST", event.id, participantReadToken, voteBody));
    expect(denied.status).toBe(403);
    expect((await denied.json()).error).toBe("insufficient_scope");
    expect(denied.headers.get("WWW-Authenticate")).toContain("insufficient_scope");

    const deniedDismiss = await knowDismiss(ctxFor("POST", event.id, participantReadToken, { candidateName: "Jay" }));
    expect(deniedDismiss.status).toBe(403);
    expect((await deniedDismiss.json()).error).toBe("insufficient_scope");
    expect(await prisma.knowPlayerVote.count({ where: { eventId: event.id } })).toBe(0);

    // The mobile app's token (write:events + manage:players) votes fine.
    const mobileToken = await mintToken(participantId, "write:events manage:players");
    const allowed = await knowVote(ctxFor("POST", event.id, mobileToken, voteBody));
    expect(allowed.status).toBe(200);
    expect(await prisma.knowPlayerVote.count({ where: { eventId: event.id } })).toBe(1);
  });
});
