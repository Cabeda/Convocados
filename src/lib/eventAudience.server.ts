/**
 * Event notification audience — the single seam that resolves "who receives an
 * event notification". Recipients are the Event's Followers plus the Owner
 * (always, implicit follow), minus any explicit exclusions, minus — for ping
 * types — users who declined the current game or opted out of invites (ADR 0025).
 *
 * Followers' per-event mute overrides and the Event's notification defaults are
 * returned alongside so callers can apply the ADR 0017 resolution order without
 * re-querying.
 *
 * {@link resolveJobAudience} is the job-scoped form: it applies that resolution
 * order once, so every channel reads the same recipient list off the same
 * verdict instead of re-deriving it.
 */
import { prisma } from "./db.server";
import { getPingSuppressedUserIds } from "./inviteOptOut.server";
import { resolveMuteTier, type MuteTierDecision } from "./notificationPrefs.server";
import { getRosterCapacity } from "./roster.server";
import type { NotificationJobType } from "./notificationQueue.server";

export interface EventFollowOverrides {
  userId: string;
  mutePlayerActivity: boolean | null;
  muteReminders: boolean | null;
  mutePostGame: boolean | null;
  muteEventDetails: boolean | null;
}

export interface EventNotificationDefaults {
  mutePlayerActivity?: boolean | null;
  muteReminders?: boolean | null;
  mutePostGame?: boolean | null;
  muteEventDetails?: boolean | null;
}

export interface EventAudience {
  /** Final recipient user ids after owner inclusion and exclusions. */
  userIds: string[];
  /** The raw EventFollow rows (for per-user mute overrides). */
  follows: EventFollowOverrides[];
  ownerId: string | null;
  notificationDefaults: EventNotificationDefaults | null;
  /** Roster capacity limits, for callers that resolve the ADR 0017 role tier. */
  maxPlayers: number | null;
  currentGameId: string | null;
}

/**
 * Notification types subject to ADR 0025 ping suppression: users who declined
 * the current game or opted out of invites are not re-prompted.
 */
export function isPingSuppressedType(type: string): boolean {
  return type === "recruitment" || type === "few_spots_left" || type === "spot_available";
}

export interface ResolveEventAudienceOptions {
  /** Include the Event Owner even when they do not follow. Default true. */
  includeOwner?: boolean;
  /** Remove the Event Owner even when they follow (a companion push covers them). */
  excludeOwner?: boolean;
  /** User ids to remove from the audience (e.g. the sender). */
  excludeUserIds?: Iterable<string>;
  /** Apply ADR 0025 ping suppression (declined / opted-out users). */
  suppressPingDeclines?: boolean;
  /**
   * Deliver to exactly these users, bypassing follower/owner resolution.
   *
   * For a notification whose audience is not "who follows this event" — a crew
   * captain's crew and admins (#1558). The caller computes the list at the
   * moment of the fact; the queue must not re-derive a different one.
   */
  onlyUserIds?: Iterable<string>;
  /**
   * With `onlyUserIds`: still run the mute layers (a person's own override, then the Event's default) over the named
   * people, so a roster-wide announcement respects the same mutes a follower-audience job does. A named job that
   * leaves this off is for a fact the person must hear regardless (a crew captain nomination).
   */
  applyMutes?: boolean;
  /**
   * Drop everyone on the current Game's Roster, active or bench (#1750).
   *
   * A recruitment ping asks people to join; a player already in the game cannot
   * act on it, and joining creates a follow, so the roster is inside the default
   * follower audience.
   */
  nonPlayingOnly?: boolean;
}

