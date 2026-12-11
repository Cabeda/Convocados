import { prisma } from "./db.server";
import { createT, type Locale, type TranslationKey, type TFunction } from "./i18n";
import { createLogger } from "./logger.server";
import { DEFAULTS, wantsPushReminder, wantsPushWithDecision, type MuteTierDecision, type NotificationPrefs } from "./notificationPrefs.server";
import { resolveJobAudience, type JobAudience } from "./eventAudience.server";
import type { NotificationJobType } from "./notificationQueue.server";
import type webpush from "web-push";
import pLimit from "p-limit";

const log = createLogger("push");

/** Max concurrent web-push sends per event to avoid overwhelming the connection pool */
const PUSH_CONCURRENCY = 20;
/**
 * Bound every outbound push request below the Android client's 15s give-up
 * (#1736). A stalled provider must surface as a counted timeout, not hold the
 * caller for undici's 300s. A large fan-out can still outlive the queue's claim
 * lease, so delivery is at-least-once, not exactly-once.
 */
const PUSH_FETCH_TIMEOUT_MS = 5_000;

let _pushTimeouts = 0;

/**
 * Timed-out sends since this process started. Per process: a multi-instance
 * deploy reads only the instance that answered, and the number resets on
 * deploy, so treat it as a live signal, not a durable total.
 */
export function getPushTimeoutCount(): number {
  return _pushTimeouts;
}

function isTimeoutError(err: unknown): boolean {
  const e = err as { name?: string; message?: string; code?: string } | null;
  // web-push rejects a Node socket timeout as `code: "ETIMEDOUT"` (message "connect ETIMEDOUT …").
  return e?.name === "TimeoutError" || e?.name === "AbortError" ||
    e?.code === "ETIMEDOUT" || e?.code === "ESOCKETTIMEDOUT" ||
    /timeout|timed out|aborted/i.test(e?.message ?? "");
}

function countPushTimeout(channel: string, err: unknown): void {
  _pushTimeouts++;
  log.warn({ channel, timeouts: _pushTimeouts, err }, "Push send timed out");
}

/** FCM HTTP v1 API endpoint */
const FCM_API_URL = "https://fcm.googleapis.com/v1/projects/{projectId}/messages:send";
/**
 * The platforms this sender can address. Only Android: there is no APNs sender
 * (ADR 0054), so an `ios` token must never be handed to FCM — FCM rejects it,
 * and the rejection used to delete the row (#1482).
 */
const FCM_PLATFORMS = ["android"];

/**
 * What each job type's `spotsLeft` payload means for the composed body.
 *
 * - `suffix`: `spotsLeft` is a real roster fact and the body does not state it,
 *   so append "· Game is full / N spots left".
 * - `self`: `spotsLeft` is a real roster fact the body already states (the
 *   translation carries the same number), so appending it duplicates it (#1730).
 * - `none`: `spotsLeft` is "not applicable" (passed as 0) and must not lie
 *   about the roster (#1725).
 *
 * Undefined jobType (direct callers, legacy) keeps the suffix to preserve prior
 * behaviour.
 */
type CapacitySuffixPolicy = "suffix" | "self" | "none";

const CAPACITY_SUFFIX_POLICY: Record<NotificationJobType, CapacitySuffixPolicy> = {
  player_joined: "suffix",
  player_left: "self",
  player_joined_bench: "suffix",
  player_left_bench: "suffix",
  player_left_promoted: "suffix",
  game_full: "self",
  spot_available: "suffix",
  few_spots_left: "self",
  recruitment: "suffix",
  reminder: "suffix",
  event_details: "suffix",
  game_invite: "suffix",
  post_game: "suffix",
  // Non-capacity: spotsLeft is "not applicable" (passed as 0)
  rsvp_request: "none",
  game_cancelled: "none",
  bench_promoted_capacity: "none",
  payment_confirmed: "none",
  payment_self_reported: "none",
  payment_payer_check_in: "none",
  payer_assigned: "none",
  payer_changed: "none",
  payer_collecting: "none",
  payer_vacant: "none",
  player_invited: "none",
  crew_captain_nominated: "none",
  crew_captain_accepted: "none",
  season_prep: "none",
  know_player: "none",
};

