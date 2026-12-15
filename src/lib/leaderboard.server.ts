import { prisma } from "./db.server";
import { checkOwnership } from "./auth.helpers.server";
import {
  calculateLeaderboard,
  filterLeaderboardGames,
  normalizeName,
  type GameStatsByGame,
  type PlayerGameStats,
  type SeasonMember,
} from "./leaderboard";
import { seasonCompetitiveWindow } from "./seasonSetup.server";
import { loadReplayGames } from "./gameRoster.server";

export interface LeaderboardScope {
  type: "event" | "season";
  seasonId: string | null;
  name: string | null;
  startsAt: string | null;
  endsAt: string | null;
}

export interface LeaderboardPayload {
  scope: LeaderboardScope;
  players: ReturnType<typeof calculateLeaderboard>["players"];
  crews: ReturnType<typeof calculateLeaderboard>["crews"];
  gamesCount: number;
  /** The Season's scoring rule, so the table can label full and half rounds. */
  ruleVersion?: string;
  /**
   * Detailed player/per-game stats are hidden from this viewer
   * (`showCompetitiveData=false`, not owner/admin): `players` is empty. In a
   * Season scope the Crew standings, scope and gamesCount are still carried —
   * an explicitly enabled Season's standings basics stay visible (#2228);
   * event-wide scope is hidden entirely.
   */
  hidden?: boolean;
}

