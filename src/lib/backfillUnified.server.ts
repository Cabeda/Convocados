import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "./db.server";
import { withKeyedLock } from "./keyedLock";

/**
 * A Prisma client or an interactive-transaction handle. The expand step runs
 * both from the cron route (client) and in-path from the identity edits that
 * need durable occurrence rows (callers already hold a transaction).
 */
export type BackfillDb = Prisma.TransactionClient | PrismaClient;

/**
 * Migrate the legacy snapshot model into the durable Game model (expand phase).
 *
 * For every GameHistory row, ensure the equivalent occurrence exists as a
 * `Game` and populate the durable rows that replace the two JSON blobs:
 *   - teamsSnapshot  → GameParticipant.team / .slot (+ Game formations)
 *   - paymentsSnapshot → GamePayment
 *   - MvpVote.gameHistoryId → MvpVote.gameId
 *
 * Idempotent and safe to re-run: a `Game` is matched by (eventId, dateTime) and
 * reused, participants are upserted, existing `GamePayment` rows always win
 * (the live settlement is authoritative), and MvpVote rows are linked only once.
 *
 * An existing `Game` is the durable occurrence: its snapshot is residue. The
 * expand may refresh rows that already exist, but it never creates an identity,
 * participant or payment from the snapshot. Otherwise the next claim, merge,
 * purge or cron expand would resurrect a merged or purged name.
 *
 * The GameHistory row itself is left intact — this is the expand half of an
 * expand/contract migration, so both models stay readable until readers move.
 */

interface SnapshotTeam {
  team?: string;
  formation?: string | null;
  players?: Array<{ name?: string; order?: number; slot?: number | null }>;
}

interface SnapshotPayment {
  playerName?: string;
  amount?: number;
  status?: string;
  method?: string | null;
}

export interface BackfillUnifiedResult {
  historiesScanned: number;
  gamesCreated: number;
  gamesReused: number;
  participantsUpserted: number;
  paymentsCreated: number;
  paymentsSkipped: number;
  votesLinked: number;
}

function emptyResult(): BackfillUnifiedResult {
  return {
    historiesScanned: 0,
    gamesCreated: 0,
    gamesReused: 0,
    participantsUpserted: 0,
    paymentsCreated: 0,
    paymentsSkipped: 0,
    votesLinked: 0,
  };
}

function addResult(target: BackfillUnifiedResult, source: BackfillUnifiedResult): void {
  target.historiesScanned += source.historiesScanned;
  target.gamesCreated += source.gamesCreated;
  target.gamesReused += source.gamesReused;
  target.participantsUpserted += source.participantsUpserted;
  target.paymentsCreated += source.paymentsCreated;
  target.paymentsSkipped += source.paymentsSkipped;
  target.votesLinked += source.votesLinked;
}

function isNil(value: unknown): value is null | undefined {
  return value === null || value === undefined;
}

function parseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function ensureEventPlayer(db: BackfillDb, eventId: string, name: string): Promise<string> {
  const trimmed = name.trim();
  const ep = await db.eventPlayer.upsert({
    where: { eventId_name: { eventId, name: trimmed } },
    create: { eventId, name: trimmed },
    update: {},
  });
  return ep.id;
}

async function findEventPlayerId(db: BackfillDb, eventId: string, name: string): Promise<string | null> {
  const ep = await db.eventPlayer.findUnique({
    where: { eventId_name: { eventId, name: name.trim() } },
    select: { id: true },
  });
  return ep?.id ?? null;
}

interface HistoryRow {
  id: string;
  eventId: string;
  dateTime: Date;
  createdAt: Date;
  status: string;
  source: string;
  scoreOne: number | null;
  scoreTwo: number | null;
  scoreSets: string | null;
  isFriendly: boolean;
  eloProcessed: boolean;
  teamOneName: string;
  teamTwoName: string;
  teamsSnapshot: string | null;
  paymentsSnapshot: string | null;
}

