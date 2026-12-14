import { prisma } from "./db.server";
import { drawnNamesFromSnapshot, linkedRowForSnapshotNames, namesFromTeamsSnapshot, normalizeName } from "./snapshotParticipants";
import { activeParticipantsWhere } from "./activeParticipants.server";
import { occurrenceRoster } from "./gameRoster.server";
import { parseTeamsSnapshot } from "./gameSnapshot";

export interface SettledGameParticipantContext {
  sessionUser: { id?: string; name?: string | null } | null;
  event: { id: string; dateTime: Date; currentGameId?: string | null };
  latestHistory: {
    /** The history row's id: present once the occurrence is settled. */
    id?: string;
    /** The frozen roster, for a legacy occurrence with no drawn side. */
    teamsSnapshot?: string | null;
    /** Who played, resolved from the Game lineup by the caller. */
    lineupNames?: string[];
    dateTime: Date;
    createdAt?: Date;
  } | null;
}

interface SettledGameEventPlayer {
  id: string;
  name: string;
}

interface OccurrenceGameRow {
  id: string;
  eventId: string;
  dateTime: Date;
  createdAt: Date;
  status: string;
  scoreOne?: number | null;
  scoreTwo?: number | null;
  source?: string;
}

const OCCURRENCE_GAME_SELECT = { id: true, eventId: true, dateTime: true, createdAt: true, status: true, scoreOne: true, scoreTwo: true, source: true } as const;

interface OccurrenceHistoryRow {
  id: string;
  eventId?: string;
  dateTime: Date;
  createdAt: Date;
  teamsSnapshot?: string | null;
  status?: string;
  scoreOne?: number | null;
  scoreTwo?: number | null;
  source?: string;
}

const OCCURRENCE_HISTORY_SELECT = { id: true, dateTime: true, createdAt: true, teamsSnapshot: true, status: true, scoreOne: true, scoreTwo: true, source: true } as const;

/** Durable roster rows per candidate Game, for the backfill-derivation check. */
async function participantsByGameFor(
  gameIds: readonly string[],
): Promise<Map<string, Array<{ name: string; team: string | null }>>> {
  const out = new Map<string, Array<{ name: string; team: string | null }>>();
  if (gameIds.length === 0) return out;
  const rows = await prisma.gameParticipant.findMany({
    where: { gameId: { in: [...gameIds] }, archivedAt: null, status: { not: "pending" } },
    select: { gameId: true, team: true, eventPlayer: { select: { name: true } } },
  });
  for (const row of rows) {
    const list = out.get(row.gameId) ?? [];
    list.push({ name: row.eventPlayer.name, team: row.team });
    out.set(row.gameId, list);
  }
  return out;
}

/** The history row for one occurrence: by id when the caller carries it, else the earliest row at its dateTime. */
function pickOccurrenceHistory(
  rows: readonly OccurrenceHistoryRow[],
  ref: { id?: string | null; dateTime: Date } | null | undefined,
): OccurrenceHistoryRow | null {
  if (!ref) return null;
  if (ref.id) {
    const byId = rows.find((r) => r.id === ref.id);
    if (byId) return byId;
  }
  return rows
    .filter((r) => r.dateTime.getTime() === ref.dateTime.getTime())
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0] ?? null;
}

/**
 * The latest history time strictly before the occurrence that already existed
 * when this occurrence's history was saved. The advance materialises its
 * outgoing snapshot after the played history exists, so a snapshot created
 * later than the occurrence's own history does not move this cutoff — the
 * re-timed Game it snapshots still sits in (cutoff, occurrence).
 */
function prevHistoryCutoff(
  rows: readonly OccurrenceHistoryRow[],
  occurrenceDt: Date,
  occurrenceCreatedAt: Date | null,
): number {
  let cutoff = -Infinity;
  for (const h of rows) {
    const t = h.dateTime.getTime();
    if (t >= occurrenceDt.getTime()) continue;
    if (occurrenceCreatedAt && h.createdAt.getTime() > occurrenceCreatedAt.getTime()) continue;
    cutoff = Math.max(cutoff, t);
  }
  return cutoff;
}

/**
 * The Game row for a settled occurrence, from the candidate rows already
 * loaded.
 *
 * A played occurrence pairs with the Game sitting at its history's dateTime:
 * after a series reset the outgoing (played) Game stays there while
 * `currentGameId` already points at the new one. A kickoff-time edit instead
 * re-times the *current* Game together with the Event but leaves its
 * GameHistory behind, so the played Game sits off the history's dateTime —
 * strictly between it and the Event's current time for a forward edit, or
 * before it for a backward edit. That stays true after the series advances:
 * the re-timed Game becomes the played one and `currentGameId` moves on to
 * the next occurrence. A forward candidate therefore counts only in the
 * interval up to the next genuine later history — a snapshot-only older
 * history's next genuine history is the later occurrence itself, whose Game
 * normally sits at that history's time and so never enters the interval —
 * unless that occurrence was itself re-timed earlier, when its Game sits in
 * its own backward interval and is excluded below (one Game, one
 * occurrence) — while a drifted occurrence's own Game sits before it
 * however many advances have passed. The advance's outgoing duplicate (created after the fresh Game
 * the advance made, at the outgoing Game's moved time) is not a genuine
 * later history, snapshot or no snapshot. Never
 * adopt a Game the occurrence did not point to (issue #658): the current
 * Game is adopted only while no snapshot history was materialised after this
 * occurrence's own history, which is what an advance past it looks like.
 * Every other attribution stays on the frozen-snapshot bridge.
 */
