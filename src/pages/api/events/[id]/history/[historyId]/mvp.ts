import type { APIRoute } from "astro";
import { prisma } from "../../../../../../lib/db.server";
import { getSession } from "../../../../../../lib/auth.helpers.server";
import { MVP_VOTING_WINDOW_DAYS } from "../../../../../../lib/mvp.constants";
import { settledGameEligibleVoters, settledGameId, settledGamePlayer } from "../../../../../../lib/participants.server";
import { occurrenceRoster } from "../../../../../../lib/gameRoster.server";
import { buildBallotParticipants } from "../../../../../../lib/snapshotParticipants";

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

  // The winner is tallied from the ballot below (`buildBallotParticipants`),
  // so name:-keyed, Player-id and EventPlayer-id votes for one participant
  // land on the same entry instead of splitting.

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
  const ballotNames = roster.playedNames;
  // Raw-key tally as the fallback if ballot resolution itself fails: the
  // winner must not vanish because a roster read did.
  let mvp = buildBallotParticipants(ballotNames, [], [], votes).mvp;
  if (ballotNames.length > 0) {
    try {
      // Resolution runs over the event's rows in memory (see mvp.server):
      // exact-case first, normalized only when the ballot itself (plus the
      // counterpart row's linked account) leaves one candidate, so a drawn
      // Sam/SAM pair — or an undrawn namesake — never merges.
      const [players, eventPlayers] = await Promise.all([
        prisma.player.findMany({
          where: { eventId: params.id },
          select: { id: true, name: true, userId: true },
        }),
        prisma.eventPlayer.findMany({
          where: { eventId: params.id },
          select: { id: true, name: true, userId: true },
        }),
      ]);
      const built = buildBallotParticipants(ballotNames, players, eventPlayers, votes);
      participants = built.participants;
      mvp = built.mvp;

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
