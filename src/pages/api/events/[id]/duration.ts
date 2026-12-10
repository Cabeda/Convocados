import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { rateLimitResponse } from "../../../../lib/apiRateLimit.server";

import { authorizeEventMutation } from "../../../../lib/eventAuthz.server";
import { updateOccurrenceTime } from "../../../../lib/advanceOccurrence.server";
import { announceEventDetailsChange } from "../../../../lib/eventDetailsAnnouncement.server";

export const PUT: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const event = await prisma.event.findUnique({ where: { id: params.id } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const authz = await authorizeEventMutation(request, event);
  if (!authz.allowed) {
    return Response.json({ error: "Only the event owner can update duration." }, { status: 403 });
  }

  const body = await request.json();
  const raw = parseInt(String(body.durationMinutes), 10);

  if (isNaN(raw) || raw < 0 || raw > 600) {
    return Response.json(
      { error: "durationMinutes must be between 0 and 600." },
      { status: 400 },
    );
  }

  // The deadline is dateTime + durationMinutes, so the edit moves it in the
  // same UPDATE — never a second statement the sweep can observe.
  await updateOccurrenceTime(event, { durationMinutes: raw });

  // Only on an actual change: a same-value PUT is a no-op.
  if (event.durationMinutes !== raw) {
    await announceEventDetailsChange(event, authz.session?.user?.id);
  }

  return Response.json({ ok: true, durationMinutes: raw });
};
