interface TeamsSnapshotEntry {
  players?: Array<{ name?: string }>;
}

interface PaymentsSnapshotEntry {
  playerName?: string;
}

/**
 * Normalizes a name for case-insensitive, whitespace-tolerant matching.
 * Pure function — safe for both server and client usage.
 */
export function normalizeName(name: string | null | undefined): string {
  return (name ?? "").trim().toLowerCase();
}

/**
 * Parses a teamsSnapshot (stringified `[{ team, players: [{ name }] }]`)
 * into the flat list of player names. Returns [] on null or malformed input.
 */
export function namesFromTeamsSnapshot(snapshot: string | null | undefined): string[] {
  if (!snapshot) return [];
  try {
    const teams = JSON.parse(snapshot) as TeamsSnapshotEntry[];
    if (!Array.isArray(teams)) return [];
    return teams
      .flatMap((t) => t.players ?? [])
      .filter((p) => typeof p.name === "string" && p.name.trim() !== "")
      .map((p) => p.name as string);
  } catch {
    return [];
  }
}

/**
 * Checks whether a name appears on a teamsSnapshot. Case-insensitive.
 */
export function isNameInTeamsSnapshot(
  snapshot: string | null | undefined,
  name: string | null | undefined,
): boolean {
  const needle = normalizeName(name);
  if (!needle) return false;
  return namesFromTeamsSnapshot(snapshot).some((n) => normalizeName(n) === needle);
}

/**
 * Parses a paymentsSnapshot (stringified `[{ playerName, amount, status }]`)
 * into the flat list of player names. Returns [] on null or malformed input.
 */
export function namesFromPaymentsSnapshot(snapshot: string | null | undefined): string[] {
  if (!snapshot) return [];
  try {
    const payments = JSON.parse(snapshot) as PaymentsSnapshotEntry[];
    if (!Array.isArray(payments)) return [];
    return payments
      .filter((p) => typeof p.playerName === "string" && p.playerName.trim() !== "")
      .map((p) => p.playerName as string);
  } catch {
    return [];
  }
}

/**
 * Checks whether a name appears on a paymentsSnapshot. Case-insensitive.
 */
export function isNameInPaymentsSnapshot(
  snapshot: string | null | undefined,
  name: string | null | undefined,
): boolean {
  const needle = normalizeName(name);
  if (!needle) return false;
  return namesFromPaymentsSnapshot(snapshot).some((n) => normalizeName(n) === needle);
}

/**
 * Whether a user participated in a specific history entry (game), based on
 * their name appearing in that game's teamsSnapshot. This is deliberately
 * players-only — owners/admins who didn't play are NOT counted, e.g. they must
 * have played to be eligible to vote for MVP.
 */
export function isHistoryParticipant(
  history: { teamsSnapshot: string | null } | null,
  name: string | null | undefined,
): boolean {
  return isNameInTeamsSnapshot(history?.teamsSnapshot, name);
}

/**
 * Case-insensitive membership test against an already-resolved roster list.
 * Companion to the snapshot helpers for callers that resolved who-played from
 * the durable Game roster (mrcokrf9).
 */
export function isNameInList(
  names: readonly string[],
  name: string | null | undefined,
): boolean {
  const needle = normalizeName(name);
  if (!needle) return false;
  return names.some((n) => normalizeName(n) === needle);
}

/**
 * The roster names a frozen snapshot drew, disambiguating a case collision.
 * An exact-case match names its own row (Sam in the snapshot is the row
 * spelled Sam, never the undrawn namesake SAM on another account); a
 * normalized match counts only when it resolves to exactly one roster row,
 * so a single participant renamed in case alone is still admitted while an
 * ambiguous collision admits neither. Returns roster spellings, in roster
 * order.
 */
export function drawnNamesFromSnapshot(
  rosterNames: readonly string[],
  snapshotNames: readonly string[],
): string[] {
  const admitted = new Set<number>();
  for (const snapshotName of snapshotNames) {
    if (!snapshotName?.trim()) continue;
    const exact = rosterNames
      .map((name, i) => (name?.trim() === snapshotName.trim() ? i : -1))
      .filter((i) => i >= 0);
    if (exact.length > 0) {
      for (const i of exact) admitted.add(i);
      continue;
    }
    const needle = normalizeName(snapshotName);
    const normalized = rosterNames
      .map((name, i) => (normalizeName(name) === needle ? i : -1))
      .filter((i) => i >= 0);
    if (normalized.length === 1) admitted.add(normalized[0]);
  }
  return rosterNames.filter((_, i) => admitted.has(i));
}

/**
 * The entry of `roster` that any of the viewer's names points at (the roster's own spelling), or null.
 * `viewerNames` is the server-resolved list from `viewerRosterNames`, never a client-supplied name.
 */
export function findViewerName(
  viewerNames: readonly string[],
  roster: readonly string[],
): string | null {
  return roster.find((n) => isNameInList(viewerNames, n)) ?? null;
}
