import type { LeaderboardGame } from "./leaderboard";

/** One team as stored in a frozen team snapshot. */
export interface SnapshotTeamInput {
  team: string;
  players: Array<{ name: string }>;
}

/** The two immutable match lineups parsed from a snapshot. */
export type SnapshotTeams = [LeaderboardGame["teams"][0], LeaderboardGame["teams"][1]];

/**
 * Parse a frozen team snapshot into the two match lineups.
 *
 * The single history source of truth for replay (standings, Season Rank,
 * ELO): `loadReplayGames` reads this snapshot first and only falls back to
 * the Game lineup when no parseable snapshot exists. Returns null on null,
 * malformed, or incomplete input so callers can fall back or filter out.
 */
export function parseTeamsSnapshot(value: string | null): SnapshotTeams | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as SnapshotTeamInput[];
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      !parsed.every(
        (team) =>
          team &&
          typeof team.team === "string" &&
          team.team.trim().length > 0 &&
          Array.isArray(team.players) &&
          team.players.length > 0 &&
          team.players.every(
            (player) => player && typeof player.name === "string" && player.name.trim().length > 0,
          ),
      )
    ) {
      return null;
    }
    const teams = parsed.map((team) => ({
      name: team.team,
      players: team.players.map((player) => player.name),
    }));
    return teams as SnapshotTeams;
  } catch {
    return null;
  }
}