export async function resolveEventAudience(
  eventId: string,
  opts: ResolveEventAudienceOptions = {},
): Promise<EventAudience> {
  const [follows, event] = await Promise.all([
    prisma.eventFollow.findMany({
      where: { eventId },
      select: {
        userId: true,
        mutePlayerActivity: true,
        muteReminders: true,
        mutePostGame: true,
        muteEventDetails: true,
      },
    }),
    prisma.event.findUnique({
      where: { id: eventId },
      select: { ownerId: true, notificationDefaults: true, maxPlayers: true, currentGameId: true },
    }),
  ]);

  const notificationDefaults = event?.notificationDefaults
    ? (JSON.parse(event.notificationDefaults) as EventNotificationDefaults)
    : null;

  const recipientIds = new Set(follows.map((f) => f.userId));
  if ((opts.includeOwner ?? true) && event?.ownerId) recipientIds.add(event.ownerId);
  if (opts.excludeOwner && event?.ownerId) recipientIds.delete(event.ownerId);
  for (const id of opts.excludeUserIds ?? []) recipientIds.delete(id);

  if (opts.suppressPingDeclines) {
    const suppressed = await getPingSuppressedUserIds(eventId);
    for (const id of suppressed) recipientIds.delete(id);
  }

  if (opts.nonPlayingOnly && typeof event?.maxPlayers === "number") {
    const capacity = await getRosterCapacity(eventId, event.maxPlayers, event.currentGameId);
    for (const member of [...capacity.active, ...capacity.bench]) {
      if (member.userId) recipientIds.delete(member.userId);
    }
  }

  return {
    userIds: [...recipientIds],
    follows,
    ownerId: event?.ownerId ?? null,
    notificationDefaults,
    maxPlayers: event?.maxPlayers ?? null,
    currentGameId: event?.currentGameId ?? null,
  };
}

/** One drained job's audience, resolved once and shared by every channel. */
export interface JobAudience {
  eventId: string;
  /** Followers + Owner − exclusions − ping suppressions, in one list. */
  userIds: string[];
  /**
   * The ADR 0004 mute / ADR 0017 role-tier verdict per recipient. The in-app feed
   * stops at `"vetoed"`; push adds its own transport preference on top.
   */
  decisions: Map<string, MuteTierDecision>;
}

/**
 * Resolve the audience for one notification job — the recipient list plus the
 * mute + role-tier verdict for each of them, computed exactly once.
 *
 * Pass the result to every channel the job fans out to. A channel that needs
 * fewer queries must not also be allowed to reach a different answer: the
 * in-app feed reads `decisions`, push reads the same map plus its transport
 * preference, and neither re-queries.
 *
 * `type` is optional because a direct `sendPushToEvent` without a jobType has
 * always meant "deliver to the audience, filter by nothing" — so there is no
 * verdict to reach and the map comes back empty.
 */
export async function resolveJobAudience(
  eventId: string,
  type: NotificationJobType | undefined,
  opts: ResolveEventAudienceOptions = {},
): Promise<JobAudience> {
  const named = opts.onlyUserIds ? [...opts.onlyUserIds] : null;
  if (named && opts.applyMutes && type) {
    // Named people are all on the roster this job is about, so they are Players for the role tier.
    const { follows, notificationDefaults } = await resolveEventAudience(eventId, { includeOwner: false });
    const overridesByUser = new Map(follows.map((f) => [f.userId, f]));
    return {
      eventId,
      userIds: named,
      decisions: new Map(
        named.map((userId) => [userId, resolveMuteTier(type, overridesByUser.get(userId) ?? null, notificationDefaults, true)]),
      ),
    };
  }
  if (named) {
    return { eventId, userIds: named, decisions: new Map(named.map((userId) => [userId, "open" as MuteTierDecision])) };
  }

  const { userIds, follows, notificationDefaults, maxPlayers, currentGameId } = await resolveEventAudience(
    eventId,
    {
      ...opts,
      suppressPingDeclines: type ? isPingSuppressedType(type) : false,
    },
  );

  // ADR 0017: the role tier asks whether the recipient is a Player on the CURRENT
  // Game's Roster — active *or bench*. A bench member is still a Player, so reading
  // `active` alone would silently veto every bench member for Tier-2 types.
  const capacity =
    maxPlayers === null ? null : await getRosterCapacity(eventId, maxPlayers, currentGameId);
  const roster = capacity ? [...capacity.active, ...capacity.bench] : [];
  const playerUserIds = new Set(roster.map((m) => m.userId).filter(Boolean) as string[]);
  const overridesByUser = new Map(follows.map((f) => [f.userId, f]));
  const decisions = new Map<string, MuteTierDecision>(
    userIds.map((userId) => [
      userId,
      type
        ? resolveMuteTier(type, overridesByUser.get(userId) ?? null, notificationDefaults, playerUserIds.has(userId))
        : "open",
    ]),
  );

  return { eventId, userIds, decisions };
}