function chooseOccurrenceGame(
  event: SettledGameParticipantContext["event"],
  occurrenceDt: Date,
  games: readonly OccurrenceGameRow[],
  histories: readonly OccurrenceHistoryRow[],
  occurrenceHistory: OccurrenceHistoryRow | null,
  participantsByGame?: ReadonlyMap<string, readonly { name: string; team: string | null }[]>,
  allowBackfillAdmission = true,
): string | null {
  const forEvent = games.filter((g) => g.eventId === event.id);
  const occurrenceCreatedAt = occurrenceHistory?.createdAt ?? null;

  // An advance duplicate sits AT its outgoing Game's (moved) time and was
  // materialised after the fresh successor Game the advance created. A
  // genuine forward-drifted history sits BEFORE its own re-timed Game, so
  // no Game is at its time — requiring a Game at the history's time is what
  // stops a genuine occurrence (created after its own Game, in production
  // order) from being misclassified as a duplicate.
  const isAdvanceDuplicate = (h: OccurrenceHistoryRow): boolean => {
    if (!forEvent.some((g) => g.dateTime.getTime() === h.dateTime.getTime())) return false;
    let successor: OccurrenceGameRow | null = null;
    for (const g of forEvent) {
      if (g.dateTime.getTime() <= h.dateTime.getTime()) continue;
      if (
        !successor ||
        g.dateTime.getTime() < successor.dateTime.getTime() ||
        (g.dateTime.getTime() === successor.dateTime.getTime() &&
          g.createdAt.getTime() < successor.createdAt.getTime())
      ) {
        successor = g;
      }
    }
    return !!successor && h.createdAt.getTime() > successor.createdAt.getTime();
  };
  // A later genuine occurrence claims a backward-drifted Game anywhere in
  // its own backward interval when it has no Game at its own time. One Game
  // belongs to one occurrence, in either drift direction.
  const claimedBackwardByLaterThan = (afterDt: Date, t: number): boolean => {
    for (const later of histories) {
      if (later.dateTime.getTime() <= afterDt.getTime() || isAdvanceDuplicate(later)) continue;
      if (forEvent.some((g) => g.dateTime.getTime() === later.dateTime.getTime())) continue;
      const laterCutoff = prevHistoryCutoff(histories, later.dateTime, later.createdAt);
      if (t > laterCutoff && t < later.dateTime.getTime()) return true;
    }
    return false;
  };

  // A backfill-created Game is derived from its history: the expand copies
  // score/status/source onto it and draws its roster from the frozen
  // snapshot, so those fields still agree. Creation order agrees too in a
  // pure backfill sweep (Games created in occurrence order); a later
  // occurrence's Game re-timed onto this time was created in the later
  // occurrence's turn, after a Game sitting at a later time — an inversion —
  // and its roster is that later lineup, not this snapshot.
  const isBackfillDerived = (g: OccurrenceGameRow, h: OccurrenceHistoryRow): boolean => {
    if (g.scoreOne !== h.scoreOne || g.scoreTwo !== h.scoreTwo) return false;
    if ((g.source ?? "live") !== (h.source ?? "live")) return false;
    if (h.status && g.status !== (h.status === "cancelled" ? "cancelled" : "played")) return false;
    const monotonic = !forEvent.some(
      (o) => o.id !== g.id && o.createdAt.getTime() < g.createdAt.getTime() && o.dateTime.getTime() > g.dateTime.getTime(),
    );
    if (monotonic) return true;
    const snapshot = parseTeamsSnapshot(h.teamsSnapshot ?? null);
    if (!snapshot) return false;
    const snapSet = new Set(snapshot.flatMap((t) => t.players.map((n) => `${t.name}\u0000${n}`)));
    const rows = participantsByGame?.get(g.id) ?? [];
    if (rows.length === 0) return false;
    const partSet = new Set(rows.map((r) => `${r.team ?? ""}\u0000${r.name}`));
    return partSet.size === snapSet.size && [...snapSet].every((x) => partSet.has(x));
  };

  // At its own time, with the same guards the off-time branches carry: a later
  // occurrence's Game re-timed exactly onto this occurrence sits at its time
  // too, and a latest-created pick would hand this occurrence's seat and
  // ballot to that later roster. In production this occurrence's own Game was
  // created when it became current — before its history materialised and
  // before the next genuine occurrence existed (its Game or history, whichever
  // came first) — while a later occurrence's Game was created when THAT
  // occurrence became current, after both. The advance-snapshot case inverts
  // the created-before-history bound for the successor (created in the same
  // advance, before the snapshot), so among eligible candidates the own Game
  // is the earliest-created: every later at-time Game is a successor created
  // at a later advance. A candidate claimed backward by a later genuine
  // occurrence, or created after either bound, is excluded — except a sole
  // candidate the backfill derived from this history (created after it, the
  // expand's order), which the bounds would otherwise exclude wholesale.
  // Exclusion fails closed to the snapshot bridge instead of falling through
  // to a branch that could re-adopt the Game.
  const atCandidates = forEvent.filter((g) => g.dateTime.getTime() === occurrenceDt.getTime());
  if (atCandidates.length > 0) {
    const thisExistedAt = occurrenceHistory ? occurrenceHistory.createdAt.getTime() : Infinity;
    let nextGenuine: OccurrenceHistoryRow | null = null;
    for (const h of histories) {
      const t = h.dateTime.getTime();
      if (t <= occurrenceDt.getTime() || isAdvanceDuplicate(h)) continue;
      if (!nextGenuine || t < nextGenuine.dateTime.getTime()) nextGenuine = h;
    }
    const nextAtTimeGame = nextGenuine
      ? forEvent
          .filter((g) => g.dateTime.getTime() === nextGenuine.dateTime.getTime())
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]
      : undefined;
    const nextExistedAt = nextGenuine
      ? Math.min(nextGenuine.createdAt.getTime(), nextAtTimeGame?.createdAt.getTime() ?? Infinity)
      : Infinity;
    const claimed = (g: OccurrenceGameRow) =>
      claimedBackwardByLaterThan(occurrenceDt, g.dateTime.getTime());
    // A Game sharing its history's id is the deliberate pairing the manual
    // historical-entry path creates in one transaction.
    const idMatch = occurrenceHistory
      ? atCandidates.find((g) => g.id === occurrenceHistory.id)
      : undefined;
    if (idMatch && !claimed(idMatch)) return idMatch.id;
    const eligible = atCandidates
      .filter((g) => {
        if (g.createdAt.getTime() > thisExistedAt) return false;
        if (g.createdAt.getTime() > nextExistedAt) return false;
        if (claimed(g)) return false;
        return true;
      })
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    if (eligible.length > 0) return eligible[0].id;
    if (atCandidates.length === 1 && occurrenceHistory && allowBackfillAdmission) {
      const sole = atCandidates[0];
      if (!claimed(sole) && isBackfillDerived(sole, occurrenceHistory)) {
        // One Game, one occurrence: a later occurrence's Game re-timed
        // exactly onto this time is backfill-shaped here (equal score,
        // vacuous creation order), but that later occurrence still
        // resolves the same Game through its own branches. Admitting it
        // here would seat and mirror two occurrences onto one Game, so
        // the admission fails closed to this occurrence's snapshot.
        const resolvesElsewhere = histories.some(
          (h) =>
            h.id !== occurrenceHistory.id &&
            chooseOccurrenceGame(event, h.dateTime, games, histories, h, participantsByGame, false) === sole.id,
        );
        if (!resolvesElsewhere) return sole.id;
      }
    }
    return null;
  }

  // Backward re-timing first: an occurrence whose kickoff was edited earlier
  // owns the single Game between the previous occurrence and its own time —
  // and doing it before the forward branch stops THIS occurrence's
  // re-timed Game from being missed when the series has since advanced
  // (issue #2260). The interval alone is not enough: a later occurrence's
  // Game re-timed to before THIS occurrence also sits in it. In production
  // that Game was created when its own occurrence became current — after
  // this occurrence existed (its history) — while this occurrence's own
  // re-timed Game was created before its history materialised at
  // settlement. A candidate claimed backward by any later genuine
  // occurrence, or created after this occurrence existed, is therefore
  // excluded and the adoption fails closed to the snapshot bridge.
  const cutoff = prevHistoryCutoff(histories, occurrenceDt, occurrenceCreatedAt);
  const movedBackward = forEvent.filter(
    (g) => g.dateTime.getTime() > cutoff && g.dateTime.getTime() < occurrenceDt.getTime(),
  );
  if (movedBackward.length > 0) {
    // No Game sits at this occurrence's time (that returned above), so the
    // occurrence first existed when its history materialised.
    const thisExistedAt = occurrenceHistory ? occurrenceHistory.createdAt.getTime() : Infinity;
    const unclaimedBackward = movedBackward.filter((g) => {
      if (g.createdAt.getTime() > thisExistedAt) return false;
      if (claimedBackwardByLaterThan(occurrenceDt, g.dateTime.getTime())) return false;
      return true;
    });
    return unclaimedBackward.length === 1 ? unclaimedBackward[0].id : null;
  }

  // Forward re-timing: the moved Game sits in (occurrence, current event
  // time), but so does every later occurrence's Game once the series has
  // advanced past it. What separates this occurrence's Game is the next
  // GENUINE later history: only Games before it can belong here. A genuine
  // later occurrence claims its own Game (at its history's time, excluded by
  // the strict bound), a snapshot-only older row therefore finds no
  // candidate, and a drifted occurrence keeps its Game after any number of
  // advances because later Games sit at or after that next history. The
  // advance's outgoing duplicate is not genuine: the advance creates the
  // fresh next Game first and materialises its snapshot at the outgoing
  // (moved) time afterwards, so a history created after the earliest Game
  // following it is that duplicate — whatever snapshot it carries, which in
  // production is the teamResults lineup, not a blank.
  const movedForward = forEvent.filter(
    (g) =>
      g.dateTime.getTime() > occurrenceDt.getTime() &&
      g.dateTime.getTime() < event.dateTime.getTime(),
  );
  if (movedForward.length > 0) {
    let nextGenuineAt = Infinity;
    let nextGenuine: OccurrenceHistoryRow | null = null;
    for (const h of histories) {
      const t = h.dateTime.getTime();
      if (t <= occurrenceDt.getTime() || isAdvanceDuplicate(h)) continue;
      if (t < nextGenuineAt) {
        nextGenuineAt = t;
        nextGenuine = h;
      }
    }
    // The next genuine occurrence may itself have been re-timed earlier: its
    // Game then sits in ITS backward interval (its prev-history cutoff, its
    // dateTime) and before nextGenuineAt, so the time bound alone would hand
    // it to this occurrence too. One Game belongs to one occurrence: when
    // the next genuine occurrence has no Game at its own time, candidates in
    // its backward interval are its claim zone and are excluded here (they
    // resolve for it through the backward branch). When it does have a Game
    // at its own time, it claims that Game instead and no candidate is
    // excluded on its account.
    const nextClaimsBackward =
      nextGenuine !== null &&
      !forEvent.some((g) => g.dateTime.getTime() === nextGenuine.dateTime.getTime());
    const nextCutoff = nextGenuine
      ? prevHistoryCutoff(histories, nextGenuine.dateTime, nextGenuine.createdAt)
      : -Infinity;
    // A later occurrence claims a backward-drifted Game anywhere in its own
    // backward interval, not only when it is the immediate next genuine one,
    // and a Game created after the next genuine occurrence existed (its Game
    // or its history, whichever came first) cannot belong to an earlier
    // occurrence — its Game was created when its own occurrence became
    // current. Both fail closed to the snapshot bridge rather than handing
    // one occurrence's Game to a predecessor across a cross-cadence edit.
    const nextAtTimeGame = nextGenuine
      ? forEvent
          .filter((g) => g.dateTime.getTime() === nextGenuine.dateTime.getTime())
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]
      : undefined;
    const nextExistedAt = nextGenuine
      ? Math.min(
          nextGenuine.createdAt.getTime(),
          nextAtTimeGame?.createdAt.getTime() ?? Infinity,
        )
      : Infinity;
    const unclaimed = movedForward.filter((g) => {
      const t = g.dateTime.getTime();
      if (t >= nextGenuineAt) return false;
      if (nextClaimsBackward && t > nextCutoff) return false;
      if (claimedBackwardByLaterThan(occurrenceDt, t)) return false;
      if (g.createdAt.getTime() > nextExistedAt) return false;
      return true;
    });
    // Exactly one unclaimed Game is this occurrence's; none means every
    // candidate belongs to a later genuine occurrence, and more than one
    // cannot be attributed — both stay on the snapshot bridge.
    return unclaimed.length === 1 ? unclaimed[0].id : null;
  }

  // A history with a later history after it was superseded by the series
  // advancing. Only a re-timed *latest* occurrence may adopt a Game that is
  // not sitting at its own dateTime; an orphaned older row stays on the
  // frozen-snapshot bridge.
  if (histories.some((h) => h.dateTime.getTime() > occurrenceDt.getTime())) return null;

  // The current Game is this occurrence's Game only while the series has not
  // advanced past it: a backward edit leaves it at or before the history's
  // time, a forward edit leaves it at the Event's (moved) time. Once the
  // series advances, the next occurrence's Game sits at the Event's time
  // instead — recognisable by the outgoing snapshot history the advance
  // materialised after this occurrence's history was saved.
  const current = forEvent.find((g) => g.id === event.currentGameId);
  if (!current || current.dateTime.getTime() !== event.dateTime.getTime()) return null;
  // An occurrence whose Game is off its own time may only adopt a Game that
  // has been played: the next occurrence's upcoming Game belongs to that
  // occurrence, and adopting it would seat its fresh roster on an old,
  // Game-less history.
  if (current.status !== "played") return null;
  // The same creation bound every other branch carries: this occurrence's
  // own Game was created before its history materialised, so a current Game
  // created after the history existed belongs to a later occurrence that was
  // re-timed to at/before this time. Fail closed to the snapshot bridge.
  if (occurrenceCreatedAt && current.createdAt.getTime() > occurrenceCreatedAt.getTime()) return null;
  if (current.dateTime.getTime() <= occurrenceDt.getTime()) return current.id;
  const advancedPast = occurrenceCreatedAt !== null &&
    histories.some(
      (h) =>
        h.dateTime.getTime() < occurrenceDt.getTime() &&
        h.createdAt.getTime() > occurrenceCreatedAt.getTime(),
    );
  return advancedPast ? null : current.id;
}

