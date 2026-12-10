/** A player's Crew, or null for a Season participant without one (free agent). */
export interface CrewRef {
  crewId: string;
  crewName: string;
}

/**
 * The selected scenario's exact projection for one lineup player (ADR 0058): the result pays
 * +3, +1 or +0 RP, and the Place and Tier it would leave them in.
 */
export interface PlayerStake {
  contribution: number;
  rpDelta: number;
  /** RP after the game: the current RP plus `rpDelta`. */
  rankAfter: number;
  /** The shared Place the table would give them. */
  placeAfter: number;
  tierBefore: number;
  tierAfter: number;
}

/** A Crew's projected bottom line for a team half's header chip. */
export interface CrewHeaderChip {
  crewId: string;
  name: string;
  roundScore: number;
  positionAfter: number;
  passed: number;
}
