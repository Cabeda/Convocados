/**
 * Season Rank server logic (ADR 0031, rewritten by ADR 0058).
 *
 * Rank Points are the Season's points: the player table of `calculateLeaderboard`
 * is the single source of truth, so the Rank and the Season table can never
 * disagree. The ACTIVE Season's Rank is derived on read; only the completion
 * snapshot persists. Skill Rating plays no part.
 */
import { prisma } from "./db.server";
import {
  calculateLeaderboard,
  type LeaderboardGame,
  type LeaderboardResult,
  type PlayerStanding,
  type SeasonMember,
  type TieBreakKey,
} from "./leaderboard";
import { seasonCompetitiveWindow, seasonCoveringDayWhere, seasonWindowByDay } from "./seasonSetup.server";
import { loadReplayGames, loadReplayLineup } from "./gameRoster.server";
import { parseRecurrenceRule } from "./recurrence";
import {
  expectedSeasonGames,
  maxSeasonPoints,
  scaledTierEdges,
  tierOf,
  tierProgress,
  TIER_NAMES,
} from "./seasonRank";
import { viewerNameOnRoster } from "./viewerIdentity.server";

/**
 * Written into every snapshot frozen under the Season-points rule. Bumped when
 * the table's population changed (everyone who played, not only members), so a
 * completed Season re-freezes on its next read instead of serving the old rows.
 */
export const SNAPSHOT_RULE_VERSION = "rp-v3";

export interface SeasonRankPlayer {
  name: string;
  /** RP. Equal to `display`; kept for old Android builds. */
  hidden: number;
  /** RP. */
  display: number;
  tier: number;
  tierName: string;
  games: number;
  /** Always false: RP is exact from the first game. Kept for old clients. */
  provisional: false;
  /** Always true. Kept for old clients. */
  seeded: true;
  /** The shared Place (1, 2, 2, 4). */
  place: number;
  /** First criterion separating this row from the one below; null for the last row or a row level with it. */
  decidedBy: TieBreakKey | null;
}

export interface SeasonRankPayload {
  seasonId: string;
  /** In official order: Place ascending, then name. */
  players: SeasonRankPlayer[];
  /** Tier cut-offs scaled to the Season (six values, first 0). */
  edges: number[];
  /** Games the Season is expected to hold. */
  expectedGames: number;
  /** The most RP the Season can award: 3 x expectedGames. */
  maxPoints: number;
  /** Retired: always 0. Kept for old clients. */
  anchor: 0;
  gamesCount: number;
  enabled: boolean;
  /** Set by the HTTP route, never by the derivation. */
  youName?: string | null;
}

interface SnapshotPlayer {
  name: string;
  hidden: number;
  display: number;
  tier: number;
  games: number;
  place?: number;
  decidedBy?: TieBreakKey | null;
}

interface SnapshotPayload {
  /** Absent on snapshots frozen under the old Elo rule. */
  ruleVersion?: string;
  expectedGames?: number;
  gamesCount?: number;
  players: SnapshotPlayer[];
  /** Tier edges at completion. Absent on snapshots frozen before edges became per-Season. */
  edges?: number[];
  crews: unknown[];
  winner: string | null;
}

type SeasonWindowInput = { registrationOpensAt: Date; registrationClosesAt: Date };

/**
 * Games a Season is expected to hold, from the Event's recurrence rule over the
 * Season's day-granular window (floor 4, 8 without a rule).
 */
export async function computeSeasonExpectedGames(eventId: string, season: SeasonWindowInput): Promise<number> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { isRecurring: true, recurrenceRule: true },
  });
  const { startsAt, endsAt } = seasonWindowByDay(season);
  return expectedSeasonGames({
    rule: parseRecurrenceRule(event?.isRecurring ? event.recurrenceRule : null),
    windowStart: startsAt,
    windowEnd: endsAt,
  });
}

/**
 * The Season's expected games: the stored value, or — for a Season that has
 * none yet — computed now and stored in the background. A read never waits for,
 * or fails on, the write.
 */
async function resolveExpectedGames(
  eventId: string,
  season: SeasonWindowInput & { id: string; expectedGames: number | null },
): Promise<number> {
  if (season.expectedGames !== null) return season.expectedGames;
  const expectedGames = await computeSeasonExpectedGames(eventId, season);
  void prisma.season
    .updateMany({ where: { id: season.id, expectedGames: null }, data: { expectedGames } })
    .catch(() => undefined);
  return expectedGames;
}

type SeasonRow = NonNullable<Awaited<ReturnType<typeof loadSeason>>>;

function loadSeason(seasonId: string) {
  return prisma.season.findUnique({
    where: { id: seasonId },
    include: { memberships: { include: { eventPlayer: true, crew: true } } },
  });
}

