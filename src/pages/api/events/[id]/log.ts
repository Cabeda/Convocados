import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { getSession, checkEventAdmin } from "../../../../lib/auth.helpers.server";
import { checkAccess } from "../../../../lib/eventAccess";
import { hasValidEventInviteToken } from "../../../../lib/invite.server";

const PAGE_SIZE = 50;

/** GET /api/events/:id/log?cursor=<id>&limit=<n> — paginated activity log */
export const GET: APIRoute = async ({ params, request }) => {
  const eventId = params.id ?? "";

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, ownerId: true, accessPassword: true },
  });

  if (!event) {
    return Response.json({ error: "Not found." }, { status: 404 });
  }

  // A password-locked Event's log exposes actor identity and money details, so
  // it takes the same gate as the Event page (ADR 0034). Unlocked Events keep
  // their anonymous read: the link is the capability.
  if (event.accessPassword) {
    const session = await getSession(request);
    const isInvited = session?.user
      ? (await prisma.eventInvite.count({ where: { eventId: event.id, userId: session.user.id } })) > 0
      : false;
    const isEventAdmin = session?.user
      ? await checkEventAdmin(event.id, session.user.id)
      : false;

    // The Event page's invite-link bypass must carry to its log, or a recipient
    // can open the game but not the activity they were invited to see.
    let hasValidInviteToken = false;
    try {
      const inviteToken = new URL(request.url).searchParams.get("inviteToken");
      hasValidInviteToken = await hasValidEventInviteToken(event.id, inviteToken);
    } catch {
      // ignore malformed URL or DB errors — fall through to the password gate
    }

    const access = checkAccess({
      eventOwnerId: event.ownerId,
      accessPassword: event.accessPassword,
      requestUserId: session?.user?.id ?? null,
      cookieHeader: request.headers.get("cookie"),
      eventId: event.id,
      isInvited: isInvited || isEventAdmin || hasValidInviteToken,
    });

    if (!access.granted) {
      return Response.json({ error: "Access denied." }, { status: 403 });
    }
  }

  const url = new URL(request.url);
  const cursor = url.searchParams.get("cursor");
  const limit = Math.min(Number(url.searchParams.get("limit")) || PAGE_SIZE, 100);

  const entries = await prisma.eventLog.findMany({
    where: { eventId },
    orderBy: { createdAt: "desc" },
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });

  const hasMore = entries.length > limit;
  const data = hasMore ? entries.slice(0, limit) : entries;
  const nextCursor = hasMore ? data[data.length - 1].id : null;

  return Response.json({
    entries: data.map((e) => ({
      id: e.id,
      action: e.action,
      actor: e.actor,
      actorId: e.actorId,
      details: JSON.parse(e.details),
      createdAt: e.createdAt.toISOString(),
    })),
    nextCursor,
    hasMore,
  });
};
