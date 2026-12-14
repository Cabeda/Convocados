import type { Prisma, PrismaClient } from "@prisma/client";
import { createLogger } from "./logger.server";
import { ensureSystemUserId, movePlayerLedger, systemUserId } from "./payerIdentity.server";
import { backfillUnifiedModel } from "./backfillUnified.server";

type Tx = Prisma.TransactionClient | PrismaClient;

const log = createLogger("mergePlayer");

/** Minimal shape needed to decide which duplicate payment row survives. */
interface CollapsiblePayment {
  amount: number;
  status: string;
}

/**
 * Which row survives when the collapsed source name and its target both own a
 * `GamePayment` for the same game.
 *
 * - A `paid` row means the game was settled for this person; keeping a pending
 *   duplicate over it would resurrect money that was already paid.
 * - Otherwise the larger obligation wins — never silently discard the bigger
 *   debt. Equal amounts are almost always the same debt recorded twice, so the
 *   target's row (the identity being kept) wins the tie.
 */
export function shouldKeepSourcePayment(
  source: CollapsiblePayment,
  target: CollapsiblePayment,
): boolean {
  if (target.status === "paid") return false;
  if (source.status === "paid") return true;
  return source.amount > target.amount;
}

/**
 * Collapse one player name into another *within a single event* (ADR 0016:
 * player identity is keyed by `(eventId, name)`, not by user). Repoints the
 * durable occurrence rows and denormalized names, then deletes the source
 * rows. The expand step runs first, so any pre-backfill occurrence gains its
 * durable roll from the frozen snapshot; after that the snapshots are residue:
 * this module never reads or rewrites them.
 *
 * Does NOT recalculate ELO — callers decide whether to (tests skip it).
 */
