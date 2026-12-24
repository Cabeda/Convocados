/**
 * Shared domain rules for slices 1–2 of #2339. Nothing here writes: the merge
 * run, the pool/entry HTTP writers and the activation-gate repoint all land in
 * later slices. Keeping the rules pure makes them shareable by the web and both
 * Android apps without a database round trip.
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

// ── Slice 2 (#2386): availability, entry lifecycle, green lane, pool/captaincy ─

/** Availability intent per player/crew/Season; visible to captain+deputy only. */
export type AvailabilityIntent = "in" | "out" | "undecided";

/** SeasonEntry lifecycle: Draft → Confirming → Pending review → Approved/Rejected/Withdrawn. */
export type EntryState = "draft" | "confirming" | "pending" | "approved" | "rejected" | "withdrawn";
export type EntryAction = "confirm" | "unconfirm" | "submit" | "approve" | "reject" | "withdraw" | "reopen";

export type EntryTransition =
  | { ok: true; state: EntryState }
  | { ok: false; error: string };

const NEXT_ENTRY_STATE: Record<EntryState, Partial<Record<EntryAction, EntryState>>> = {
  draft: { confirm: "confirming", withdraw: "withdrawn" },
  confirming: { unconfirm: "draft", submit: "pending", withdraw: "withdrawn" },
  // "pending" is Pending review; unconfirm sends an entry back to the captain.
  pending: { unconfirm: "confirming", approve: "approved", reject: "rejected", withdraw: "withdrawn" },
  approved: { withdraw: "withdrawn" },
  rejected: { reopen: "draft" },
  withdrawn: { reopen: "draft" },
};

/** Advance one SeasonEntry. Reject requires a non-empty organizer reason. */
export function transitionEntry(
  state: EntryState,
  action: EntryAction,
  reason?: string,
): EntryTransition {
  const next = NEXT_ENTRY_STATE[state][action];
  if (!next) return { ok: false, error: `Cannot ${action} an entry in ${state}.` };
  if (action === "reject" && (!reason || !reason.trim())) {
    return { ok: false, error: "A rejection reason is required." };
  }
  return { ok: true, state: next };
}

export interface AvailabilityViewer {
  eventPlayerId: string;
  isCaptain: boolean;
  isDeputy: boolean;
}

/** A player sees their own intent; everyone else's intent is captain+deputy only. */
export function canViewAvailability(viewer: AvailabilityViewer, subjectEventPlayerId: string): boolean {
  return viewer.eventPlayerId === subjectEventPlayerId || viewer.isCaptain || viewer.isDeputy;
}

/** One confirmation per EventPlayer per Season; confirming the same entry is idempotent. */
export function canConfirmForSeason(
  confirmations: readonly { seasonId: string; entryId: string }[],
  seasonId: string,
  entryId: string,
): boolean {
  return !confirmations.some((c) => c.seasonId === seasonId && c.entryId !== entryId);
}

export const GREEN_LANE_MIN_CONFIRMED = 3;
export const GREEN_LANE_MAX_CONFIRMED = 5;

export interface GreenLaneMember {
  userId: string | null;
  eventId: string;
  availability: AvailabilityIntent;
  /** Number of SeasonEntries this player confirmed in this Season. */
  seasonConfirmations: number;
}

export interface GreenLaneCandidate {
  id: string;
  state: EntryState;
  eventId: string;
  structurallyValid: boolean;
  balanceFlagged: boolean;
  members: readonly GreenLaneMember[];
}

/**
 * Green-lane auto-clear at registration close: a submitted entry clears without
 * organizer review only with 3–5 confirmed, exclusive, account-linked `in`
 * members of this Event on a structurally valid, unflagged Crew.
 */
export function qualifiesForGreenLane(entry: GreenLaneCandidate): boolean {
  const count = entry.members.length;
  if (entry.state !== "pending" || !entry.structurallyValid || entry.balanceFlagged) return false;
  if (count < GREEN_LANE_MIN_CONFIRMED || count > GREEN_LANE_MAX_CONFIRMED) return false;
  return entry.members.every((member) =>
    member.userId !== null
    && member.eventId === entry.eventId
    && member.availability === "in"
    && member.seasonConfirmations === 1,
  );
}

/** Deterministic ids of entries that auto-clear at registration close. */
export function greenLaneClearIds(entries: readonly GreenLaneCandidate[]): string[] {
  return entries.filter(qualifiesForGreenLane).map((entry) => entry.id).sort();
}

export interface Captaincy {
  captainEventPlayerId: string | null;
  deputyEventPlayerId: string | null;
}

/** Hand over captaincy; the new captain cannot also hold deputy. */
export function handoverCaptaincy(crew: Captaincy, nextCaptainId: string): Captaincy {
  return {
    captainEventPlayerId: nextCaptainId,
    deputyEventPlayerId: crew.deputyEventPlayerId === nextCaptainId ? null : crew.deputyEventPlayerId,
  };
}

/** Captain departure promotes the deputy; deputy departure only clears the role. */
export function vacateCaptaincy(crew: Captaincy, departingId: string): Captaincy {
  if (crew.captainEventPlayerId === departingId) {
    return { captainEventPlayerId: crew.deputyEventPlayerId, deputyEventPlayerId: null };
  }
  if (crew.deputyEventPlayerId === departingId) {
    return { ...crew, deputyEventPlayerId: null };
  }
  return crew;
}

export type PoolAction = "invite" | "leave" | "remove" | "express_interest";

export interface PoolCrew {
  eventId: string;
  status: string;
  lookingForPlayers: boolean;
  captainEventPlayerId: string | null;
}

export interface PoolActor {
  eventPlayerId: string;
  /** Legacy captain marker, used only while the persistent captaincy is vacant. */
  isLegacyCaptain: boolean;
}

export interface PoolTarget {
  eventPlayerId: string;
  player: { eventId: string; userId: string | null };
}

/**
 * Direct pool operations (no proposal queue). Captain invites/removes, a pool
 * member leaves, and an account-linked player expresses interest when the Crew
 * is looking for players. The captain must hand over or vacate before leaving
 * or being removed.
 */
export function canPerformPoolAction(
  action: PoolAction,
  actor: PoolActor,
  crew: PoolCrew,
  target: PoolTarget,
): boolean {
  if (crew.status !== "active") return false;
  const isCaptain = crew.captainEventPlayerId !== null
    ? crew.captainEventPlayerId === actor.eventPlayerId
    : actor.isLegacyCaptain;
  const eligible = canJoinCrewPool(target.player, crew.eventId);
  switch (action) {
    case "invite":
      return isCaptain && eligible && target.eventPlayerId !== crew.captainEventPlayerId;
    case "remove":
      return isCaptain && target.eventPlayerId !== actor.eventPlayerId
        && target.eventPlayerId !== crew.captainEventPlayerId;
    case "leave":
      return target.eventPlayerId === actor.eventPlayerId
        && target.eventPlayerId !== crew.captainEventPlayerId;
    case "express_interest":
      return crew.lookingForPlayers && eligible;
  }
}
