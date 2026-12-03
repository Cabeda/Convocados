/**
 * Season Rank server logic (ADR 0031).
 *
 * The ACTIVE Season's Rank is derived on read (pure replay via computeSeasonRank)
 * from the Season's qualifying games + the canonical Skill Rating. Only the
 * completion snapshot persists. This keeps the Elo recompute paths Rank-agnostic.
 */
import { prisma } from "./db.server";
import { getLifetimeSkill } from "./skill.server";
import {
  calculateLeaderboard,
  filterLeaderboardGames,
  type LeaderboardGame,
  type SeasonMember,
} from "./leaderboard";
import { seasonCompetitiveWindow } from "./seasonSetup.server";
import { parseTeamsSnapshot, toLeaderboardGame } from "./gameSnapshot";
import {
  computeSeasonRank,
  PROVISIONAL_MIN,
  provisionalGames,
  seasonTierEdges,
  tierOf,
  TIER_NAMES,
  type PlayerRank,
  type RankGame,
} from "./seasonRank";

export { PROVISIONAL_MIN };

export interface SeasonRankPlayer {
  name: string;
  hidden: number;
  display: number;
  tier: number;
  tierName: string | null;
  games: number;
  provisional: boolean;
  /** Whether the player carried a Rank from a prior Season (fast-K off). */
  seeded?: boolean;
  /** Rank Point change for each counted game, oldest first. */
  deltas: number[];
}

export interface SeasonRankPayload {
  seasonId: string;
  players: SeasonRankPlayer[];
  edges: number[];
  /** Retired: Seasons start at 0, so there is no skill anchor. Always 0; kept for API compatibility. */
  anchor: number;
  gamesCount: number;
  enabled: boolean;
}

interface SnapshotPlayer {
  name: string;
  hidden: number;
  display: number;
  tier: number;
  games: number;
}

interface SnapshotPayload {
  players: SnapshotPlayer[];
  /** Tier edges at completion. Absent on snapshots frozen before edges became per-Season. */
  edges?: number[];
  crews: unknown[];
  winner: string | null;
}

/**
 * Latest completed Season before `season`, keyed by player name. A completed
 * Season that lost its snapshot is re-frozen here, so the next Season still
 * knows who carried a Rank in.
 */
async function loadPriorRank(eventId: string, beforeOpensAt: Date): Promise<Map<string, SnapshotPlayer>> {
  const priorSeason = await prisma.season.findFirst({
    where: { eventId, status: "completed", registrationOpensAt: { lt: beforeOpensAt } },
    orderBy: { registrationOpensAt: "desc" },
    select: { id: true, rankSnapshot: { select: { payload: true } } },
  });
  if (!priorSeason) return new Map();
  const payload = priorSeason.rankSnapshot?.payload ?? (await freezeMissingSnapshot(eventId, priorSeason.id));
  if (!payload) return new Map();
  try {
    const parsed = JSON.parse(payload) as SnapshotPayload;
    return new Map(parsed.players.map((p) => [p.name, p]));
  } catch {
    return new Map();
  }
}

/** Replay one Season's Rank. Pure given the DB inputs. */
export async function deriveSeasonRank(eventId: string, seasonId: string): Promise<SeasonRankPayload | null> {
  const season = await prisma.season.findUnique({
    where: { id: seasonId },
    include: { memberships: { include: { eventPlayer: true } } },
  });
  if (!season || season.eventId !== eventId) return null;

  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { rankEnabled: true } });

  const { startsAt, endsAt } = seasonCompetitiveWindow(season);
  const history = await prisma.gameHistory.findMany({ where: { eventId }, orderBy: { dateTime: "asc" } });
  const allGames = history.map(toLeaderboardGame).filter((g): g is LeaderboardGame => g !== null);
  const qualifying = filterLeaderboardGames(allGames, { startsAt, endsAt });

  const memberNames = season.memberships.map((m) => m.eventPlayer.name);
  const participantNames = new Set<string>();
  for (const g of qualifying) for (const t of g.teams) for (const p of t.players) participantNames.add(p);
  const names = [...new Set([...memberNames, ...participantNames])];

  const skill = await getLifetimeSkill(eventId, names);
  const prior = await loadPriorRank(eventId, season.registrationOpensAt);

  // Everyone starts the Season at 0; lifetime skill only prices each game.
  // `seeded` (a known player) keeps them off the provisional fast K.
  const seeded: Record<string, boolean> = {};
  const skillRecord: Record<string, number> = {};
  for (const n of names) {
    const s = skill.get(n) ?? { rating: 1000, gamesPlayed: 0 };
    skillRecord[n] = s.rating;
    seeded[n] = prior.has(n) || s.gamesPlayed > 0;
  }

  const games: RankGame[] = qualifying.map((g) => ({
    teamOne: g.teams[0].players,
    teamTwo: g.teams[1].players,
    scoreOne: g.scoreOne ?? 0,
    scoreTwo: g.scoreTwo ?? 0,
  }));

  const result = computeSeasonRank({
    games,
    skill: skillRecord,
    seeded,
    provisionalWindow: provisionalGames(Math.max(qualifying.length, 1)),
  });
  const edges = seasonTierEdges(result.values());

  const players: SeasonRankPlayer[] = season.memberships.map((m) => {
    const r = result.get(m.eventPlayer.name);
    return toPlayer(m.eventPlayer.name, r, seeded[m.eventPlayer.name] ?? false);
  });

  return {
    seasonId,
    players,
    edges,
    anchor: 0,
    gamesCount: qualifying.length,
    enabled: event?.rankEnabled ?? true,
  };
}

