import { prisma } from "./db.server";
import { getRecentJobFailures, getRecentNotificationDeadLetters } from "./scheduler.server";
import { countReclaimedDeliveredNotifications } from "./notificationQueue.server";
import { getPushTimeoutCount } from "./push.server";

/**
 * Returns the configured admin emails from env as a Set.
 * Supports comma-separated list: ADMIN_EMAIL="a@x.com,b@x.com"
 * Defaults to empty (no admins).
 */
function getAdminEmails(): Set<string> {
  const raw: string = (typeof import.meta !== "undefined" && import.meta.env?.ADMIN_EMAIL)
    ?? process.env.ADMIN_EMAIL
    ?? "";
  if (!raw) return new Set();
  return new Set(raw.split(",").map((e) => e.trim().toLowerCase()).filter(Boolean));
}

export async function isAdmin(userId: string): Promise<boolean> {
  const emails = getAdminEmails();
  if (emails.size === 0) return false;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  return !!user?.email && emails.has(user.email.toLowerCase());
}

/**
 * Check if an email is in the admin list (used client-side via API).
 */
export async function isAdminByEmail(email: string): Promise<boolean> {
  const emails = getAdminEmails();
  return emails.has(email.toLowerCase());
}

export async function getAdminStats() {
  const now = new Date();
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  const [
    totalUsers,
    totalEvents,
    totalGamesPlayed,
    activeEvents,
    activeGames,
    gamesLast7d,
    gamesLast30d,
    sportCounts,
    recurringCount,
    avgPlayersResult,
    activeUserIds,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.event.count(),
    prisma.gameHistory.count({ where: { status: "played" } }),
    prisma.event.count({ where: { dateTime: { gte: now } } }),
    // Active games: non-archived events that are recurring OR have a future/ongoing game
    prisma.event.count({
      where: {
        archivedAt: null,
        OR: [
          { isRecurring: true },
          { dateTime: { gte: now } },
          { games: { some: { status: { in: ["upcoming", "in_progress"] } } } },
        ],
      },
    }),
    prisma.gameHistory.count({ where: { status: "played", dateTime: { gte: sevenDaysAgo } } }),
    prisma.gameHistory.count({ where: { status: "played", dateTime: { gte: thirtyDaysAgo } } }),
    prisma.event.groupBy({ by: ["sport"], _count: { sport: true } }),
    prisma.event.count({ where: { isRecurring: true } }),
    prisma.event.aggregate({ _avg: { maxPlayers: true } }),
    // Active users: distinct users who have a player entry created in last 30 days
    prisma.player.findMany({
      where: { userId: { not: null }, createdAt: { gte: thirtyDaysAgo } },
      select: { userId: true },
      distinct: ["userId"],
    }),
  ]);

  const sportDistribution: Record<string, number> = {};
  for (const s of sportCounts) {
    sportDistribution[s.sport] = s._count.sport;
  }

  // Scheduler failures plus notification dead-letters — both mean the app stopped telling people.
  const [scheduledFailures, notificationDeadLetters] = await Promise.all([
    getRecentJobFailures(),
    getRecentNotificationDeadLetters(),
  ]);
  const jobFailures = [...scheduledFailures, ...notificationDeadLetters].sort(
    (a, b) => (b.failedAt?.getTime() ?? 0) - (a.failedAt?.getTime() ?? 0),
  );
  const reclaimedNotifications = await countReclaimedDeliveredNotifications(now);

  // The growth loop, derived from rows that already exist (shares are recorded
  // as EventLog rows by POST /api/events/[id]/share). Balanced adoption and
  // Season/Crew uptake say whether the loop's fuel is used; invite outcomes,
  // claims and shares say whether it spreads; multi-group users are the chain
  // actually forming.
  const percentOf = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);
  const [
    balancedEvents,
    activeSeasons,
    totalCrews,
    seasonMembers,
    invitesAccepted,
    invitesDeclined,
    invitesPending,
    claimedPlayers,
    anonymousPlayers,
    playerGroups,
    acceptedInvites,
    resultShareRows,
    playedEvents,
  ] = await Promise.all([
    prisma.event.count({ where: { balanced: true } }),
    prisma.season.count({ where: { status: "active" } }),
    prisma.crew.count(),
    prisma.seasonMembership.count({ where: { status: "active" } }),
    prisma.playerInvite.count({ where: { status: "accepted" } }),
    prisma.playerInvite.count({ where: { status: "declined" } }),
    prisma.playerInvite.count({ where: { status: "pending" } }),
    prisma.eventPlayer.count({ where: { userId: { not: null } } }),
    prisma.eventPlayer.count({ where: { userId: null } }),
    prisma.eventPlayer.groupBy({
      by: ["userId", "eventId"],
      where: { userId: { not: null } },
      _count: { _all: true },
      _min: { createdAt: true },
      _max: { createdAt: true },
    }),
    prisma.playerInvite.findMany({
      where: { status: "accepted" },
      select: { eventPlayer: { select: { userId: true } } },
    }),
    prisma.eventLog.findMany({
      where: { action: "result_shared" },
      select: { actorId: true, eventId: true, createdAt: true },
    }),
    prisma.gameHistory.groupBy({ by: ["eventId"], where: { status: "played" } }),
  ]);
  // Exact even if the route's dedupe raced: one counted share per actor per
  // event per day, however many rows the race left behind.
  const countedShares = new Set(
    resultShareRows.map((r) => `${r.actorId ?? ""}|${r.eventId}|${r.createdAt.toISOString().slice(0, 10)}`),
  );
  const resultShares = countedShares.size;
  // The rate is a true proportion by construction — distinct played events
  // with at least one counted share over distinct played events — so two
  // players sharing the same game (the loop working) can never read >100%.
  const playedEventIds = new Set(playedEvents.map((e) => e.eventId));
  const sharedPlayedEvents = new Set(
    resultShareRows.map((r) => r.eventId).filter((id) => playedEventIds.has(id)),
  ).size;
  // The chain, with its window: a user counts when their first-to-last group
  // join spans at most 30 days — someone who drifted into a second group last
  // year is history, not momentum.
  const joinsPerUser = new Map<string, { events: number; first: number; last: number }>();
  for (const row of playerGroups) {
    if (!row.userId || !row._min.createdAt || !row._max.createdAt) continue;
    const entry = joinsPerUser.get(row.userId) ?? { events: 0, first: Infinity, last: 0 };
    entry.events += 1;
    entry.first = Math.min(entry.first, row._min.createdAt.getTime());
    entry.last = Math.max(entry.last, row._max.createdAt.getTime());
    joinsPerUser.set(row.userId, entry);
  }
  const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
  const multiGroupUsers = [...joinsPerUser.values()].filter((j) => j.events > 1 && j.last - j.first <= THIRTY_DAYS_MS).length;
  // Accept → claim: of the invites accepted, how many ended up bound to an account.
  const inviteClaims = acceptedInvites.filter((inv) => inv.eventPlayer?.userId).length;
  const loop = {
    balancedEvents,
    balancedSharePct: percentOf(balancedEvents, totalEvents),
    activeSeasons,
    totalCrews,
    seasonMembers,
    invitesAccepted,
    invitesDeclined,
    invitesPending,
    inviteAcceptRatePct: percentOf(invitesAccepted, invitesAccepted + invitesDeclined),
    inviteClaimRatePct: percentOf(inviteClaims, invitesAccepted),
    claimedPlayers,
    anonymousPlayers,
    claimRatePct: percentOf(claimedPlayers, claimedPlayers + anonymousPlayers),
    multiGroupUsers,
    resultShares,
    resultShareRatePct: percentOf(sharedPlayedEvents, playedEventIds.size),
  };

  return {
    totalUsers,
    totalEvents,
    totalGamesPlayed,
    activeEvents,
    activeGames,
    activeUsers: activeUserIds.length,
    gamesLast7d,
    gamesLast30d,
    avgPlayersPerEvent: Math.round(avgPlayersResult._avg.maxPlayers ?? 0),
    recurringEvents: recurringCount,
    oneOffEvents: totalEvents - recurringCount,
    sportDistribution,
    jobFailures,
    reclaimedNotifications,
    pushTimeouts: getPushTimeoutCount(),
    loop,
  };
}