function isCapacityJobType(type?: NotificationJobType): boolean {
  if (!type) return true;
  return CAPACITY_SUFFIX_POLICY[type] !== "none";
}

export function isCapacityNotificationType(type?: NotificationJobType): boolean {
  return isCapacityJobType(type);
}

/**
 * Shared suffix decision for both delivery channels. Returns the capacity
 * suffix string when applicable, or null when the job type is non-capacity or
 * its body already states the capacity (or the caller should render the body
 * verbatim).
 */
/**
 * Bodies that already state the count, whatever job type carries them. A job
 * type can have more than one body — `recruitment` sends both the plain ask and
 * `notifyRecruitmentUrgent`, which renders `{n}` — so the decision has to key on
 * the translation, not the type.
 */
const SELF_STATED_CAPACITY_KEYS = new Set<TranslationKey>(["notifyRecruitmentUrgent"]);

export function capacitySuffix(
  jobType: NotificationJobType | undefined,
  spotsLeft: number,
  t: TFunction,
  key?: TranslationKey,
): string | null {
  if (key && SELF_STATED_CAPACITY_KEYS.has(key)) return null;
  if (!jobType) {
    return spotsLeft === 0 ? t("notifyGameFull") : t("notifySpotsLeft", { n: spotsLeft });
  }
  if (CAPACITY_SUFFIX_POLICY[jobType] !== "suffix") return null;
  return spotsLeft === 0 ? t("notifyGameFull") : t("notifySpotsLeft", { n: spotsLeft });
}

let initialized = false;
let _webpush: typeof webpush | null = null;

async function getWebPush(): Promise<typeof webpush> {
  if (!_webpush) {
    const mod = await import("web-push");
    _webpush = (mod as { default?: typeof webpush }).default ?? mod;
  }
  return _webpush as typeof webpush;
}

async function init() {
  if (initialized) return;
  initialized = true;
  const webpush = await getWebPush();
  const publicKey = import.meta.env.VAPID_PUBLIC_KEY ?? process.env.VAPID_PUBLIC_KEY ?? "";
  const privateKey = import.meta.env.VAPID_PRIVATE_KEY ?? process.env.VAPID_PRIVATE_KEY ?? "";
  webpush.setVapidDetails("mailto:admin@cabeda.dev", publicKey, privateKey);
}

// ── FCM (Firebase Cloud Messaging) ────────────────────────────────────────────

interface FcmServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

let _fcmAccessToken: { token: string; expiresAt: number } | null = null;
let _fcmServiceAccount: FcmServiceAccount | null = null;

function getFcmServiceAccount(): FcmServiceAccount | null {
  if (_fcmServiceAccount) return _fcmServiceAccount;
  const raw = import.meta.env.FCM_SERVICE_ACCOUNT_JSON ?? process.env.FCM_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  try {
    _fcmServiceAccount = JSON.parse(raw) as FcmServiceAccount;
    return _fcmServiceAccount;
  } catch {
    log.error("Failed to parse FCM_SERVICE_ACCOUNT_JSON");
    return null;
  }
}

/** Get an OAuth2 access token for FCM using the service account JWT */
async function getFcmAccessToken(): Promise<string | null> {
  if (_fcmAccessToken && Date.now() < _fcmAccessToken.expiresAt - 60_000) {
    return _fcmAccessToken.token;
  }

  const sa = getFcmServiceAccount();
  if (!sa) return null;

  try {
    // Build JWT for Google OAuth2
    const header = btoa(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const now = Math.floor(Date.now() / 1000);
    const payload = btoa(JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }));

    const { createSign } = await import("crypto");
    const sign = createSign("RSA-SHA256");
    sign.update(`${header}.${payload}`);
    const signature = sign.sign(sa.private_key, "base64url");

    const jwt = `${header}.${payload}.${signature}`;

    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
      signal: AbortSignal.timeout(PUSH_FETCH_TIMEOUT_MS),
    });

    if (!res.ok) {
      log.error({ status: res.status }, "Failed to get FCM access token");
      return null;
    }

    const data = await res.json() as { access_token: string; expires_in: number };
    _fcmAccessToken = { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
    return _fcmAccessToken.token;
  } catch (err) {
    if (isTimeoutError(err)) countPushTimeout("fcm_oauth", err);
    log.error({ err }, "Failed to get FCM access token");
    return null;
  }
}

