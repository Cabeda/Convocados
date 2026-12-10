import { checkEventAdmin } from "./auth.helpers.server";
import type { SessionResult } from "./auth.helpers.server";
import { authenticateRequest } from "./authenticate.server";
import { prisma } from "./db.server";
import { checkAccess } from "./eventAccess";
import { isEventParticipant } from "./settlement.server";

/**
 * Who may read an Event's financial data (`GET /cost`, `GET /payments`).
 *
 * - Owner or event admin: yes.
 * - Event participant (linked account on the roster): yes — unless the Event
 *   set an access password, in which case the caller must also hold it.
 * - Anonymous callers on an ownerless UNLISTED event: yes — the link is the
 *   secret and this is the no-account management flow (ADR 0035) — unless the
 *   Event set an access password.
 * - Everyone else: no. In particular, an ownerless PUBLIC event (a discoverable
 *   Open Pickup) and non-participant viewers of an unlocked owned event are rejected.
 *
 * A password-locked Event answers the same gate as its page, its mutations and
 * the payer card: owner/admin, invitee, or an `ev_access` cookie. A participant
 * who never typed the password does not read the full ledger.
 */
export async function canReadEventFinances(
  request: Request,
  event: { id: string; ownerId: string | null; isPublic: boolean; accessPassword: string | null },
  userIdOverride?: string | null,
): Promise<boolean> {
  // Resolve the caller through the superset auth seam (OAuth, API key, or
  // session cookie) so programmatic and browser callers are treated alike.
  // Callers without an HTTP session (e.g. MCP) may pass their resolved id.
  const hasOverride = arguments.length >= 3;
  const authCtx = hasOverride ? null : await authenticateRequest(request);
  const userId = hasOverride ? (userIdOverride ?? null) : (authCtx?.userId ?? null);
  const cookieHeader = request.headers.get("cookie");

  // An ownerless UNLISTED Event without a password is the no-account management
  // flow (ADR 0035): the link is the capability, signed in or not.
  if (!event.accessPassword && event.ownerId === null && !event.isPublic) return true;

  if (event.accessPassword) {
    const [isInvited, isAdmin] = userId
      ? await Promise.all([
          prisma.eventInvite.count({ where: { eventId: event.id, userId } }).then((count) => count > 0),
          checkEventAdmin(event.id, userId),
        ])
      : [false, false];
    // The password gate is the whole answer on a locked Event: owner/admin,
    // invitee, or an `ev_access` cookie. Being on the roster is not enough.
    return checkAccess({
      eventOwnerId: event.ownerId,
      accessPassword: event.accessPassword,
      requestUserId: userId,
      cookieHeader,
      eventId: event.id,
      isInvited: isInvited || isAdmin,
    }).granted;
  }

  // Unlocked Event: anonymous callers only get ownerless unlisted Events.
  if (!userId) {
    return event.ownerId === null && !event.isPublic;
  }
  if (userId === event.ownerId) return true;
  if (await checkEventAdmin(event.id, userId)) return true;
  return isEventParticipant(event.id, userId);
}

export interface EventReadAccess {
  /** Whether the caller may read the Event's read-only sub-resources. */
  granted: boolean;
  /**
   * Whether the caller may see account-linked identities (userId, image and
   * follower names). Narrower than `granted`: an `ev_access` cookie proves the
   * password but is not a reason to expose account IDs.
   */
  privileged: boolean;
  reason?: "password_required";
}

/**
 * Gate for an Event's read-only sub-resources (known-player suggestions,
 * attendance, guest RSVPs).
 *
 * ADR 0034: an unlocked Event keeps its anonymous read — the link is the
 * capability. A password-locked Event takes the same gate as its page: owner,
 * admin, invitee or a valid `ev_access` cookie. Account-linked identities are
 * narrower still and only reach the owner, an admin or an invitee.
 */
export async function resolveEventReadAccess(
  request: Request,
  event: { id: string; ownerId: string | null; accessPassword: string | null },
  session: SessionResult | null,
): Promise<EventReadAccess> {
  const userId = session?.user?.id ?? null;
  const isOwner = !!(userId && event.ownerId && userId === event.ownerId);
  const [isInvited, isAdmin] = userId
    ? await Promise.all([
        prisma.eventInvite.count({ where: { eventId: event.id, userId } }).then((count) => count > 0),
        checkEventAdmin(event.id, userId),
      ])
    : [false, false];
  const privileged = isOwner || isAdmin || isInvited;

  if (!event.accessPassword) return { granted: true, privileged };

  const access = checkAccess({
    eventOwnerId: event.ownerId,
    accessPassword: event.accessPassword,
    requestUserId: userId,
    cookieHeader: request.headers.get("cookie"),
    eventId: event.id,
    isInvited: isInvited || isAdmin,
  });

  return access.granted ? { granted: true, privileged } : { granted: false, privileged, reason: access.reason };
}

export interface CompetitiveDataAccess {
  /**
   * Whether this caller may see the Event's competitive data — scores, ELO
   * deltas, the scorer table and the goal timeline.
   */
  visible: boolean;
  /** Whether the caller owns the Event. */
  isOwner: boolean;
  /** Whether the caller is an admin of the Event. */
  isAdmin: boolean;
}

/**
 * The one gate for an Event's competitive data (`showCompetitiveData`).
 *
 * `showCompetitiveData=false` hides scores, ELO deltas, the scorer table and the
 * goal timeline from everyone but the Event's owner and admins. An ownerless
 * Event has nobody to hide from, so it stays visible. Every route that serves a
 * piece of this data calls this, so owner, admin, player and anonymous callers
 * get the same verdict on `/history`, `/history/[historyId]`, `/match-stats`
 * and `/history/[historyId]/match-events` instead of each hand-rolling one.
 *
 * The caller resolves the viewer first (`getSession`, or the equivalent auth
 * seam) and passes the user id; anonymous callers pass null.
 */
export async function resolveCompetitiveDataAccess(
  event: { id: string; ownerId: string | null; showCompetitiveData: boolean },
  userId: string | null,
): Promise<CompetitiveDataAccess> {
  if (!userId) return { visible: event.showCompetitiveData || !event.ownerId, isOwner: false, isAdmin: false };

  const isOwner = !!event.ownerId && userId === event.ownerId;
  const isAdmin = !isOwner && (await checkEventAdmin(event.id, userId));
  const visible = event.showCompetitiveData || !event.ownerId || isOwner || isAdmin;
  return { visible, isOwner, isAdmin };
}
