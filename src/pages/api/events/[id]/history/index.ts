import type { APIRoute } from "astro";
import { prisma } from "../../../../../lib/db.server";
import { parsePaginationParams, buildPaginatedResponse } from "../../../../../lib/pagination";
import { getSession } from "../../../../../lib/auth.helpers.server";
import { authorizeEventMutation, hasEventPasswordAccess } from "../../../../../lib/eventAuthz.server";
import { canReadEventFinances, resolveCompetitiveDataAccess } from "../../../../../lib/eventReadAccess.server";
import { authenticateRequest } from "../../../../../lib/authenticate.server";
import { rateLimitResponse } from "../../../../../lib/apiRateLimit.server";
import { logEvent } from "../../../../../lib/eventLog.server";
import { chargedParticipants, effectivePaymentRows, projectGameSettlement, resolveGameLineups, settlementPaymentsSnapshot, type CurrentGameSettlement } from "../../../../../lib/settlement.server";
import { buildMvpSummaries } from "../../../../../lib/mvp.server";
import { settledGameEditorsByOccurrence, settledGameIdsByOccurrence } from "../../../../../lib/participants.server";
import { occurrencePlayedNamesMap, servedTeamsSnapshots } from "../../../../../lib/gameRoster.server";
import { getScoringType, hasCompletedMatch, matchScoreFromSets, parseScalarScore, parseScoreSets, validateScoreSets, type SetScore } from "../../../../../lib/scoring";
import { applyTeamsSnapshotToGame } from "../../../../../lib/gameDualWrite.server";
import { computeSkillUpdates, type SkillPlayerInfo } from "../../../../../lib/skill";
import { normalizeName } from "../../../../../lib/snapshotParticipants";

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
  // (not in the Game row). Snapshot them so the UI can render the players that
  // were on the game even before the recurrence reset materialises a GameHistory.
  const teamResults = await prisma.teamResult.findMany({
    where: { eventId: params.id },
    include: { members: { orderBy: { order: "asc" } } },
  });
  const teamsSnapshotForGame = teamResults.length
    ? JSON.stringify(
        teamResults.map((tr) => ({
          team: tr.name,
          formation: tr.formation,
          players: tr.members.map((m) => ({ name: m.name, order: m.order, slot: m.slot })),
        })),
      )
    : null;

  // ELO deltas need a replay from the first game, so all rows are still read —
  // but only the columns the replay touches.
  const allHistory = await prisma.gameHistory.findMany({
    where: { eventId: params.id },
    orderBy: { dateTime: "asc" },
    select: { id: true, status: true, scoreOne: true, scoreTwo: true, teamsSnapshot: true, dateTime: true, isFriendly: true, createdAt: true },
  });
  // Resolve each history's Game through the shared chooser (a kickoff edit
  // re-times the Game away from its history's dateTime), so the served
  // lineup, the MVP card and the edit seat all read the same occurrence.
  const gameIdByHistoryId = await settledGameIdsByOccurrence(
    allHistory.map((h) => ({
      key: h.id,
      event,
      latestHistory: { id: h.id, teamsSnapshot: h.teamsSnapshot, dateTime: h.dateTime, createdAt: h.createdAt },
    })),
  );
  // The replay deltas are derived from the same durable lineups the card
  // serves, so a purged/merged name cannot survive in eloUpdates.
  const servedTeamsByHistoryId = await servedTeamsSnapshots(
    event.id,
    allHistory.map((h) => ({ key: h.id, gameId: gameIdByHistoryId.get(h.id) ?? null, dateTime: h.dateTime, teamsSnapshot: h.teamsSnapshot })),
  );
  const eloMap = computeHistoryDeltas(
    allHistory.map((h) => ({ ...h, teamsSnapshot: servedTeamsByHistoryId.get(h.id) ?? null })),
    await initialRatingsMap(params.id ?? ""),
  );

  // Dates with ANY source Game (played or not): their frozen payments
  // snapshot must never be served raw — a purge/merge would resurrect
  // erased names through the fallback below.
  const existingGameDates = new Set([
    ...(await prisma.game.findMany({
      where: { eventId: params.id, ...dateFilter },
      select: { dateTime: true },
      take: limit + 500,
    })).map((g) => g.dateTime.toISOString()),
  ]);

  // Merge legacy GameHistory + new Game rows into a unified response
  // ADR 0016 / 5rhgs71k: when the occurrence's Game exists, its GamePayment
  // roll is served as paymentsSnapshot — the frozen JSON stays only as
  // residue for pre-Game rows.
  //
  // Per-game payment config (mode + payer + participant rows) so the history
  // page can re-open the "who paid this game?" dialog on a past game, and so
  // its snapshot is the same projection /history/{id} serves. Only the page's
  // Game rows are loaded, which is enough: a GameHistory entry and its source
  // Game share a dateTime, so the Game is in the page window whenever the
  // GameHistory is.
  const totalFor = (g: (typeof playedGames)[number]) => g.costTotalAmount ?? eventCost?.totalAmount ?? 0;
  // Only players who played owe; same rule as the roll.
  const lineups = await resolveGameLineups(prisma, event, playedGames.map((g) => ({ id: g.id, dateTime: g.dateTime })));
  const paymentConfigByDate = new Map<string, CurrentGameSettlement>();
  const paymentsSnapshotByDate = new Map<string, string | null>();
  for (const g of canReadFinances ? playedGames : []) {
    const participants = chargedParticipants(g.participants, lineups.get(g.id), event.maxPlayers);
    const config = projectGameSettlement(g, participants, totalFor(g), event.maxPlayers);
    paymentConfigByDate.set(g.dateTime.toISOString(), config);
    const projected = settlementPaymentsSnapshot(config);
    // A Game whose roster is gone (legacy/backfilled rows) has no projected
    // rows; its durable roll is still the truth, through the same vacancy rule.
    const durable = projected === null && config.mode === "tracked" && g.payments.length > 0
      ? JSON.stringify(effectivePaymentRows(g, g.payments).map((p) => ({ playerName: p.eventPlayer?.name ?? p.playerName, amount: p.amount, status: p.status })))
      : null;
    paymentsSnapshotByDate.set(g.dateTime.toISOString(), projected ?? durable);
  }

  // Past lineups are served from the durable roll whenever the occurrence has a
  // Game; the frozen GameHistory snapshot is residue and is returned only for a
  // pre-Game (pre-backfill) row. Without this, a purge/merge that stopped
  // scrubbing the blob would still render the removed name on the card.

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
    teamsSnapshot: h.teamsSnapshot,
    paymentsSnapshot: !canReadFinances
      ? null
      : paymentsSnapshotByDate.has(h.dateTime.toISOString())
        ? (paymentsSnapshotByDate.get(h.dateTime.toISOString()) ?? null)
        : existingGameDates.has(h.dateTime.toISOString())
          ? null
          : h.paymentsSnapshot,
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
    teamsSnapshot: teamsSnapshotForGame, // reconstructed from event teamResults
    paymentsSnapshot: canReadFinances
      ? (paymentsSnapshotByDate.get(g.dateTime.toISOString()) ?? null)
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
  // — it carries the teamsSnapshot (players) and is the editable entity the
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
      (existing.teamsSnapshot && !h.teamsSnapshot) ||
      (Boolean(existing.teamsSnapshot) === Boolean(h.teamsSnapshot) &&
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
      teamsSnapshot: e.teamsSnapshot,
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
    mvpEntries,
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
  const editorMap = viewer && !allowedBySeam && !passwordHeld && !event.accessPassword
    ? await settledGameEditorsByOccurrence(
        paginated.data.map((entry) => ({
          key: entry.id,
          event,
          // A history-backed entry is a settled occurrence (its id makes the
          // frozen-name bridge off-limits); a bare live Game is not.
          latestHistory: {
            id: gameHistoryIds.has(entry.id) ? entry.id : undefined,
            teamsSnapshot: entry.teamsSnapshot,
            dateTime: new Date(entry.dateTime),
          },
          allowLiveRoster: liveGameIds.has(entry.id),
        })),
        viewer.id ?? "",
      )
    : null;
  const data = paginated.data.map((entry) => {
    // Only GameHistory-backed entries are overridden: a bare live Game's
    // teamsSnapshot already comes from the current draw (teamResults), not the
    // frozen row this rule governs.
    const served = gameHistoryIds.has(entry.id) ? servedTeamsByHistoryId.get(entry.id) : undefined;
    return {
      ...entry,
      ...(served !== undefined ? { teamsSnapshot: served } : {}),
      viewerCanEdit: allowedBySeam || passwordHeld || (editorMap?.get(entry.id) ?? false),
    };
  });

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
  history: { id: string; status: string; scoreOne: number | null; scoreTwo: number | null; teamsSnapshot: string | null; dateTime: Date; isFriendly?: boolean }[],
  initialRatings?: Map<string, number>,
): Map<string, { name: string; delta: number }[]> {
  const result = new Map<string, { name: string; delta: number }[]>();
  const state = new Map<string, SkillPlayerInfo>();

  const sorted = [...history].sort((a, b) => a.dateTime.getTime() - b.dateTime.getTime());

  for (const game of sorted) {
    if (game.status !== "played" || game.isFriendly || game.scoreOne === null || game.scoreTwo === null || !game.teamsSnapshot) continue;

    let teams: { team: string; players: { name: string; order: number }[] }[];
    try { teams = JSON.parse(game.teamsSnapshot); } catch { continue; }
    if (teams.length !== 2) continue;

    // The served snapshot keeps its stored casing, so the same person can be
    // replayed under different spellings across games ("sam" then "Sam").
    // Carry their posterior across by exact name first, then a unique
    // normalized match — the same rule the rating writer canonicalizes by —
    // while the emitted delta keeps this game's served spelling, which is
    // what the history card matches chips against.
    const infoFor = (servedName: string): SkillPlayerInfo => {
      const exact = state.get(servedName);
      if (exact) return exact;
      const needle = normalizeName(servedName);
      const matches = [...new Set(state.values())].filter((i) => normalizeName(i.name) === needle);
      if (matches.length === 1) return matches[0];
      let seeded = initialRatings?.get(servedName);
      if (seeded === undefined && initialRatings) {
        const seedMatches = [...initialRatings.entries()].filter(([k]) => normalizeName(k) === needle);
        if (seedMatches.length === 1) seeded = seedMatches[0][1];
      }
      const info: SkillPlayerInfo = { name: servedName, rating: seeded ?? 1000, gamesPlayed: 0 };
      state.set(servedName, info);
      return info;
    };

    const infos: SkillPlayerInfo[] = [];
    for (const team of teams) {
      for (const p of team.players) {
        infos.push(infoFor(p.name));
      }
    }

    const updates = computeSkillUpdates(infos, teams, game.scoreOne, game.scoreTwo);
    for (const u of updates) {
      const needle = normalizeName(u.name);
      const prev = infos.find((i) => normalizeName(i.name) === needle) ?? state.get(u.name);
      // One tracked posterior per normalized name: supersede any entry kept
      // under an earlier spelling so the next lookup stays unambiguous.
      for (const key of [...state.keys()]) {
        if (key !== u.name && normalizeName(key) === needle) state.delete(key);
      }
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

  const { dateTime, teamOneName, teamTwoName, scoreOne, scoreTwo, scoreSets: scoreSetsInput, teamsSnapshot } = body;
  const scoringType = getScoringType(event.sport);

  if (!dateTime || !teamOneName || !teamTwoName || !teamsSnapshot) {
    return Response.json(
      { error: "Missing required fields: dateTime, teamOneName, teamTwoName, teamsSnapshot" },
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

  // Parse and validate teamsSnapshot structure
  let parsedTeams: { team: string; formation?: string | null; players: { name: string; order: number; slot?: number | null }[] }[];
  try {
    parsedTeams = teamsSnapshot;
    if (!Array.isArray(parsedTeams) || parsedTeams.length !== 2) {
      return Response.json({ error: "teamsSnapshot must contain exactly 2 teams" }, { status: 400 });
    }
    for (const team of parsedTeams) {
      if (!team.team || !Array.isArray(team.players)) {
        return Response.json({ error: "Invalid teamsSnapshot structure" }, { status: 400 });
      }
    }
  } catch {
    return Response.json({ error: "Invalid teamsSnapshot format" }, { status: 400 });
  }

  const when = new Date(dateTime);
  const formationAt = (idx: number) =>
    (parsedTeams[idx] && typeof parsedTeams[idx].formation === "string"
      ? parsedTeams[idx].formation
      : null) ?? null;

  // Dual-write (ADR 0016): every historical entry gets its occurrence Game up
  // front, sharing the id so cost/status/PATCH lookups keyed on historyId
  // resolve the same row. Created inside one transaction so a history row can
  // never exist without its Game.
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
        teamsSnapshot: JSON.stringify(teamsSnapshot),
        status: "played",
        source: "historical",
        eloProcessed: false,
      },
    });
  });

  // GameParticipant roster from the snapshot (team/slot/order), mirroring the
  // unified backfill shape.
  await applyTeamsSnapshotToGame(
    { id: history.id, eventId: params.id ?? "", dateTime: history.dateTime },
    history.teamsSnapshot,
  );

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
      teamsSnapshot: history.teamsSnapshot,
      createdAt: history.createdAt.toISOString(),
      source: history.source,
      eloProcessed: history.eloProcessed,
    },
    { status: 201 },
  );
};