/** The Game row for the settled occurrence. */
async function settledGame(
  event: SettledGameParticipantContext["event"],
  occurrenceDt: Date,
  occurrenceRef?: { id?: string | null; createdAt?: Date | null } | null,
): Promise<{ id: string } | null> {
  const histories = await prisma.gameHistory.findMany({
    where: { eventId: event.id },
    select: OCCURRENCE_HISTORY_SELECT,
  });
  const occurrenceHistory = pickOccurrenceHistory(histories, {
    id: occurrenceRef?.id ?? null,
    dateTime: occurrenceDt,
  }) ?? (occurrenceRef?.createdAt
    ? { id: occurrenceRef.id ?? "", dateTime: occurrenceDt, createdAt: occurrenceRef.createdAt }
    : null);
  // Every Game of the event, not just the drift intervals: the chooser's
  // guards (claimed-by-a-later-occurrence, backfill creation order) are only
  // sound over the full set — a scoped load can hide the intermediate Game
  // that proves a candidate belongs to a later occurrence.
  const games = await prisma.game.findMany({
    where: { eventId: event.id },
    select: OCCURRENCE_GAME_SELECT,
  });
  // Roster rows are consulted only for a sole at-time candidate, so load
  // just the Games sitting at this occurrence's time.
  const participantsByGame = await participantsByGameFor(
    games.filter((g) => g.dateTime.getTime() === occurrenceDt.getTime()).map((g) => g.id),
  );
  const id = chooseOccurrenceGame(event, occurrenceDt, games, histories, occurrenceHistory, participantsByGame);
  return id ? { id } : null;
}

