import { prisma } from "./db.server";
import type { NotificationJobType } from "./notificationQueue.server";
import { DEFAULTS } from "./notificationPrefsDefaults";
import type { NotificationPrefs } from "./notificationPrefsDefaults";

export type { NotificationPrefs } from "./notificationPrefsDefaults";
export { DEFAULTS } from "./notificationPrefsDefaults";

// ── Notification tier classification (ADR 0017) ─────────────────────────────

/** Tier 2 (game-level) types — only sent to Players + opted-in Followers */
const TIER_2_TYPES = new Set<NotificationJobType>([
  "player_joined",
  "player_left",
  "player_joined_bench",
  "player_left_bench",
  "player_left_promoted",
  "game_full",
  "spot_available",
  "reminder",
  "post_game",
  "rsvp_request",
  "bench_promoted_capacity",
  "payment_confirmed",
  "payment_self_reported",
  "payer_assigned",
  "payer_changed",
  "payer_collecting",
]);

/** ADR 0018: these still fire in real time while the organizer digest is on. */
const DIGEST_BREAKTHROUGH_TYPES = new Set<NotificationJobType>(["game_full", "spot_available", "payment_self_reported", "game_cancelled"]);

/** Returns true if this notification type is game-level (Tier 2) */
export function isGameLevelNotification(type: NotificationJobType): boolean {
  return TIER_2_TYPES.has(type);
}

/** Get notification preferences for a user, returning defaults if none are stored.
 *  For Google users with verified email, auto-enable email channels so invites
 *  can be delivered via email without manual opt-in. */
export async function getNotificationPrefs(userId: string): Promise<NotificationPrefs> {
  const prefs = await prisma.notificationPreferences.findUnique({
    where: { userId },
  });
  const merged = prefs ? { ...DEFAULTS, ...prefs } : DEFAULTS;

  // Google users: if they have a verified email but email is still off, treat it as on for reads.
  // The DB row is lazily upgraded on next write, but reads already reflect the auto-enable
  // so getInviteChannels will send email without requiring the user to toggle settings.
  if (!merged.emailEnabled || !merged.gameInviteEmail) {
    try {
      const [user, googleAccount] = await Promise.all([
        prisma.user.findUnique({ where: { id: userId }, select: { emailVerified: true } }),
        prisma.account.findFirst({ where: { userId, providerId: "google" }, select: { id: true } }),
      ]);
      if (googleAccount && user?.emailVerified) {
        return { ...merged, emailEnabled: true, gameInviteEmail: true };
      }
    } catch {
      // ignore
    }
  }

  return merged;
}

/** Check if a user wants push for a given job type.
 *  `digestApplies` is true only for an Event the user organizes; a player keeps every live push. */
export function wantsPushForJobType(prefs: NotificationPrefs, type: NotificationJobType, digestApplies = false): boolean {
  if (!prefs.pushEnabled) return false;
  // ADR 0018: digest mode replaces Tier 2 pushes, except the critical four.
  if (digestApplies && prefs.digestMode && isGameLevelNotification(type) && !DIGEST_BREAKTHROUGH_TYPES.has(type)) return false;
  switch (type) {
    case "player_joined":
    case "player_left":
    case "player_joined_bench":
    case "player_left_bench":
    case "player_left_promoted":
    case "game_full":
    case "spot_available":
    case "bench_promoted_capacity":
    case "payment_confirmed":
    case "payment_self_reported":
    case "payer_assigned":
    case "payer_changed":
    case "payer_collecting":
      return prefs.playerActivityPush;
    case "payer_vacant":
      return prefs.eventDetailsPush;
    case "event_details":
    case "game_cancelled":
    case "game_invite":
    case "recruitment":
    case "few_spots_left":
      return prefs.eventDetailsPush;
    case "reminder":
      return prefs.gameReminderPush;
    case "post_game":
      return prefs.postGamePush;
    default:
      return true;
  }
}

/** Per-event notification override fields from EventFollow */
export interface EventFollowOverrides {
  mutePlayerActivity: boolean | null;
  muteReminders: boolean | null;
  mutePostGame: boolean | null;
  muteEventDetails: boolean | null;
}

/**
 * What the Event's mute + role-tier layers say about one recipient (ADR 0004,
 * ADR 0017), with no transport preference involved. Resolution order:
 * 1. Per-event override on EventFollow (if not null, wins)
 * 2. Event admin default (if set)
 * 3. Role-based default: non-Players are muted for Tier 2 types
 *
 * The outcome is three-valued because the layers can *decide* as well as
 * refuse: an explicit `false` is the user force-enabling this category on this
 * Event, which outranks their own global preference.
 */
export type MuteTierDecision =
  /** The user explicitly un-muted this on this Event — deliver regardless of global prefs. */
  | "forced"
  /** A mute, an Event default, or the role tier suppresses it. */
  | "vetoed"
  /** Nothing decided; the channel decides. */
  | "open";

/**
 * Resolve the mute + role-tier layers shared by every delivery channel, so no
 * two channels can drift apart on them. Push adds its global preference on top;
 * the in-app feed has none.
 */