/** Send a push notification via FCM HTTP v1 API.
 *  Data-only payload: a `notification` block would make Firebase auto-render
 *  a plain system notification when the app is backgrounded/killed and skip
 *  onMessageReceived entirely — losing deep-link taps and quick actions. */
async function sendFcmMessage(token: string, title: string, body: string, data?: Record<string, string>): Promise<boolean> {
  const sa = getFcmServiceAccount();
  if (!sa) return false;

  const accessToken = await getFcmAccessToken();
  if (!accessToken) return false;

  const url = FCM_API_URL.replace("{projectId}", sa.project_id);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: {
          token,
          data: { ...(data ?? {}), title, body },
          android: {
            priority: "high",
          },
        },
      }),
      signal: AbortSignal.timeout(PUSH_FETCH_TIMEOUT_MS),
    });

    if (!res.ok) {
      const errBody = await res.text();
      // Only a token FCM has positively rejected is dead (#1482). A 400 or a
      // 500 usually means our payload or FCM's backend, and the token is fine —
      // deleting on those destroyed live tokens, including every `ios` one.
      const rejected =
        res.status === 404 ||
        errBody.includes("UNREGISTERED") ||
        errBody.includes("INVALID_ARGUMENT");
      if (rejected) {
        log.info({ token: token.slice(0, 30) }, "Removing invalid FCM token");
        await prisma.appPushToken.deleteMany({ where: { token } }).catch(() => {});
      } else {
        log.error({ status: res.status, body: errBody.slice(0, 200) }, "FCM send failed");
      }
      return false;
    }

    return true;
  } catch (err) {
    if (isTimeoutError(err)) countPushTimeout("fcm", err);
    log.error({ err }, "FCM send error");
    return false;
  }
}

/** Send FCM messages in batch, reporting what the provider actually accepted. */
async function sendFcmBatch(messages: { token: string; title: string; body: string; data?: Record<string, string> }[]): Promise<{ attempted: number; accepted: number }> {
  if (messages.length === 0) return { attempted: 0, accepted: 0 };
  const limit = pLimit(PUSH_CONCURRENCY);
  const results = await Promise.allSettled(messages.map((m) => limit(() => sendFcmMessage(m.token, m.title, m.body, m.data))));
  const accepted = results.filter((result) => result.status === "fulfilled" && result.value).length;
  return { attempted: messages.length, accepted };
}

/**
 * Clean up stale push tokens and subscriptions.
 * Called from the cron endpoint.
 *
 * - Deletes AppPushToken records not updated in 90+ days
 * - Deletes PushSubscription records not updated in 90+ days
 */
export async function cleanupStalePushTokens(): Promise<{ appTokens: number; webSubs: number }> {
  const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

  const { count: appTokens } = await prisma.appPushToken.deleteMany({
    where: { updatedAt: { lt: cutoff } },
  });

  const { count: webSubs } = await prisma.pushSubscription.deleteMany({
    where: { createdAt: { lt: cutoff } },
  });

  if (appTokens > 0 || webSubs > 0) {
    log.info({ appTokens, webSubs }, "Cleaned up stale push tokens");
  }

  return { appTokens, webSubs };
}

/**
 * A push body kept as a translation key, so each device is told in its own language (`sub.locale` /
 * `token.locale`, the same source `sendPushToEvent` reads). The plain `body` beside it is the English fallback.
 */
export interface PushText {
  key: TranslationKey;
  params: Record<string, string>;
}

/**
 * A push whose whole copy may differ per device: `title`/`body` stay the English
 * fallback, and this says both in the device's own language. `PushText` covers
 * one translated body key; the organizer digest composes a multi-line summary
 * from several keys, so it needs the whole title and body.
 */
export type PushLocalize = (locale: Locale) => { title: string; body: string };

/**
 * Send a push notification to a user's mobile devices via FCM.
 * `extras` are merged into the FCM data payload so the Android app can build
 * quick actions (e.g. inviteToken for ADR 0025 accept/decline).
 */
