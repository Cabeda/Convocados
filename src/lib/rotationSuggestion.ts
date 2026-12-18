/**
 * The one substitution the app dares to suggest (#1441).
 *
 * Positions are preferences, not constraints (#1448): the only signal that a swap leaves the
 * active side's position mix unchanged is an equal, recorded position on the active row and the
 * bench row. So a suggestion brings a bench player on for an active player who plays the same
 * position — a fresh goalkeeper for a tired one, without losing the goalkeeper on the field.
 *
 * The suggestion is opt-in (the caller only asks when positions are on) and advisory: nothing is
 * applied until the organizer taps Apply, and the Apply path is the ordinary swap with its Undo.
 * Pure and client-safe — the caller translates the reason and owns the one-shot suppression.
 */
import { isPosition, type Position } from "./positions";
import { splitRoster } from "./rosterCapacity";

export interface RotationPlayer {
  id: string;
  position?: string | null;
}

export interface RotationSuggestion {
  /** Active row to bring off. */
  outId: string;
  /** Bench row to bring on. */
  inId: string;
  /** The shared position — the reason the mix is unchanged. */
  position: Position;
}

/**
 * The first same-position active↔bench pair in roster order, or null when positions are off,
 * no position is recorded, or no such pair exists. A swap between two active rows or two bench
 * rows is never suggested: a substitution changes who is on the field.
 */
export function suggestBalancedSwap(
  players: readonly RotationPlayer[],
  maxPlayers: number,
  positionsEnabled: boolean,
): RotationSuggestion | null {
  if (!positionsEnabled) return null;
  const { active, bench } = splitRoster(players, maxPlayers);
  if (active.length === 0 || bench.length === 0) return null;

  // First bench row per position, so the answer is stable in roster order.
  const benchByPosition = new Map<Position, string>();
  for (const p of bench) {
    if (isPosition(p.position) && !benchByPosition.has(p.position)) {
      benchByPosition.set(p.position, p.id);
    }
  }
  for (const p of active) {
    if (!isPosition(p.position)) continue;
    const inId = benchByPosition.get(p.position);
    if (inId) return { outId: p.id, inId, position: p.position };
  }
  return null;
}
