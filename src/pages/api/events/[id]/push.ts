import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { getSession } from "../../../../lib/auth.helpers.server";
import { buildDeviceCookie, newDeviceId, parseDeviceCookie } from "../../../../lib/deviceIdentity.server";
import { rateLimitResponse } from "../../../../lib/apiRateLimit.server";
import { MAX_SUBSCRIPTIONS, adoptDeviceSubscriptions, localeOf } from "../../../../lib/pushSubscription.server";

/**
 * POST /api/events/[id]/push — legacy endpoint.
 * Registers a per-user or per-device PushSubscription (not per-event) and
 * auto-follows the event. A signed-out caller carries (or is issued) the signed
 * device cookie, so their subscription and follow stay device-scoped.
 */
export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const eventId = params.id ?? "";
  const event = await prisma.event.findUnique({ where: { id: eventId } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const { endpoint, keys, locale } = await request.json();
  if (!endpoint || !keys?.p256dh || !keys?.auth) {
    return Response.json({ error: "Invalid subscription." }, { status: 400 });
  }

  const lang = localeOf(locale);
  const session = await getSession(request);

  if (!session?.user?.id) {
    const existingDeviceId = parseDeviceCookie(request.headers.get("cookie"));
    const deviceId = existingDeviceId ?? newDeviceId();

    const existing = await prisma.pushSubscription.findFirst({ where: { deviceId, endpoint } });
    const count = await prisma.pushSubscription.count({ where: { deviceId } });
    if (!existing && count >= MAX_SUBSCRIPTIONS) {
      return Response.json({ error: "Too many push subscriptions. Remove old devices first." }, { status: 429 });
    }

    await prisma.$transaction([
      prisma.pushSubscription.upsert({
        where: { deviceId_endpoint: { deviceId, endpoint } },
        create: { deviceId, endpoint, p256dh: keys.p256dh, auth: keys.auth, locale: lang },
        update: { p256dh: keys.p256dh, auth: keys.auth, locale: lang },
      }),
      prisma.deviceEventFollow.upsert({
        where: { eventId_deviceId: { eventId, deviceId } },
        create: { eventId, deviceId },
        update: {},
      }),
    ]);

    const headers = existingDeviceId ? undefined : { "Set-Cookie": buildDeviceCookie(deviceId) };
    return Response.json({ ok: true }, { headers });
  }

  const userId = session.user.id;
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

  await prisma.eventFollow.upsert({
    where: { eventId_userId: { eventId, userId } },
    create: { eventId, userId },
    update: {},
  });

  await adoptDeviceSubscriptions(userId, request);
  return Response.json({ ok: true });
};

/**
 * DELETE /api/events/[id]/push — unregister the caller's push endpoint.
 * Honours the same owner resolution as POST; a caller whose device cookie was
 * cleared has nothing left to remove, so the call stays idempotent.
 */
export const DELETE: APIRoute = async ({ request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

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
