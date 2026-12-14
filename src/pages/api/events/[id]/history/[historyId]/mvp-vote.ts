import type { APIRoute } from "astro";
import { prisma } from "../../../../../../lib/db.server";
import { getSession } from "../../../../../../lib/auth.helpers.server";
import { rateLimitResponse } from "../../../../../../lib/apiRateLimit.server";
import { MVP_VOTING_WINDOW_DAYS } from "../../../../../../lib/mvp.constants";
import { settledGameId, settledGamePlayer } from "../../../../../../lib/participants.server";
import { occurrenceRoster } from "../../../../../../lib/gameRoster.server";
import { normalizeName } from "../../../../../../lib/snapshotParticipants";

/**
 * Whether a ballot entry is the voter's own entry on a drawn Game, decided by
 * the entry's participant row (exact row first, else a unique normalized
 * row) — the same rule on the name and by-id paths, so an unlinked legacy
 * Player row offered as the ballot id cannot buy a self-vote the other paths
 * refuse. With no participant row to name the entry, the normalized name
 * comparison stands.
 */
async function isBallotEntrySelfVote(
  gameId: string,
  entryName: string,
  voterEventPlayerId: string,
  voterName: string | null | undefined,
): Promise<boolean> {
  const rows = await prisma.gameParticipant.findMany({
    where: { gameId },
    select: { eventPlayerId: true, status: true, archivedAt: true, eventPlayer: { select: { name: true } } },
  });
  const active = rows.filter((r) => r.status !== "pending" && !r.archivedAt);
  const exactRows = active.filter((r) => r.eventPlayer.name === entryName);
  const normalizedRows = active.filter((r) => normalizeName(r.eventPlayer.name) === normalizeName(entryName));
  const entryRows = exactRows.length > 0 ? exactRows : normalizedRows.length === 1 ? normalizedRows : [];
  return entryRows.length > 0
    ? entryRows.some((r) => r.eventPlayerId === voterEventPlayerId)
    : normalizeName(entryName) === normalizeName(voterName);
}

