/**
 * Preview-only domain rules for slice 1 of #2339. Nothing here writes: the
 * merge run, the pool/entry HTTP writers and the activation-gate repoint all
 * land in later slices. Keeping the rules pure makes them shareable by the web
 * and both Android apps without a database round trip.
 */

/** The smallest preview input: a Crew row and the status of its legacy Season. */
export interface PreviewCrew {
  id: string;
  name: string;
  eventId: string | null;
  /** Status of the origin Season; a cancelled Season never participates. */
  seasonStatus?: string | null;
}

/** A set of Crew ids that the identity rule would fold into one identity. */
export interface CrewIdentityMerge {
  eventId: string;
  normalizedName: string;
  crewIds: string[];
}

/** Case-, whitespace- and diacritic-folded name used for identity comparison. */
export function normalizeCrewName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Preview which Crews share an identity, without merging anything.
 *
 * Two Crews merge when they have the same Event and the same normalized name.
 * Crews without an Event (legacy rows whose Season was never backfilled) never
 * merge, and Crews whose origin Season is cancelled are excluded. Only groups
 * of two or more are returned — a singleton is not a merge.
 */
export function previewCrewIdentity(crews: readonly PreviewCrew[]): CrewIdentityMerge[] {
  const byKey = new Map<string, CrewIdentityMerge>();
  for (const crew of crews) {
    if (!crew.eventId) continue;
    if (crew.seasonStatus === "cancelled") continue;
    const normalizedName = normalizeCrewName(crew.name);
    if (!normalizedName) continue;
    const key = `${crew.eventId}\u0000${normalizedName}`;
    let group = byKey.get(key);
    if (!group) {
      group = { eventId: crew.eventId, normalizedName, crewIds: [] };
      byKey.set(key, group);
    }
    group.crewIds.push(crew.id);
  }
  return [...byKey.values()]
    .filter((group) => group.crewIds.length > 1)
    .map((group) => ({ ...group, crewIds: [...group.crewIds].sort() }))
    .sort((a, b) => a.eventId.localeCompare(b.eventId) || a.normalizedName.localeCompare(b.normalizedName));
}

/**
 * The one application-level gate for the Crew pool: a player may join only
 * when they are account-linked (`userId`) and belong to the Crew's Event.
 * SQLite cannot express this as a foreign key, so it travels with the rule.
 */
export function canJoinCrewPool(
  player: { eventId: string; userId: string | null },
  eventId: string,
): boolean {
  return player.userId !== null && player.eventId === eventId;
}