function toSeasonMembers(season: SeasonRow): SeasonMember[] {
  return season.memberships.map((m) => ({
    membershipId: m.id,
    name: m.eventPlayer.name,
    crewId: m.crewId,
    crewName: m.crew?.name ?? null,
    withdrawnAt: m.withdrawnAt,
  }));
}

/** Everything a Season's table is built from, so the Rank, the stakes and the viewer cards share one replay. */
export interface SeasonTable {
  season: SeasonRow;
  expectedGames: number;
  maxPoints: number;
  edges: number[];
  window: { startsAt: Date; endsAt: Date };
  allGames: LeaderboardGame[];
  members: SeasonMember[];
  standings: LeaderboardResult;
  enabled: boolean;
}

/** Replay one Season's player table. Pure given the DB inputs. */
export async function computeSeasonTable(eventId: string, seasonId: string): Promise<SeasonTable | null> {
  const season = await loadSeason(seasonId);
  if (!season || season.eventId !== eventId) return null;

  const [event, history, expectedGames] = await Promise.all([
    prisma.event.findUnique({ where: { id: eventId }, select: { rankEnabled: true } }),
    prisma.gameHistory.findMany({ where: { eventId }, orderBy: { dateTime: "asc" } }),
    resolveExpectedGames(eventId, season),
  ]);

  const window = seasonCompetitiveWindow(season);
  const allGames = await loadReplayGames(eventId, history);
  const members = toSeasonMembers(season);
  return {
    season,
    expectedGames,
    maxPoints: maxSeasonPoints(expectedGames),
    edges: scaledTierEdges(expectedGames),
    window,
    allGames,
    members,
    standings: calculateLeaderboard(allGames, members, { ...window, ruleVersion: season.ruleVersion }),
    enabled: event?.rankEnabled ?? true,
  };
}

function toPlayer(row: PlayerStanding, edges: number[]): SeasonRankPlayer {
  const tier = tierOf(row.points, edges);
  return {
    name: row.name,
    hidden: row.points,
    display: row.points,
    tier,
    tierName: TIER_NAMES[tier],
    games: row.played,
    provisional: false,
    seeded: true,
    place: row.rank,
    decidedBy: row.decidedBy,
  };
}

/** Derive one Season's Rank live. */
export async function deriveSeasonRank(eventId: string, seasonId: string): Promise<SeasonRankPayload | null> {
  const table = await computeSeasonTable(eventId, seasonId);
  if (!table) return null;
  return {
    seasonId,
    players: table.standings.players.map((row) => toPlayer(row, table.edges)),
    edges: table.edges,
    expectedGames: table.expectedGames,
    maxPoints: table.maxPoints,
    anchor: 0,
    gamesCount: table.standings.gamesCount,
    enabled: table.enabled,
  };
}

function parseSnapshot(payload: string): SnapshotPayload | null {
  try {
    const parsed = JSON.parse(payload) as SnapshotPayload;
    return Array.isArray(parsed.players) ? parsed : null;
  } catch {
    return null;
  }
}

function payloadFromSnapshot(seasonId: string, snapshot: SnapshotPayload): SeasonRankPayload {
  const edges = snapshot.edges ?? [];
  const expectedGames = snapshot.expectedGames ?? 0;
  return {
    seasonId,
    players: snapshot.players.map((p, index) => ({
      name: p.name,
      hidden: p.display,
      display: p.display,
      tier: p.tier,
      tierName: TIER_NAMES[p.tier],
      games: p.games,
      provisional: false,
      seeded: true,
      place: p.place ?? index + 1,
      decidedBy: p.decidedBy ?? null,
    })),
    edges,
    expectedGames,
    maxPoints: maxSeasonPoints(expectedGames),
    anchor: 0,
    gamesCount: snapshot.gamesCount ?? 0,
    enabled: true,
  };
}

/**
 * Re-freeze a completed Season whose snapshot is missing, or was frozen under
 * the old Elo rule. A legacy snapshot's Crew standings and winner are copied
 * across untouched: the result of the Season does not change.
 */
async function freezeSnapshot(
  eventId: string,
  seasonId: string,
  legacy?: SnapshotPayload,
): Promise<SnapshotPayload | null> {
  const season = await prisma.season.findUnique({ where: { id: seasonId }, select: { status: true } });
  if (season?.status !== "completed") return null;
  await snapshotSeasonRank(eventId, seasonId, legacy ? { crews: legacy.crews, winner: legacy.winner } : undefined);
  const snap = await prisma.seasonRankSnapshot.findUnique({ where: { seasonId }, select: { payload: true } });
  return snap ? parseSnapshot(snap.payload) : null;
}