function toPlayer(name: string, r: PlayerRank | undefined, seeded: boolean): SeasonRankPlayer {
  const games = r?.gamesThisSeason ?? 0;
  const provisional = games < PROVISIONAL_MIN;
  const tier = r?.tier ?? 0;
  return {
    name,
    hidden: r?.hidden ?? 0,
    display: r?.display ?? 0,
    tier,
    tierName: provisional ? null : (TIER_NAMES[tier] ?? null),
    games,
    provisional,
    seeded,
    deltas: r?.deltas ?? [],
  };
}

/**
 * Re-freeze a completed Season whose snapshot is missing (e.g. cleared by a
 * re-denomination migration). Returns the new payload, or null if the Season
 * is not completed.
 */
async function freezeMissingSnapshot(eventId: string, seasonId: string): Promise<string | null> {
  const season = await prisma.season.findUnique({ where: { id: seasonId }, select: { status: true } });
  if (season?.status !== "completed") return null;
  await snapshotSeasonRank(eventId, seasonId);
  const snap = await prisma.seasonRankSnapshot.findUnique({ where: { seasonId }, select: { payload: true } });
  return snap?.payload ?? null;
}

/** Snapshot if frozen (re-freezing a completed Season that lost it), otherwise derive live. */
export async function getSeasonRankPayload(eventId: string, seasonId: string): Promise<SeasonRankPayload | null> {
  const snapshot = await prisma.seasonRankSnapshot.findUnique({ where: { seasonId }, select: { payload: true } });
  const frozen = snapshot?.payload ?? (await freezeMissingSnapshot(eventId, seasonId));
  if (frozen) {
    try {
      const parsed = JSON.parse(frozen) as SnapshotPayload;
      // Legacy fallback only: snapshots frozen before edges became per-Season.
      const event = parsed.edges
        ? null
        : await prisma.event.findUnique({ where: { id: eventId }, select: { rankTierEdges: true } });
      return {
        seasonId,
        players: parsed.players.map((p) => ({
          name: p.name,
          hidden: p.hidden,
          display: p.display,
          tier: p.tier,
          tierName: TIER_NAMES[p.tier] ?? null,
          games: p.games,
          provisional: p.games < PROVISIONAL_MIN,
          deltas: [],
        })),
        edges: parsed.edges ?? (event?.rankTierEdges ? (JSON.parse(event.rankTierEdges) as number[]) : []),
        anchor: 0, // retired (ADR 0056): same value as the live path
        gamesCount: parsed.players.reduce((max, p) => Math.max(max, p.games), 0),
        enabled: true,
      };
    } catch {
      /* fall through to live derive */
    }
  }
  return deriveSeasonRank(eventId, seasonId);
}

/**
 * Freeze a completion snapshot (Season Rank + Crew standings + winner).
 * Idempotent: replaces any existing snapshot (reopen/re-finalise).
 */
