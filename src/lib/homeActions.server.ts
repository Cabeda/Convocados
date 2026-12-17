/**
 * "Needs you" — the Home action queue (ADR 0041 increment).
 *
 * A lean, batch computation of the few things the viewer personally has to act
 * on, so Home can answer "what should I do?" and not just "what do I have?".
 * Deliberately NOT built on `computePostGameStatus` (that is per-event and
 * heavy — ~8 queries); this scans a small per-category window in a handful of
 * queries and returns at most a few items.
 *
 * Task set (decision 2026-09-24):
 *  - fill_spots  — owner/admin; kickoff within 72h; at least one open spot
 *  - settle_score— owner/admin; latest game ended; no score; within 7d
 *  - pay_share   — viewer's linked balance > 0; game within 30d
 *  - vote_mvp    — player of the latest game; ended; not voted; within 7d
 *
 * Items are ordered by the deadline that closes them (soonest first) and capped.
 */
import { prisma } from "./db.server";
import { isGameEnded } from "./gameStatus";
import { getRosterCapacity } from "./roster.server";
import { settledGamePlayersByOccurrence } from "./participants.server";
import { latestPlayedOccurrenceByEvent } from "./gameOccurrences.server";

export type HomeActionType = "fill_spots" | "settle_score" | "pay_share" | "vote_mvp";

export interface HomeAction {
  type: HomeActionType;
  eventId: string;
  eventTitle: string;
  /** Kickoff of the relevant Game (ISO). */
  dateTime: string;
  timezone: string;
  /** When this task stops being relevant (ISO) — the ordering key. */
  deadline: string;
  spotsLeft?: number;
  amount?: number;
  currency?: string;
}

const HOUR = 3_600_000;
const DAY = 86_400_000;
const FILL_WINDOW_HOURS = 72;
const POST_GAME_WINDOW_DAYS = 7;
const PAY_WINDOW_DAYS = 30;
export const HOME_ACTIONS_LIMIT = 3;
const SCAN_LIMIT = 20;

