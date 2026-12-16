import type { APIRoute } from "astro";
import { prisma } from "../../../lib/db.server";
import { getSession, checkOwnership, checkEventAdmin } from "../../../lib/auth.helpers.server";
import { getScoringType, parseScoreSets } from "../../../lib/scoring";
import { checkAccess } from "../../../lib/eventAccess";
import { hasValidInviteToken } from "../../../lib/invite.server";
import { syncGameFromTeamResults } from "../../../lib/gameDualWrite.server";

/** How many minutes before/after the event dateTime we consider it "happening now" */
const HAPPENING_WINDOW_MS = 90 * 60 * 1000; // 90 minutes

/**
 * POST /api/watch/events
 * Auto-creates a GameHistory record for an event so the watch can start tracking
 * scores without waiting for recurrence rollover. Teams are optional: a solo
 * organizer may begin scoring before teams are set (history falls back to the
 * event's default team names / empty snapshot).
 */
export const POST: APIRoute = async ({ request }) => {
  const session = await getSession(request);
  if (!session?.user) {
    return Response.json({ error: "Authentication required." }, { status: 401 });
  }

  const body = await request.json();
  const eventId = body.eventId;
  if (!eventId || typeof eventId !== "string") {
    return Response.json({ error: "eventId is required." }, { status: 400 });
  }

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    include: {
      teamResults: {
        select: { id: true, name: true, formation: true, members: { select: { name: true, order: true, slot: true } } },
      },
      history: {
        where: { status: "played" },
        orderBy: { dateTime: "desc" },
        take: 1,
      },
    },
  });

  if (!event) {
    return Response.json({ error: "Event not found." }, { status: 404 });
  }

  // Check that the user is the owner, admin, or a player in this event
  const { isOwner, isAdmin } = await checkOwnership(request, event.ownerId, session, eventId);
  const isPlayer = await prisma.player.findFirst({
    where: { eventId, userId: session.user.id, archivedAt: null },
  });

  if (!isOwner && !isAdmin && !isPlayer) {
    return Response.json({ error: "You must be the event owner, an admin, or a player in this game to start scoring." }, { status: 403 });
  }

  // Check if there's already a history record for today
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const existingToday = await prisma.gameHistory.findFirst({
    where: {
      eventId,
      dateTime: { gte: startOfDay },
      status: "played",
    },
  });

  if (existingToday) {
    // Already has a history record — return it
    return Response.json({
      id: existingToday.id,
      scoreOne: existingToday.scoreOne,
      scoreTwo: existingToday.scoreTwo,
      scoreSets: parseScoreSets(existingToday.scoreSets),
      scoringType: getScoringType(event.sport),
      teamOneName: existingToday.teamOneName,
      teamTwoName: existingToday.teamTwoName,
      created: false,
    });
  }

  // Create a new history record. teamsSnapshot stays null (#2341); when the event has no
  // teamResults yet (watch can start scoring without teams) — an empty-array
  // snapshot is still truthy and would trip the ELO/processGame "needs teams"
  // guards downstream.
  // #2341: the current Game is the canonical lineup. If the draw only reached
  // teamResults so far, land it on the Game now; the history row below is
  // created with a null teamsSnapshot.
  if (event.currentGameId && event.teamResults.length > 0) {
    const game = await prisma.game.findUnique({ where: { id: event.currentGameId } });
    if (game) await syncGameFromTeamResults(game, event.teamResults);
  }

  const history = await prisma.gameHistory.create({
    data: {
      eventId: event.id,
      dateTime: event.dateTime,
      teamOneName: event.teamOneName || "Team 1",
      teamTwoName: event.teamTwoName || "Team 2",
    },
  });

  return Response.json({
    id: history.id,
    scoreOne: history.scoreOne,
    scoreTwo: history.scoreTwo,
    scoreSets: parseScoreSets(history.scoreSets),
    scoringType: getScoringType(event.sport),
    teamOneName: history.teamOneName,
    teamTwoName: history.teamTwoName,
    created: true,
  });
};

/**
 * GET /api/watch/events
 * Returns today's events that have teams assigned, with current scores.
 *
 * For logged-in users: filters to events where the user is a player, with score.
 * For anonymous users: only discoverable Events in today's window, never a
 * password-locked one, and never a roster or score — the listing is not a way
 * around the access seam.
 *
 * Response includes `autoSelectId` — the event to auto-navigate to when:
 *   - There is exactly one event, OR
 *   - Exactly one event is "happening now" (within ±90 min of dateTime)
 */
