import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { validateFeedToken } from "../../../../lib/calendarToken.server";
import { generateIcsFeed } from "../../../../lib/calendar";
import { parseRecurrenceRule } from "../../../../lib/recurrence";

/**
 * GET /api/users/:id/calendar.ics?token=xxx
 * Returns an iCal feed of all upcoming games for a user.
 * Authenticated via private feed token (query param).
 */
export const GET: APIRoute = async ({ params, request }) => {
  const userId = params.id ?? "";
  const url = new URL(request.url);
  const token = url.searchParams.get("token");

  if (!token) {
    return new Response("Missing token", { status: 401 });
  }

  const tokenData = await validateFeedToken(token);
  if (!tokenData || tokenData.userId !== userId || tokenData.scope !== "user") {
    return new Response("Invalid or expired token", { status: 403 });
  }

  const now = new Date();
  // A cancelled/archived series is not an upcoming game, whichever side of the
  // membership split it lands on.
  const upcoming = { dateTime: { gte: now }, archivedAt: null } as const;

  // Fetch upcoming events the user owns
  const ownedEvents = await prisma.event.findMany({
    where: { ...upcoming, ownerId: userId },
    orderBy: { dateTime: "asc" },
    take: 200,
  });

  // Fetch upcoming events the user has joined. Membership is the signal My
  // Games reads (#2147): the EventFollow every join path writes and a
  // self-leave deletes. A GameParticipant alone cannot answer it — a recurring
  // series advances to a Game with no roster while the played Game keeps its
  // participants, so it would both keep a series the player left and drop one
  // between occurrences.
  const joinedEvents = await prisma.event.findMany({
    where: {
      ...upcoming,
      OR: [
        // Legacy event-level roster rows; older joins wrote only these. A leave
        // soft-archives the row, so filtering it is what drops a left game.
        { players: { some: { userId, archivedAt: null } } },
        { followers: { some: { userId } } },
        // On the roster of a live Game but not following (unfollowing is a
        // notification choice, not a leave). Archived rows are out, and the
        // played Game of a recurring series is not a live membership.
        {
          eventPlayers: {
            some: {
              userId,
              participations: {
                some: {
                  archivedAt: null,
                  status: "active",
                  game: { status: { in: ["upcoming", "in_progress"] } },
                },
              },
            },
          },
        },
      ],
    },
    orderBy: { dateTime: "asc" },
    take: 200,
  });

  // Deduplicate
  const ownedIds = new Set(ownedEvents.map((e) => e.id));
  const allEvents = [
    ...ownedEvents,
    ...joinedEvents.filter((e) => !ownedIds.has(e.id)),
  ];

  // Sort by date
  allEvents.sort((a, b) => a.dateTime.getTime() - b.dateTime.getTime());

  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "convocados.cabeda.dev";
  const proto = request.headers.get("x-forwarded-proto") ?? "https";

  const calendarEvents = allEvents.map((e) => ({
    id: e.id,
    title: e.title,
    location: e.location,
    dateTime: e.dateTime,
    timezone: e.timezone,
    url: `${proto}://${host}/events/${e.id}`,
    description: `Convocados game — ${e.title}`,
    recurrence: e.isRecurring ? parseRecurrenceRule(e.recurrenceRule) : null,
  }));

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { name: true },
  });

  const ics = generateIcsFeed(calendarEvents, `Convocados — ${user?.name ?? "Games"}`);

  return new Response(ics, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Cache-Control": "no-cache, no-store, must-revalidate",
    },
  });
};
