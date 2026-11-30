/**
 * ADR 0025 — PlayerInvite lifecycle (backend).
 *
 * Model: PlayerInvite(gameId, eventPlayerId, invitedByUserId, status, token,
 * notifiedAt, respondedAt). @@unique([gameId, eventPlayerId]) — one invite per
 * player per game.
 *
 * Status flow:
 *  pending → accepted  (invitee accepts — QuickJoin path, viaInvite:true)
 *  pending → declined  (invitee declines — keeps PlayerInvite + EventPlayer shell,
 *                        removes GameParticipant + Rsvp for that game)
 *  pending → cancelled (owner/inviter retracts — silent, no webhook)
 *  pending → expired   (lazy: kickoff passed and still pending)
 *
 * Accept = QuickJoin: auto-follow, no password needed, full roster → bench with
 * a player_joined_bench notification. Accept fires player_joined (viaInvite:true).
 * Decline/retract fire nothing.
 */

import { randomBytes } from "crypto";
import { prisma } from "./db.server";
import { createLogger } from "./logger.server";
import { nextGameParticipantOrder } from "./game.server";
import { getNotificationPrefs, wantsInvites } from "./notificationPrefs.server";
import { sendPushToUser } from "./push.server";
import { fireWebhooks } from "./webhook.server";
import { enqueueNotification } from "./notificationQueue.server";
import { createT, type Locale } from "./i18n";
import { checkEventAdmin } from "./auth.helpers.server";
import { movePlayerLedger, systemUserId } from "./payerIdentity.server";
import { upsertEventPlayerForRoster, upsertGameParticipantForRoster } from "./rosterCore.server";

const log = createLogger("invite");

export type PlayerInviteStatus = "pending" | "accepted" | "declined" | "expired" | "cancelled";

/** Notification channels an invite was delivered through (ADR 0025). */
export interface InviteChannels {
  email: boolean;
  webPush: boolean;
  appPush: boolean;
}

const NO_CHANNELS: InviteChannels = { email: false, webPush: false, appPush: false };

/** Minimum time between an invite being sent (or resent) and a resend. */
export const RESEND_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/** Thrown when a resend is attempted before the 24h cooldown has elapsed. */
export class InviteResendCooldownError extends Error {
  readonly retryAfterSeconds: number;
  constructor(retryAfterSeconds: number) {
    super("This invite was sent recently. Wait before resending.");
    this.name = "InviteResendCooldownError";
    this.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterSeconds));
  }
}

/**
 * Which notification channels are enabled for an invitee. Each channel is true
 * only when the invitee opted in (prefs + verified email) AND a delivery
 * surface exists (email provider configured, web push subscription, app push
 * token). When all three are false the inviter should fall back to link sharing.
 */
export async function getInviteChannels(userId: string): Promise<InviteChannels> {
  const prefs = await getNotificationPrefs(userId);
  if (!wantsInvites(prefs)) return NO_CHANNELS;

  const [webSubs, appTokens] = await Promise.all([
    prisma.pushSubscription.count({ where: { userId } }),
    prisma.appPushToken.count({ where: { userId } }),
  ]);

  const pushWanted = prefs.pushEnabled && prefs.gameInvitePush;
  // Decision (owner): game invites never send email — too intrusive. Push only
  // when the invitee opted in; otherwise the inviter falls back to sharing the
  // link themselves. sendGameInvite remains solely for register-invite emails.
  return {
    email: false,
    webPush: pushWanted && webSubs > 0,
    appPush: pushWanted && appTokens > 0,
  };
}

/** Cryptographically random per-invite token (used for /invite/<token> links). */
export function generateInviteToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Lazy expiry: mark a game's pending invites as expired once kickoff has passed.
 * Called on every invite lookup/read path so invites never outlive their game.
 * Also deletes the pending GameParticipant + Rsvp the invite planted — without
 * this the invitee lingers in pendingParticipants as an unremovable "Invited"
 * ghost (prod repro: Luís Lopes / David Ribeiro on Ninjas da Areosa).
 */
