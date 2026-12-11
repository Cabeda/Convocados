import { prisma, type Prisma } from "./db.server";
import { namesFromTeamsSnapshot, normalizeName } from "./snapshotParticipants";
import { activeParticipantsWhere } from "./activeParticipants.server";
import { occurrenceRoster } from "./gameRoster.server";
import { parseTeamsSnapshot } from "./gameSnapshot";

export interface SettledGameParticipantContext {
  sessionUser: { id?: string; name?: string | null } | null;
  event: { id: string; dateTime: Date; currentGameId?: string | null };
  latestHistory: {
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
}

const OCCURRENCE_GAME_SELECT = { id: true, eventId: true, dateTime: true, createdAt: true, status: true } as const;

interface OccurrenceHistoryRow {
  id: string;
  eventId?: string;
  dateTime: Date;
  createdAt: Date;
}

const OCCURRENCE_HISTORY_SELECT = { id: true, dateTime: true, createdAt: true } as const;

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
 * the next occurrence, so the moved Game is the single Game in that
 * interval, never the fresh next Game. Never adopt a Game the occurrence
 * did not point to (issue #658): the current Game is adopted only while no
 * snapshot history was materialised after this occurrence's own history,
 * which is what an advance past it looks like. Every other attribution
 * stays on the frozen-snapshot bridge.
 */
function chooseOccurrenceGame(
  event: SettledGameParticipantContext["event"],
  occurrenceDt: Date,
  games: readonly OccurrenceGameRow[],
  histories: readonly OccurrenceHistoryRow[],
  occurrenceHistory: OccurrenceHistoryRow | null,
): string | null {
  const forEvent = games.filter((g) => g.eventId === event.id);
  const occurrenceCreatedAt = occurrenceHistory?.createdAt ?? null;
  const atOccurrence = forEvent
    .filter((g) => g.dateTime.getTime() === occurrenceDt.getTime())
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (atOccurrence) return atOccurrence.id;

  // Backward re-timing first: an occurrence whose kickoff was edited earlier
  // owns the single Game between the previous occurrence and its own time. A
  // later occurrence's Game is NOT in that interval, so this can never steal
  // one — and doing it before the forward branch stops THIS occurrence's
  // re-timed Game from being missed when the series has since advanced
  // (issue #2260).
  const cutoff = prevHistoryCutoff(histories, occurrenceDt, occurrenceCreatedAt);
  const movedBackward = forEvent.filter(
    (g) => g.dateTime.getTime() > cutoff && g.dateTime.getTime() < occurrenceDt.getTime(),
  );
  if (movedBackward.length === 1) return movedBackward[0].id;
  if (movedBackward.length > 1) return null;

  // Forward re-timing: after the series advances, the advance's own outgoing
  // snapshot is a LATER history than this occurrence, so a guard placed above
  // this branch would null the chooser before the moved Game (single Game in
  // (occurrence, current event time)) is ever considered. The interval is
  // exclusive of the current Game's time, so an older normal history still
  // cannot adopt the next occurrence's Game (issue #658).
  const movedForward = forEvent.filter(
    (g) =>
      g.dateTime.getTime() > occurrenceDt.getTime() &&
      g.dateTime.getTime() < event.dateTime.getTime(),
  );
  if (movedForward.length === 1) {
    // Never cross an intervening played occurrence: a snapshot-only
    // predecessor whose own later history sits before the moved Game is an
    // orphaned row, not the drifted one.
    const movedAt = movedForward[0].dateTime.getTime();
    const intervening = histories.some(
      (h) => h.dateTime.getTime() > occurrenceDt.getTime() && h.dateTime.getTime() < movedAt,
    );
    return intervening ? null : movedForward[0].id;
  }
  // More than one Game between the history and the current occurrence: the
  // history cannot be attributed to one of them, so stay on the snapshot bridge.
  if (movedForward.length > 1) return null;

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
  const cutoff = prevHistoryCutoff(histories, occurrenceDt, occurrenceHistory?.createdAt ?? null);
  const games = await prisma.game.findMany({
    where: {
      eventId: event.id,
      OR: [
        { dateTime: occurrenceDt },
        ...(occurrenceDt.getTime() < event.dateTime.getTime()
          ? [{ dateTime: { gt: occurrenceDt, lt: event.dateTime } }]
          : []),
        ...(cutoff !== -Infinity
          ? [{ dateTime: { gt: new Date(cutoff), lt: occurrenceDt } }]
          : [{ dateTime: { lt: occurrenceDt } }]),
        ...(event.currentGameId ? [{ id: event.currentGameId }] : []),
      ],
    },
    select: OCCURRENCE_GAME_SELECT,
  });
  const id = chooseOccurrenceGame(event, occurrenceDt, games, histories, occurrenceHistory);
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
 * Whether the occurrence already has durable roster/payment rows. Only when it
 * has none may the frozen names bridge a legacy row to the linked account.
 */
async function hasDurableRows(gameId: string): Promise<boolean> {
  const onTeams = await prisma.gameParticipant.findFirst({
    where: activeParticipantsWhere(gameId),
    select: { id: true },
  });
  if (onTeams) return true;

  const onRoll = await prisma.gamePayment.findFirst({
    where: { gameId, archivedAt: null },
    select: { id: true },
  });
  if (onRoll) return true;

  const payer = await prisma.game.findFirst({
    where: { id: gameId, payerEventPlayerId: { not: null } },
    select: { id: true },
  });
  return !!payer;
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
    // Row-based seat, identical predicate to the batched seats
    // (drawnParticipants): the viewer's own participant row must be among
    // the drawn rows — carrying a team when any side is assigned, else
    // matching the complete frozen lineup. A normalized-name collision
    // (Sam drawn, SAM undrawn on another account) must not admit the
    // undrawn account by name string.
    const gameParticipants = await prisma.gameParticipant.findMany({
      where: activeParticipantsWhere(game.id),
      select: { team: true, eventPlayer: { select: { id: true, name: true, userId: true } } },
    });
    const frozen = latestHistory?.lineupNames
      ?? parseTeamsSnapshot(latestHistory?.teamsSnapshot ?? null)?.flatMap((t) => t.players) ?? [];
    const drawn = drawnParticipants({
      participants: gameParticipants,
      frozenNames: new Set(frozen.map(normalizeName)),
    } as SettledOccurrenceRoster);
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

  // Only a legacy occurrence with no durable rows at all may bridge through
  // the frozen names. When durable rows exist, a name in a stale snapshot must
  // not override the roster: an absent player is absent, not re-authorized.
  if (game && (await hasDurableRows(game.id))) return null;

  // Legacy rows with no durable link: match the frozen roster names to a row
  // this account is linked to (EventPlayer, or the legacy roster Player), then
  // trust only that row's userId — never the self-editable User.name.
  const [eventPlayers, players] = await Promise.all([
    prisma.eventPlayer.findMany({
      where: { eventId: event.id, userId },
      select: { id: true, name: true },
    }),
    prisma.player.findMany({
      where: { eventId: event.id, userId },
      select: { id: true, name: true },
    }),
  ]);
  const legacyNames = new Set(
    (await occurrenceRoster(event.id, {
      gameId: game?.id ?? null,
      historyId: latestHistory?.id,
      dateTime: occurrenceDt,
      teamsSnapshot: latestHistory?.teamsSnapshot,
    })).playedNames.map(normalizeName),
  );
  return linkedPlayerForNames(legacyNames, [...eventPlayers, ...players]);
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
  const currentGameIds = new Set<string>();
  const eventIds = new Set<string>();
  for (const o of occurrences) {
    eventIds.add(o.event.id);
    if (o.event.currentGameId) currentGameIds.add(o.event.currentGameId);
  }

  const histories = eventIds.size > 0
    ? await prisma.gameHistory.findMany({
        where: { eventId: { in: [...eventIds] } },
        select: { id: true, eventId: true, dateTime: true, createdAt: true },
      })
    : [];
  const historiesByEvent = new Map<string, OccurrenceHistoryRow[]>();
  for (const h of histories) {
    const list = historiesByEvent.get(h.eventId) ?? [];
    list.push(h);
    historiesByEvent.set(h.eventId, list);
  }

  const or: Prisma.GameWhereInput[] = [];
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
    or.push({ eventId: o.event.id, dateTime });
    if (dateTime.getTime() < o.event.dateTime.getTime()) {
      or.push({ eventId: o.event.id, dateTime: { gt: dateTime, lt: o.event.dateTime } });
    }
    const cutoff = prevHistoryCutoff(rows, dateTime, occurrenceHistory?.createdAt ?? null);
    if (cutoff !== -Infinity) {
      or.push({ eventId: o.event.id, dateTime: { gt: new Date(cutoff), lt: dateTime } });
    } else {
      or.push({ eventId: o.event.id, dateTime: { lt: dateTime } });
    }
  }
  if (currentGameIds.size > 0) or.push({ id: { in: [...currentGameIds] } });

  const games = or.length
    ? await prisma.game.findMany({
        where: { OR: or },
        select: OCCURRENCE_GAME_SELECT,
      })
    : [];

  const out = new Map<string, string | null>();
  for (const o of occurrences) {
    const dateTime = o.latestHistory?.dateTime ?? o.event.dateTime;
    out.set(o.key, chooseOccurrenceGame(
      o.event,
      dateTime,
      games,
      historiesByEvent.get(o.event.id) ?? [],
      occurrenceRows.get(o.key) ?? null,
    ));
  }
  return out;
}

/**
 * The participants actually drawn into the settled teams. The durable
 * `GameParticipant.team` assignment is the lineup; only a legacy occurrence
 * whose teams were never written through to the Game falls back to the frozen
 * roster names. Being on the roster is not the same as having played.
 */
function drawnParticipants(
  roster: SettledOccurrenceRoster,
): SettledOccurrenceRoster["participants"] {
  const onTeams = roster.participants.filter((p) => !!p.team?.trim());
  if (onTeams.length > 0) return onTeams;
  if (roster.participants.length === 0) return roster.participants;
  // No side was assigned: a *complete* frozen lineup still names who played,
  // a partial one cannot — the same rule `occurrenceRoster.playedNames`
  // applies, so the batched seat and the single seat cannot disagree.
  if (roster.frozenNames.size === 0) return roster.participants;
  return roster.participants.filter((p) => roster.frozenNames.has(normalizeName(p.eventPlayer.name)));
}

/** The frozen-name bridge to the account's linked EventPlayer, or null. */
function linkedPlayerForNames(
  needle: ReadonlySet<string>,
  linked: readonly SettledGameEventPlayer[],
): SettledGameEventPlayer | null {
  if (needle.size === 0) return null;
  return linked.find((p) => needle.has(normalizeName(p.name))) ?? null;
}

function legacyEligibleVoterCount(
  linked: readonly { name: string }[],
  needle: ReadonlySet<string>,
): number {
  if (needle.size === 0) return 0;
  return new Set(linked.filter((p) => needle.has(normalizeName(p.name))).map((p) => normalizeName(p.name))).size;
}

interface SettledOccurrenceRoster {
  gameId: string | null;
  durable: boolean;
  participants: Array<{ team: string | null; eventPlayer: { id: string; name: string; userId: string | null } }>;
  /** The frozen roster names of this occurrence, when no durable side was drawn. */
  legacyNames: Set<string>;
  /** Complete frozen-lineup names (or the caller's lineup), for the no-side fallback. */
  frozenNames: Set<string>;
  linked: Array<{ id: string; name: string; userId: string | null }>;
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
  for (const p of [...linkedEvents, ...linkedPlayers]) {
    const list = linkedByEvent.get(p.eventId) ?? [];
    list.push({ id: p.id, name: p.name, userId: p.userId });
    linkedByEvent.set(p.eventId, list);
  }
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
    const legacy = o.latestHistory?.lineupNames
      ?? namesFromTeamsSnapshot(o.latestHistory?.teamsSnapshot);
    const frozen = o.latestHistory?.lineupNames
      ?? parseTeamsSnapshot(o.latestHistory?.teamsSnapshot ?? null)?.flatMap((t) => t.players) ?? [];
    out.set(o.key, {
      gameId,
      durable: !!gameId && durable.has(gameId),
      participants: gameId ? participantsByGame.get(gameId) ?? [] : [],
      legacyNames: new Set(legacy.map(normalizeName)),
      frozenNames: new Set(frozen.map(normalizeName)),
      linked: linkedByEvent.get(o.event.id) ?? [],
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
        drawnParticipants(roster)
          .map((p) => p.eventPlayer.userId)
          .filter((id): id is string => !!id),
      );
      out.set(o.key, voters.size);
    } else {
      out.set(o.key, legacyEligibleVoterCount(roster.linked, roster.legacyNames));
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
      ? drawnParticipants(roster)
          .find((p) => p.eventPlayer.userId === userId)?.eventPlayer
      : undefined;
    if (onTeam) {
      out.set(o.key, { id: onTeam.id, name: onTeam.name });
    } else if (roster.gameId && roster.durable) {
      out.set(o.key, null);
    } else {
      out.set(
        o.key,
        linkedPlayerForNames(
          roster.legacyNames,
          roster.linked.filter((p) => p.userId === userId),
        ),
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
      const onTeam = drawnParticipants(roster)
        .some((p) => p.eventPlayer.userId === userId);
      const onLiveRoster = !!o.allowLiveRoster &&
        roster.participants.some((p) => p.eventPlayer.userId === userId);
      if (onTeam || onLiveRoster || roster.paymentUserIds.has(userId) || roster.payerUserIds.has(userId)) {
        out.set(o.key, true);
      } else if (roster.durable) {
        out.set(o.key, false);
      } else {
        out.set(
          o.key,
          !!linkedPlayerForNames(
            roster.legacyNames,
            roster.linked.filter((p) => p.userId === userId),
          ),
        );
      }
    } else {
      out.set(
        o.key,
        !!linkedPlayerForNames(
          roster.legacyNames,
          roster.linked.filter((p) => p.userId === userId),
        ),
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
