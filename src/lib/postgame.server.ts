import { prisma } from "./db.server";
import { isGameEnded } from "./gameStatus";
import { getSession, checkOwnership } from "./auth.helpers.server";
import { MVP_VOTING_WINDOW_DAYS } from "./mvp.constants";
import { isSettledGameParticipant, settledGameEligibleVoters, settledGameId, settledGamePlayer } from "./participants.server";
import { getWrapUpGameSettlement } from "./settlement.server";
import { occurrencePaymentRoll } from "./paymentRoll.server";
import { getViewerGameRank, getViewerRankStanding, type ViewerGameRank, type ViewerRankStanding } from "./seasonRank.server";
import { summarizePayments } from "./paymentSummary";
import { occurrenceRoster } from "./gameRoster.server";
import type { SnapshotTeams } from "./gameSnapshot";
import { findViewerName, isNameInList, normalizeName } from "./snapshotParticipants";
import { isLinkedOnLiveRoster, viewerRosterNames } from "./viewerIdentity.server";
import { resolvePaymentDetails } from "./paymentDetailsResolve.server";
import type { PaymentMethod } from "./paymentMethods";
import { shouldSuggestAddGames } from "./addGamesPrompt.server";

/**
 * Shared post-game wrap-up status computation.
 *
 * Consumed by:
 * - GET /api/events/:id/post-game-status (dedicated endpoint, polled live)
 * - GET /api/events/:id (embedded as `postGameStatus` so the UI can decide
 *   whether to render the post-game banner from the initial page payload
 *   instead of flashing it and hiding it after the client fetch resolves)
 */
export interface PostGameStatusPayload {
  gameEnded: boolean;
  hasScore: boolean;
  hasCost: boolean;
  allPaid: boolean;
  allComplete: boolean;
  isParticipant: boolean;
  isPlayer: boolean;
  latestHistoryId: string | null;
  /**
   * An ended one-off has no history row until its first score: the live Game to save that score on
   * (PATCH history/{id} accepts it and creates the row). Null whenever a history row exists or the game is weekly.
   */
  pendingGameId: string | null;
  paymentsSnapshot: Array<{ playerName: string; amount: number; status: string; method?: string | null }> | null;
  costCurrency: string | null;
  costAmount: number | null;
  hasPendingPastPayments: boolean;
  mvpEnabled: boolean;
  mvpComplete: boolean;
  bannerMvpComplete: boolean;
  myMvpComplete: boolean;
  paidAggregate: { paidCount: number; totalCount: number };
  scoreOne: number | null;
  scoreTwo: number | null;
  teamOneName: string;
  teamTwoName: string;
  gamePayments: Array<{ eventPlayerId: string; name: string; amount: number; status: string; isPayer: boolean }> | null;
  gameConfig: { gameId: string; mode: "tracked" | "untracked"; payerName: string | null; payerIsPlayer: boolean } | null;
  /** The viewer's Season Rank movement from this Game, when it counted. */
  seasonRank: ViewerGameRank | null;
  /**
   * The viewer's current Rank Standing in the Season covering this Game —
   * present even before the score is entered, so the banner can show the Rank
   * (and invite the score) instead of an empty section.
   */
  rankStanding: ViewerRankStanding | null;
  /**
   * True when the viewer is a debtor whose own share is already settled and who
   * is neither the receiver nor a settlement admin — the payment task is then
   * hidden for them, while the receiver/admin keep it open until everyone paid.
   */
  viewerPaymentSettled: boolean;
  /** Whether the Event already recurs — drives the post-game "make it recurring" prompt. */
  isRecurring: boolean;
  /** Kickoff of the last game (latest history row, or the ended event itself); null when there is none or it was cancelled. */
  lastGameDateTime: string | null;
  /** Which team the viewer played for in the last game (0 = score one); null when they did not play or are signed out. */
  viewerTeam: 0 | 1 | null;
  /**
   * Every name the viewer is known by on this event: the account name plus the roster names linked to their account.
   * Static for a page visit, so the 15 s poll (`light`) leaves it out and the client keeps the one it was given.
   */
  viewerNames?: string[];
  /** How many people played the last game (from its lineup snapshot); null when unknown. */
  lastGamePlayerCount: number | null;
  /** The collector has somewhere to send money to (payment methods resolve), so the card can offer "How to pay". Left out of a `light` read. */
  payerHasPaymentDetails?: boolean;
  /**
   * Where and how the collector can be paid (the same account the reminder points at), for someone who is part of the
   * game: the pay row opens it or copies it. A visitor learns only that there are some. Left out of a `light` read.
   */
  payerPaymentMethods?: PaymentMethod[];
  /**
   * Whether the recap may offer the growth prompt (#2381): the same answer Home
   * gives (`shouldSuggestAddGames`). It cannot change while the page is open, so
   * a `light` read leaves it out and the client keeps the one it was given.
   */
  suggestAddGames?: boolean;
}

