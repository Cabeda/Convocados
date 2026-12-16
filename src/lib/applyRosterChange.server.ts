/**
 * applyRosterChange seam (c5, part 3).
 *
 * The join/bench/gate/notification core of POST /api/events/:id/players,
 * extracted from the route so roster-join decisions live behind one lib
 * interface instead of a 550-line handler. The route keeps HTTP concerns
 * (rate limiting, idempotency replay, session/origin extraction, pre-body
 * guards, Response wrapping) and delegates everything after body parsing.
 *
 * Returns a framework-free `{ status, body }` result; the route wraps it
 * in a Response.
 */
import { Prisma } from "@prisma/client";
import type { Event as PrismaEvent } from "@prisma/client";
import { prisma } from "./db.server";
import { enqueueNotification, drainNotificationQueue } from "./notificationQueue.server";
import { sendGameInvite, sendPlayerJoinedOwnerNotification, sendPlayerInviteToRegister } from "./email.server";
import { sendPushToUser } from "./push.server";
import { getNotificationPrefs, wantsGameInviteEmail } from "./notificationPrefs.server";
import { fireWebhooks } from "./webhook.server";
import { syncPaymentsForEvent } from "./payments.server";
import { syncGamePayments } from "./settlement.server";
import { getOutstandingBalance, getGateBalance } from "./balance.server";
import { decidePaymentGate } from "./paymentGate";
import { logEvent } from "./eventLog.server";
import { createLogger } from "./logger.server";
import { normalizeForMatch } from "./stringMatch";
import { isSystemUserId } from "./payerIdentity.server";
import { enqueuePushSetupHintSafe } from "./pushSetupHint";
import { getRosterCapacity } from "./roster.server";
import { acceptPendingAccountInviteForDirectJoin } from "./invite.server";
import { readPosition } from "./positions";
import { upsertEventPlayerForRoster, upsertGameParticipantForRoster } from "./rosterCore.server";
import { movePlayerToEndOfList, rejoinPlayerToCurrentGame } from "./rosterChange.server";
import { finishRosterAdd } from "./teamFormation.server";
import { isCurrentGameCancelled } from "./currentGame.server";
import { isGameEnded } from "./gameStatus";
import { notifyKnowPlayer } from "./playerSeeding.server";

const log = createLogger("players-api");

export type ApplyRosterChangeResult = {
  status: number;
  body: Record<string, unknown>;
};

export type ApplyRosterChangeSession = {
  user?: { id?: string; name?: string };
} | null;

export type ApplyRosterChangeInput = {
  eventId: string;
  origin: string;
  session: ApplyRosterChangeSession;
  /** Webhook/notification actor: session user id, x-client-id, or undefined. */
  senderClientId?: string;
  body: {
    name?: unknown;
    linkToAccount?: unknown;
    email?: unknown;
    position?: unknown;
    /** Explicit account id (organizer/MCP paths); mirrors resolveRosterTarget. */
    userId?: unknown;
  };
  /** Event pre-fetched by the route (post 404/pickup/ended guards). */
  event: PrismaEvent;
};

// ── Invite email rate-limit stores ────────────────────────────────────────────
// Per-event: max 10 unique invite emails per event per 24h
// Per-sender: max 20 invite emails per authenticated user per 24h across all events
interface InviteRateEntry { emails: Set<string>; expiresAt: number }
const invitePerEventStore = new Map<string, InviteRateEntry>();
const invitePerSenderStore = new Map<string, InviteRateEntry>();
const INVITE_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_INVITES_PER_EVENT = 10;
const MAX_INVITES_PER_SENDER = 20;

function canSendInviteEmail(eventId: string, senderId: string, email: string): boolean {
  const now = Date.now();
  // Per-event check
  let eventEntry = invitePerEventStore.get(eventId);
  if (!eventEntry || eventEntry.expiresAt < now) {
    eventEntry = { emails: new Set(), expiresAt: now + INVITE_WINDOW_MS };
    invitePerEventStore.set(eventId, eventEntry);
  }
  if (eventEntry.emails.size >= MAX_INVITES_PER_EVENT && !eventEntry.emails.has(email)) return false;

  // Per-sender check
  let senderEntry = invitePerSenderStore.get(senderId);
  if (!senderEntry || senderEntry.expiresAt < now) {
    senderEntry = { emails: new Set(), expiresAt: now + INVITE_WINDOW_MS };
    invitePerSenderStore.set(senderId, senderEntry);
  }
  if (senderEntry.emails.size >= MAX_INVITES_PER_SENDER && !senderEntry.emails.has(email)) return false;

  return true;
}

