import type { APIRoute } from "astro";
import { prisma } from "~/lib/db.server";
import { getSession } from "~/lib/auth.helpers.server";
import { rateLimitResponse } from "~/lib/apiRateLimit.server";
import { buildDeviceCookie, newDeviceId, parseDeviceCookie } from "~/lib/deviceIdentity.server";

/** Same ceiling for a user and for a signed-out device — one owner, one endpoint list. */
const MAX_SUBSCRIPTIONS = 10;

function localeOf(locale: unknown): "pt" | "en" {
  return typeof locale === "string" && locale.toLowerCase().startsWith("pt") ? "pt" : "en";
}

/**
 * Move the subscriptions registered by this device while it was signed out to
 * the user who just signed in, then clear the device rows. The reverse of the
 * signed-out path, and the reason a signed-in subscriber never receives the
 * same push twice from one browser.
 */
async function adoptDeviceSubscriptions(userId: string, request: Request): Promise<void> {
  const deviceId = parseDeviceCookie(request.headers.get("cookie"));
  if (!deviceId) return;

  const deviceRows = await prisma.pushSubscription.findMany({ where: { deviceId } });
  if (deviceRows.length === 0) return;

  const alreadyOwned = await prisma.pushSubscription.findMany({
    where: { userId, endpoint: { in: deviceRows.map((row) => row.endpoint) } },
    select: { endpoint: true },
  });
  const ownedEndpoints = new Set(alreadyOwned.map((row) => row.endpoint));

  await prisma.$transaction(
    deviceRows.map((row) =>
      ownedEndpoints.has(row.endpoint)
        ? prisma.pushSubscription.delete({ where: { id: row.id } })
        : prisma.pushSubscription.update({ where: { id: row.id }, data: { userId, deviceId: null } }),
    ),
  );
}

/**
 * POST /api/push/subscribe — register a web push endpoint.
 *
 * Signed in: the subscription is user-scoped and follows the user across
 * devices (unchanged). Signed out: it is scoped to the HMAC-signed device
 * cookie, minted on first use, so a visitor can enable notifications without
 * an account.
 */
export const POST: APIRoute = async ({ request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const session = await getSession(request);
  const userId = session?.user?.id ?? null;

  const { endpoint, keys, locale } = await request.json();
  if (!endpoint || !keys?.p256dh || !keys?.auth) {
    return Response.json({ error: "Invalid subscription." }, { status: 400 });
  }

  const lang = localeOf(locale);

  if (userId) {
    await adoptDeviceSubscriptions(userId, request);

    const existing = await prisma.pushSubscription.findFirst({ where: { userId, endpoint } });
    const count = await prisma.pushSubscription.count({ where: { userId } });
    if (!existing && count >= MAX_SUBSCRIPTIONS) {
      return Response.json({ error: "Too many push subscriptions. Remove old devices first." }, { status: 429 });
    }

    await prisma.pushSubscription.upsert({
      where: { userId_endpoint: { userId, endpoint } },
      create: { userId, endpoint, p256dh: keys.p256dh, auth: keys.auth, locale: lang },
      update: { p256dh: keys.p256dh, auth: keys.auth, locale: lang },
    });

    return Response.json({ ok: true });
  }

  const existingDeviceId = parseDeviceCookie(request.headers.get("cookie"));
  const deviceId = existingDeviceId ?? newDeviceId();

  const existing = await prisma.pushSubscription.findFirst({ where: { deviceId, endpoint } });
  const count = await prisma.pushSubscription.count({ where: { deviceId } });
  if (!existing && count >= MAX_SUBSCRIPTIONS) {
    return Response.json({ error: "Too many push subscriptions. Remove old devices first." }, { status: 429 });
  }

  await prisma.pushSubscription.upsert({
    where: { deviceId_endpoint: { deviceId, endpoint } },
    create: { deviceId, endpoint, p256dh: keys.p256dh, auth: keys.auth, locale: lang },
    update: { p256dh: keys.p256dh, auth: keys.auth, locale: lang },
  });

  const headers = existingDeviceId ? undefined : { "Set-Cookie": buildDeviceCookie(deviceId) };
  return Response.json({ ok: true }, { headers });
};

/**
 * DELETE /api/push/subscribe — unregister a web push endpoint.
 *
 * Resolves the same owner as POST: the signed-in user first, else the signed
 * device cookie. A cleared cookie names no device, so the call stays
 * idempotent instead of rejecting.
 */
export const DELETE: APIRoute = async ({ request }) => {
  const session = await getSession(request);

  const { endpoint } = await request.json();
  if (!endpoint) return Response.json({ error: "Missing endpoint." }, { status: 400 });

  if (session?.user?.id) {
    await prisma.pushSubscription.deleteMany({ where: { userId: session.user.id, endpoint } });
    return Response.json({ ok: true });
  }

  const deviceId = parseDeviceCookie(request.headers.get("cookie"));
  if (deviceId) await prisma.pushSubscription.deleteMany({ where: { deviceId, endpoint } });

  return Response.json({ ok: true });
};