export interface PostGameStatusOptions {
  /**
   * The 15 s poll. It answers every field that can change while the page is open and leaves out the
   * ones that cannot (`viewerNames`, `payerHasPaymentDetails`): the client keeps what the page load gave it.
   * The viewer's roster names are still needed to answer viewer-scoped fields (isPlayer, viewerTeam, payment
   * settled), so a light read reuses the names it remembers; a full read always looks them up afresh.
   */
  light?: boolean;
}

const VIEWER_NAMES_TTL_MS = 5 * 60_000;
const VIEWER_NAMES_MAX = 5_000;
const viewerNamesCache = new Map<string, { names: string[]; expires: number }>();

/** Forget every remembered viewer name (tests). */
export const resetViewerNamesCache = () => viewerNamesCache.clear();

/**
 * The viewer's roster names. A full read (page load, after something the viewer did) looks them up and
 * remembers them, so that is also the invalidation: a claim or a join is seen the next time the page
 * reads the event. A light read (the poll) takes the remembered names while they are fresh.
 */
async function viewerNamesFor(eventId: string, userId: string, accountName: string, light: boolean): Promise<string[]> {
  const key = `${eventId}\u0000${userId}\u0000${accountName}`;
  const now = Date.now();
  if (light) {
    const hit = viewerNamesCache.get(key);
    if (hit && hit.expires > now) return hit.names;
  }
  const names = await viewerRosterNames(eventId, { id: userId, name: accountName });
  if (viewerNamesCache.size >= VIEWER_NAMES_MAX) {
    for (const [k, v] of viewerNamesCache) if (v.expires <= now) viewerNamesCache.delete(k);
    // Still full: drop the oldest entry (a Map iterates in insertion order).
    if (viewerNamesCache.size >= VIEWER_NAMES_MAX) viewerNamesCache.delete(viewerNamesCache.keys().next().value as string);
  }
  viewerNamesCache.delete(key);
  viewerNamesCache.set(key, { names, expires: now + VIEWER_NAMES_TTL_MS });
  return names;
}