function recordInviteEmail(eventId: string, senderId: string, email: string): void {
  const now = Date.now();
  let eventEntry = invitePerEventStore.get(eventId);
  if (!eventEntry || eventEntry.expiresAt < now) {
    eventEntry = { emails: new Set(), expiresAt: now + INVITE_WINDOW_MS };
    invitePerEventStore.set(eventId, eventEntry);
  }
  eventEntry.emails.add(email);

  let senderEntry = invitePerSenderStore.get(senderId);
  if (!senderEntry || senderEntry.expiresAt < now) {
    senderEntry = { emails: new Set(), expiresAt: now + INVITE_WINDOW_MS };
    invitePerSenderStore.set(senderId, senderEntry);
  }
  senderEntry.emails.add(email);
}

/** Reset invite rate-limit stores. Used in tests. */
export function resetInviteRateLimitStores(): void {
  invitePerEventStore.clear();
  invitePerSenderStore.clear();
}

/**
 * Enqueue the push notifications for a completed join: the player_joined(/_bench)
 * job, plus game_full / few_spots_left when the roster crosses those marks.
 *
 * Single source of truth for the fresh-join path and for every re-join path
 * (via notifyPlayerJoined). The fan-out used to be duplicated, and the copy on
 * the re-join side was missing entirely (#1372) — so it lives here once.
 */
async function enqueueJoinNotifications(input: {
  event: PrismaEvent;
  playerName: string;
  isOnBench: boolean;
  spotsLeft: number;
  rosterCount: number;
  url: string;
  senderClientId?: string;
}): Promise<void> {
  const { event, playerName, isOnBench, spotsLeft, rosterCount, url, senderClientId } = input;
  const eventId = event.id;

  if (isOnBench) {
    // ADR 0018: Include bench position in notification body
    const benchPosition = rosterCount - event.maxPlayers + 1;
    await enqueueNotification(eventId, "player_joined_bench", {
      title: event.title,
      key: "notifyPlayerJoinedBench",
      params: { name: playerName, position: String(benchPosition) },
      url,
      spotsLeft,
    }, senderClientId);
  } else {
    await enqueueNotification(eventId, "player_joined", {
      title: event.title,
      key: "notifyPlayerJoined",
      params: { name: playerName },
      url,
      spotsLeft,
    }, senderClientId);
  }

  // A newcomer with no games yet needs their first "know this player" reads;
  // invite the group once (deduped inside) instead of making the organizer
  // chase opinions player by player.
  await notifyKnowPlayer(event, playerName, url).catch((err) => {
    log.error({ eventId, playerName, err }, "Failed to enqueue know-player invite");
  });

  if (spotsLeft === 0) {
    await enqueueNotification(eventId, "game_full", {
      title: event.title,
      key: "notifyGameFullAlert",
      params: { name: playerName },
      url,
      spotsLeft: 0,
    }, senderClientId);
  } else if (spotsLeft > 0 && spotsLeft <= (event.recruitmentThreshold ?? 3) && !isOnBench) {
    // ADR 0017: "Few spots left" — Tier 1, deduped per fill-cycle (reset when player leaves)
    if (!event.fewSpotsLeftNotified) {
      await enqueueNotification(eventId, "few_spots_left", {
        title: event.title,
        key: "notifyFewSpotsLeft",
        params: { title: event.title, n: String(spotsLeft) },
        url: `${url}?action=join`,
        spotsLeft,
      }, senderClientId);
      await prisma.event.update({ where: { id: eventId }, data: { fewSpotsLeftNotified: true } });
    }
  }
}

/**
 * Fire player_joined (+ game_full when the roster fills) webhooks, log the
 * player_added activity, and enqueue the matching push notification for ANY
 * join path. The re-join paths (after a leave or a recurring reset) used to
 * return early and silently skipped both — the external gateway (e.g. a
 * WhatsApp bridge) never heard about returning players. Webhooks were later
 * added here, but the push still was not: no NotificationJob was created, so
 * a returning player generated no Android/iOS push (prod
 * cmmkfrx8b0000o2ixrix1yp2m, 2026-10-11). Enqueue here so every join path
 * behaves exactly like the fresh-join path below.
 */
