import { prisma } from "./db.server";
import {
  computeSkillUpdates,
  DEFAULT_MU,
  DEFAULT_RATING,
  DEFAULT_SIGMA,
  ratingToMu,
  SCALE,
  type SkillUpdate,
} from "./skill";
import { MVP_ELO_BONUS } from "./mvp.constants";
import { loadCanonicalRosterPools, loadReplayGames } from "./gameRoster.server";
import { canonicalSnapshotName } from "./snapshotParticipants";

interface TeamSnapshot {
  team: string;
  players: { name: string; order: number }[];
}

/**
 * Process a single game history entry and update player ratings.
 *
 * The scalar `PlayerRating.rating` (the balancing input, a 1000-centred number)
 * is a projection of an OpenSkill posterior `(mu, sigma)` — see src/lib/skill.ts.
 * Returns the rating deltas for each player. Skips friendly games — they don't
 * affect ratings.
 */
export async function processGame(
  eventId: string,
  historyId: string,
  lineups: TeamSnapshot[],
  scoreOne: number,
  scoreTwo: number,
  // Optional pre-loaded roster pools (see `loadCanonicalRosterPools`): the
  // replay passes the snapshot it canonicalized its initial ratings with so
  // a long recalculation does not re-query the roster for every game.
  preloadedRosterPools?: readonly (readonly string[])[],
): Promise<SkillUpdate[]> {
  // Defensive: never apply ratings to a friendly game, even if a caller forgets.
  const entry = await prisma.gameHistory.findUnique({
    where: { id: historyId },
    select: { isFriendly: true, eloProcessed: true },
  });
  if (entry?.isFriendly || entry?.eloProcessed) return [];
  if (lineups.length !== 2) return [];

  // Canonicalize snapshot-to-roster identity at the rating seam: a frozen
  // snapshot keeps its stored casing, but ratings are keyed by the canonical
  // roster name (the name formation looks up), so a case-variant spelling
  // must resolve to its roster player here — otherwise it writes a separate
  // PlayerRating row that formation treats as unrated. Callers that already
  // fed canonical names (the replay) are unaffected: exact matches resolve
  // to themselves. This is the one rating writer every ELO path funnels
  // through, including the MCP score save that parses the snapshot directly.
  const rosterPools = preloadedRosterPools ?? (await loadCanonicalRosterPools(eventId));
  const canonicalLineups: TeamSnapshot[] = lineups.map((team) => ({
    team: team.team,
    players: team.players.map((p) => ({ name: canonicalSnapshotName(p.name, rosterPools), order: p.order })),
  }));

  const teamOnePlayers = canonicalLineups[0].players.map((p) => p.name);
  const teamTwoPlayers = canonicalLineups[1].players.map((p) => p.name);
  const allNames = [...teamOnePlayers, ...teamTwoPlayers];

  // Get or create the OpenSkill posterior for all players.
  const ratings = await Promise.all(
    allNames.map((name) =>
      prisma.playerRating.upsert({
        where: { eventId_name: { eventId, name } },
        create: {
          eventId,
          name,
          rating: DEFAULT_RATING,
          ratingMu: DEFAULT_MU,
          ratingSigma: DEFAULT_SIGMA,
        },
        update: {},
      }),
    ),
  );
  const ratingMap = new Map(ratings.map((r) => [r.name, r]));

  // Outcome: 1 = team one wins, 0.5 = draw, 0 = team one loses.
  const outcome = scoreOne > scoreTwo ? 1 : scoreOne < scoreTwo ? 0 : 0.5;

  const updates = computeSkillUpdates(
    ratings.map((r) => ({
      name: r.name,
      rating: r.rating,
      gamesPlayed: r.gamesPlayed,
      mu: r.ratingMu ?? undefined,
      sigma: r.ratingSigma ?? undefined,
    })),
    canonicalLineups,
    scoreOne,
    scoreTwo,
  );

  for (const update of updates) {
    const r = ratingMap.get(update.name);
    if (!r) continue;
    const isTeamOne = teamOnePlayers.includes(update.name);
    const playerOutcome = isTeamOne ? outcome : 1 - outcome;
    const isWin = playerOutcome === 1;
    const isDraw = playerOutcome === 0.5;

    await prisma.playerRating.update({
      where: { id: r.id },
      data: {
        rating: update.newRating,
        ratingMu: update.mu,
        ratingSigma: update.sigma,
        gamesPlayed: { increment: 1 },
        wins: { increment: isWin ? 1 : 0 },
        draws: { increment: isDraw ? 1 : 0 },
        losses: { increment: !isWin && !isDraw ? 1 : 0 },
      },
    });

    // EventPlayer caches rating + record as an MCP/crew fallback — keep it in
    // sync (rows may not exist yet, so an update-only mirror never creates one).
    // Absolute values from the pre-update row: replay resets PlayerRating to
    // zero first, so increments here would drift from the replayed totals.
    await prisma.eventPlayer.updateMany({
      where: { eventId, name: update.name },
      data: {
        rating: update.newRating,
        ratingMu: update.mu,
        ratingSigma: update.sigma,
        gamesPlayed: r.gamesPlayed + 1,
        wins: r.wins + (isWin ? 1 : 0),
        draws: r.draws + (isDraw ? 1 : 0),
        losses: r.losses + (!isWin && !isDraw ? 1 : 0),
      },
    });
  }

  // Apply MVP rating bonus if enabled. The bonus is denominated on the scalar
  // scale, so it moves `mu` by the same amount / SCALE to keep the projection
  // exact.
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { mvpEloEnabled: true },
  });
  if (event?.mvpEloEnabled) {
    const votes = await prisma.mvpVote.findMany({
      where: { gameHistoryId: historyId },
      select: { votedForName: true },
    });
    if (votes.length > 0) {
      const tally = new Map<string, number>();
      for (const v of votes) {
        // A vote stored under a case-variant spelling is still that player's
        // vote: resolve it against the (canonical) lineup names before
        // tallying, with the same exact-first/unique-normalized rule.
        const key = canonicalSnapshotName(v.votedForName, [allNames]);
        tally.set(key, (tally.get(key) ?? 0) + 1);
      }
      const maxVotes = Math.max(...tally.values());
      const mvpNames = Array.from(tally.entries())
        .filter(([, count]) => count === maxVotes)
        .map(([name]) => name);

      const bonusMu = MVP_ELO_BONUS / SCALE;
      for (const mvpName of mvpNames) {
        const existingUpdate = updates.find((u) => u.name === mvpName);
        if (existingUpdate) {
          const newRatingWithBonus = existingUpdate.newRating + MVP_ELO_BONUS;
          const newMuWithBonus = existingUpdate.mu + bonusMu;
          await prisma.playerRating.update({
            where: { eventId_name: { eventId, name: mvpName } },
            data: { rating: newRatingWithBonus, ratingMu: newMuWithBonus },
          });
          await prisma.eventPlayer.updateMany({
            where: { eventId, name: mvpName },
            data: { rating: newRatingWithBonus, ratingMu: newMuWithBonus },
          });
          existingUpdate.newRating = newRatingWithBonus;
          existingUpdate.delta += MVP_ELO_BONUS;
          existingUpdate.mu = newMuWithBonus;
        }
      }
    }
  }

  // Mark history entry as processed
  await prisma.gameHistory.update({
    where: { id: historyId },
    data: { eloProcessed: true },
  });

  // Dual-write (ADR 0016): keep the occurrence Game's flag in sync so readers
  // off Game never see an unprocessed ELO state after approval. Match by id
  // (shared-id worlds) or by the occurrence (backfill/materialise worlds).
  const hist = await prisma.gameHistory.findUnique({
    where: { id: historyId },
    select: { eventId: true, dateTime: true },
  });
  if (hist) {
    await prisma.game.updateMany({
      where: {
        OR: [{ id: historyId }, { eventId: hist.eventId, dateTime: hist.dateTime }],
      },
      data: { eloProcessed: true },
    });
  }

  return updates;
}

