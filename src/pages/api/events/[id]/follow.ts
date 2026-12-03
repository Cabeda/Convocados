import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { getSession } from "../../../../lib/auth.helpers.server";
import { authenticateRequest } from "../../../../lib/authenticate.server";
import { enqueuePushSetupHintSafe } from "../../../../lib/pushSetupHint";
import { getNotificationPrefs } from "../../../../lib/notificationPrefs.server";
import { rateLimitResponse } from "~/lib/apiRateLimit.server";
import { buildDeviceCookie, newDeviceId, parseDeviceCookie } from "../../../../lib/deviceIdentity.server";

const OVERRIDE_FIELDS = ["mutePlayerActivity", "muteReminders", "mutePostGame", "muteEventDetails"] as const;

async function resolveUserId(request: Request): Promise<string | null> {
  const authCtx = await authenticateRequest(request);
  return authCtx?.userId ?? (await getSession(request))?.user?.id ?? null;
}

function pickOverrides(follow: Record<string, unknown> | null) {
  if (!follow) return {};
  return Object.fromEntries(OVERRIDE_FIELDS.map((f) => [f, follow[f] ?? null]));
}

/**
 * A visitor who followed while signed out carries the follow on this device's
 * cookie. Once there is a session, fold that row into the user's own follow so
 * signing in does not silently drop the bookmark, and clear the orphan.
 */
async function adoptDeviceFollow(eventId: string, userId: string, request: Request) {
  const deviceId = parseDeviceCookie(request.headers.get("cookie"));
  if (!deviceId) return;
  const deviceFollow = await prisma.deviceEventFollow.findUnique({
    where: { eventId_deviceId: { eventId, deviceId } },
  });
  if (!deviceFollow) return;
  await prisma.$transaction([
    prisma.eventFollow.upsert({
      where: { eventId_userId: { eventId, userId } },
      create: { eventId, userId },
      update: {},
    }),
    prisma.deviceEventFollow.deleteMany({ where: { eventId, deviceId } }),
  ]);
}

/**
 * GET /api/events/[id]/follow — check follow state + per-event notification overrides.
 * POST /api/events/[id]/follow — follow an event.
 * PUT /api/events/[id]/follow — update per-event notification overrides.
 * DELETE /api/events/[id]/follow — unfollow an event.
 */
export const GET: APIRoute = async ({ params, request }) => {
  const userId = await resolveUserId(request);
  const eventId = params.id ?? "";
  if (!userId) {
    const deviceId = parseDeviceCookie(request.headers.get("cookie"));
    if (!deviceId) return Response.json({ following: false });
    const follow = await prisma.deviceEventFollow.findUnique({
      where: { eventId_deviceId: { eventId, deviceId } },
    });
    return Response.json({ following: !!follow });
  }

  await adoptDeviceFollow(eventId, userId, request);

  const follow = await prisma.eventFollow.findUnique({
    where: { eventId_userId: { eventId, userId } },
  });

  // Check if user is an active player (not archived) in this event
  const isPlayer = await prisma.player.count({
    where: { eventId, userId, archivedAt: null },
  }) > 0;

  // Check if user is owner or admin of this event
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { ownerId: true } });
  const isOwner = event?.ownerId === userId;
  const isAdmin = isOwner || await prisma.eventAdmin.count({ where: { eventId, userId } }) > 0;

  // Include global push status so the dialog can show effective state
  const prefs = await getNotificationPrefs(userId);

  // ADR 0025: per-event invite opt-out state (EventPlayer.invitationOptOutAt)
  const ep = await prisma.eventPlayer.findFirst({
    where: { eventId, userId },
    select: { invitationOptOutAt: true },
  });

  return Response.json({ following: !!follow, isPlayer, isAdmin, pushEnabled: prefs.pushEnabled, inviteOptedOut: !!ep?.invitationOptOutAt, ...pickOverrides(follow) });
};

export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;
  const userId = await resolveUserId(request);

  const eventId = params.id ?? "";
  const event = await prisma.event.findUnique({ where: { id: eventId } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  if (!userId) {
    const existing = parseDeviceCookie(request.headers.get("cookie"));
    const deviceId = existing ?? newDeviceId();
    await prisma.deviceEventFollow.upsert({
      where: { eventId_deviceId: { eventId, deviceId } },
      create: { eventId, deviceId },
      update: {},
    });
    const headers = existing ? undefined : { "Set-Cookie": buildDeviceCookie(deviceId) };
    return Response.json({ ok: true, following: true }, { headers });
  }

  await adoptDeviceFollow(eventId, userId, request);

  const follow = await prisma.eventFollow.upsert({
    where: { eventId_userId: { eventId, userId } },
    create: { eventId, userId },
    update: {},
  });

  // First-time follow nudge — in-app feed reminder to enable device push
  // (7-day per-user cooldown, see pushSetupHint.ts).
  enqueuePushSetupHintSafe(userId, eventId);

  return Response.json({ ok: true, following: true, ...pickOverrides(follow) });
};

export const PUT: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;
  const userId = await resolveUserId(request);
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const eventId = params.id ?? "";
  const existing = await prisma.eventFollow.findUnique({
    where: { eventId_userId: { eventId, userId } },
  });
  if (!existing) return Response.json({ error: "Not following this event." }, { status: 404 });

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return Response.json({ error: "Invalid JSON" }, { status: 400 }); }

  // ADR 0017: "Get all updates" shortcut — set all mute flags to false in one call
  if (body.preset === "all") {
    const follow = await prisma.eventFollow.update({
      where: { eventId_userId: { eventId, userId } },
      data: { mutePlayerActivity: false, muteReminders: false, mutePostGame: false, muteEventDetails: false },
    });
    return Response.json({ ok: true, following: true, ...pickOverrides(follow) });
  }
  // "event_only" preset — reset all to null (use role-based defaults)
  if (body.preset === "event_only") {
    const follow = await prisma.eventFollow.update({
      where: { eventId_userId: { eventId, userId } },
      data: { mutePlayerActivity: null, muteReminders: null, mutePostGame: null, muteEventDetails: null },
    });
    return Response.json({ ok: true, following: true, ...pickOverrides(follow) });
  }

  const data: Record<string, boolean | null> = {};
  for (const field of OVERRIDE_FIELDS) {
    if (field in body) {
      const val = body[field];
      if (val !== null && typeof val !== "boolean") {
        return Response.json({ error: `"${field}" must be boolean or null` }, { status: 400 });
      }
      data[field] = val as boolean | null;
    }
  }

  if (Object.keys(data).length === 0) {
    return Response.json({ error: "No valid fields provided" }, { status: 400 });
  }

  const follow = await prisma.eventFollow.update({
    where: { eventId_userId: { eventId, userId } },
    data,
  });

  return Response.json({ ok: true, following: true, ...pickOverrides(follow) });
};

export const DELETE: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;
  const userId = await resolveUserId(request);
  const eventId = params.id ?? "";

  if (!userId) {
    // A cleared or tampered device cookie names no device, so there is nothing
    // to remove; the follow is already unreachable. Keep the call idempotent.
    const deviceId = parseDeviceCookie(request.headers.get("cookie"));
    if (deviceId) await prisma.deviceEventFollow.deleteMany({ where: { eventId, deviceId } });
    return Response.json({ ok: true, following: false });
  }

  // ADR 0003: a player who joins but later unfollows explicitly opts out of
  // notifications while keeping their spot on the roster. Do not block them.
  await adoptDeviceFollow(eventId, userId, request);
  await prisma.eventFollow.deleteMany({ where: { eventId, userId } });
  return Response.json({ ok: true, following: false });
};