/**
 * The settled occurrence's Game id. Display readers (MVP ballot, post-game
 * banner) must resolve the occurrence exactly like the settlement seats, so a
 * kickoff-time edit — which moves the Game with the Event, not its GameHistory —
 * cannot make one half of a request read the stale Game the other half left
 * behind.
 */
export async function settledGameId(
  event: SettledGameParticipantContext["event"],
  latestHistory: { dateTime: Date; id?: string; createdAt?: Date } | null,
): Promise<string | null> {
  const game = await settledGame(
    event,
    latestHistory?.dateTime ?? event.dateTime,
    latestHistory ? { id: latestHistory.id ?? null, createdAt: latestHistory.createdAt ?? null } : null,
  );
  return game?.id ?? null;
}

/** Batched `settledGameId`: one resolution per occurrence, in a fixed number of reads. */
export async function settledGameIdsByOccurrence(
  occurrences: SettledOccurrence[],
): Promise<Map<string, string | null>> {
  return resolveOccurrenceGames(occurrences);
}


/**
 * The one seam that answers "is this account part of the settled game?".
 *
 * Identity is the linked EventPlayer (userId), never the session's User.name:
 * a user can rename themselves to any 50-char string, so a name match would let
 * anyone rewrite a settled game's score, teams, payments and MVP vote. The
 * frozen snapshot and payment-roll names are only used to bridge legacy rows to
 * the linked EventPlayer — its userId still decides.
 */
