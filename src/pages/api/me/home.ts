import type { APIRoute } from "astro";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../lib/db.server";
import { getSession } from "../../../lib/auth.helpers.server";
import { authenticateRequest } from "../../../lib/authenticate.server";
import { getRosterCapacity } from "../../../lib/roster.server";
import { findDiscoverableUpcomingEvents } from "../../../lib/discoverableEvents.server";
import { computeHomeActions } from "../../../lib/homeActions.server";
import { gamePhase } from "../../../lib/gameStatus";
import { persistGamePhase } from "../../../lib/gameStatus.server";
import { computeSeasonTable } from "../../../lib/seasonRank.server";
import { seasonCoveringDayWhere } from "../../../lib/seasonSetup.server";
import { tierOf, tierProgress, TIER_NAMES } from "../../../lib/seasonRank";

/** Signed-in Home: the soonest few games the user plays/organizes, plus a
 *  glimpse of Discoverable Events they could join. See ADR 0041. */
const UP_NEXT_LIMIT = 3;
const DISCOVER_LIMIT = 3;
/** Invitations + direct-add acknowledgements shown on Home. */
const INBOX_LIMIT = 5;
/** A direct add is "worth noticing" for this long before it stops appearing. */
const ROSTER_ADD_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
/** The longest accepted duration (600m): anything older has already played. */
const MAX_DURATION_MS = 600 * 60 * 1000;

const upNextSelect = {
  id: true,
  title: true,
  location: true,
  dateTime: true,
  durationMinutes: true,
  timezone: true,
  sport: true,
  maxPlayers: true,
  isRecurring: true,
  recurrenceRule: true,
  currentGameId: true,
  ownerId: true,
  admins: { select: { userId: true } },
} as const;

interface UpNextEvent {
  id: string;
  title: string;
  location: string;
  dateTime: string;
  timezone: string;
  sport: string;
  maxPlayers: number;
  playerCount: number;
  /** The Event's current Game id, or explicit null when it has none. */
  currentGameId: string | null;
  isRecurring: boolean;
  recurrenceRule: string | null;
  status: string;
  relation: "organizer" | "admin" | "player";
  playerState?: "in" | "out" | "pending";
}

/**
 * Home stake card (issue #2382): the viewer's live standing in the active Season
 * covering the next game. Derived from the shared `computeSeasonTable` replay —
 * the same table the Rank, the Season page and the Stakes Preview use — so the
 * card can never disagree with them. Null when there is nothing honest to show:
 * no active Season, Rank off, the viewer is not in the table, or no Up-next game.
 */
interface HomeStake {
  eventId: string;
  seasonId: string;
  seasonName: string;
  rp: number;
  tier: number;
  tierName: string;
  place: number;
  crewPlace: number | null;
  crewName: string | null;
  rpToNextTier: number | null;
  nextTierName: string | null;
}

async function getHomeStake(
  userId: string,
  games: { eventId: string; dateTime: Date }[],
): Promise<HomeStake | null> {
  for (const game of games) {
    const found = await prisma.season.findFirst({
      where: seasonCoveringDayWhere(game.eventId, game.dateTime, "active"),
      orderBy: { registrationOpensAt: "desc" },
      select: { id: true },
    });
    const table = found ? await computeSeasonTable(game.eventId, found.id) : null;
    if (!table?.enabled) continue;

    // A user can carry more than one EventPlayer name in an Event (merged
    // identities); the table is keyed by name, so take their best standing.
    const viewerNames = new Set(
      (await prisma.eventPlayer.findMany({
        where: { eventId: game.eventId, userId },
        select: { name: true },
      })).map((row) => row.name),
    );
    const me = table.standings.players
      .filter((player) => viewerNames.has(player.name))
      .sort((a, b) => a.rank - b.rank)[0];
    if (!me) continue;

    const tier = tierOf(me.points, table.edges);
    const progress = tierProgress(me.points, tier, table.edges);
    const crewId = table.season.memberships.find(
      (member) => member.userId === userId && member.withdrawnAt === null,
    )?.crewId ?? null;
    const crew = crewId ? table.standings.crews.find((c) => c.crewId === crewId) ?? null : null;

    return {
      eventId: game.eventId,
      seasonId: table.season.id,
      seasonName: table.season.name,
      rp: me.points,
      tier,
      tierName: TIER_NAMES[tier] ?? "",
      place: me.rank,
      crewPlace: crew?.rank ?? null,
      crewName: crew?.name ?? null,
      rpToNextTier: progress.toNext,
      nextTierName: progress.nextTier === null ? null : TIER_NAMES[progress.nextTier] ?? "",
    };
  }
  return null;
}

