/**
 * Shared accessor for *Discoverable Events that are still joinable*.
 *
 * A Discoverable Event (isPublic = true, see CONTEXT.md) belongs in a "games to
 * join" surface while it still has a joinable occurrence: upcoming, in progress,
 * or recurring with a next occurrence still to come. Both the public listing
 * (`GET /api/events/public`) and the signed-in Home discover strip
 * (`GET /api/me/home`) must agree on that filter, so it lives here instead of
 * being re-derived per route. See [isDiscoverableAt] for the exact test.
 */
import type { Event as PrismaEvent, Prisma } from "@prisma/client";
import { prisma } from "./db.server";
import { filterCancelledCurrentGames } from "./currentGame.server";
import { getRosterCapacities, type RosterCapacity } from "./roster.server";

/**
 * A discovery-listed Event.
 *
 * Capacity must come from the roster seam (`getRosterCapacities`, ADR 0016), not
 * `Event._count.players`: legacy Player rows accumulate across recurring
 * occurrences and invite ghosts are GameParticipants, so both the participant
 * and the no-current-game branch answer the way every other roster surface does.
 */
export type DiscoverableEventRow = PrismaEvent;

export interface DiscoverableEventSummary {
  id: string;
  url: string;
  title: string;
  location: string;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  sport: string;
  dateTime: string;
  timezone: string;
  maxPlayers: number;
  playerCount: number;
  spotsLeft: number;
  isRecurring: boolean;
  recurrenceRule: string | null;
  ownerId: string | null;
}

/**
 * Prisma where-clause for Events that are public, not archived and still
 * joinable at [now]. Exact — no post-query filtering is required, so it is safe
 * on paginated read paths.
 *
 * Joinable means:
 *   - the current occurrence has not started yet (`dateTime >= now`), or
 *   - the Event recurs and its current occurrence is still running or its next
 *     one is armed (`nextResetAt > now`). `nextResetAt` is the current
 *     occurrence's end, advanced by the lazy reset, so this covers a game in
 *     progress.
 *
 * A recurring Event whose occurrence has fully ended is *not* joinable until its
 * lazy reset rolls `dateTime` forward — deliberately: rolling recurrence from a
 * discovery read would mutate state and could double-fire reminders. One-off
 * Events whose time has passed are never joinable.
 */
export function discoverableUpcomingWhere(
  now: Date = new Date(),
  excludeEventIds: string[] = [],
): Prisma.EventWhereInput {
  return {
    isPublic: true,
    archivedAt: null,
    OR: [
      { dateTime: { gte: now } },
      { isRecurring: true, recurrenceRule: { not: null }, nextResetAt: { gt: now } },
    ],
    ...(excludeEventIds.length > 0 ? { id: { notIn: excludeEventIds } } : {}),
  };
}

function toSummary(e: DiscoverableEventRow, capacity: RosterCapacity): DiscoverableEventSummary {
  return {
    id: e.id,
    url: `/events/${e.id}`,
    title: e.title,
    location: e.location,
    city: e.city,
    latitude: e.latitude,
    longitude: e.longitude,
    sport: e.sport,
    dateTime: e.dateTime.toISOString(),
    timezone: e.timezone,
    maxPlayers: e.maxPlayers,
    playerCount: capacity.totalCount,
    spotsLeft: capacity.spotsLeft,
    isRecurring: e.isRecurring,
    recurrenceRule: e.recurrenceRule,
    ownerId: e.ownerId,
  };
}

/** Serialise a page of Event rows for a discover surface, one Roster query. */
export async function mapDiscoverableEvents(
  events: readonly DiscoverableEventRow[],
): Promise<DiscoverableEventSummary[]> {
  const capacities = await getRosterCapacities(events);
  return events.map((e) => toSummary(e, capacities.get(e.id)!));
}

/**
 * Fetch upcoming Discoverable Events, optionally excluding a set of Event ids
 * and capped at `take`.
 *
 * Ordering is *time-first* by default (soonest kickoff). When the caller knows
 * the user's `origin` (inferred home region) and/or `preferredSports`, the
 * result is re-ranked so the strip feels local and relevant:
 *   - distance to `origin` ascending, with a bonus that makes a preferred-sport
 *     Event rank as if it were `SPORT_MATCH_BONUS_KM` closer;
 *   - without an origin, preferred-sport Events first, then soonest.
 *
 * The pool is capped before ranking (there is no geo index in SQLite); a user
 * with more than `RANK_POOL` future public Events may not see the absolute
 * nearest, which is fine for a 3-item glimpse.
 */
const RANK_POOL = 100;
const SPORT_MATCH_BONUS_KM = 25;

/** Great-circle distance between two coordinates, in kilometres. */
export function haversineKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function rankDiscover(
  events: DiscoverableEventSummary[],
  origin: { lat: number; lng: number } | undefined,
  preferredSports: string[],
): DiscoverableEventSummary[] {
  const sports = new Set(preferredSports);
  const kickoff = (e: DiscoverableEventSummary) => new Date(e.dateTime).getTime();

  const scored = events.map((e) => {
    const distanceKm =
      origin && e.latitude !== null && e.longitude !== null
        ? haversineKm(origin, { lat: e.latitude, lng: e.longitude })
        : null;
    const matchesSport = sports.size === 0 || sports.has(e.sport);
    return { e, distanceKm, matchesSport };
  });

  scored.sort((a, b) => {
    if (origin) {
      const scoreA = (a.distanceKm ?? Infinity) - (a.matchesSport ? SPORT_MATCH_BONUS_KM : 0);
      const scoreB = (b.distanceKm ?? Infinity) - (b.matchesSport ? SPORT_MATCH_BONUS_KM : 0);
      if (scoreA !== scoreB) return scoreA - scoreB;
    } else if (a.matchesSport !== b.matchesSport) {
      return a.matchesSport ? -1 : 1;
    }
    return kickoff(a.e) - kickoff(b.e);
  });

  return scored.map((s) => s.e);
}

export async function findDiscoverableUpcomingEvents(opts: {
  take?: number;
  excludeEventIds?: string[];
  now?: Date;
  origin?: { lat: number; lng: number };
  preferredSports?: string[];
} = {}): Promise<DiscoverableEventSummary[]> {
  const { take = 3, excludeEventIds = [], now = new Date(), origin, preferredSports = [] } = opts;
  // Discover only shows Events the user can still join (ADR 0041): a full Event
  // has no spots remaining. "Fewer active players than maxPlayers" cannot be
  // expressed as a relation filter, so the joinable check runs here on the
  // roster seam's answer. The public listing (`/api/events/public`) deliberately
  // keeps full Events visible, so this rule does not live in
  // `discoverableUpcomingWhere`.
  const events = await prisma.event.findMany({
    where: discoverableUpcomingWhere(now, excludeEventIds),
    orderBy: { dateTime: "asc" },
    take: Math.max(take, RANK_POOL),
  });
  const notCancelled = await filterCancelledCurrentGames(events);
  const capacities = await getRosterCapacities(notCancelled);
  const joinable = notCancelled.map((e) => {
    const capacity = capacities.get(e.id)!;
    return capacity.spotsLeft > 0 ? toSummary(e, capacity) : null;
  });
  return rankDiscover(
    joinable.filter((e): e is DiscoverableEventSummary => e !== null),
    origin,
    preferredSports,
  ).slice(0, take);
}