async function settledGameEventPlayer(
  context: SettledGameParticipantContext,
  includePayments: boolean,
): Promise<SettledGameEventPlayer | null> {
  const { sessionUser, event, latestHistory } = context;
  const userId = sessionUser?.id;
  if (!userId) return null;

  const occurrenceDt = latestHistory?.dateTime ?? event.dateTime;
  const game = await settledGame(event, occurrenceDt, {
    id: latestHistory?.id ?? null,
    createdAt: latestHistory?.createdAt ?? null,
  });

  if (game) {
    // Row-based authorization seat, identical predicate to the batched seats
    // (`authorizedDrawnParticipants`): the viewer's own participant row must
    // be among the drawn rows. The name-set form
    // (`playedNamesFromDurableRoster`) would admit an undrawn case-variant
    // namesake (Sam drawn, SAM undrawn on another account) by normalized
    // name; the row form does not.
    const gameParticipants = await prisma.gameParticipant.findMany({
      where: activeParticipantsWhere(game.id),
      select: { team: true, eventPlayer: { select: { id: true, name: true, userId: true } } },
    });
    const frozenExactNames = latestHistory?.lineupNames ?? namesFromTeamsSnapshot(latestHistory?.teamsSnapshot);
    const frozenNames = new Set(frozenExactNames.map(normalizeName));
    const drawn = authorizedDrawnParticipants(
      {
        gameId: game.id,
        durable: gameParticipants.length > 0,
        participants: gameParticipants,
        frozenNames,
        frozenExactNames,
        linked: [],
        eventRows: [],
        paymentUserIds: new Set<string>(),
        payerUserIds: new Set<string>(),
      } as SettledOccurrenceRoster,
      latestHistory?.teamsSnapshot,
      !!latestHistory?.id,
    );
    const me = drawn.find((p) => p.eventPlayer.userId === userId);
    if (me) return me.eventPlayer;

    if (includePayments) {
      const onRoll = await prisma.gamePayment.findFirst({
        where: { gameId: game.id, archivedAt: null, eventPlayer: { userId } },
        select: { eventPlayer: { select: { id: true, name: true } } },
      });
      if (onRoll) return onRoll.eventPlayer;

      const asPayer = await prisma.game.findFirst({
        where: { id: game.id, payerEventPlayer: { is: { userId } } },
        select: { payerEventPlayer: { select: { id: true, name: true } } },
      });
      if (asPayer?.payerEventPlayer) return asPayer.payerEventPlayer;
    }
  }

  // A settled occurrence is durable truth: no frozen-name bridge (a purge
  // would hand the erased identity its seat back through the preserved
  // names). A first save with no history row yet still bridges, so the
  // recap's first-score path keeps working on a Game whose live roster lives
  // in teamResults rather than participant rows.
  const settled = !!latestHistory?.id;
  if (game && settled) return null;


  // Legacy rows with no durable link: match the frozen roster names to a row
  // this account is linked to (EventPlayer, or the legacy roster Player), then
  // trust only that row's userId — never the self-editable User.name.
  // Every linked row in the event, not just the viewer's: the bridge is
  // exact-case first, and only the event's rows show whether an exact row
  // for the snapshot name belongs to another account.
  const [eventPlayers, players] = await Promise.all([
    prisma.eventPlayer.findMany({
      where: { eventId: event.id, userId: { not: null } },
      select: { id: true, name: true, userId: true },
    }),
    prisma.player.findMany({
      where: { eventId: event.id, userId: { not: null } },
      select: { id: true, name: true, userId: true },
    }),
  ]);
  // Reached only when no Game resolved (legacy snapshot bridge) or on a
  // first save. The bridge names are the frozen snapshot's: when a Game
  // resolved, its durable rows already answered by linked row above, and
  // matching a linked row to a durable *name* would hand the seat to a
  // same-named unlinked roster row (#1723). Only with no Game does the
  // snapshot-resolved roster (by history id/dateTime, for callers that did
  // not carry the snapshot) join the caller's frozen names.
  const legacyNames = [
    ...(latestHistory?.lineupNames ?? []),
    ...namesFromTeamsSnapshot(latestHistory?.teamsSnapshot),
    ...(game ? [] : (await occurrenceRoster(event.id, {
      gameId: null,
      historyId: latestHistory?.id,
      dateTime: occurrenceDt,
      teamsSnapshot: latestHistory?.teamsSnapshot,
    })).playedNames),
  ];
  return linkedRowForSnapshotNames(
    legacyNames,
    [
      ...eventPlayers.map((p) => ({ ...p, kind: "eventPlayer" as const })),
      ...players.map((p) => ({ ...p, kind: "player" as const })),
    ],
    userId,
  ) ?? null;
}

/**
 * Whether the current user is a participant of the settled game, i.e. involved
 * in settling it (score, payments). A user counts when their linked EventPlayer
 * is on the settled game's teams or payment roll (ADR 0016) — never by the
 * self-editable User.name.
 *
 * Owner/Admin override is intentionally NOT handled here — callers decide
 * whether to grant settlement roles regardless of participation.
 */
export async function isSettledGameParticipant(context: SettledGameParticipantContext): Promise<boolean> {
  return (await settledGameEventPlayer(context, true)) !== null;
}

/** The linked EventPlayer who played the settled game, or null. */
export async function settledGamePlayer(
  context: SettledGameParticipantContext,
): Promise<SettledGameEventPlayer | null> {
  return settledGameEventPlayer(context, false);
}

/** One occurrence for a batched settled-game read. */
export interface SettledOccurrence {
  key: string;
  event: SettledGameParticipantContext["event"];
  latestHistory: SettledGameParticipantContext["latestHistory"];
  /** The occurrence has no history row yet, so its first save also accepts the live roster. */
  allowLiveRoster?: boolean;
}

/**
 * Resolve each occurrence's Game the way `settledGame` does, in a fixed
 * number of reads: histories first (the backward-drift cutoff is computed
 * from them), then every candidate Game in the forward and backward
 * intervals, then the shared chooser per occurrence.
 */