export async function expirePendingInvites(gameId: string, now: Date = new Date()): Promise<number> {
  const game = await prisma.game.findUnique({ where: { id: gameId }, select: { dateTime: true } });
  if (!game || game.dateTime > now) return 0;
  const expiring = await prisma.playerInvite.findMany({
    where: { gameId, status: "pending" },
    select: { id: true, eventPlayerId: true },
  });
  if (expiring.length === 0) return 0;
  const eventPlayerIds = expiring.map((i) => i.eventPlayerId);
  await prisma.$transaction([
    prisma.playerInvite.updateMany({
      where: { id: { in: expiring.map((i) => i.id) } },
      data: { status: "expired" },
    }),
    prisma.gameParticipant.deleteMany({
      where: { gameId, eventPlayerId: { in: eventPlayerIds }, status: "pending" },
    }),
    prisma.rsvp.deleteMany({ where: { gameId, eventPlayerId: { in: eventPlayerIds } } }),
  ]);
  return expiring.length;
}

/**
 * Does this request carry a valid `?inviteToken=` for the Event? A valid
 * PlayerInvite token is the organizer's share path: it unlocks a
 * password-locked Event page without a session or the ev_access cookie.
 *
 * Uses the same expiry predicate as `expirePendingInvites` (kickoff passed AND
 * status still pending). A token for a past game stops working unless the
 * invite was accepted — an accepted invite means that person is a player of the
 * occurrence (#1285).
 */
export async function hasValidInviteToken(request: Request, eventId: string): Promise<boolean> {
  try {
    const inviteToken = new URL(request.url).searchParams.get("inviteToken");
    if (!inviteToken) return false;
    const invite = await prisma.playerInvite.findUnique({
      where: { token: inviteToken },
      select: {
        gameId: true,
        status: true,
        eventPlayer: { select: { eventId: true } },
        game: { select: { eventId: true, dateTime: true } },
      },
    });
    if (!invite || (invite.eventPlayer.eventId !== eventId && invite.game?.eventId !== eventId)) {
      return false;
    }
    // A missing game row is not an expiry — it leaves the gate with nothing to
    // say, exactly as before.
    const kickedOff = !!invite.game && invite.game.dateTime <= new Date();
    const stale = kickedOff && invite.status !== "accepted";
    if (stale) {
      // Heal: reuse the shared lazy-expiry helper rather than restating status
      // transitions here. It is a no-op for invites that already left pending.
      if (invite.status === "pending") await expirePendingInvites(invite.gameId);
      return false;
    }
    return true;
  } catch {
    // Ignore malformed URL or DB errors — fall through to the password gate.
    return false;
  }
}

/** Games swept per tick so one run can't hold a request open. */
const PAST_GAME_SWEEP_LIMIT = 100;

/**
 * Eager sweep: expire pending invites for every game that has already kicked
 * off (GH #1273). `expirePendingInvites` is scoped to one gameId and all of its
 * production callers pass either the event's *current* game or the invite's own
 * game behind a human click, so the rows belonging to a lapsed occurrence are
 * never revisited — three of them sat `pending` for seven weeks in prod.
 *
 * Scope is the GAME DATE, never the invite's age: an invite for a game a week
 * out is still actionable, and `PlayerInvite` rows are revivable by re-invite,
 * so an age-based sweep would destroy live invitations.
 *
 * Reuses `expirePendingInvites` per game so the ghost cleanup (pending
 * GameParticipant + Rsvp) is byte-for-byte the same as on the lazy read path.
 */
export async function expirePastGameInvites(now: Date = new Date()): Promise<number> {
  const staleGames = await prisma.playerInvite.findMany({
    where: { status: "pending", game: { dateTime: { lte: now } } },
    select: { gameId: true },
    distinct: ["gameId"],
    orderBy: { gameId: "asc" },
    take: PAST_GAME_SWEEP_LIMIT,
  });
  let expired = 0;
  for (const { gameId } of staleGames) {
    expired += await expirePendingInvites(gameId, now);
  }
  return expired;
}

/**
 * Create a pending PlayerInvite. The caller (API route) is responsible for the
 * preconditions: not already joined, no pending invite, invitee wants invites,
 * invitee not per-event opted-out, not rsvp=no this game, noShowStreak < 2.
 *
 * Creates an EventPlayer shell (userId-linked) when the invitee has never
 * played this event. Fires the player_invited webhook and notifies ONLY the
 * invitee (in-app + push), sets notifiedAt.
 */
