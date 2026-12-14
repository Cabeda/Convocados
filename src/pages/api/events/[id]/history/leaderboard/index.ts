import type { APIRoute } from "astro";
import { prisma } from "~/lib/db.server";
import { getSession } from "~/lib/auth.helpers.server";
import { resolveEventReadAccess } from "~/lib/eventReadAccess.server";
import { computeLeaderboardPayload } from "~/lib/leaderboard.server";

export const GET: APIRoute = async ({ params, request }) => {
  const eventId = params.id ?? "";
  const requestedSeasonId = new URL(request.url).searchParams.get("seasonId");

  // A password-locked Event's standings are exactly what the password withholds
  // (ADR 0034), same gate as the Season routes. Unlocked Events keep their
  // anonymous read. The embedded Season-detail payload is already authorized by
  // its own route, so the gate lives here, on the direct path only.
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, ownerId: true, accessPassword: true },
  });
  if (event) {
    const access = await resolveEventReadAccess(request, event, await getSession(request).catch(() => null));
    if (!access.granted) {
      return Response.json({ error: "Access denied.", locked: true, reason: access.reason }, { status: 403 });
    }
  }

  const payload = await computeLeaderboardPayload(eventId, requestedSeasonId, request);
  if (!payload) return Response.json({ error: "Not found." }, { status: 404 });
  return Response.json(payload);
};
