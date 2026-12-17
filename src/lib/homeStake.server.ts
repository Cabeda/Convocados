/**
 * Home stake card (Issue #2382): the viewer's live Season standing for the
 * Event of the next game. It reuses the one Season-table replay the Rank and
 * the Crew standings use, so the card can never disagree with them.
 *
 * A missing, inactive, rank-disabled or failed-to-replay Season simply yields
 * no stake — Home must never fail because a Season table could not load.
 */
import { prisma } from "./db.server";
import { activeSeasonWhere } from "./stakesPreview.server";
import { computeSeasonTable } from "./seasonRank.server";
import { tierOf, tierProgress, TIER_NAMES } from "./seasonRank";

export interface HomeStake {
  eventId: string;
  eventTitle: string;
  /** Rank Points from the shared Season table. */
  rp: number;
  tierName: string | null;
  nextTierName: string | null;
  /** RP left to the next Tier; null at the top Tier. */
  toNextRp: number | null;
  /** 0–100 through the current Tier band. */
  pct: number;
  /** Shared Place of the viewer's Crew; null when uncrewed. */
  crewPlace: number | null;
}

/** Minimal projection of one Season table, so the derivation is unit-testable. */
export interface HomeStakeTable {
  players: ReadonlyArray<{ name: string; points: number }>;
  edges: number[];
  crews: ReadonlyArray<{ crewId: string; rank: number }>;
  members: ReadonlyArray<{ name: string; crewId: string | null }>;
}

const normalize = (name: string) => name.trim().toLowerCase();

export function deriveHomeStake(
  meta: { eventId: string; eventTitle: string },
  viewerNames: ReadonlySet<string>,
  table: HomeStakeTable,
): HomeStake | null {
  const me = table.players.find((p) => viewerNames.has(normalize(p.name)));
  if (!me) return null;
  const tier = tierOf(me.points, table.edges);
  const progress = tierProgress(me.points, tier, table.edges);
  const membership = table.members.find((m) => m.crewId && viewerNames.has(normalize(m.name)));
  const crew = membership?.crewId
    ? table.crews.find((c) => c.crewId === membership.crewId)
    : undefined;
  return {
    ...meta,
    rp: me.points,
    tierName: TIER_NAMES[tier] ?? null,
    nextTierName: progress.nextTier !== null ? TIER_NAMES[progress.nextTier] ?? null : null,
    toNextRp: progress.toNext,
    pct: progress.pct,
    crewPlace: crew?.rank ?? null,
  };
}

/**
 * The first Up-next game whose Event has an active Season with a standing for
 * the viewer. The caller passes games in display order, so an Event with no
 * stake falls through to the next game instead of hiding the card entirely.
 */
export async function getHomeStake(
  userId: string,
  games: ReadonlyArray<{ eventId: string; eventTitle: string; dateTime: Date }>,
): Promise<HomeStake | null> {
  if (games.length === 0) return null;
  try {
    const [players, eventPlayers] = await Promise.all([
      prisma.player.findMany({ where: { userId }, select: { eventId: true, name: true } }),
      prisma.eventPlayer.findMany({ where: { userId }, select: { eventId: true, name: true } }),
    ]);
    const namesByEvent = new Map<string, Set<string>>();
    const add = (eventId: string, name: string) => {
      const names = namesByEvent.get(eventId) ?? new Set<string>();
      names.add(normalize(name));
      namesByEvent.set(eventId, names);
    };
    for (const p of players) add(p.eventId, p.name);
    for (const p of eventPlayers) add(p.eventId, p.name);

    for (const game of games) {
      const viewerNames = namesByEvent.get(game.eventId);
      if (!viewerNames || viewerNames.size === 0) continue;
      const found = await prisma.season.findFirst({
        where: activeSeasonWhere(game.eventId, game.dateTime),
        orderBy: { registrationOpensAt: "desc" },
        select: { id: true },
      });
      if (!found) continue;
      const table = await computeSeasonTable(game.eventId, found.id);
      if (!table || !table.enabled) continue;
      const stake = deriveHomeStake(
        { eventId: game.eventId, eventTitle: game.eventTitle },
        viewerNames,
        {
          players: table.standings.players.map((p) => ({ name: p.name, points: p.points })),
          edges: table.edges,
          crews: table.standings.crews.map((c) => ({ crewId: c.crewId, rank: c.rank })),
          members: table.members.map((m) => ({ name: m.name, crewId: m.crewId })),
        },
      );
      if (stake) return stake;
    }
    return null;
  } catch {
    return null;
  }
}