export async function mergePlayerIdentity(
  tx: Tx,
  eventId: string,
  sourceName: string,
  targetName: string,
  mergedUserId: string | null,
): Promise<void> {
  if (!sourceName || !targetName || sourceName === targetName) return;

  // Materialise the frozen lineups into durable occurrence rows before the
  // collapse: every reader below (and any ELO replay after it) then sees one
  // identity source. Idempotent expand step — a pre-backfill occurrence only
  // had its snapshot.
  await backfillUnifiedModel({ eventId }, tx);

  const [sourceEp, targetEp] = await Promise.all([
    tx.eventPlayer.findUnique({ where: { eventId_name: { eventId, name: sourceName } } }),
    tx.eventPlayer.findUnique({ where: { eventId_name: { eventId, name: targetName } } }),
  ]);

  // Money follows the collapsed identity too (ADR 0026). Resolve the source ids
  // from the pre-rename rows so the ledger is not lost when the row is deleted,
  // and send it to the owner the surviving row will actually have.
  const sourceUserIds = new Set<string>();
  if (sourceEp?.userId) sourceUserIds.add(sourceEp.userId);
  sourceUserIds.add(systemUserId(eventId, sourceName));
  const sourceHasLedger = await tx.walletTransaction.findFirst({
    where: { eventId, userId: { in: [...sourceUserIds] } },
    select: { id: true },
  });
  if (sourceHasLedger) {
    const survivingOwner =
      mergedUserId ?? (sourceEp && !targetEp ? sourceEp.userId : (targetEp?.userId ?? null));
    const toUserId = survivingOwner ?? (await ensureSystemUserId(eventId, targetName, tx));
    for (const fromUserId of sourceUserIds) {
      await movePlayerLedger(tx, { eventId, fromUserId, toUserId });
    }
  }

  // Vote rewrites key off the history's event, not the nullable Game link:
  // a snapshot-ballot vote carries no gameId, and missing it would strand
  // the old spelling for the same double-count the rewrites prevent.
  await tx.mvpVote.updateMany({
    where: { voterName: sourceName, gameHistory: { eventId } },
    data: { voterName: targetName },
  });
  await tx.mvpVote.updateMany({
    where: { votedForName: sourceName, gameHistory: { eventId } },
    data: { votedForName: targetName },
  });
  // Name-derived vote ids (`name:<old>`) rewrite too, mirroring claim:
  // rows colliding with an existing `name:<new>` vote on the same history
  // are dropped first so the unique (gameHistoryId, voterPlayerId) holds.
  // Without this a re-vote after merge keys a second row and double-counts.
  const collapsing = await tx.mvpVote.findMany({
    where: { voterPlayerId: `name:${sourceName}`, gameHistory: { eventId } },
    select: { id: true, gameHistoryId: true },
  });
  for (const vote of collapsing) {
    const clash = await tx.mvpVote.findFirst({
      where: { gameHistoryId: vote.gameHistoryId, voterPlayerId: `name:${targetName}` },
      select: { id: true },
    });
    if (clash) await tx.mvpVote.delete({ where: { id: vote.id } });
  }
  await tx.mvpVote.updateMany({
    where: { voterPlayerId: `name:${sourceName}`, gameHistory: { eventId } },
    data: { voterPlayerId: `name:${targetName}` },
  });
  await tx.mvpVote.updateMany({
    where: { votedForPlayerId: `name:${sourceName}`, gameHistory: { eventId } },
    data: { votedForPlayerId: `name:${targetName}` },
  });
  // Player-id voter keys rewrite too: the source Player rows are deleted
  // below, and a vote keyed by a deleted id can never be retired by the
  // re-vote swap (its computable keys are the target's), so it would keep
  // counting beside the new choice. Same clash handling as `name:` above.
  const sourcePlayerIds = (
    await tx.player.findMany({ where: { eventId, name: sourceName }, select: { id: true } })
  ).map((p) => p.id);
  if (sourcePlayerIds.length > 0) {
    const collapsingByPlayerId = await tx.mvpVote.findMany({
      where: { voterPlayerId: { in: sourcePlayerIds }, gameHistory: { eventId } },
      select: { id: true, gameHistoryId: true },
    });
    const claimedHistories = new Set<string>();
    for (const vote of collapsingByPlayerId) {
      const clash = claimedHistories.has(vote.gameHistoryId)
        ? true
        : await tx.mvpVote.findFirst({
            where: { gameHistoryId: vote.gameHistoryId, voterPlayerId: `name:${targetName}` },
            select: { id: true },
          });
      if (clash) await tx.mvpVote.delete({ where: { id: vote.id } });
      else claimedHistories.add(vote.gameHistoryId);
    }
    await tx.mvpVote.updateMany({
      where: { voterPlayerId: { in: sourcePlayerIds }, gameHistory: { eventId } },
      data: { voterPlayerId: `name:${targetName}` },
    });
    await tx.mvpVote.updateMany({
      where: { votedForPlayerId: { in: sourcePlayerIds }, gameHistory: { eventId } },
      data: { votedForPlayerId: `name:${targetName}` },
    });
  }
  await tx.teamMember.updateMany({
    where: { name: sourceName, team: { eventId } },
    data: { name: targetName },
  });

  // 1b. Denormalized payment names on the durable roll (snapshot copy is residue).
  await tx.gamePayment.updateMany({
    where: { playerName: sourceName, game: { eventId } },
    data: { playerName: targetName },
  });

  // 3. Drop source legacy rows; ensure the target rating carries the user id.
  await tx.playerRating.deleteMany({ where: { eventId, name: sourceName } });
  await tx.player.deleteMany({ where: { eventId, name: sourceName } });
  await tx.playerRating.upsert({
    where: { eventId_name: { eventId, name: targetName } },
    create: { eventId, name: targetName, userId: mergedUserId },
    update: mergedUserId ? { userId: mergedUserId } : {},
  });

  // 4. Game-scoped identity (EventPlayer and its children).
  if (sourceEp && !targetEp) {
    await tx.eventPlayer.update({
      where: { id: sourceEp.id },
      data: { name: targetName, ...(mergedUserId ? { userId: mergedUserId } : {}) },
    });
  } else if (sourceEp && targetEp) {
    await reassignEventPlayerChildren(tx, sourceEp.id, targetEp.id, targetName, mergedUserId);
    await tx.eventPlayer.delete({ where: { id: sourceEp.id } });
  }
}

