import type { APIRoute } from "astro";
import { prisma } from "~/lib/db.server";
import { getSession } from "~/lib/auth.helpers.server";
import { DEFAULTS } from "~/lib/notificationPrefs.server";
import type { NotificationPrefs } from "~/lib/notificationPrefs.server";
import { createLogger } from "~/lib/logger.server";

const log = createLogger("notification-prefs");

const BOOLEAN_FIELDS = Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[];

/** ADR 0018: the organizer digest fires at a wall-clock time, not a boolean. */
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A wall-clock time is meaningless without the zone it was picked in. */
function isIanaTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) return false;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: value }).formatToParts(new Date(0));
    return true;
  } catch {
    return false;
  }
}

/** The digest's once-a-day claim is server bookkeeping, not a preference the client sets. */
function preferencesPayload<T extends { digestLastSentAt?: unknown }>(row: T): Omit<T, "digestLastSentAt"> {
  const { digestLastSentAt: _claim, ...payload } = row;
  return payload;
}

/** GET /api/me/notification-preferences — get current user's notification preferences */
export const GET: APIRoute = async ({ request }) => {
  const session = await getSession(request);
  if (!session?.user) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const prefs = await prisma.notificationPreferences.findUnique({
    where: { userId: session.user.id },
  });

  return Response.json(prefs
    ? preferencesPayload(prefs)
    : { ...DEFAULTS, digestTime: "09:00", digestTimezone: null, userId: session.user.id });
};

/** PUT /api/me/notification-preferences — update notification preferences */
export const PUT: APIRoute = async ({ request }) => {
  const session = await getSession(request);
  if (!session?.user) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const data: Partial<Record<keyof NotificationPrefs, boolean>> = {};
  for (const field of BOOLEAN_FIELDS) {
    if (field in body) {
      if (typeof body[field] !== "boolean") {
        return Response.json({ error: `Field "${field}" must be a boolean` }, { status: 400 });
      }
      data[field] = body[field] as boolean;
    }
  }

  const digestTime = body.digestTime;
  if (digestTime !== undefined && (typeof digestTime !== "string" || !TIME_PATTERN.test(digestTime))) {
    return Response.json({ error: `Field "digestTime" must be HH:MM` }, { status: 400 });
  }

  const digestTimezone = body.digestTimezone;
  if (digestTimezone !== undefined && !isIanaTimeZone(digestTimezone)) {
    return Response.json({ error: `Field "digestTimezone" must be an IANA time zone` }, { status: 400 });
  }

  const timeData = {
    ...(typeof digestTime === "string" ? { digestTime } : {}),
    ...(typeof digestTimezone === "string" ? { digestTimezone } : {}),
  };
  if (Object.keys(data).length === 0 && Object.keys(timeData).length === 0) {
    return Response.json({ error: "No valid fields provided" }, { status: 400 });
  }

  const prefs = await prisma.notificationPreferences.upsert({
    where: { userId: session.user.id },
    create: { userId: session.user.id, ...DEFAULTS, digestTimezone: null, ...data, ...timeData },
    update: { ...data, ...timeData },
  });

  log.info({ userId: session.user.id, fields: [...Object.keys(data), ...Object.keys(timeData)] }, "Notification preferences updated");
  return Response.json(preferencesPayload(prefs));
};