export const GET: APIRoute = async ({ request }) => {
  const url = new URL(request.url);
  const eventId = url.searchParams.get("eventId");

  const session = await getSession(request);
  const userId = session?.user?.id ?? null;

  // If eventId is provided, return just that event's data
  if (eventId) {
    return getSingleEvent(eventId, request, session);
  }

  const now = new Date();
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  const endOfDay = new Date(now);
  endOfDay.setHours(23, 59, 59, 999);

  const where: Record<string, unknown> = userId
    ? {
        dateTime: { gte: startOfDay, lte: endOfDay },
        archivedAt: null,
        // For logged-in users, only show events they participate in
        players: { some: { userId } },
      }
    : {
        isPublic: true,
        archivedAt: null,
        dateTime: { gte: startOfDay, lte: endOfDay },
        accessPassword: null,
      };

  const events = await prisma.event.findMany({
    where,
    select: {
      id: true,
      title: true,
      sport: true,
      dateTime: true,
      teamOneName: true,
      teamTwoName: true,
      teamResults: {
        select: { id: true },
      },
      history: {
        where: {
          dateTime: { gte: startOfDay, lte: endOfDay },
          status: "played",
        },
        orderBy: { dateTime: "desc" },
        take: 1,
        select: {
          id: true,
          scoreOne: true,
          scoreTwo: true,
          scoreSets: true,
          teamOneName: true,
          teamTwoName: true,
        },
      },
    },
    orderBy: { dateTime: "asc" },
  });

  const requestTime = now.getTime();

  const mapped = events.map((e) => {
    const diff = Math.abs(e.dateTime.getTime() - requestTime);
    const hasTeams = e.teamResults.length >= 2;
    return {
      id: e.id,
      title: e.title,
      sport: e.sport,
      dateTime: e.dateTime.toISOString(),
      teamOneName: e.teamOneName,
      teamTwoName: e.teamTwoName,
      hasTeams,
      isHappeningNow: diff <= HAPPENING_WINDOW_MS,
      hasHistory: e.history.length > 0,
      latestGame: userId && e.history[0]
        ? {
            id: e.history[0].id,
            scoreOne: e.history[0].scoreOne,
            scoreTwo: e.history[0].scoreTwo,
            scoreSets: parseScoreSets(e.history[0].scoreSets),
            scoringType: getScoringType(e.sport),
            teamOneName: e.history[0].teamOneName,
            teamTwoName: e.history[0].teamTwoName,
          }
        : null,
    };
  });

  // Auto-select logic (only for logged-in users, only events with teams)
  let autoSelectId: string | null = null;
  if (userId) {
    const ready = mapped.filter((e) => e.hasTeams);
    const happeningNow = ready.filter((e) => e.isHappeningNow);
    if (happeningNow.length === 1) {
      autoSelectId = happeningNow[0].id;
    } else if (ready.length === 1) {
      autoSelectId = ready[0].id;
    }
  }

  return Response.json({ events: mapped, autoSelectId });
};

async function getSingleEvent(
  eventId: string,
  request: Request,
  session: Awaited<ReturnType<typeof getSession>>,
) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      title: true,
      sport: true,
      dateTime: true,
      teamOneName: true,
      teamTwoName: true,
      ownerId: true,
      accessPassword: true,
      teamResults: {
        select: { id: true },
      },
      history: {
        where: { status: "played" },
        orderBy: { dateTime: "desc" },
        take: 1,
        select: {
          id: true,
          scoreOne: true,
          scoreTwo: true,
          scoreSets: true,
          teamOneName: true,
          teamTwoName: true,
        },
      },
    },
  });

  if (!event) {
    return Response.json({ error: "Event not found" }, { status: 404 });
  }

  // Same gate as GET /api/events/{id}: owner, invite, admin and ev_access
  // cookie unlock a password-locked Event; everyone else gets `locked`.
  if (event.accessPassword) {
    const isInvited = session?.user
      ? (await prisma.eventInvite.count({
          where: { eventId: event.id, userId: session.user.id },
        })) > 0
      : false;
    const isEventAdmin = session?.user
      ? await checkEventAdmin(event.id, session.user.id)
      : false;
    const inviteTokenValid = await hasValidInviteToken(request, event.id);
    const access = checkAccess({
      eventOwnerId: event.ownerId,
      accessPassword: event.accessPassword,
      requestUserId: session?.user?.id ?? null,
      cookieHeader: request.headers.get("cookie"),
      eventId: event.id,
      isInvited: isInvited || isEventAdmin || inviteTokenValid,
    });

    if (!access.granted) {
      return Response.json(
        { locked: true, id: event.id, title: event.title, hasPassword: true },
        { status: 403 },
      );
    }
  }

  const now = Date.now();
  const diff = Math.abs(event.dateTime.getTime() - now);

  const hasTeams = event.teamResults.length >= 2;

  return Response.json({
    id: event.id,
    title: event.title,
    sport: event.sport,
    dateTime: event.dateTime.toISOString(),
    teamOneName: event.teamOneName,
    teamTwoName: event.teamTwoName,
    hasTeams,
    isHappeningNow: diff <= HAPPENING_WINDOW_MS,
    hasHistory: event.history.length > 0,
    latestGame: event.history[0]
      ? {
          id: event.history[0].id,
          scoreOne: event.history[0].scoreOne,
          scoreTwo: event.history[0].scoreTwo,
          scoreSets: parseScoreSets(event.history[0].scoreSets),
          scoringType: getScoringType(event.sport),
          teamOneName: event.history[0].teamOneName,
          teamTwoName: event.history[0].teamTwoName,
        }
      : null,
  });
}
