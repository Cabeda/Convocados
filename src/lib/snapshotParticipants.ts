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

export interface BallotRow {
  id: string;
  name: string;
  userId?: string | null;
}

/**
 * The row a ballot name resolves to, for the MVP readers. Exact-case names
 * its own row (Sam's ballot entry is Sam's row, never an undrawn namesake
 * SAM's on another account); a normalized match counts only when the ballot
 * itself has exactly one name with that normalized form — so a drawn
 * Sam/SAM pair can never resolve to each other's rows — and exactly one row
 * matches it. When the counterpart table already has an exact row for the
 * name, that row identifies the entry, and the normalized row is the same
 * person only when both rows link to the one account.
 *
 * `counterpartAuthoritative` is for the legacy Player table, resolved
 * against the EventPlayer roster the ballot names came from: an exact
 * Player row linked to a different account than the exact EventPlayer row
 * is that other account's pre-rename residue (SAM's legacy `Sam` row), not
 * this entry — the EventPlayer row names the entry instead. Resolving the
 * EventPlayer table passes false: its exact row is the entry even when a
 * legacy row of the same spelling belongs to someone else.
 */
export function resolveBallotName<T extends BallotRow>(
  ballotNames: readonly string[],
  name: string,
  rows: readonly T[],
  counterpartRows: readonly BallotRow[] = [],
  counterpartAuthoritative = false,
): T | undefined {
  const exact = rows.find((r) => r.name === name);
  if (exact) {
    if (counterpartAuthoritative) {
      const counterpartExact = counterpartRows.find((r) => r.name === name);
      if (
        counterpartExact?.userId &&
        exact.userId &&
        counterpartExact.userId !== exact.userId
      ) {
        return undefined;
      }
      // An unlinked counterpart entry (a guest Sam beside a linked SAM)
      // cannot be the row of the account this exact row links to when that
      // account's own counterpart row sits in the event under another
      // spelling: the row is that account's pre-rename residue, so the
      // guest entry is named by its EventPlayer row instead.
      if (
        counterpartExact &&
        !counterpartExact.userId &&
        exact.userId &&
        counterpartRows.some((r) => r.id !== counterpartExact.id && r.userId === exact.userId)
      ) {
        return undefined;
      }
    }
    return exact;
  }
  const needle = normalizeName(name);
  if (ballotNames.filter((n) => normalizeName(n) === needle).length !== 1) return undefined;
  const normalized = rows.filter((r) => normalizeName(r.name) === needle);
  if (normalized.length !== 1) return undefined;
  const counterpartExact = counterpartRows.find((r) => r.name === name);
  if (counterpartExact) {
    const row = normalized[0];
    if (!row.userId || !counterpartExact.userId || row.userId !== counterpartExact.userId) return undefined;
  }
  return normalized[0];
}

export interface BallotParticipantEntry {
  id: string;
  name: string;
  voteCount: number;
}

export interface BallotMvpEntry {
  playerId: string;
  playerName: string;
  voteCount: number;
}

/**
 * Resolve a played-names ballot to participant entries and tally the stored
 * votes onto them — the one tally both MVP readers share. A vote lands on
 * its participant in every form the endpoint stores it: Player id,
 * EventPlayer id, or `name:{ballot name}` from the name path (which is also
 * how rows persisted before ballot ids were row ids are stored), matched
 * exact-case so Sam/SAM tallies never merge. The winner (`mvp`) groups by
 * the same canonical participant, so the participant counts and the winner
 * in one response cannot disagree.
 */
export function buildBallotParticipants<V extends { votedForPlayerId: string; votedForName: string }>(
  ballotNames: readonly string[],
  players: readonly BallotRow[],
  eventPlayers: readonly BallotRow[],
  votes: readonly V[],
): { participants: BallotParticipantEntry[]; mvp: BallotMvpEntry[] | null } {
  const aliasToId = new Map<string, string>();
  const nameById = new Map<string, string>();
  const seen = new Set<string>();
  const participants: BallotParticipantEntry[] = [];
  for (const name of ballotNames) {
    const player = resolveBallotName(ballotNames, name, players, eventPlayers, true);
    const eventPlayer = resolveBallotName(ballotNames, name, eventPlayers, players);
    const id = player?.id ?? eventPlayer?.id ?? `name:${name}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const displayName = player?.name ?? name;
    nameById.set(id, displayName);
    const aliases = new Set<string>([id, `name:${name}`]);
    if (player) {
      aliases.add(player.id);
      aliases.add(`name:${player.name}`);
    }
    if (eventPlayer) {
      aliases.add(eventPlayer.id);
      aliases.add(`name:${eventPlayer.name}`);
    }
    for (const alias of aliases) {
      if (!aliasToId.has(alias)) aliasToId.set(alias, id);
    }
    participants.push({ id, name: displayName, voteCount: 0 });
  }
  const tally = new Map<string, BallotMvpEntry>();
  for (const vote of votes) {
    const canonical = aliasToId.get(vote.votedForPlayerId) ?? vote.votedForPlayerId;
    const existing = tally.get(canonical);
    if (existing) existing.voteCount++;
    else {
      tally.set(canonical, {
        playerId: canonical,
        playerName: nameById.get(canonical) ?? vote.votedForName,
        voteCount: 1,
      });
    }
  }
  for (const p of participants) p.voteCount = tally.get(p.id)?.voteCount ?? 0;
  let mvp: BallotMvpEntry[] | null = null;
  if (tally.size > 0) {
    const maxVotes = Math.max(...[...tally.values()].map((t) => t.voteCount));
    mvp = [...tally.values()].filter((t) => t.voteCount === maxVotes);
  }
  return { participants, mvp };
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