async function resolveOccurrenceGames(
  occurrences: SettledOccurrence[],
): Promise<Map<string, string | null>> {
  const eventIds = new Set<string>();
  for (const o of occurrences) {
    eventIds.add(o.event.id);
  }

  const histories = eventIds.size > 0
    ? await prisma.gameHistory.findMany({
        where: { eventId: { in: [...eventIds] } },
        select: { id: true, eventId: true, dateTime: true, createdAt: true, teamsSnapshot: true, status: true, scoreOne: true, scoreTwo: true, source: true },
      })
    : [];
  const historiesByEvent = new Map<string, OccurrenceHistoryRow[]>();
  for (const h of histories) {
    const list = historiesByEvent.get(h.eventId) ?? [];
    list.push(h);
    historiesByEvent.set(h.eventId, list);
  }

  const occurrenceRows = new Map<string, OccurrenceHistoryRow | null>();
  for (const o of occurrences) {
    const dateTime = o.latestHistory?.dateTime ?? o.event.dateTime;
    const rows = historiesByEvent.get(o.event.id) ?? [];
    const occurrenceHistory = pickOccurrenceHistory(rows, {
      id: o.latestHistory?.id ?? o.key,
      dateTime,
    }) ?? (o.latestHistory?.createdAt
      ? { id: o.latestHistory.id ?? o.key, dateTime, createdAt: o.latestHistory.createdAt }
      : null);
    occurrenceRows.set(o.key, occurrenceHistory);
  }

  // Every Game of the involved events (see `settledGame`): the chooser's
  // guards are only sound over the full set, in a fixed number of reads.
  const games = eventIds.size > 0
    ? await prisma.game.findMany({
        where: { eventId: { in: [...eventIds] } },
        select: OCCURRENCE_GAME_SELECT,
      })
    : [];

  const occurrenceTimes = new Set(
    occurrences.map((o) => (o.latestHistory?.dateTime ?? o.event.dateTime).getTime()),
  );
  const participantsByGame = await participantsByGameFor(
    games.filter((g) => occurrenceTimes.has(g.dateTime.getTime())).map((g) => g.id),
  );

  const out = new Map<string, string | null>();
  for (const o of occurrences) {
    const dateTime = o.latestHistory?.dateTime ?? o.event.dateTime;
    out.set(o.key, chooseOccurrenceGame(
      o.event,
      dateTime,
      games,
      historiesByEvent.get(o.event.id) ?? [],
      occurrenceRows.get(o.key) ?? null,
      participantsByGame,
    ));
  }
  return out;
}

/**
 * The participants actually drawn into the settled teams. Being on the roster
 * is not the same as having played: a settled lineup is the authority, and the
 * single and batched lookups must apply that rule identically.
 */
function drawnParticipants(
  roster: SettledOccurrenceRoster,
  teamsSnapshot: string | null | undefined,
): SettledOccurrenceRoster["participants"] {
  // A Game's durable roll is the lineup, including a roll renamed by a claim
  // or merge; the frozen snapshot is residue and only bridges a pre-durable
  // occurrence that has no roster rows at all.
  if (roster.gameId && roster.durable) {
    return drawnFromDurableRoster(roster.participants, teamsSnapshot);
  }
  const snapshotNames = namesFromTeamsSnapshot(teamsSnapshot);
  if (snapshotNames.length === 0) return roster.participants;
  const admitted = new Set(
    drawnNamesFromSnapshot(roster.participants.map((p) => p.eventPlayer.name), snapshotNames),
  );
  return roster.participants.filter((p) => admitted.has(p.eventPlayer.name));
}

/**
 * The players a settled Game drew, as rows: its durable team assignments
 * when present (the assigned rows themselves, never a name set a
 * case-variant namesake could collide into). A Game whose rows carry no
 * team falls back to the frozen names, matched exact-case first, to
 * separate the drawn players from the bench.
 */
function drawnFromDurableRoster<T extends { team: string | null; eventPlayer: { name: string } }>(
  roster: T[],
  teamsSnapshot: string | null | undefined,
): T[] {
  const assigned = roster.filter((p) => !!p.team?.trim());
  if (assigned.length > 0) return assigned;
  const snapshotNames = namesFromTeamsSnapshot(teamsSnapshot);
  if (snapshotNames.length === 0) return roster;
  const admitted = new Set(
    drawnNamesFromSnapshot(roster.map((p) => p.eventPlayer.name), snapshotNames),
  );
  return roster.filter((p) => admitted.has(p.eventPlayer.name));
}

/**
 * Who played, for AUTHORIZATION, from durable rows. A *settled* occurrence (it
 * already has its history row) is durable truth: an emptied roll stays empty,
 * so a purge cannot hand the erased identity its seat back through the
 * preserved snapshot names. A first save (no history row yet) still accepts a
 * linked player named in the snapshot, drawn into a team or not — that is the
 * recap's first-score path, and nothing has been settled to protect.
 */
function authorizedDrawnParticipants(
  roster: SettledOccurrenceRoster,
  teamsSnapshot: string | null | undefined,
  settled: boolean,
): SettledOccurrenceRoster["participants"] {
  if (roster.participants.length === 0) return settled ? [] : drawnParticipants(roster, teamsSnapshot);
  const assigned = roster.participants.filter((p) => !!p.team?.trim());
  if (assigned.length > 0) return assigned;
  // No side assigned: the frozen names separate drawn players from the
  // bench, restricted to durable rows (the caller's resolved lineup counts
  // as those names when it carried them), matched exact-case first so an
  // undrawn case-variant namesake (SAM beside drawn Sam) keeps no seat. A
  // *complete* frozen lineup that matches no durable row means nobody on
  // the roll was drawn; an incomplete snapshot cannot name the lineup, so
  // the whole never-drawn roll stands. The same rule `occurrenceRoster`
  // displays, so the seat and the ballot cannot disagree on a never-drawn
  // roster.
  const frozenExact = roster.frozenExactNames.length > 0
    ? roster.frozenExactNames
    : namesFromTeamsSnapshot(teamsSnapshot);
  if (frozenExact.length === 0) return roster.participants;
  const admitted = new Set(
    drawnNamesFromSnapshot(roster.participants.map((p) => p.eventPlayer.name), frozenExact),
  );
  const inFrozen = roster.participants.filter((p) => admitted.has(p.eventPlayer.name));
  const completeFrozen = parseTeamsSnapshot(teamsSnapshot ?? null) !== null;
  return inFrozen.length > 0 || completeFrozen ? inFrozen : roster.participants;
}

