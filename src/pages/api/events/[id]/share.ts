import type { APIRoute } from "astro";
import { rateLimitResponse } from "~/lib/apiRateLimit.server";
import { prisma } from "~/lib/db.server";
import { getSession } from "~/lib/auth.helpers.server";
import { denyMissingEventWriteScope, hasEventPasswordAccess } from "~/lib/eventAuthz.server";

/**
 * POST /api/events/[id]/share — the signed-in viewer shared this game's
 * result with their group. Recorded in EventLog (the table that already
 * exists for exactly this) so the admin growth loop can count shares per
 * played game.
 *
 * Who may mint a counted share (chosen audience, stated deliberately): only
 * an account with a part in the event — its owner, an admin, or a roster
 * player — under a write-capable credential, rate-limited like every sibling
 * mutation. A follow does NOT count: POST /follow is self-minted with no
 * involvement check, so trusting it would let any stranger follow-then-share
 * and forge the metric (regression-tested). The participant allowance keeps
 * the password gate like sibling reads (`hasEventPasswordAccess`): a roster
 * player locked out of the event itself cannot mint shares for it either.
 * Anyone else may still share from the client; their tap is simply not counted.
 *
 * Dedupe: the route skips inserting a second row for the same user/event/day
 * (best-effort), but parallel POSTs can still race two rows in — so the
 * *count* is exact regardless: admin stats count distinct
 * (actor, event, day) triples, never raw rows. No uniqueness migration.
 */
export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const session = await getSession(request);
  if (!session?.user?.id) return new Response("Sign-in required", { status: 401 });
  const userId = session.user.id;

  const scopeDenied = await denyMissingEventWriteScope(request);
  if (scopeDenied) return scopeDenied;

  const eventId = params.id;
  const event = eventId
    ? await prisma.event.findUnique({ where: { id: eventId } })
    : null;
  if (!event) return new Response("Event not found", { status: 404 });

  const isOwnerOrAdmin = event.ownerId === userId
    || await prisma.eventAdmin.findFirst({ where: { eventId: event.id, userId }, select: { id: true } }).then(Boolean);
  const isRosterPlayer = !isOwnerOrAdmin
    && await prisma.eventPlayer.findFirst({ where: { eventId: event.id, userId }, select: { id: true } }).then(Boolean);
  if (!isOwnerOrAdmin && !isRosterPlayer) {
    return new Response("Only people involved in this game can record a share.", { status: 403 });
  }
  // The participant allowance keeps the password gate (sibling-read rule):
  // locked out of the event means locked out of its metric too.
  if (!isOwnerOrAdmin && !(await hasEventPasswordAccess(request, event, session))) {
    return new Response("Only people involved in this game can record a share.", { status: 403 });
  }

  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const already = await prisma.eventLog.findFirst({
    where: { eventId: event.id, action: "result_shared", actorId: userId, createdAt: { gte: dayStart } },
    select: { id: true },
  });
  if (!already) {
    await prisma.eventLog.create({
      data: { eventId: event.id, action: "result_shared", actorId: userId, actor: session.user.name ?? null },
    });
  }
  return new Response(null, { status: 204 });
};