export async function computeHomeActions(
  userId: string,
  now: Date = new Date(),
): Promise<HomeAction[]> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!user) return [];

  const postGameSince = new Date(now.getTime() - POST_GAME_WINDOW_DAYS * DAY);
  const paySince = new Date(now.getTime() - PAY_WINDOW_DAYS * DAY);
  const ownerOrAdmin = [{ ownerId: userId }, { admins: { some: { userId } } }];
  // A re-timed Game moves with the Event clock but leaves its GameHistory
  // behind, so the post-game window must find an event by either ledger.
  const playedInWindow = {
    OR: [
      { history: { some: { status: "played", dateTime: { gte: postGameSince } } } },
      { games: { some: { status: "played", dateTime: { gte: postGameSince } } } },
    ],
  };

  const [fillCandidates, settleCandidates, payments, voteCandidates] = await Promise.all([
    // fill_spots candidates
    prisma.event.findMany({
      where: {
        archivedAt: null,
        dateTime: { gte: now, lte: new Date(now.getTime() + FILL_WINDOW_HOURS * HOUR) },
        OR: ownerOrAdmin,
      },
      select: { id: true, title: true, dateTime: true, timezone: true, maxPlayers: true, currentGameId: true },
      orderBy: { dateTime: "asc" },
      take: SCAN_LIMIT,
    }),
    // settle_score candidates — events with a played occurrence in the window
    prisma.event.findMany({
      where: {
        archivedAt: null,
        AND: [{ OR: ownerOrAdmin }, playedInWindow],
      },
      select: { id: true, title: true, timezone: true, durationMinutes: true },
      take: SCAN_LIMIT,
    }),
    // pay_share — the viewer's unpaid shares on Games in the window
    prisma.gamePayment.findMany({
      where: {
        archivedAt: null,
        status: { in: ["pending", "sent"] },
        eventPlayer: { userId },
        game: { status: { not: "cancelled" }, dateTime: { gte: paySince, lte: now } },
      },
      select: {
        amount: true,
        game: {
          select: {
            dateTime: true,
            event: { select: { id: true, title: true, timezone: true, durationMinutes: true } },
          },
        },
      },
      take: 200,
    }),
    // vote_mvp — events with a recent played occurrence the viewer is involved in
    prisma.event.findMany({
      where: {
        archivedAt: null,
        mvpEnabled: true,
        AND: [
          {
            OR: [
              { ownerId: userId },
              { admins: { some: { userId } } },
              { eventPlayers: { some: { userId } } },
            ],
          },
          playedInWindow,
        ],
      },
      select: {
        id: true, title: true, timezone: true, durationMinutes: true,
        dateTime: true, currentGameId: true,
      },
      orderBy: { dateTime: "desc" },
      take: 50,
    }),
  ]);

  // One latest-occurrence read serves both post-game cards, so they cannot
  // disagree about which game is current or who played it.
  const latestByEvent = await latestPlayedOccurrenceByEvent(
    [...new Set([...settleCandidates, ...voteCandidates].map((e) => e.id))],
  );
  // The candidate query admits an event through either ledger, so its selected
  // occurrence can still predate the window — e.g. a recent Game with no
  // history row (games arm) whose only occurrence is a stale history. Both
  // post-game cards are window-bound; a card whose deadline is already past
  // would sort ahead of current, actionable ones. Re-apply the floor to the
  // selected occurrence once so both loops and the batched vote reads agree.
  for (const [eventId, occurrence] of latestByEvent) {
    if (occurrence.dateTime.getTime() < postGameSince.getTime()) latestByEvent.delete(eventId);
  }

  const actions: HomeAction[] = [];

  // ── fill_spots ────────────────────────────────────────────────────────────
  for (const e of fillCandidates) {
    const roster = await getRosterCapacity(e.id, e.maxPlayers, e.currentGameId);
    const spotsLeft = Math.max(0, e.maxPlayers - roster.totalCount);
    if (spotsLeft > 0) {
      actions.push({
        type: "fill_spots",
        eventId: e.id,
        eventTitle: e.title,
        dateTime: e.dateTime.toISOString(),
        timezone: e.timezone,
        deadline: e.dateTime.toISOString(),
        spotsLeft,
      });
    }
  }

  // ── settle_score ──────────────────────────────────────────────────────────
  for (const e of settleCandidates) {
    const occurrence = latestByEvent.get(e.id);
    if (!occurrence || !isGameEnded(occurrence.dateTime, e.durationMinutes, now)) continue;
    if (occurrence.hasScore) continue;
    actions.push({
      type: "settle_score",
      eventId: e.id,
      eventTitle: e.title,
      dateTime: occurrence.dateTime.toISOString(),
      timezone: e.timezone,
      deadline: new Date(occurrence.dateTime.getTime() + e.durationMinutes * 60_000 + POST_GAME_WINDOW_DAYS * DAY).toISOString(),
    });
  }

  // ── pay_share (grouped per Event) ───────────────────────────────────────────
  const payByEvent = new Map<string, { title: string; timezone: string; amount: number; kickoff: number; end: number }>();
  for (const p of payments) {
    const e = p.game.event;
    const kickoff = p.game.dateTime.getTime();
    const end = kickoff + e.durationMinutes * 60_000;
    const cur = payByEvent.get(e.id)
      ?? { title: e.title, timezone: e.timezone, amount: 0, kickoff, end };
    cur.amount += p.amount;
    if (kickoff > cur.kickoff) { cur.kickoff = kickoff; cur.end = end; }
    payByEvent.set(e.id, cur);
  }
  if (payByEvent.size > 0) {
    const costs = await prisma.eventCost.findMany({
      where: { eventId: { in: [...payByEvent.keys()] } },
      select: { eventId: true, currency: true },
    });
    const currencyByEvent = new Map(costs.map((c) => [c.eventId, c.currency]));
    for (const [eventId, v] of payByEvent) {
      actions.push({
        type: "pay_share",
        eventId,
        eventTitle: v.title,
        dateTime: new Date(v.kickoff).toISOString(),
        timezone: v.timezone,
        deadline: new Date(v.end + PAY_WINDOW_DAYS * DAY).toISOString(),
        amount: Math.round(v.amount * 100) / 100,
        currency: currencyByEvent.get(eventId) ?? "EUR",
      });
    }
  }

  // ── vote_mvp (latest played game per event only) ────────────────────────────
  const voteOccurrences = voteCandidates.flatMap((event) => {
    const occurrence = latestByEvent.get(event.id);
    return occurrence ? [{ event, occurrence }] : [];
  });
  if (voteOccurrences.length > 0) {
    const playerRows = await prisma.player.findMany({
      where: { userId, eventId: { in: voteCandidates.map((e) => e.id) } },
      select: { id: true, eventId: true },
    });
    const historyIds = [...new Set(voteOccurrences.flatMap(({ occurrence }) => occurrence.historyIds))];
    const gameIds = [
      ...new Set(voteOccurrences.map(({ occurrence }) => occurrence.gameId).filter((id): id is string => !!id)),
    ];
    // A vote on any sibling history — or stored against the resolved Game —
    // clears this occurrence's card: they are one played game.
    const votes = await prisma.mvpVote.findMany({
      where: {
        OR: [
          { gameHistoryId: { in: historyIds } },
          { gameId: { in: gameIds } },
        ],
      },
      select: { gameHistoryId: true, gameId: true, voterPlayerId: true },
    });
    // Same identity seam as the vote endpoint — resolved for the whole batch
    // instead of two queries inside the loop.
    const playerByHistory = await settledGamePlayersByOccurrence(
      voteOccurrences.map(({ event, occurrence }) => ({
        key: occurrence.history.id,
        event,
        latestHistory: occurrence.history,
      })),
      userId,
    );
    for (const { event, occurrence } of voteOccurrences) {
      if (!isGameEnded(occurrence.dateTime, event.durationMinutes, now)) continue;
      const eventPlayer = playerByHistory.get(occurrence.history.id);
      if (!eventPlayer) continue;
      const playerIds = playerRows.filter((p) => p.eventId === event.id).map((p) => p.id);
      // Both stored keys, exactly like the ballot readers: a vote cast as
      // `name:{name}` before a linked Player row existed is still this
      // viewer's vote once the row appears.
      const voterKeys = [...playerIds, `name:${eventPlayer.name}`];
      const alreadyVoted = votes.some(
        (v) =>
          voterKeys.includes(v.voterPlayerId) &&
          ((v.gameId !== null && v.gameId === occurrence.gameId) ||
            occurrence.historyIds.includes(v.gameHistoryId)),
      );
      if (alreadyVoted) continue;
      actions.push({
        type: "vote_mvp",
        eventId: event.id,
        eventTitle: event.title,
        dateTime: occurrence.dateTime.toISOString(),
        timezone: event.timezone,
        deadline: new Date(occurrence.dateTime.getTime() + event.durationMinutes * 60_000 + POST_GAME_WINDOW_DAYS * DAY).toISOString(),
      });
    }
  }

  actions.sort((a, b) => {
    const da = new Date(a.deadline).getTime();
    const db = new Date(b.deadline).getTime();
    if (da !== db) return da - db;
    return new Date(b.dateTime).getTime() - new Date(a.dateTime).getTime();
  });

  return actions.slice(0, HOME_ACTIONS_LIMIT);
}
