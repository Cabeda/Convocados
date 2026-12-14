import { prisma } from "./db.server";
import { MVP_VOTING_WINDOW_DAYS } from "./mvp.constants";
import { settledGameEligibleVotersByOccurrence, settledGamePlayersByOccurrence } from "./participants.server";
import { buildBallotParticipants, resolveBallotName } from "./snapshotParticipants";

export interface MvpSummary {
  mvp: { playerId: string; playerName: string; voteCount: number }[] | null;
  isVotingOpen: boolean;
  hasVoted: boolean | null;
  totalVotes: number;
  eligibleVoters: number;
  participants: { id: string; name: string; voteCount: number }[];
}

export interface MvpSummaryEntry {
  id: string;
  dateTime: Date | string;
  createdAt: Date | string;
  status: string;
  teamsSnapshot?: string | null;
}

interface MvpSummaryEvent {
  id: string;
  dateTime: Date | string;
  currentGameId?: string | null;
  durationMinutes: number | null;
  mvpEnabled: boolean | null;
}

/**
 * Batch version of GET /api/events/[id]/history/[historyId]/mvp.
 *
 * The history page renders up to `DEFAULT_PAGE_SIZE` cards, and each card used
 * to fetch its own MVP summary — an N+1 that got worse the more games an event
 * had. This computes every summary for a page in a fixed number of queries so
 * the page can ship the data with the list response instead.
 */
export async function buildMvpSummaries(
  event: MvpSummaryEvent,
  entries: MvpSummaryEntry[],
  session: { user?: { id: string; name?: string | null } } | null,
  playerNamesByEntry?: Map<string, string[]>,
): Promise<Map<string, MvpSummary>> {
  const result = new Map<string, MvpSummary>();
  if (entries.length === 0) return result;

  const ids = entries.map((e) => e.id);

  const [allVotes, latestPlayed] = await Promise.all([
    prisma.mvpVote.findMany({ where: { gameHistoryId: { in: ids } } }),
    prisma.gameHistory.findFirst({
      where: { eventId: event.id, status: "played" },
      orderBy: { dateTime: "desc" },
      select: { id: true },
    }),
  ]);
  const latestId = latestPlayed?.id ?? null;

  const votesByGame = new Map<string, typeof allVotes>();
  for (const v of allVotes) {
    const bucket = votesByGame.get(v.gameHistoryId);
    if (bucket) bucket.push(v);
    else votesByGame.set(v.gameHistoryId, [v]);
  }

  const namesByEntry = new Map<string, string[]>();
  for (const e of entries) {
    // The caller resolves who played from the Game lineup (mrcokrf9).
    namesByEntry.set(e.id, playerNamesByEntry?.get(e.id) ?? []);
  }

  // Ballot resolution runs over the event's rows in memory: an exact-name
  // fetch cannot see a case-renamed row, and a fetched subset makes a
  // case-variant namesake look uniquely matched. Scoping (exact first,
  // normalized only when the ballot itself is unambiguous) lives in
  // `resolveBallotName`/`buildBallotParticipants`, shared with GET …/mvp.
  const [players, eventPlayers] = await Promise.all([
    prisma.player.findMany({
      where: { eventId: event.id },
      select: { id: true, name: true, userId: true },
    }),
    prisma.eventPlayer.findMany({
      where: { eventId: event.id },
      select: { id: true, name: true, userId: true },
    }),
  ]);

  // Same eligible-voter seam as the post-game banner and GET …/mvp.
  const voterCountByEntry = await settledGameEligibleVotersByOccurrence(
    entries.map((e) => ({
      key: e.id,
      event: {
        id: event.id,
        dateTime: event.dateTime instanceof Date ? event.dateTime : new Date(event.dateTime),
        currentGameId: event.currentGameId ?? null,
      },
      latestHistory: {
        id: e.id,
        teamsSnapshot: e.teamsSnapshot ?? null,
        lineupNames: playerNamesByEntry?.get(e.id) ?? [],
        dateTime: e.dateTime instanceof Date ? e.dateTime : new Date(e.dateTime),
      },
    })),
  );

  const sessionUserId = session?.user?.id ?? "";
  let sessionPlayerIds: string[] = [];
  if (sessionUserId) {
    const userPlayers = await prisma.player.findMany({
      where: { eventId: event.id, userId: sessionUserId },
      select: { id: true },
    });
    sessionPlayerIds = userPlayers.map((p) => p.id);
  }

  // Whether the viewer played each game, from the same seam the vote endpoint
  // uses — not a second name match against the whole roster.
  const viewerByEntry = sessionUserId
    ? await settledGamePlayersByOccurrence(
        entries.map((e) => ({
          key: e.id,
          event: {
            id: event.id,
            dateTime: event.dateTime instanceof Date ? event.dateTime : new Date(event.dateTime),
            currentGameId: event.currentGameId ?? null,
          },
          latestHistory: {
            id: e.id,
            teamsSnapshot: e.teamsSnapshot ?? null,
            lineupNames: playerNamesByEntry?.get(e.id) ?? [],
            dateTime: e.dateTime instanceof Date ? e.dateTime : new Date(e.dateTime),
          },
        })),
        sessionUserId,
      )
    : null;

  const now = Date.now();
  for (const e of entries) {
    const votes = votesByGame.get(e.id) ?? [];
    const dateTime = e.dateTime instanceof Date ? e.dateTime : new Date(e.dateTime);
    const createdAt = e.createdAt instanceof Date ? e.createdAt : new Date(e.createdAt);
    const gameEndTime = dateTime.getTime() + (event.durationMinutes ?? 60) * 60_000;
    const gameEnded = gameEndTime <= now;
    const withinWindow = (now - createdAt.getTime()) / 86_400_000 <= MVP_VOTING_WINDOW_DAYS;
    const isLatestGame = latestId === e.id;
    const isVotingOpen =
      gameEnded && isLatestGame && withinWindow && e.status === "played" && (event.mvpEnabled ?? true);

    const names = namesByEntry.get(e.id) ?? [];
    // Participants and the winner come from one tally (stored forms —
    // Player id, EventPlayer id, name: — all land on their participant).
    const { participants, mvp } = buildBallotParticipants(names, players, eventPlayers, votes);
    // Eligible voters come from the shared seam, not a second name match.
    const eligibleVoters = voterCountByEntry.get(e.id) ?? 0;

    let hasVoted: boolean | null = null;
    const viewerPlayer = viewerByEntry?.get(e.id) ?? null;
    if (viewerPlayer) {
      let voterIds = sessionPlayerIds;
      if (voterIds.length === 0) {
        // Ballot-scoped: SAM must not inherit Sam's Player votes when only
        // Sam has a legacy Player row. A resolved row counts only when it
        // is linked to this viewer — an unlinked same-named legacy row is
        // never the stored voter id.
        const player = resolveBallotName(names, viewerPlayer.name, players, eventPlayers, true);
        if (player?.userId === sessionUserId) voterIds = [player.id];
      }
      // The vote endpoint stores a voter with no linked Player row under
      // `name:{settled name}`; check that key alongside any linked ids so
      // an unlinked same-named row cannot shadow a vote just cast (the
      // banner reads the same key).
      hasVoted = votes.some(
        (v) => voterIds.includes(v.voterPlayerId) || v.voterPlayerId === `name:${viewerPlayer.name}`,
      );
    }

    result.set(e.id, {
      mvp,
      isVotingOpen,
      hasVoted,
      totalVotes: votes.length,
      eligibleVoters,
      participants,
    });
  }

  return result;
}
