import type { APIRoute } from "astro";
import { prisma } from "../../../../../../lib/db.server";
import { getSession } from "../../../../../../lib/auth.helpers.server";
import { MVP_VOTING_WINDOW_DAYS } from "../../../../../../lib/mvp.constants";
import { settledGameEligibleVoters, settledGameId, settledGamePlayer } from "../../../../../../lib/participants.server";
import { occurrenceRoster } from "../../../../../../lib/gameRoster.server";

export const GET: APIRoute = async ({ params, request }) => {
  const event = await prisma.event.findUnique({ where: { id: params.id } });
  if (!event) return Response.json({ error: "Event not found." }, { status: 404 });

  const history = await prisma.gameHistory.findUnique({
    where: { id: params.historyId, eventId: params.id },
  });
  if (!history) return Response.json({ error: "Game not found." }, { status: 404 });

  // Compute isVotingOpen
  const gameEndTime = new Date(history.dateTime.getTime() + (event.durationMinutes ?? 60) * 60_000);
  const gameEnded = gameEndTime <= new Date();
  const daysSinceCreation = (Date.now() - history.createdAt.getTime()) / 86400_000;
  const withinWindow = daysSinceCreation <= MVP_VOTING_WINDOW_DAYS;

  const newerGame = await prisma.gameHistory.findFirst({
    where: {
      eventId: params.id,
      dateTime: { gt: history.dateTime },
      status: "played",
    },
    select: { id: true },
  });
  const isLatestGame = !newerGame;
  const isVotingOpen = gameEnded && isLatestGame && withinWindow && history.status === "played" && (event.mvpEnabled ?? true);

  // Get all votes for this game
  const votes = await prisma.mvpVote.findMany({
    where: { gameHistoryId: history.id },
  });

  // Tally votes
  let mvp: Array<{ playerId: string; playerName: string; voteCount: number }> | null = null;
  if (votes.length > 0) {
    const tally = new Map<string, { playerId: string; playerName: string; count: number }>();
    for (const v of votes) {
      const existing = tally.get(v.votedForPlayerId);
      if (existing) {
        existing.count++;
      } else {
        tally.set(v.votedForPlayerId, {
          playerId: v.votedForPlayerId,
          playerName: v.votedForName,
          count: 1,
        });
      }
    }
    const maxVotes = Math.max(...Array.from(tally.values()).map((t) => t.count));
    mvp = Array.from(tally.values())
      .filter((t) => t.count === maxVotes)
      .map((t) => ({ playerId: t.playerId, playerName: t.playerName, voteCount: t.count }));
  }

  // Check if authenticated user has voted
  let hasVoted: boolean | null = null;
  const session = await getSession(request);
  if (session?.user?.id) {
    // Only players (linked EventPlayer on the settled game) can vote. The
    // self-editable User.name never grants the seat.
    // Players-only: owners/admins who didn't play cannot vote.
    let playerIds: string[] = [];
    const voterEventPlayer = await settledGamePlayer({
      sessionUser: session.user,
      event,
      latestHistory: history,
    });

    if (voterEventPlayer) {
      const userPlayers = await prisma.player.findMany({
        where: { eventId: params.id, userId: session.user.id },
        select: { id: true },
      });
      playerIds = userPlayers.map((p) => p.id);

      if (playerIds.length === 0) {
        const playerByName = await prisma.player.findFirst({
          where: { eventId: params.id, name: voterEventPlayer.name },
          select: { id: true },
        });
        if (playerByName) playerIds = [playerByName.id];
      }
    }

    if (voterEventPlayer) {
      if (playerIds.length > 0) {
        const existingVote = await prisma.mvpVote.findFirst({
          where: {
            gameHistoryId: history.id,
            voterPlayerId: { in: playerIds },
          },
        });
        hasVoted = !!existingVote;
      } else {
        // Participant with no Player record — check name-based vote
        const existingVote = await prisma.mvpVote.findFirst({
          where: {
            gameHistoryId: history.id,
            voterPlayerId: `name:${voterEventPlayer.name}`,
          },
        });
        hasVoted = !!existingVote;
      }
    } else {
      hasVoted = null;
    }
  }

  // Extract participants from the durable Game roster (snapshot residue as
  // fallback) for the voting UI (mrcokrf9)
  let participants: Array<{ id: string; name: string; voteCount: number }> = [];
  let eligibleVoters = 0;
  const roster = await occurrenceRoster(params.id ?? "", {
    // Resolve the occurrence the way the voter seat does (settledGamePlayer):
    // after a kickoff-time edit the Game moved and the history's dateTime no
    // longer names it, so the ballot and the seat must agree on the Game.
    gameId: await settledGameId(event, history),
    historyId: history.id,
    dateTime: history.dateTime,
    teamsSnapshot: history.teamsSnapshot,
  });
  if (roster.playedNames.length > 0) {
    try {
      const names = roster.playedNames;
      // Build tally map from votes
      const tally = new Map<string, number>();
      for (const v of votes) {
        tally.set(v.votedForPlayerId, (tally.get(v.votedForPlayerId) ?? 0) + 1);
      }
      // Try to resolve Player IDs; fall back to name-based IDs
      const players = await prisma.player.findMany({
        where: { eventId: params.id, name: { in: names } },
        select: { id: true, name: true },
      });
      const byExactName = new Map(players.map((p) => [p.name, p]));
      const byLowerName = new Map(players.map((p) => [p.name.toLowerCase(), p]));
      // Vote rows are keyed by the endpoint's resolution (Player id, else
      // EventPlayer id, else name:) — resolve the same way here or tallies
      // for EventPlayer-only participants never land on their ballot entry.
      const eventPlayers = await prisma.eventPlayer.findMany({
        where: { eventId: params.id, name: { in: names } },
        select: { id: true, name: true },
      });
      const byExactEventPlayer = new Map(eventPlayers.map((p) => [p.name, p]));
      const seen = new Set<string>();
      participants = names.reduce<Array<{ id: string; name: string; voteCount: number }>>((acc, n) => {
        // Dedupe by resolved player id, not normalized name: two drawn
        // case-variant accounts (Sam, SAM) are separate participants.
        const match = byExactName.get(n) ?? byLowerName.get(n.toLowerCase());
        const id = match ? match.id : (byExactEventPlayer.get(n)?.id ?? `name:${n}`);
        if (seen.has(id)) return acc;
        seen.add(id);
        acc.push({ id, name: match?.name ?? n, voteCount: tally.get(id) ?? 0 });
        return acc;
      }, []);

      // Eligible voters are the linked EventPlayers on the settled roster.
      eligibleVoters = await settledGameEligibleVoters({ event, latestHistory: history });
    } catch { /* ignore */ }
  }

  return Response.json({
    mvp,
    votes: votes.map((v: { voterName: string; votedForName: string }) => ({
      voterName: v.voterName,
      votedForName: v.votedForName,
    })),
    isVotingOpen,
    hasVoted,
    totalVotes: votes.length,
    eligibleVoters,
    participants,
  });
};
