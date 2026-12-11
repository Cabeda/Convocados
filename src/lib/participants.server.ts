import { prisma, type Prisma } from "./db.server";
import { namesFromTeamsSnapshot, normalizeName } from "./snapshotParticipants";
import { activeParticipantsWhere } from "./activeParticipants.server";

export interface SettledGameParticipantContext {
  sessionUser: { id?: string; name?: string | null } | null;
  event: { id: string; dateTime: Date; currentGameId?: string | null };
  latestHistory: {
    /** The history row's id: present once the occurrence is settled. */
    id?: string;
    teamsSnapshot: string | null;
    dateTime: Date;
  } | null;
}

interface SettledGameEventPlayer {
  id: string;
  name: string;
}

/**
 * The Game row for the settled occurrence: the live currentGameId before a
 * reset, otherwise the one matching the latest history's dateTime. This is the
 * same occurrence rule the payment roll and roster readers use.
 */
async function settledGame(
  event: SettledGameParticipantContext["event"],
  occurrenceDt: Date,
  hasReset: boolean,
): Promise<{ id: string } | null> {
  if (!hasReset && event.currentGameId) {
    return prisma.game.findFirst({
      where: { id: event.currentGameId, eventId: event.id },
      select: { id: true },
    });
  }
  return prisma.game.findFirst({
    where: { eventId: event.id, dateTime: occurrenceDt },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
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
  const hasReset = !!latestHistory && event.dateTime.getTime() > latestHistory.dateTime.getTime();
  const game = await settledGame(event, occurrenceDt, hasReset);

  if (game) {
    const roster = await prisma.gameParticipant.findMany({
      where: activeParticipantsWhere(game.id),
      select: { team: true, eventPlayer: { select: { id: true, name: true, userId: true } } },
    });
    const onTeams = roster.find((p) => p.eventPlayer.userId === userId)?.eventPlayer;
    // Once the game has a settled lineup, the drawn teams are the authority:
    // being on the roster is not the same as having played this game. A Game's
    // durable roll — including one renamed by a claim/merge — is that lineup;
    // when the durable rows carry no team assignment, the frozen names still
    // distinguish a drawn player from a bench row.
    const playedNames = playedNamesFromDurableRoster(roster, latestHistory?.teamsSnapshot);
    if (onTeams && (playedNames.size === 0 || playedNames.has(normalizeName(onTeams.name)))) {
      return onTeams;
    }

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
  return linkedPlayerForRoster(latestHistory?.teamsSnapshot, [...eventPlayers, ...players]);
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
 * Resolve each occurrence's Game the way `settledGame` does, in one read:
 * currentGameId before a reset, otherwise the latest Game at the history's
 * dateTime.
 */
async function resolveOccurrenceGames(
  occurrences: SettledOccurrence[],
): Promise<Map<string, string | null>> {
  const currentGameIds = new Set<string>();
  const dates = new Map<string, { eventId: string; dateTime: Date }>();
  const usesCurrent = new Set<string>();
  for (const o of occurrences) {
    const hasReset = !!o.latestHistory && o.event.dateTime.getTime() > o.latestHistory.dateTime.getTime();
    if (!hasReset && o.event.currentGameId) {
      usesCurrent.add(o.key);
      currentGameIds.add(o.event.currentGameId);
    } else {
      const dateTime = o.latestHistory?.dateTime ?? o.event.dateTime;
      dates.set(`${o.event.id}:${dateTime.getTime()}`, { eventId: o.event.id, dateTime });
    }
  }

  const or: Prisma.GameWhereInput[] = [];
  if (currentGameIds.size > 0) or.push({ id: { in: [...currentGameIds] } });
  for (const { eventId, dateTime } of dates.values()) or.push({ eventId, dateTime });

  const games = or.length
    ? await prisma.game.findMany({
        where: { OR: or },
        orderBy: { createdAt: "desc" },
        select: { id: true, eventId: true, dateTime: true },
      })
    : [];
  const byId = new Map(games.map((g) => [g.id, g]));
  const byEventDate = new Map<string, string>();
  for (const g of games) {
    const key = `${g.eventId}:${g.dateTime.getTime()}`;
    if (!byEventDate.has(key)) byEventDate.set(key, g.id);
  }

  const out = new Map<string, string | null>();
  for (const o of occurrences) {
    if (usesCurrent.has(o.key)) {
      const game = o.event.currentGameId ? byId.get(o.event.currentGameId) : undefined;
      out.set(o.key, game && game.eventId === o.event.id ? game.id : null);
    } else {
      const dateTime = o.latestHistory?.dateTime ?? o.event.dateTime;
      out.set(o.key, byEventDate.get(`${o.event.id}:${dateTime.getTime()}`) ?? null);
    }
  }
  return out;
}

/**
 * The players a settled Game drew: its durable team assignments when present.
 * A Game whose rows carry no team (a live roster that was never drawn) falls
 * back to the frozen names to separate the drawn players from the bench.
 */
function playedNamesFromDurableRoster<T extends { team: string | null; eventPlayer: { name: string } }>(
  roster: T[],
  teamsSnapshot: string | null | undefined,
): Set<string> {
  const drawn = roster.filter((p) => !!p.team?.trim());
  if (drawn.length > 0) return new Set(drawn.map((p) => normalizeName(p.eventPlayer.name)));
  const names = new Set(namesFromTeamsSnapshot(teamsSnapshot).map(normalizeName));
  if (names.size > 0) return names;
  return new Set(roster.map((p) => normalizeName(p.eventPlayer.name)));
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
  const names = new Set(namesFromTeamsSnapshot(teamsSnapshot).map(normalizeName));
  if (names.size === 0) return roster.participants;
  return roster.participants.filter((p) => names.has(normalizeName(p.eventPlayer.name)));
}

function drawnFromDurableRoster<T extends { team: string | null; eventPlayer: { name: string } }>(
  roster: T[],
  teamsSnapshot: string | null | undefined,
): T[] {
  const names = playedNamesFromDurableRoster(roster, teamsSnapshot);
  if (names.size === 0) return roster;
  return roster.filter((p) => names.has(normalizeName(p.eventPlayer.name)));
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
  const frozen = new Set(namesFromTeamsSnapshot(teamsSnapshot).map(normalizeName));
  if (frozen.size === 0) return roster.participants;
  return roster.participants.filter((p) => frozen.has(normalizeName(p.eventPlayer.name)));
}

/** The frozen-name bridge to the account's linked EventPlayer, or null. */
function linkedPlayerForRoster(
  teamsSnapshot: string | null | undefined,
  linked: readonly SettledGameEventPlayer[],
): SettledGameEventPlayer | null {
  const needle = new Set(namesFromTeamsSnapshot(teamsSnapshot).map(normalizeName));
  if (needle.size === 0) return null;
  return linked.find((p) => needle.has(normalizeName(p.name))) ?? null;
}

function legacyEligibleVoterCount(
  teamsSnapshot: string | null | undefined,
  linked: readonly { name: string }[],
): number {
  const needle = new Set(namesFromTeamsSnapshot(teamsSnapshot).map(normalizeName));
  if (needle.size === 0) return 0;
  return new Set(linked.filter((p) => needle.has(normalizeName(p.name))).map((p) => normalizeName(p.name))).size;
}

interface SettledOccurrenceRoster {
  gameId: string | null;
  durable: boolean;
  participants: Array<{
    team: string | null;
    eventPlayer: { id: string; name: string; userId: string | null };
  }>;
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
    out.set(o.key, {
      gameId,
      durable: !!gameId && durable.has(gameId),
      participants: gameId ? participantsByGame.get(gameId) ?? [] : [],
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
        drawnParticipants(roster, o.latestHistory?.teamsSnapshot)
          .map((p) => p.eventPlayer.userId)
          .filter((id): id is string => !!id),
      );
      out.set(o.key, voters.size);
    } else {
      out.set(o.key, legacyEligibleVoterCount(o.latestHistory?.teamsSnapshot, roster.linked));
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
        linkedPlayerForRoster(
          o.latestHistory?.teamsSnapshot,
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
          !!linkedPlayerForRoster(
            o.latestHistory?.teamsSnapshot,
            roster.linked.filter((p) => p.userId === userId),
          ),
        );
      }
    } else {
      out.set(
        o.key,
        !!linkedPlayerForRoster(
          o.latestHistory?.teamsSnapshot,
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