async function sendAppPushToUser(
  userId: string,
  title: string,
  body: string,
  url: string,
  extras?: Record<string, string>,
  i18n?: PushText,
  localize?: PushLocalize,
): Promise<void> {
  const tokens = await prisma.appPushToken.findMany({ where: { userId, platform: { in: FCM_PLATFORMS } } });
  if (tokens.length === 0) return;

  const fcmMessages = tokens.map((t) => {
    const locale = (t.locale as Locale) ?? "en";
    const local = localize?.(locale);
    return {
      token: t.token,
      title: local?.title ?? title,
      body: local?.body ?? (i18n ? createT(locale)(i18n.key, i18n.params) : body),
      data: { url, ...(extras ?? {}) },
    };
  });
  await sendFcmBatch(fcmMessages);
}

/**
 * Send FCM push to all mobile devices of users who receive this job.
 * `audience` is the job's resolved recipient list, shared with web push and the
 * in-app feed so all three channels reach the same people.
 */
async function sendAppPushToEventUsers(
  userIds: string[],
  decisions: Map<string, MuteTierDecision>,
  prefsMap: Map<string, NotificationPrefs>,
  title: string,
  key: TranslationKey,
  params: Record<string, string>,
  url: string,
  spotsLeft: number,
  jobType?: NotificationJobType,
  reminderType?: "24h" | "2h" | "1h",
  digestOrganizers: Set<string> = new Set(),
): Promise<{ attempted: number; accepted: number }> {
  if (userIds.length === 0) return { attempted: 0, accepted: 0 };

  const tokens = await prisma.appPushToken.findMany({
    where: { userId: { in: userIds }, platform: { in: FCM_PLATFORMS } },
  });
  if (tokens.length === 0) return { attempted: 0, accepted: 0 };

  const fcmMessages: { token: string; title: string; body: string; data?: Record<string, string> }[] = [];

  for (const token of tokens) {
    if (jobType) {
      const prefs = prefsMap.get(token.userId) ?? DEFAULTS;
      if (!wantsPushWithDecision(prefs, jobType, decisions.get(token.userId) ?? "open", digestOrganizers.has(token.userId))) continue;
      if (jobType === "reminder" && reminderType && !wantsPushReminder(prefs, reminderType)) continue;
    }
    const t = createT((token.locale as Locale) ?? "en");
    const body = t(key, params);
    const suffix = capacitySuffix(jobType, spotsLeft, t, key);
    const composedBody = suffix ? `${body} · ${suffix}` : body;
    fcmMessages.push({ token: token.token, title, body: composedBody, data: { url, ...(jobType ? { type: jobType } : {}), ...(reminderType ? { reminderType } : {}), ...params } });
  }

  return sendFcmBatch(fcmMessages);
}

