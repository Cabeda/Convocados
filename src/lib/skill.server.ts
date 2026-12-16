/**
 * Canonical lifetime Skill Rating accessor.
 *
 * Today the live Elo engine writes the legacy `PlayerRating` store. This is the
 * ONLY place Season Rank reads a rating store, so the GH-522 migration
 * (`PlayerRating` -> `EventPlayer.rating`) changes one file (ADR 0031).
 */
import { prisma } from "./db.server";
import { canonicalSnapshotName } from "./snapshotParticipants";

export interface LifetimeSkill {
  rating: number;
  gamesPlayed: number;
}

export const DEFAULT_SKILL = 1000;

/**
 * The `PlayerRating` row a roster name resolves to. An exact row names its own
 * player; a case-variant row (written by a frozen snapshot whose stored
 * casing differs from the roster's) counts only when it is the one row with
 * that normalized name — the same exact-first, unique-normalized rule
 * `canonicalSnapshotName` applies to snapshot names. Formation lookups use
 * this so a pre-canonicalization split row still rates its roster player
 * instead of silently defaulting to 1000, while an ambiguous Sam/SAM pair
 * of rows resolves to neither.
 */
export function ratingRowForName<T extends { name: string }>(
  rows: readonly T[],
  name: string,
): T | undefined {
  const canonical = canonicalSnapshotName(name, [rows.map((r) => r.name)]);
  return rows.find((r) => r.name.trim() === canonical);
}

/** Skill Rating per player name for an Event; unknown players default to 1000. */
export async function getLifetimeSkill(
  eventId: string,
  names: string[],
): Promise<Map<string, LifetimeSkill>> {
  const unique = [...new Set(names)];
  const rows = await prisma.playerRating.findMany({
    where: { eventId },
    select: { name: true, rating: true, gamesPlayed: true },
  });
  const map = new Map<string, LifetimeSkill>();
  for (const name of unique) {
    const row = ratingRowForName(rows, name);
    map.set(
      name,
      row
        ? { rating: row.rating, gamesPlayed: row.gamesPlayed }
        : { rating: DEFAULT_SKILL, gamesPlayed: 0 },
    );
  }
  return map;
}
