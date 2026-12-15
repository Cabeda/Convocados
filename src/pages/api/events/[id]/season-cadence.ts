import type { APIRoute } from "astro";
import { prisma } from "~/lib/db.server";
import { getSession, checkEventAdmin } from "~/lib/auth.helpers.server";
import { rateLimitResponse } from "~/lib/apiRateLimit.server";
import { parseSeasonCadence, SEASON_RANKINGS_REQUIRED_CODE, SEASON_RANKINGS_REQUIRED_MESSAGE } from "~/lib/seasonCadence";
import { ensureCadenceSeasons } from "~/lib/seasonCadence.server";

/**
 * Pick how Seasons are created (ADR 0059): `quarterly`, `yearly`,
 * `portuguese-league`, or `null` for manual dates. Picking one creates the
 * current and next Season straight away; the sweep keeps them coming. Turning
 * it off leaves the existing Seasons untouched.
 */
export const PUT: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const eventId = params.id ?? "";
  const session = await getSession(request);
  if (!session?.user) return Response.json({ error: "Authentication required." }, { status: 401 });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, ownerId: true, eloEnabled: true, balanced: true },
  });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const isOwner = event.ownerId === session.user.id;
  if (!isOwner && !(await checkEventAdmin(eventId, session.user.id))) {
    return Response.json({ error: "Only the owner or an event admin can set the Season calendar." }, { status: 403 });
  }

  let body: { cadence?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const cadence = body.cadence === null ? null : parseSeasonCadence(body.cadence);
  if (body.cadence !== null && !cadence) {
    return Response.json({ error: "cadence must be quarterly, yearly, portuguese-league or null." }, { status: 400 });
  }
  if (cadence && (!event.eloEnabled || !event.balanced)) {
    return Response.json(
      { error: SEASON_RANKINGS_REQUIRED_MESSAGE, code: SEASON_RANKINGS_REQUIRED_CODE },
      { status: 409 },
    );
  }

  await prisma.event.update({ where: { id: eventId }, data: { seasonCadence: cadence } });
  const created = cadence ? await ensureCadenceSeasons(eventId) : 0;
  return Response.json({ seasonCadence: cadence, created });
};
