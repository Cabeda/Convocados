import type { LeaderboardGame } from "./leaderboard";
import { normalizeName } from "./snapshotParticipants";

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
 * Still read by the history, stats and MVP slices that hold old records; replay
 * reads Game rows and only falls back here when no Game exists. Returns null on
 * null, malformed, incomplete, or duplicate-player input — a normalized name
 * appearing twice, within a team or on both sides, the same malformed rule
 * standings apply (`normalizeTeamPlayers`) — so callers can filter the game
 * out. A drawn Game's own lineup is structured data, never this string, so a
 * duplicate frozen snapshot cannot veto a game the Game rows recorded.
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
    const seen = new Set<string>();
    for (const team of teams) {
      for (const player of team.players) {
        const key = normalizeName(player);
        if (seen.has(key)) return null;
        seen.add(key);
      }
    }
    return teams as SnapshotTeams;
  } catch {
    return null;
  }
}