export async function createPlayerInvite(opts: {
  eventId: string;
  gameId: string;
  inviteeUserId: string;
  invitedByUserId: string;
  origin: string;
  /**
   * "auto" (default) delivers through every channel the invitee opted into
   * (email / web push / app push + in-app feed). "link-only" creates the
   * token silently — no notification at all — for the share-a-link flow where
   * the inviter delivers the URL themselves (less intrusive friend-to-friend
   * invites). notifiedAt stays null so the 24h resend cooldown never blocks.
   */
  delivery?: "auto" | "link-only";
}): Promise<{ inviteId: string; token: string; inviteUrl: string; channels: InviteChannels }> {
  const { eventId, gameId, inviteeUserId, invitedByUserId, origin } = opts;
  const linkOnly = opts.delivery === "link-only";
  const user = await prisma.user.findUnique({
    where: { id: inviteeUserId },
    select: { id: true, name: true },
  });
  if (!user) throw new Error("Invitee not found.");

  const ep = await upsertEventPlayerForRoster(eventId, { name: user.name, userId: inviteeUserId, user }, prisma);

  const token = generateInviteToken();
  const invite = await prisma.$transaction(async (tx) => {
    // Guard: don't overwrite an active roster spot. The API route's
    // inviteBlockReason should have blocked this, but handle race/concurrency.
    const existingParticipant = await tx.gameParticipant.findUnique({
      where: { gameId_eventPlayerId: { gameId, eventPlayerId: ep.id } },
    });
    if (existingParticipant && existingParticipant.status === "active" && !existingParticipant.archivedAt) {
      throw new Error("This user is already on the player list.");
    }

    const inv = await tx.playerInvite.upsert({
      where: { gameId_eventPlayerId: { gameId, eventPlayerId: ep.id } },
      create: {
        gameId,
        eventPlayerId: ep.id,
        invitedByUserId,
        status: "pending",
        token,
        // link-only invites stay silent — notifiedAt null means "never delivered",
        // which also keeps the resend cooldown from ever blocking.
        notifiedAt: linkOnly ? null : new Date(),
      },
      update: {
        invitedByUserId,
        status: "pending",
        token,
        notifiedAt: linkOnly ? null : new Date(),
        respondedAt: null,
      },
    });

    // ADR 0025: pending roster entry — visible to participants/owner as
    // "Invited", counts toward nothing (roster/bench/payments/teams).
    // Use upsert so re-invites after cancel/expire (which leave a pending
    // GameParticipant) don't hit the (gameId, eventPlayerId) unique constraint
    // for Tiago Magalhães repro: Unique constraint failed on (gameId, eventPlayerId).
    await upsertGameParticipantForRoster({ gameId, eventPlayerId: ep.id, status: "pending" }, tx);

    return inv;
  });

  const inviteUrl = `${origin}/invite/${token}`;

  const channels = linkOnly
    ? NO_CHANNELS
    : await deliverInviteNotification({ userId: inviteeUserId, eventId, inviteUrl, inviteToken: token, invitedByUserId });
  if (!linkOnly) {
    // Persist which channels were used so admins can see delivery info on the
    // roster (and the resend cooldown can be enforced per invite).
    await prisma.playerInvite.update({
      where: { id: invite.id },
      data: {
        sentViaEmail: channels.email,
        sentViaWebPush: channels.webPush,
        sentViaAppPush: channels.appPush,
        notifiedAt: new Date(),
      },
    });
  }
  fireWebhooks(eventId, "player_invited", { playerName: user.name, inviteUrl }).catch(() => {});

  log.info({ inviteId: invite.id, eventId, inviteeUserId, invitedByUserId, delivery: opts.delivery ?? "auto", channels }, "Player invite created");
  return { inviteId: invite.id, token, inviteUrl, channels };
}

/**
 * Accept a pending account-targeted invite when the invitee joins through the
 * direct roster endpoint instead of the invite URL. The caller has already
 * created/activated the roster rows; this helper reconciles the invitation
 * lifecycle and RSVP without emitting a second join notification.
 */