export const GET: APIRoute = async ({ request }) => {
  const authCtx = await authenticateRequest(request);
  const userId = authCtx?.userId ?? (await getSession(request))?.user?.id;
  if (!userId) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const now = new Date();

  // Every Event the user is involved in — plays (roster), organizes (owner), or
  // administers. Used both to build Up next and to exclude Discover.
  const involvedWhere: Prisma.EventWhereInput = {
    archivedAt: null,
    OR: [
      { ownerId: userId },
      { admins: { some: { userId } } },
      { eventPlayers: { some: { userId } } },
    ],
  };

  const [involved, followed, upNextRows] = await Promise.all([
    prisma.event.findMany({
      where: involvedWhere,
      select: { id: true, latitude: true, longitude: true, sport: true },
    }),
    // Followed-only Events are not Up next, but Discover must skip them too:
    // the user is already engaged, so they are not "games to join" (ADR 0041).
    prisma.eventFollow.findMany({ where: { userId }, select: { eventId: true } }),
    // A kickoff within the longest duration may still be live, so it is not
    // excluded by `dateTime >= now`.
    prisma.event.findMany({
      where: {
        ...involvedWhere,
        dateTime: { gte: new Date(now.getTime() - MAX_DURATION_MS) },
      },
      select: upNextSelect,
      orderBy: { dateTime: "asc" },
    }),
  ]);

  const currentGameIds = [
    ...new Set(upNextRows.map((row) => row.currentGameId).filter((id): id is string => !!id)),
  ];
  const currentGames = currentGameIds.length > 0
    ? await prisma.game.findMany({
        where: { id: { in: currentGameIds } },
        select: { id: true, status: true },
      })
    : [];
  const statusByGameId = new Map(currentGames.map((game) => [game.id, game.status]));

  const phased = upNextRows.map((row) => {
    const storedStatus = row.currentGameId ? statusByGameId.get(row.currentGameId) ?? null : null;
    return {
      row,
      storedStatus,
      phase: gamePhase({ dateTime: row.dateTime, status: storedStatus }, row.durationMinutes, now),
    };
  });

  // Advance a stored status only forward; a reschedule resets it in the edit.
  await Promise.all(
    phased.map(({ row, storedStatus, phase }) =>
      row.currentGameId && storedStatus
        ? persistGamePhase(row.currentGameId, storedStatus, phase)
        : undefined,
    ),
  );

  const merged = phased
    .filter(({ phase }) => phase === "in_progress" || phase === "upcoming")
    .sort((a, b) => {
      const rank = (phase: string) => (phase === "in_progress" ? 0 : 1);
      return rank(a.phase) - rank(b.phase) || a.row.dateTime.getTime() - b.row.dateTime.getTime();
    })
    .slice(0, UP_NEXT_LIMIT);

  const upNextEventIds = merged.map(({ row }) => row.id);
  const myRows = upNextEventIds.length > 0
    ? await prisma.eventPlayer.findMany({
        where: { userId, eventId: { in: upNextEventIds } },
        select: {
          id: true,
          eventId: true,
          participations: { where: { gameId: { in: currentGameIds } }, select: { gameId: true, status: true, archivedAt: true } },
          rsvps: { where: { gameId: { in: currentGameIds } }, select: { gameId: true, status: true } },
        },
      })
    : [];

  const upNext: UpNextEvent[] = await Promise.all(
    merged.map(async ({ row, phase }) => {
      const relation = row.ownerId === userId ? "organizer" : row.admins.some((admin) => admin.userId === userId) ? "admin" : "player";
      const me = myRows.find((candidate) => candidate.eventId === row.id);
      const participation = me?.participations.find((candidate) => candidate.gameId === row.currentGameId && candidate.archivedAt === null);
      const rsvp = me?.rsvps.find((candidate) => candidate.gameId === row.currentGameId);
      const playerState = relation !== "player" ? undefined
        : participation?.status === "pending" ? "pending"
          : rsvp?.status === "no" ? "out"
            : "in";
      return {
        id: row.id,
        title: row.title,
        location: row.location,
        dateTime: row.dateTime.toISOString(),
        timezone: row.timezone,
        sport: row.sport,
        maxPlayers: row.maxPlayers,
        playerCount: (await getRosterCapacity(row.id, row.maxPlayers, row.currentGameId)).totalCount,
        currentGameId: row.currentGameId,
        isRecurring: row.isRecurring,
        recurrenceRule: row.recurrenceRule,
        status: phase,
        relation,
        ...(playerState ? { playerState } : {}),
      };
    }),
  );

  // Inferred home region + preferred sports, so Discover feels local and
  // relevant without ever asking the user (ADR 0041). Located games give a
  // centroid; all involved games give the sport set. Both degrade gracefully:
  // no located games → ranking falls back to soonest-first.
  const located = involved.filter((e) => e.latitude !== null && e.longitude !== null);
  const origin = located.length > 0
    ? {
        lat: located.reduce((sum, e) => sum + (e.latitude as number), 0) / located.length,
        lng: located.reduce((sum, e) => sum + (e.longitude as number), 0) / located.length,
      }
    : undefined;
  const preferredSports = [...new Set(involved.map((e) => e.sport))];

  const discover = await findDiscoverableUpcomingEvents({
    take: DISCOVER_LIMIT,
    excludeEventIds: [
      ...new Set([...involved.map((e) => e.id), ...followed.map((f) => f.eventId)]),
    ],
    now,
    origin,
    preferredSports,
  });

  // "Needs you" — the viewer's own actionable items (fill spots, settle,
  // pay, vote). Batch, capped, self-clearing. See homeActions.server.ts.
  const actions = await computeHomeActions(userId, now);

  // Invitations inbox: pending PlayerInvites pointed at the viewer, so a
  // "come play" never depends on finding the original push notification.
  const pendingInvites = await prisma.playerInvite.findMany({
    where: {
      status: "pending",
      eventPlayer: { userId },
      game: { dateTime: { gt: now } },
    },
    select: {
      id: true,
      token: true,
      gameId: true,
      invitedBy: { select: { name: true } },
      eventPlayer: {
        select: {
          event: {
            select: { id: true, title: true, location: true, dateTime: true, sport: true, ownerId: true, recurrenceRule: true },
          },
        },
      },
    },
    orderBy: { createdAt: "desc" },
    take: INBOX_LIMIT,
  });

  const invitations = pendingInvites.map((inv) => ({
    id: inv.id,
    token: inv.token,
    eventId: inv.eventPlayer.event.id,
    eventTitle: inv.eventPlayer.event.title,
    location: inv.eventPlayer.event.location,
    dateTime: inv.eventPlayer.event.dateTime.toISOString(),
    sport: inv.eventPlayer.event.sport,
    invitedByName: inv.invitedBy.name,
    recurrenceRule: inv.eventPlayer.event.recurrenceRule,
  }));

  // Direct adds: a manager put the viewer straight onto the roster (no invite,
  // nothing to accept). Recent, not-own, not-pending entries surface as an
  // acknowledgement the viewer can dismiss.
  const recentAdds = await prisma.gameParticipant.findMany({
    where: {
      status: "active",
      createdAt: { gt: new Date(now.getTime() - ROSTER_ADD_WINDOW_MS) },
      eventPlayer: {
        userId,
        event: { ownerId: { not: userId }, archivedAt: null },
      },
      game: { dateTime: { gt: now } },
    },
    select: {
      id: true,
      gameId: true,
      createdAt: true,
      eventPlayer: {
        select: {
          event: { select: { id: true, title: true, location: true, dateTime: true, sport: true, recurrenceRule: true } },
        },
      },
    },
    orderBy: { createdAt: "desc" },
    take: INBOX_LIMIT,
  });

  const rosterAdds = recentAdds.map((p) => ({
    id: p.id,
    eventId: p.eventPlayer.event.id,
    eventTitle: p.eventPlayer.event.title,
    location: p.eventPlayer.event.location,
    dateTime: p.eventPlayer.event.dateTime.toISOString(),
    sport: p.eventPlayer.event.sport,
    recurrenceRule: p.eventPlayer.event.recurrenceRule,
  }));

  // Growth prompt (#1166): the viewer plays in an Event they don't own (proof
  // of other groups), or owns no active events at all. Cheap checks.
  const [playedElsewhere, ownedActive] = await Promise.all([
    prisma.event.count({
      where: {
        archivedAt: null,
        ownerId: { not: userId },
        eventPlayers: { some: { userId } },
      },
    }),
    prisma.event.count({ where: { archivedAt: null, ownerId: userId } }),
  ]);
  const suggestAddGames = playedElsewhere > 0 || ownedActive === 0;

  // Home stake card (#2382): the viewer's standing in the Season covering the
  // soonest Up-next game, falling through to a later game when that one has no
  // active Season. Null (card hidden) on every empty/forbidden path.
  const stake = await getHomeStake(
    userId,
    merged.map(({ row }) => ({ eventId: row.id, dateTime: row.dateTime })),
  );

  return Response.json({ upNext, discover, actions, suggestAddGames, invitations, rosterAdds, stake });
};