async function notifyPlayerJoined(input: {
  event: PrismaEvent;
  playerName: string;
  /** Active spots left BEFORE this join (game-scoped under ADR 0016). */
  spotsLeftBefore: number;
  /** Total roster count (active + bench) BEFORE this join — bench position. */
  rosterCount: number;
  /** Who performed the join: a player/user name, or "anonymous". */
  actor: string;
  origin: string;
  senderClientId?: string;
}) {
  const { event, playerName, rosterCount, spotsLeftBefore, actor, origin, senderClientId } = input;
  // spotsLeftBefore is the Roster's remaining capacity BEFORE this join (ADR 0016).
  // Legacy Player rows must not be used here: they accumulate across recurring
  // occurrences and would wrongly fire game_full on a 4/10 roster. The join fills
  // one more spot, or takes the bench when no spot is left.
  const isOnBench = spotsLeftBefore === 0;
  const spotsLeft = isOnBench ? 0 : spotsLeftBefore - 1;
  const url = `${origin}/events/${event.id}`;
  const data = { playerName, isActive: !isOnBench, spotsLeft, actor };
  fireWebhooks(event.id, "player_joined", data).catch(() => {});
  if (spotsLeft === 0) fireWebhooks(event.id, "game_full", data).catch(() => {});
  logEvent(event.id, "player_added", null, null, { playerName }).catch(() => {});

  // Same notification fan-out as the fresh-join path — single source of truth
  // for player_joined, game_full and few_spots_left.
  await enqueueJoinNotifications({ event, playerName, isOnBench, spotsLeft, rosterCount, url, senderClientId });

  // Fire-and-forget: the roster commit already landed, so a stalled push must
  // not hold the response. The queue's claim lease (#1735) reclaims a batch cut
  // short by a deploy.
  if (!process.env.VITEST) {
    void drainNotificationQueue().catch((err) => {
      log.error({ eventId: event.id, err }, "Failed to drain notification queue");
    });
  }
}

/**
 * Apply a join/re-join change to the roster: resolve the player identity,
 * enforce bench/payment/identity gates, persist Player/EventPlayer/
 * GameParticipant rows, sync teams and payments, and enqueue notifications,
 * webhooks and invite emails.
 */
