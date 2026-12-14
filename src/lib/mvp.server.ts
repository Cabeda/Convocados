import { prisma } from "./db.server";
import { MVP_VOTING_WINDOW_DAYS } from "./mvp.constants";
import { settledGameEligibleVotersByOccurrence, settledGamePlayersByOccurrence } from "./participants.server";
import { normalizeName } from "./snapshotParticipants";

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
  const allNames = new Set<string>();
  for (const e of entries) {
    // The caller resolves who played from the Game lineup (mrcokrf9).
    const names = playerNamesByEntry?.get(e.id) ?? [];
    namesByEntry.set(e.id, names);
    for (const n of names) allNames.add(n);
  }
  const nameList = [...allNames];

  const players = nameList.length
    ? await prisma.player.findMany({
        where: { eventId: event.id, name: { in: nameList } },
        select: { id: true, name: true },
      })
    : [];
  // Vote rows are keyed by the endpoint's resolution (Player id, else
  // EventPlayer id, else name:) — resolve both or tallies for
  // EventPlayer-only participants land on no ballot entry. Resolution is
  // exact-case first, normalized only when it resolves to exactly one row:
  // a lowercase-keyed map collapses two drawn case-variant participants
  // (Sam, SAM) into one entry carrying the merged tally.
  const byExactAndUnique = <T extends { id: string; name: string }>(rows: T[]) => {
    const exact = new Map(rows.map((p) => [p.name, p]));
    const counts = new Map<string, number>();
    for (const p of rows) counts.set(normalizeName(p.name), (counts.get(normalizeName(p.name)) ?? 0) + 1);
    const unique = new Map(rows.filter((p) => counts.get(normalizeName(p.name)) === 1).map((p) => [normalizeName(p.name), p]));
    return (name: string): T | undefined => exact.get(name) ?? unique.get(normalizeName(name));
  };
  const resolvePlayer = byExactAndUnique(players);
  const eventPlayers = nameList.length
    ? await prisma.eventPlayer.findMany({
        where: { eventId: event.id, name: { in: nameList } },
        select: { id: true, name: true },
      })
    : [];
  const resolveEventPlayer = byExactAndUnique(eventPlayers);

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

    let mvp: MvpSummary["mvp"] = null;
    if (votes.length > 0) {
      const tally = new Map<string, { playerId: string; playerName: string; count: number }>();
      for (const v of votes) {
        const existing = tally.get(v.votedForPlayerId);
        if (existing) existing.count++;
        else tally.set(v.votedForPlayerId, { playerId: v.votedForPlayerId, playerName: v.votedForName, count: 1 });
      }
      const maxVotes = Math.max(...[...tally.values()].map((t) => t.count));
      mvp = [...tally.values()]
        .filter((t) => t.count === maxVotes)
        .map((t) => ({ playerId: t.playerId, playerName: t.playerName, voteCount: t.count }));
    }

    const names = namesByEntry.get(e.id) ?? [];
    const tallyByName = new Map<string, number>();
    for (const v of votes) {
      tallyByName.set(v.votedForPlayerId, (tallyByName.get(v.votedForPlayerId) ?? 0) + 1);
    }
    const seen = new Set<string>();
    const participants: MvpSummary["participants"] = [];
    for (const n of names) {
      // Dedupe by resolved id, not normalized name: two drawn case-variant
      // accounts (Sam, SAM) are separate participants.
      const match = resolvePlayer(n);
      const id = match ? match.id : (resolveEventPlayer(n)?.id ?? `name:${n}`);
      if (seen.has(id)) continue;
      seen.add(id);
      participants.push({ id, name: match?.name ?? n, voteCount: tallyByName.get(id) ?? 0 });
    }
    // Eligible voters come from the shared seam, not a second name match.
    const eligibleVoters = voterCountByEntry.get(e.id) ?? 0;

    let hasVoted: boolean | null = null;
    const viewerPlayer = viewerByEntry?.get(e.id) ?? null;
    if (viewerPlayer) {
      let voterIds = sessionPlayerIds;
      if (voterIds.length === 0) {
        const player = resolvePlayer(viewerPlayer.name);
        if (player) voterIds = [player.id];
      }
      if (voterIds.length > 0) {
        hasVoted = votes.some((v) => voterIds.includes(v.voterPlayerId));
      } else {
        hasVoted = votes.some((v) => v.voterPlayerId === `name:${viewerPlayer.name}`);
      }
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