function toIso(value: Date | string | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

/**
 * Goals, assists and MVP awards per player per game, for the given qualifying
 * games of one Event. Two queries however many games there are.
 *
 * - goals: a goal Match Event that is not an own goal credits its scorer `count ?? 1`.
 * - assists: a goal Match Event with an assist name credits the assister one.
 * - MVP: per game, the player(s) with the most votes each get one award.
 */
export async function loadGameStats(
  eventId: string,
  gameIds: ReadonlySet<string>,
  window: { startsAt: Date | null; endsAt: Date | null },
): Promise<GameStatsByGame> {
  const stats = new Map<string, Map<string, PlayerGameStats>>();
  if (gameIds.size === 0) return stats;

  const dateTime = {
    ...(window.startsAt ? { gte: window.startsAt } : {}),
    ...(window.endsAt ? { lte: window.endsAt } : {}),
  };
  const gameHistory = { eventId, ...(Object.keys(dateTime).length ? { dateTime } : {}) };
  const [events, votes] = await Promise.all([
    prisma.matchEvent.findMany({
      where: { gameHistory },
      select: { gameHistoryId: true, type: true, ownGoal: true, count: true, scorerName: true, assistName: true },
    }),
    prisma.mvpVote.findMany({
      where: { gameHistory },
      select: { gameHistoryId: true, votedForName: true },
    }),
  ]);

  const entry = (gameId: string, name: string): PlayerGameStats | null => {
    const key = normalizeName(name);
    if (!key) return null;
    let byPlayer = stats.get(gameId);
    if (!byPlayer) {
      byPlayer = new Map();
      stats.set(gameId, byPlayer);
    }
    let current = byPlayer.get(key);
    if (!current) {
      current = { goals: 0, assists: 0, mvp: false };
      byPlayer.set(key, current);
    }
    return current;
  };

  for (const e of events) {
    if (!gameIds.has(e.gameHistoryId) || e.type !== "goal") continue;
    if (!e.ownGoal) {
      const scorer = entry(e.gameHistoryId, e.scorerName);
      if (scorer) scorer.goals += e.count ?? 1;
    }
    if (e.assistName) {
      const assister = entry(e.gameHistoryId, e.assistName);
      if (assister) assister.assists += 1;
    }
  }

  const tallies = new Map<string, Map<string, number>>();
  for (const v of votes) {
    if (!gameIds.has(v.gameHistoryId)) continue;
    const key = normalizeName(v.votedForName);
    if (!key) continue;
    const tally = tallies.get(v.gameHistoryId) ?? new Map<string, number>();
    tally.set(key, (tally.get(key) ?? 0) + 1);
    tallies.set(v.gameHistoryId, tally);
  }
  for (const [gameId, tally] of tallies) {
    const max = Math.max(...tally.values());
    for (const [key, count] of tally) {
      if (count === max) {
        const row = entry(gameId, key);
        if (row) row.mvp = true;
      }
    }
  }
  return stats;
}

const EMPTY_SCOPE: LeaderboardScope = { type: "event", seasonId: null, name: null, startsAt: null, endsAt: null };

/**
 * Build the standings payload for an event, optionally scoped to a Season.
 * Shared by GET /history/leaderboard and the Season detail response so the
 * Season page can render standings without a second request.
 *
 * Visibility (#2228, owner decision 2026-12-14): `showCompetitiveData=false`
 * hides detailed player/per-game stats from non-admins, but it does not hide
 * an explicitly enabled Season — a Season scope still carries Crew standings
 * (RP/Tier/Place ride the ungated Season rank route). Event access/password
 * remain the callers' gates. Event-wide scope stays fully hidden.
 */
export async function computeLeaderboardPayload(
  eventId: string,
  requestedSeasonId: string | null,
  request: Request,
): Promise<LeaderboardPayload | null> {
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, ownerId: true, showCompetitiveData: true } });
  if (!event) return null;

  let detailedVisible = event.showCompetitiveData;
  if (!detailedVisible) {
    const { isOwner, isAdmin } = await checkOwnership(request, event.ownerId, undefined, eventId);
    detailedVisible = isOwner || isAdmin;
  }

  const [history, seasons] = await Promise.all([
    prisma.gameHistory.findMany({ where: { eventId }, orderBy: { dateTime: "asc" } }),
    prisma.season.findMany({ where: { eventId, status: { not: "cancelled" } }, include: { memberships: { include: { eventPlayer: true, crew: true } } }, orderBy: { registrationOpensAt: "desc" } }),
  ]);

  // Game is the one occurrence record: its participants carry the lineups, and
  // a Game whose teams were never drawn is filtered out (see `loadReplayGames`).
  const allGames = await loadReplayGames(eventId, history);
  const eligibleGames = filterLeaderboardGames(allGames);
  const latestGameTime = eligibleGames.length ? new Date(eligibleGames[eligibleGames.length - 1].dateTime).getTime() : null;

  const selectedSeason = requestedSeasonId && requestedSeasonId !== "all"
    ? seasons.find((season) => season.id === requestedSeasonId) ?? null
    : requestedSeasonId === "all"
      ? null
      : seasons.find((season) => {
          const startsAt = season.registrationOpensAt.getTime();
          return latestGameTime !== null && startsAt <= latestGameTime;
        }) ?? null;

  if (requestedSeasonId && requestedSeasonId !== "all" && !selectedSeason) {
    return null;
  }

  // No Season in scope: competitive data hidden from this viewer hides the
  // whole event-wide table, as before. A Season in scope falls through with
  // crews only (below).
  if (!detailedVisible && !selectedSeason) {
    return { hidden: true, scope: EMPTY_SCOPE, players: [], crews: [], gamesCount: 0 };
  }

  const seasonMembers: SeasonMember[] = selectedSeason
    ? selectedSeason.memberships.map((membership) => ({
        membershipId: membership.id,
        name: membership.eventPlayer.name,
        crewId: membership.crewId,
        crewName: membership.crew?.name ?? null,
        withdrawnAt: membership.withdrawnAt,
      }))
    : [];
  // The Season period is the registration window, day-granular: editing it or
  // its members/crews recomputes the standings live, adding and removing period
  // games automatically. Completion still caps the window for seasons ended
  // early.
  const window = selectedSeason ? seasonCompetitiveWindow(selectedSeason) : null;
  const startsAt = window?.startsAt ?? null;
  const endsAt = window?.endsAt ?? null;
  const qualifyingIds = new Set(filterLeaderboardGames(allGames, { startsAt, endsAt }).map((game) => game.id));
  // Goals/assists/MVP are detailed stats: never load them for a hidden viewer.
  const gameStats = detailedVisible ? await loadGameStats(eventId, qualifyingIds, { startsAt, endsAt }) : undefined;
  const ruleVersion = selectedSeason?.ruleVersion ?? "season-v1";
  const standings = calculateLeaderboard(allGames, selectedSeason ? seasonMembers : undefined, { startsAt, endsAt, gameStats, ruleVersion });

  return {
    scope: {
      type: selectedSeason ? "season" : "event",
      seasonId: selectedSeason?.id ?? null,
      name: selectedSeason?.name ?? null,
      startsAt: toIso(startsAt),
      endsAt: toIso(endsAt),
    },
    ruleVersion,
    ...(detailedVisible ? {} : { hidden: true }),
    gamesCount: standings.gamesCount,
    players: detailedVisible ? standings.players : [],
    crews: standings.crews,
  };
}