export async function acceptPendingAccountInviteForDirectJoin(opts: {
  eventId: string;
  gameId: string;
  userId: string;
}): Promise<boolean> {
  const invite = await prisma.playerInvite.findFirst({
    where: {
      gameId: opts.gameId,
      status: "pending",
      eventPlayer: { eventId: opts.eventId, userId: opts.userId },
    },
    select: { id: true, eventPlayerId: true },
  });
  if (!invite) return false;

  const respondedAt = new Date();
  return prisma.$transaction(async (tx) => {
    const accepted = await tx.playerInvite.updateMany({
      where: { id: invite.id, status: "pending" },
      data: { status: "accepted", respondedAt },
    });
    if (accepted.count === 0) return false;

    await tx.gameParticipant.updateMany({
      where: { gameId: opts.gameId, eventPlayerId: invite.eventPlayerId },
      data: { status: "active", archivedAt: null },
    });
    await tx.rsvp.upsert({
      where: { eventPlayerId_gameId: { eventPlayerId: invite.eventPlayerId, gameId: opts.gameId } },
      create: { eventPlayerId: invite.eventPlayerId, gameId: opts.gameId, status: "yes", respondedAt },
      update: { status: "yes", respondedAt },
    });
    return true;
  });
}

/**
 * Re-send an existing pending PlayerInvite through all currently-enabled
 * notification channels (ADR 0025). Enforces a 24h cooldown since the last
 * delivery. Allowed for the event owner, an event admin, or the original
 * inviter. The invite token is kept — previously shared links stay valid.
 */
export async function resendPlayerInvite(opts: {
  eventId: string;
  inviteId: string;
  requestedByUserId: string;
  origin: string;
}): Promise<{ inviteId: string; token: string; inviteUrl: string; channels: InviteChannels; notifiedAt: Date }> {
  const { eventId, inviteId, requestedByUserId, origin } = opts;

  let invite: { id: string; gameId: string; status: string; token: string; notifiedAt: Date | null; invitedByUserId: string; eventPlayer: { userId: string | null } } | null =
    await prisma.playerInvite.findUnique({
      where: { id: inviteId },
      select: {
        id: true,
        gameId: true,
        status: true,
        token: true,
        notifiedAt: true,
        invitedByUserId: true,
        eventPlayer: { select: { userId: true } },
      },
    });
  // Backward compat: pre-fix clients sent EventPlayer id (invited[].id) instead of
  // PlayerInvite id. Fall back to lookup by EventPlayer for the current game.
  if (!invite) {
    const eventForFallback = await prisma.event.findUnique({ where: { id: eventId }, select: { currentGameId: true } });
    if (eventForFallback?.currentGameId) {
      invite = await prisma.playerInvite.findFirst({
        where: { eventPlayerId: inviteId, gameId: eventForFallback.currentGameId },
        select: {
          id: true,
          gameId: true,
          status: true,
          token: true,
          notifiedAt: true,
          invitedByUserId: true,
          eventPlayer: { select: { userId: true } },
        },
      });
    }
  }
  if (!invite || invite.eventPlayer.userId === null) throw new Error("Invite not found.");
  // From here on, use the resolved invite id (handles EventPlayer-id fallback)
  const resolvedInviteId = invite.id;

  // Verify the invite belongs to this event via its game.
  const game = await prisma.game.findUnique({ where: { id: invite.gameId }, select: { eventId: true } });
  if (!game || game.eventId !== eventId) throw new Error("Invite not found.");

  const [isEventAdmin, owner] = await Promise.all([
    checkEventAdmin(eventId, requestedByUserId).catch(() => false),
    prisma.event.findUnique({ where: { id: eventId }, select: { ownerId: true } }),
  ]);
  const isOwnerOrInviter = owner?.ownerId === requestedByUserId || invite.invitedByUserId === requestedByUserId;
  if (!isOwnerOrInviter && isEventAdmin !== true) {
    throw new Error("Only the owner, an admin, or the inviter can resend an invite.");
  }
  if (invite.status !== "pending") throw new Error("This invite is no longer pending.");

  if (invite.notifiedAt) {
    const elapsed = Date.now() - invite.notifiedAt.getTime();
    if (elapsed < RESEND_COOLDOWN_MS) {
      throw new InviteResendCooldownError((RESEND_COOLDOWN_MS - elapsed) / 1000);
    }
  }

  const inviteeUserId = invite.eventPlayer.userId;
  const user = await prisma.user.findUnique({ where: { id: inviteeUserId }, select: { name: true } });
  if (!user) throw new Error("Invitee not found.");

  const inviteUrl = `${origin}/invite/${invite.token}`;
  const channels = await deliverInviteNotification({ userId: inviteeUserId, eventId, inviteUrl, inviteToken: invite.token, invitedByUserId: requestedByUserId });

  const notifiedAt = new Date();
  await prisma.playerInvite.update({
    where: { id: resolvedInviteId },
    data: {
      sentViaEmail: channels.email,
      sentViaWebPush: channels.webPush,
      sentViaAppPush: channels.appPush,
      notifiedAt,
    },
  });

  fireWebhooks(eventId, "player_invited", { playerName: user.name, inviteUrl }).catch(() => {});
  log.info({ inviteId: resolvedInviteId, eventId, inviteeUserId, requestedByUserId, channels }, "Player invite resent");

  return { inviteId: resolvedInviteId, token: invite.token, inviteUrl, channels, notifiedAt };
}