/**
 * How many accounts the frozen-name bridge admits for one occurrence: the
 * distinct linked accounts `linkedRowForSnapshotNames` seats, over the
 * event's linked rows — the same exact-first rule as the single seat, so
 * an undrawn namesake (SAM beside a snapshot naming Sam) counts nobody.
 */
function legacyEligibleVoterCount(
  snapshotNames: readonly string[],
  linked: readonly { name: string; userId: string | null }[],
  eventRows: readonly { id: string; name: string; userId: string | null; kind?: "eventPlayer" | "player" }[],
): number {
  const userIds = new Set(linked.map((p) => p.userId).filter((id): id is string => !!id));
  let count = 0;
  for (const uid of userIds) {
    if (linkedRowForSnapshotNames(snapshotNames, eventRows, uid)) count++;
  }
  return count;
}

interface SettledOccurrenceRoster {
  gameId: string | null;
  durable: boolean;
  participants: Array<{
    team: string | null;
    eventPlayer: { id: string; name: string; userId: string | null };
  }>;
  /** Frozen names (or the caller's resolved lineup), for the no-side fallback. */
  frozenNames: Set<string>;
  /** The same frozen names with their exact case, to disambiguate a case-variant namesake. */
  frozenExactNames: string[];
  linked: Array<{ id: string; name: string; userId: string | null; kind?: "eventPlayer" | "player" }>;
  /** The event's linked rows for every account, for the exact-first bridge. */
  eventRows: Array<{ id: string; name: string; userId: string | null; kind?: "eventPlayer" | "player" }>;
  /** Accounts linked to a row on this Game's payment roll (`includePayments`). */
  paymentUserIds: Set<string>;
  /** The account linked to the Game's payer row, when there is one. */
  payerUserIds: Set<string>;
}

/**
 * Resolve many occurrences at once: the Game, its durable roster rows, and the
 * event's linked EventPlayers for the legacy bridge. Shared by the eligible
 * voter count and the per-viewer player lookup so both answer the same way.
 */
async function settledOccurrenceRosters(
  occurrences: SettledOccurrence[],
): Promise<Map<string, SettledOccurrenceRoster>> {
  const out = new Map<string, SettledOccurrenceRoster>();
  if (occurrences.length === 0) return out;

  const gameByKey = await resolveOccurrenceGames(occurrences);
  const gameIds = [...new Set([...gameByKey.values()].filter((id): id is string => !!id))];
  const eventIds = [...new Set(occurrences.map((o) => o.event.id))];

  const [participants, onRoll, payers, linkedEvents, linkedPlayers] = await Promise.all([
    gameIds.length
      ? prisma.gameParticipant.findMany({
          where: { gameId: { in: gameIds }, archivedAt: null, status: { not: "pending" } },
          select: { gameId: true, team: true, eventPlayer: { select: { id: true, name: true, userId: true } } },
        })
      : Promise.resolve([] as Array<{ gameId: string; team: string | null; eventPlayer: { id: string; name: string; userId: string | null } }>),
    gameIds.length
      ? prisma.gamePayment.findMany({
          where: { gameId: { in: gameIds }, archivedAt: null },
          select: { gameId: true, eventPlayer: { select: { userId: true } } },
        })
      : Promise.resolve([] as Array<{ gameId: string; eventPlayer: { userId: string | null } | null }>),
    gameIds.length
      ? prisma.game.findMany({
          where: { id: { in: gameIds }, payerEventPlayerId: { not: null } },
          select: { id: true, payerEventPlayer: { select: { userId: true } } },
        })
      : Promise.resolve([] as Array<{ id: string; payerEventPlayer: { userId: string | null } | null }>),
    prisma.eventPlayer.findMany({
      where: { eventId: { in: eventIds }, userId: { not: null } },
      select: { eventId: true, id: true, name: true, userId: true },
    }),
    prisma.player.findMany({
      where: { eventId: { in: eventIds }, userId: { not: null } },
      select: { eventId: true, id: true, name: true, userId: true },
    }),
  ]);

  const durable = new Set<string>();
  for (const row of participants) durable.add(row.gameId);
  for (const row of onRoll) durable.add(row.gameId);
  for (const row of payers) durable.add(row.id);

  const participantsByGame = new Map<string, SettledOccurrenceRoster["participants"]>();
  for (const row of participants) {
    const list = participantsByGame.get(row.gameId) ?? [];
    list.push({ team: row.team, eventPlayer: row.eventPlayer });
    participantsByGame.set(row.gameId, list);
  }
  const linkedByEvent = new Map<string, SettledOccurrenceRoster["linked"]>();
  for (const p of linkedEvents) {
    const list = linkedByEvent.get(p.eventId) ?? [];
    list.push({ id: p.id, name: p.name, userId: p.userId, kind: "eventPlayer" });
    linkedByEvent.set(p.eventId, list);
  }
  for (const p of linkedPlayers) {
    const list = linkedByEvent.get(p.eventId) ?? [];
    list.push({ id: p.id, name: p.name, userId: p.userId, kind: "player" });
    linkedByEvent.set(p.eventId, list);
  }
  // The bridge reads the event's linked rows for every account (the loads
  // above are already linked-only), so its exact-first rule can see an
  // exact row belonging to another account.
  const eventRowsByEvent = linkedByEvent;
  const paymentUserIdsByGame = new Map<string, Set<string>>();
  for (const row of onRoll) {
    if (!row.eventPlayer?.userId) continue;
    const set = paymentUserIdsByGame.get(row.gameId) ?? new Set<string>();
    set.add(row.eventPlayer.userId);
    paymentUserIdsByGame.set(row.gameId, set);
  }
  const payerUserIdsByGame = new Map<string, Set<string>>();
  for (const row of payers) {
    if (!row.payerEventPlayer?.userId) continue;
    const set = payerUserIdsByGame.get(row.id) ?? new Set<string>();
    set.add(row.payerEventPlayer.userId);
    payerUserIdsByGame.set(row.id, set);
  }

  for (const o of occurrences) {
    const gameId = gameByKey.get(o.key) ?? null;
    // An empty caller lineup (a Game whose roll is empty, or whose complete
    // frozen lineup matched no durable row) must not erase the snapshot
    // bridge names a no-durable-rows Game is answered from.
    const legacy = o.latestHistory?.lineupNames?.length
      ? o.latestHistory.lineupNames
      : namesFromTeamsSnapshot(o.latestHistory?.teamsSnapshot);
    const frozen = legacy;
    out.set(o.key, {
      gameId,
      durable: !!gameId && durable.has(gameId),
      participants: gameId ? participantsByGame.get(gameId) ?? [] : [],
      frozenNames: new Set(frozen.map(normalizeName)),
      frozenExactNames: frozen,
      linked: linkedByEvent.get(o.event.id) ?? [],
      eventRows: eventRowsByEvent.get(o.event.id) ?? [],
      paymentUserIds: (gameId && paymentUserIdsByGame.get(gameId)) || new Set<string>(),
      payerUserIds: (gameId && payerUserIdsByGame.get(gameId)) || new Set<string>(),
    });
  }
  return out;
}