export function resolveMuteTier(
  type: NotificationJobType,
  overrides: EventFollowOverrides | null,
  eventDefaults?: Partial<Record<keyof EventFollowOverrides, boolean | null>> | null,
  /** Whether this user is an active Player in the current Game (ADR 0017) */
  isPlayerInCurrentGame?: boolean,
): MuteTierDecision {
  // Determine which override/default field applies
  let fieldName: keyof EventFollowOverrides | null = null;
  switch (type) {
    case "player_joined":
    case "player_left":
    case "player_joined_bench":
    case "player_left_bench":
    case "player_left_promoted":
    case "game_full":
    case "spot_available":
    case "bench_promoted_capacity":
    case "payment_confirmed":
    case "payment_self_reported":
    case "payer_assigned":
    case "payer_changed":
    case "payer_collecting":
      fieldName = "mutePlayerActivity";
      break;
    case "event_details":
    case "game_cancelled":
    case "game_invite":
    case "recruitment":
    case "few_spots_left":
      fieldName = "muteEventDetails";
      break;
    case "reminder":
      fieldName = "muteReminders";
      break;
    case "post_game":
      fieldName = "mutePostGame";
      break;
  }

  // Resolution order: per-user override → event defaults (admin) → role-based default
  const userOverride = fieldName ? (overrides?.[fieldName] ?? null) : null;
  if (userOverride !== null) return userOverride ? "vetoed" : "forced";

  const eventDefault = fieldName ? (eventDefaults?.[fieldName] ?? null) : null;
  if (eventDefault !== null) return eventDefault ? "vetoed" : "forced";

  // ponytail: Role-based default (ADR 0017) — non-Players don't receive Tier 2 by default.
  // Upgrade path: if we add more tiers, this becomes a tier lookup table instead of a boolean.
  if (isPlayerInCurrentGame !== undefined && isGameLevelNotification(type) && !isPlayerInCurrentGame) {
    return "vetoed";
  }

  return "open";
}

/**
 * Resolve whether a notification should be sent over push, on top of a verdict
 * {@link resolveMuteTier} already reached: the global push preference on top of
 * the mute + role-tier layers. A "forced" verdict short-circuits the per-type
 * preference, so un-muting a category on an Event beats turning that category
 * off globally.
 *
 * This is the push-only half of the audience rule — the in-app feed stops at the
 * verdict, which is why the two channels cannot disagree about it.
 */
export function wantsPushWithDecision(
  prefs: NotificationPrefs,
  type: NotificationJobType,
  decision: MuteTierDecision,
  /** See {@link wantsPushForJobType}: only an Event's organizer loses Tier 2 to the digest. */
  digestApplies = false,
): boolean {
  if (!prefs.pushEnabled) return false;
  if (decision !== "open") return decision === "forced";

  // Fall back to global preference
  return wantsPushForJobType(prefs, type, digestApplies);
}

/**
 * {@link wantsPushWithDecision} for callers that hold the override layers rather
 * than a resolved verdict. A job that has already resolved its audience once
 * should call `resolveMuteTier` itself and use the verdict form, so the rule is
 * applied once per job rather than once per recipient per channel.
 */
export function wantsPushWithOverrides(
  prefs: NotificationPrefs,
  type: NotificationJobType,
  overrides: EventFollowOverrides | null,
  eventDefaults?: Partial<Record<keyof EventFollowOverrides, boolean | null>> | null,
  /** Whether this user is an active Player in the current Game (ADR 0017) */
  isPlayerInCurrentGame?: boolean,
): boolean {
  return wantsPushWithDecision(prefs, type, resolveMuteTier(type, overrides, eventDefaults, isPlayerInCurrentGame));
}

/** Check if a user wants email reminders for a given reminder type */
export function wantsEmailReminder(prefs: NotificationPrefs, type: "24h" | "2h" | "1h"): boolean {
  if (!prefs.emailEnabled || !prefs.gameReminderEmail) return false;
  if (type === "24h") return prefs.reminder24h;
  if (type === "2h") return prefs.reminder2h;
  return prefs.reminder1h;
}

/** Check if a user wants push reminders for a given reminder type */
export function wantsPushReminder(prefs: NotificationPrefs, type: "24h" | "2h" | "1h"): boolean {
  if (!prefs.pushEnabled || !prefs.gameReminderPush) return false;
  if (type === "24h") return prefs.reminder24h;
  if (type === "2h") return prefs.reminder2h;
  return prefs.reminder1h;
}

/** Check if a user wants game invite emails */
export function wantsGameInviteEmail(prefs: NotificationPrefs): boolean {
  return prefs.emailEnabled && prefs.gameInviteEmail;
}

/** Check if a user wants weekly summary emails */
export function wantsWeeklySummary(prefs: NotificationPrefs): boolean {
  return prefs.emailEnabled && prefs.weeklySummaryEmail;
}

/** Check if a user wants payment reminder emails */
export function wantsPaymentReminderEmail(
  prefs: Pick<NotificationPrefs, "emailEnabled" | "paymentReminderEmail">,
): boolean {
  return prefs.emailEnabled && prefs.paymentReminderEmail;
}

/** Check if a user wants payment reminder push notifications */
export function wantsPaymentReminderPush(prefs: NotificationPrefs): boolean {
  return prefs.pushEnabled && prefs.paymentReminderPush;
}

/** ADR 0025: does this user accept PlayerInvites + co-play suggestions?
 *  Global kill switch — `invitesEnabled` defaults to true. */
export function wantsInvites(prefs: NotificationPrefs): boolean {
  return prefs.invitesEnabled !== false;
}
