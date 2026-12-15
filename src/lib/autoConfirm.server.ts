/**
 * ADR 0018 — Auto-confirm attendance for recurring events.
 *
 * Players who attended the last N consecutive games (N = autoConfirmThreshold)
 * are auto-confirmed for the next occurrence. They don't receive the T-48h RSVP ping.
 *
 * ponytail: the streak runs over the last threshold settled occurrences,
 * where a settled occurrence is a played GameHistory resolved through the
 * same who-played seam the attendance readers use (`playedGameOccurrences`:
 * the durable roster when the occurrence has a Game, the frozen snapshot
 * only pre-Game) or a played Game no settled occurrence pairs to. Both
 * records count — a newer pre-Game occurrence must break a streak built on
 * played Games, just as a played Game with no history still counts — and
 * neither counts twice: occurrences arrive collapsed onto their one Game,
 * and an unpaired Game sitting at an occurrence's time is the same match.
 * Upgrade path: dedicated attendance streak counter on EventPlayer if this
 * query becomes too expensive for large histories.
 */
import { prisma } from "./db.server";
import { createLogger } from "./logger.server";
import { playedGameOccurrences } from "./gameOccurrences.server";
import { normalizeName } from "./snapshotParticipants";
import { activeParticipantsInGamesWhere } from "./activeParticipants.server";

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

  // The last `threshold` settled occurrences (ADR 0016, occurrence-based).
  // Settled records come from both places a match can be recorded, and the
  // window is taken over the union so neither record can be ignored: a
  // pre-Game history newer than the played Games breaks a Game-built
  // streak, and a played Game with no history still counts. Who played a
  // history-backed occurrence comes from the shared seam
  // (`playedGameOccurrences`: the durable roster through the settled-game
  // chooser, so a re-timed kickoff cannot resurrect the frozen snapshot;
  // the frozen snapshot only pre-Game), already collapsed so an
  // advance-duplicate pair is one occurrence. A played Game no occurrence
  // pairs to is its own occurrence, resolved directly by userId — unless it
  // sits at an occurrence's time, where it is that occurrence's Game viewed
  // unpaired (the chooser failed closed) and counting it would double the
  // match. Names on history-backed occurrences resolve over ALL
  // EventPlayer rows: an exact row names its own account (an unlinked guest
  // row resolves to nobody), and a normalized match counts only when it
  // resolves to exactly one row in the whole event — a linked Sam beside a
  // guest SAM never inherits SAM's streak. No-show participants never
  // count as attended, on either record: the streak counts players who
  // showed up. Pending invite rows are not participants anywhere in this
  // calculation (the shared active-participants predicate), on the
  // unpaired-Game path exactly as through the history-backed seam.
  const occurrences = await playedGameOccurrences(eventId);
  const pairedGameIds = new Set(
    occurrences.map((o) => o.gameId).filter((id): id is string => !!id),
  );
  const occurrenceTimes = new Set(occurrences.map((o) => o.dateTime.getTime()));
  const playedGames = await prisma.game.findMany({
    where: { eventId, status: "played" },
    orderBy: { dateTime: "asc" },
    select: { id: true, dateTime: true },
  });
  const orphanGames = playedGames.filter(
    (g) => !pairedGameIds.has(g.id) && !occurrenceTimes.has(g.dateTime.getTime()),
  );
  const orphanRows = orphanGames.length
    ? await prisma.gameParticipant.findMany({
        // The shared active-participants predicate: pending invite rows are
        // never roster math, on this unpaired-Game path either — the same
        // answer the history-backed seam gives for the same attendance.
        where: { ...activeParticipantsInGamesWhere(orphanGames.map((g) => g.id)), noShow: false },
        select: { gameId: true, eventPlayer: { select: { userId: true } } },
      })
    : [];
  const orphanUserIdsByGame = new Map<string, Set<string>>();
  for (const row of orphanRows) {
    if (!row.eventPlayer.userId) continue;
    const users = orphanUserIdsByGame.get(row.gameId) ?? new Set<string>();
    users.add(row.eventPlayer.userId);
    orphanUserIdsByGame.set(row.gameId, users);
  }

  type StreakEntry =
    | { dateTime: Date; userIds: Set<string> }
    | { dateTime: Date; names: string[]; gameId: string | null };
  const streakEntries: StreakEntry[] = [
    ...occurrences.map((o) => ({ dateTime: o.dateTime, names: o.playerNames, gameId: o.gameId })),
    ...orphanGames.map((g) => ({
      dateTime: g.dateTime,
      userIds: orphanUserIdsByGame.get(g.id) ?? new Set<string>(),
    })),
  ].sort((a, b) => a.dateTime.getTime() - b.dateTime.getTime());
  if (streakEntries.length < threshold) return new Set();
  const streakWindow = streakEntries.slice(-threshold);

  const nameEntries = streakWindow.filter(
    (e): e is Extract<StreakEntry, { names: string[] }> => "names" in e,
  );
  let resolveUserId: ((name: string) => string | undefined) | undefined;
  const noShowUserIdsByGame = new Map<string, Set<string>>();
  const noShowNamesByGame = new Map<string, Set<string>>();
  if (nameEntries.length > 0) {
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
    resolveUserId = (name: string): string | undefined => {
      const exact = rowByExactName.get(name);
      if (exact) return exact.userId ?? undefined;
      const normalized = rowsByNormalizedName.get(normalizeName(name));
      return normalized?.length === 1 ? (normalized[0].userId ?? undefined) : undefined;
    };

    const streakGameIds = [...new Set(
      nameEntries.map((o) => o.gameId).filter((id): id is string => !!id),
    )];
    const noShowRows = streakGameIds.length
      ? await prisma.gameParticipant.findMany({
          where: { ...activeParticipantsInGamesWhere(streakGameIds), noShow: true },
          select: { gameId: true, eventPlayer: { select: { name: true, userId: true } } },
        })
      : [];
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
  }

  const userSets = streakWindow.map((entry) => {
    if ("userIds" in entry) return entry.userIds;
    const excludedUsers = entry.gameId ? noShowUserIdsByGame.get(entry.gameId) : undefined;
    const excludedNames = entry.gameId ? noShowNamesByGame.get(entry.gameId) : undefined;
    return new Set(
      entry.names.flatMap((name) => {
        if (excludedNames?.has(name)) return [];
        const userId = resolveUserId!(name);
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
