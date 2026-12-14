/**
 * Persistent Crew vocabulary and the identity-merge preview (#2385, slice 1
 * of #2339).
 *
 * A Crew is now a persistent, Event-scoped identity that outlives any one
 * Season; registering it into a Season is a distinct SeasonEntry. This
 * module is the one place that spells the status/entry vocabularies and the
 * identity rule ("the same normalized name in the same Event is the same
 * Crew; Crews of cancelled Seasons never merge"), so the migration run in
 * a later slice and the pool/entry writers share a single answer.
 *
 * Preview only: nothing here writes. The merge itself lands with the
 * migration run, and Activation gates keep reading the legacy per-Season
 * Crews until then.
 */

export const CREW_STATUSES = ["active", "dormant", "archived"] as const;
export type CrewStatus = (typeof CREW_STATUSES)[number];

export const SEASON_ENTRY_STATES = ["draft", "pending", "approved", "rejected", "withdrawn"] as const;
export type SeasonEntryState = (typeof SEASON_ENTRY_STATES)[number];

/**
 * The identity key of a Crew name: case, surrounding/repeated whitespace
 * and Latin diacritics do not make a new Crew ("Águias", "aguias" and
 * "  AGUIAS " are the same persistent identity within one Event).
 */
export function normalizeCrewName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

/** Pool membership is between account-linked EventPlayers only (#2339). */
export function canJoinCrewPool(player: { userId: string | null }): boolean {
  return player.userId !== null;
}

export interface CrewIdentityPreviewRow {
  id: string;
  /** Event the Crew belongs to; null = cannot be scoped, never merged. */
  eventId: string | null;
  name: string;
  /** Origin Season; null for a Crew that has never entered one. */
  seasonId: string | null;
  /** Status of the origin Season; null when there is none. */
  seasonStatus: string | null;
  createdAt: Date | string;
}

export interface CrewIdentityMergeGroup {
  eventId: string;
  normalizedName: string;
  /** Crew ids that collapse into one persistent Crew, oldest first. */
  crewIds: string[];
  seasonIds: string[];
}

export interface CrewIdentityPreview {
  merges: CrewIdentityMergeGroup[];
  /** Crews of cancelled Seasons: excluded from identity, never merged. */
  cancelledExcludedIds: string[];
  /** Crews with no Event scope: reported, never merged across Events. */
  unscopedIds: string[];
}

/**
 * Preview the identity rule over existing Crew rows without writing
 * anything: group the non-cancelled, Event-scoped Crews by (Event,
 * normalized name) and report every group holding more than one Crew row.
 * Singleton groups need no merge — the row itself becomes the persistent
 * Crew — so they are not reported.
 */
export function previewCrewIdentity(rows: readonly CrewIdentityPreviewRow[]): CrewIdentityPreview {
  const byCreatedThenId = (a: CrewIdentityPreviewRow, b: CrewIdentityPreviewRow) =>
    new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() || a.id.localeCompare(b.id);
  const ordered = [...rows].sort(byCreatedThenId);

  const cancelledExcludedIds: string[] = [];
  const unscopedIds: string[] = [];
  const groups = new Map<string, { eventId: string; normalizedName: string; rows: CrewIdentityPreviewRow[] }>();

  for (const row of ordered) {
    if (row.seasonStatus === "cancelled") {
      cancelledExcludedIds.push(row.id);
      continue;
    }
    if (row.eventId === null) {
      unscopedIds.push(row.id);
      continue;
    }
    const normalizedName = normalizeCrewName(row.name);
    const key = JSON.stringify([row.eventId, normalizedName]);
    const group = groups.get(key) ?? { eventId: row.eventId, normalizedName, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }

  const merges: CrewIdentityMergeGroup[] = [];
  for (const group of groups.values()) {
    if (group.rows.length < 2) continue;
    merges.push({
      eventId: group.eventId,
      normalizedName: group.normalizedName,
      crewIds: group.rows.map((row) => row.id),
      seasonIds: [...new Set(group.rows.flatMap((row) => (row.seasonId === null ? [] : [row.seasonId])))].sort(),
    });
  }
  merges.sort((a, b) => a.eventId.localeCompare(b.eventId) || a.normalizedName.localeCompare(b.normalizedName));

  return { merges, cancelledExcludedIds, unscopedIds };
}