export async function snapshotSeasonRank(eventId: string, seasonId: string): Promise<void> {
  const season = await prisma.season.findUnique({
    where: { id: seasonId },
    include: { memberships: { include: { eventPlayer: true, crew: true } } },
  });
  if (!season || season.eventId !== eventId) return;

  const rank = await deriveSeasonRank(eventId, seasonId);
  const { startsAt, endsAt } = seasonCompetitiveWindow(season);
  const history = await prisma.gameHistory.findMany({ where: { eventId }, orderBy: { dateTime: "asc" } });
  const allGames = history.map(toLeaderboardGame).filter((g): g is LeaderboardGame => g !== null);

  const seasonMembers: SeasonMember[] = season.memberships.map((m) => ({
    membershipId: m.id,
    name: m.eventPlayer.name,
    crewId: m.crewId,
    crewName: m.crew?.name ?? null,
    withdrawnAt: m.withdrawnAt,
  }));
  const standings = calculateLeaderboard(allGames, seasonMembers, { startsAt, endsAt });

  const payload: SnapshotPayload = {
    players: (rank?.players ?? []).map((p) => ({ name: p.name, hidden: p.hidden, display: p.display, tier: p.tier, games: p.games })),
    edges: rank?.edges ?? [],
    crews: standings.crews,
    winner: standings.crews[0]?.name ?? null,
  };

  await prisma.seasonRankSnapshot.upsert({
    where: { seasonId },
    create: { seasonId, eventId, payload: JSON.stringify(payload) },
    update: { payload: JSON.stringify(payload) },
  });
}

/** Remove a snapshot (cancellation). */
export async function clearSeasonRankSnapshot(seasonId: string): Promise<void> {
  await prisma.seasonRankSnapshot.deleteMany({ where: { seasonId } });
}

/**
 * The viewer's CURRENT Rank Standing in the Season covering this Game —
 * available whether or not the Game has been scored, so the post-game card can
 * show the Rank while wrap-up is still pending instead of showing nothing.
 *
 * Eligibility matches the movement rule (the viewer must have been in this
 * Game's lineup and the Game must be non-friendly), plus two guards that keep
 * the card honest:
 *  - the Season must be `active`: outside an active Season this score cannot
 *    move Rank, so we must not tell the player it will;
 *  - the viewer must be a Season member: only members carry a Standing.
 */
export interface ViewerRankStanding {
  seasonId: string;
  seasonName: string;
  rank: number;
  tier: number;
  provisional: boolean;
  gamesThisSeason: number;
  edges: number[];
  crew: ViewerCrewStandingServer | null;
}

export async function getViewerRankStanding(
  eventId: string,
  game: { dateTime: Date; isFriendly: boolean; teamsSnapshot: string | null },
  playerName: string,
): Promise<ViewerRankStanding | null> {
  if (game.isFriendly) return null;

  const teams = parseTeamsSnapshot(game.teamsSnapshot);
  if (!teams || !teams.some((team) => team.players.includes(playerName))) return null;

  const season = await prisma.season.findFirst({
    where: {
      eventId,
      status: "active",
      registrationOpensAt: { lte: game.dateTime },
      registrationClosesAt: { gte: game.dateTime },
    },
    orderBy: { registrationOpensAt: "desc" },
    select: {
      id: true,
      name: true,
      registrationOpensAt: true,
      registrationClosesAt: true,
      completedAt: true,
      cancelledAt: true,
      memberships: { include: { eventPlayer: true, crew: true } },
    },
  });
  if (!season) return null;

  const membership = season.memberships.find((m) => m.eventPlayer.name === playerName);
  if (!membership) return null;

  const payload = await deriveSeasonRank(eventId, season.id);
  const me = payload?.players.find((p) => p.name === playerName);
  if (!payload || !me) return null;

  return {
    seasonId: season.id,
    seasonName: season.name,
    rank: me.display,
    tier: me.tier,
    provisional: me.provisional,
    gamesThisSeason: me.games,
    edges: payload.edges,
    crew: await viewerCrewStanding(eventId, season, membership.crewId ?? null, game.dateTime),
  };
}

/** The viewer's Crew placement inside a Season, plus what this Game paid it. */
export interface ViewerCrewStandingServer {
  crewId: string;
  name: string;
  place: number;
  placeCount: number;
  points: number;
  /** Points this Game paid the Crew. Null while this Game is not counted. */
  pointsDelta: number | null;
}

/**
 * Crew placement is a pure replay of the Season's qualifying Games, so the
 * payout of one Game is the difference between the table with it and the table
 * without it. Place rarely moves; points almost always do, which is why the
 * card reports points.
 */
