import { prisma } from "./db.server";

export type EventAction =
  | "player_added"
  | "player_removed"
  | "player_claimed"
  | "player_unclaimed"
  | "payment_updated"
  | "cost_set"
  | "cost_removed"
  | "teams_randomized"
  | "teams_edited"
  | "team_names_changed"
  | "player_order_changed"
  | "player_order_reset"
  | "event_updated"
  | "ownership_claimed"
  | "ownership_relinquished"
  | "ownership_transferred"
  | "recurrence_reset"
  | "event_archived"
  | "event_unarchived"
  | "history_score_updated"
  | "history_teams_updated"
  | "history_status_updated"
  | "history_payments_updated"
  | "history_match_event_created"
  | "history_match_event_deleted"
  | "history_unlocked"
  | "history_locked"
  | "history_cost_updated"
  | "history_backfill_created"
  | "history_elo_approved"
  | "rating_initial_set"
  | "rating_recalculated"
  | "know_player_reset"
  | "rating_manual_enabled"
  | "rating_manual_disabled"
  | "player_archived"
  | "player_unarchived"
  | "player_merged"
  | "override_set"
  | "override_cleared"
  | "rsvp_yes"
  | "rsvp_no"
  | "rsvp_maybe"
  | "game_cancelled"
  | "crew_migration_run"
  | "crew_migration_rename_merge"
  | "crew_migration_undo"
  | "crew_migration_split";

/**
 * Append an entry to the event activity log.
 * Fire-and-forget — errors are swallowed to avoid breaking mutations.
 */
export async function logEvent(
  eventId: string,
  action: EventAction,
  actor: string | null,
  actorId: string | null,
  details: Record<string, unknown> = {},
): Promise<void> {
  try {
    await prisma.eventLog.create({
      data: {
        eventId,
        action,
        actor,
        actorId,
        details: JSON.stringify(details),
      },
    });
  } catch {
    // Swallow — logging should never break a mutation
  }
}
