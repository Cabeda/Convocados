/** Attendance calculation logic — pure functions, no DB dependency */

/**
 * Attach the rating gate fields the re-rank trigger needs. `ratingGamesPlayed`
 * is PlayerRating.gamesPlayed (the reset endpoint's own ≤3 count), NOT the
 * attendance appearances above — friendly/unprocessed games make them differ.
 * A null map means "not for this viewer" (non-manager or ratings off): every
 * player then reads null/false, so no count leaks and no trigger renders.
 * A missing rating row reads as 0 games, matching the server reset.
 */
export function withRatingGamesPlayed<T extends { name: string }>(
  players: T[],
  ratingGamesByName: ReadonlyMap<string, number> | null,
  selfName: string | null,
  maxGames: number,
): Array<T & { ratingGamesPlayed: number | null; canRerank: boolean }> {
  const selfKey = selfName?.toLowerCase() ?? null;
  return players.map((p) => {
    if (!ratingGamesByName) return { ...p, ratingGamesPlayed: null, canRerank: false };
    const games = ratingGamesByName.get(p.name.toLowerCase()) ?? 0;
    return {
      ...p,
      ratingGamesPlayed: games,
      // The viewer's own row never offers it: the deck cannot serve a voter
      // their own comparison.
      canRerank: games <= maxGames && p.name.toLowerCase() !== selfKey,
    };
  });
}

export interface AttendanceRecord {
  name: string;
  gamesPlayed: number;
  totalGames: number;
  attendanceRate: number;
  currentStreak: number;
  lastPlayed: string | null;
}

export interface AttendanceResult {
  players: AttendanceRecord[];
  totalGames: number;
}

interface HistoryEntry {
  status: string;
  dateTime: Date | string;
  /** Who played this occurrence, from the durable Game roster. */
  playerNames: string[];
}

/**
 * Calculate attendance stats from played occurrences.
 * Only counts games with status "played" and a resolvable roster.
 * Entries must be sorted by dateTime ascending (oldest first).
 */
export function calculateAttendance(history: HistoryEntry[]): AttendanceResult {
  // Filter to played games with a roster, sorted chronologically
  const playedGames = history
    .filter((h) => h.status === "played")
    .sort((a, b) => new Date(a.dateTime).getTime() - new Date(b.dateTime).getTime());

  const totalGames = playedGames.length;
  if (totalGames === 0) return { players: [], totalGames: 0 };

  // Parse each game's players
  const gameParticipants: { dateTime: string; players: Set<string> }[] = [];
  for (const game of playedGames) {
    const names = game.playerNames;
    if (names.length === 0) continue;
    gameParticipants.push({
      dateTime: new Date(game.dateTime).toISOString(),
      players: new Set(names),
    });
  }

  const effectiveTotal = gameParticipants.length;
  if (effectiveTotal === 0) return { players: [], totalGames: 0 };

  // Collect all unique player names
  const allPlayers = new Set<string>();
  for (const g of gameParticipants) {
    for (const name of g.players) allPlayers.add(name);
  }

  // Calculate stats per player
  const records: AttendanceRecord[] = [];
  for (const name of allPlayers) {
    let gamesPlayed = 0;
    let currentStreak = 0;
    let lastPlayed: string | null = null;

    // Walk games in chronological order to compute streak
    for (const g of gameParticipants) {
      if (g.players.has(name)) {
        gamesPlayed++;
        currentStreak++;
        lastPlayed = g.dateTime;
      } else {
        currentStreak = 0;
      }
    }

    records.push({
      name,
      gamesPlayed,
      totalGames: effectiveTotal,
      attendanceRate: Math.round((gamesPlayed / effectiveTotal) * 100) / 100,
      currentStreak,
      lastPlayed,
    });
  }

  // Sort by attendance rate descending, then by name
  records.sort((a, b) => b.attendanceRate - a.attendanceRate || a.name.localeCompare(b.name));

  return { players: records, totalGames: effectiveTotal };
}
