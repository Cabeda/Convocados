import type { APIRoute } from "astro";
import { prisma } from "../../../lib/db.server";
import { getSession } from "../../../lib/auth.helpers.server";
import { authenticateRequest } from "../../../lib/authenticate.server";
import { calculateAttendance } from "../../../lib/attendance";
import { occurrenceRosterNamesMap, occurrenceTeamsMap, servedTeamsSnapshots } from "../../../lib/gameRoster.server";
import { settledGameIdsByOccurrence } from "../../../lib/participants.server";
import { derivePlayerProgress, type FormResult, type PlayerProgressSeason } from "../../../lib/playerProgress";
import { parseTeamsSnapshot, type SnapshotTeams } from "../../../lib/gameSnapshot";
import { activeSeasonWhere } from "../../../lib/stakesPreview.server";
import { getSeasonRankPayload } from "../../../lib/seasonRank.server";
import { tierProgress, TIER_NAMES } from "../../../lib/seasonRank";
import { normalizeName, resolveBallotName } from "../../../lib/snapshotParticipants";

export const GET: APIRoute = async ({ request }) => {
  // Support both OAuth bearer tokens and session cookies
  const authCtx = await authenticateRequest(request);
  const session = authCtx ? null : await getSession(request);
  const userId = authCtx?.userId ?? session?.user?.id;
  if (!userId) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const userName = session?.user?.name
    ?? (await prisma.user.findUnique({ where: { id: userId }, select: { name: true } }))?.name
    ?? "";

  // Get all PlayerRating entries for this user across all events
  const ratings = await prisma.playerRating.findMany({
    where: { userId },
    include: {
      event: {
        select: { id: true, title: true, sport: true },
      },
    },
    orderBy: { rating: "desc" },
  });

  // Also find ratings by name match for events where user is a player but userId wasn't set on rating
  const playerEvents = await prisma.player.findMany({
    where: { userId },
    select: { id: true, eventId: true, name: true },
  });

  const ratingEventIds = new Set(ratings.map((r) => r.eventId));
  const missingEvents = playerEvents.filter((p) => !ratingEventIds.has(p.eventId));

  const extraRatings = missingEvents.length > 0
    ? await prisma.playerRating.findMany({
        where: {
          OR: missingEvents.map((p) => ({
            eventId: p.eventId,
            name: p.name,
          })),
        },
        include: {
          event: {
            select: { id: true, title: true, sport: true },
          },
        },
      })
    : [];

  const allRatings = [...ratings, ...extraRatings];

  // Deduplicate by eventId (prefer the one with userId set)
  const byEvent = new Map<string, typeof allRatings[number]>();
  for (const r of allRatings) {
    const existing = byEvent.get(r.eventId);
    if (!existing || (r.userId && !existing.userId)) {
      byEvent.set(r.eventId, r);
    }
  }

  const uniqueRatings = Array.from(byEvent.values());

  // Count MVP awards per event and total — computed after playerNameByEvent is built (below)
  // TODO: optimize — currently fetches ALL votes for all events; consider a DB-level aggregation
  const allEventIds = uniqueRatings.map((r) => r.eventId);
  const mvpVotes = allEventIds.length > 0
    ? await prisma.mvpVote.findMany({
        where: {
          gameHistory: { eventId: { in: allEventIds } },
        },
        select: {
          votedForPlayerId: true,
          votedForName: true,
          voterPlayerId: true,
          voterName: true,
          createdAt: true,
          gameHistoryId: true,
          gameHistory: { select: { eventId: true } },
        },
      })
    : [];

  // Tally votes per game by the canonical participant, the way the MVP
  // ballot readers resolve them through the linked rows: a vote stored by
  // Player id carries that row's spelling (`Sam`), a name-path vote carries
  // the ballot spelling (`SAM`), and both are the same renamed player when
  // the rows link to one account. Keying by the stored name alone splits
  // that tally 1+1; keying by lowercase would merge a genuinely distinct
  // Sam/SAM pair on different accounts. So, mirroring `resolveBallotName`:
  // the vote's own id row decides and never falls through to a namesake
  // when it exists unlinked; names resolve exact-case first, then a
  // normalized row only when it is unique over ALL rows and the
  // counterpart table's exact row links to the same account. A vote a row
  // names but no linked row claims stays name-keyed and blocked — its
  // lowercase name must not award a linked case-variant namesake.
  type StatRow = { id: string; name: string; userId: string | null };
  const statRowsByEvent = new Map<string, { players: StatRow[]; eventPlayers: StatRow[] }>();
  if (allEventIds.length > 0) {
    const [statPlayers, statEventPlayers] = await Promise.all([
      prisma.player.findMany({
        where: { eventId: { in: allEventIds } },
        select: { id: true, name: true, userId: true, eventId: true },
      }),
      prisma.eventPlayer.findMany({
        where: { eventId: { in: allEventIds } },
        select: { id: true, name: true, userId: true, eventId: true },
      }),
    ]);
    for (const row of statPlayers) {
      const bucket = statRowsByEvent.get(row.eventId) ?? { players: [], eventPlayers: [] };
      bucket.players.push(row);
      statRowsByEvent.set(row.eventId, bucket);
    }
    for (const row of statEventPlayers) {
      const bucket = statRowsByEvent.get(row.eventId) ?? { players: [], eventPlayers: [] };
      bucket.eventPlayers.push(row);
      statRowsByEvent.set(row.eventId, bucket);
    }
  }
  // Ballots per history, resolved the way the MVP readers resolve them
  // (settled Game through the chooser, snapshot only when none resolves):
  // a pre-fix vote stored under a renamed player's legacy Player id
  // canonicalises to the ballot entry that row resolved to at write time,
  // which is not always its own account (see canonicalVote below).
  const ballotByHistory = new Map<string, string[]>();
  // The sides each occurrence was played on, served from the durable Game
  // roster (frozen snapshot only pre-Game) — the same served lineup the
  // history list shows, so form cannot credit a side the snapshot froze
  // before a roster edit/rename.
  const servedTeamsByHistory = new Map<string, string | null>();
  // The structured sides for a chooser-resolved Game (the same resolution
  // `occurrenceRoster` gives the postgame banner): the form reads its side
  // from these directly, so a duplicate-player frozen snapshot — unparseable
  // under the strict snapshot rules, and a served string built from a Game
  // whose participants carry a case-duplicate name — cannot veto a game the
  // Game rows drew. Still gated below on the served read having succeeded.
  const structuredTeamsByHistory = new Map<string, SnapshotTeams | null>();
  // The chooser-resolved Game per history, so duplicate histories (the
  // original row and the advance's outgoing duplicate) can collapse onto
  // their one Game when occurrences are counted below.
  const gameIdByHistory = new Map<string, string | null>();
  // Whether the initial histories/events load (below) failed. The rows
  // are loaded again later for attendance, so the enrichment and form
  // fallbacks consult this flag to blank served/ballot for those rows
  // instead of resurrecting the frozen snapshot via dateTime pairing or
  // `row.teamsSnapshot` — a transient failure on that one read must not
  // credit a game (or a win) the durable roster did not record.
  let initialBallotLoadFailed = false;
  if (allEventIds.length > 0) {
    try {
      const [statHistories, statEvents] = await Promise.all([
        prisma.gameHistory.findMany({
          where: { eventId: { in: allEventIds } },
          select: { id: true, eventId: true, dateTime: true, teamsSnapshot: true },
        }),
        prisma.event.findMany({
          where: { id: { in: allEventIds } },
          select: { id: true, dateTime: true, currentGameId: true },
        }),
      ]);
      const statEventById = new Map(statEvents.map((e) => [e.id, e]));
      const historiesByStatEvent = new Map<string, typeof statHistories>();
      for (const h of statHistories) {
        const list = historiesByStatEvent.get(h.eventId) ?? [];
        list.push(h);
        historiesByStatEvent.set(h.eventId, list);
      }
      for (const [eid, rowsForEvent] of historiesByStatEvent) {
        const statEvent = statEventById.get(eid);
        if (!statEvent) {
          // Same isolation as the chooser/ballot catch below: no event row
          // means no chooser/served resolution for this event, so blank it
          // instead of letting enrichment/form resurrect the snapshot.
          for (const h of rowsForEvent) {
            servedTeamsByHistory.set(h.id, null);
            structuredTeamsByHistory.set(h.id, null);
            ballotByHistory.set(h.id, []);
          }
          continue;
        }
        const blankServed = () => {
          for (const h of rowsForEvent) servedTeamsByHistory.set(h.id, null);
        };
        let gameIds: Awaited<ReturnType<typeof settledGameIdsByOccurrence>>;
        try {
          gameIds = await settledGameIdsByOccurrence(
            rowsForEvent.map((h) => ({
              key: h.id,
              event: statEvent,
              latestHistory: { id: h.id, dateTime: h.dateTime, teamsSnapshot: h.teamsSnapshot },
            })),
          );
          for (const [historyId, gameId] of gameIds) gameIdByHistory.set(historyId, gameId);
          const namesByHistory = await occurrenceRosterNamesMap(
            eid,
            rowsForEvent.map((h) => ({
              key: h.id,
              gameId: gameIds.get(h.id) ?? null,
              historyId: h.id,
              dateTime: h.dateTime,
              teamsSnapshot: h.teamsSnapshot,
            })),
          );
          for (const [historyId, names] of namesByHistory) ballotByHistory.set(historyId, names);
          const teamsByHistory = await occurrenceTeamsMap(
            eid,
            rowsForEvent.map((h) => ({
              key: h.id,
              gameId: gameIds.get(h.id) ?? null,
              historyId: h.id,
              dateTime: h.dateTime,
              teamsSnapshot: h.teamsSnapshot,
            })),
          );
          for (const [historyId, teams] of teamsByHistory) structuredTeamsByHistory.set(historyId, teams);
        } catch {
          // Isolated to this event, like the served read below: its form
          // blanks (served null) rather than resurrecting the frozen teams,
          // and later events keep their own ballot/chooser/served maps.
          // The ballot blanks too (present-but-empty), so the enrichment
          // below takes its ballot branch with no names instead of
          // re-running this failing read — a persistent failure would
          // abort the whole response, and a chooser-only failure would
          // succeed there via dateTime pairing and credit attendance from
          // the frozen snapshot while the form blanks.
          blankServed();
          for (const h of rowsForEvent) {
            ballotByHistory.set(h.id, []);
            structuredTeamsByHistory.set(h.id, null);
          }
          continue;
        }
        try {
          const servedTeams = await servedTeamsSnapshots(
            eid,
            rowsForEvent.map((h) => ({
              key: h.id,
              gameId: gameIds.get(h.id) ?? null,
              dateTime: h.dateTime,
              teamsSnapshot: h.teamsSnapshot,
            })),
          );
          for (const [historyId, served] of servedTeams) servedTeamsByHistory.set(historyId, served);
        } catch {
          // Blank this event's form — a served null, never the frozen teams;
          // the ballot resolution above (and the tally it feeds) is unaffected.
          blankServed();
        }
      }
    } catch {
      // Ballot resolution is an enhancement over the row-keyed tally below;
      // a failure keeps the existing per-vote canonicalisation. But the
      // rows loaded again below must not fall back to the frozen snapshot:
      // record the failure so enrichment blanks their names and the form
      // loop serves null instead of `row.teamsSnapshot`.
      initialBallotLoadFailed = true;
    }
  }
  const canonicalVote = (v: (typeof mvpVotes)[number]): { key: string; userId?: string; blocked?: boolean } => {
    const fallback = { key: `name:${v.votedForName}` };
    const rows = statRowsByEvent.get(v.gameHistory.eventId);
    if (!rows) return fallback;
    if (!v.votedForPlayerId.startsWith("name:")) {
      const playerRow = rows.players.find((r) => r.id === v.votedForPlayerId);
      const idRow = playerRow ?? rows.eventPlayers.find((r) => r.id === v.votedForPlayerId);
      if (idRow) {
        if (playerRow?.userId) {
          // A renamed player's legacy Player row (`Sam`, linked account B
          // whose EventPlayer is `SAM`) stored pre-fix votes by its id.
          // Those tallied at write time to the entry the row resolved to:
          // B's own entry when it was on the ballot, else the same-named
          // entry (another account) — so the ballot, not the row's
          // account, decides the award, mirroring buildBallotParticipants.
          const linkedEP = rows.eventPlayers.find((e) => e.userId === playerRow.userId);
          const ballot = ballotByHistory.get(v.gameHistoryId);
          if (ballot?.length && linkedEP && linkedEP.name !== playerRow.name) {
            const entryForLinkedEP = ballot.find(
              (n) => resolveBallotName(ballot, n, rows.eventPlayers, rows.players)?.id === linkedEP.id,
            );
            const entry = entryForLinkedEP ?? (ballot.includes(playerRow.name) ? playerRow.name : undefined);
            if (entry) {
              const entryPlayer = resolveBallotName(ballot, entry, rows.players, rows.eventPlayers, true);
              const entryEventPlayer = resolveBallotName(ballot, entry, rows.eventPlayers, rows.players);
              const entryUsers = new Set(
                [entryPlayer?.userId, entryEventPlayer?.userId].filter((id): id is string => !!id),
              );
              if (entryUsers.size === 1) {
                const [entryUserId] = entryUsers;
                return { key: `user:${entryUserId}`, userId: entryUserId };
              }
              if (entryPlayer || entryEventPlayer) return { ...fallback, blocked: true };
              return fallback;
            }
          }
          return { key: `user:${playerRow.userId}`, userId: playerRow.userId };
        }
        if (idRow.userId) return { key: `user:${idRow.userId}`, userId: idRow.userId };
        return { ...fallback, blocked: true };
      }
    }
    const nameVote = v.votedForPlayerId.startsWith("name:") ? v.votedForPlayerId.slice(5) : v.votedForName;
    const rawBallot = ballotByHistory.get(v.gameHistoryId) ?? [];
    const ballot = rawBallot.length > 0 ? rawBallot : [nameVote];
    let entryName: string | undefined;
    if (rawBallot.length > 0) {
      if (rawBallot.includes(nameVote)) {
        entryName = nameVote;
      } else {
        const normalized = rawBallot.filter((n) => normalizeName(n) === normalizeName(nameVote));
        entryName = normalized.length === 1 ? normalized[0] : undefined;
      }
    } else {
      entryName = nameVote;
    }
    const resolved = entryName
      ? [
          resolveBallotName(ballot, entryName, rows.players, rows.eventPlayers, true),
          resolveBallotName(ballot, entryName, rows.eventPlayers, rows.players),
        ].filter((r) => r !== undefined)
      : [];
    const linkedUsers = new Set(
      resolved.filter((r) => r.userId).map((r) => r.userId as string),
    );
    if (linkedUsers.size === 1) {
      const [linkedUserId] = linkedUsers;
      return { key: `user:${linkedUserId}`, userId: linkedUserId };
    }
    if (resolved.length > 0) return { ...fallback, blocked: true };
    const hasNormalizedMatch = rawBallot.length > 0
      ? rawBallot.some((n) => normalizeName(n) === normalizeName(nameVote))
      : [...rows.players, ...rows.eventPlayers]
        .some((r) => normalizeName(r.name) === normalizeName(nameVote));
    return hasNormalizedMatch ? { ...fallback, blocked: true } : fallback;
  };
  const votesByGame = new Map<string, Map<string, { name: string; count: number; eventId: string; userId?: string; blocked?: boolean }>>();
  for (const v of mvpVotes) {
    const gameId = v.gameHistoryId;
    if (!votesByGame.has(gameId)) votesByGame.set(gameId, new Map());
    const gameTally = votesByGame.get(gameId);
    if (!gameTally) continue;
    const canonical = canonicalVote(v);
    const existing = gameTally.get(canonical.key);
    if (existing) {
      existing.count++;
    } else {
      gameTally.set(canonical.key, { name: v.votedForName, count: 1, eventId: v.gameHistory.eventId, userId: canonical.userId, blocked: canonical.blocked });
    }
  }

  // Aggregate summary
  const totalGames = uniqueRatings.reduce((sum, r) => sum + r.gamesPlayed, 0);
  const totalWins = uniqueRatings.reduce((sum, r) => sum + r.wins, 0);
  const totalDraws = uniqueRatings.reduce((sum, r) => sum + r.draws, 0);
  const totalLosses = uniqueRatings.reduce((sum, r) => sum + r.losses, 0);
  const avgRating = uniqueRatings.length > 0
    ? uniqueRatings.reduce((sum, r) => sum + r.rating, 0) / uniqueRatings.length
    : 0;
  const winRate = totalGames > 0 ? totalWins / totalGames : 0;
  const bestRating = uniqueRatings.length > 0
    ? Math.max(...uniqueRatings.map((r) => r.rating))
    : 0;

  // Per-event breakdown with attendance
  const eventIds = uniqueRatings.map((r) => r.eventId);
  const histories = eventIds.length > 0
    ? await prisma.gameHistory.findMany({
        where: { eventId: { in: eventIds } },
        select: { id: true, eventId: true, status: true, dateTime: true, teamsSnapshot: true, scoreOne: true, scoreTwo: true },
        orderBy: { dateTime: "asc" },
      })
    : [];

  const historyByEvent = new Map<string, typeof histories>();
  for (const h of histories) {
    const arr = historyByEvent.get(h.eventId) ?? [];
    arr.push(h);
    historyByEvent.set(h.eventId, arr);
  }

  // Get the player name used in each event
  const playerNameByEvent = new Map<string, string>();
  for (const r of uniqueRatings) {
    playerNameByEvent.set(r.eventId, r.name);
  }

  // Goals and assists are replayed from Match Events (ADR 0039), matched to the
  // player's name within each event — the same identity resolution MVP uses.
  const myMatchEvents = uniqueRatings.length > 0
    ? await prisma.matchEvent.findMany({
        where: { gameHistory: { eventId: { in: uniqueRatings.map((r) => r.eventId) } } },
        select: {
          type: true,
          count: true,
          scorerName: true,
          assistName: true,
          gameHistoryId: true,
          gameHistory: { select: { eventId: true, dateTime: true } },
        },
      })
    : [];

  const goalsByEvent = new Map<string, number>();
  const assistsByEvent = new Map<string, number>();
  let totalGoals = 0;
  let totalAssists = 0;
  for (const e of myMatchEvents) {
    const eventId = e.gameHistory.eventId;
    const playerName = playerNameByEvent.get(eventId);
    if (!playerName) continue;
    const lower = playerName.toLowerCase();
    if (e.type === "goal" && e.scorerName.toLowerCase() === lower) {
      const n = e.count ?? 1;
      totalGoals += n;
      goalsByEvent.set(eventId, (goalsByEvent.get(eventId) ?? 0) + n);
    }
    if (e.assistName && e.assistName.toLowerCase() === lower) {
      totalAssists++;
      assistsByEvent.set(eventId, (assistsByEvent.get(eventId) ?? 0) + 1);
    }
  }

  // Compute MVP awards now that playerNameByEvent is available
  const mvpAwardsByEvent = new Map<string, number>();
  let totalMvpAwards = 0;
  for (const [, gameTally] of votesByGame) {
    const maxVotes = Math.max(...Array.from(gameTally.values()).map((t) => t.count));
    if (maxVotes < 1) continue;
    const mvps = Array.from(gameTally.values()).filter((t) => t.count === maxVotes);
    for (const mvp of mvps) {
      const playerName = playerNameByEvent.get(mvp.eventId);
      // A canonically resolved winner is awarded by account, never by a
      // lowercase name a distinct case-variant namesake would also match;
      // the name comparison remains only for votes no row resolves.
      const isMine = mvp.userId
        ? mvp.userId === userId
        : mvp.blocked
          ? false
          : !!playerName && mvp.name.toLowerCase() === playerName.toLowerCase();
      if (isMine) {
        totalMvpAwards++;
        mvpAwardsByEvent.set(mvp.eventId, (mvpAwardsByEvent.get(mvp.eventId) ?? 0) + 1);
      }
    }
  }

  // Who-played from the same resolved ballot the vote tally uses (durable
  // Game through the chooser, snapshot only when none resolves), so attendance
  // and progress cannot disagree with the ballot/banner after a kickoff edit.
  const enrichedHistoryByEvent = new Map(
    await Promise.all(
      [...historyByEvent.entries()].map(async ([eid, rows]) => {
        // One Game, one occurrence: the original history and the advance's
        // outgoing duplicate resolve to the same Game, so counting both
        // would double-count attendance and form. Prefer the sibling
        // carrying the frozen snapshot (as `loadReplayGames` does); rows
        // with no resolved Game still count individually.
        const collapse = <T extends { id: string; dateTime: Date; teamsSnapshot: string | null }>(list: T[]): T[] => {
          const byGameId = new Map<string, T>();
          for (const row of list) {
            const gameId = gameIdByHistory.get(row.id) ?? null;
            const key = gameId ?? `history:${row.id}`;
            const kept = byGameId.get(key);
            if (!kept || (kept.teamsSnapshot === null && row.teamsSnapshot !== null)) {
              byGameId.set(key, row);
            }
          }
          return [...byGameId.values()].sort((a, b) => a.dateTime.getTime() - b.dateTime.getTime());
        };
        if (initialBallotLoadFailed) {
          // The initial load failed, so no ballot/served resolution ran for
          // any event: blank this event's names and served teams instead
          // of re-reading via dateTime pairing, which would credit the
          // frozen snapshot for a re-timed occurrence.
          for (const h of rows) servedTeamsByHistory.set(h.id, null);
          return [eid, collapse(rows.map((h) => ({ ...h, playerNames: [] as string[] })))] as const;
        }
        if (rows.every((h) => ballotByHistory.has(h.id))) {
          return [eid, collapse(rows.map((h) => ({ ...h, playerNames: ballotByHistory.get(h.id) ?? [] })))] as const;
        }
        // Partial ballot: some row of this event never resolved through
        // the chooser (e.g. it settled after the ballot load). Blank the
        // whole event — names and served teams — rather than re-reading
        // by dateTime pairing, which would miss a re-timed Game and
        // resurrect the frozen snapshot names/side, disagreeing with the
        // rows the chooser already resolved. Same blanking as a failed
        // fallback read, scoped to this event only.
        for (const h of rows) servedTeamsByHistory.set(h.id, null);
        return [eid, collapse(rows.map((h) => ({ ...h, playerNames: [] as string[] })))] as const;
      }),
    ),
  );

  const events = uniqueRatings
    .sort((a, b) => b.rating - a.rating)
    .map((r) => {
      const eventHistory = enrichedHistoryByEvent.get(r.eventId) ?? [];
      const attendanceResult = calculateAttendance(eventHistory);
      const playerName = playerNameByEvent.get(r.eventId) ?? userName;
      const playerAttendance = attendanceResult.players.find(
        (p) => p.name.toLowerCase() === playerName.toLowerCase(),
      );

      return {
        eventId: r.eventId,
        eventTitle: r.event.title,
        sport: r.event.sport,
        rating: Math.round(r.rating),
        gamesPlayed: r.gamesPlayed,
        wins: r.wins,
        draws: r.draws,
        losses: r.losses,
        winRate: r.gamesPlayed > 0 ? Math.round((r.wins / r.gamesPlayed) * 100) / 100 : 0,
        attendance: playerAttendance
          ? {
              gamesPlayed: playerAttendance.gamesPlayed,
              totalGames: playerAttendance.totalGames,
              attendanceRate: playerAttendance.attendanceRate,
              currentStreak: playerAttendance.currentStreak,
            }
          : null,
        mvpAwards: mvpAwardsByEvent.get(r.eventId) ?? 0,
        goals: goalsByEvent.get(r.eventId) ?? 0,
        assists: assistsByEvent.get(r.eventId) ?? 0,
      };
    });

  // ── Player progress (engagement block) ──────────────────────────────────
  // Derived from the rows already loaded above: enriched rosters give played
  // games / co-players / quest / streaks, served teams+scores give form.
  const myNames = new Set([...playerNameByEvent.values()].map((n) => n.toLowerCase()));
  const hasMe = (names: string[] | undefined, eventId: string) => {
    const mine = (playerNameByEvent.get(eventId) ?? "").toLowerCase();
    return !!names?.some((n) => n.toLowerCase() === mine);
  };

  const playedRows: {
    eventId: string;
    dateTime: Date;
    result: FormResult | null;
    playerNames: string[];
  }[] = [];
  for (const [eid, rows] of enrichedHistoryByEvent) {
    for (const row of rows) {
      if (row.status !== "played" || !hasMe(row.playerNames, eid)) continue;
      let result: FormResult | null = null;
      // Served teams (durable Game roster, frozen only pre-Game) decide the
      // side — never a served `null` falling back to the frozen snapshot,
      // which would resurrect a ghost side on an emptied roster.
      // A row absent from the served map never serves the frozen
      // snapshot: a successful resolution sets an entry for every row
      // (pre-Game rows carry their frozen teams as that entry), so
      // absence is a failure blank, like the initial-load flag above.
      const servedSnapshot = initialBallotLoadFailed
        ? null
        : servedTeamsByHistory.has(row.id)
          ? servedTeamsByHistory.get(row.id) ?? null
          : null;
      // A chooser-resolved Game decides the side from its structured lineup
      // (the `occurrenceRoster`/`loadReplayGames` resolution), still gated on
      // the served read above having succeeded — a served null stays blank.
      // Only an unresolved (pre-Game) occurrence reads the frozen snapshot
      // through the strict parser, so a duplicate-player snapshot with no
      // Game to fall back to earns no form letter, exactly as replay and
      // standings skip it, instead of crediting its first-listed side.
      const resolvedGameId = gameIdByHistory.get(row.id) ?? null;
      const structuredTeams = resolvedGameId ? structuredTeamsByHistory.get(row.id) ?? null : null;
      const teams: SnapshotTeams | null = resolvedGameId
        ? servedSnapshot !== null && structuredTeams && structuredTeams.every((t) => t.players.length > 0)
          ? structuredTeams
          : null
        : parseTeamsSnapshot(servedSnapshot);
      if (teams && row.scoreOne !== null && row.scoreTwo !== null) {
        const mine = (playerNameByEvent.get(eid) ?? "").toLowerCase();
        const idx = teams.findIndex((t) => t.players.some((n) => n.toLowerCase() === mine));
        if (idx >= 0) {
          const mineScore = idx === 0 ? row.scoreOne : row.scoreTwo;
          const theirs = idx === 0 ? row.scoreTwo : row.scoreOne;
          result = mineScore > theirs ? "W" : mineScore < theirs ? "L" : "D";
        }
      }
      playedRows.push({ eventId: eid, dateTime: row.dateTime, result, playerNames: row.playerNames ?? [] });
    }
  }
  playedRows.sort((a, b) => a.dateTime.getTime() - b.dateTime.getTime());
  const form = playedRows.flatMap((r) => (r.result ? [r.result] : [])).slice(-5);

  const coPlayerSet = new Set<string>();
  for (const r of playedRows) {
    for (const n of r.playerNames) {
      const lower = n.toLowerCase();
      if (!myNames.has(lower)) coPlayerSet.add(lower);
    }
  }

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const questPlayedThisMonth = playedRows.filter((r) => r.dateTime >= monthStart).length;

  let questScoredThisMonth = false;
  const goalsPerGame = new Map<string, number>();
  const goalsPerMonth = new Map<string, number>();
  for (const e of myMatchEvents) {
    const mine = (playerNameByEvent.get(e.gameHistory.eventId) ?? "").toLowerCase();
    if (e.type !== "goal" || e.scorerName.toLowerCase() !== mine) continue;
    const n = e.count ?? 1;
    if (e.gameHistory.dateTime >= monthStart) questScoredThisMonth = true;
    goalsPerGame.set(e.gameHistoryId, (goalsPerGame.get(e.gameHistoryId) ?? 0) + n);
    const key = `${e.gameHistory.dateTime.getFullYear()}-${e.gameHistory.dateTime.getMonth()}`;
    goalsPerMonth.set(key, (goalsPerMonth.get(key) ?? 0) + n);
  }
  const hatTrick = [...goalsPerGame.values()].some((n) => n >= 3);
  const bestMonthGoals = goalsPerMonth.size ? Math.max(...goalsPerMonth.values()) : 0;

  const myPlayerIds = new Set(playerEvents.map((p) => p.id));
  const questVotedMvpThisMonth = mvpVotes.some((v) => {
    if (v.createdAt < monthStart) return false;
    if (myPlayerIds.has(v.voterPlayerId)) return true;
    const mine = (playerNameByEvent.get(v.gameHistory.eventId) ?? "").toLowerCase();
    return v.voterName.toLowerCase() === mine;
  });

  const eventsByGames = [...events].sort((a, b) => b.gamesPlayed - a.gamesPlayed);
  const primary = eventsByGames[0] ?? null;

  // Longest attendance run in the primary event (same roster rule as attendance).
  let longestStreak = 0;
  if (primary) {
    let run = 0;
    for (const row of enrichedHistoryByEvent.get(primary.eventId) ?? []) {
      if (row.status !== "played" || !(row.playerNames?.length)) continue;
      run = hasMe(row.playerNames, primary.eventId) ? run + 1 : 0;
      longestStreak = Math.max(longestStreak, run);
    }
  }
  const streak = primary?.attendance?.currentStreak ?? 0;

  // Active-Season standing + chase target. Optional block: stats must never
  // fail because a Season replay did.
  let season: PlayerProgressSeason | null = null;
  try {
    const actives = eventsByGames.length > 0
      ? await prisma.season.findMany({
          where: { OR: eventsByGames.map((ev) => activeSeasonWhere(ev.eventId, now)) },
          orderBy: { registrationOpensAt: "desc" },
          select: { id: true, eventId: true },
        })
      : [];
    for (const ev of eventsByGames) {
      const active = actives.find((s) => s.eventId === ev.eventId);
      if (!active) continue;
      const payload = await getSeasonRankPayload(ev.eventId, active.id);
      const mineName = (playerNameByEvent.get(ev.eventId) ?? "").toLowerCase();
      const mine = payload?.players.find((p) => p.name.toLowerCase() === mineName);
      if (!payload?.enabled || !mine) continue;
      const tp = tierProgress(mine.display, mine.tier, payload.edges);
      const above = payload.players
        .filter((p) => p.display > mine.display)
        .sort((a, b) => a.display - b.display)[0];
      season = {
        eventId: ev.eventId,
        eventTitle: ev.eventTitle,
        rp: mine.display,
        tierName: mine.tierName ?? TIER_NAMES[mine.tier] ?? null,
        nextTierName: tp.nextTier !== null ? (TIER_NAMES[tp.nextTier] ?? null) : null,
        toNextRp: tp.toNext,
        pct: tp.pct,
        chaseName: above ? above.name : null,
        chaseGap: above ? above.display - mine.display : null,
      };
      break;
    }
  } catch {
    season = null;
  }

  const progress = derivePlayerProgress({
    totalGames,
    totalWins,
    totalGoals,
    totalMvps: totalMvpAwards,
    form,
    streak,
    longestStreak,
    coPlayers: coPlayerSet.size,
    hatTrick,
    everPresent: events.some(
      (e) => (e.attendance?.attendanceRate ?? 0) >= 0.9 && (e.attendance?.gamesPlayed ?? 0) >= 10,
    ),
    questPlayedThisMonth,
    questScoredThisMonth,
    questVotedMvpThisMonth,
    bestMonthGoals,
    season,
  });

  return Response.json({
    summary: {
      totalGames,
      totalWins,
      totalDraws,
      totalLosses,
      winRate: Math.round(winRate * 100) / 100,
      avgRating: Math.round(avgRating),
      bestRating: Math.round(bestRating),
      eventsPlayed: uniqueRatings.length,
      totalMvpAwards,
      totalGoals,
      totalAssists,
    },
    events,
    progress,
  });
};
