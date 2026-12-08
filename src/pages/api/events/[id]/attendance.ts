import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { getSession } from "../../../../lib/auth.helpers.server";
import { calculateAttendance } from "../../../../lib/attendance";
import { resolveEventReadAccess } from "../../../../lib/eventReadAccess.server";
import { occurrenceRosterNamesMap } from "../../../../lib/gameRoster.server";

export const GET: APIRoute = async ({ params, request }) => {
  const eventId = params.id ?? "";

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, ownerId: true, accessPassword: true },
  });

  if (!event) {
    return Response.json({ error: "Not found." }, { status: 404 });
  }

  // Who played each game is roster data, so a password-locked Event takes the
  // same gate as its page (ADR 0034). Unlocked Events keep their anonymous read.
  const session = event.accessPassword ? await getSession(request).catch(() => null) : null;
  const access = await resolveEventReadAccess(request, event, session);
  if (!access.granted) {
    return Response.json({ error: "Access denied.", locked: true, reason: access.reason }, { status: 403 });
  }

  const history = await prisma.gameHistory.findMany({
    where: { eventId },
    select: { id: true, status: true, dateTime: true, teamsSnapshot: true },
    orderBy: { dateTime: "asc" },
  });

  // Who-played from the durable Game roster, snapshot residue as fallback (mrcokrf9)
  const namesById = await occurrenceRosterNamesMap(
    eventId,
    history.map((h) => ({ key: h.id, dateTime: h.dateTime, teamsSnapshot: h.teamsSnapshot })),
  );
  const result = calculateAttendance(history.map((h) => ({ ...h, playerNames: namesById.get(h.id) ?? [] })));

  return Response.json(result);
};
