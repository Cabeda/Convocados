/**
 * ADR 0018 — Auto-confirm attendance for recurring events.
 *
 * Players who attended the last N consecutive games (N = autoConfirmThreshold)
 * are auto-confirmed for the next occurrence. They don't receive the T-48h RSVP ping.
 *
 * ponytail: streak is computed from Game/GameParticipant. When fewer than the
 * threshold of played Game rows exist (a pre-occurrence event), the last
 * threshold settled occurrences are resolved through the same who-played seam
 * the attendance readers use (`playedGameOccurrences`: the durable roster when
 * the occurrence has a Game, the frozen snapshot only pre-Game).
 * Upgrade path: dedicated attendance streak counter on EventPlayer if this
 * query becomes too expensive for large histories.
 */
import { prisma } from "./db.server";
import { createLogger } from "./logger.server";
import { playedGameOccurrences } from "./gameOccurrences.server";
import { normalizeName } from "./snapshotParticipants";

const log = createLogger("auto-confirm");

/**
 * Get userIds that qualify for auto-confirm on this event.
 * Returns empty set if autoConfirmEnabled is false.
 */
export async function getAutoConfirmedUserIds(eventId: string): Promise<Set<string>> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { autoConfirmEnabled: true, autoConfirmThreshold: true, isRecurring: true },
  });

  if (!event?.autoConfirmEnabled || !event.isRecurring) return new Set();

  const threshold = event.autoConfirmThreshold;
  if (!(threshold > 0)) return new Set();

  // Check games (occurrence-based — ADR 0016) first
  const games = await prisma.game.findMany({
    where: { eventId, status: "played" },
    orderBy: { dateTime: "desc" },
    take: threshold,
    select: {
      id: true,
      participants: {
        where: { archivedAt: null, noShow: false },
        select: { eventPlayer: { select: { userId: true } } },
      },
    },
  });

  if (games.length >= threshold) {
    // Occurrence-based: find userIds present in ALL of the last N games
    const userSets = games.map((g) =>
      new Set(g.participants.map((p) => p.eventPlayer.userId).filter(Boolean) as string[])
    );
    const first = userSets[0];
    const autoConfirmed = new Set<string>();
    for (const userId of first) {
      if (userSets.every((s) => s.has(userId))) {
        autoConfirmed.add(userId);
      }
    }
    return autoConfirmed;
  }

  // Fallback for events with fewer played Game rows than the threshold
  // (pre-occurrence histories, or a mix): the last `threshold` settled
  // occurrences, who-played resolved by the shared seam — a Game-backed
  // occurrence reports its GameParticipant roster, never the frozen snapshot;
  // only a pre-Game occurrence reports its snapshot names. Names resolve to
  // the linked EventPlayer (exact, else a unique normalized match — an
  // ambiguous case-variant namesake is skipped, never guessed).
  const occurrences = await playedGameOccurrences(eventId);
  if (occurrences.length < threshold) return new Set();

  const linkedPlayers = await prisma.eventPlayer.findMany({
    where: { eventId, userId: { not: null } },
    select: { name: true, userId: true },
  });
  const userIdByExactName = new Map(linkedPlayers.map((p) => [p.name, p.userId as string]));
  const userIdsByNormalizedName = new Map<string, Set<string>>();
  for (const p of linkedPlayers) {
    const key = normalizeName(p.name);
    const set = userIdsByNormalizedName.get(key) ?? new Set<string>();
    set.add(p.userId as string);
    userIdsByNormalizedName.set(key, set);
  }
  const resolveUserId = (name: string): string | undefined => {
    const exact = userIdByExactName.get(name);
    if (exact) return exact;
    const normalized = userIdsByNormalizedName.get(normalizeName(name));
    return normalized?.size === 1 ? [...normalized][0] : undefined;
  };

  const userSets = occurrences.slice(-threshold).map(
    (o) => new Set(o.playerNames.map(resolveUserId).filter((id): id is string => !!id)),
  );
  const first = userSets[0];
  const autoConfirmed = new Set<string>();
  for (const userId of first) {
    if (userSets.every((s) => s.has(userId))) autoConfirmed.add(userId);
  }
  return autoConfirmed;
}

/**
 * Auto-create RSVP "yes" records for auto-confirmed players.
 * Called when a new game occurrence is created (at reset time).
 */
export async function applyAutoConfirm(eventId: string): Promise<string[]> {
  const autoConfirmed = await getAutoConfirmedUserIds(eventId);
  if (autoConfirmed.size === 0) return [];

  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { currentGameId: true } });
  if (!event?.currentGameId) return [];

  const applied: string[] = [];
  for (const userId of autoConfirmed) {
    try {
      // Resolve EventPlayer for this user
      const ep = await prisma.eventPlayer.findFirst({
        where: { eventId, userId },
        select: { id: true },
      });
      if (!ep) continue;
      // ADR 0018: an existing answer is the player's, never rewritten by the
      // streak. A decline stays a decline and stays out of the T-48h ping
      // recipients (getPingSuppressedUserIds drops a "no").
      const existing = await prisma.rsvp.findUnique({
        where: { eventPlayerId_gameId: { eventPlayerId: ep.id, gameId: event.currentGameId } },
        select: { status: true },
      });
      if (existing?.status) continue;
      // Create or update RSVP as "yes" (auto-confirmed) on the new game. The
      // row carries no responder, so it stays distinguishable from an explicit yes.
      await prisma.rsvp.upsert({
        where: { eventPlayerId_gameId: { eventPlayerId: ep.id, gameId: event.currentGameId } },
        create: { eventPlayerId: ep.id, gameId: event.currentGameId, status: "yes" },
        update: { status: "yes", respondedAt: null, respondedByUserId: null },
      });
      applied.push(userId);
    } catch (err) {
      log.error({ eventId, userId, err }, "Failed to apply auto-confirm");
    }
  }

  return applied;
}
