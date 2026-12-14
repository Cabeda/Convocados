/** Shared notification preferences interface and defaults — safe to import in client components */

export interface NotificationPrefs {
  emailEnabled: boolean;
  pushEnabled: boolean;
  gameInviteEmail: boolean;
  gameInvitePush: boolean;
  gameReminderEmail: boolean;
  gameReminderPush: boolean;
  playerActivityPush: boolean;
  eventDetailsPush: boolean;
  postGamePush: boolean;
  weeklySummaryEmail: boolean;
  paymentReminderEmail: boolean;
  paymentReminderPush: boolean;
  // ADR 0018: one daily organizer summary instead of live Tier 2 pushes
  digestMode: boolean;
  // ADR 0025: global invite kill switch — receiving PlayerInvites + being suggested
  invitesEnabled: boolean;
  reminder24h: boolean;
  reminder2h: boolean;
  reminder1h: boolean;
}

/**
 * Default preferences for new users.
 * Email is off by default — push (web + future app) is the primary channel.
 * Users can opt-in to email in their settings.
 */
export const DEFAULTS: NotificationPrefs = {
  emailEnabled: false,
  pushEnabled: true,
  gameInviteEmail: false,
  gameInvitePush: true,
  gameReminderEmail: false,
  gameReminderPush: true,
  playerActivityPush: true,
  eventDetailsPush: true,
  postGamePush: true,
  weeklySummaryEmail: false,
  paymentReminderEmail: false,
  paymentReminderPush: true,
  digestMode: false,
  invitesEnabled: true,
  reminder24h: true,
  reminder2h: true,
  reminder1h: false,
};
