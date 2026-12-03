import type { APIRoute } from "astro";
import { rateLimitResponse } from "~/lib/apiRateLimit.server";
import { getSession } from "~/lib/auth.helpers.server";
import { resolveEventReadAccess } from "~/lib/eventReadAccess.server";
import { getGuestRsvpMap } from "~/lib/rsvp.server";
import { prisma } from "~/lib/db.server";

/**
 * GET /api/events/[id]/rsvp/guests — returns the RSVP status of every active
 * guest Player in the event. Anonymous on an unlocked Event (ADR 0034); a
 * password-locked Event takes the same gate as its page.
 */
export const GET: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "read");
  if (limited) return limited;

  const eventId = params.id ?? "";
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, ownerId: true, accessPassword: true },
  });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const session = event.accessPassword ? await getSession(request).catch(() => null) : null;
  const access = await resolveEventReadAccess(request, event, session);
  if (!access.granted) {
    return Response.json({ error: "Access denied.", locked: true, reason: access.reason }, { status: 403 });
  }

  const guests = await getGuestRsvpMap(eventId);
  return Response.json({ guests });
};