export async function sendPushToEvent(
  eventId: string,
  title: string,
  key: TranslationKey,
  params: Record<string, string>,
  url: string,
  spotsLeft: number,
  senderClientId?: string,
  jobType?: NotificationJobType,
  reminderType?: "24h" | "2h" | "1h",
  /** The job's already-resolved audience. Omitted only by direct (non-drain) callers. */
  audience?: JobAudience,
) {
  const hasVapid = !!(
    (import.meta.env.VAPID_PUBLIC_KEY ?? process.env.VAPID_PUBLIC_KEY) &&
    (import.meta.env.VAPID_PRIVATE_KEY ?? process.env.VAPID_PRIVATE_KEY)
  );

  // Recipients = followers + owner, minus the sender, minus ADR 0025 suppressions.
  const senderUserIds = new Set<string>();
  if (senderClientId) senderUserIds.add(senderClientId);

  // The drain resolves the audience once per job and hands the same list to
  // every channel; a direct call resolves it here instead.
  const { userIds: recipientList, decisions } =
    audience ?? await resolveJobAudience(eventId, jobType, { excludeUserIds: senderUserIds });
  if (recipientList.length === 0) return { attempted: 0, accepted: 0, ok: true };

  // Batch-load prefs — one query for the whole job, whatever the channel count.
  const prefsRows = await prisma.notificationPreferences.findMany({
    where: { userId: { in: recipientList } },
  });
  const prefsMap = new Map(prefsRows.map((p) => [p.userId, { ...DEFAULTS, ...p }]));

  // ADR 0018: the digest only summarizes Events the user organizes, so digest
  // mode may replace live Tier 2 pushes only for this Event's organizers.
  const digestOrganizers = new Set<string>();
  if ([...prefsMap.values()].some((p) => p.digestMode)) {
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { ownerId: true, admins: { select: { userId: true } } },
    });
    if (event?.ownerId) digestOrganizers.add(event.ownerId);
    for (const admin of event?.admins ?? []) digestOrganizers.add(admin.userId);
  }

  // App push (FCM)
  const appPush = sendAppPushToEventUsers(recipientList, decisions, prefsMap, title, key, params, url, spotsLeft, jobType, reminderType, digestOrganizers);
  const webPushAttempts: Promise<{ attempted: boolean; accepted: boolean }>[] = [];

  // Web push
  if (hasVapid) {
    const subs = await prisma.pushSubscription.findMany({
      where: { userId: { in: recipientList } },
    });

    if (subs.length > 0) {
      await init();
      const webpush = await getWebPush();
      const limit = pLimit(PUSH_CONCURRENCY);

      webPushAttempts.push(
        ...subs.map((sub) =>
          limit(async () => {
            // This fan-out is the user-follower channel; device followers are
            // resolved separately (#1639). The query above already filters to
            // users, so a null owner here is not deliverable.
            if (!sub.userId) return { attempted: false, accepted: false };
            if (jobType) {
              const prefs = prefsMap.get(sub.userId) ?? DEFAULTS;
              if (!wantsPushWithDecision(prefs, jobType, decisions.get(sub.userId) ?? "open", digestOrganizers.has(sub.userId))) return { attempted: false, accepted: false };
              if (jobType === "reminder" && reminderType && !wantsPushReminder(prefs, reminderType)) return { attempted: false, accepted: false };
            }

            const t = createT((sub.locale as Locale) ?? "en");
            const body = t(key, params);
            const suffix = capacitySuffix(jobType, spotsLeft, t, key);
            const composedBody = suffix ? `${body} · ${suffix}` : body;
            const pushPayload = JSON.stringify({ title, body: composedBody, url });

            try {
              await webpush.sendNotification(
                { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
                pushPayload,
                { timeout: PUSH_FETCH_TIMEOUT_MS },
              );
              log.info({ endpoint: sub.endpoint.slice(0, 50) }, "Push notification sent");
              return { attempted: true, accepted: true };
            } catch (err: unknown) {
              if (isTimeoutError(err)) countPushTimeout("webpush", err);
              const pushErr = err as { statusCode?: number; message?: string };
              log.error(
                { endpoint: sub.endpoint.slice(0, 60), statusCode: pushErr?.statusCode, err: pushErr?.message },
                "Push notification failed",
              );
              if (pushErr?.statusCode === 410 || pushErr?.statusCode === 404 || pushErr?.statusCode === 401 || pushErr?.statusCode === 403) {
                await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
              }
              return { attempted: true, accepted: false };
            }
          }),
        ),
      );
    }
  }

  const webSettled = Promise.allSettled(webPushAttempts);
  let attempted = 0;
  let accepted = 0;
  try {
    const app = await appPush;
    attempted += app.attempted;
    accepted += app.accepted;
  } catch {
    // The app fan-out threw before reporting a count; treat it as a failed channel.
    attempted += 1;
  }
  for (const result of await webSettled) {
    if (result.status === "fulfilled") {
      if (result.value.attempted) attempted += 1;
      if (result.value.accepted) accepted += 1;
    } else {
      attempted += 1;
    }
  }

  return { attempted, accepted, ok: attempted === 0 || accepted > 0 };
}

/**
 * Send a push notification to all devices registered by a specific user.
 * Unlike sendPushToEvent (which fans out to all event subscribers), this
 * targets a single user across all their subscriptions — useful for
 * account-level notifications like admin role changes.
 *
 * Sends to both web push (PushSubscription) and mobile app (AppPushToken).
 */
