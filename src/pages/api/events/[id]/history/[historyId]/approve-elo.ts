import type { APIRoute } from "astro";
import { prisma } from "../../../../../../lib/db.server";
import { processGame } from "../../../../../../lib/elo.server";
import { loadReplayLineup, servedTeamsSnapshot, teamsFromSnapshot } from "../../../../../../lib/gameRoster.server";
import { getSession } from "../../../../../../lib/auth.helpers.server";
import { authorizeEventMutation } from "../../../../../../lib/eventAuthz.server";
import { rateLimitResponse } from "../../../../../../lib/apiRateLimit.server";
import { logEvent } from "../../../../../../lib/eventLog.server";

// POST /api/events/[id]/history/[historyId]/approve-elo
// Process ELO for a historical game that was created as a backfill
// Only owner/admin can approve, and only if eloProcessed is false
export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const event = await prisma.event.findUnique({ where: { id: params.id } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const session = await getSession(request);
  if (!session?.user) {
    return Response.json({ error: "Authentication required." }, { status: 401 });
  }

  const authz = await authorizeEventMutation(request, event, session);
  if (!authz.allowed) {
    return Response.json({ error: "Only the event owner or admin can approve ELO." }, { status: 403 });
  }

  const historyEntry = await prisma.gameHistory.findUnique({
    where: { id: params.historyId, eventId: params.id },
  });

  if (!historyEntry) {
    return Response.json({ error: "Not found." }, { status: 404 });
  }

  if (historyEntry.source !== "historical") {
    return Response.json(
      { error: "Only historical games need ELO approval. Live games are processed automatically." },
      { status: 400 },
    );
  }

  if (historyEntry.eloProcessed) {
    return Response.json({ error: "ELO has already been processed for this game." }, { status: 400 });
  }

  if (historyEntry.scoreOne === null || historyEntry.scoreTwo === null) {
    return Response.json(
      { error: "Cannot process ELO: missing teams or scores." },
      { status: 400 },
    );
  }

  // Who played comes from the durable Game lineup (the same read the replay
  // uses); the frozen snapshot is residue and only serves a pre-backfill row.
  // Approving from the snapshot after a purge/merge credits the removed name.
  const lineup = await loadReplayLineup(params.id ?? "", {
    id: historyEntry.id,
    dateTime: historyEntry.dateTime,
  });
  if (!lineup) {
    return Response.json(
      { error: "Cannot process ELO: missing teams or scores." },
      { status: 400 },
    );
  }
  const teams = lineup.map(({ name: team, players }) => ({
    team,
    players: players.map((player, order) => ({ name: player, order })),
  }));

  // Process the ELO update
  await processGame(
    (params.id ?? ""),
    historyEntry.id,
    teams,
    historyEntry.scoreOne,
    historyEntry.scoreTwo,
  );

  const actor = session.user.name ?? session.user.email ?? "Unknown";
  const actorId = session.user.id;
  logEvent((params.id ?? ""), "history_elo_approved", actor, actorId, {
    historyId: historyEntry.id,
    date: historyEntry.dateTime.toISOString().slice(0, 10),
  });

  // Fetch updated entry to return
  const updated = await prisma.gameHistory.findUnique({ where: { id: params.historyId } });
  if (!updated) return Response.json({ error: "Not found." }, { status: 404 });

  // Served projection, like GET/PATCH: the raw frozen snapshot would
  // resurrect merged-away/purged names into the client card.
  const teamsSnapshot = await servedTeamsSnapshot(params.id ?? "", {
    dateTime: updated.dateTime,
    teamsSnapshot: updated.teamsSnapshot,
  });

  return Response.json({
    id: updated.id,
    dateTime: updated.dateTime.toISOString(),
    status: updated.status,
    scoreOne: updated.scoreOne,
    scoreTwo: updated.scoreTwo,
    teamOneName: updated.teamOneName,
    teamTwoName: updated.teamTwoName,
    teamsSnapshot,
    // No payments projection is served here (as before this field existed);
    // null renders as no rows until the next GET.
    paymentsSnapshot: null,
    teams: teamsFromSnapshot(teamsSnapshot),
    payments: null,
    createdAt: updated.createdAt.toISOString(),
    source: updated.source,
    eloProcessed: updated.eloProcessed,
  });
};