async function deliverInviteNotification(opts: { userId: string; eventId: string; inviteUrl: string; inviteToken: string; invitedByUserId: string }): Promise<InviteChannels> {
  const prefs = await getNotificationPrefs(opts.userId);
  // Global kill switch: nothing is sent (no in-app row either).
  if (!wantsInvites(prefs)) return NO_CHANNELS;
  const channels = await getInviteChannels(opts.userId);

  const [event, inviterToken] = await Promise.all([
    prisma.event.findUnique({ where: { id: opts.eventId }, select: { title: true, dateTime: true, location: true, sport: true } }),
    // The inviter's push locale (AppPushToken) — the push is composed by them.
    prisma.appPushToken.findFirst({ where: { userId: opts.invitedByUserId }, select: { locale: true } }),
  ]);
  const title = event?.title ?? "Game";

  const key = "notifyPlayerInvited" as const;
  // In-app feed: store key + params, rendered client-side in the RECEIVER's locale.
  await prisma.inAppNotification.create({
    data: {
      userId: opts.userId,
      eventId: opts.eventId,
      type: "player_invited",
      title,
      body: `${key}:${JSON.stringify({ event: title })}`,
      url: opts.inviteUrl,
    },
  });

  if (channels.webPush || channels.appPush) {
    // Push body is composed by the inviter — render it in the INVITER's locale.
    // Tap opens the EVENT page; the inviteToken + sport/startsAt/location ride in
    // the FCM data payload so the Android app can offer Accept/Decline quick
    // actions on an informed notification (ADR 0025). The web in-app feed keeps
    // the /invite/<token> URL. Time is sent as ISO — the device renders it in
    // the receiver's own timezone/locale.
    const inviterLocale = (inviterToken?.locale as Locale) ?? "en";
    const t = createT(inviterLocale);
    sendPushToUser(opts.userId, title, t(key, { event: title }), `/events/${opts.eventId}`, {
      type: "player_invited",
      eventId: opts.eventId,
      inviteToken: opts.inviteToken,
      ...(event?.sport ? { sport: event.sport } : {}),
      ...(event ? { startsAt: event.dateTime.toISOString() } : {}),
      ...(event?.location ? { location: event.location } : {}),
    }).catch(() => {});
  }

  // No email channel: game invites are push-only (if opted in) + share-link.

  return channels;
}

/**
 * Create a silent (link-only) invite for an ANONYMOUS EventPlayer shell —
 * guests have no account, so there is nobody to notify. The inviter shares
 * the /invite/<token> URL themselves; the first logged-in user who opens it
 * claims the EventPlayer row and joins as that player.
 */