export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  // Auth required
  const session = await getSession(request);
  const userId = session?.user?.id;
  if (!userId) {
    return Response.json({ error: "Authentication required." }, { status: 401 });
  }

  // Validate event + history
  const event = await prisma.event.findUnique({ where: { id: params.id } });
  if (!event) return Response.json({ error: "Event not found." }, { status: 404 });

  if (!event.mvpEnabled) {
    return Response.json({ error: "MVP voting is disabled for this event." }, { status: 400 });
  }

  const history = await prisma.gameHistory.findUnique({
    where: { id: params.historyId, eventId: params.id },
  });
  if (!history) return Response.json({ error: "Game not found." }, { status: 404 });

  if (history.status !== "played") {
    return Response.json({ error: "Can only vote on played games." }, { status: 400 });
  }

  // Check voting window: game must have ended
  const gameEndTime = new Date(history.dateTime.getTime() + (event.durationMinutes ?? 60) * 60_000);
  if (gameEndTime > new Date()) {
    return Response.json({ error: "Voting is not open yet — game has not ended." }, { status: 400 });
  }

  // Check voting window: no newer game for this event
  const newerGame = await prisma.gameHistory.findFirst({
    where: {
      eventId: params.id,
      dateTime: { gt: history.dateTime },
      status: "played",
    },
    select: { id: true },
  });
  if (newerGame) {
    return Response.json({ error: "Voting is closed — a newer game has been played." }, { status: 400 });
  }

  // Check voting window: within 7 days of game creation
  const daysSinceCreation = (Date.now() - history.createdAt.getTime()) / 86400_000;
  if (daysSinceCreation > MVP_VOTING_WINDOW_DAYS) {
    return Response.json({ error: "Voting is closed — the 7-day window has expired." }, { status: 400 });
  }

  // Only players who actually played in this game can vote — the durable Game
  // roster is authoritative, snapshot is residue (mrcokrf9).
  const roster = await occurrenceRoster(params.id ?? "", {
    // Same occurrence resolution as the voter seat below, so the ballot a
    // player votes from and the target check are the same game.
    gameId: await settledGameId(event, history),
    historyId: history.id,
    dateTime: history.dateTime,
    teamsSnapshot: history.teamsSnapshot,
  });
  const rosterNames = roster.playedNames;

  // Only players who actually played in this game can vote. Identity is the
  // linked EventPlayer (userId) — a renamed User.name must not buy a seat.
  const voterEventPlayer = await settledGamePlayer({
    sessionUser: session.user,
    event,
    latestHistory: history,
  });
  if (!voterEventPlayer) {
    return Response.json({ error: "You must be a participant in this game to vote." }, { status: 403 });
  }

  const voterName = voterEventPlayer.name;
  // Try to find the Player record for this user (may exist if they signed up).
  // Every key this voter may be stored under — linked Player ids plus the
  // `name:` fallback — matters at write time: a linked row appearing between
  // votes changes the upsert key, and the old-key row would keep counting.
  const [voterPlayers, voterEventPlayers, mergeLogs] = await Promise.all([
    prisma.player.findMany({
      where: { eventId: params.id, userId },
      select: { id: true, name: true },
    }),
    prisma.eventPlayer.findMany({
      where: { eventId: params.id, userId },
      select: { name: true },
    }),
    prisma.eventLog.findMany({
      where: { eventId: params.id, action: "player_merged" },
      select: { details: true },
    }),
  ]);
  const voterPlayerId = voterPlayers[0]?.id ?? `name:${voterName}`;
  const voterKeys = [...voterPlayers.map((p) => p.id), `name:${voterName}`];
  // Names this account may have cast an older vote under, derived only from
  // its own linked EventPlayer/Player rows and the server-written merge log
  // (never the self-editable User.name/session name). A pre-fix merge deleted
  // the source Player row and missed snapshot votes (gameId null); only
  // dangling rows matching an alias of this identity are retired on re-vote.
  const voterNames = new Set(
    [
      voterName,
      ...voterPlayers.map((p) => p.name),
      ...voterEventPlayers.map((e) => e.name),
    ].map((n) => n?.trim()).filter((n): n is string => !!n),
  );
  for (const log of mergeLogs) {
    try {
      const details = JSON.parse(log.details) as {
        sourceName?: unknown; targetName?: unknown; mergedUserId?: unknown;
      };
      if (typeof details.sourceName !== "string" || !details.sourceName.trim()) continue;
      const targetName = typeof details.targetName === "string" ? details.targetName.trim() : "";
      const ownMerge = details.mergedUserId === userId || (targetName !== "" && voterNames.has(targetName));
      if (ownMerge) voterNames.add(details.sourceName.trim());
    } catch {
      // Ignore malformed log rows; they cannot authorize retiring a vote.
    }
  }
  const staleAliasRows = await prisma.mvpVote.findMany({
    where: {
      gameHistoryId: history.id,
      voterName: { in: [...voterNames] },
      voterPlayerId: { not: voterPlayerId },
    },
    select: { id: true, voterPlayerId: true },
  });
  const stalePlayerIds = staleAliasRows
    .map((row) => row.voterPlayerId)
    .filter((id) => !id.startsWith("name:"));
  const existingStalePlayers = stalePlayerIds.length > 0
    ? await prisma.player.findMany({ where: { id: { in: stalePlayerIds } }, select: { id: true } })
    : [];
  const existingStaleIds = new Set(existingStalePlayers.map((p) => p.id));
  const retireVoteIds = staleAliasRows
    .filter((row) => row.voterPlayerId.startsWith("name:") || !existingStaleIds.has(row.voterPlayerId))
    .map((row) => row.id);

  // Parse body
  const body = await request.json();
  const { votedForPlayerId, votedForName: votedForNameBody } = body;
  if (!votedForPlayerId && !votedForNameBody) {
    return Response.json({ error: "votedForPlayerId or votedForName is required." }, { status: 400 });
  }

  // Resolve target player — by ID first, then by name in the drawn lineup
  let targetPlayerId: string;
  let targetPlayerName: string;

  if (votedForPlayerId && !votedForPlayerId.startsWith("name:")) {
    const targetPlayer = await prisma.player.findFirst({
      where: { id: votedForPlayerId, eventId: params.id },
    });
    // ADR 0016: also check EventPlayer (Event GET now returns EventPlayer IDs)
    const targetEventPlayer = !targetPlayer
      ? await prisma.eventPlayer.findFirst({ where: { id: votedForPlayerId, eventId: params.id } })
      : null;
    // A legacy Player target is the same account as its linked EventPlayer
    // row in this event: that row, not the Player's name, decides whether
    // the target played — the normalized-name fallback would admit an
    // undrawn case-variant namesake (Sam drawn, SAM undrawn).
    const targetRow = targetEventPlayer ?? (targetPlayer?.userId
      ? await prisma.eventPlayer.findFirst({ where: { eventId: params.id, userId: targetPlayer.userId } })
      : null);
    if (!targetPlayer && !targetEventPlayer) {
      return Response.json({ error: "Target player not found in this event." }, { status: 400 });
    }
    targetPlayerId = targetPlayer?.id ?? votedForPlayerId;
    targetPlayerName = targetPlayer?.name ?? targetEventPlayer!.name;
    // The ID path must obey the same rule as the name path: a roster row that
    // was never drawn did not play, so it is not a candidate (mrcokrf9). For
    // a row-backed target the check is row-based — its own participant row
    // must be drawn. On a no-side Game the drawn rows are exactly those the
    // resolved ballot names, matched exact-case (rosterNames are roster
    // spellings), so a namesake row cannot slip in by normalized name. A
    // legacy Player with no linked row in this event keeps an exact-name
    // fallback: its own spelling must be on the ballot.
    if (targetRow && roster.gameId) {
      const rows = await prisma.gameParticipant.findMany({
        where: { gameId: roster.gameId },
        select: { team: true, status: true, archivedAt: true, eventPlayerId: true, eventPlayer: { select: { name: true } } },
      });
      const active = rows.filter((r) => r.status !== "pending" && !r.archivedAt);
      const assigned = active.filter((r) => r.team?.trim());
      const playedNames = new Set(rosterNames);
      const drawnIds = assigned.length > 0
        ? new Set(assigned.map((r) => r.eventPlayerId))
        : new Set(active.filter((r) => playedNames.has(r.eventPlayer.name)).map((r) => r.eventPlayerId));
      if (!drawnIds.has(targetRow.id)) {
        return Response.json({ error: "Target player did not play in this game." }, { status: 400 });
      }
    } else if (rosterNames.length > 0 && !rosterNames.includes(targetPlayerName)) {
      return Response.json({ error: "Target player did not play in this game." }, { status: 400 });
    }

    // Store the vote under the entry the checks above resolved, not under
    // a legacy Player row spelled differently from that entry (SAM's
    // pre-rename `Sam` row resolves by its linked EventPlayer to SAM):
    // the ballot readers alias the resolved entry's ids, so the legacy
    // spelling would tally to nobody while My Stats keys it by the row's
    // account. A legacy row with no linked EventPlayer in this event
    // resolves by its exact name instead, so it stores under the
    // same-named EventPlayer entry when that entry is another account's.
    if (targetPlayer && targetRow && targetPlayer.name !== targetRow.name && rosterNames.includes(targetRow.name)) {
      targetPlayerId = targetRow.id;
      targetPlayerName = targetRow.name;
    } else if (targetPlayer && targetPlayer.userId && rosterNames.includes(targetPlayerName)) {
      const byName = await prisma.eventPlayer.findFirst({
        where: { eventId: params.id, name: targetPlayerName },
        select: { id: true, userId: true },
      });
      if (byName && byName.userId !== targetPlayer.userId && (byName.userId !== null || targetRow)) {
        targetPlayerId = byName.id;
      }
    }

    // Prevent self-vote: check by userId or by playerId. An unlinked legacy
    // Player target has neither (userId null, and its id never equals the
    // voter's `name:` fallback), yet the ballot offers that very id for the
    // voter's own entry — so on a drawn Game the entry's participant row
    // decides here too, exactly as on the name path.
    const targetUserId = targetPlayer?.userId ?? targetEventPlayer?.userId;
    let isSelfVote = targetUserId === userId || targetPlayerId === voterPlayerId;
    if (!isSelfVote && roster.gameId) {
      const normalizedEntryNames = rosterNames.filter(
        (n) => normalizeName(n) === normalizeName(targetPlayerName),
      );
      const entryName = rosterNames.find((n) => n === targetPlayerName)
        ?? (normalizedEntryNames.length === 1 ? normalizedEntryNames[0] : undefined);
      if (entryName) {
        isSelfVote = await isBallotEntrySelfVote(roster.gameId, entryName, voterEventPlayer.id, voterName);
      }
    } else if (!isSelfVote) {
      // No Game row to disambiguate against: the name path's normalized
      // guard stands here too, so an unlinked legacy Player row offered as
      // the voter's own ballot id cannot buy a self-vote by-id.
      isSelfVote = normalizeName(targetPlayerName) === normalizeName(voterName);
    }
    if (isSelfVote) {
      return Response.json({ error: "You cannot vote for yourself." }, { status: 400 });
    }
  } else {
    // Name-based voting (Player records may have been deleted after recurrence reset)
    const nameToVoteFor = votedForNameBody || (votedForPlayerId?.startsWith("name:") ? votedForPlayerId.slice(5) : null);
    if (!nameToVoteFor || rosterNames.length === 0) {
      return Response.json({ error: "Target player not found." }, { status: 400 });
    }
    // Exact-case names its own ballot entry; a normalized match counts only
    // when it resolves to exactly one played name, so a typed name cannot
    // land on an ambiguous case-variant pair. The stored vote carries the
    // matched spelling, never the typed one.
    const exactMatch = rosterNames.find((n) => n === nameToVoteFor);
    const normalizedMatches = rosterNames.filter(
      (n) => normalizeName(n) === normalizeName(nameToVoteFor),
    );
    const match = exactMatch ?? (normalizedMatches.length === 1 ? normalizedMatches[0] : undefined);
    if (!match) {
      return Response.json({ error: "Target player not found in this game." }, { status: 400 });
    }
    targetPlayerId = `name:${match}`;
    targetPlayerName = match;

    // Prevent self-vote by name. On a drawn Game the ballot entry's own
    // participant row decides, exactly like the by-id `userId` check above:
    // exact-case names its own row, so Sam voting for the distinct drawn
    // SAM is not a self-vote, while a unique normalized spelling of the
    // voter's own entry still is. With no Game there is no row to
    // disambiguate case variants, so the normalized guard stands.
    if (voterName) {
      const isSelfVote = roster.gameId
        ? await isBallotEntrySelfVote(roster.gameId, match, voterEventPlayer.id, voterName)
        : match.toLowerCase() === voterName.toLowerCase();
      if (isSelfVote) {
        return Response.json({ error: "You cannot vote for yourself." }, { status: 400 });
      }
    }
  }

  // Upsert vote (swap if already voted). The swap must retire rows stored
  // under this voter's other key (e.g. `name:{name}` from before a linked
  // Player row existed) in the same write, or the withdrawn choice keeps
  // its vote in every tally. It also retires a row stored under the
  // voter's rewritten name with a since-deleted Player id (a merge
  // rewrites voterName but this voter's computable keys no longer include
  // that id), or the re-vote would double-count one voter.
  const alternateKeys = voterKeys.filter((k) => k !== voterPlayerId);
  const [, vote] = await prisma.$transaction([
    prisma.mvpVote.deleteMany({
      where: {
        gameHistoryId: history.id,
        OR: [
          { voterPlayerId: { in: alternateKeys } },
          { voterName: voterName as string, voterPlayerId: { not: voterPlayerId } },
          ...(retireVoteIds.length > 0 ? [{ id: { in: retireVoteIds } }] : []),
        ],
      },
    }),
    prisma.mvpVote.upsert({
      where: { gameHistoryId_voterPlayerId: { gameHistoryId: history.id, voterPlayerId } },
      create: { gameHistoryId: history.id, gameId: roster.gameId, voterPlayerId, voterName: voterName as string, votedForPlayerId: targetPlayerId, votedForName: targetPlayerName },
      update: { votedForPlayerId: targetPlayerId, votedForName: targetPlayerName, gameId: roster.gameId },
    }),
  ]);
  return Response.json({ ok: true, vote: { id: vote.id, votedForName: vote.votedForName } });
};