export async function computePostGameStatus(
  eventId: string,
  request: Request,
  options: PostGameStatusOptions = {},
): Promise<PostGameStatusPayload | null> {
  const light = !!options.light;
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, dateTime: true, durationMinutes: true, ownerId: true, mvpEnabled: true, teamOneName: true, teamTwoName: true, currentGameId: true, isRecurring: true },
  });

  if (!event) return null;

  const gameEnded = isGameEnded(event.dateTime, event.durationMinutes);

  // Check if the most recent game history has a score recorded
  const latestHistory = await prisma.gameHistory.findFirst({
    where: { eventId: event.id },
    orderBy: { dateTime: "desc" },
    select: { id: true, scoreOne: true, scoreTwo: true, teamsSnapshot: true, paymentsSnapshot: true, status: true, dateTime: true, createdAt: true, isFriendly: true },
  });

  // ponytail: cancelled games have no post-game actions (no score, no payments, no MVP).
  // Suppress the banner entirely when the most recent history is "cancelled".
  if (latestHistory?.status === "cancelled") {
    return {
      gameEnded: false, hasScore: false, hasCost: false, allPaid: true,
      allComplete: true, isParticipant: false, isPlayer: false, latestHistoryId: null, pendingGameId: null,
      paymentsSnapshot: null, costCurrency: null, costAmount: null,
      hasPendingPastPayments: false, mvpEnabled: false, mvpComplete: true,
      bannerMvpComplete: true, myMvpComplete: true, paidAggregate: { paidCount: 0, totalCount: 0 },
      scoreOne: null, scoreTwo: null,
      teamOneName: event.teamOneName, teamTwoName: event.teamTwoName,
      gamePayments: null, gameConfig: null, seasonRank: null,
      rankStanding: null, viewerPaymentSettled: false,
      isRecurring: event.isRecurring ?? false,
      lastGameDateTime: null, viewerTeam: null, viewerNames: [], lastGamePlayerCount: null, payerHasPaymentDetails: false,
      suggestAddGames: false,
    };
  }
  const hasScore = !!(latestHistory && latestHistory.scoreOne !== null && latestHistory.scoreTwo !== null);

  // Check payment status — the occurrence Game's GamePayment roll is the
  // durable source (ADR 0016). The frozen paymentsSnapshot is only residue
  // read when no Game exists for the occurrence.
  const eventCost = await prisma.eventCost.findUnique({
    where: { eventId: event.id },
    select: { totalAmount: true, currency: true },
  });

  // Resolve the occurrence's Game once, the same way the voter seat does, so
  // the banner's payment line and its lineup never name two occurrences. A
  // kickoff-time edit re-times the Game with the Event but leaves its
  // GameHistory behind; the played Game is the one the advance made history,
  // not the fresh next Game `currentGameId` now points at (#658).
  const occurrenceDt = latestHistory?.dateTime ?? event.dateTime;
  const settledOccurrenceGameId = latestHistory
    ? await settledGameId(event, latestHistory)
    : event.currentGameId ?? null;
  const hasResetOccurred = !!latestHistory && event.dateTime.getTime() > latestHistory.dateTime.getTime();
  // With a history row, a null resolution is the chooser's "no Game": the
  // payment line must fall back to the frozen snapshot, never resurrect an
  // excluded Game by dateTime. With no history yet the occurrence is still
  // unresolved, so an absent current Game keeps the dateTime lookup.
  const pastRoll = await occurrencePaymentRoll(
    event.id,
    occurrenceDt,
    latestHistory ? settledOccurrenceGameId : settledOccurrenceGameId ?? undefined,
  );

  let hasCost: boolean;
  let allPaid = true;
  let pastGameSource: "game" | "snapshot" | "none" = "none";

  if (pastRoll && pastRoll.length > 0) {
    pastGameSource = "game";
    hasCost = true;
    allPaid = summarizePayments(pastRoll).allPaid;
  } else if (latestHistory?.paymentsSnapshot) {
    // No Game for the occurrence (pre-ADR residue) — frozen snapshot remains
    // the only record.
    pastGameSource = "snapshot";
    hasCost = true;
    try {
      const snapshot = JSON.parse(latestHistory.paymentsSnapshot) as Array<{ status: string }>;
      allPaid = summarizePayments(snapshot).allPaid;
    } catch { /* ignore parse errors */ }
  } else {
    // No Game and no snapshot: EventCost is still the one answer the price line
    // and the wrap-up share — but only for the occurrence it belongs to. A game
    // that has ended without a roll still has a cost; after a reset the EventCost
    // belongs to the next game, so it must not fabricate one for the past game.
    hasCost = !hasResetOccurred && (eventCost?.totalAmount ?? 0) > 0;
  }

  // ─── Session-dependent flags (needed before the MVP block below) ──────
  const session = await getSession(request);

  // Whether the current user actually PLAYED the settled game (players-only).
  // Unlike isParticipant, the Owner/Admin settlement override does NOT apply —
  // MVP voting is restricted to players, so an admin who didn't play must not
  // be offered the Vote MVP task nor have the banner held open by MVP state.
  const viewerPlayer = session?.user
    ? await settledGamePlayer({ sessionUser: session.user, event, latestHistory })
    : null;
  // Display fields (viewerTeam, settled share) still read the names the account
  // is known by; only who may ACT is decided by the linked EventPlayer above.
  const viewerNames = session?.user ? await viewerNamesFor(event.id, session.user.id, session.user.name, light) : [];
  // The snapshot-only name fallback is for viewers with no linked identity
  // row in the event (legacy/residue data); an account with a linked
  // EventPlayer or Player row is placed only by the bridge's settled row, so
  // an undrawn namesake never inherits the snapshot player's team.
  const viewerIdentityCount = session?.user && !viewerPlayer
    ? (await prisma.eventPlayer.count({ where: { eventId: event.id, userId: session.user.id } }))
      + (await prisma.player.count({ where: { eventId: event.id, userId: session.user.id } }))
    : 0;
  const allowSnapshotNameFallback = !!session?.user && !viewerPlayer && viewerIdentityCount === 0;
  const lineup = latestHistory
    ? await occurrenceRoster(event.id, {
        // The banner resolves the occurrence like the voter seat does: the
        // played Game the advance made history, not the fresh next one.
        gameId: settledOccurrenceGameId,
        historyId: latestHistory.id,
        dateTime: latestHistory.dateTime,
      })
    : null;
  const playedAs = findViewerName(viewerNames, lineup?.playedNames ?? []);
  // An ended one-off has no history row until its first score: who played is who was on the live game's roster.
  const onLiveRoster = !latestHistory && gameEnded && !event.isRecurring && !!session?.user && event.currentGameId
    ? await isLinkedOnLiveRoster(event.currentGameId, session.user.id)
    : false;
  const isPlayer = !!viewerPlayer || onLiveRoster;

  // ─── MVP voting completion ──────────────────────────────────────────
  let mvpComplete = true;
  // ponytail: bannerMvpComplete uses a 24h window for banner dismissal only.
  // Full MVP voting stays open for MVP_VOTING_WINDOW_DAYS via the history page.
  let bannerMvpComplete = true;
  // The wrap-up checklist is personal: MY vote is the task, not everyone's.
  // A player who has cast their vote is done — the banner must disappear for
  // them even while other eligible voters haven't voted yet (they each keep
  // their own task). Non-players have no MVP task at all.
  let myMvpComplete = true;
  if (event.mvpEnabled && latestHistory && latestHistory.status === "played") {
    // Determine if voting window is still open
    const gameEndTime = new Date(latestHistory.dateTime.getTime() + (event.durationMinutes ?? 60) * 60_000);
    const gameHasEnded = gameEndTime <= new Date();
    const hoursSinceGameEnd = (Date.now() - gameEndTime.getTime()) / 3_600_000;
    const daysSinceCreation = (Date.now() - latestHistory.createdAt.getTime()) / 86400_000;
    const withinWindow = daysSinceCreation <= MVP_VOTING_WINDOW_DAYS;

    // Check if a newer game exists (closes voting for this one)
    const newerGame = await prisma.gameHistory.findFirst({
      where: { eventId: event.id, dateTime: { gt: latestHistory.dateTime }, status: "played" },
      select: { id: true },
    });

    const isVotingOpen = gameHasEnded && !newerGame && withinWindow;

    if (isVotingOpen) {
      // Eligible voters are the linked EventPlayers on the settled roster, so
      // User.name neither adds an outsider nor hides a linked player.
      const eligibleCount = await settledGameEligibleVoters({ event, latestHistory });

      if (eligibleCount > 0) {
        // Count votes already cast for this game
        const voteCount = await prisma.mvpVote.count({
          where: { gameHistoryId: latestHistory.id },
        });
        mvpComplete = voteCount >= eligibleCount;
      }
      // If no eligible voters (no users matched), consider MVP complete

      // Banner dismissal ceiling: all voted OR 24h since game ended
      bannerMvpComplete = mvpComplete || hoursSinceGameEnd >= 24;

      // Personal task: has THIS user voted?
      if (isPlayer && session?.user && viewerPlayer) {
        const userPlayers = await prisma.player.findMany({
          where: { eventId: event.id, userId: session.user.id },
          select: { id: true },
        });
        // mvp-vote stores this voter under a linked Player id, or under
        // the linked EventPlayer's name when they have no Player row —
        // check both keys, the same keys the ballot readers check.
        const existing = await prisma.mvpVote.findFirst({
          where: {
            gameHistoryId: latestHistory.id,
            voterPlayerId: { in: [...userPlayers.map((p) => p.id), `name:${viewerPlayer.name}`] },
          },
          select: { id: true },
        });
        const viewerVoted = !!existing;
        // After 24h the banner stops nagging even without a vote (same
        // ceiling as bannerMvpComplete); voting itself stays open on history.
        myMvpComplete = viewerVoted || hoursSinceGameEnd >= 24;
      }
    }
    // If voting is not open (window expired or newer game), both stay true
  }

  // allComplete gates banner dismissal — score + payments + MY MVP vote.
  // Personal, not global: the checklist disappears for a user once THEIR
  // tasks are done; other voters keep their own banner (24h ceiling applies).
  let allComplete = hasScore && allPaid && myMvpComplete;

  // Payment overhaul: the durable per-game payment view for the wrap-up banner.
  // When present, the banner renders these rows and settles via the settlement API.
  const wrapUpSettlement = await getWrapUpGameSettlement(event.id);

  // Check if there are unsettled payments from a past game in history,
  // even when the current event hasn't ended yet (post-reset scenario).
  // This allows the banner to show for recurring events that have already
  // reset to the next occurrence but still have unpaid past game payments.
  // Untracked games ("each one pays their own share") are settled by
  // definition, so stale legacy snapshot rows must not count as pending.
  let hasPendingPastPayments = false;
  if (!gameEnded && wrapUpSettlement?.mode !== "untracked") {
    const pendingRoll = pastRoll
      ?? (() => {
        if (!latestHistory?.paymentsSnapshot) return null;
        try {
          return JSON.parse(latestHistory.paymentsSnapshot) as Array<{ status: string }>;
        } catch {
          return null;
        }
      })();
    if (pendingRoll && pendingRoll.length > 0) {
      hasPendingPastPayments = !summarizePayments(pendingRoll).allPaid;
    }
  }

  // Build paymentsSnapshot for the banner to render inline.
  // Must match the same source used for allPaid above.
  let paymentsSnapshot: PostGameStatusPayload["paymentsSnapshot"] = null;
  let latestHistoryId: string | null = null;
  let costCurrency: string | null = null;
  let costAmount: number | null = null;

  if (eventCost) {
    costCurrency = eventCost.currency;
    costAmount = eventCost.totalAmount;
  }

  if (latestHistory) {
    latestHistoryId = latestHistory.id;
  }

  if (pastGameSource === "game" && pastRoll) {
    paymentsSnapshot = pastRoll.map((p) => ({
      playerName: p.playerName,
      amount: p.amount,
      status: p.status,
      method: p.method,
    }));
  } else if (pastGameSource === "snapshot" && latestHistory?.paymentsSnapshot) {
    try {
      paymentsSnapshot = JSON.parse(latestHistory.paymentsSnapshot);
    } catch { /* ignore */ }
  }

  // Check if the current user is a participant of the settled game.
  // Owner/Admin always count (settlement role: confirm payments, set score).
  // Otherwise use the shared settled-game participant check.
  let isParticipant = false;
  // Settlement admins (owner/admin) stay responsible for the payment task even
  // after their own share shows paid — the card must stay open until everyone
  // has paid, so their own settlement never hides it.
  let isSettlementAdmin = false;
  if (session?.user) {
    const ownership = await checkOwnership(request, event.ownerId, session, event.id);
    if (ownership?.isOwner || ownership?.isAdmin) {
      isParticipant = true;
      isSettlementAdmin = true;
    } else {
      isParticipant = await isSettledGameParticipant({
        sessionUser: session.user,
        event,
        latestHistory,
      });
    }
  }

  // Whether the current user actually PLAYED the settled game (players-only).
  // Unlike isParticipant, the Owner/Admin settlement override does NOT apply —
  // MVP voting is restricted to players, so an admin who didn't play must not
  // be offered the Vote MVP task nor have the banner held open by MVP state.
  // (Computed before the MVP block; kept here as the canonical definition.)

  // Compute aggregate payment info for social proof
  const snapshotAggregate = summarizePayments(paymentsSnapshot ?? []);
  let paidAggregate = { paidCount: snapshotAggregate.paidCount, totalCount: snapshotAggregate.totalCount };

  if (wrapUpSettlement) {
    hasCost = true;
    const wrapUpAggregate = summarizePayments(wrapUpSettlement.rows);
    allPaid = wrapUpAggregate.allPaid;
    paidAggregate = { paidCount: wrapUpAggregate.paidCount, totalCount: wrapUpAggregate.totalCount };
    // Recompute the wrap-up completion gate — allPaid may have flipped.
    allComplete = hasScore && allPaid && myMvpComplete;
  }

  // The viewer's Season Rank movement for this Game (players only). Null when
  // there is no such game, it did not count, or the viewer didn't play.
  let seasonRank: ViewerGameRank | null = null;
  if (session?.user && isPlayer && latestHistory) {
    seasonRank = await getViewerGameRank(
      event.id,
      {
        id: latestHistory.id,
        dateTime: latestHistory.dateTime,
        status: latestHistory.status,
        isFriendly: latestHistory.isFriendly,
        scoreOne: latestHistory.scoreOne,
        scoreTwo: latestHistory.scoreTwo,
      },
      playedAs ?? session.user.name,
    );
  }

  // The viewer's current Rank Standing. Unlike the movement above it does not
  // need a score, so the card can show where the player stands — and say that
  // this game is what moves it — while the score task is still pending.
  let rankStanding: ViewerRankStanding | null = null;
  if (session?.user && isPlayer && latestHistory) {
    rankStanding = await getViewerRankStanding(
      event.id,
      {
        id: latestHistory.id,
        dateTime: latestHistory.dateTime,
        isFriendly: latestHistory.isFriendly,
      },
      playedAs ?? session.user.name,
    );
  }

  // Viewer-scoped payment closure: a debtor who already paid their own share
  // has nothing left to act on. The receiver of the money and the settlement
  // admins keep the task open until every share is in.
  let viewerPaymentSettled = false;
  if (session?.user && !isSettlementAdmin) {
    const rows = wrapUpSettlement?.rows ?? [];
    const mine = rows.find((r) => isNameInList(viewerNames, r.name));
    const isReceiver = isNameInList(viewerNames, wrapUpSettlement?.payerName ?? null);
    viewerPaymentSettled = !isReceiver && !!mine && !mine.isPayer && mine.status === "paid";
  }

  // Whether the collector has somewhere to send money to: drives the card's "How to pay" link.
  // Static for a page visit, so the poll skips the lookup.
  let staticFields: { viewerNames?: string[]; payerHasPaymentDetails?: boolean; payerPaymentMethods?: PaymentMethod[]; suggestAddGames?: boolean } = {};
  if (!light) {
    const methods = await collectorPaymentMethods(event.id, wrapUpSettlement);
    staticFields = {
      viewerNames,
      payerHasPaymentDetails: methods.length > 0,
      // The growth-prompt answer Home gives (#2381), signed-in viewers only.
      suggestAddGames: session?.user ? await shouldSuggestAddGames(session.user.id) : false,
      // Only people in the game get the details themselves (the cost route gates them the same way).
      ...(isParticipant && methods.length > 0 ? { payerPaymentMethods: methods } : {}),
    };
  }

  return {
    gameEnded, hasScore, hasCost, allPaid, allComplete, isParticipant, isPlayer,
    latestHistoryId, paymentsSnapshot, costCurrency, costAmount,
    pendingGameId: !latestHistory && gameEnded && !event.isRecurring ? event.currentGameId : null,
    hasPendingPastPayments, mvpEnabled: event.mvpEnabled, mvpComplete, bannerMvpComplete,
    myMvpComplete,
    paidAggregate,
    scoreOne: latestHistory?.scoreOne ?? null,
    scoreTwo: latestHistory?.scoreTwo ?? null,
    teamOneName: event.teamOneName,
    teamTwoName: event.teamTwoName,
    gamePayments: wrapUpSettlement?.rows ?? null,
    gameConfig: wrapUpSettlement
      ? { gameId: wrapUpSettlement.gameId, mode: wrapUpSettlement.mode, payerName: wrapUpSettlement.payerName, payerIsPlayer: wrapUpSettlement.payerIsPlayer }
      : null,
    seasonRank,
    rankStanding,
    viewerPaymentSettled,
    isRecurring: event.isRecurring ?? false,
    lastGameDateTime: latestHistory
      ? latestHistory.dateTime.toISOString()
      : gameEnded ? event.dateTime.toISOString() : null,
    // The settled viewer's own roster spelling (the row that made them a
    // player) is passed separately: `viewerRosterNames` dedupes by normalized
    // name, Player rows first, so a case-renamed viewer's drawn spelling
    // (SAM) would otherwise be dropped in favour of the legacy row's (Sam),
    // and matching any listed name would place SAM on Sam's side when both
    // are drawn. Only the settled spelling places the viewer. An undrawn
    // namesake has no settled row, so nothing is added for them.
    viewerTeam: session?.user ? viewerTeamIndex(lineup?.teams ?? null, viewerNames, lineup?.playedNames ?? [], lineup?.fromGame ?? false, viewerPlayer?.name ?? null, allowSnapshotNameFallback) : null,
    lastGamePlayerCount: (lineup?.playedNames.length ?? 0) || null,
    ...staticFields,
  };
}

