import { prisma } from "~/lib/db.server";
import { parseDeviceCookie } from "~/lib/deviceIdentity.server";

/** Same ceiling for a user and for a signed-out device — one owner, one endpoint list. */
export const MAX_SUBSCRIPTIONS = 10;

export function localeOf(locale: unknown): "pt" | "en" {
  return typeof locale === "string" && locale.toLowerCase().startsWith("pt") ? "pt" : "en";
}

/**
 * Move the subscriptions this device registered while signed out to the user,
 * clearing the device rows for endpoints the user already owns. Adoption is
 * capped: it can never take the user past MAX_SUBSCRIPTIONS, so a saturated
 * device cookie cannot inflate an account past its own cap.
 */
export async function adoptDeviceSubscriptions(userId: string, request: Request): Promise<void> {
  const deviceId = parseDeviceCookie(request.headers.get("cookie"));
  if (!deviceId) return;
  const deviceRows = await prisma.pushSubscription.findMany({ where: { deviceId } });
  if (deviceRows.length === 0) return;
  const userRows = await prisma.pushSubscription.findMany({ where: { userId }, select: { endpoint: true } });
  const owned = new Set(userRows.map((row) => row.endpoint));
  const adopt = deviceRows
    .filter((row) => !owned.has(row.endpoint))
    .slice(0, Math.max(0, MAX_SUBSCRIPTIONS - userRows.length));
  const remove = deviceRows.filter((row) => owned.has(row.endpoint));
  if (remove.length === 0 && adopt.length === 0) return;
  await prisma.$transaction([
    ...remove.map((row) => prisma.pushSubscription.delete({ where: { id: row.id } })),
    ...adopt.map((row) => prisma.pushSubscription.update({ where: { id: row.id }, data: { userId, deviceId: null } })),
  ]);
}
