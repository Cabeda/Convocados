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
 * Still read by the history and MVP slices that hold old records; replay reads
 * Game rows and only falls back here when no Game exists. Returns null on null,
 * malformed, or incomplete input so callers can filter the game out. A player
 * listed twice (same normalized name, within a team or on both sides) is the
 * same malformed record `calculateLeaderboard` rejects, so every reader agrees
 * about which games carry a usable lineup.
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
    })) as SnapshotTeams;
    // The standings malformed rule: one normalized name may appear only once
    // across both sides. A duplicate is a corrupt record, not a lineup that
    // happens to list a player twice — replay then falls back to the Game.
    const seen = new Set<string>();
    for (const team of teams) {
      for (const name of team.players) {
        const key = normalizeName(name);
        if (seen.has(key)) return null;
        seen.add(key);
      }
    }
    return teams;
  } catch {
    return null;
  }
}
