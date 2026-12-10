import type { APIRoute } from "astro";
import { prisma } from "~/lib/db.server";
import { getSession } from "~/lib/auth.helpers.server";

/**
 * POST /api/events/[id]/share — the signed-in viewer shared this game's
 * result with their group. Recorded in EventLog (the table that already
 * exists for exactly this) so the admin growth loop can count shares per
 * played game; deduped to one row per user per event per day, because the
 * metric is "did this game get shared", not how many times someone tapped.
 * Anonymous shares still work from the client — only the count is skipped.
 */
export const POST: APIRoute = async ({ params, request }) => {
  const session = await getSession(request);
  if (!session?.user?.id) return new Response("Sign-in required", { status: 401 });

  const eventId = params.id;
  const event = eventId
    ? await prisma.event.findUnique({ where: { id: eventId }, select: { id: true } })
    : null;
  if (!event) return new Response("Event not found", { status: 404 });

  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const already = await prisma.eventLog.findFirst({
    where: { eventId: event.id, action: "result_shared", actorId: session.user.id, createdAt: { gte: dayStart } },
    select: { id: true },
  });
  if (!already) {
    await prisma.eventLog.create({
      data: { eventId: event.id, action: "result_shared", actorId: session.user.id, actor: session.user.name ?? null },
    });
  }
  return new Response(null, { status: 204 });
};