export async function createGuestPlayerInvite(opts: {
  eventId: string;
  gameId: string;
  eventPlayerId: string;
  invitedByUserId: string;
  origin: string;
}): Promise<{ inviteId: string; token: string; inviteUrl: string; channels: InviteChannels }> {
  const { eventId, gameId, eventPlayerId, invitedByUserId } = opts;
  const token = generateInviteToken();

  const invite = await prisma.$transaction(async (tx) => {
    // Same active-roster guard as account invites.
    const existingParticipant = await tx.gameParticipant.findUnique({
      where: { gameId_eventPlayerId: { gameId, eventPlayerId } },
    });
    if (existingParticipant && existingParticipant.status === "active" && !existingParticipant.archivedAt) {
      throw new Error("This player is already on the player list.");
    }

    const inv = await tx.playerInvite.upsert({
      where: { gameId_eventPlayerId: { gameId, eventPlayerId } },
      create: {
        gameId,
        eventPlayerId,
        invitedByUserId,
        status: "pending",
        token,
        notifiedAt: null,
      },
      update: {
        invitedByUserId,
        status: "pending",
        token,
        notifiedAt: null,
        respondedAt: null,
      },
    });
    await upsertGameParticipantForRoster({ gameId, eventPlayerId, status: "pending" }, tx);
    return inv;
  });

  const inviteUrl = `${opts.origin}/invite/${token}`;
  const playerName = (await prisma.eventPlayer.findUniqueOrThrow({
    where: { id: eventPlayerId },
    select: { name: true },
  })).name;
  fireWebhooks(eventId, "player_invited", { playerName, inviteUrl }).catch(() => {});
  log.info({ inviteId: invite.id, eventId, gameId, eventPlayerId, delivery: "guest-link" }, "Guest invite created");

  return { inviteId: invite.id, token, inviteUrl, channels: NO_CHANNELS };
}

/**
 * Accept a pending invite. Returns { status, bench } where bench=true means the
 * invitee joined the bench (roster full). Throws on invalid/expired/claimed
 * invites.
 *
 * Three caller shapes (ADR 0026):
 *  - registered invitee: userId set, eventPlayer.userId matches → joins + follows
 *  - claim: userId set, eventPlayer anonymous → binds the row to that account
 *  - guest accept: userId null OR asGuest → joins without binding any account
 */
