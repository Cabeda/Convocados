import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { getSession } from "../../../../lib/auth.helpers.server";
import { resolveEventReadAccess } from "../../../../lib/eventReadAccess.server";
import { isValidEventFeedToken } from "../../../../lib/calendarToken.server";
import { generateIcs } from "../../../../lib/calendar";
import { parseRecurrenceRule } from "../../../../lib/recurrence";

/**
 * GET /api/events/:id/calendar
 * Anonymous export for an unlocked Event. A password-locked Event answers only
 * to the same gate as its page — owner/admin, invitee or a valid `ev_access`
 * cookie — or to an event-scoped CalendarToken in `?token=`.
 */
export const GET: APIRoute = async ({ params, request }) => {
  const event = await prisma.event.findUnique({ where: { id: params.id } });
  if (!event) return new Response("Not found", { status: 404 });

  const token = new URL(request.url).searchParams.get("token");
  const hasFeedToken = token ? await isValidEventFeedToken(token, event.id) : false;

  // Unlocked Events keep the anonymous export. A locked Event must prove the
  // caller holds the password capability, an invite/role, or a feed token.
  if (!hasFeedToken && event.accessPassword) {
    const access = await resolveEventReadAccess(request, event, await getSession(request));
    if (!access.granted) {
      return Response.json(
        { error: "Forbidden", locked: true },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "convocados.cabeda.dev";
  const proto = request.headers.get("x-forwarded-proto") ?? "https";
  const url = `${proto}://${host}/events/${event.id}`;

  const recurrence = event.isRecurring ? parseRecurrenceRule(event.recurrenceRule) : null;

  const ics = generateIcs({
    id: event.id,
    title: event.title,
    location: event.location,
    dateTime: event.dateTime,
    timezone: event.timezone,
    url,
    description: `Convocados game — ${event.title}`,
    recurrence,
  });

  return new Response(ics, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${event.title.replace(/[^a-zA-Z0-9]/g, "_")}.ics"`,
      // The response now varies by credential: never let a shared cache replay
      // an authorized 200 to a caller who presented no access.
      "Cache-Control": "private, no-store",
      "Vary": "Cookie, Authorization",
    },
  });
};
