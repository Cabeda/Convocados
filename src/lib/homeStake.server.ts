/**
 * The Home stake card: the viewer's competitive standing in the Season that
 * covers their next game. It reuses the Season-table replay (`computeSeasonTable`)
 * that the Rank page, Stakes Preview and post-game reveal use, so the numbers
 * on Home can never disagree with the Season table (ADR 0058/0060).
 */
import { prisma } from "./db.server";
import { computeSeasonTable, type SeasonTable } from "./seasonRank.server";
import { seasonCoveringDayWhere } from "./seasonSetup.server";
import { TIER_NAMES, tierOf, tierProgress } from "./seasonRank";

export interface HomeStakeCrew {
  name: string;
  /** Shared place of this Crew in the Season table. */
  place: number;
  placeCount: number;
}

export interface HomeStake {
  eventId: string;
  eventTitle: string;
  seasonId: string;
  seasonName: string;
  /** The viewer's Rank Points in the Season. */
  rp: number;
  tier: number;
  tierName: string;
  /** The viewer's shared Place in the Season table. */
  place: number;
  /** Null when the viewer has no Crew in this Season. */
  crew: HomeStakeCrew | null;
  /** RP needed for the next Tier; null at the top Tier. */
  rpToNext: number | null;
  nextTierName: string | null;
}

type TableInput = Pick<SeasonTable, "standings" | "edges" | "members" | "enabled">;

/** Pure derivation from one replayed table — null when there is nothing honest to show. */
export function homeStakeFromTable(
  eventId: string,
  eventTitle: string,
  viewerName: string,
  season: { id: string; name: string },
  table: TableInput,
): HomeStake | null {
  if (!table.enabled) return null;
  const me = table.standings.players.find((p) => p.name === viewerName);
  if (!me) return null;

  const tier = tierOf(me.points, table.edges);
  const progress = tierProgress(me.points, tier, table.edges);
  const membership = table.members.find((m) => m.eventPlayer.name === viewerName && m.crewId);
  const crewStanding = membership?.crewId
    ? table.standings.crews.find((c) => c.crewId === membership.crewId)
    : undefined;

  return {
    eventId,
    eventTitle,
    seasonId: season.id,
    seasonName: season.name,
    rp: me.points,
    tier,
    tierName: TIER_NAMES[tier],
    place: me.rank,
    crew: crewStanding
      ? { name: crewStanding.name, place: crewStanding.rank, placeCount: table.standings.crews.length }
      : null,
    rpToNext: progress.toNext,
    nextTierName: progress.nextTier === null ? null : TIER_NAMES[progress.nextTier],
  };
}

/**
 * First Up-next game with an active Season the viewer has a standing in. The
 * games arrive already ordered, so a game outside a Season falls through to the
 * next one; `null` (card hidden) when none qualifies.
 */
export async function getHomeStake(
  userId: string,
  games: ReadonlyArray<{ id: string; title: string; dateTime: string }>,
): Promise<HomeStake | null> {
  for (const game of games) {
    const me = await prisma.eventPlayer.findFirst({
      where: { eventId: game.id, userId },
      select: { name: true },
    });
    if (!me) continue;

    const season = await prisma.season.findFirst({
      where: seasonCoveringDayWhere(game.id, new Date(game.dateTime), "active"),
      orderBy: { registrationOpensAt: "desc" },
      select: { id: true, name: true },
    });
    if (!season) continue;

    const table = await computeSeasonTable(game.id, season.id);
    if (!table) continue;

    const stake = homeStakeFromTable(game.id, game.title, me.name, season, table);
    if (stake) return stake;
  }
  return null;
}