/** Snapshot if frozen (re-freezing a completed Season that lost it or froze it under the old rule), otherwise derive live. */
export async function getSeasonRankPayload(eventId: string, seasonId: string): Promise<SeasonRankPayload | null> {
  const stored = await prisma.seasonRankSnapshot.findUnique({ where: { seasonId }, select: { payload: true } });
  let snapshot = stored ? parseSnapshot(stored.payload) : null;
  if (!stored || (snapshot && snapshot.ruleVersion !== SNAPSHOT_RULE_VERSION)) {
    snapshot = (await freezeSnapshot(eventId, seasonId, snapshot ?? undefined)) ?? snapshot;
  }
  if (snapshot?.ruleVersion === SNAPSHOT_RULE_VERSION) return payloadFromSnapshot(seasonId, snapshot);
  return deriveSeasonRank(eventId, seasonId);
}

/**
 * Freeze a completion snapshot (Season Rank + Crew standings + winner).
 * Idempotent: replaces any existing snapshot (reopen/re-finalise). A re-freeze
 * of a legacy snapshot passes its `keep` Crews and winner to preserve them.
 */
export async function snapshotSeasonRank(
  eventId: string,
  seasonId: string,
  keep?: { crews: unknown[]; winner: string | null },
): Promise<void> {
  const table = await computeSeasonTable(eventId, seasonId);
  if (!table) return;

  const payload: SnapshotPayload = {
    ruleVersion: SNAPSHOT_RULE_VERSION,
    expectedGames: table.expectedGames,
    gamesCount: table.standings.gamesCount,
    players: table.standings.players.map((row) => {
      const p = toPlayer(row, table.edges);
      return { name: p.name, hidden: p.hidden, display: p.display, tier: p.tier, games: p.games, place: p.place, decidedBy: p.decidedBy };
    }),
    edges: table.edges,
    crews: keep?.crews ?? table.standings.crews,
    winner: keep ? (keep.winner ?? null) : (table.standings.crews[0]?.name ?? null),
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
 *  - the viewer must be in the table: everyone who played a qualifying game
 *    carries a Standing, member or not (a non-member simply has no Crew).
 */
export interface ViewerRankStanding {
  seasonId: string;
  seasonName: string;
  /** The viewer's RP. */
  rank: number;
  /** The viewer's shared Place in the Season table. */
  place: number;
  tier: number;
  /** Always false: RP is exact from the first game. Kept for old clients. */
  provisional: false;
  gamesThisSeason: number;
  edges: number[];
  crew: ViewerCrewStandingServer | null;
}

export async function getViewerRankStanding(
  eventId: string,
  game: { id?: string | null; dateTime: Date; isFriendly: boolean },
  playerName: string,
): Promise<ViewerRankStanding | null> {
  if (game.isFriendly) return null;

  const teams = await loadReplayLineup(eventId, { id: game.id ?? null, dateTime: game.dateTime });
  if (!teams || !teams.some((team) => team.players.includes(playerName))) return null;

  const found = await prisma.season.findFirst({
    where: seasonCoveringDayWhere(eventId, game.dateTime, "active"),
    orderBy: { registrationOpensAt: "desc" },
    select: { id: true },
  });
  if (!found) return null;

  const table = await computeSeasonTable(eventId, found.id);
  if (!table) return null;
  const { season } = table;

  const membership = season.memberships.find((m) => m.eventPlayer.name === playerName);
  const me = table.standings.players.find((p) => p.name === playerName);
  if (!me) return null;

  return {
    seasonId: season.id,
    seasonName: season.name,
    rank: me.points,
    place: me.rank,
    tier: tierOf(me.points, table.edges),
    provisional: false,
    gamesThisSeason: me.played,
    edges: table.edges,
    crew: viewerCrewStanding(table, membership?.crewId ?? null, game.dateTime),
  };
}

/**
 * The viewer's stake for the Home card (#2382): their current RP and Tier in
 * the active Season covering `at` (the next Game's day), how far they are from
 * the next Tier, and their Crew's Place — so opening Home already feels like
 * a competition instead of only a countdown. Read-only and optional: null
 * whenever there is nothing honest to show (no active Season covering that
 * day, Rank disabled, or the viewer is not in the table), so callers hide the
 * card rather than guess. The viewer is resolved from their linked roster
 * rows on this Event, never from a client-supplied name.
 */
export interface HomeStake {
  eventId: string;
  seasonId: string;
  seasonName: string;
  /** The viewer's RP in this Season. */
  rp: number;
  tierName: string;
  /** Null at the top Tier. */
  nextTierName: string | null;
  /** RP left to the next Tier; null at the top Tier. */
  toNextRp: number | null;
  /** The viewer's Crew Place; null with no Crew, or a Crew with no represented round yet. */
  crew: { name: string; place: number; placeCount: number } | null;
}

export async function getHomeStake(
  eventId: string,
  at: Date,
  user: { id: string; name?: string | null },
): Promise<HomeStake | null> {
  const found = await prisma.season.findFirst({
    where: seasonCoveringDayWhere(eventId, at, "active"),
    orderBy: { registrationOpensAt: "desc" },
    select: { id: true },
  });
  if (!found) return null;

  const table = await computeSeasonTable(eventId, found.id);
  if (!table || !table.enabled) return null;
  const { season } = table;

  const viewerName = await viewerNameOnRoster(
    eventId,
    user,
    table.standings.players.map((p) => p.name),
  );
  if (!viewerName) return null;

  const me = table.standings.players.find((p) => p.name === viewerName);
  if (!me) return null;

  const tier = tierOf(me.points, table.edges);
  const progress = tierProgress(me.points, tier, table.edges);
  const membership = season.memberships.find((m) => m.eventPlayer.name === viewerName);
  const crewStanding = membership?.crewId
    ? table.standings.crews.find((c) => c.crewId === membership.crewId) ?? null
    : null;

  return {
    eventId,
    seasonId: season.id,
    seasonName: season.name,
    rp: me.points,
    tierName: TIER_NAMES[tier],
    nextTierName: progress.nextTier !== null ? (TIER_NAMES[progress.nextTier] ?? null) : null,
    toNextRp: progress.toNext,
    crew: crewStanding
      ? { name: crewStanding.name, place: crewStanding.rank, placeCount: table.standings.crews.length }
      : null,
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
function viewerCrewStanding(
  table: Pick<SeasonTable, "allGames" | "members" | "window" | "standings" | "season">,
  crewId: string | null,
  gameDateTime: Date,
): ViewerCrewStandingServer | null {
  if (!crewId) return null;

  const { allGames, members, window, season } = table;
  const crews = table.standings.crews;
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
      { ...window, ruleVersion: season.ruleVersion },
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
 * the viewer played in it, so the UI never shows a fake "+0". A loss is a real
 * result that paid 0 RP: `delta` is exactly 3, 1 or 0.
 */
export interface ViewerGameRank {
  seasonId: string;
  seasonName: string;
  counted: boolean;
  /** RP this game paid: 3 (win), 1 (draw) or 0 (loss). */
  delta: number;
  /** RP without this game. */
  before: number;
  /** RP with this game. */
  after: number;
  tierBefore: number;
  tierAfter: number;
  /** Always false: RP is exact from the first game. Kept for old clients. */
  provisional: false;
  gamesThisSeason: number;
  /** The Season's Tier cut-offs, so the client can draw progress-to-next. */
  edges: number[];
  /** The viewer's shared Place in the Season table with this game. */
  place: number;
  /** The viewer's Place without this game; null when the viewer is not in that table. */
  placeBefore: number | null;
}

export async function getViewerGameRank(
  eventId: string,
  game: { id?: string | null; dateTime: Date; status: string; isFriendly: boolean; scoreOne: number | null; scoreTwo: number | null },
  playerName: string,
): Promise<ViewerGameRank | null> {
  if (game.status !== "played" || game.isFriendly) return null;
  if (game.scoreOne === null || game.scoreTwo === null) return null;

  const teams = await loadReplayLineup(eventId, { id: game.id ?? null, dateTime: game.dateTime });
  if (!teams) return null;
  const played = teams.some((team) => team.players.includes(playerName));
  if (!played) return null;

  // The Season whose day-granular period contains this Game (the ladder's window).
  const found = await prisma.season.findFirst({
    where: seasonCoveringDayWhere(eventId, game.dateTime, { not: "cancelled" }),
    orderBy: { registrationOpensAt: "desc" },
    select: { id: true },
  });
  if (!found) return null;

  const table = await computeSeasonTable(eventId, found.id);
  if (!table) return null;
  const viewer = table.standings.players.find((p) => p.name === playerName);
  const at = game.dateTime.getTime();
  const result = viewer ? [...viewer.games].reverse().find((g) => new Date(g.dateTime).getTime() === at) : undefined;
  if (!viewer || !result) return null;

  const before = viewer.points - result.rp;
  const withoutGame = calculateLeaderboard(
    table.allGames.filter((g) => g.id !== result.gameId),
    table.members,
    { ...table.window, ruleVersion: table.season.ruleVersion },
  );
  return {
    seasonId: table.season.id,
    seasonName: table.season.name,
    counted: true,
    delta: result.rp,
    before,
    after: viewer.points,
    tierBefore: tierOf(before, table.edges),
    tierAfter: tierOf(viewer.points, table.edges),
    provisional: false,
    gamesThisSeason: viewer.played,
    edges: table.edges,
    place: viewer.rank,
    placeBefore: withoutGame.players.find((p) => p.name === playerName)?.rank ?? null,
  };
}
