import type { APIRoute } from "astro";
import type { GameHistory } from "../../../../../lib/__generated__/prisma/client";
import { prisma } from "../../../../../lib/db.server";
import { processGame, recalculateAllRatings } from "../../../../../lib/elo.server";
import { computeSkillUpdates } from "../../../../../lib/skill";
import { MVP_ELO_BONUS } from "../../../../../lib/mvp.constants";
import { checkOwnership, getSession } from "../../../../../lib/auth.helpers.server";
import {
  authorizeEventMutation,
  denyMissingEventWriteScope,
  eventMutationDenied,
  hasEventPasswordAccess,
} from "../../../../../lib/eventAuthz.server";
import { computeHistoryDeltas, initialRatingsMap } from "./index";
import { canReadEventFinances, resolveCompetitiveDataAccess } from "../../../../../lib/eventReadAccess.server";
import { authenticateRequest } from "../../../../../lib/authenticate.server";
import { logEvent } from "../../../../../lib/eventLog.server";
import { createLogger } from "../../../../../lib/logger.server";
import { isSettledGameParticipant, settledGameId, settledGameIdsByOccurrence } from "../../../../../lib/participants.server";
import { isLinkedOnLiveRoster } from "../../../../../lib/viewerIdentity.server";
import { withKeyedLock } from "../../../../../lib/keyedLock";
import { getGameSettlement, syncGamePaymentsTx } from "../../../../../lib/settlement.server";
import { perPlayerShare } from "../../../../../lib/gameCost";
import { postLedgerEntry } from "../../../../../lib/ledger.server";
import { notifySeasonRankChanges } from "../../../../../lib/seasonRankNotify.server";
import { getScoringType, hasCompletedMatch, matchScoreFromSets, parseScalarScore, parseScoreSets, validateScoreSets, type SetScore } from "../../../../../lib/scoring";
import { isGameEnded } from "../../../../../lib/gameStatus";
import { loadReplayLineup } from "../../../../../lib/gameRoster.server";
import { applyTeamsToGame, applyPaymentsToGame, type SnapshotTeam, type SnapshotPayment } from "../../../../../lib/gameDualWrite.server";
import {
  currentDrawTeams,
  freshHistoryData,
  historyBodyPayments,
  historyBodyTeams,
  historyWire,
  servedPaymentsRaw,
  servedTeamsRaw,
  servedTeamsRawMap,
} from "../../../../../lib/historyWire.server";

const log = createLogger("history-patch");

/**
 * Build the GameHistory row for a "played" live Game that has no history entry
 * yet (ADR 0016). The row carries scores/names only — the frozen blobs are no
 * longer a source of truth, so a freshly created row starts with null ones.
 */
async function historyRowForGame(eventId: string, game: { id: string; dateTime: Date; status: string; scoreOne: number | null; scoreTwo: number | null; scoreSets: string | null; teamOneName: string | null; teamTwoName: string | null; isFriendly: boolean }) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { teamOneName: true, teamTwoName: true },
  });

  return freshHistoryData({
    eventId,
    dateTime: game.dateTime,
    status: "played" as const,
    scoreOne: game.scoreOne,
    scoreTwo: game.scoreTwo,
    scoreSets: game.scoreSets,
    teamOneName: game.teamOneName ?? event?.teamOneName ?? "Team 1",
    teamTwoName: game.teamTwoName ?? event?.teamTwoName ?? "Team 2",
    isFriendly: game.isFriendly,
    source: "live" as const,
    eloProcessed: false,
  });
}

/** History reads carry every editable field except the retired snapshot blobs. */
const HISTORY_READ_SELECT = {
  id: true,
  eventId: true,
  dateTime: true,
  status: true,
  scoreOne: true,
  scoreTwo: true,
  scoreSets: true,
  teamOneName: true,
  teamTwoName: true,
  createdAt: true,
  source: true,
  eloProcessed: true,
  isFriendly: true,
} as const;

/**
 * The lineups ELO processing must credit: the durable Game roll when the
 * occurrence has a Game, the frozen snapshot only for a pre-backfill row.
 * Reading the snapshot after a purge/merge credits the removed identity.
 */
async function processLineups(eventId: string, entry: { id: string; dateTime: Date }) {
  const lineup = await loadReplayLineup(eventId, { id: entry.id, dateTime: entry.dateTime });
  if (!lineup) return null;
  return lineup.map(({ name: team, players }) => ({
    team,
    players: players.map((player, order) => ({ name: player, order })),
  }));
}

