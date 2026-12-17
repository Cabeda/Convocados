import { prisma } from "~/lib/db.server";
import { namesFromTeamsSnapshot, normalizeName } from "~/lib/snapshotParticipants";

type Db = Pick<typeof prisma, "game" | "gameHistory" | "gameParticipant">;

/**
 * Where an occurrence's lineup lives: `both` stores drew it, only the durable
 * Game drew it, only the frozen GameHistory snapshot drew it, or neither did.
 * A `both` row is a disagreement when the two name sets differ.
 */
export type LineupPresence = "both" | "game-only" | "snapshot-only" | "neither";

export interface LineupParityRow {
  eventId: string;
  gameId: string;
  historyId: string | null;
  dateTime: Date;
  status: LineupPresence;
  gameNames: string[];
  snapshotNames: string[];
  disagrees: boolean;
}

function sameNames(gameNames: readonly string[], snapshotNames: readonly string[]): boolean {
  const fromGame = new Set(gameNames.map(normalizeName).filter(Boolean));
  const fromSnapshot = new Set(snapshotNames.map(normalizeName).filter(Boolean));
  if (fromGame.size !== fromSnapshot.size) return false;
  for (const name of fromGame) if (!fromSnapshot.has(name)) return false;
  return true;
}

/**
 * Read-only parity report over every Game that carries a drawn durable roll.
 * Drawn means an active, non-pending GameParticipant with a non-empty team; a
 * Game with no drawn row falls back to its frozen snapshot for serving, so it
 * cannot disagree. Histories with no Game are left out entirely: with no
 * canonical row there is nothing to compare, and their snapshot must survive.
 */
export async function findLineupParity(db: Db = prisma): Promise<LineupParityRow[]> {
  const games = await db.game.findMany({
    select: {
      id: true,
      eventId: true,
      dateTime: true,
      participants: {
        where: { archivedAt: null, status: { not: "pending" } },
        // `team: ""` is an undrawn bench row, not an assignment — the same
        // trim check the replay readers use.
        select: { team: true, eventPlayer: { select: { name: true } } },
      },
    },
    orderBy: [{ eventId: "asc" }, { dateTime: "asc" }],
  });
  if (games.length === 0) return [];

  const histories = await db.gameHistory.findMany({
    where: { eventId: { in: [...new Set(games.map((game) => game.eventId))] } },
    select: { id: true, eventId: true, dateTime: true, teamsSnapshot: true },
  });
  const byId = new Map(histories.map((history) => [history.id, history]));
  const byEventTime = new Map<string, typeof histories>();
  for (const history of histories) {
    const key = `${history.eventId}|${history.dateTime.getTime()}`;
    byEventTime.set(key, [...(byEventTime.get(key) ?? []), history]);
  }

  const rows: LineupParityRow[] = [];
  for (const game of games) {
    const drawn = game.participants.filter((participant) => !!participant.team?.trim());
    const gameNames = drawn.map((participant) => participant.eventPlayer.name).filter(Boolean);
    // One occurrence can have reset/PATCH siblings sharing a dateTime. Prefer
    // the sibling holding the frozen snapshot, as the serving readers do.
    const candidates: (typeof histories)[number][] = [];
    const seen = new Set<string>();
    for (const history of [
      ...(byId.has(game.id) ? [byId.get(game.id)!] : []),
      ...(byEventTime.get(`${game.eventId}|${game.dateTime.getTime()}`) ?? []),
    ]) {
      if (seen.has(history.id)) continue;
      seen.add(history.id);
      candidates.push(history);
    }
    const snapshotted = candidates.filter(
      (history) => namesFromTeamsSnapshot(history.teamsSnapshot).length > 0,
    );
    const matching = snapshotted.length > 0 ? snapshotted : candidates;

    if (matching.length === 0) {
      rows.push({
        eventId: game.eventId,
        gameId: game.id,
        historyId: null,
        dateTime: game.dateTime,
        status: gameNames.length > 0 ? "game-only" : "neither",
        gameNames,
        snapshotNames: [],
        disagrees: false,
      });
      continue;
    }
    for (const history of matching) {
      const snapshotNames = namesFromTeamsSnapshot(history.teamsSnapshot);
      let status: LineupPresence = "neither";
      let disagrees = false;
      if (gameNames.length > 0 && snapshotNames.length > 0) {
        status = "both";
        disagrees = !sameNames(gameNames, snapshotNames);
      } else if (gameNames.length > 0) {
        status = "game-only";
      } else if (snapshotNames.length > 0) {
        status = "snapshot-only";
      }
      rows.push({
        eventId: game.eventId,
        gameId: game.id,
        historyId: history.id,
        dateTime: game.dateTime,
        status,
        gameNames,
        snapshotNames,
        disagrees,
      });
    }
  }
  return rows;
}

export function findLineupDisagreements(rows: readonly LineupParityRow[]): LineupParityRow[] {
  return rows.filter((row) => row.disagrees);
}

/**
 * Backfill: clear the frozen copy on exactly the both-drawn disagreeing rows.
 * Agreeing, snapshot-only, Game-less, malformed and empty rows are untouched;
 * a second run finds nothing to clear, so the operation is idempotent.
 */
export async function reconcileLineupDisagreements(
  db: Db = prisma,
): Promise<{ cleared: number }> {
  const disagreements = findLineupDisagreements(await findLineupParity(db));
  const ids = [
    ...new Set(disagreements.map((row) => row.historyId).filter((id): id is string => !!id)),
  ];
  if (ids.length > 0) {
    await db.gameHistory.updateMany({ where: { id: { in: ids } }, data: { teamsSnapshot: null } });
  }
  return { cleared: ids.length };
}