/**
 * Recalculate all ratings for an event from scratch.
 * Resets all ratings and replays history in chronological order through the
 * OpenSkill engine (deterministic, so idempotent).
 * Preserves manually-set initial ratings (initialRating field).
 */
export async function recalculateAllRatings(eventId: string): Promise<number> {
  // Capture manually-set initial ratings before wiping
  const existingRatings = await prisma.playerRating.findMany({
    where: { eventId, initialRating: { not: null } },
    select: { name: true, initialRating: true },
  });
  // A manual initial seeded under a case-variant snapshot spelling belongs
  // to the canonical roster player: canonicalize the seed names against the
  // roster pools so the recreated row is the one the replay (and formation)
  // reads, not an orphaned variant row.
  const rosterPools = await loadCanonicalRosterPools(eventId);
  const initialRatings = new Map(
    existingRatings
      .filter((r): r is typeof r & { initialRating: number } => r.initialRating !== null)
      .map((r) => [canonicalSnapshotName(r.name, rosterPools), r.initialRating])
  );

  // Reset all ratings and processed flags. The EventPlayer counters are a
  // mirror of this replay, so they must start from zero too — otherwise a
  // player dropped from a lineup keeps the games/wins the mirror wrote
  // (their PlayerRating row is gone, so nothing else can correct it).
  await prisma.$transaction([
    prisma.playerRating.deleteMany({ where: { eventId } }),
    prisma.gameHistory.updateMany({
      where: { eventId },
      data: { eloProcessed: false },
    }),
    prisma.eventPlayer.updateMany({
      where: { eventId },
      data: { gamesPlayed: 0, wins: 0, draws: 0, losses: 0 },
    }),
  ]);

  // Re-create ratings for players that had manual initial ratings, seeding the
  // OpenSkill posterior from the scalar via the inverse projection.
  for (const [name, initial] of initialRatings) {
    await prisma.playerRating.create({
      data: {
        eventId,
        name,
        rating: initial,
        ratingMu: ratingToMu(initial),
        ratingSigma: DEFAULT_SIGMA,
        initialRating: initial,
      },
    });
  }

  // Replay the Game lineups; the history row still keys Match Events, MVP votes
  // and the processed flags, but who played comes from the Game.
  const games = await prisma.gameHistory.findMany({
    where: {
      eventId,
      status: "played",
      isFriendly: false,
      scoreOne: { not: null },
      scoreTwo: { not: null },
    },
    orderBy: { dateTime: "asc" },
  });
  const replay = new Map((await loadReplayGames(eventId, games)).map((game) => [game.id, game]));

  let processed = 0;
  for (const game of games) {
    if (game.scoreOne === null || game.scoreTwo === null) continue;
    const occurrence = replay.get(game.id);
    if (!occurrence) continue;
    const lineups: TeamSnapshot[] = occurrence.teams.map(({ name, players }) => ({ team: name, players: players.map((player, order) => ({ name: player, order })) }));
    await processGame(eventId, game.id, lineups, game.scoreOne, game.scoreTwo, rosterPools);
    processed++;
  }

  return processed;
}

/**
 * Balance teams using Skill Ratings.
 * Uses greedy balancing: sort by rating desc, then snake-draft to minimize difference.
 */
export function balanceTeams(
  players: { name: string; rating: number }[],
  teamNames: [string, string],
): { team: string; players: { name: string; order: number }[] }[] {
  // Sort by rating descending
  const sorted = [...players].sort((a, b) => b.rating - a.rating);

  const teams: { team: string; players: { name: string; order: number }[] }[] = [
    { team: teamNames[0], players: [] },
    { team: teamNames[1], players: [] },
  ];
  const totals = [0, 0];
  const maxPerTeam = Math.ceil(sorted.length / 2);

  // Snake draft: assign each player to the team with lower total rating,
  // but enforce a max team size so teams differ by at most 1 player.
  for (const player of sorted) {
    let target: number;
    if (teams[0].players.length >= maxPerTeam) {
      target = 1;
    } else if (teams[1].players.length >= maxPerTeam) {
      target = 0;
    } else {
      target = totals[0] <= totals[1] ? 0 : 1;
    }
    teams[target].players.push({ name: player.name, order: teams[target].players.length });
    totals[target] += player.rating;
  }

  return teams;
}