export async function applyRosterChange(input: ApplyRosterChangeInput): Promise<ApplyRosterChangeResult> {
  const { eventId, origin, session, senderClientId, event } = input;
  const { name, linkToAccount, email, userId } = input.body;

  // The occurrence guards belong to the seam, not to each caller: a cancelled
  // current Game freezes the roster and a played Game accepts no adds. POST
  // /players, POST /roster and MCP add_player all land here (#1793).
  if (await isCurrentGameCancelled(event.currentGameId)) {
    return { status: 409, body: { error: "This game has been cancelled." } };
  }
  if (isGameEnded(event.dateTime, event.durationMinutes)) {
    return {
      status: 403,
      body: { error: "The game has already ended — players can no longer be added." },
    };
  }
  // #1448: a position is optional and free-form input is refused — free text
  // here would make the rotation suggestion's input meaningless.
  const parsedPosition = readPosition(input.body.position);
  if (!parsedPosition.ok) {
    return { status: 400, body: { error: "Unknown position. Use GK, DEF, MID or FWD." } };
  }

  // ADR 0016: the authoritative roster is the current game's GameParticipant
  // rows, NOT the legacy Player rows (which accumulate across recurring
  // occurrences — 19 active rows here while the game has 4 players). Snapshot
  // the ACTIVE count BEFORE this join so spotsLeft/bench logic sees the real
  // roster and game_full fires only when the current game actually fills.
  const { totalCount: rosterCount, spotsLeft: spotsLeftBefore } =
    await getRosterCapacity(eventId, event.maxPlayers, event.currentGameId);

  // Actor for the player_joined webhook payload: the session user who performed
  // the join, or "anonymous" when nobody is signed in.
  const joinActor = session?.user?.name ?? "anonymous";

  // Optional email — used to notify a registered user or invite an unregistered
  // one to join Convocados. Validated loosely; ignored if malformed.
  const normalizedEmail = typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    ? email.trim().toLowerCase()
    : null;

  // ── Resolve user by userId, then email (needed before name validation) ─────
  let resolvedUser: { id: string; name: string } | null = null;
  let resolvedFromUserId = false;
  const explicitUserId = typeof userId === "string" ? userId.trim() : "";
  if (explicitUserId) {
    const found = await prisma.user.findUnique({
      where: { id: explicitUserId },
      select: { id: true, name: true },
    });
    // A synthetic ledger placeholder is named (and emailed) after the player it
    // charges, never a person — resolving to one links the roster row to an id
    // the human can never match and strands them on the list.
    if (found && !isSystemUserId(found.id)) {
      resolvedUser = found;
      resolvedFromUserId = true;
    }
  }
  // A stale explicit userId falls through to the email, the same way
  // resolveRosterTarget does; otherwise a valid email link is lost.
  if (!resolvedUser && normalizedEmail) {
    const found = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true, name: true },
    });
    if (found && !isSystemUserId(found.id)) resolvedUser = found;
  }

  // ── Name resolution ────────────────────────────────────────────────────────
  // If email resolves to a registered user, always use User.name
  let trimmed: string;
  if (resolvedUser) {
    trimmed = resolvedUser.name.trim().slice(0, 50);
  } else {
    trimmed = String(name ?? "").trim().slice(0, 50);
    if (!trimmed) {
      if (normalizedEmail) {
        return { status: 400, body: { error: "Player name is required (email does not match a registered user)." } };
      }
      return { status: 400, body: { error: "Player name is required." } };
    }
  }

  // Bench cap: max bench size equals maxPlayers (total players = 2 * maxPlayers)
  const maxTotal = event.maxPlayers * 2;
  if (rosterCount >= maxTotal) {
    return {
      status: 400,
      body: { error: `The bench is full (maximum ${event.maxPlayers} bench players).` },
    };
  }

  // Resolve the userId to link, in priority order:
  //   1. Explicit linkToAccount: true from an authenticated client (QuickJoin flow)
  //   2. Email resolved to a registered user
  //   3. Auto-link: name matches exactly one registered user account
  let linkedUserId: string | null = null;
  if (linkToAccount === true && session?.user?.id) {
    linkedUserId = session.user.id;
  } else if (resolvedUser) {
    const alreadyInEvent = await prisma.player.count({ where: { eventId, userId: resolvedUser.id } });
    if (alreadyInEvent === 0) {
      linkedUserId = resolvedUser.id;
    }
  } else {
    const target = normalizeForMatch(trimmed);
    const allUsers = await prisma.user.findMany({
      select: { id: true, name: true },
    });
    const matches = allUsers.filter((u) => normalizeForMatch(u.name) === target && !isSystemUserId(u.id));
    if (matches.length === 1 && target.length > 0) {
      const candidateId = matches[0].id;
      const alreadyInEvent = await prisma.player.count({
        where: { eventId, userId: candidateId },
      });
      if (alreadyInEvent === 0) {
        linkedUserId = candidateId;
      }
    }
  }

  // Owner ban: a banned account cannot (re)join this Event in any guise —
  // self-join, added by email/userId, auto-linked by name, or a banned
  // signed-in actor adding a roster row. The owner can never be a ban
  // subject (the bans route rejects banning the owner), so an owner's add
  // of someone else is only blocked when that someone is banned.
  const banSubjects = [...new Set(
    [linkedUserId, resolvedUser?.id, session?.user?.id].filter((id): id is string => !!id),
  )];
  if (banSubjects.length > 0) {
    const banned = await prisma.eventBan.findFirst({
      where: { eventId, userId: { in: banSubjects } },
      select: { id: true },
    });
    if (banned) {
      return { status: 403, body: { error: "This account is banned from this event.", code: "EVENT_BANNED" } };
    }
  }

  let pendingSelfInviteEventPlayerId: string | null = null;
  if (linkToAccount === true && session?.user?.id && event.currentGameId) {
    const pendingSelfInvites = await prisma.playerInvite.findMany({
      where: {
        gameId: event.currentGameId,
        status: "pending",
        eventPlayer: { eventId, userId: session.user.id },
      },
      select: { eventPlayerId: true, eventPlayer: { select: { name: true } } },
    });
    if (pendingSelfInvites.length > 1) {
      return { status: 409, body: { error: "Your account has conflicting player identities in this event." } };
    }
    const pendingSelfInvite = pendingSelfInvites[0];
    if (pendingSelfInvite) {
      const linkedIdentities = await prisma.eventPlayer.findMany({
        where: { eventId, userId: session.user.id },
        select: { id: true },
      });
      if (linkedIdentities.some((identity) => identity.id !== pendingSelfInvite.eventPlayerId)) {
        return { status: 409, body: { error: "Your account has conflicting player identities in this event." } };
      }
      // The invitation's account-linked identity is authoritative. The typed
      // name is only input context and must not create a second identity.
      pendingSelfInviteEventPlayerId = pendingSelfInvite.eventPlayerId;
      trimmed = pendingSelfInvite.eventPlayer.name;
    }
  }

  // Duplicate-add guard: an active GameParticipant can exist without a legacy
  // Player row (invite acceptance creates exactly that), and the Player-table
  // P2002 below cannot see it. Without this check a repeat add creates a
  // duplicate row, moves the queue order and re-announces the join (#1793).
  //
  if (event.currentGameId && !pendingSelfInviteEventPlayerId) {
    const existingIdentity = await prisma.eventPlayer.findFirst({
      where: {
        eventId,
        ...(linkedUserId
          ? { OR: [{ userId: linkedUserId }, { name: trimmed }] }
          : { name: trimmed }),
      },
      select: { id: true, userId: true },
    });
    if (existingIdentity) {
      const participant = await prisma.gameParticipant.findUnique({
        where: {
          gameId_eventPlayerId: {
            gameId: event.currentGameId,
            eventPlayerId: existingIdentity.id,
          },
        },
        select: { archivedAt: true, status: true },
      });
      // A guest row with no account and an account resolved for this add is a
      // *link*, not a duplicate: the P2002 merge below sets Player.userId.
      // Only an explicit email/userId counts as that intent — a unique-name
      // auto-link must not turn a duplicate add into a re-announcement.
      const explicitLink =
        Boolean(explicitUserId) || Boolean(normalizedEmail) || linkToAccount === true;
      const linksThisIdentity = explicitLink && linkedUserId !== null && !existingIdentity.userId;
      if (
        participant &&
        !participant.archivedAt &&
        participant.status !== "pending" &&
        !linksThisIdentity
      ) {
        return {
          status: 409,
          body: { error: `"${trimmed}" is already in the list.`, code: "ALREADY_IN_ROSTER" },
        };
      }
    }
  }

  // Email-based invite resolution
  let notifyRegisteredUserId: string | null = null;
  let inviteUnregisteredEmail: string | null = null;
  if (normalizedEmail && !resolvedFromUserId) {
    if (resolvedUser) {
      notifyRegisteredUserId = resolvedUser.id;
    } else {
      inviteUnregisteredEmail = normalizedEmail;
    }
  }

  // ── Payment enforcement (self-service joins only) ──────────────────────────
  const isSelfServiceJoin = linkToAccount === true && linkedUserId;
  if (isSelfServiceJoin && event.paymentEnforcementLevel !== "off") {
    const balance = await getOutstandingBalance(eventId, trimmed);
    const threshold = event.paymentGateThreshold ?? 0;
    const gateAmount = event.paymentEnforcementLevel === "hard_gate"
      ? await getGateBalance(eventId, trimmed)
      : balance.amount;

    if (decidePaymentGate({
      enforcement: event.paymentEnforcementLevel,
      isSelfService: true,
      outstandingAmount: balance.amount,
      gateAmount,
      threshold,
    }) === "block") {
      return {
        status: 402,
        body: {
          error: "You must settle your outstanding balance before joining.",
          code: "PAYMENT_GATE",
          balance,
          gateAmount,
          enforcement: "hard_gate",
          threshold,
        },
      };
    }
  }

  // Audit trail: who invited this player
  const invitedByUserId = (session?.user?.id && linkToAccount !== true) ? session.user.id : null;

  try {
    // ponytail: use max(order)+1 to avoid landing in gaps from past removals/reorders
    const maxOrder = await prisma.player.aggregate({
      where: { eventId, archivedAt: null },
      _max: { order: true },
    });
    const nextOrder = (maxOrder._max.order ?? -1) + 1;
    await prisma.player.create({
      data: {
        name: trimmed,
        eventId,
        order: nextOrder,
        userId: linkedUserId,
        invitedByUserId,
      },
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      // ── P2002 merge / re-add logic ─────────────────────────────────────
      const existing = await prisma.player.findUnique({
        where: { eventId_name: { eventId, name: trimmed } },
        select: { id: true, userId: true, order: true, archivedAt: true },
      });

      // A pending invite that is now added directly must be activated, not
      // rejected as a duplicate: the GameParticipant exists but has not
      // accepted yet (#1793 review). A pending *self*-invite is excluded: the
      // linkToAccount branch below accepts the PlayerInvite itself, and
      // activating here would return before that promotion.
      if (
        existing &&
        !existing.archivedAt &&
        event.currentGameId &&
        !pendingSelfInviteEventPlayerId
      ) {
        const pendingIdentity = await prisma.eventPlayer.findFirst({
          where: {
            eventId,
            ...(linkedUserId
              ? { OR: [{ userId: linkedUserId }, { name: trimmed }] }
              : { name: trimmed }),
          },
          select: { id: true, name: true, userId: true },
        });
        if (pendingIdentity) {
          const participant = await prisma.gameParticipant.findUnique({
            where: {
              gameId_eventPlayerId: {
                gameId: event.currentGameId,
                eventPlayerId: pendingIdentity.id,
              },
            },
            select: { archivedAt: true, status: true },
          });
          if (participant && !participant.archivedAt && participant.status === "pending") {
            await upsertGameParticipantForRoster({
              gameId: event.currentGameId,
              eventPlayerId: pendingIdentity.id,
              status: "active",
            });
            const linkUserId = resolvedUser?.id ?? linkedUserId;
            if (linkUserId && !existing.userId) {
              await prisma.player.update({
                where: { id: existing.id },
                data: { userId: linkUserId },
              });
            }
            // Promote both identities: canInviteOnEvent and inviteBlockReason
            // look the account up on EventPlayer, not Player.
            if (linkUserId && !pendingIdentity.userId) {
              await prisma.eventPlayer.update({
                where: { id: pendingIdentity.id },
                data: { userId: linkUserId },
              });
            }
            // A promoted player is on the roster and must be billed like any
            // other add (the migrated callers synced here).
            await syncGamePayments(event.currentGameId, eventId);
            await syncPaymentsForEvent(eventId);
            // Same side effects as the fresh path below: a linked player
            // follows the event, and every roster entry gets an ELO seat.
            if (linkUserId) {
              await prisma.eventFollow.upsert({
                where: { eventId_userId: { eventId, userId: linkUserId } },
                create: { eventId, userId: linkUserId },
                update: {},
              });
            }
            await prisma.playerRating.upsert({
              where: { eventId_name: { eventId, name: trimmed } },
              create: { eventId, name: trimmed, rating: 1000 },
              update: {},
            });
            await finishRosterAdd(eventId, pendingIdentity.name, event.maxPlayers, event.currentGameId);
            await notifyPlayerJoined({ event, playerName: trimmed, spotsLeftBefore, rosterCount, actor: joinActor, origin, senderClientId });
            return { status: 200, body: { ok: true, invited: null, resolvedName: trimmed, anonymous: linkedUserId === null } };
          }
        }
      }

      if (existing?.archivedAt) {
        // ── Re-add: un-archive + place at end of list + reset Rsvp=yes ─
        // New joiners go to the end of the list (the "Queue" mental model).
        // A re-add follows the same rule — the player loses their prior slot.
        const reactivatedUserId = resolvedUser?.id ?? existing.userId;
        await movePlayerToEndOfList(eventId, existing.id, {
          reactivate: true,
          linkUserId: resolvedUser && !existing.userId ? resolvedUser.id : null,
        });
        let rosterName = trimmed;
        if (event.currentGameId) {
          const ep = await upsertEventPlayerForRoster(
            eventId,
            { name: trimmed, userId: reactivatedUserId, user: reactivatedUserId ? { id: reactivatedUserId, name: trimmed } : null },
          );
          // Restore the GameParticipant too — a previous leave archived it, and
          // without this the re-added player stays invisible on the game list.
          await rejoinPlayerToCurrentGame(event.currentGameId, ep.id);
          // Team placement is keyed on the canonical roster name: a re-add under
          // a different display name ("Cabeda" vs "José Cabeda") must not skip
          // placement just because the payload name is not the active-set key.
          rosterName = ep.name;
        }
        // Team placement is keyed on the canonical roster name: a re-add under
        // a different display name ("Cabeda" vs "José Cabeda") must not skip
        // placement just because the payload name is not the active-set key.
        // finishRosterAdd self-guards for bench players.
        await finishRosterAdd(eventId, rosterName, event.maxPlayers, event.currentGameId);
        await notifyPlayerJoined({ event, playerName: trimmed, spotsLeftBefore, rosterCount, actor: joinActor, origin, senderClientId });
        return { status: 200, body: { ok: true, invited: null, resolvedName: trimmed, reactivated: true, anonymous: linkedUserId === null } };
      }
      // ── ADR 0016: game-scoped re-join after recurring reset ─────────────
      // Player record exists at event level (from last week) but may not be in
      // the current game yet. If so, add them to the new game instead of erroring.
      if (existing && !existing.archivedAt && event.currentGameId) {
        const eventPlayer = await upsertEventPlayerForRoster(
          eventId,
          { name: trimmed, userId: linkedUserId ?? existing.userId, user: linkedUserId ? { id: linkedUserId, name: trimmed } : null },
        );
        const alreadyInGame = await prisma.gameParticipant.findUnique({
          where: { gameId_eventPlayerId: { gameId: event.currentGameId, eventPlayerId: eventPlayer.id } },
        });
        if (pendingSelfInviteEventPlayerId === eventPlayer.id && alreadyInGame) {
          if (existing.userId && existing.userId !== linkedUserId) {
            return { status: 409, body: { error: "This player is linked to a different account." } };
          }
          await prisma.player.update({
            where: { id: existing.id },
            data: { userId: linkedUserId },
          });
          await upsertGameParticipantForRoster({ gameId: event.currentGameId, eventPlayerId: eventPlayer.id, status: "active" });
          await acceptPendingAccountInviteForDirectJoin({
            eventId,
            gameId: event.currentGameId,
            userId: linkedUserId!,
          });
          await prisma.eventFollow.upsert({
            where: { eventId_userId: { eventId, userId: linkedUserId! } },
            create: { eventId, userId: linkedUserId! },
            update: {},
          });
          enqueuePushSetupHintSafe(linkedUserId!, eventId);
          // finishRosterAdd self-guards for bench players.
          await finishRosterAdd(eventId, trimmed, event.maxPlayers, event.currentGameId);
          // Only announce a genuine (re)join. When the participant was already
          // active in the current game, accepting a lingering invite is an
          // account link, not a join — announcing it would push "X joined" to
          // every follower for a no-op.
          if (alreadyInGame.archivedAt) {
            await notifyPlayerJoined({ event, playerName: trimmed, spotsLeftBefore, rosterCount, actor: joinActor, origin, senderClientId });
          }
          return { status: 200, body: { ok: true, invited: null, resolvedName: trimmed, anonymous: false } };
        }
        if (alreadyInGame && alreadyInGame.archivedAt) {
          // Re-join after a leave: the GameParticipant was soft-archived by the
          // leave flow. Un-archive it (at the end of the list) instead of
          // falling through to the 409 "already in the list" error.
          await rejoinPlayerToCurrentGame(event.currentGameId, eventPlayer.id);
          // Move player to end of list — same rule as a fresh re-join
          await movePlayerToEndOfList(eventId, existing.id, {
            linkUserId: linkedUserId && !existing.userId ? linkedUserId : null,
          });
          // Same team obligations as every other re-join path: without this the
          // roster returns to full but the draw keeps the leaver's gap (prod:
          // final state 4v5 after leave → re-add on cmmkfrx8b0000o2ixrix1yp2m).
          await finishRosterAdd(eventId, eventPlayer.name, event.maxPlayers, event.currentGameId);
          await notifyPlayerJoined({ event, playerName: trimmed, spotsLeftBefore, rosterCount, actor: joinActor, origin, senderClientId });
          return { status: 200, body: { ok: true, invited: null, resolvedName: trimmed, anonymous: linkedUserId === null } };
        }
        if (!alreadyInGame) {
          await rejoinPlayerToCurrentGame(event.currentGameId, eventPlayer.id);
          // Move player to end of list — their old order is stale from the previous game
          await movePlayerToEndOfList(eventId, existing.id, {
            linkUserId: linkedUserId && !existing.userId ? linkedUserId : null,
          });
          // Re-joining players sync teams under the canonical roster name, not
          // the payload name — finishRosterAdd self-guards for bench players.
          await finishRosterAdd(eventId, eventPlayer.name, event.maxPlayers, event.currentGameId);
          await notifyPlayerJoined({ event, playerName: trimmed, spotsLeftBefore, rosterCount, actor: joinActor, origin, senderClientId });
          return { status: 200, body: { ok: true, invited: null, resolvedName: trimmed, anonymous: linkedUserId === null } };
        }
        // Already in the current game — fall through to duplicate error
      }

      if (resolvedUser) {
        if (existing) {
          if (!existing.userId) {
            // Merge: link existing unlinked player to the resolved user
            await prisma.player.update({
              where: { id: existing.id },
              data: { userId: resolvedUser.id },
            });
            return { status: 200, body: { ok: true, invited: null, resolvedName: trimmed, anonymous: linkedUserId === null } };
          } else if (existing.userId === resolvedUser.id) {
            return { status: 409, body: { error: `"${trimmed}" is already in the list.`, code: "ALREADY_IN_ROSTER" } };
          } else {
            return { status: 409, body: { error: `"${trimmed}" is already linked to a different account.` } };
          }
        }
      }
      return { status: 409, body: { error: `"${trimmed}" is already in the list.`, code: "ALREADY_IN_ROSTER" } };
    }
    throw e;
  }

  // Auto-follow: when a player is linked to a user account (self-join or organizer adding a known user)
  if (linkedUserId) {
    await prisma.eventFollow.upsert({
      where: { eventId_userId: { eventId, userId: linkedUserId } },
      create: { eventId, userId: linkedUserId },
      update: {},
    });
    // First-time-follow nudge — one in-app hint per 7d per user, asking them
    // to enable device push so they actually receive game reminders.
    enqueuePushSetupHintSafe(linkedUserId, eventId);
  }

  // Auto-add player to ranking system with default ELO
  await prisma.playerRating.upsert({
    where: { eventId_name: { eventId, name: trimmed } },
    create: { eventId, name: trimmed, rating: 1000 },
    update: {},
  });

  // ADR 0016: upsert EventPlayer + create GameParticipant in current Game — single place via rosterCore
  let rosterName = trimmed;
  if (event.currentGameId) {
    const eventPlayer = await upsertEventPlayerForRoster(
      eventId,
      {
        name: trimmed,
        userId: linkedUserId,
        user: linkedUserId ? { id: linkedUserId, name: trimmed } : null,
        position: parsedPosition.position,
      },
    );
    // Account-linked identities reuse the existing EventPlayer even when the
    // display name changed ("Cabeda" vs "José Cabeda") — team placement is
    // keyed on that canonical name, so track it for the sync calls below.
    rosterName = eventPlayer.name;
    await upsertGameParticipantForRoster({ gameId: event.currentGameId, eventPlayerId: eventPlayer.id, status: "active" });
    if (pendingSelfInviteEventPlayerId && linkedUserId) {
      await acceptPendingAccountInviteForDirectJoin({
        eventId,
        gameId: event.currentGameId,
        userId: linkedUserId,
      });
    }
  }

  // spotsLeft after adding (spotsLeftBefore snapshot from the top of the handler)
  const isOnBench = spotsLeftBefore === 0;
  const spotsLeft = isOnBench ? 0 : spotsLeftBefore - 1;
  const url = `${origin}/events/${eventId}`;

  // Team sync: place when active, evict stale members, draw when the game
  // first fills. All steps self-guard (bench / no teams / already drawn).
  await finishRosterAdd(eventId, rosterName, event.maxPlayers, event.currentGameId);

  await enqueueJoinNotifications({ event, playerName: trimmed, isOnBench, spotsLeft, rosterCount, url, senderClientId });

  // Send game invite email to the joining player if they have a linked account
  if (linkedUserId) {
    const linkedUser = await prisma.user.findUnique({
      where: { id: linkedUserId },
      select: { email: true, id: true },
    });
    // The actor adding themselves is a self-join, not an invitation: do not
    // email them "You're invited" (the push below is already gated).
    if (linkedUser?.email && linkedUserId !== session?.user?.id) {
      try {
        const prefs = await getNotificationPrefs(linkedUser.id);
        if (wantsGameInviteEmail(prefs)) {
          await sendGameInvite(linkedUser.email, {
            eventTitle: event.title,
            dateTime: event.dateTime.toISOString(),
            location: event.location,
            eventUrl: url,
            timezone: event.timezone,
          });
        }
        // ADR 0017: Send game_invite push when player is added by Owner/Admin (Tier 1, via queue)
        if (prefs.pushEnabled && prefs.gameInvitePush && linkedUserId !== session?.user?.id) {
          await enqueueNotification(eventId, "game_invite", {
            title: event.title,
            key: "notifyGameInvite",
            params: { title: event.title },
            url,
            spotsLeft,
          }, linkedUserId);
        }
      } catch (_err) {
        // Non-blocking
      }
    }
  }

  // Notify the event owner when someone joins
  if (event.ownerId && event.ownerId !== session?.user?.id) {
    try {
      const owner = await prisma.user.findUnique({ where: { id: event.ownerId }, select: { email: true, id: true } });
      if (owner?.email) {
        const ownerPrefs = await getNotificationPrefs(owner.id);
        if (wantsGameInviteEmail(ownerPrefs)) {
          await sendPlayerJoinedOwnerNotification(owner.email, {
            eventTitle: event.title,
            playerName: trimmed,
            spotsLeft,
            eventUrl: url,
          });
        }
      }
    } catch {
      // Non-blocking
    }
  }

  // Every notification is enqueued above, so drain fire-and-forget before the
  // payment sync and invite sends: a throw in that later work cannot suppress
  // delivery of what is already queued. The join is committed, and the queue's
  // claim lease (#1735) reclaims a batch cut short by a deploy.
  if (!process.env.VITEST) {
    void drainNotificationQueue().catch((err) => {
      log.error({ eventId, err }, "Failed to drain notification queue");
    });
  }

  // Fire webhooks (the matching push notifications for player_joined/_bench,
  // game_full and few_spots_left are all enqueued above via
  // enqueueJoinNotifications — one shared source of truth).
  const webhookData = { playerName: trimmed, isActive: !isOnBench, spotsLeft, actor: joinActor };
  fireWebhooks(eventId, "player_joined", webhookData).catch(() => {});
  if (spotsLeft === 0) {
    fireWebhooks(eventId, "game_full", webhookData).catch(() => {});
  }

  await syncPaymentsForEvent(eventId);

  logEvent(eventId, "player_added", session?.user?.name ?? null, session?.user?.id ?? null, { playerName: trimmed }).catch(() => {});

  // ── Invite-by-email: notify or email (auth-gated + rate-limited) ───────────
  let inviteResult: "notified" | "emailed" | null = null;
  const inviterName = session?.user?.name ?? null;
  const isAuthenticated = !!session?.user;

  if (isAuthenticated && notifyRegisteredUserId && notifyRegisteredUserId !== session?.user?.id) {
    try {
      await sendPushToUser(
        notifyRegisteredUserId,
        event.title,
        inviterName ? `${inviterName} added you to the game` : "You've been added to the game",
        url,
      );
      inviteResult = "notified";
    } catch (err) {
      log.error({ eventId, err }, "Failed to send invite push");
    }
  } else if (isAuthenticated && inviteUnregisteredEmail) {
    // Rate-limit check: only send if under per-event and per-sender limits
    const senderId = session!.user!.id!;
    if (canSendInviteEmail(eventId, senderId, inviteUnregisteredEmail)) {
      try {
        await sendPlayerInviteToRegister(inviteUnregisteredEmail, {
          eventTitle: event.title,
          dateTime: event.dateTime.toISOString(),
          location: event.location,
          eventUrl: url,
          inviterName,
          timezone: event.timezone,
        });
        recordInviteEmail(eventId, senderId, inviteUnregisteredEmail);
        inviteResult = "emailed";
      } catch (err) {
        log.error({ eventId, err }, "Failed to send invite email");
      }
    }
  }

  return {
    status: 200,
    body: { ok: true, invited: inviteResult, resolvedName: trimmed, anonymous: linkedUserId === null },
  };
}
