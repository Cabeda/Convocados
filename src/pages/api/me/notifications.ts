import type { APIRoute } from "astro";
import { prisma } from "~/lib/db.server";
import { getSession } from "~/lib/auth.helpers.server";
import { authenticateRequest } from "~/lib/authenticate.server";
import { rateLimitResponse } from "~/lib/apiRateLimit.server";

/** GET /api/me/notifications — get in-app notification feed (inbox, or archived with ?archived=true) */
export const GET: APIRoute = async ({ request }) => {
  const authCtx = await authenticateRequest(request);
  const userId = authCtx?.userId ?? (await getSession(request))?.user?.id;
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const rawLimit = parseInt(url.searchParams.get("limit") ?? "50");
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 100) : 50;
  const cursor = url.searchParams.get("cursor") ?? undefined;
  const archived = url.searchParams.get("archived") === "true" || url.searchParams.get("archived") === "1";

  // Keyset paging on (createdAt, id), not Prisma's `cursor`+`skip`: bulk rows
  // share a createdAt, and the cursor row can be archived between two page
  // requests — `cursor` then has nothing to seek to (or skips a neighbour),
  // silently dropping a row. The anchor row is read unscoped by the archived
  // filter for exactly that reason.
  const anchor = cursor
    ? await prisma.inAppNotification.findFirst({
        where: { id: cursor, userId },
        select: { id: true, createdAt: true },
      })
    : null;
  const notifications = await prisma.inAppNotification.findMany({
    where: {
      userId,
      archivedAt: archived ? { not: null } : null,
      ...(anchor
        ? {
            OR: [
              { createdAt: { lt: anchor.createdAt } },
              { createdAt: anchor.createdAt, id: { lt: anchor.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    select: { id: true, type: true, title: true, body: true, url: true, eventId: true, readAt: true, createdAt: true },
  });

  const hasMore = notifications.length > limit;
  const slice = hasMore ? notifications.slice(0, limit) : notifications;
  const [unreadCount, archivedCount] = await Promise.all([
    prisma.inAppNotification.count({ where: { userId, archivedAt: null, readAt: null } }),
    prisma.inAppNotification.count({ where: { userId, archivedAt: { not: null } } }),
  ]);

  return Response.json({
    notifications: slice,
    unreadCount,
    archivedCount,
    nextCursor: hasMore ? slice[slice.length - 1].id : null,
    hasMore,
  });
};

/** POST /api/me/notifications — mark read (default), or archive/unarchive rows */
export const POST: APIRoute = async ({ request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const authCtx = await authenticateRequest(request);
  const userId = authCtx?.userId ?? (await getSession(request))?.user?.id;
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });

  // Strict parse: a garbage body must never be read as "mark everything
  // read". Parse failure, an empty body and non-object JSON are 400s; a
  // genuine `{}` is the explicit mark-all. `readAt` cannot be undone, so the
  // ambiguous case fails closed.
  const raw = await request.text().catch(() => "");
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const { ids, action } = body as { ids?: unknown; action?: unknown };

  if (action !== undefined && action !== "archive" && action !== "unarchive") {
    return Response.json({ error: "Invalid action" }, { status: 400 });
  }
  if (ids !== undefined && (!Array.isArray(ids) || ids.some((id) => typeof id !== "string"))) {
    return Response.json({ error: "Invalid ids" }, { status: 400 });
  }
  const idList = ids as string[] | undefined;
  const now = new Date();

  if (action === "archive") {
    // Clearing the inbox is archiving, not deleting: the archived view keeps
    // the rows reachable, and a cleared row comes back read, never as new.
    await prisma.inAppNotification.updateMany({
      where: { userId, archivedAt: null, ...(idList ? { id: { in: idList } } : {}) },
      data: { archivedAt: now, readAt: now },
    });
  } else if (action === "unarchive") {
    await prisma.inAppNotification.updateMany({
      where: { userId, archivedAt: { not: null }, ...(idList ? { id: { in: idList } } : {}) },
      data: { archivedAt: null },
    });
  } else if (idList) {
    await prisma.inAppNotification.updateMany({
      where: { userId, id: { in: idList } },
      data: { readAt: now },
    });
  } else {
    // Mark all as read (inbox only — archived rows are already out of sight)
    await prisma.inAppNotification.updateMany({
      where: { userId, archivedAt: null, readAt: null },
      data: { readAt: now },
    });
  }

  return Response.json({ ok: true });
};