/** Where the collector of a tracked game can be paid. A courtesy: it never fails the status. */
async function collectorPaymentMethods(
  eventId: string,
  settlement: { mode: string; payerName: string | null; gameId: string } | null,
): Promise<PaymentMethod[]> {
  if (!settlement || settlement.mode !== "tracked" || !settlement.payerName) return [];
  try {
    return (await resolvePaymentDetails(eventId, settlement.gameId)).methods;
  } catch {
    return [];
  }
}

/**
 * The index of the team (0 = score one) whose drawn lineup contains the
 * viewer, or null. With no Game row the frozen snapshot is the only record
 * and the viewer's names match it case-insensitively, as before. With a
 * settled row (`settledName`, the viewer's drawn roster spelling) only that
 * spelling places the viewer — exact-case first, then a normalized match
 * resolving to exactly one lineup player — so a legacy spelling in `names`
 * (SAM's pre-rename `Sam` row) can never place the viewer on a drawn
 * namesake's side while `isPlayer` says he played his own. On a durable
 * Game without a settled row there is no placement at all: an undrawn
 * case-variant namesake (SAM beside drawn Sam) is not placed on Sam's side.
 */
function viewerTeamIndex(
  teams: SnapshotTeams | null,
  names: readonly string[],
  playedNames: readonly string[] = [],
  fromGame = false,
  settledName: string | null = null,
  allowSnapshotNameFallback = false,
): 0 | 1 | null {
  if (!teams) return null;
  if (settledName) {
    const exactIdx = teams.findIndex((team) => team.players.some((p) => p === settledName));
    if (exactIdx === 0 || exactIdx === 1) return exactIdx;
    if (fromGame && !playedNames.includes(settledName)) return null;
    const matches: number[] = [];
    teams.forEach((team, ti) => {
      for (const p of team.players) {
        if (normalizeName(p) === normalizeName(settledName)) matches.push(ti);
      }
    });
    return matches.length === 1 && (matches[0] === 0 || matches[0] === 1) ? matches[0] : null;
  }
  if (!fromGame && allowSnapshotNameFallback) {
    const idx = teams.findIndex((team) => team.players.some((p) => isNameInList(names, p)));
    return idx === 0 || idx === 1 ? idx : null;
  }
  return null;
}