/**
 * Batched `settledGameEligibleVoters`: distinct linked EventPlayers on the
 * durable rows, never a name.
 */
export async function settledGameEligibleVotersByOccurrence(
  occurrences: SettledOccurrence[],
): Promise<Map<string, number>> {
  const rosters = await settledOccurrenceRosters(occurrences);
  const out = new Map<string, number>();
  for (const o of occurrences) {
    const roster = rosters.get(o.key)!;
    // Same bridge as settledGamePlayersByOccurrence: a Game with no durable
    // rows is answered from the frozen names, so the count and the player
    // lookup can never disagree about one occurrence.
    if (roster.gameId && roster.durable) {
      const voters = new Set(
        authorizedDrawnParticipants(roster, o.latestHistory?.teamsSnapshot, !!o.latestHistory?.id)
          .map((p) => p.eventPlayer.userId)
          .filter((id): id is string => !!id),
      );
      out.set(o.key, voters.size);
    } else {
      out.set(o.key, legacyEligibleVoterCount(roster.frozenExactNames, roster.linked, roster.eventRows));
    }
  }
  return out;
}

/**
 * Batched `settledGamePlayer`: the linked EventPlayer a given account played as,
 * per occurrence, without a query per game.
 */
export async function settledGamePlayersByOccurrence(
  occurrences: SettledOccurrence[],
  userId: string,
): Promise<Map<string, SettledGameEventPlayer | null>> {
  const rosters = await settledOccurrenceRosters(occurrences);
  const out = new Map<string, SettledGameEventPlayer | null>();
  if (!userId) {
    for (const o of occurrences) out.set(o.key, null);
    return out;
  }
  for (const o of occurrences) {
    const roster = rosters.get(o.key)!;
    const onTeam = roster.gameId
      ? authorizedDrawnParticipants(roster, o.latestHistory?.teamsSnapshot, !!o.latestHistory?.id)
          .find((p) => p.eventPlayer.userId === userId)?.eventPlayer
      : undefined;
    if (onTeam) {
      out.set(o.key, { id: onTeam.id, name: onTeam.name });
    } else if (roster.gameId) {
      // A Game exists: row-based truth only, never the frozen names.
      out.set(o.key, null);
    } else {
      out.set(
        o.key,
        linkedRowForSnapshotNames(roster.frozenExactNames, roster.eventRows, userId) ?? null,
      );
    }
  }
  return out;
}

/**
 * Batched `isSettledGameParticipant` (includePayments): whether a given account
 * may edit each settled occurrence, so the History list offers the edit
 * controls to exactly the accounts the PATCH endpoint accepts. Same durable-row
 * and legacy-bridge rules as the single lookup, never the self-editable name.
 */
export async function settledGameEditorsByOccurrence(
  occurrences: SettledOccurrence[],
  userId: string,
): Promise<Map<string, boolean>> {
  const rosters = await settledOccurrenceRosters(occurrences);
  const out = new Map<string, boolean>();
  if (!userId) {
    for (const o of occurrences) out.set(o.key, false);
    return out;
  }
  for (const o of occurrences) {
    const roster = rosters.get(o.key)!;
    if (roster.gameId) {
      const onTeam = authorizedDrawnParticipants(roster, o.latestHistory?.teamsSnapshot, !!o.latestHistory?.id)
        .some((p) => p.eventPlayer.userId === userId);
      const onLiveRoster = !!o.allowLiveRoster &&
        roster.participants.some((p) => p.eventPlayer.userId === userId);
      if (onTeam || onLiveRoster || roster.paymentUserIds.has(userId) || roster.payerUserIds.has(userId)) {
        out.set(o.key, true);
      } else if (o.latestHistory?.id) {
        // Settled occurrence: durable truth, never the frozen names.
        out.set(o.key, false);
      } else {
        // First save: still accepts a linked player named in the snapshot.
        out.set(
          o.key,
          !!linkedRowForSnapshotNames(roster.frozenExactNames, roster.eventRows, userId),
        );
      }
    } else {
      out.set(
        o.key,
        !!linkedRowForSnapshotNames(roster.frozenExactNames, roster.eventRows, userId),
      );
    }
  }
  return out;
}

/**
 * How many accounts can vote on the settled game: distinct linked EventPlayers
 * on its teams. Anonymous roster rows cannot vote, so they are not counted;
 * User.name never decides who is eligible.
 */
export async function settledGameEligibleVoters(
  context: Pick<SettledGameParticipantContext, "event" | "latestHistory">,
): Promise<number> {
  const counts = await settledGameEligibleVotersByOccurrence([
    { key: "occurrence", event: context.event, latestHistory: context.latestHistory },
  ]);
  return counts.get("occurrence") ?? 0;
}