export type UserListSort = "name" | "email" | "createdAt" | "role" | "pushPlatform" | "appVersion";
export type UserListOrder = "asc" | "desc";
export type UserListFilter = {
  hasPushToken?: boolean;
  pushPlatform?: "android" | "ios" | "web" | null;
};

export async function listUsers({
  page,
  pageSize,
  search,
  sort = "createdAt",
  order = "desc",
  filter,
}: {
  page: number;
  pageSize: number;
  search?: string;
  sort?: UserListSort;
  order?: UserListOrder;
  filter?: UserListFilter;
}) {
  const where = search
    ? { OR: [{ name: { contains: search } }, { email: { contains: search } }, { id: { contains: search } }] }
    : {};

  // Build push token filter
  const pushTokenWhere = filter?.hasPushToken !== undefined || filter?.pushPlatform
    ? {
        appPushTokens: {
          some: {
            ...(filter.pushPlatform ? { platform: filter.pushPlatform } : {}),
          },
        },
      }
    : {};

  const combinedWhere = { ...where, ...pushTokenWhere };

  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where: combinedWhere,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        createdAt: true,
        appPushTokens: {
          select: { platform: true, appVersion: true, createdAt: true },
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
      skip: (page - 1) * pageSize,
      take: pageSize,
      orderBy: sort === "pushPlatform" || sort === "appVersion"
        ? { appPushTokens: { _count: order } } // fallback - will sort in memory
        : { [sort]: order },
    }),
    prisma.user.count({ where: combinedWhere }),
  ]);

  // Post-process to add push token info and handle sorting by push fields
  const usersWithPush = users.map((u) => ({
    ...u,
    pushPlatform: u.appPushTokens[0]?.platform ?? null,
    appVersion: u.appPushTokens[0]?.appVersion ?? null,
    hasPushToken: u.appPushTokens.length > 0,
    appPushTokens: undefined,
  }));

  // Sort in memory for push fields
  let sortedUsers = usersWithPush;
  if (sort === "pushPlatform") {
    sortedUsers = [...usersWithPush].sort((a, b) => {
      const av = a.pushPlatform ?? "";
      const bv = b.pushPlatform ?? "";
      return order === "asc" ? av.localeCompare(bv) : bv.localeCompare(av);
    });
  } else if (sort === "appVersion") {
    sortedUsers = [...usersWithPush].sort((a, b) => {
      const av = a.appVersion ?? "";
      const bv = b.appVersion ?? "";
      return order === "asc" ? av.localeCompare(bv) : bv.localeCompare(av);
    });
  }

  return { users: sortedUsers, total };
}

