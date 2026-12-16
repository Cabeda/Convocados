import type { APIRoute } from "astro";
import { prisma } from "../../../../../lib/db.server";
import { parsePaginationParams, buildPaginatedResponse } from "../../../../../lib/pagination";
import { getSession } from "../../../../../lib/auth.helpers.server";
import { authorizeEventMutation, hasEventPasswordAccess } from "../../../../../lib/eventAuthz.server";
import { canReadEventFinances, resolveCompetitiveDataAccess } from "../../../../../lib/eventReadAccess.server";
import { authenticateRequest } from "../../../../../lib/authenticate.server";
import { rateLimitResponse } from "../../../../../lib/apiRateLimit.server";
import { logEvent } from "../../../../../lib/eventLog.server";
import { chargedParticipants, effectivePaymentRows, projectGameSettlement, resolveGameLineups, settlementPayments, type CurrentGameSettlement, type SettlementPaymentRow } from "../../../../../lib/settlement.server";
import { buildMvpSummaries } from "../../../../../lib/mvp.server";
import { settledGameEditorsByOccurrence, settledGameIdsByOccurrence } from "../../../../../lib/participants.server";
import { historySnapshotContexts, occurrencePlayedNamesMap, servedTeams, withHistorySnapshots, type HistorySnapshotContext, type ServedTeam } from "../../../../../lib/gameRoster.server";
import { getScoringType, hasCompletedMatch, matchScoreFromSets, parseScalarScore, parseScoreSets, validateScoreSets, type SetScore } from "../../../../../lib/scoring";
import { applyTeamsToGame, type TeamAssignment } from "../../../../../lib/gameDualWrite.server";
import { computeSkillUpdates, type SkillPlayerInfo } from "../../../../../lib/skill";

