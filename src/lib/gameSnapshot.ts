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
 * null, malformed, or incomplete input so callers can filter the game out. A
 * normalized name appearing twice (within a side or across both) is the same
 * malformed rule standings applies (`normalizeTeamPlayers`), so replay, ELO,
 * history deltas and the viewers of a record agree about such a game.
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
    // A player listed twice — same side or one on each — cannot be a real
    // draw; standings already drops such games, so every reader of the frozen
    // record must treat it as unparseable too rather than crediting a side.
    const seen = new Set<string>();
    for (const team of parsed) {
      for (const player of team.players) {
        const key = normalizeName(player.name);
        if (seen.has(key)) return null;
        seen.add(key);
      }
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