/**
 * Move a source EventPlayer's children onto the target, dropping rows that
 * would violate a unique constraint on the target (same game already covered).
 */
async function reassignEventPlayerChildren(
  tx: Tx,
  sourceId: string,
  targetId: string,
  targetName: string,
  mergedUserId: string | null,
): Promise<void> {
  const [sourceParticipants, sourceRsvps, sourcePayments, targetParticipantGameIds, targetRsvpRows, targetPayments] =
    await Promise.all([
      tx.gameParticipant.findMany({ where: { eventPlayerId: sourceId }, select: { id: true, gameId: true, team: true, slot: true, order: true } }),
      tx.rsvp.findMany({ where: { eventPlayerId: sourceId }, select: { id: true, gameId: true } }),
      tx.gamePayment.findMany({
        where: { eventPlayerId: sourceId },
        select: { id: true, gameId: true, amount: true, status: true },
      }),
      tx.gameParticipant.findMany({ where: { eventPlayerId: targetId }, select: { id: true, gameId: true, team: true } }),
      tx.rsvp.findMany({ where: { eventPlayerId: targetId }, select: { gameId: true } }),
      tx.gamePayment.findMany({
        where: { eventPlayerId: targetId },
        select: { id: true, gameId: true, amount: true, status: true },
      }),
    ]);

  const targetGameIds = new Map(targetParticipantGameIds.map((g) => [g.gameId, g]));
  const targetRsvpGameIds = new Set(targetRsvpRows.map((r) => r.gameId));
  const targetPaymentByGame = new Map(targetPayments.map((p) => [p.gameId, p]));

  for (const p of sourceParticipants) {
    const targetRow = targetGameIds.get(p.gameId);
    if (targetRow) {
      // Overlap: the target row survives, but a drawn source spot must not
      // vanish into a bench target — carry team/slot/order when the target
      // has no side (target's own draw wins when both are drawn).
      if (p.team?.trim() && !targetRow.team?.trim()) {
        await tx.gameParticipant.update({
          where: { id: targetRow.id },
          data: { team: p.team, slot: p.slot, order: p.order },
        });
      }
      await tx.gameParticipant.delete({ where: { id: p.id } });
    } else {
      await tx.gameParticipant.update({ where: { id: p.id }, data: { eventPlayerId: targetId } });
    }
  }
  for (const r of sourceRsvps) {
    if (targetRsvpGameIds.has(r.gameId)) {
      await tx.rsvp.delete({ where: { id: r.id } });
    } else {
      await tx.rsvp.update({ where: { id: r.id }, data: { eventPlayerId: targetId } });
    }
  }
  for (const p of sourcePayments) {
    const existing = targetPaymentByGame.get(p.gameId);
    if (!existing) {
      await tx.gamePayment.update({
        where: { id: p.id },
        data: { eventPlayerId: targetId, playerName: targetName },
      });
      continue;
    }
    // Both names already own a row for this game. unique(gameId, eventPlayerId)
    // can hold only one, so merge the rows instead of repointing: a blind
    // update aborts the whole collapse (and, via the backfill job, the merge).
    const keepSource = shouldKeepSourcePayment(p, existing);
    if (keepSource) {
      await tx.gamePayment.delete({ where: { id: existing.id } });
      await tx.gamePayment.update({
        where: { id: p.id },
        data: { eventPlayerId: targetId, playerName: targetName },
      });
    } else {
      await tx.gamePayment.delete({ where: { id: p.id } });
    }
    const kept = keepSource ? p : existing;
    const dropped = keepSource ? existing : p;
    log.warn(
      {
        eventPlayerId: targetId,
        gameId: p.gameId,
        kept: { id: kept.id, amount: kept.amount, status: kept.status },
        dropped: { id: dropped.id, amount: dropped.amount, status: dropped.status },
      },
      "merged duplicate GamePayment rows while collapsing player identity",
    );
  }
  await tx.game.updateMany({
    where: { payerEventPlayerId: sourceId },
    data: { payerEventPlayerId: targetId },
  });
  if (mergedUserId) {
    await tx.eventPlayer.update({ where: { id: targetId }, data: { userId: mergedUserId } });
  }
}
