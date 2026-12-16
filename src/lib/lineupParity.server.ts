import { prisma } from "./db.server";
import { parseTeamsSnapshot, type SnapshotTeams } from "./gameSnapshot";
import { lineupFromGame } from "./gameRoster.server";

type Db = Pick<typeof prisma, "game" | "gameHistory">;

/**
 * Read-only parity between the two lineup stores (#2341): a frozen
 * `GameHistory.teamsSnapshot` and the canonical drawn `Game` lineup. Runtime
 * writers no longer write the snapshot, so a mismatch can only be legacy
 * residue — but residue readers (the frozen grouping hint) can still disagree
 * with the served Game lineup until it is cleared.
 *
 * A history counts as mismatched only when BOTH stores hold a complete drawn
 * lineup and they differ (team names or a side's players). Snapshot-only rows
 * (no drawn Game lineup: the legacy fallback/grouping hint, kept), lineup-only
 * rows (null snapshot: the post-#2341 normal form) and rows with no Game are
 * not mismatches.
 */
export interface LineupMismatch {
  historyId: string;
  eventId: string;
  dateTime: Date;
  snapshotTeams: string[];
  gameTeams: string[];
}

function sameLineup(a: SnapshotTeams, b: SnapshotTeams): boolean {
  return a.every((team, i) => {
    const other = b[i];
    if (!other || team.name !== other.name) return false;
    if (team.players.length !== other.players.length) return false;
    const otherPlayers = new Set(other.players);
    return team.players.every((name) => otherPlayers.has(name));
  });
}

export async function findLineupMismatches(
  db: Db = prisma,
  eventId?: string,
): Promise<LineupMismatch[]> {
  const histories = await db.gameHistory.findMany({
    where: { ...(eventId ? { eventId } : {}), teamsSnapshot: { not: null } },
    select: { id: true, eventId: true, dateTime: true, teamsSnapshot: true },
    orderBy: [{ eventId: "asc" }, { dateTime: "asc" }],
  });
  if (histories.length === 0) return [];

  const eventIds = [...new Set(histories.map((h) => h.eventId))];
  const games = await db.game.findMany({
    where: { eventId: { in: eventIds } },
    orderBy: { createdAt: "desc" },
    select: {
      id: true, eventId: true, dateTime: true, teamOneName: true, teamTwoName: true,
      participants: {
        where: { archivedAt: null, status: { not: "pending" } },
        select: { team: true, eventPlayer: { select: { name: true } } },
      },
    },
  });
  const gameById = new Map(games.map((g) => [g.id, g]));
  // Latest-created Game per (event, dateTime), mirroring the occurrence pairing
  // in `loadReplayGames`/`resolveMirrorGame`.
  const gameByTime = new Map<string, (typeof games)[number]>();
  for (const g of games) {
    const key = `${g.eventId}|${g.dateTime.getTime()}`;
    if (!gameByTime.has(key)) gameByTime.set(key, g);
  }

  const mismatches: LineupMismatch[] = [];
  for (const history of histories) {
    const snapshotTeams = parseTeamsSnapshot(history.teamsSnapshot);
    if (!snapshotTeams) continue;
    const game = gameById.get(history.id) ?? gameByTime.get(`${history.eventId}|${history.dateTime.getTime()}`);
    if (!game) continue;
    const gameTeams = lineupFromGame(game);
    if (!gameTeams || sameLineup(snapshotTeams, gameTeams)) continue;
    mismatches.push({
      historyId: history.id,
      eventId: history.eventId,
      dateTime: history.dateTime,
      snapshotTeams: snapshotTeams.map((t) => t.name),
      gameTeams: gameTeams.map((t) => t.name),
    });
  }
  return mismatches;
}

/**
 * Backfill half of #2341: clear the frozen snapshot on every mismatched row.
 * The Game lineup is canonical and served reads already derive from it, so
 * clearing changes no served lineup — it retires the disagreeing second copy
 * (and its grouping-hint mis-reads). Idempotent; rows whose snapshot agrees
 * with the Game, snapshot-only rows and Game-less rows are left untouched.
 */
export async function reconcileLineupSnapshots(
  db: Db = prisma,
  eventId?: string,
): Promise<{ mismatched: number; cleared: number }> {
  const mismatches = await findLineupMismatches(db, eventId);
  let cleared = 0;
  for (const mismatch of mismatches) {
    const updated = await db.gameHistory.updateMany({
      where: { id: mismatch.historyId },
      data: { teamsSnapshot: null },
    });
    cleared += updated.count;
  }
  return { mismatched: mismatches.length, cleared };
}