async function backfillHistory(history: HistoryRow, result: BackfillUnifiedResult, db: BackfillDb): Promise<void> {
  const teams = parseJson<SnapshotTeam[]>(history.teamsSnapshot) ?? [];
  const payments = parseJson<SnapshotPayment[]>(history.paymentsSnapshot) ?? [];

  const formationFor = (teamName: string): string | null => {
    const needle = teamName.trim().toLowerCase();
    const match = teams.find((t) => (t.team ?? "").trim().toLowerCase() === needle);
    return match?.formation ?? null;
  };

  // 1. Resolve or create the occurrence. A live played Game already exists for
  //    live histories; historical backfills have none.
  let game = await db.game.findFirst({
    where: { eventId: history.eventId, dateTime: history.dateTime },
    orderBy: { createdAt: "desc" },
  });
  // Captured before the create below: a pre-existing Game means the occurrence
  // already has a durable home and the snapshot must not seed it.
  const gameExisted = game !== null;

  if (!game) {
    game = await db.game.create({
      data: {
        eventId: history.eventId,
        dateTime: history.dateTime,
        // The Game stands in for this history's occurrence, so it carries
        // the history's creation time — the live order (Game before its
        // played history) the occurrence chooser reads — not backfill time.
        createdAt: history.createdAt,
        status: history.status === "cancelled" ? "cancelled" : "played",
        source: history.source,
        scoreOne: history.scoreOne,
        scoreTwo: history.scoreTwo,
        scoreSets: history.scoreSets,
        isFriendly: history.isFriendly,
        eloProcessed: history.eloProcessed,
        teamOneName: history.teamOneName,
        teamTwoName: history.teamTwoName,
        teamOneFormation: formationFor(history.teamOneName),
        teamTwoFormation: formationFor(history.teamTwoName),
      },
    });
    result.gamesCreated++;
  } else {
    result.gamesReused++;
    // Fill only what the live Game is missing — never overwrite authoritative
    // live data with a stale snapshot.
    const patch: Record<string, unknown> = {};
    if (isNil(game.scoreOne) && !isNil(history.scoreOne)) patch.scoreOne = history.scoreOne;
    if (isNil(game.scoreTwo) && !isNil(history.scoreTwo)) patch.scoreTwo = history.scoreTwo;
    if (isNil(game.scoreSets) && !isNil(history.scoreSets)) patch.scoreSets = history.scoreSets;
    if (isNil(game.teamOneName) && history.teamOneName) patch.teamOneName = history.teamOneName;
    if (isNil(game.teamTwoName) && history.teamTwoName) patch.teamTwoName = history.teamTwoName;
    if (isNil(game.teamOneFormation)) patch.teamOneFormation = formationFor(history.teamOneName);
    if (isNil(game.teamTwoFormation)) patch.teamTwoFormation = formationFor(history.teamTwoName);
    if (Object.keys(patch).length > 0) {
      game = await db.game.update({ where: { id: game.id }, data: patch });
    }
  }

  // An existing Game is the durable occurrence, so its roll is authoritative
  // even when empty — the state a purge/merge of the last player leaves. Never
  // add a participant/payment from the snapshot to a Game that already exists:
  // that is how a purged or merged-away name would come back on the next expand
  // (including when the same display name returns as a fresh RSVP/claim).
  const hasDurableRoster = gameExisted;

  // 2. Roster: teamsSnapshot → GameParticipant(team, slot, order).
  if (teams.length > 0) {
    // Whether the durable roll already has a drawn lineup, judged BEFORE this
    // expand refreshes anything: a team-null row there is bench, and the
    // frozen snapshot must not promote it to drawn (the read seams exclude
    // bench exactly this way). An all-teamless roll is the pre-sync draw and
    // still takes its teams from the snapshot.
    let durableHasDrawn = false;
    if (gameExisted) {
      const durableRows = await db.gameParticipant.findMany({
        where: { gameId: game.id, archivedAt: null, status: { not: "pending" } },
        select: { team: true },
      });
      durableHasDrawn = durableRows.some((row) => row.team?.trim());
    }
    let fallbackOrder = 0;
    for (const team of teams) {
      for (const player of team.players ?? []) {
        const name = player.name?.trim();
        if (!name) continue;
        // On an existing Game the snapshot may refresh a row that is already
        // there, but a name whose identity was erased must stay erased.
        const eventPlayerId = gameExisted
          ? await findEventPlayerId(db, history.eventId, name)
          : await ensureEventPlayer(db, history.eventId, name);
        if (!eventPlayerId) continue;
        const existing = await db.gameParticipant.findUnique({
          where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId } },
          select: { id: true, team: true },
        });
        if (!existing && hasDurableRoster) continue;
        // Bench stays bench: never refresh a team onto an existing team-null
        // row when the durable roll already drew its teammates.
        const preserveBenchTeam =
          !!existing && !existing.team?.trim() && durableHasDrawn;
        await db.gameParticipant.upsert({
          where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId } },
          create: {
            gameId: game.id,
            eventPlayerId,
            order: player.order ?? fallbackOrder,
            team: team.team ?? null,
            slot: player.slot ?? null,
            status: "active",
          },
          update: {
            ...(preserveBenchTeam ? {} : { team: team.team ?? null }),
            slot: player.slot ?? null,
            ...(!isNil(player.order) ? { order: player.order } : {}),
          },
        });
        fallbackOrder++;
        result.participantsUpserted++;
      }
    }
  }

  // 3. Payments: paymentsSnapshot → GamePayment. Existing (live settlement)
  //    rows always win; we never overwrite what the group already settled.
  if (payments.length > 0 && game.paymentMode !== "untracked") {
    for (const entry of payments) {
      const name = entry.playerName?.trim();
      if (!name) continue;
      const eventPlayerId = gameExisted
        ? await findEventPlayerId(db, history.eventId, name)
        : await ensureEventPlayer(db, history.eventId, name);
      if (!eventPlayerId) continue;
      const existing = await db.gamePayment.findUnique({
        where: { gameId_eventPlayerId: { gameId: game.id, eventPlayerId } },
      });
      if (existing) {
        result.paymentsSkipped++;
        continue;
      }
      if (hasDurableRoster) continue;
      await db.gamePayment.create({
        data: {
          gameId: game.id,
          eventPlayerId,
          playerName: name,
          amount: entry.amount ?? 0,
          status: entry.status ?? "pending",
          method: entry.method ?? null,
        },
      });
      result.paymentsCreated++;
    }
  }

  // 4. Link MVP votes to their Game. Historical votes carry no paidAt/markedBy
  //    fidelity loss — MvpVote only stores the identity references.
  const linked = await db.mvpVote.updateMany({
    where: { gameHistoryId: history.id, gameId: null },
    data: { gameId: game.id },
  });
  result.votesLinked += linked.count;
}