// GET /api/events/[id]/history — paginated history entries
export const GET: APIRoute = async ({ params, request }) => {
  const event = await prisma.event.findUnique({ where: { id: params.id } });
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

  // One verdict for competitive data, shared with /history/[historyId],
  // /match-stats and /match-events: the goal timeline lives behind it too, not
  // only the scores (the timeline would otherwise re-derive the score).
  const competitive = await resolveCompetitiveDataAccess(event, session?.user?.id ?? null);
  const hideCompetitive = !competitive.visible;

  const url = new URL(request.url);
  const { limit, cursor } = parsePaginationParams(url);

  // The merged timeline is GameHistory + played Game rows, ordered by dateTime.
  // Take `limit + 1` from each side after the cursor and merge in memory: the
  // top N of the union is always contained in the top N of each side, so the
  // endpoint never has to load the whole event. The cursor may point at either
  // table, so resolve it to its dateTime first.
  let cursorDate: Date | null = null;
  if (cursor) {
    const [historyCursor, gameCursor] = await Promise.all([
      prisma.gameHistory.findFirst({ where: { id: cursor, eventId: params.id }, select: { dateTime: true } }),
      prisma.game.findFirst({ where: { id: cursor, eventId: params.id }, select: { dateTime: true } }),
    ]);
    cursorDate = historyCursor?.dateTime ?? gameCursor?.dateTime ?? null;
  }
  const dateFilter = cursorDate ? { dateTime: { lt: cursorDate } } : {};

  const [history, playedGames] = await Promise.all([
    prisma.gameHistory.findMany({
      where: { eventId: params.id, ...dateFilter },
      orderBy: { dateTime: "desc" },
      take: limit + 1,
      select: {
        id: true,
        dateTime: true,
        status: true,
        scoreOne: true,
        scoreTwo: true,
        scoreSets: true,
        teamOneName: true,
        teamTwoName: true,
        createdAt: true,
        source: true,
        isFriendly: true,
      },
    }),
    // ADR 0016: also include Game rows with status "played" (new model)
    prisma.game.findMany({
      where: { eventId: params.id, status: "played", ...dateFilter },
      include: {
        participants: {
          where: { archivedAt: null },
          include: { eventPlayer: { select: { id: true, name: true } } },
          orderBy: { order: "asc" },
        },
        payments: {
          where: { archivedAt: null },
          include: { eventPlayer: { select: { name: true } } },
        },
        payerEventPlayer: { select: { id: true, name: true } },
      },
      orderBy: { dateTime: "desc" },
      take: limit + 1,
    }),
  ]);

  const eventCost = await prisma.eventCost.findUnique({
    where: { eventId: params.id },
    select: { totalAmount: true, currency: true },
  });

  // ADR 0016: live Games store team membership in the event-level teamResults
  // (not in the Game row). Serve them for a played Game that has not yet been
  // paired with a GameHistory row.
  const teamResults = await prisma.teamResult.findMany({
    where: { eventId: params.id },
    include: { members: { orderBy: { order: "asc" } } },
  });
  const teamsForGame: ServedTeam[] | null = teamResults.length
    ? teamResults.map((tr) => ({
        team: tr.name,
        players: tr.members.map((m) => ({ name: m.name, order: m.order, slot: m.slot })),
      }))
    : null;

  // ELO deltas need a replay from the first game, so all rows are still read —
  // but only the columns the replay touches.
  const allHistory = await prisma.gameHistory.findMany({
    where: { eventId: params.id },
    orderBy: { dateTime: "asc" },
    select: { id: true, status: true, scoreOne: true, scoreTwo: true, dateTime: true, isFriendly: true, createdAt: true },
  });
  // Resolve each history's Game through the shared chooser (a kickoff edit
  // re-times the Game away from its history's dateTime), so the served
  // lineup, the MVP card and the edit seat all read the same occurrence.
  const gameIdByHistoryId = await settledGameIdsByOccurrence(
    allHistory.map((h) => ({
      key: h.id,
      event,
      latestHistory: { id: h.id, dateTime: h.dateTime, createdAt: h.createdAt },
    })),
  );
  // The replay deltas are derived from the same durable lineups the card
  // serves, so a purged/merged name cannot survive in eloUpdates.
  const servedTeamsByHistoryId = await servedTeams(
    event.id,
    allHistory.map((h) => ({ key: h.id, gameId: gameIdByHistoryId.get(h.id) ?? null, dateTime: h.dateTime })),
  );
  const servedTeamsByGameId = await servedTeams(
    event.id,
    playedGames.map((g) => ({ key: g.id, gameId: g.id, dateTime: g.dateTime })),
  );
  const eloMap = computeHistoryDeltas(
    allHistory.map((h) => ({ ...h, teams: servedTeamsByHistoryId.get(h.id) ?? null })),
    await initialRatingsMap(params.id ?? ""),
  );

  // Merge legacy GameHistory + new Game rows into a unified response.
  // When the occurrence's Game exists, its durable roll and GamePayment rows
  // are served; a pre-Game legacy row serves null.
  //
  // Per-game payment config (mode + payer + participant rows) so the history
  // page can re-open the "who paid this game?" dialog on a past game, and so
  // its projection is the same /history/{id} serves. Only the page's Game rows
  // are loaded, which is enough: a GameHistory entry and its source Game share
  // a dateTime, so the Game is in the page window whenever the GameHistory is.
  const totalFor = (g: (typeof playedGames)[number]) => g.costTotalAmount ?? eventCost?.totalAmount ?? 0;
  // Only players who played owe; same rule as the roll.
  const lineups = await resolveGameLineups(prisma, event, playedGames.map((g) => ({ id: g.id, dateTime: g.dateTime })));
  const paymentConfigByDate = new Map<string, CurrentGameSettlement>();
  const paymentsByDate = new Map<string, SettlementPaymentRow[] | null>();
  for (const g of canReadFinances ? playedGames : []) {
    const participants = chargedParticipants(g.participants, lineups.get(g.id), event.maxPlayers);
    const config = projectGameSettlement(g, participants, totalFor(g), event.maxPlayers);
    paymentConfigByDate.set(g.dateTime.toISOString(), config);
    const projected = settlementPayments(config);
    // A Game whose roster is gone (legacy/backfilled rows) has no projected
    // rows; its durable roll is still the truth, through the same vacancy rule.
    const durable = projected === null && config.mode === "tracked" && g.payments.length > 0
      ? effectivePaymentRows(g, g.payments).map((p) => ({ playerName: p.eventPlayer?.name ?? p.playerName, amount: p.amount, status: p.status }))
      : null;
    paymentsByDate.set(g.dateTime.toISOString(), projected ?? durable);
  }

  const legacyMapped = history.map((h) => ({
    id: h.id,
    dateTime: h.dateTime.toISOString(),
    status: h.status,
    scoreOne: hideCompetitive ? null : h.scoreOne,
    scoreTwo: hideCompetitive ? null : h.scoreTwo,
    scoreSets: hideCompetitive ? null : parseScoreSets(h.scoreSets),
    scoringType: getScoringType(event.sport),
    teamOneName: h.teamOneName,
    teamTwoName: h.teamTwoName,
    teams: servedTeamsByHistoryId.get(h.id) ?? null,
    payments: !canReadFinances
      ? null
      : (paymentsByDate.get(h.dateTime.toISOString()) ?? null),
    createdAt: h.createdAt.toISOString(),
    source: h.source,
    eloUpdates: hideCompetitive ? null : (eloMap.get(h.id) ?? null),
    isFriendly: h.isFriendly,
  }));

  const gameMapped = playedGames.map((g) => ({
    id: g.id,
    dateTime: g.dateTime.toISOString(),
    status: g.status,
    scoreOne: hideCompetitive ? null : g.scoreOne,
    scoreTwo: hideCompetitive ? null : g.scoreTwo,
    scoreSets: hideCompetitive ? null : parseScoreSets(g.scoreSets),
    scoringType: getScoringType(event.sport),
    teamOneName: g.teamOneName,
    teamTwoName: g.teamTwoName,
    teams: servedTeamsByGameId.get(g.id) ?? teamsForGame,
    payments: canReadFinances
      ? (paymentsByDate.get(g.dateTime.toISOString()) ?? null)
      : null,
    createdAt: g.createdAt.toISOString(),
    source: "live" as const,
    eloUpdates: null,
    isFriendly: g.isFriendly,
    participants: g.participants.map((p) => p.eventPlayer.name),
  }));

  // Merge and sort by dateTime descending.
  //
  // ADR 0016 dedup: when the recurrence reset has already materialised a
  // GameHistory row for a played Game (same dateTime), prefer the GameHistory
  // — it carries the teams (players) and is the editable entity the
  // PATCH endpoint understands. Keeping the bare live Game here caused the
  // "Not found." error and hid the players who were on the game.
  // We also dedupe legacy rows that share a dateTime (e.g. a reset-created
  // snapshot plus one created on-demand by PATCH), keeping the most complete.
  const legacyByDate = new Map<string, (typeof legacyMapped)[number]>();
  for (const h of legacyMapped) {
    const existing = legacyByDate.get(h.dateTime);
    if (!existing) {
      legacyByDate.set(h.dateTime, h);
      continue;
    }
    const keepExisting =
      (existing.teams && !h.teams) ||
      (Boolean(existing.teams) === Boolean(h.teams) &&
        new Date(existing.createdAt).getTime() >= new Date(h.createdAt).getTime());
    if (!keepExisting) legacyByDate.set(h.dateTime, h);
  }
  const dedupedLegacy = [...legacyByDate.values()];
  const legacyDateTimes = new Set(dedupedLegacy.map((h) => h.dateTime));
  const dedupedGames = gameMapped.filter((g) => !legacyDateTimes.has(g.dateTime));
  // A bare played Game has no history row yet: its first save also accepts a
  // linked player on the live roster, drawn into the teams or not.
  const liveGameIds = new Set(dedupedGames.map((g) => g.id));
  const merged = [...dedupedLegacy, ...dedupedGames]
    .sort((a, b) => new Date(b.dateTime).getTime() - new Date(a.dateTime).getTime());

  const page = merged.slice(0, limit + 1);

  const pageWithConfig = page.map((entry) => ({
    ...entry,
    paymentConfig: canReadFinances ? (paymentConfigByDate.get(entry.dateTime) ?? null) : null,
  }));

  // Ship each page entry's MVP summary with the list response. The card used to
  // fetch /history/[id]/mvp per card — an N+1 that scaled with the page size.
  const gameHistoryIds = new Set(allHistory.map((h) => h.id));
  const mvpEntries = pageWithConfig.filter((entry) => gameHistoryIds.has(entry.id));
  // Who played each card, from the chooser-resolved Game above, in a fixed
  // number of reads for the page — exactly like the eligible-voter seat, so
  // a rescheduled occurrence's card and its banner read the same lineup.
  const rosterByEntry = await occurrencePlayedNamesMap(
    event.id,
    mvpEntries.map((e) => ({
      key: e.id,
      gameId: gameIdByHistoryId.get(e.id) ?? null,
      historyId: e.id,
      dateTime: new Date(e.dateTime),
    })),
  );
  const mvpMap = await buildMvpSummaries(
    {
      id: event.id,
      dateTime: event.dateTime,
      currentGameId: event.currentGameId,
      durationMinutes: event.durationMinutes ?? null,
      mvpEnabled: event.mvpEnabled ?? null,
    },
    await withHistorySnapshots(event.id, mvpEntries),
    session,
    rosterByEntry,
  );
  const withMvp = pageWithConfig.map((entry) => ({
    ...entry,
    mvp: gameHistoryIds.has(entry.id) ? (mvpMap.get(entry.id) ?? null) : null,
  }));

  // Ship each page entry's goal timeline with the list response, same reason as
  // MVP above: one batched query instead of a fetch per card. The timeline
  // carries enough to re-derive the score, so it follows the same competitive
  // visibility verdict as the scores and ELO deltas. Set-based sports have no
  // goals, so skip the query entirely for them.
  const withMatchEvents = hideCompetitive || getScoringType(event.sport) === "tennis"
    ? withMvp.map((entry) => ({ ...entry, matchEvents: [] }))
    : await attachMatchEvents(withMvp);

  // Anyone the PATCH endpoint will accept may edit: owner/admin, or a player
  // linked to this occurrence's teams/payment roll. On a locked Event the
  // participant allowance does not apply, matching the write's gate. Computed
  // server-side so a ledger name that differs from the account name is seen.
  const paginated = buildPaginatedResponse(withMatchEvents, limit);
  const viewer = session?.user ?? null;
  const allowedBySeam = !!viewer && (authz?.allowed ?? false);
  const editorHistoryIds = paginated.data.map((entry) => entry.id).filter((id) => gameHistoryIds.has(id));
  const editorSnapshots = editorHistoryIds.length > 0
    ? await historySnapshotContexts(event.id, editorHistoryIds)
    : new Map<string, HistorySnapshotContext>();
  const editorMap = viewer && !allowedBySeam && !passwordHeld && !event.accessPassword
    ? await settledGameEditorsByOccurrence(
        paginated.data.map((entry) => {
          const lineupNames = rosterByEntry.get(entry.id);
          const isHistoryBacked = gameHistoryIds.has(entry.id);
          return {
            key: entry.id,
            event,
            // A history-backed entry is a settled occurrence (its id makes the
            // frozen-name bridge off-limits); a bare live Game is not.
            latestHistory: {
              ...(isHistoryBacked ? editorSnapshots.get(entry.id) ?? {} : {}),
              id: isHistoryBacked ? entry.id : undefined,
              dateTime: new Date(entry.dateTime),
              ...(lineupNames && lineupNames.length > 0 ? { lineupNames } : {}),
            },
            allowLiveRoster: liveGameIds.has(entry.id),
          };
        }),
        viewer.id ?? "",
      )
    : null;
  const data = paginated.data.map((entry) => ({
    ...entry,
    viewerCanEdit: allowedBySeam || passwordHeld || (editorMap?.get(entry.id) ?? false),
  }));

  return Response.json({ ...paginated, data });
};

