/**
 * Server assembly for the Stakes Preview (ADR 0050, ADR 0058).
 *
 * Resolves the Event's active Season covering the next unscored Game, replays
 * the Season's player table and Crew standings, and projects the three side
 * results via the pure `projectStakes` module. A result pays exactly 3, 1 or 0
 * RP, so the projection is exact and needs no Skill Rating.
 */
import { prisma } from "./db.server";
import { CURRENT_RULE_VERSION, crewScoringWindow } from "./leaderboard";
import { computeSeasonTable } from "./seasonRank.server";
import { seasonCoveringDayWhere } from "./seasonSetup.server";
import {
  projectStakes,
  type Side,
  type StakesLineupPlayer,
  type StakesPlayerInput,
  type StakesCrewInput,
  type StakesPreviewData,
} from "./stakesPreview";

/** Max eligible Games a pilot Season counts as rounds; v3 scales this to the Season. */
export const SEASON_ROUNDS = 8;

export interface StakesLineup {
  teamOne: string[];
  teamTwo: string[];
}

/**
 * The active Season whose day-granular window contains `gameDateTime`'s
 * calendar day, if any. Shared by the endpoint's participant gate and the
 * projection so the two never disagree — and with the rank reveal via
 * `seasonCoveringDayWhere`, so a closing-day Game gets a preview.
 */
export function activeSeasonWhere(eventId: string, gameDateTime: Date) {
  return seasonCoveringDayWhere(eventId, gameDateTime, "active");
}

/**
 * Project the Season outcome of the Game at `gameDateTime` for the given
 * lineups. Returns null when the Event has no active Season covering the Game.
 */
export async function getStakesPreview(
  eventId: string,
  gameDateTime: Date,
  lineup: StakesLineup,
  viewerName: string,
): Promise<StakesPreviewData | null> {
  const found = await prisma.season.findFirst({
    where: activeSeasonWhere(eventId, gameDateTime),
    orderBy: { registrationOpensAt: "desc" },
    select: { id: true },
  });
  if (!found) return null;

  const table = await computeSeasonTable(eventId, found.id);
  if (!table) return null;
  const { season } = table;

  const roundsCounted = table.standings.gamesCount;
  // v1/v2 keep the pilot's best-six-of-eight window: a Crew can still improve
  // its best six and its all-games tie-break through games 7 and 8, so their
  // gate stays at eight. Only v3 closes at its own scaled Season length.
  const scoringWindow = crewScoringWindow(season.ruleVersion, season.expectedGames);
  const roundsAvailable =
    season.ruleVersion === CURRENT_RULE_VERSION ? scoringWindow.full + scoringWindow.half : SEASON_ROUNDS;
  const roundAvailable = roundsCounted < roundsAvailable;

  // Withdrawal stops Crew contribution from the withdrawal instant onward
  // (pilot: withdrawal stops contributing but not attending), so a withdrawn
  // member still in the drawn lineup earns no Crew point.
  const withdrawnNames = new Set(
    season.memberships
      .filter((m) => m.withdrawnAt !== null && m.withdrawnAt <= gameDateTime)
      .map((m) => m.eventPlayer.name),
  );

  const standings = table.standings.crews;

  const crewNameById = new Map<string, string>();
  for (const m of season.memberships) {
    if (m.crewId && m.crew?.name) crewNameById.set(m.crewId, m.crew.name);
  }

  const players: StakesPlayerInput[] = table.standings.players.map((p) => {
    const membership = season.memberships.find((m) => m.eventPlayer.name === p.name);
    const crewId = membership && !withdrawnNames.has(p.name) ? membership.crewId : null;
    return {
      name: p.name,
      rp: p.points,
      played: p.played,
      wins: p.wins,
      goalsFor: p.goalsFor,
      goalsAgainst: p.goalsAgainst,
      crewId,
      crewName: crewId ? membership?.crew?.name ?? null : null,
    };
  });

  const membershipByName = new Map(season.memberships.map((m) => [m.eventPlayer.name, m]));
  const toLineupPlayer = (side: Side, names: string[]): StakesLineupPlayer[] =>
    names.map((name) => {
      const m = membershipByName.get(name);
      const crewId = m && !withdrawnNames.has(name) ? m.crewId : null;
      return {
        name,
        side,
        crewId,
        crewName: crewId ? m?.crew?.name ?? null : null,
        participant: !!m,
      };
    });
  const lineupPlayers = [
    ...toLineupPlayer("teamOne", lineup.teamOne),
    ...toLineupPlayer("teamTwo", lineup.teamTwo),
  ];
  const playingCrewIds = new Set(lineupPlayers.map((p) => p.crewId).filter((id): id is string => !!id));

  // Include a Crew only if the real standings table would show it (has a
  // represented round) or it is fielding someone now — so projected places
  // never interleave with crews the Season table drops.
  const crews: StakesCrewInput[] = [...crewNameById.entries()]
    .filter(([crewId]) => playingCrewIds.has(crewId) || (standings.find((c) => c.crewId === crewId)?.gameScores.length ?? 0) > 0)
    .map(([crewId, name]) => ({
      crewId,
      name,
      scores: standings.find((c) => c.crewId === crewId)?.gameScores.map((s) => s.score) ?? [],
    }));

  const scenarios = roundAvailable
    ? projectStakes({
        teamOne: { players: lineup.teamOne },
        teamTwo: { players: lineup.teamTwo },
        players,
        crews,
        edges: table.edges,
        ruleVersion: season.ruleVersion,
        expectedGames: season.expectedGames,
      })
    : [];

  // Per-player Rank movement is private: only the viewer's own scenario keeps
  // it; every other lineup player's row keeps only the public Crew + points.
  const privateScenarios = scenarios.map((s) => ({
    ...s,
    players: s.players.map((p) =>
      p.name === viewerName
        ? p
        : { ...p, rpDelta: 0, passed: 0, tierAfter: p.tierBefore, positionAfter: p.positionBefore, placeAfter: p.placeBefore },
    ),
  }));

  return {
    seasonId: season.id,
    seasonName: season.name,
    rankEnabled: table.enabled,
    roundAvailable,
    roundsCounted,
    viewerName,
    lineup: lineupPlayers,
    scenarios: privateScenarios,
  };
}
