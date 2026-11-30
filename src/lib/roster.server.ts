/**
 * Shared "active roster for the current game" accessor.
 *
 * ADR 0016: the current game's GameParticipant rows are the authoritative
 * roster. Legacy Player rows accumulate across recurring occurrences and would
 * inflate any active/bench/spotsLeft computation, so every path that answers
 * "how many players / who is on the bench / how many spots are left" must go
 * through this single helper instead of re-deriving GameParticipant vs Player
 * logic locally. The join path (players.ts) and the leave path (leave.server.ts)
 * used to compute this independently — the duplication was how #722 (player_left
 * always reporting spotsLeft: 0 on recurring events) slipped through.
 *
 * The active/bench split and the capacity arithmetic are not defined here — they
 * live in `rosterCapacity.splitRoster`, which both query entry points below call, so
 * the single-event form (`getRosterCapacity`), the batched form
 * (`getRosterCapacities`) and the in-memory form (`splitRoster`, for surfaces that
 * already hold the roster as an array) cannot disagree.
 */
import { prisma } from "./db.server";
import { activeParticipantsInGamesWhere } from "./activeParticipants.server";
import { splitRoster, type RosterSplit } from "./rosterCapacity";

export interface RosterMember {
  name: string;
  userId: string | null;
}

/** Active/bench membership and remaining capacity for an Event's current Game. */
export type RosterCapacity = RosterSplit<RosterMember>;

/** The Event fields the batched lookup needs; an Event row satisfies it as-is. */
export interface RosterSubject {
  id: string;
  maxPlayers: number;
  currentGameId: string | null;
}

/**
 * Capacity for many Events in one query per Roster storage, keyed by Event id.
 *
 * This is the only place the Roster is filtered, and `getRosterCapacity` delegates
 * here, so a list surface and a single-event surface cannot disagree. Use it for
 * list surfaces: querying per row turns one page load into O(N) round trips.
 */
export async function getRosterCapacities(
  subjects: readonly RosterSubject[],
): Promise<Map<string, RosterCapacity>> {
  const gameIds = [...new Set(subjects.flatMap((s) => (s.currentGameId ? [s.currentGameId] : [])))];
  const legacyEventIds = subjects.filter((s) => !s.currentGameId).map((s) => s.id);

  // Archived rows out, invite ghosts (`status === "pending"`, ADR 0025) out, and
  // legacy Player rows read only when there is no current Game to scope to.
  const [participants, players] = await Promise.all([
    gameIds.length === 0
      ? []
      : prisma.gameParticipant.findMany({
          where: activeParticipantsInGamesWhere(gameIds),
          include: { eventPlayer: { select: { name: true, userId: true } } },
          orderBy: { order: "asc" },
        }),
    legacyEventIds.length === 0
      ? []
      : prisma.player.findMany({
          where: { eventId: { in: legacyEventIds }, archivedAt: null },
          orderBy: { order: "asc" },
          select: { eventId: true, name: true, userId: true },
        }),
  ]);

  // Batching keeps Roster order: `orderBy` is per group as well as globally.
  const byGame = new Map<string, RosterMember[]>();
  const byEvent = new Map<string, RosterMember[]>();
  const push = (map: Map<string, RosterMember[]>, key: string, member: RosterMember) => {
    const roster = map.get(key);
    if (roster) roster.push(member);
    else map.set(key, [member]);
  };
  for (const gp of participants) {
    push(byGame, gp.gameId, { name: gp.eventPlayer.name, userId: gp.eventPlayer.userId });
  }
  for (const p of players) {
    push(byEvent, p.eventId, { name: p.name, userId: p.userId });
  }

  return new Map(
    subjects.map((s): [string, RosterCapacity] => [
      s.id,
      splitRoster(
        (s.currentGameId ? byGame.get(s.currentGameId) : byEvent.get(s.id)) ?? [],
        s.maxPlayers,
      ),
    ]),
  );
}

/**
 * Active count, bench count, spots left and whether a bench exists, for an Event's
 * current Game. Callers that already hold the Roster as an array call `splitRoster`
 * directly; callers with a list of Events call `getRosterCapacities`.
 */
export async function getRosterCapacity(
  eventId: string,
  maxPlayers: number,
  currentGameId?: string | null,
): Promise<RosterCapacity> {
  const capacities = await getRosterCapacities([
    { id: eventId, maxPlayers, currentGameId: currentGameId ?? null },
  ]);
  return capacities.get(eventId)!;
}
