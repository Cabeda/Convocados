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
  // occurrence reports its GameParticipant roster (through the settled-game
  // chooser, so a re-timed kickoff cannot resurrect the frozen snapshot),
  // never the frozen snapshot; only a pre-Game occurrence reports its
  // snapshot names. Names resolve over ALL EventPlayer rows: an exact row
  // names its own account (an unlinked guest row resolves to nobody), and a
  // normalized match counts only when it resolves to exactly one row in the
  // whole event — a linked Sam beside a guest SAM never inherits SAM's
  // streak. No-show participants are excluded, as on the primary path above:
  // the streak counts players who attended.
  const occurrences = await playedGameOccurrences(eventId);
  if (occurrences.length < threshold) return new Set();

  const allPlayers = await prisma.eventPlayer.findMany({
    where: { eventId },
    select: { name: true, userId: true },
  });
  const rowByExactName = new Map(allPlayers.map((p) => [p.name, p]));
  const rowsByNormalizedName = new Map<string, typeof allPlayers>();
  for (const p of allPlayers) {
    const key = normalizeName(p.name);
    const list = rowsByNormalizedName.get(key) ?? [];
    list.push(p);
    rowsByNormalizedName.set(key, list);
  }
  const resolveUserId = (name: string): string | undefined => {
    const exact = rowByExactName.get(name);
    if (exact) return exact.userId ?? undefined;
    const normalized = rowsByNormalizedName.get(normalizeName(name));
    return normalized?.length === 1 ? (normalized[0].userId ?? undefined) : undefined;
  };

  const streakOccurrences = occurrences.slice(-threshold);
  const streakGameIds = [...new Set(
    streakOccurrences.map((o) => o.gameId).filter((id): id is string => !!id),
  )];
  const noShowRows = streakGameIds.length
    ? await prisma.gameParticipant.findMany({
        where: { gameId: { in: streakGameIds }, archivedAt: null, noShow: true },
        select: { gameId: true, eventPlayer: { select: { name: true, userId: true } } },
      })
    : [];
  const noShowUserIdsByGame = new Map<string, Set<string>>();
  const noShowNamesByGame = new Map<string, Set<string>>();
  for (const row of noShowRows) {
    if (row.eventPlayer.userId) {
      const users = noShowUserIdsByGame.get(row.gameId) ?? new Set<string>();
      users.add(row.eventPlayer.userId);
      noShowUserIdsByGame.set(row.gameId, users);
    }
    const names = noShowNamesByGame.get(row.gameId) ?? new Set<string>();
    names.add(row.eventPlayer.name);
    noShowNamesByGame.set(row.gameId, names);
  }

  const userSets = streakOccurrences.map((o) => {
    const excludedUsers = o.gameId ? noShowUserIdsByGame.get(o.gameId) : undefined;
    const excludedNames = o.gameId ? noShowNamesByGame.get(o.gameId) : undefined;
    return new Set(
      o.playerNames.flatMap((name) => {
        if (excludedNames?.has(name)) return [];
        const userId = resolveUserId(name);
        return userId && !excludedUsers?.has(userId) ? [userId] : [];
      }),
    );
  });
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