export async function acceptPlayerInvite(opts: {
  token: string;
  userId: string | null;
  eventId: string;
  gameId: string;
  maxPlayers: number;
  /** Force guest semantics even for an authenticated viewer ("Join as <guest>"). */
  asGuest?: boolean;
}): Promise<{ status: "accepted"; bench: boolean }> {
  const { token, userId, eventId, gameId, maxPlayers } = opts;

  await expirePendingInvites(gameId);

  const invite = await prisma.playerInvite.findUnique({
    where: { token },
    include: { eventPlayer: { select: { userId: true, name: true } } },
  });
  if (!invite || invite.gameId !== gameId) throw new Error("Invite not found.");
  if (invite.status !== "pending") {
    throw new Error(invite.status === "expired" ? "This invite has expired." : "This invite is no longer pending.");
  }
  const claimingGuest = !!userId && !opts.asGuest && invite.eventPlayer.userId === null;
  if (invite.eventPlayer.userId !== null && invite.eventPlayer.userId !== userId) {
    throw new Error("This invite is not for your account.");
  }

  const existing = await prisma.gameParticipant.findUnique({
    where: { gameId_eventPlayerId: { gameId, eventPlayerId: invite.eventPlayerId } },
  });
  // Pending invites have a GameParticipant with status "pending" — accepting
  // upgrades it. Only an ACTIVE membership blocks the accept.
  if (existing && !existing.archivedAt && existing.status === "active") {
    throw new Error("You are already on the player list.");
  }

  const order = await nextGameParticipantOrder(gameId);
  const bench = order >= maxPlayers;

  await prisma.$transaction(async (tx) => {
    if (claimingGuest && userId) {
      // Claim the anonymous shell for the accepting account. Guard against a
      // concurrent claim: only update while the row is still unlinked.
      const claimed = await tx.eventPlayer.updateMany({
        where: { id: invite.eventPlayerId, userId: null },
        data: { userId },
      });
      if (claimed.count === 0) throw new Error("This invite was already claimed by another account.");
      // The claimant inherits the guest's money history (ADR 0026).
      await movePlayerLedger(tx, {
        eventId,
        fromUserId: systemUserId(eventId, invite.eventPlayer.name),
        toUserId: userId,
      });
    }
    // First-come-first-served: claim the pending invite atomically. Two
    // concurrent accepts both pass the pre-check above, so the transition must
    // be guarded on the status here; the loser updates 0 rows and rolls back.
    const accepted = await tx.playerInvite.updateMany({
      where: { id: invite.id, status: "pending" },
      data: { status: "accepted", respondedAt: new Date() },
    });
    if (accepted.count === 0) throw new Error("This invite is no longer pending.");

    await tx.gameParticipant.upsert({
      where: { gameId_eventPlayerId: { gameId, eventPlayerId: invite.eventPlayerId } },
      create: { gameId, eventPlayerId: invite.eventPlayerId, order, status: "active" },
      update: { archivedAt: null, order, status: "active" },
    });

    await tx.rsvp.upsert({
      where: { eventPlayerId_gameId: { eventPlayerId: invite.eventPlayerId, gameId } },
      create: { eventPlayerId: invite.eventPlayerId, gameId, status: "yes", respondedAt: new Date() },
      update: { status: "yes", respondedAt: new Date() },
    });

    // Auto-follow on accept (only meaningful for an authenticated joiner)
    if (userId) {
      await tx.eventFollow.upsert({
        where: { eventId_userId: { eventId, userId } },
        create: { eventId, userId },
        update: {},
      });
    }
  });

  const url = `${process.env.PUBLIC_URL ?? "https://convocados.cabeda.dev"}/events/${eventId}`;
  const [event, user] = await Promise.all([
    prisma.event.findUnique({ where: { id: eventId }, select: { title: true } }),
    userId
      ? prisma.user.findUnique({ where: { id: userId }, select: { name: true } })
      : Promise.resolve(null),
  ]);
  const eventTitle = event?.title ?? "Game";
  const userName = user?.name ?? invite.eventPlayer.name;
  const spotsLeft = bench ? 0 : Math.max(0, maxPlayers - order - 1);

  if (bench) {
    const benchPosition = order - maxPlayers + 1;
    await enqueueNotification(eventId, "player_joined_bench", {
      title: eventTitle,
      key: "notifyPlayerJoinedBench",
      params: { name: userName, position: String(benchPosition) },
      url,
      spotsLeft: 0,
    });
  } else {
    await enqueueNotification(eventId, "player_joined", {
      title: eventTitle,
      key: "notifyPlayerJoined",
      params: { name: userName },
      url,
      spotsLeft,
    });
  }

  // player_joined webhook with viaInvite:true (existing event type + flag)
  fireWebhooks(eventId, "player_joined", { playerName: userName, isActive: !bench, spotsLeft, viaInvite: true }).catch(() => {});

  return { status: "accepted", bench };
}

/**
 * Decline a pending invite. Removes the GameParticipant + Rsvp for this game,
 * keeps the PlayerInvite record (status=declined) and the EventPlayer shell.
 * Fires no webhook. Throws when the invite isn't for the caller or not pending.
 */
export async function declinePlayerInvite(opts: { token: string; userId: string | null; gameId: string }): Promise<{ status: "declined" }> {
  const { token, userId, gameId } = opts;

  await expirePendingInvites(gameId);

  const invite = await prisma.playerInvite.findUnique({ where: { token }, include: { eventPlayer: { select: { userId: true } } } });
  if (!invite || invite.gameId !== gameId) throw new Error("Invite not found.");
  if (invite.status !== "pending") throw new Error(invite.status === "expired" ? "This invite has expired." : "This invite is no longer pending.");
  // Guest links (anonymous shell) may be declined by anyone with the token.
  if (invite.eventPlayer.userId !== null && invite.eventPlayer.userId !== userId) {
    throw new Error("This invite is not for your account.");
  }

  await prisma.$transaction(async (tx) => {
    await tx.playerInvite.update({
      where: { id: invite.id },
      data: { status: "declined", respondedAt: new Date() },
    });
    await tx.gameParticipant.deleteMany({ where: { gameId, eventPlayerId: invite.eventPlayerId } });
    // Persist the answer as RSVP=no (not just delete): it's the only
    // suppression signal for GUEST rows (no prefs/invite history to key on)
    // and keeps suggestion/recruitment exclusion consistent for everyone.
    await tx.rsvp.upsert({
      where: { eventPlayerId_gameId: { eventPlayerId: invite.eventPlayerId, gameId } },
      create: { eventPlayerId: invite.eventPlayerId, gameId, status: "no", respondedAt: new Date() },
      update: { status: "no", respondedAt: new Date() },
    });
  });

  return { status: "declined" };
}

