import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { getSession } from "../../../../lib/auth.helpers.server";
import { calculateAttendance } from "../../../../lib/attendance";
import { playedGameOccurrences } from "../../../../lib/gameOccurrences.server";
import { normalizeName } from "../../../../lib/snapshotParticipants";

/** GET /api/users/[id]/stats — public stats for a user (based on profileVisibility) */
export const GET: APIRoute = async ({ params, request }) => {
  const userId = params.id ?? "";
  const session = await getSession(request);
  const viewerId = session?.user?.id ?? null;
  const isOwnProfile = viewerId === userId;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, publicStats: true, profileVisibility: true },
  });

  if (!user) {
    return Response.json({ error: "User not found." }, { status: 404 });
  }

  // Resolve effective visibility. profileVisibility is the source of truth;
  // fall back to publicStats boolean for rows that predate the migration.
  const visibility: string = user.profileVisibility || (user.publicStats ? "public" : "private");

  if (!isOwnProfile) {
    if (visibility === "private") {
      return Response.json({ error: "Stats are private." }, { status: 403 });
    }
    if (visibility === "participants" && viewerId) {
      // Check if viewer shares any event with the profile user
      const sharedEvent = await prisma.player.findFirst({
        where: {
          userId: viewerId,
          event: { players: { some: { userId } } },
        },
      });
      if (!sharedEvent) {
        return Response.json({ error: "Stats are private." }, { status: 403 });
      }
    } else if (visibility === "participants" && !viewerId) {
      return Response.json({ error: "Stats are private." }, { status: 403 });
    }
  }

  const userName = user.name;

  // Get all PlayerRating entries for this user across all events
  const ratings = await prisma.playerRating.findMany({
    where: { userId },
    include: {
      event: {
        select: { id: true, title: true, sport: true },
      },
    },
    orderBy: { rating: "desc" },
  });

  // Also find ratings by name match for events where user is a player but userId wasn't set on rating
  const playerEvents = await prisma.player.findMany({
    where: { userId },
    select: { eventId: true, name: true },
  });

  const ratingEventIds = new Set(ratings.map((r) => r.eventId));
  const missingEvents = playerEvents.filter((p) => !ratingEventIds.has(p.eventId));

  const extraRatings = missingEvents.length > 0
    ? await prisma.playerRating.findMany({
        where: {
          OR: missingEvents.map((p) => ({
            eventId: p.eventId,
            name: p.name,
          })),
        },
        include: {
          event: {
            select: { id: true, title: true, sport: true },
          },
        },
      })
    : [];

  const allRatings = [...ratings, ...extraRatings];

  // Deduplicate by eventId (prefer the one with userId set)
  const byEvent = new Map<string, typeof allRatings[number]>();
  for (const r of allRatings) {
    const existing = byEvent.get(r.eventId);
    if (!existing || (r.userId && !existing.userId)) {
      byEvent.set(r.eventId, r);
    }
  }

  const uniqueRatings = Array.from(byEvent.values());

  // Aggregate summary
  const totalGames = uniqueRatings.reduce((sum, r) => sum + r.gamesPlayed, 0);
  const totalWins = uniqueRatings.reduce((sum, r) => sum + r.wins, 0);
  const totalDraws = uniqueRatings.reduce((sum, r) => sum + r.draws, 0);
  const totalLosses = uniqueRatings.reduce((sum, r) => sum + r.losses, 0);
  const avgRating = uniqueRatings.length > 0
    ? uniqueRatings.reduce((sum, r) => sum + r.rating, 0) / uniqueRatings.length
    : 0;
  const winRate = totalGames > 0 ? totalWins / totalGames : 0;
  const bestRating = uniqueRatings.length > 0
    ? Math.max(...uniqueRatings.map((r) => r.rating))
    : 0;

  // Per-event breakdown with attendance
  const eventIds = uniqueRatings.map((r) => r.eventId);

  const playerNameByEvent = new Map<string, string>();
  for (const r of uniqueRatings) {
    playerNameByEvent.set(r.eventId, r.name);
  }

  // Who played each occurrence, from the one seam every who-played reader
  // shares (`playedGameOccurrences`): the durable Game roster resolved
  // through the settled-game chooser, so a kickoff edit that re-timed the
  // Game cannot resurrect the frozen snapshot through dateTime pairing,
  // duplicate histories collapse onto their one Game, and the frozen
  // snapshot stands only for an occurrence with no Game yet.
  // Per-event isolation, as in `/api/me/stats`: one event's failed seam
  // read (chooser or roster) blanks only that event's attendance — never
  // the whole profile, and never a fallback to its frozen snapshot.
  const enrichedHistoryByEvent = new Map(
    await Promise.all(
      eventIds.map(async (eid) => {
        try {
          return [eid, await playedGameOccurrences(eid)] as const;
        } catch {
          return [eid, [] as Awaited<ReturnType<typeof playedGameOccurrences>>] as const;
        }
      }),
    ),
  );

  const events = uniqueRatings
    .sort((a, b) => b.rating - a.rating)
    .map((r) => {
      const eventHistory = enrichedHistoryByEvent.get(r.eventId) ?? [];
      const attendanceResult = calculateAttendance(eventHistory);
      const playerName = playerNameByEvent.get(r.eventId) ?? userName;
      // Exact spelling first; a unique case-insensitive fallback only, so a
      // legacy `Sam` rating credits the `SAM` EventPlayer roster spelling
      // (as `/api/me/stats` does) without ever merging a distinct
      // Sam/SAM namesake pair.
      let playerAttendance = attendanceResult.players.find((p) => p.name === playerName);
      if (!playerAttendance) {
        const normalized = attendanceResult.players.filter(
          (p) => normalizeName(p.name) === normalizeName(playerName),
        );
        if (normalized.length === 1) playerAttendance = normalized[0];
      }

      return {
        eventId: r.eventId,
        eventTitle: r.event.title,
        sport: r.event.sport,
        rating: Math.round(r.rating),
        gamesPlayed: r.gamesPlayed,
        wins: r.wins,
        draws: r.draws,
        losses: r.losses,
        winRate: r.gamesPlayed > 0 ? Math.round((r.wins / r.gamesPlayed) * 100) / 100 : 0,
        attendance: playerAttendance
          ? {
              gamesPlayed: playerAttendance.gamesPlayed,
              totalGames: playerAttendance.totalGames,
              attendanceRate: playerAttendance.attendanceRate,
              currentStreak: playerAttendance.currentStreak,
            }
          : null,
      };
    });

  return Response.json({
    user: { id: user.id, name: user.name },
    summary: {
      totalGames,
      totalWins,
      totalDraws,
      totalLosses,
      winRate: Math.round(winRate * 100) / 100,
      avgRating: Math.round(avgRating),
      bestRating: Math.round(bestRating),
      eventsPlayed: uniqueRatings.length,
    },
    events,
  });
};
