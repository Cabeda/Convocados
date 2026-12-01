export interface Imatch {
  /** Stored team identity, when the match came from a persisted draw. */
  id?: string;
  team: string;
  players: Player[];
  /** Sport-specific formation id (e.g. "4-3-3"), or null when unset. */
  formation?: string | null;
}

export interface Player {
  order: number;
  name: string;
  /** Formation slot index within the team, or null when unplaced. */
  slot?: number | null;
}

export function Randomize(players: string[], teams: string[]): Imatch[] {
  const matches: Imatch[] = teams.map((team) => ({ team, players: [] }));

  // Fisher-Yates shuffle
  const shuffled = [...players];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  let i = 0;
  for (const player of shuffled) {
    matches[i % matches.length].players.push({
      name: player,
      order: matches[i % matches.length].players.length,
    });
    i++;
  }

  return matches;
}