async function viewerCrewStanding(
  eventId: string,
  season: {
    registrationOpensAt: Date;
    registrationClosesAt: Date;
    completedAt: Date | null;
    cancelledAt: Date | null;
    memberships: Array<{ id: string; eventPlayer: { name: string }; crewId: string | null; crew: { id: string; name: string } | null; withdrawnAt: Date | null }>;
  },
  crewId: string | null,
  gameDateTime: Date,
): Promise<ViewerCrewStandingServer | null> {
  if (!crewId) return null;

  const { startsAt, endsAt } = seasonCompetitiveWindow(season);
  const history = await prisma.gameHistory.findMany({ where: { eventId }, orderBy: { dateTime: "asc" } });
  const allGames = history.map(toLeaderboardGame).filter((g): g is LeaderboardGame => g !== null);
  const members: SeasonMember[] = season.memberships.map((m) => ({
    membershipId: m.id,
    name: m.eventPlayer.name,
    crewId: m.crewId,
    crewName: m.crew?.name ?? null,
    withdrawnAt: m.withdrawnAt,
  }));

  const crews = calculateLeaderboard(allGames, members, { startsAt, endsAt }).crews;
  const mine = crews.find((c) => c.crewId === crewId);
  if (!mine) return null;

  const counted = allGames.some(
    (g) => g.dateTime instanceof Date && g.dateTime.getTime() === gameDateTime.getTime() && g.scoreOne !== null,
  );
  let pointsDelta: number | null = null;
  if (counted) {
    const before = calculateLeaderboard(
      allGames.filter((g) => !(g.dateTime instanceof Date && g.dateTime.getTime() === gameDateTime.getTime())),
      members,
      { startsAt, endsAt },
    ).crews.find((c) => c.crewId === crewId);
    pointsDelta = Math.round((mine.points - (before?.points ?? 0)) * 100) / 100;
  }

  return {
    crewId,
    name: mine.name,
    place: mine.rank,
    placeCount: crews.length,
    points: Math.round(mine.points * 100) / 100,
    pointsDelta,
  };
}

/**
 * The viewer's Season Rank movement from one specific Game, for the post-game
 * reveal. Returns null unless the game actually counted toward the ladder and
 * the viewer played in it, so the UI never shows a fake "+0".
 */
export interface ViewerGameRank {
  seasonId: string;
  seasonName: string;
  counted: boolean;
  delta: number;
  before: number;
  after: number;
  tierBefore: number;
  tierAfter: number;
  provisional: boolean;
  gamesThisSeason: number;
  /** Tier band edges for this Event, so the client can draw progress-to-next. */
  edges: number[];
}

export async function getViewerGameRank(
  eventId: string,
  game: { dateTime: Date; status: string; isFriendly: boolean; scoreOne: number | null; scoreTwo: number | null; teamsSnapshot: string | null },
  playerName: string,
): Promise<ViewerGameRank | null> {
  if (game.status !== "played" || game.isFriendly) return null;
  if (game.scoreOne === null || game.scoreTwo === null) return null;

  const teams = parseTeamsSnapshot(game.teamsSnapshot);
  if (!teams) return null;
  const played = teams.some((team) => team.players.includes(playerName));
  if (!played) return null;

  // The Season whose period contains this Game (the ladder's window).
  const season = await prisma.season.findFirst({
    where: {
      eventId,
      status: { not: "cancelled" },
      registrationOpensAt: { lte: game.dateTime },
      registrationClosesAt: { gte: game.dateTime },
    },
    orderBy: { registrationOpensAt: "desc" },
    select: { id: true, name: true },
  });
  if (!season) return null;

  const payload = await deriveSeasonRank(eventId, season.id);
  if (!payload) return null;
  const viewer = payload.players.find((p) => p.name === playerName);
  if (!viewer || viewer.deltas.length === 0) return null;

  // `deltas` is oldest-first; this Game is the most recent counted one, so its
  // delta is the last entry.
  const delta = viewer.deltas[viewer.deltas.length - 1];
  const before = Math.max(0, Math.round(viewer.hidden - delta));
  return {
    seasonId: season.id,
    seasonName: season.name,
    counted: true,
    delta,
    before,
    after: viewer.display,
    tierBefore: tierOf(before, payload.edges),
    tierAfter: viewer.tier,
    provisional: viewer.provisional,
    gamesThisSeason: viewer.games,
    edges: payload.edges,
  };
}