/**
 * Retract a pending invite (owner or inviter). Silent — no webhook, no notify.
 * Throws when the caller is not the owner or the original inviter.
 */
export async function retractPlayerInvite(opts: { inviteId: string; userId: string; eventId: string }): Promise<{ status: "cancelled" }> {
  const { inviteId, userId, eventId } = opts;

  // Backward compat: pre-fix clients sent the EventPlayer id (invited[].id)
  // instead of the PlayerInvite id (invited[].inviteId). Fall back to lookup
  // by EventPlayer for the current game, mirroring resendPlayerInvite.
  let invite: { id: string; gameId: string; invitedByUserId: string; eventPlayerId: string } | null =
    await prisma.playerInvite.findUnique({
      where: { id: inviteId },
      select: { id: true, gameId: true, invitedByUserId: true, eventPlayerId: true },
    });
  if (!invite) {
    const eventForFallback = await prisma.event.findUnique({ where: { id: eventId }, select: { currentGameId: true } });
    if (eventForFallback?.currentGameId) {
      invite = (await prisma.playerInvite.findFirst({
        where: { eventPlayerId: inviteId, gameId: eventForFallback.currentGameId },
        select: { id: true, gameId: true, invitedByUserId: true, eventPlayerId: true },
      })) ?? null;
    }
  }
  if (!invite) throw new Error("Invite not found.");

  // Verify the invite belongs to this event via its game.
  const game = await prisma.game.findUnique({ where: { id: invite.gameId }, select: { eventId: true } });
  if (!game || game.eventId !== eventId) throw new Error("Invite not found.");

  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { ownerId: true } });
  const isOwnerOrInviter = event?.ownerId === userId || invite.invitedByUserId === userId;
  const isEventAdmin = await checkEventAdmin(eventId, userId).catch(() => false);
  if (!isOwnerOrInviter && isEventAdmin !== true) {
    throw new Error("Only the owner, an admin, or the inviter can retract an invite.");
  }

  // Cancel the pending invite and clear the roster ghost (pending GameParticipant
  // + Rsvp) that createPlayerInvite planted. Without this the invitee lingers in
  // pendingParticipants, still renders as "Invited" with a null inviteId, and a
  // second remove sends the EventPlayer id → "Invite not found."
  const res = await prisma.$transaction(async (tx) => {
    const cancelled = await tx.playerInvite.updateMany({
      where: { id: invite.id, status: "pending" },
      data: { status: "cancelled", respondedAt: new Date() },
    });
    if (cancelled.count === 0) return 0;
    await tx.gameParticipant.deleteMany({ where: { gameId: invite.gameId, eventPlayerId: invite.eventPlayerId, status: "pending" } });
    await tx.rsvp.deleteMany({ where: { gameId: invite.gameId, eventPlayerId: invite.eventPlayerId } });
    return cancelled.count;
  });
  if (res === 0) {
    // Invite exists but isn't pending (expired by a read path, cancelled by a
    // concurrent retract, cascade-orphaned by a merge…). The roster must never
    // keep the pending GameParticipant ghost it planted — heal it and report
    // success instead of stranding the owner with an unremovable "Invited" chip.
    await prisma.$transaction([
      prisma.gameParticipant.deleteMany({
        where: { gameId: invite.gameId, eventPlayerId: invite.eventPlayerId, status: "pending" },
      }),
      prisma.rsvp.deleteMany({ where: { gameId: invite.gameId, eventPlayerId: invite.eventPlayerId } }),
    ]);
    return { status: "cancelled" };
  }

  return { status: "cancelled" };

  return { status: "cancelled" };
}