/**
 * Backfill the whole database, or a single event when `eventId` is given.
 * Returns counters for logging/verification.
 */
export async function backfillUnifiedModel(
  opts: { eventId?: string; onProgress?: (done: number, total: number) => void } = {},
  db: BackfillDb = prisma,
): Promise<BackfillUnifiedResult> {
  // The expand is now on request paths (claim/merge/purge), not only the
  // scheduled cron. Its find-then-create needs to be serialised per Event, or
  // two callers can each create a Game for one occurrence.
  if (opts.eventId) {
    return withKeyedLock(`backfill:${opts.eventId}`, () => runBackfill(opts, db));
  }

  // Full sweep (cron/script without an eventId): process each Event under its
  // own per-event lock, exactly as a request-path expand for that Event does.
  // A separate sweep-wide key would not serialise against those callers, and
  // both could create a Game for one occurrence. The snapshot below is taken
  // outside the locks, but the Game find-or-create happens inside them (in
  // backfillHistory), so a concurrent per-event expand is still honoured.
  const histories = await fetchHistories(db);
  const byEvent = new Map<string, HistoryRow[]>();
  for (const history of histories) {
    const group = byEvent.get(history.eventId);
    if (group) group.push(history);
    else byEvent.set(history.eventId, [history]);
  }

  const result = emptyResult();
  let done = 0;
  for (const [eventId, eventHistories] of byEvent) {
    const perEvent = await withKeyedLock(`backfill:${eventId}`, () =>
      processHistories(eventHistories, db, opts.onProgress
        ? () => { done++; opts.onProgress?.(done, histories.length); }
        : undefined),
    );
    addResult(result, perEvent);
  }

  return result;
}

async function fetchHistories(db: BackfillDb, eventId?: string): Promise<HistoryRow[]> {
  return db.gameHistory.findMany({
    where: eventId ? { eventId } : {},
    orderBy: { dateTime: "asc" },
    select: {
      id: true, eventId: true, dateTime: true, createdAt: true, status: true, source: true,
      scoreOne: true, scoreTwo: true, scoreSets: true, isFriendly: true,
      eloProcessed: true, teamOneName: true, teamTwoName: true,
      teamsSnapshot: true, paymentsSnapshot: true,
    },
  });
}

async function processHistories(
  histories: HistoryRow[],
  db: BackfillDb,
  onProgress?: (done: number, total: number) => void,
): Promise<BackfillUnifiedResult> {
  const result = emptyResult();
  result.historiesScanned = histories.length;

  let done = 0;
  for (const history of histories) {
    await backfillHistory(history, result, db);
    done++;
    onProgress?.(done, histories.length);
  }

  return result;
}

async function runBackfill(
  opts: { eventId?: string; onProgress?: (done: number, total: number) => void },
  db: BackfillDb,
): Promise<BackfillUnifiedResult> {
  const histories = await fetchHistories(db, opts.eventId);
  return processHistories(histories, db, opts.onProgress);
}