// GET /api/events/[id]/history/[historyId] — single history entry
export const GET: APIRoute = async ({ params, request }) => {
  const eventId = params.id ?? "";
  const event = await prisma.event.findUnique({ where: { id: eventId } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const session = await getSession(request);
  // The paid roll (payer, shares, paid/pending) is the Event's ledger. On a
  // password-locked Event it needs the same grant as /payments and /cost; the
  // link alone is not a licence to read who paid what. Scores, rosters and
  // match events answer to the competitive-data gate, not the password, so only
  // the money fields below are gated here.
  // Resolve the caller the way /cost and /payments do, so API-key and OAuth
  // callers are judged by the same identity as the session.
  const authCtx = await authenticateRequest(request);
  const canReadFinances = await canReadEventFinances(
    request,
    event,
    authCtx?.userId ?? session?.user?.id ?? null,
  );
  // The same authorization and password seams the PATCH uses, so the read's
  // viewerCanEdit is exactly the write's answer. The PATCH requires a session
  // first, so an anonymous caller never gets the controls here either.
  const authz = session?.user ? await authorizeEventMutation(request, event, session) : null;
  const passwordHeld = !!session?.user && event.accessPassword
    ? await hasEventPasswordAccess(request, event, session)
    : false;
  const allowedBySeam = (authz?.allowed ?? false) || passwordHeld;
  // One verdict for competitive data, shared with the list, /match-stats and
  // /match-events: the goal timeline lives behind it too, because it re-derives
  // the score the owner hid.
  const competitive = await resolveCompetitiveDataAccess(event, session?.user?.id ?? null);
  const hideCompetitive = !competitive.visible;

  // Scoped to the Event whose gate was evaluated above: a foreign entry id is
  // a 404, not a read granted by an unrelated Event's finances grant.
  const gh = await prisma.gameHistory.findFirst({
    where: { id: params.historyId, eventId },
    select: HISTORY_READ_SELECT,
  });
  if (gh) {
    // The replay deltas are derived from the same durable lineups the roster
    // read serves, so a purged/merged name cannot survive in eloUpdates.
    let eloUpdates = null;
    // The occurrence's Game through the shared chooser: a kickoff edit
    // re-times the Game away from its history's dateTime, so a dateTime
    // lookup would serve a different occurrence's roll.
    const sourceGameId = await settledGameId(event, gh);
    if (!hideCompetitive) {
      const historyRows = await prisma.gameHistory.findMany({
        where: { eventId },
        orderBy: { dateTime: "asc" },
        select: { id: true, dateTime: true, status: true, scoreOne: true, scoreTwo: true, scoreSets: true, isFriendly: true },
      });
      const gameIdByHistory = await settledGameIdsByOccurrence(
        historyRows.map((h) => ({
          key: h.id,
          event,
          latestHistory: { id: h.id, dateTime: h.dateTime },
        })),
      );
      const served = await servedTeamsRawMap(
        eventId,
        historyRows.map((h) => ({ key: h.id, gameId: gameIdByHistory.get(h.id) ?? null, dateTime: h.dateTime })),
      );
      eloUpdates = computeHistoryDeltas(
        historyRows.map((h) => ({ ...h, legacyTeamsRaw: served.get(h.id) ?? null })),
        await initialRatingsMap(eventId),
      ).get(gh.id) ?? null;
    }
    // Resolve the source Game (same occurrence) so payments read from the
    // durable GamePayment rows, never from a frozen blob.
    const sourceGame = sourceGameId
      ? await prisma.game.findFirst({
          where: { id: sourceGameId, eventId },
          select: { id: true, status: true },
        })
      : null;
    const paymentConfig = sourceGame?.status === "played" && canReadFinances
      ? await getGameSettlement(eventId, sourceGame.id)
      : null;
    const paymentsRaw = canReadFinances ? servedPaymentsRaw(paymentConfig) : null;
    // A Game is the durable occurrence: its roll is the lineup, including an
    // empty one left by a purge/merge. A pre-Game legacy row has no roll.
    const teamsRaw = await servedTeamsRaw(eventId, {
      gameId: sourceGame?.id ?? null,
      dateTime: gh.dateTime,
    });
    const wire = historyWire(teamsRaw, paymentsRaw);

    // Goal timeline (ADR 0039). Set-based sports have no goals, and the hidden
    // competitive data includes it: the goals re-derive the score.
    const matchEvents = hideCompetitive || getScoringType(event.sport) === "tennis"
      ? []
      : await prisma.matchEvent.findMany({
          where: { gameHistoryId: gh.id },
          select: {
            id: true,
            type: true,
            team: true,
            minute: true,
            count: true,
            ownGoal: true,
            penalty: true,
            scorerName: true,
            assistName: true,
          },
          orderBy: [{ minute: "asc" }, { createdAt: "asc" }],
        });

    const isParticipant = !!session?.user && await isSettledGameParticipant({
      sessionUser: session.user,
      event,
      latestHistory: gh,
    });
    const viewerCanEdit = allowedBySeam || (isParticipant && !event.accessPassword);

    return Response.json({
      id: gh.id,
      eventId: gh.eventId,
      dateTime: gh.dateTime.toISOString(),
      status: gh.status,
      viewerCanEdit,
      scoreOne: hideCompetitive ? null : gh.scoreOne,
      scoreTwo: hideCompetitive ? null : gh.scoreTwo,
      scoreSets: hideCompetitive ? null : parseScoreSets(gh.scoreSets),
      scoringType: getScoringType(event.sport),
      teamOneName: gh.teamOneName,
      teamTwoName: gh.teamTwoName,
      ...wire,
      paymentConfig,
      createdAt: gh.createdAt.toISOString(),
      source: gh.source,
      // Kept in sync with the list endpoint: the card needs this to decide
      // between the "Approve ELO" button and the approved state. Omitting it
      // made every historical game look unapproved, so the button appeared to
      // do nothing.
      eloProcessed: gh.eloProcessed,
      eloUpdates,
      isFriendly: gh.isFriendly,
      matchEvents,
    });
  }

  const game = await prisma.game.findFirst({
    where: { id: params.historyId, eventId },
  });
  if (game && game.status === "played") {
    // Payments come from the game's settlement rows (who actually paid).
    const paymentConfig = canReadFinances ? await getGameSettlement(eventId, game.id) : null;
    const paymentsRaw = canReadFinances ? servedPaymentsRaw(paymentConfig) : null;
    // The Game's durable roll is the lineup (an empty roll stays empty).
    const teamsRaw = await servedTeamsRaw(eventId, { gameId: game.id, dateTime: game.dateTime });
    const wire = historyWire(teamsRaw, paymentsRaw);
    // A played Game with no history row yet is the recap's first save: the
    // PATCH also accepts a linked player on the live roster, drawn or not.
    const isParticipant = !!session?.user && (
      await isSettledGameParticipant({
        sessionUser: session.user,
        event,
        latestHistory: { dateTime: game.dateTime },
      }) ||
      await isLinkedOnLiveRoster(game.id, session.user.id)
    );
    const viewerCanEdit = allowedBySeam || (isParticipant && !event.accessPassword);
    return Response.json({
      id: game.id,
      eventId,
      dateTime: game.dateTime.toISOString(),
      status: "played",
      viewerCanEdit,
      scoreOne: hideCompetitive ? null : game.scoreOne,
      scoreTwo: hideCompetitive ? null : game.scoreTwo,
      scoreSets: hideCompetitive ? null : parseScoreSets(game.scoreSets),
      scoringType: getScoringType(event.sport),
      teamOneName: game.teamOneName ?? event.teamOneName ?? "Team 1",
      teamTwoName: game.teamTwoName ?? event.teamTwoName ?? "Team 2",
      ...wire,
      paymentConfig,
      createdAt: game.createdAt.toISOString(),
      source: "live",
      eloUpdates: null,
      isFriendly: game.isFriendly,
    });
  }

  return Response.json({ error: "Not found." }, { status: 404 });
};

/**
 * The snapshots a PATCH response may serve for one occurrence: the same
 * projection as GET — the durable roll when a Game exists (frozen only
 * pre-Game) and payments finance-gated from the durable settlement. Spreading
 * the raw row would serve the purged/merged-away name back in client state.
 */
async function servedPatchWire(
  eventId: string,
  occurrence: { dateTime: Date },
  mirrorGameId: string | null | undefined,
  canReadFinances: boolean,
) {
  // An explicit null mirror/chooser result is a resolved no-Game: only an
  // absent argument may fall back to the dateTime pairing, or the PATCH
  // response would resurrect a Game the chooser excluded.
  const sourceGame = mirrorGameId
    ? await prisma.game.findFirst({ where: { id: mirrorGameId, eventId }, select: { id: true, status: true } })
    : mirrorGameId === undefined
      ? await prisma.game.findFirst({ where: { eventId, dateTime: occurrence.dateTime }, orderBy: { createdAt: "desc" }, select: { id: true, status: true } })
      : null;
  const paymentConfig = sourceGame?.status === "played" && canReadFinances
    ? await getGameSettlement(eventId, sourceGame.id)
    : null;
  const paymentsRaw = canReadFinances ? servedPaymentsRaw(paymentConfig) : null;
  const teamsRaw = await servedTeamsRaw(eventId, {
    gameId: sourceGame?.id ?? null,
    dateTime: occurrence.dateTime,
  });
  return historyWire(teamsRaw, paymentsRaw);
}

/** The columns a history PATCH may still set on the history row itself. */
type HistoryPatch = Partial<Pick<GameHistory, "status" | "scoreOne" | "scoreTwo" | "scoreSets" | "isFriendly">>;

/**
 * The occurrence's history row, created with `data` when it has none. One step per occurrence: the
 * check and the create run in one transaction behind a per-occurrence lock, so two saves at once make
 * one row, and a failed write leaves none.
 */
function createHistoryOnce(eventId: string, data: Omit<GameHistory, "id" | "createdAt">): Promise<{ row: GameHistory; created: boolean }> {
  return withKeyedLock(`history:${eventId}:${data.dateTime.getTime()}`, () =>
    prisma.$transaction(async (tx) => {
      const existing = await tx.gameHistory.findFirst({ where: { eventId, dateTime: data.dateTime } });
      if (existing) return { row: existing, created: false };
      return { row: await tx.gameHistory.create({ data }), created: true };
    }),
  );
}

// PATCH /api/events/[id]/history/[historyId]
export const PATCH: APIRoute = async ({ params, request }) => {
  const event = await prisma.event.findUnique({ where: { id: params.id } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  // Require authentication for all history edits
  const session = await getSession(request);
  if (!session?.user) {
    return Response.json({ error: "Authentication required." }, { status: 401 });
  }

  // Resolve the entry read-only first: a denied caller must not materialise a
  // snapshot, because that create is the write the password gate protects.
  let entry: GameHistory | null = await prisma.gameHistory.findUnique({
    where: { id: params.historyId, eventId: params.id },
  });

  // Owner/admin/invite/password-cookie are settled by the seam. The #658
  // participant allowance survives only while the Event is unlocked: on a
  // password-locked Event a participant holds no capability the Event accepted.
  const authz = await authorizeEventMutation(request, event, session);
  const { isOwner, isAdmin } = authz;
  const passwordHeld = event.accessPassword
    ? await hasEventPasswordAccess(request, event, session)
    : false;

  // ADR 0016: a "played" live Game may not yet have a GameHistory snapshot
  // (e.g. the game just ended but the recurrence reset hasn't run, or the
  // history entry was loaded directly). The score/teams are edited through the same path, on a row
  // made from that Game. The row is NOT made here: `lazyGame` marks it as still to create, `entry` is
  // what it will hold, and `ensureEntry` writes it only once the caller is authorized and the body valid.
  let historyId = params.historyId;
  let lazyGame: { id: string; dateTime: Date } | null = null;
  if (!entry) {
    const game = await prisma.game.findUnique({
      where: { id: params.historyId, eventId: params.id },
    });
    // A one-off that has ended never gets a reset, so its live Game stays "upcoming" and no history row is ever made.
    // The first score creates it (the recap's inline "Add the score" saves on the live Game's id).
    const endedOneOff = !!game && !event.isRecurring && event.currentGameId === game.id && isGameEnded(event.dateTime, event.durationMinutes);
    if (game && (game.status === "played" || endedOneOff)) {
      // The occurrence may already have its row (a second save on the same live Game id): edit that one.
      entry = await prisma.gameHistory.findFirst({ where: { eventId: params.id, dateTime: game.dateTime } });
      if (entry) {
        historyId = entry.id;
      } else {
        lazyGame = game;
        entry = { id: "", createdAt: new Date(), ...(await historyRowForGame(params.id ?? "", game)) };
      }
    }
  }
  if (!entry) return Response.json({ error: "Not found." }, { status: 404 });

  // The row as it stood before this save: the first-score notification fires on the no-score → score transition.
  let before: GameHistory = entry;
  /** Make the row if it is still to be made (idempotent), writing `patch` into it in the same step. */
  const ensureEntry = async (patch: HistoryPatch = {}) => {
    if (!lazyGame || !entry) return;
    const game = lazyGame;
    const { id: _id, createdAt: _createdAt, ...snap } = entry;
    const { row, created } = await createHistoryOnce(params.id ?? "", { ...snap, ...patch });
    if (!created) before = row; // another save made it first: this one edits theirs
    entry = row;
    historyId = row.id;
    lazyGame = null;
    // The first save materialises the current draw onto the Game (not into a
    // history blob), so later reads and the edit seat use the durable roll.
    if (created) {
      const draw = await currentDrawTeams(params.id ?? "");
      if (draw) await applyTeamsToGame({ id: game.id, eventId: params.id ?? "", dateTime: game.dateTime }, draw);
    }
  };

  // Allow owner, admin, or any player who participated in the settled game.
  // Participants are matched against this game's teams AND payment roll (the
  // same rule the post-game banner uses), with a fallback to the played Game's
  // participants when no snapshot has materialised yet. Claiming a spot in a
  // later game does NOT grant edit rights (issue #658).
  // The FIRST save of a game with no row yet also counts the live roster (the recap offers the score
  // to exactly those players, drawn into a team or not) — by linked userId only.
  const isParticipant = (await isSettledGameParticipant({
    sessionUser: session.user,
    event,
    latestHistory: entry,
  })) || (!!lazyGame && !isOwner && !isAdmin && await isLinkedOnLiveRoster(lazyGame.id, session.user.id));

  // The seam plus the password decide first; the participant allowance only
  // applies on an unlocked Event, where the Event accepted that capability.
  if (!authz.allowed && !passwordHeld && !(isParticipant && !event.accessPassword)) {
    return eventMutationDenied(
      event.accessPassword ? { ...authz, reason: "password_required" } : authz,
      "Only the event owner or a participant can edit this.",
    );
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (!body || typeof body !== "object") return Response.json({ error: "Invalid JSON body." }, { status: 400 });

  // Dual-write target: the occurrence Game (ADR 0016), resolved through the
  // same chooser that granted the seat above — permission is not target row.
  // A latest-created-at-dateTime mirror would write this occurrence's score,
  // teams and payments onto a successor Game re-timed onto the same time.
  // Resolved once so the isFriendly early-return, the cost edit and the main
  // score/status/teams path below all mirror onto the same row, and the
  // response projection serves that row (explicit null = resolved no-Game).
  const chooserGameId = lazyGame ? lazyGame.id : await settledGameId(event, entry);
  const mirrorGame = chooserGameId
    ? await prisma.game.findUnique({
        where: { id: chooserGameId, eventId: params.id ?? "" },
        select: { id: true, eventId: true, dateTime: true, paymentMode: true },
      })
    : null;

  // The finance gate GET applies, short-circuited for the owner/admin the
  // mutation seam already resolved (they always pass it).
  const servedFor = async (row: GameHistory) =>
    servedPatchWire(
      params.id!,
      row,
      chooserGameId,
      isOwner || isAdmin || await canReadEventFinances(request, event, session.user.id),
    );

  // Handle isFriendly toggle — owner/admin only
  if (typeof body.isFriendly === "boolean") {
    if (!isOwner && !isAdmin) {
      return Response.json({ error: "Only the event owner or admin can toggle friendly." }, { status: 403 });
    }
    await ensureEntry({ isFriendly: body.isFriendly });
    const updated = await prisma.gameHistory.update({
      where: { id: historyId },
      data: { isFriendly: body.isFriendly },
    });
    if (mirrorGame) {
      await prisma.game.update({
        where: { id: mirrorGame.id },
        data: { isFriendly: body.isFriendly },
      });
    }

    // If toggling off friendly on a processed game, or on for an unprocessed one, recalculate ELO
    if (entry.eloProcessed && body.isFriendly) {
      // Was competitive + processed → now friendly: recalculate to exclude this game
      await recalculateAllRatings(params.id!);
    } else if (!body.isFriendly && !entry.eloProcessed && entry.scoreOne !== null && entry.scoreTwo !== null) {
      // Was friendly → now competitive with score: process ELO from the
      // durable lineup, never the frozen snapshot a purge/merge left behind.
      const teams = await processLineups(params.id!, entry);
      if (teams) await processGame(params.id!, entry.id, teams, entry.scoreOne, entry.scoreTwo);
    }

    const served = await servedFor(updated);
    return Response.json({
      ...updated,
      ...served,
      id: params.historyId, // ponytail: use original requested id so client can match state
      scoreSets: parseScoreSets(updated.scoreSets),
      scoringType: getScoringType(event.sport),
      dateTime: updated.dateTime.toISOString(),
      createdAt: updated.createdAt.toISOString(),
      isFriendly: updated.isFriendly,
      viewerCanEdit: true,
      eloUpdates: null,
    });
  }

  // Settling the game (score, who paid) is shared between admins, the players
  // who played in it, and a caller holding the password. On an unlocked Event
  // the #658 participant allowance is preserved; unrelated users are blocked.
  const canSettle = isOwner || isAdmin || passwordHeld || isParticipant;
  const incomingTeams = historyBodyTeams(body);
  const incomingPayments = historyBodyPayments(body);
  if (incomingPayments !== undefined && !canSettle) {
    return Response.json({ error: "Only the event owner, admin, or a participant can edit payments." }, { status: 403 });
  }
  if (incomingTeams !== undefined && !canSettle) {
    return Response.json({ error: "Only the event owner, admin, or a participant can edit teams." }, { status: 403 });
  }

  // ADR 0019: Handle per-game cost edit on a past game
  if (body.costTotalAmount !== undefined) {
    if (!isOwner && !isAdmin) {
      return Response.json({ error: "Only the event owner or admin can edit game cost." }, { status: 403 });
    }

    const newTotal = Number(body.costTotalAmount);
    if (!newTotal || newTotal <= 0) {
      return Response.json({ error: "costTotalAmount must be a positive number." }, { status: 400 });
    }
    const costCurrency = String(body.costCurrency ?? "EUR").trim().slice(0, 10) || "EUR";
    await ensureEntry();

    // The occurrence Game is the chooser-resolved mirror above, never a
    // by-historyId guess at a same-time successor.
    const game = mirrorGame;

    // Determine old share amount from existing payments
    const eventCost = await prisma.eventCost.findUnique({
      where: { eventId: params.id },
      include: { payments: true },
    });

    // Get player list from the served lineup (durable roll when a Game
    // exists), never the frozen snapshot: a cost edit after a purge must not
    // recreate the removed player's legacy payment row.
    let playerNames: string[] = [];
    const servedTeams = await servedTeamsRaw(params.id!, {
      gameId: mirrorGame?.id ?? null,
      dateTime: entry.dateTime,
    });
    if (servedTeams) {
      try {
        const teams = JSON.parse(servedTeams) as Array<{ players: Array<{ name: string }> }>;
        playerNames = teams.flatMap((t) => t.players.map((p) => p.name));
      } catch { /* skip */ }
    }

    // Per-player share = total / required playing slots (maxPlayers), NOT the
    // roster size in the snapshot — the per-player price is fixed for the event.
    const newShare = perPlayerShare(newTotal, event.maxPlayers);
    const newShareCents = Math.round(newShare * 100);

    // Update Game.costTotalAmount if this is a Game-backed entry
    if (game) {
      await prisma.$transaction(async (tx) => {
        await tx.game.update({
          where: { id: game.id },
          data: { costTotalAmount: newTotal, costCurrency },
        });

        // ADR 0019: reconcile every player this game charges, whether their
        // rows are `per_game_share` or `cost_adjustment`. Branching on the
        // row reason left a mixed game's corrections-only players un-repriced,
        // and a second identical edit doubled the debt.
        const chargeRows = await tx.walletTransaction.findMany({
          where: { eventId: params.id, eventInstanceId: game.id, reason: { in: ["per_game_share", "cost_adjustment"] } },
          select: { userId: true, direction: true, amountCents: true },
        });
        const netByUser = new Map<string, number>();
        for (const row of chargeRows) {
          const signed = row.direction === "debit" ? row.amountCents : -row.amountCents;
          netByUser.set(row.userId, (netByUser.get(row.userId) ?? 0) + signed);
        }

        // Who this game charges: its active roll, plus anyone still carrying a
        // positive net from an earlier charge. A removed player (archived roll,
        // net zero) is left alone.
        const roll = await tx.gamePayment.findMany({
          where: { gameId: game.id, archivedAt: null },
          select: { eventPlayer: { select: { userId: true } } },
        });
        const targets = new Set<string>();
        for (const row of roll) if (row.eventPlayer.userId) targets.add(row.eventPlayer.userId);
        for (const [userId, net] of netByUser) if (net > 0) targets.add(userId);

        for (const userId of targets) {
          const currentCents = netByUser.get(userId) ?? 0;
          const delta = newShareCents - currentCents;
          if (delta === 0) continue;
          // A player with no charge and no active seat was never part of this game.
          if (currentCents <= 0 && !roll.some((r) => r.eventPlayer.userId === userId)) continue;
          await postLedgerEntry({
            eventId: params.id!,
            userId,
            amountCents: Math.abs(delta),
            currency: costCurrency,
            direction: delta > 0 ? "debit" : "credit",
            reason: "cost_adjustment",
            eventInstanceId: game.id,
            markedById: session.user.id,
          }, tx);
        }

        // Update GamePayment rows
        const gamePayments = await tx.gamePayment.findMany({ where: { gameId: game.id } });
        for (const gp of gamePayments) {
          await tx.gamePayment.update({ where: { id: gp.id }, data: { amount: newShare } });
        }
      });
    }

    // Update PlayerPayment rows (legacy/dual-write compat)
    if (eventCost && playerNames.length > 0) {
      for (const name of playerNames) {
        await prisma.playerPayment.upsert({
          where: { eventCostId_playerName: { eventCostId: eventCost.id, playerName: name } },
          create: { eventCostId: eventCost.id, playerName: name, amount: newShare },
          update: { amount: newShare },
        });
      }
    }

    // The GamePayment roll above is authoritative for the new amount; the
    // history row's frozen blob is deliberately left untouched.

    logEvent(params.id ?? "", "history_cost_updated", session.user.name ?? session.user.email ?? "Unknown", session.user.id, {
      historyId: entry.id, date: entry.dateTime.toISOString().slice(0, 10), newTotal, newShare,
    });

    const refreshed = await prisma.gameHistory.findUnique({ where: { id: historyId } });
    const served = await servedFor(refreshed!);
    return Response.json({
      ...refreshed,
      ...served,
      id: params.historyId,
      scoreSets: parseScoreSets(refreshed!.scoreSets),
      scoringType: getScoringType(event.sport),
      dateTime: refreshed!.dateTime.toISOString(),
      createdAt: refreshed!.createdAt.toISOString(),
      costUpdated: true,
      viewerCanEdit: true,
      eloUpdates: null,
    });
  }

  const status = ["played", "cancelled"].includes(body.status) ? body.status : undefined;
  const scoreSetsProvided = body.scoreSets !== undefined;
  let scoreOne: number | null | undefined;
  let scoreTwo: number | null | undefined;
  let scoreSets: string | null | undefined;
  let clearStructuredScore = false;

  if (scoreSetsProvided) {
    if (getScoringType(event.sport) !== "tennis") {
      return Response.json({ error: "scoreSets are only supported for tennis and padel events." }, { status: 400 });
    }
    if (body.scoreSets === null) {
      scoreOne = null;
      scoreTwo = null;
      scoreSets = null;
    } else {
      const scoreSetErrors = validateScoreSets(body.scoreSets);
      if (scoreSetErrors.length > 0) return Response.json({ error: scoreSetErrors[0] }, { status: 400 });
      const parsedSets = body.scoreSets as SetScore[];
      const matchScore = matchScoreFromSets(parsedSets);
      const hasCompleted = hasCompletedMatch(parsedSets);
      scoreOne = hasCompleted ? matchScore.teamOne : null;
      scoreTwo = hasCompleted ? matchScore.teamTwo : null;
      scoreSets = JSON.stringify(parsedSets);
    }
  } else {
    if (body.scoreOne !== undefined) {
      scoreOne = parseScalarScore(body.scoreOne);
      if (scoreOne === undefined) return Response.json({ error: "Scores must be non-negative integers." }, { status: 400 });
    }
    if (body.scoreTwo !== undefined) {
      scoreTwo = parseScalarScore(body.scoreTwo);
      if (scoreTwo === undefined) return Response.json({ error: "Scores must be non-negative integers." }, { status: 400 });
    }
    clearStructuredScore = body.scoreOne !== undefined || body.scoreTwo !== undefined;
  }
  // The teams/payments edit writes the durable Game roll, never the history
  // blob. An explicit null clears nothing (same as the old null blob).
  const teams = incomingTeams !== undefined && incomingTeams !== null
    ? (Array.isArray(incomingTeams) ? incomingTeams as SnapshotTeam[] : null)
    : undefined;
  if (teams === null || (teams && (teams.length !== 2 || teams.some((t) => !t?.team || !Array.isArray(t.players))))) {
    return Response.json({ error: "teams must contain exactly 2 teams with players." }, { status: 400 });
  }
  const payments = incomingPayments !== undefined && incomingPayments !== null
    ? (Array.isArray(incomingPayments) ? incomingPayments as SnapshotPayment[] : null)
    : undefined;
  if (payments === null && incomingPayments !== null) {
    return Response.json({ error: "payments must be an array." }, { status: 400 });
  }

  const patch: HistoryPatch = {
    ...(status !== undefined && { status }),
    ...(scoreOne !== undefined && { scoreOne: isNaN(scoreOne as number) ? null : scoreOne }),
    ...(scoreTwo !== undefined && { scoreTwo: isNaN(scoreTwo as number) ? null : scoreTwo }),
    ...(scoreSetsProvided && { scoreSets }),
    ...(clearStructuredScore && { scoreSets: null }),
  };

  // Everything above is checked: only now does the first save make the row, with the patch in it.
  await ensureEntry(patch);

  const updated = await prisma.$transaction(async (tx) => {
    const entryAfter = await tx.gameHistory.update({ where: { id: historyId }, data: patch });

    // Dual-write the occurrence data to the Game model (ADR 0016) so readers
    // that migrated off GameHistory never see a stale score/status/roster.
    let targetGameId = mirrorGame?.id ?? null;
    if (!targetGameId && (teams || payments)) {
      // A pre-Game legacy row materialises its occurrence Game on its first
      // teams/payments edit: there is no durable roll to write into yet.
      const created = await tx.game.create({
        data: {
          eventId: params.id ?? "",
          dateTime: entryAfter.dateTime,
          status: entryAfter.status === "played" ? "played" : "cancelled",
          scoreOne: entryAfter.scoreOne,
          scoreTwo: entryAfter.scoreTwo,
          scoreSets: entryAfter.scoreSets,
          teamOneName: entryAfter.teamOneName,
          teamTwoName: entryAfter.teamTwoName,
          isFriendly: entryAfter.isFriendly,
          source: "historical",
          eloProcessed: entryAfter.eloProcessed,
        },
      });
      targetGameId = created.id;
    }
    if (targetGameId) {
      const scoreChanged =
        status !== undefined ||
        scoreOne !== undefined ||
        scoreTwo !== undefined ||
        scoreSetsProvided ||
        clearStructuredScore;
      if (scoreChanged) {
        await tx.game.update({
          where: { id: targetGameId },
          data: {
            ...(status !== undefined && { status }),
            ...(scoreOne !== undefined && { scoreOne: isNaN(scoreOne as number) ? null : scoreOne }),
            ...(scoreTwo !== undefined && { scoreTwo: isNaN(scoreTwo as number) ? null : scoreTwo }),
            ...(scoreSetsProvided && { scoreSets }),
            ...(clearStructuredScore && { scoreSets: null }),
          },
        });
      }
      if (teams) {
        await applyTeamsToGame(
          { id: targetGameId, eventId: params.id ?? "", dateTime: entryAfter.dateTime },
          teams,
          tx,
        );
        // Keep the durable payment roll aligned with the lineup this edit just
        // wrote. A team move can leave a player's GameParticipant order past the
        // bench; without a re-sync their GamePayment row stays stale or archived
        // even though they played.
        await syncGamePaymentsTx(tx, targetGameId, params.id ?? "");
      }
      if (payments) {
        await applyPaymentsToGame({ id: targetGameId }, payments, params.id ?? "", tx);
      }
    }

    return entryAfter;
  });

  // Log activity for each type of change
  const actor = session.user.name ?? session.user.email ?? "Unknown";
  const actorId = session.user.id;
  const historyDate = entry.dateTime.toISOString().slice(0, 10);

  if (scoreOne !== undefined || scoreTwo !== undefined || scoreSetsProvided) {
    logEvent((params.id ?? ""), "history_score_updated", actor, actorId, {
      historyId: entry.id, date: historyDate,
      scoreOne: updated.scoreOne, scoreTwo: updated.scoreTwo,
      scoreSets: parseScoreSets(updated.scoreSets),
    });
  }
  if (teams) {
    logEvent((params.id ?? ""), "history_teams_updated", actor, actorId, {
      historyId: entry.id, date: historyDate,
    });

    // Auto-update live event payments to reflect the new player list
    const eventCost = await prisma.eventCost.findUnique({
      where: { eventId: params.id },
      include: { payments: true },
    });
    if (eventCost) {
      try {
        const newPlayerNames = teams.flatMap((t) => (t.players ?? []).map((p) => p.name ?? ""));
        // Per-player share = total / required playing slots (maxPlayers), NOT
        // the roster size in the new teams — the per-player price is fixed.
        const share = perPlayerShare(eventCost.totalAmount, event.maxPlayers);

        // Upsert payments for current players
        for (const name of newPlayerNames) {
          await prisma.playerPayment.upsert({
            where: { eventCostId_playerName: { eventCostId: eventCost.id, playerName: name } },
            create: { eventCostId: eventCost.id, playerName: name, amount: share },
            update: { amount: share },
          });
        }

        // Remove payments for players no longer in teams
        const activeNames = new Set(newPlayerNames);
        await prisma.playerPayment.deleteMany({
          where: {
            eventCostId: eventCost.id,
            playerName: { notIn: [...activeNames] },
          },
        });
      } catch (err) {
        log.error(`Failed to auto-sync payments after team update: eventId=${params.id} historyId=${historyId} error=${String(err)}`);
      }
    }
  }
  if (status !== undefined) {
    logEvent((params.id ?? ""), "history_status_updated", actor, actorId, {
      historyId: entry.id, date: historyDate, status: updated.status,
    });
  }
  if (payments) {
    logEvent((params.id ?? ""), "history_payments_updated", actor, actorId, {
      historyId: entry.id, date: historyDate,
    });
  }

  // Trigger ELO DB update when scores are saved for the first time
  const finalScoreOne = updated.scoreOne;
  const finalScoreTwo = updated.scoreTwo;
  if (
    updated.status === "played" &&
    finalScoreOne !== null &&
    finalScoreTwo !== null &&
    !updated.eloProcessed
  ) {
    try {
      // The durable Game lineup is the authority; the frozen snapshot is only
      // the fallback for an occurrence that has no Game yet.
      const teams = await processLineups(params.id ?? "", updated);
      if (teams) await processGame((params.id ?? ""), updated.id, teams, finalScoreOne, finalScoreTwo);
    } catch { /* ELO processing is best-effort */ }
  }

  // Recalculate all ratings when teams or scores change on an already-processed game
  if (
    updated.eloProcessed &&
    (!!teams || scoreOne !== undefined || scoreTwo !== undefined || scoreSetsProvided)
  ) {
    try {
      await recalculateAllRatings((params.id ?? ""));
    } catch { /* recalculation is best-effort */ }
  }

  // Always compute ELO deltas for display (even if already processed)
  let eloUpdates = null;
  if (
    updated.status === "played" &&
    finalScoreOne !== null &&
    finalScoreTwo !== null
  ) {
    try {
      const snapshot = await processLineups(params.id ?? "", updated);
      if (!snapshot) throw new Error("no lineup");
      const ratings = await prisma.playerRating.findMany({ where: { eventId: params.id } });
      const playerInfos = ratings.map((r) => ({
        name: r.name,
        rating: r.rating,
        gamesPlayed: r.gamesPlayed,
        mu: r.ratingMu ?? undefined,
        sigma: r.ratingSigma ?? undefined,
      }));
      eloUpdates = computeSkillUpdates(playerInfos, snapshot, finalScoreOne, finalScoreTwo)
        .map((u) => ({ name: u.name, delta: u.delta }));

      // Add MVP ELO bonus to displayed deltas
      if (event.mvpEloEnabled) {
        const votes = await prisma.mvpVote.findMany({
          where: { gameHistoryId: historyId },
          select: { votedForName: true },
        });
        if (votes.length > 0) {
          const tally = new Map<string, number>();
          for (const v of votes) {
            tally.set(v.votedForName, (tally.get(v.votedForName) ?? 0) + 1);
          }
          const maxVotes = Math.max(...tally.values());
          const mvpNames = new Set(
            Array.from(tally.entries())
              .filter(([, count]) => count === maxVotes)
              .map(([name]) => name),
          );
          for (const u of eloUpdates) {
            if (mvpNames.has(u.name)) {
              u.delta += MVP_ELO_BONUS;
            }
          }
        }
      }
    } catch { /* best-effort */ }
  }

  // ADR 0031: when this save is the transition from "no score" to a complete
  // score, push each account-linked player who played their Season Rank
  // movement. The transition is the de-dup guard: re-saving a score leaves it
  // set, so a Game notifies a player at most once. Fire-and-forget: never
  // blocks the response and never throws.
  const hadNoScore = before.scoreOne === null || before.scoreTwo === null;
  const nowScored = updated.scoreOne !== null && updated.scoreTwo !== null;
  const served = await servedFor(updated);
  if (hadNoScore && nowScored && updated.status === "played") {
    void notifySeasonRankChanges(params.id ?? "", {
      dateTime: updated.dateTime,
      status: updated.status,
      isFriendly: updated.isFriendly,
      scoreOne: updated.scoreOne,
      scoreTwo: updated.scoreTwo,
      teams: served.teams,
    });
  }

  return Response.json({
    ...updated,
    ...served,
    id: params.historyId, // ponytail: use original requested id so client can match state
    scoreSets: parseScoreSets(updated.scoreSets),
    scoringType: getScoringType(event.sport),
    dateTime: updated.dateTime.toISOString(),
    createdAt: updated.createdAt.toISOString(),
    viewerCanEdit: true,
    eloUpdates,
  });
};

// DELETE /api/events/[id]/history/[historyId] — owner/admin only
export const DELETE: APIRoute = async ({ params, request }) => {
  const event = await prisma.event.findUnique({ where: { id: params.id } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const scopeDenied = await denyMissingEventWriteScope(request);
  if (scopeDenied) return scopeDenied;

  const session = await getSession(request);
  if (!session?.user) {
    return Response.json({ error: "Authentication required." }, { status: 401 });
  }

  const { isOwner, isAdmin } = await checkOwnership(request, event.ownerId, session, params.id);
  if (!isOwner && !isAdmin) {
    return Response.json({ error: "Only the event owner or admin can delete history entries." }, { status: 403 });
  }

  let entry = await prisma.gameHistory.findUnique({
    where: { id: params.historyId, eventId: params.id },
  });
  let deleteHistoryId = params.historyId;

  // ADR 0016: a "played" live Game may not yet have a GameHistory snapshot.
  // Materialise one, then delete it. The source Game keeps its "played" status
  // so it can be re-derived on demand — marking it "cancelled" would be wrong
  // (cancelled means a skipped game) and would leak into the post-game banner
  // and ELO skip filters.
  if (!entry) {
    const game = await prisma.game.findUnique({
      where: { id: params.historyId, eventId: params.id },
    });
    if (game && game.status === "played") {
      const snap = await historyRowForGame(params.id ?? "", game);
      entry = await prisma.gameHistory.create({ data: snap });
      deleteHistoryId = entry.id;
    }
  }
  if (!entry) return Response.json({ error: "Not found." }, { status: 404 });

  // If ELO was already processed, recalculate ratings after deletion
  const needsRecalc = entry.eloProcessed;

  await prisma.gameHistory.delete({ where: { id: deleteHistoryId } });

  if (needsRecalc) {
    await recalculateAllRatings((params.id ?? ""));
  }

  const actor = session.user.name ?? session.user.email ?? "Unknown";
  logEvent((params.id ?? ""), "history_status_updated", actor, session.user.id, {
    historyId: deleteHistoryId,
    action: "deleted",
  });

  return new Response(null, { status: 204 });
};