/** Batch-attach each history entry's goal timeline to the list page. */
async function attachMatchEvents<T extends { id: string }>(entries: T[]) {
  const historyIds = entries.map((e) => e.id);
  if (historyIds.length === 0) return entries.map((e) => ({ ...e, matchEvents: [] }));

  const events = await prisma.matchEvent.findMany({
    where: { gameHistoryId: { in: historyIds } },
    select: {
      id: true,
      gameHistoryId: true,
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

  const byHistory = new Map<string, typeof events>();
  for (const e of events) {
    const arr = byHistory.get(e.gameHistoryId) ?? [];
    arr.push(e);
    byHistory.set(e.gameHistoryId, arr);
  }

  return entries.map((entry) => ({ ...entry, matchEvents: byHistory.get(entry.id) ?? [] }));
}

/** Manual initial ratings per player name — the seed recalculateAllRatings replays from. */
export async function initialRatingsMap(eventId: string): Promise<Map<string, number>> {
  const rows = await prisma.playerRating.findMany({
    where: { eventId, initialRating: { not: null } },
    select: { name: true, initialRating: true },
  });
  return new Map(rows.filter((r) => r.initialRating !== null).map((r) => [r.name, r.initialRating as number]));
}

/**
 * Replay ratings from scratch in memory to get per-game deltas without
 * touching the DB. Mirrors the write path (elo.server processGame /
 * recalculateAllRatings): OpenSkill engine, friendly games excluded,
 * manual initial ratings seeded. shortcut: the MVP bonus
 * (processGame, mvpEloEnabled events) is not re-applied here — upgrade when
 * a history chip must match an MVP-boosted rating exactly.
 */
export function computeHistoryDeltas(
  history: { id: string; status: string; scoreOne: number | null; scoreTwo: number | null; teams: ServedTeam[] | null; dateTime: Date; isFriendly?: boolean }[],
  initialRatings?: Map<string, number>,
): Map<string, { name: string; delta: number }[]> {
  const result = new Map<string, { name: string; delta: number }[]>();
  const state = new Map<string, SkillPlayerInfo>();

  const sorted = [...history].sort((a, b) => a.dateTime.getTime() - b.dateTime.getTime());

  for (const game of sorted) {
    if (game.status !== "played" || game.isFriendly || game.scoreOne === null || game.scoreTwo === null || !game.teams) continue;

    const teams = game.teams.map((team) => ({
      team: team.team,
      players: team.players.map((player) => ({ name: player.name, order: player.order })),
    }));
    if (teams.length !== 2) continue;

    const infos: SkillPlayerInfo[] = [];
    for (const team of teams) {
      for (const p of team.players) {
        let info = state.get(p.name);
        if (!info) {
          info = { name: p.name, rating: initialRatings?.get(p.name) ?? 1000, gamesPlayed: 0 };
          state.set(p.name, info);
        }
        infos.push(info);
      }
    }

    const updates = computeSkillUpdates(infos, teams, game.scoreOne, game.scoreTwo);
    for (const u of updates) {
      const prev = state.get(u.name);
      state.set(u.name, { name: u.name, rating: u.newRating, gamesPlayed: (prev?.gamesPlayed ?? 0) + 1, mu: u.mu, sigma: u.sigma });
    }
    result.set(game.id, updates.map((u) => ({ name: u.name, delta: Math.round(u.delta) })));
  }

  return result;
}

// POST /api/events/[id]/history — create a historical game (owner/admin only)
// Historical games are NOT automatically processed for ELO — they must be approved separately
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
    return Response.json({ error: "Only the event owner or admin can add historical games." }, { status: 403 });
  }

  const body = await request.json();

  const { dateTime, teamOneName, teamTwoName, scoreOne, scoreTwo, scoreSets: scoreSetsInput, teams } = body;
  const scoringType = getScoringType(event.sport);

  if (!dateTime || !teamOneName || !teamTwoName || !teams) {
    return Response.json(
      { error: "Missing required fields: dateTime, teamOneName, teamTwoName, teams" },
      { status: 400 },
    );
  }

  let parsedScoreSets: SetScore[] | null = null;
  let parsedScoreOne: number | null;
  let parsedScoreTwo: number | null;
  if (scoreSetsInput !== undefined) {
    if (scoringType !== "tennis") {
      return Response.json({ error: "scoreSets are only supported for tennis and padel events." }, { status: 400 });
    }
    const scoreSetErrors = validateScoreSets(scoreSetsInput);
    if (scoreSetErrors.length > 0) return Response.json({ error: scoreSetErrors[0] }, { status: 400 });
    parsedScoreSets = scoreSetsInput as SetScore[];
    const matchScore = matchScoreFromSets(parsedScoreSets);
    const hasCompleted = hasCompletedMatch(parsedScoreSets);
    parsedScoreOne = hasCompleted ? matchScore.teamOne : null;
    parsedScoreTwo = hasCompleted ? matchScore.teamTwo : null;
  } else {
    if (scoreOne === undefined || scoreTwo === undefined) {
      return Response.json(
        { error: "Missing required fields: scoreOne, scoreTwo (or scoreSets)" },
        { status: 400 },
      );
    }
    const parsedOne = parseScalarScore(scoreOne);
    const parsedTwo = parseScalarScore(scoreTwo);
    if (scoreOne === null || scoreTwo === null || parsedOne === undefined || parsedTwo === undefined) {
      return Response.json({ error: "Scores must be non-negative integers." }, { status: 400 });
    }
    parsedScoreOne = parsedOne;
    parsedScoreTwo = parsedTwo;
  }

  // Parse and validate the team assignment list
  let parsedTeams: TeamAssignment[];
  try {
    parsedTeams = teams;
    if (!Array.isArray(parsedTeams) || parsedTeams.length !== 2) {
      return Response.json({ error: "teams must contain exactly 2 teams" }, { status: 400 });
    }
    for (const team of parsedTeams) {
      if (!team.team || !Array.isArray(team.players)) {
        return Response.json({ error: "Invalid teams structure" }, { status: 400 });
      }
    }
  } catch {
    return Response.json({ error: "Invalid teams format" }, { status: 400 });
  }

  const when = new Date(dateTime);
  const formationAt = (idx: number) =>
    (parsedTeams[idx] && typeof parsedTeams[idx].formation === "string"
      ? parsedTeams[idx].formation
      : null) ?? null;

  // Every historical entry gets its occurrence Game up front, sharing the id
  // so cost/status/PATCH lookups keyed on historyId resolve the same row.
  // GameParticipant rows are written in the same transaction; no snapshot
  // blobs are stored.
  const history = await prisma.$transaction(async (tx) => {
    const game = await tx.game.create({
      data: {
        eventId: params.id ?? "",
        dateTime: when,
        status: "played",
        isFriendly: false,
        scoreOne: parsedScoreOne,
        scoreTwo: parsedScoreTwo,
        scoreSets: parsedScoreSets ? JSON.stringify(parsedScoreSets) : null,
        teamOneName,
        teamTwoName,
        teamOneFormation: formationAt(0),
        teamTwoFormation: formationAt(1),
        source: "historical",
        eloProcessed: false,
      },
    });
    await applyTeamsToGame(
      { id: game.id, eventId: params.id ?? "", dateTime: when },
      parsedTeams,
      tx,
    );
    return tx.gameHistory.create({
      data: {
        id: game.id,
        eventId: params.id ?? "",
        dateTime: when,
        teamOneName,
        teamTwoName,
        scoreOne: parsedScoreOne,
        scoreTwo: parsedScoreTwo,
        scoreSets: parsedScoreSets ? JSON.stringify(parsedScoreSets) : null,
        status: "played",
        source: "historical",
        eloProcessed: false,
      },
    });
  });

  const actor = session.user.name ?? session.user.email ?? "Unknown";
  const actorId = session.user.id;
  logEvent(params.id ?? "", "history_backfill_created", actor, actorId, {
    historyId: history.id,
    date: new Date(dateTime).toISOString().slice(0, 10),
  });

  return Response.json(
    {
      id: history.id,
      dateTime: history.dateTime.toISOString(),
      status: history.status,
      scoreOne: history.scoreOne,
      scoreTwo: history.scoreTwo,
      scoreSets: parseScoreSets(history.scoreSets),
      scoringType,
      teamOneName: history.teamOneName,
      teamTwoName: history.teamTwoName,
      teams: parsedTeams,
      createdAt: history.createdAt.toISOString(),
      source: history.source,
      eloProcessed: history.eloProcessed,
    },
    { status: 201 },
  );
};