export async function sendPushToUser(
  userId: string,
  title: string,
  body: string,
  url: string,
  extras?: Record<string, string>,
  /** Say the body in each device's own language. `body` stays the English fallback. */
  i18n?: PushText,
  /** Say the whole title and body per device, for copy built from more than one key. */
  localize?: PushLocalize,
) {
  // Send to mobile app tokens via FCM
  const appPushPromise = sendAppPushToUser(userId, title, body, url, extras, i18n, localize);

  // Send to web push subscriptions — requires VAPID keys
  let webPushPromise: Promise<void> = Promise.resolve();
  if (
    (import.meta.env.VAPID_PUBLIC_KEY ?? process.env.VAPID_PUBLIC_KEY) &&
    (import.meta.env.VAPID_PRIVATE_KEY ?? process.env.VAPID_PRIVATE_KEY)
  ) {
    webPushPromise = (async () => {
      await init();
      const webpush = await getWebPush();

      // Deduplicate by endpoint — a user may have subscribed the same device to multiple events
      const allSubs = await prisma.pushSubscription.findMany({ where: { userId } });
      const seen = new Set<string>();
      const subs = allSubs.filter((s) => {
        if (seen.has(s.endpoint)) return false;
        seen.add(s.endpoint);
        return true;
      });

      if (subs.length === 0) return;

      const limit = pLimit(PUSH_CONCURRENCY);
      await Promise.allSettled(
        subs.map((sub) =>
          limit(async () => {
            const locale = (sub.locale as Locale) ?? "en";
            const local = localize?.(locale);
            const localBody = local?.body ?? (i18n ? createT(locale)(i18n.key, i18n.params) : body);
            const pushPayload = JSON.stringify({ title: local?.title ?? title, body: localBody, url });
            try {
              await webpush.sendNotification(
                { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
                pushPayload,
                { timeout: PUSH_FETCH_TIMEOUT_MS },
              );
              log.info({ endpoint: sub.endpoint.slice(0, 50), userId }, "User push sent");
            } catch (err: unknown) {
              if (isTimeoutError(err)) countPushTimeout("webpush", err);
              const pushErr = err as { statusCode?: number; message?: string };
              log.error(
                { endpoint: sub.endpoint.slice(0, 60), statusCode: pushErr?.statusCode, err: pushErr?.message, userId },
                "User push failed",
              );
              if (pushErr?.statusCode === 410 || pushErr?.statusCode === 404 || pushErr?.statusCode === 401 || pushErr?.statusCode === 403) {
                await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
              }
            }
          }),
        ),
      );
    })();
  }

  await Promise.allSettled([webPushPromise, appPushPromise]);
}

/**
 * Send a single web-push payload to every web subscription of a user.
 * Returns the number of subscriptions that accepted the push (status 201).
 * Stale subscriptions (404/410/401/403) are cleaned up automatically.
 *
 * Intended for self-test (POST /api/push/test) — does NOT consult notification
 * preferences, because the whole point is to verify the channel works.
 */
export async function sendTestPushToUserWebSubs({
  userId,
  title,
  body,
  url,
}: {
  userId: string;
  title: string;
  body: string;
  url: string;
}): Promise<{ delivered: number; total: number }> {
  const hasVapid = !!(
    (import.meta.env.VAPID_PUBLIC_KEY ?? process.env.VAPID_PUBLIC_KEY) &&
    (import.meta.env.VAPID_PRIVATE_KEY ?? process.env.VAPID_PRIVATE_KEY)
  );
  if (!hasVapid) return { delivered: 0, total: 0 };

  const allSubs = await prisma.pushSubscription.findMany({ where: { userId } });
  if (allSubs.length === 0) return { delivered: 0, total: 0 };

  await init();
  const webpush = await getWebPush();
  const limit = pLimit(PUSH_CONCURRENCY);
  const pushPayload = JSON.stringify({ title, body, url });

  const results = await Promise.allSettled(
    allSubs.map((sub) =>
      limit(async () => {
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            pushPayload,
            { timeout: PUSH_FETCH_TIMEOUT_MS },
          );
          return { id: sub.id, ok: true as const };
        } catch (err: unknown) {
          if (isTimeoutError(err)) countPushTimeout("webpush", err);
          const pushErr = err as { statusCode?: number; message?: string };
          if (pushErr?.statusCode === 410 || pushErr?.statusCode === 404 || pushErr?.statusCode === 401 || pushErr?.statusCode === 403) {
            await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
          }
          return { id: sub.id, ok: false as const };
        }
      }),
    ),
  );

  const delivered = results.filter(
    (r) => r.status === "fulfilled" && r.value.ok,
  ).length;

  return { delivered, total: allSubs.length };
}
