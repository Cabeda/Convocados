import type { Prisma } from "@prisma/client";
import { prisma } from "./db.server";
import { getRosterCapacity } from "./roster.server";
import { createLogger } from "./logger.server";

const log = createLogger("my-games");

const gameSelect = {
  id: true,
  title: true,
  location: true,
  dateTime: true,
  timezone: true,
  sport: true,
  durationMinutes: true,
  maxPlayers: true,
  archivedAt: true,
  isRecurring: true,
  recurrenceRule: true,
  currentGameId: true,
  teamOneName: true,
  teamTwoName: true,
  history: {
    select: { scoreOne: true, scoreTwo: true },
    orderBy: { dateTime: "desc" as const },
    take: 1,
  },
} as const;

type GameRow = Prisma.EventGetPayload<{ select: typeof gameSelect }>;

const mapGame = async (e: GameRow) => {
  const capacity = await getRosterCapacity(e.id, e.maxPlayers, e.currentGameId);
  return {
    ...e,
    teamOneName: e.teamOneName || "Team 1",
    teamTwoName: e.teamTwoName || "Team 2",
    dateTime: e.dateTime.toISOString(),
    archivedAt: e.archivedAt?.toISOString() ?? null,
    playerCount: capacity.totalCount,
    spotsLeft: capacity.spotsLeft,
    lastScoreOne: e.history[0]?.scoreOne ?? null,
    lastScoreTwo: e.history[0]?.scoreTwo ?? null,
  };
};

/**
 * Fetch owned/admin/followed games for a user with cursor pagination.
 * Shared between /api/me/games and MCP convocados_list_my_games.
 */
export async function fetchMyGames(userId: string, limit = 20, ownedCursor: string | null = null, followedCursor: string | null = null) {
  const followedSelect = {
    id: true,
    event: { select: { ...gameSelect, ownerId: true } },
  } as const;

  const [ownedEvents, adminEvents, followedRecords] = await Promise.all([
    prisma.event.findMany({
      where: { ownerId: userId },
      select: gameSelect,
      orderBy: { dateTime: "desc" },
      take: limit + 1,
      ...(ownedCursor ? { cursor: { id: ownedCursor }, skip: 1 } : {}),
    }),
    prisma.event.findMany({
      where: { admins: { some: { userId } } },
      select: gameSelect,
      orderBy: { dateTime: "desc" },
      take: limit,
    }),
    prisma.eventFollow.findMany({
      where: { userId },
      select: followedSelect,
      orderBy: { createdAt: "desc" },
      take: limit + 1,
      ...(followedCursor ? { cursor: { id: followedCursor }, skip: 1 } : {}),
    }).catch((err) => {
      log.warn({ err }, "eventFollow.findMany failed; returning empty list");
      return [] as Prisma.EventFollowGetPayload<{ select: typeof followedSelect }>[];
    }),
  ]);

  const ownedHasMore = ownedEvents.length > limit;
  const ownedSlice = ownedHasMore ? ownedEvents.slice(0, limit) : ownedEvents;
  const ownedIds = new Set(ownedSlice.map((e) => e.id));

  const adminSlice = adminEvents.filter((e) => !ownedIds.has(e.id)).slice(0, limit);
  const adminIds = new Set(adminSlice.map((e) => e.id));
  const reservedIds = new Set([...ownedIds, ...adminIds]);

  const followedDeduped = followedRecords.filter((r) => {
    if (reservedIds.has(r.event.id)) return false;
    reservedIds.add(r.event.id);
    return true;
  });
  const followedHasMore = followedRecords.length > limit;
  const followedSlice = followedDeduped.slice(0, limit);

  const currentGameIds = [...new Set(
    [...ownedSlice, ...adminSlice, ...followedSlice.map((r) => r.event as unknown as GameRow)]
      .map((e) => e.currentGameId)
      .filter((id): id is string => Boolean(id)),
  )];
  const currentGames = currentGameIds.length > 0
    ? await prisma.game.findMany({ where: { id: { in: currentGameIds } }, select: { id: true, status: true } })
    : [];
  const currentGameStatus = new Map(currentGames.map((game) => [game.id, game.status]));
  const mapWithStatus = async (e: GameRow) => ({
    ...(await mapGame(e)),
    currentGameStatus: e.currentGameId ? currentGameStatus.get(e.currentGameId) ?? null : null,
  });
  const [allOwned, allAdmin, allFollowed] = await Promise.all([
    Promise.all(ownedSlice.map(mapWithStatus)),
    Promise.all(adminSlice.map(mapWithStatus)),
    Promise.all(followedSlice.map((r) => mapWithStatus(r.event as unknown as GameRow))),
  ]);

  return {
    owned: allOwned.filter((g) => !g.archivedAt),
    admin: allAdmin.filter((g) => !g.archivedAt),
    followed: allFollowed.filter((g) => !g.archivedAt),
    archivedOwned: allOwned.filter((g) => !!g.archivedAt),
    archivedAdmin: allAdmin.filter((g) => !!g.archivedAt),
    ownedNextCursor: ownedHasMore ? ownedSlice[ownedSlice.length - 1].id : null,
    ownedHasMore,
    followedNextCursor: followedHasMore && followedSlice.length > 0
      ? followedRecords[Math.min(followedRecords.length, limit) - 1].id
      : null,
    followedHasMore,
  };
}