export async function deleteUser(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!user) return false;
  await prisma.user.delete({ where: { id: userId } });
  return true;
}

/**
 * Returns accumulated (cumulative) user and event counts per day.
 * `range`: "30d" | "1y" | "all"
 */
export async function getGrowthTimeline(range: "30d" | "1y" | "all") {
  const now = new Date();
  let since: Date | undefined;
  if (range === "30d") since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  else if (range === "1y") since = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);

  const userWhere = since ? { createdAt: { gte: since } } : {};
  const eventWhere = since ? { createdAt: { gte: since } } : {};

  const [users, events] = await Promise.all([
    prisma.user.findMany({ where: userWhere, select: { createdAt: true }, orderBy: { createdAt: "asc" } }),
    prisma.event.findMany({ where: eventWhere, select: { createdAt: true }, orderBy: { createdAt: "asc" } }),
  ]);

  // Get counts before the window for cumulative offset
  let userOffset = 0;
  let eventOffset = 0;
  if (since) {
    [userOffset, eventOffset] = await Promise.all([
      prisma.user.count({ where: { createdAt: { lt: since } } }),
      prisma.event.count({ where: { createdAt: { lt: since } } }),
    ]);
  }

  // Group by day
  const toDay = (d: Date) => d.toISOString().slice(0, 10);
  const dayMap = new Map<string, { users: number; events: number }>();

  for (const u of users) {
    const day = toDay(u.createdAt);
    const entry = dayMap.get(day) ?? { users: 0, events: 0 };
    entry.users++;
    dayMap.set(day, entry);
  }
  for (const e of events) {
    const day = toDay(e.createdAt);
    const entry = dayMap.get(day) ?? { users: 0, events: 0 };
    entry.events++;
    dayMap.set(day, entry);
  }

  // Build cumulative timeline
  let cumUsers = userOffset;
  let cumEvents = eventOffset;
  const timeline: { date: string; users: number; events: number }[] = [];

  for (const [day, entry] of dayMap) {
    cumUsers += entry.users;
    cumEvents += entry.events;
    timeline.push({ date: day, users: cumUsers, events: cumEvents });
  }

  return timeline;
}
