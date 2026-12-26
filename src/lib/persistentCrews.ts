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

/** Suggested rename merge: two different names in one Event that look like the
 * same Crew (a shorter name is a prefix of a longer one). Never auto-applied. */
export interface CrewRenameSuggestion {
  eventId: string;
  fromCrewId: string;
  toCrewId: string;
  fromName: string;
  toName: string;
}

/**
 * Suggest rename merges for organizer confirmation only. A shorter normalized
 * name that prefixes a longer one (e.g. "North" and "North Stars 2026") is a
 * candidate; identical names are handled by `previewCrewIdentity` instead.
 */
export function suggestCrewRenameMerges(crews: readonly PreviewCrew[]): CrewRenameSuggestion[] {
  const byEvent = new Map<string, Map<string, PreviewCrew>>();
  for (const crew of crews) {
    if (!crew.eventId || crew.seasonStatus === "cancelled") continue;
    const normalized = normalizeCrewName(crew.name);
    if (normalized.length < 3) continue;
    let names = byEvent.get(crew.eventId);
    if (!names) {
      names = new Map();
      byEvent.set(crew.eventId, names);
    }
    if (!names.has(normalized)) names.set(normalized, crew);
  }
  const suggestions: CrewRenameSuggestion[] = [];
  for (const [eventId, names] of byEvent) {
    const ordered = [...names.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    for (const [short, from] of ordered) {
      for (const [long, to] of ordered) {
        if (short === long || !long.startsWith(short)) continue;
        suggestions.push({ eventId, fromCrewId: from.id, toCrewId: to.id, fromName: from.name, toName: to.name });
      }
    }
  }
  return suggestions.sort(
    (a, b) => a.eventId.localeCompare(b.eventId) || a.fromCrewId.localeCompare(b.fromCrewId) || a.toCrewId.localeCompare(b.toCrewId),
  );
}

/** A Crew identity is dormant when none of its origins is in a live Season. */
export function crewIdentityStatus(
  crews: readonly { seasonStatus?: string | null; status?: string | null }[],
): "active" | "dormant" {
  const live = new Set(["registration", "active", "review"]);
  return crews.some((crew) => live.has(crew.seasonStatus ?? "") && crew.status !== "dormant")
    ? "active"
    : "dormant";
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
