/**
 * Payment settlement — the new per-game payment model (wayfinder "Payment history,
 * payer designation & payments page").
 *
 * GamePayment rows mirror GameParticipant: one per (game, eventPlayer). A game is
 * either "tracked" (one payer designated; everyone else's share is owed to the
 * payer; a player-payer's own pill auto-settles) or "untracked" (each player pays
 * their own share; no rows, no tracking).
 *
 * Share = effective game cost (Game.costTotalAmount ?? EventCost.totalAmount) ÷
 * maxPlayers (the required playing slots). The per-player price is fixed — the
 * current roster size (or bench overflow) does not change it.
 *
 * Settle actions dual-write to the WalletTransaction ledger (recordReceived) so
 * the join-gate / outstanding-balance stays consistent.
 */
import { prisma, Prisma } from "./db.server";
import { getRosterCapacity } from "./roster.server";
import { recordReceived } from "./payments.server";
import { activeParticipantsWhere } from "./activeParticipants.server";
import { shareFor, perPlayerShare } from "./gameCost";
import { summarizePayments } from "./paymentSummary";
import { systemUserId, ensureSystemUserId } from "./payerIdentity.server";
import { ledgerKey, postLedgerEntry } from "./ledger.server";
import { resolvePaymentDetails } from "./paymentDetailsResolve.server";
import { payerPaymentDetailsPath } from "./paymentDetailsLink";
import { enqueueNotification } from "./notificationQueue.server";
import { isGameEnded } from "./gameStatus";
import { fireWebhooks } from "./webhook.server";
import { loadGameLineupNames } from "./gameRoster.server";
import { RE_RERANK_MAX_GAMES } from "./playerSeeding";

export { shareFor } from "./gameCost";

export type PaymentMode = "tracked" | "untracked";

/** The payer/mode a new Game inherits. Null paymentMode = the schema default ("tracked"). */
export interface GamePayerSeed {
  paymentMode: PaymentMode | null;
  payerEventPlayerId: string | null;
  payerExternalName: string | null;
}

/**
 * Decide the payer and payment mode for a newly created Game (ADR 0055).
 *
 * One fallback chain for both creation paths — recurrence advance and cancel:
 *   1. the previous Game's payer, while still an active participant of it;
 *   2. the previous Game's external payer;
 *   3. the Event's default linked player;
 *   4. the Event's default external name.
 *
 * The previous Game's paymentMode travels with the seed, so an untracked
 * occurrence stays untracked and a cancelled Game does not silently flip mode.
 */
type PayerSeedClient = Pick<typeof prisma, "game" | "gameParticipant" | "eventPlayer">;

export async function seedGamePayer(
  event: {
    id: string;
    defaultPayerEventPlayerId: string | null;
    defaultPayerExternalName: string | null;
  },
  previousGameId: string | null,
  db: PayerSeedClient = prisma,
): Promise<GamePayerSeed> {
  let paymentMode: PaymentMode | null = null;
  let payerEventPlayerId: string | null = null;
  let payerExternalName: string | null = null;

  if (previousGameId) {
    const previous = await db.game.findUnique({
      where: { id: previousGameId },
      select: { paymentMode: true, payerEventPlayerId: true, payerExternalName: true },
    });
    paymentMode = (previous?.paymentMode as PaymentMode | null) ?? null;

    if (previous?.payerEventPlayerId) {
      const payerStillActive = await db.gameParticipant.findFirst({
        where: {
          ...activeParticipantsWhere(previousGameId),
          eventPlayerId: previous.payerEventPlayerId,
        },
        select: { id: true },
      });
      if (payerStillActive) payerEventPlayerId = previous.payerEventPlayerId;
    }
    if (!payerEventPlayerId) {
      payerExternalName = previous?.payerExternalName?.trim() || null;
    }
  }

  if (!payerEventPlayerId && !payerExternalName) {
    if (event.defaultPayerEventPlayerId) {
      const defaultPlayer = await db.eventPlayer.findFirst({
        where: { id: event.defaultPayerEventPlayerId, eventId: event.id },
        select: { id: true },
      });
      if (defaultPlayer) payerEventPlayerId = defaultPlayer.id;
    }
    if (!payerEventPlayerId) {
      payerExternalName = event.defaultPayerExternalName?.trim() || null;
    }
  }

  return { paymentMode, payerEventPlayerId, payerExternalName };
}

/**
 * The payer a money surface should present. A stand-down keeps
 * payerEventPlayerId for history (and for the owner to ask them back) but
 * vacates the role: no name, no details, no credit.
 */
function effectivePayerName(game: {
  payerStoodDownAt?: Date | null;
  payerEventPlayer?: { name: string } | null;
  payerExternalName?: string | null;
}): string | null {
  if (game.payerStoodDownAt) return null;
  return game.payerEventPlayer?.name ?? game.payerExternalName ?? null;
}

/** One player's payment row in a game view. */
export interface SettlementRow {
  eventPlayerId: string;
  name: string;
  amount: number;
  status: string;
  isPayer: boolean;
}

export interface EffectiveCost {
  total: number;
  currency: string;
  mode: PaymentMode;
  maxPlayers: number;
}

/** Effective cost + mode for a game. mode defaults to tracked (null column). */
export async function effectiveGameCost(
  gameId: string,
  eventId: string,
  db: Pick<typeof prisma, "game" | "eventCost" | "event"> = prisma,
): Promise<EffectiveCost> {
  const [game, eventCost, event] = await Promise.all([
    db.game.findUnique({ where: { id: gameId }, select: { costTotalAmount: true, costCurrency: true, paymentMode: true } }),
    db.eventCost.findUnique({ where: { eventId }, select: { totalAmount: true, currency: true } }),
    db.event.findUnique({ where: { id: eventId }, select: { maxPlayers: true } }),
  ]);
  return {
    total: game?.costTotalAmount ?? eventCost?.totalAmount ?? 0,
    currency: game?.costCurrency ?? eventCost?.currency ?? "EUR",
    mode: (game?.paymentMode as PaymentMode | null) ?? "tracked",
    maxPlayers: event?.maxPlayers ?? 1,
  };
}

/** Active (non-archived, non-pending) participants of a game, oldest-first. */
export async function activeParticipants(gameId: string) {
  return prisma.gameParticipant.findMany({
    where: activeParticipantsWhere(gameId),
    include: { eventPlayer: { select: { id: true, name: true, userId: true } } },
    orderBy: { order: "asc" },
  });
}

/** Minimal client shape the sync routine needs — a `prisma` instance or a tx client. */
type DbClient = Prisma.TransactionClient | typeof prisma;

/** Player names embedded in a frozen lineup JSON blob. */
export function lineupNamesFromSnapshot(snapshot: string | null): Set<string> {
  const names = new Set<string>();
  if (!snapshot) return names;
  try {
    const teams = JSON.parse(snapshot) as Array<{ players?: Array<{ name?: string }> }>;
    for (const team of teams) {
      for (const player of team.players ?? []) {
        if (player?.name) names.add(player.name);
      }
    }
  } catch {
    /* malformed snapshot — treat as no lineup */
  }
  return names;
}

/**
 * The players who actually formed each game's lineup — the authoritative "who
 * played" signal for payments (bench players never owe).
 *
 * - The event's current game reads its live `teamResults` (its lineup has not
 *   been snapshotted yet).
 * - Past games read the durable `GameParticipant` team assignment, with a
 *   frozen-snapshot fallback only for a Game that has no durable lineup yet.
 *
 * A game with no resolvable lineup is simply absent from the map; callers fall
 * back to the ordered starters (order < maxPlayers), matching team generation.
 */
export async function resolveGameLineups(
  db: DbClient,
  event: { id: string; currentGameId: string | null },
  games: Array<{ id: string; dateTime: Date }>,
): Promise<Map<string, Set<string>>> {
  const lineups = new Map<string, Set<string>>();

  if (event.currentGameId) {
    const members = await db.teamMember.findMany({
      where: { team: { eventId: event.id } },
      select: { name: true },
    });
    if (members.length) lineups.set(event.currentGameId, new Set(members.map((m) => m.name)));
  }

  const remaining = games.filter((g) => !lineups.has(g.id));
  if (remaining.length) {
    const durable = await loadGameLineupNames(db, event.id, remaining);
    for (const [gameId, names] of durable) lineups.set(gameId, names);
  }

  return lineups;
}

/**
 * The players who owe for a game — the single "who played" rule shared by the
 * durable roll and every money surface (banner, history config).
 *
 * Precedence, strongest first:
 *   1. a resolved lineup (live teamResults / durable GameParticipant) is authoritative;
 *   2. team membership, when any participant has a team — a bench player moved
 *      onto a team keeps their join order, so an order-only slice drops them;
 *   3. queue order (order < maxPlayers) — the pre-draw fallback team generation uses.
 */
export function chargedParticipants<T extends {
  team: string | null;
  order: number;
  eventPlayer: { name: string };
}>(participants: T[], lineup: Set<string> | undefined, maxPlayers: number): T[] {
  if (lineup) return participants.filter((p) => lineup.has(p.eventPlayer.name));
  const hasTeamAssignments = participants.some((p) => p.team !== null);
  return hasTeamAssignments
    ? participants.filter((p) => p.team !== null)
    : participants.filter((p) => p.order < maxPlayers);
}

/** Whether a user is an event player (has an EventPlayer linked to the event). */
export async function isEventParticipant(eventId: string, userId: string): Promise<boolean> {
  const ep = await prisma.eventPlayer.findFirst({ where: { eventId, userId }, select: { id: true } });
  return !!ep;
}

/**
 * Whether a user took part in a specific game — an active participant or the
 * game's player-payer. Used to authorize settling a share from the history /
 * game-detail page, matching what the card lets a participant edit.
 */
export async function isGameParticipant(eventId: string, gameId: string, userId: string): Promise<boolean> {
  if (!userId) return false;
  const ep = await prisma.eventPlayer.findFirst({ where: { eventId, userId }, select: { id: true } });
  if (!ep) return false;
  const [participant, payer] = await Promise.all([
    prisma.gameParticipant.findFirst({
      where: { ...activeParticipantsWhere(gameId), eventPlayerId: ep.id },
      select: { id: true },
    }),
    prisma.game.findFirst({
      where: { id: gameId, payerEventPlayerId: ep.id },
      select: { id: true },
    }),
  ]);
  return !!participant || !!payer;
}

/**
 * Whether a user is the game's player-payer. Unlike `isGameParticipant`, this is
 * only true for the payer: an ordinary participant may settle their own share,
 * but may not revert the whole game's payments.
 */
export async function isGamePayer(eventId: string, gameId: string, userId: string): Promise<boolean> {
  if (!userId) return false;
  const ep = await prisma.eventPlayer.findFirst({ where: { eventId, userId }, select: { id: true } });
  if (!ep) return false;
  const payer = await prisma.game.findFirst({
    where: { id: gameId, eventId, payerEventPlayerId: ep.id, payerStoodDownAt: null },
    select: { id: true },
  });
  return !!payer;
}

/**
 * The share most of a played occurrence's roll was charged. A waived or stale,
 * archived row must not decide what a new row pays, so take the modal amount
 * (ties favour the higher share) instead of whichever row sorts first.
 */
function modalFrozenAmount(values: unknown[]): number | null {
  const counts = new Map<number, number>();
  const positiveCounts = new Map<number, number>();
  for (const value of values) {
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const cents = Math.round(value * 100);
    counts.set(cents, (counts.get(cents) ?? 0) + 1);
    if (cents > 0) positiveCounts.set(cents, (positiveCounts.get(cents) ?? 0) + 1);
  }
  if (!counts.size) return null;
  // A waiver is written as €0, so it must not outvote a positive share when
  // most of the roll was waived. Only an all-zero roll (everyone waived) is €0.
  const pool = positiveCounts.size ? positiveCounts : counts;
  const [cents] = [...pool.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  return cents / 100;
}

/**
 * The share a played occurrence was charged, for a row this sync has to create.
 * Prefer the frozen roll's active rows; fall back to the occurrence's history
 * paymentsSnapshot. Null when the game has no frozen source, so the caller
 * keeps the computed share.
 */
async function frozenShareForPlayedGame(
  db: DbClient,
  gameId: string,
  eventId: string,
  dateTime: Date,
): Promise<number | null> {
  const rows = await db.gamePayment.findMany({
    where: { gameId, archivedAt: null },
    select: { amount: true },
  });
  const frozen = modalFrozenAmount(rows.map((row) => row.amount));
  if (frozen !== null) return frozen;

  const history = await db.gameHistory.findFirst({
    where: { eventId, dateTime },
    select: { paymentsSnapshot: true },
  });
  if (!history?.paymentsSnapshot) return null;
  try {
    const entries = JSON.parse(history.paymentsSnapshot) as Array<{ amount?: unknown }>;
    if (!Array.isArray(entries)) return null;
    return modalFrozenAmount(entries.map((entry) => entry?.amount));
  } catch {
    return null;
  }
}

/**
 * Reconcile GamePayment rows for a game against the players who actually played.
 * - Charges only lineup players; falls back to the ordered starters before teams exist.
 * - Creates/revives a pending row for each charged player at the current share.
 * - Archives rows for players no longer charged (soft, keeps history).
 * - Untracked games get no rows.
 * - Re-applies payer auto-settlement when the payer is an active participant.
 * - Played games: amounts/rows are frozen, so charge changes are reconciled with
 *   idempotent corrections (payer auto-settle/revert still applies).
 */
async function syncGamePaymentsCore(db: DbClient, gameId: string, eventId: string): Promise<void> {
  const [effective, game, participants, event] = await Promise.all([
    effectiveGameCost(gameId, eventId, db),
    db.game.findUnique({ where: { id: gameId }, select: { payerEventPlayerId: true, payerStoodDownAt: true, status: true, dateTime: true } }),
    db.gameParticipant.findMany({
      where: activeParticipantsWhere(gameId),
      include: { eventPlayer: { select: { id: true, name: true, userId: true } } },
      orderBy: { order: "asc" },
    }),
    db.event.findUnique({ where: { id: eventId }, select: { id: true, currentGameId: true } }),
  ]);
  // A cancelled game's shares were archived and its charges reversed at
  // cancellation (ADR 0009). No roster, cost or config sync may revive them.
  if (game?.status === "cancelled") return;

  const { total, mode, maxPlayers } = effective;
  const share = shareFor(total, participants.length, maxPlayers);
  const played = game?.status === "played";
  // A stand-down withdraws the role without clearing the id: for settlement the
  // game has no payer, so the auto-settled share reverts like a payer change.
  const activePayerId = game?.payerStoodDownAt ? null : (game?.payerEventPlayerId ?? null);

  // Revert rows auto-settled as payer that are no longer the payer, then settle
  // the current player-payer. Runs for played games too (payer changes post-game).
  const applyPayer = async (chargedIds: Set<string>) => {
    // The payer fronts the whole cost, including their own share. The charge
    // debit exists for every lineup player (syncChargeDebits), so the payer's
    // share needs a matching credit; otherwise they carry their own money as
    // debt and the join gate blocks them. Revert the previous payer's credit
    // before moving it, so the balance follows the role.
    const previousPayerRows = await db.gamePayment.findMany({
      where: {
        gameId,
        method: "payer",
        ...(activePayerId ? { eventPlayerId: { not: activePayerId } } : {}),
      },
      include: { eventPlayer: { select: { userId: true, name: true } } },
    });
    for (const row of previousPayerRows) {
      const userId = row.eventPlayer.userId ?? systemUserId(eventId, row.eventPlayer.name);
      await db.walletTransaction.deleteMany({
        where: {
          eventId,
          eventInstanceId: gameId,
          reason: "payment_received",
          userId,
          idempotencyKey: ledgerKey("received", eventId, userId, gameId),
        },
      });
    }
    await db.gamePayment.updateMany({
      where: {
        gameId,
        method: "payer",
        ...(activePayerId ? { eventPlayerId: { not: activePayerId } } : {}),
      },
      data: { status: "pending", paidAt: null, method: null },
    });
    if (activePayerId) {
      const payerRow = await db.gamePayment.findUnique({
        where: { gameId_eventPlayerId: { gameId, eventPlayerId: activePayerId } },
        include: { eventPlayer: { select: { userId: true, name: true } } },
      });
      // An archived payer's share debit is reversed; delete the auto credit too.
      if (payerRow?.archivedAt || (payerRow && !chargedIds.has(activePayerId))) {
        const userId = payerRow.eventPlayer.userId ?? systemUserId(eventId, payerRow.eventPlayer.name);
        await db.walletTransaction.deleteMany({
          where: {
            eventId,
            eventInstanceId: gameId,
            reason: "payment_received",
            direction: "credit",
            userId,
            markedById: "payer-auto",
            idempotencyKey: ledgerKey("received", eventId, userId, gameId),
          },
        });
      } else {
        await db.gamePayment.updateMany({
          where: { gameId, eventPlayerId: activePayerId },
          data: { status: "paid", paidAt: new Date(), method: "payer" },
        });
        if (payerRow && payerRow.amount > 0) {
          const userId = payerRow.eventPlayer.userId ?? (await ensureSystemUserId(eventId, payerRow.eventPlayer.name, db));
          const amountCents = Math.round(payerRow.amount * 100);
          const receivedKey = ledgerKey("received", eventId, userId, gameId);
          // A reprice moves the payer's share after the credit was first posted.
          // postLedgerEntry dedupes on the stable key, so rewrite the existing
          // credit instead of leaving the old amount; otherwise the payer carries
          // the difference as debt and the join gate blocks them.
          const existingCredit = await db.walletTransaction.findUnique({
            where: { idempotencyKey: receivedKey },
            select: { id: true, amountCents: true },
          });
          if (existingCredit) {
            if (existingCredit.amountCents !== amountCents) {
              await db.walletTransaction.update({ where: { id: existingCredit.id }, data: { amountCents } });
            }
          } else {
            await postLedgerEntry(
              {
                eventId,
                userId,
                amountCents,
                currency: effective.currency,
                direction: "credit",
                reason: "payment_received",
                statusAfter: "paid",
                eventInstanceId: gameId,
                markedById: "payer-auto",
                idempotencyKey: receivedKey,
              },
              db,
            );
          }
        }
      }
    }
  };

  if (mode === "untracked" || total <= 0) {
    // The game no longer tracks money: remove the charge debits syncChargeDebits
    // wrote and the payer's automatic credit, or the players keep a debt (and
    // the payer a phantom credit) for a game that is no longer tracked.
    await db.walletTransaction.deleteMany({
      where: {
        eventId,
        eventInstanceId: gameId,
        OR: [
          { reason: "per_game_share", direction: "debit" },
          { reason: "payment_received", direction: "credit", markedById: "payer-auto" },
        ],
      },
    });
    await db.gamePayment.deleteMany({ where: { gameId } });
    return;
  }

  // Charge only the players who actually played; a bench player never owes.
  const lineups = event && game
    ? await resolveGameLineups(db, event, [{ id: gameId, dateTime: game.dateTime }])
    : new Map<string, Set<string>>();
  const charged = chargedParticipants(participants, lineups.get(gameId), maxPlayers);

  const activeIds = charged.map((p) => p.eventPlayer.id);
  await db.gamePayment.updateMany({
    where: { gameId, eventPlayerId: { notIn: activeIds } },
    data: { archivedAt: new Date() },
  });

  // Played games: shares are frozen once the game ends (spec point 4) — rows
  // are created/revived at the frozen share but amounts never change, so a
  // post-game roster mutation can't rewrite what the group already settled.
  // A row this sync has to create (a bench player moved onto a team) inherits
  // the frozen share from an existing row or the occurrence's history
  // snapshot, never today's recomputed cost.
  const frozenShare = played && game
    ? await frozenShareForPlayedGame(db, gameId, eventId, game.dateTime)
    : null;
  const newRowAmount = frozenShare ?? share;
  const amountUpdate = played ? {} : { amount: share };
  for (const p of charged) {
    await db.gamePayment.upsert({
      where: { gameId_eventPlayerId: { gameId, eventPlayerId: p.eventPlayer.id } },
      create: {
        gameId,
        eventPlayerId: p.eventPlayer.id,
        playerName: p.eventPlayer.name,
        amount: newRowAmount,
        status: "pending",
      },
      update: { archivedAt: null, playerName: p.eventPlayer.name, ...amountUpdate },
    });
  }

  // ADR 0007/0019: charge each lineup player a `per_game_share` debit, at the
  // row's frozen amount for a played game; only pre-game sync reverses one.
  const frozen = played;
  const rows = await db.gamePayment.findMany({
    where: { gameId, archivedAt: null },
    select: { eventPlayerId: true, amount: true },
  });
  const amountByPlayer = new Map(rows.map((r) => [r.eventPlayerId, r.amount]));
  const chargedWithAmount = charged.map((p) => ({
    ...p,
    amount: amountByPlayer.get(p.eventPlayer.id) ?? newRowAmount,
  }));
  await syncChargeDebits(db, gameId, eventId, chargedWithAmount, effective.currency, frozen);

  await applyPayer(new Set(activeIds));
}

/**
 * Keep the ledger's `per_game_share` charge side in step with the game's
 * charged players. Pre-game, a debit is posted per charged player and a removed
 * player's debit is deleted. A played game instead gets idempotent
 * `cost_adjustment` corrections: revive debits, remove credits, no rewrites.
 */
async function syncChargeDebits(
  db: DbClient,
  gameId: string,
  eventId: string,
  charged: Array<{ eventPlayer: { id: string; name: string; userId: string | null }; amount: number }>,
  currency: string,
  frozen: boolean,
): Promise<void> {
  const activeIds = new Set(charged.map((p) => p.eventPlayer.id));

  if (frozen) {
    await syncPlayedChargeDebits(db, gameId, eventId, charged, activeIds, currency);
    return;
  }

  // Pre-game the roll is live: a maxPlayers or cost change moves the share, so
  // an existing debit must follow it. Rewriting in place keeps the stable key
  // (postLedgerEntry alone would dedupe and leave the old amount).
  const existingDebits = await db.walletTransaction.findMany({
    where: {
      eventId,
      eventInstanceId: gameId,
      reason: "per_game_share",
      direction: "debit",
      idempotencyKey: { not: null },
    },
    select: { id: true, idempotencyKey: true, amountCents: true },
  });
  const debitByKey = new Map(existingDebits.map((row) => [row.idempotencyKey as string, row]));

  for (const p of charged) {
    const userId = p.eventPlayer.userId ?? (await ensureSystemUserId(eventId, p.eventPlayer.name, db));
    const amountCents = Math.round(p.amount * 100);
    const key = ledgerKey("share", eventId, userId, gameId);
    const existing = debitByKey.get(key);
    if (existing) {
      if (existing.amountCents !== amountCents) {
        await db.walletTransaction.update({ where: { id: existing.id }, data: { amountCents } });
      }
      continue;
    }
    await postLedgerEntry(
      {
        eventId,
        userId,
        amountCents,
        currency,
        direction: "debit",
        reason: "per_game_share",
        eventInstanceId: gameId,
        idempotencyKey: key,
      },
      db,
    );
  }

  // Reverse charges for players who are no longer charged (archived rows).
  const archived = await db.gamePayment.findMany({
    where: { gameId, archivedAt: { not: null } },
    include: { eventPlayer: { select: { id: true, name: true, userId: true } } },
  });
  for (const row of archived) {
    if (activeIds.has(row.eventPlayerId)) continue;
    const userId = row.eventPlayer.userId ?? systemUserId(eventId, row.eventPlayer.name);
    await db.walletTransaction.deleteMany({
      where: {
        eventId,
        eventInstanceId: gameId,
        reason: "per_game_share",
        direction: "debit",
        userId,
        idempotencyKey: ledgerKey("share", eventId, userId, gameId),
      },
    });
  }
}

/**
 * Played-game charge reconciliation. The game's amounts are frozen, so the
 * ledger must converge on the roll without deleting or rewriting a settled
 * debit. ADR 0019 §6: a legacy game — one with no `per_game_share` row at all —
 * is corrected on `GamePayment` only, never by inventing ledger debt here.
 */
async function syncPlayedChargeDebits(
  db: DbClient,
  gameId: string,
  eventId: string,
  charged: Array<{ eventPlayer: { id: string; name: string; userId: string | null }; amount: number }>,
  activeIds: Set<string>,
  currency: string,
): Promise<void> {
  const rows = await db.walletTransaction.findMany({
    where: {
      eventId,
      eventInstanceId: gameId,
      OR: [{ reason: "per_game_share" }, { reason: "cost_adjustment" }],
    },
    select: { userId: true, reason: true, direction: true, amountCents: true },
  });
  const netByUser = new Map<string, number>();
  const hasShareDebit = new Set<string>();
  for (const row of rows) {
    if (row.reason === "per_game_share" && row.direction === "debit") hasShareDebit.add(row.userId);
    const delta = row.direction === "debit" ? row.amountCents : -row.amountCents;
    netByUser.set(row.userId, (netByUser.get(row.userId) ?? 0) + delta);
  }
  // A legacy game — one the ledger has never touched — is corrected on
  // `GamePayment` only, never by inventing debt here. "Touched" means any
  // charging row: a cost edit posts `cost_adjustment` rows without a
  // `per_game_share` one, and that game is already on the ledger.
  if (rows.length === 0) return;

  const postAdjustment = async (userId: string, amountCents: number, direction: "debit" | "credit") => {
    await postLedgerEntry(
      {
        eventId,
        userId,
        amountCents,
        currency,
        direction,
        reason: "cost_adjustment",
        eventInstanceId: gameId,
      },
      db,
    );
  };

  for (const p of charged) {
    const userId = p.eventPlayer.userId ?? (await ensureSystemUserId(eventId, p.eventPlayer.name, db));
    const desiredCents = Math.round(p.amount * 100);
    const currentCents = netByUser.get(userId) ?? 0;
    const delta = desiredCents - currentCents;
    if (delta === 0) continue;
    if (delta > 0 && currentCents === 0 && !hasShareDebit.has(userId)) {
      // First charge for a revived/added player keeps the stable share key.
      await postLedgerEntry(
        {
          eventId,
          userId,
          amountCents: delta,
          currency,
          direction: "debit",
          reason: "per_game_share",
          eventInstanceId: gameId,
          idempotencyKey: ledgerKey("share", eventId, userId, gameId),
        },
        db,
      );
    } else {
      await postAdjustment(userId, Math.abs(delta), delta > 0 ? "debit" : "credit");
    }
  }

  // Removing a player cancels the share they still owe with a correction
  // credit; the original debit stays in the ledger.
  const archived = await db.gamePayment.findMany({
    where: { gameId, archivedAt: { not: null } },
    include: { eventPlayer: { select: { id: true, name: true, userId: true } } },
  });
  for (const row of archived) {
    if (activeIds.has(row.eventPlayerId)) continue;
    const userId = row.eventPlayer.userId ?? systemUserId(eventId, row.eventPlayer.name);
    const currentCents = netByUser.get(userId) ?? 0;
    if (currentCents <= 0) continue;
    await postAdjustment(userId, currentCents, "credit");
  }
}

export async function syncGamePayments(gameId: string, eventId: string): Promise<void> {
  await prisma.$transaction((tx) => syncGamePaymentsCore(tx, gameId, eventId));
}

export async function syncGamePaymentsTx(tx: Prisma.TransactionClient, gameId: string, eventId: string): Promise<void> {
  await syncGamePaymentsCore(tx, gameId, eventId);
}

export interface PaymentConfig {
  mode: PaymentMode;
  payerEventPlayerId?: string;
  payerExternalName?: string;
}

/**
 * Fire `game_payer_set` when a payer is assigned to a game (#1359), before or
 * after it has been played. The payload answers "who do I pay, how, and how much": the
 * payer's display name, the event's effective payment methods (temp override
 * wins over the template), the fixed per-player share and whether the game has
 * ended. Best-effort — a missing event/cost/payer name fires nothing, and errors
 * never propagate into the caller's request.
 */
async function fireGamePayerSet(
  eventId: string,
  game: { id: string; dateTime: Date; status: string },
  payer: { eventPlayerId: string | null; externalName: string | null },
): Promise<void> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { durationMinutes: true },
  });
  if (!event) return;

  const current = await prisma.game.findUnique({ where: { id: game.id }, select: { payerStoodDownAt: true } });
  if (current?.payerStoodDownAt) return; // role is Vacant; never publish withdrawn details

  // A cancelled game never happened — never ask anyone to pay for it. "Ended"
  // means played, or past kickoff + duration (and not cancelled). The announcement
  // goes out either way — the group hears who is collecting as it happens — and
  // `gameEnded` lets a subscriber hold the "pay now" instruction until it is true.
  if (game.status === "cancelled") return;
  const gameEnded = game.status === "played" || isGameEnded(game.dateTime, event.durationMinutes);

  let payerName: string | null = null;
  let payerUserId: string | null = null;
  if (payer.eventPlayerId) {
    const ep = await prisma.eventPlayer.findUnique({
      where: { id: payer.eventPlayerId },
      select: { name: true, userId: true },
    });
    payerName = ep?.name ?? null;
    payerUserId = ep?.userId ?? null;
  } else if (payer.externalName) {
    payerName = payer.externalName;
  }
  if (!payerName) return;

  const effective = await effectiveGameCost(game.id, eventId);
  // No cost → nothing to pay. Never send a "pay €0" instruction to the group.
  if (effective.total <= 0) return;

  // One resolver decides where the money goes (ADR 0055): temp override →
  // the Payer's own details when shared → the Event's → nothing.
  const { methods: paymentMethods } = await resolvePaymentDetails(eventId, game.id);

  fireWebhooks(eventId, "game_payer_set", {
    gameId: game.id,
    dateTime: game.dateTime.toISOString(),
    payerName,
    payerEventPlayerId: payer.eventPlayerId ?? null,
    payerUserId,
    paymentMethods,
    amountPerPlayer: perPlayerShare(effective.total, effective.maxPlayers),
    currency: effective.currency,
    gameEnded,
  }).catch(() => {});
}


/**
 * Tell the incoming and outgoing Payer (#1551), and then everyone else on the
 * roster who is collecting, as it happens. Best-effort: a notification never
 * fails the payment config change.
 */
async function notifyPayerChange(
  eventId: string,
  gameId: string,
  previousEventPlayerId: string | null,
  nextEventPlayerId: string | null,
  nextExternalName: string | null,
  actorUserId: string | null,
): Promise<void> {
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { title: true } });
  if (!event) return;

  const ids = [previousEventPlayerId, nextEventPlayerId].filter((id): id is string => !!id);
  const players = ids.length
    ? await prisma.eventPlayer.findMany({
        where: { id: { in: ids } },
        select: { id: true, name: true, userId: true },
      })
    : [];
  const byId = new Map(players.map((p) => [p.id, p]));

  const incoming = nextEventPlayerId ? byId.get(nextEventPlayerId) : null;
  const outgoing = previousEventPlayerId ? byId.get(previousEventPlayerId) : null;
  const incomingName = incoming?.name ?? nextExternalName ?? null;
  const incomingUrl = incoming?.userId ? payerPaymentDetailsPath(incoming.userId) : `/events/${eventId}`;
  const url = `/events/${eventId}`;
 
  // Whoever made the change already knows: a player who just claimed the role is not told they are the payer.
  if (incoming?.userId && incoming.userId !== outgoing?.userId && incoming.userId !== actorUserId) {
    await enqueueNotification(eventId, "payer_assigned", {
      title: event.title,
      key: "payerAssignedBody",
      params: { title: event.title },
      url: incomingUrl,
      spotsLeft: 0,
      recipientUserIds: [incoming.userId],
    });
  }

  if (outgoing?.userId && outgoing.userId !== incoming?.userId && outgoing.userId !== actorUserId && incomingName) {
    await enqueueNotification(eventId, "payer_changed", {
      title: event.title,
      key: "payerChangedBody",
      params: { name: incomingName, title: event.title },
      url,
      spotsLeft: 0,
      recipientUserIds: [outgoing.userId],
    });
  }

  if (!incomingName) return;

  // Everyone else on the roster. The actor made the change, and the two payers just got a message that says it
  // for them. Mutes are applied at the drain.
  const roster = await prisma.gameParticipant.findMany({
    where: activeParticipantsWhere(gameId),
    select: { eventPlayer: { select: { userId: true } } },
  });
  const told = new Set([actorUserId, incoming?.userId, outgoing?.userId].filter((id): id is string => !!id));
  const candidates = [...new Set(roster.map((p) => p.eventPlayer.userId).filter((id): id is string => !!id))].filter(
    (id) => !told.has(id),
  );
  if (candidates.length === 0) return;
  await enqueueNotification(eventId, "payer_collecting", {
    title: event.title,
    key: "payerCollectingBody",
    params: { name: incomingName, title: event.title },
    url,
    spotsLeft: 0,
    recipientUserIds: candidates,
    // Mutes (a person's own, the Event's default, a forced un-mute) are resolved by the audience seam at the drain.
    applyMutes: true,
  });
}

/**
 * The Payer withdrew for one Game. Keep payerEventPlayerId for history and for
 * the owner to ask them back, but tell the people who can act that the role is
 * Vacant. Best-effort, like notifyPayerChange.
 */
export async function notifyPayerStandDown(eventId: string, previousEventPlayerId: string | null): Promise<void> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { title: true, ownerId: true },
  });
  if (!event) return;
  const [admins, outgoing] = await Promise.all([
    prisma.eventAdmin.findMany({ where: { eventId }, select: { userId: true } }),
    previousEventPlayerId
      ? prisma.eventPlayer.findUnique({ where: { id: previousEventPlayerId }, select: { userId: true } })
      : Promise.resolve(null),
  ]);
  const recipients = [...new Set([
    ...(event.ownerId ? [event.ownerId] : []),
    ...admins.map((a) => a.userId),
  ])].filter((id) => id !== outgoing?.userId);
  if (recipients.length === 0) return;
  await enqueueNotification(eventId, "payer_vacant", {
    title: event.title,
    key: "payerVacantBody",
    params: { title: event.title },
    url: `/events/${eventId}`,
    spotsLeft: 0,
    recipientUserIds: recipients,
  });
}

/** Who is making the change, so they are not notified of what they just did themselves. */
export interface PaymentConfigActor {
  actorUserId?: string | null;
}

/** Set a game's payment mode + payer. Tracked requires exactly one payer ref. */
export async function setPaymentConfig(
  eventId: string,
  gameId: string,
  config: PaymentConfig,
  { actorUserId = null }: PaymentConfigActor = {},
): Promise<void> {
  const game = await prisma.game.findUnique({
    where: { id: gameId },
    select: {
      id: true,
      eventId: true,
      dateTime: true,
      status: true,
      payerEventPlayerId: true,
      payerStoodDownAt: true,
      payerExternalName: true,
    },
  });
  if (!game) throw new Error("Game not found.");
  if (game.eventId !== eventId) throw new Error("Game does not belong to this event.");

  if (config.mode === "untracked") {
    await prisma.$transaction([
      prisma.game.update({
        where: { id: gameId },
        data: { paymentMode: "untracked", payerEventPlayerId: null, payerExternalName: null, payerStoodDownAt: null },
      }),
      prisma.walletTransaction.deleteMany({
        where: {
          eventId,
          eventInstanceId: gameId,
          OR: [
            { reason: "per_game_share", direction: "debit" },
            { reason: "payment_received", direction: "credit", markedById: "payer-auto" },
          ],
        },
      }),
      prisma.gamePayment.deleteMany({ where: { gameId } }),
    ]);
    return;
  }

  const hasPlayerPayer = !!config.payerEventPlayerId;
  const hasExternal = !!config.payerExternalName?.trim();
  if (hasPlayerPayer && hasExternal) {
    throw new Error("A tracked game has at most one payer (a player or an external name).");
  }
  if (hasPlayerPayer) {
    const payer = await prisma.eventPlayer.findUnique({ where: { id: config.payerEventPlayerId! } });
    if (!payer || payer.eventId !== eventId) throw new Error("Payer is not a participant of this event.");
  }

  const payerExternalName = config.payerExternalName?.trim() || null;
  // ADR 0055: the Vacant dialog opens with no payer selected, so an empty save
  // must not erase who stood down (the Owner still needs to know who to ask
  // back). Picking a payer still ends the stand-down.
  const keepsVacancy = !!game.payerStoodDownAt && !config.payerEventPlayerId && !payerExternalName;
  const nextPayerEventPlayerId = keepsVacancy ? game.payerEventPlayerId : (config.payerEventPlayerId || null);
  const nextPayerExternalName = keepsVacancy ? game.payerExternalName : payerExternalName;
  await prisma.$transaction(async (tx) => {
    await tx.game.update({
      where: { id: gameId },
      data: {
        paymentMode: "tracked",
        payerEventPlayerId: nextPayerEventPlayerId,
        payerExternalName: nextPayerExternalName,
        // Setting a payer ends any stand-down: the role is held again.
        payerStoodDownAt: keepsVacancy ? game.payerStoodDownAt : null,
      },
    });
    await syncGamePaymentsTx(tx, gameId, eventId);
  });

  // #1359: only when a payer is newly set/changed (not on a no-op re-save), tell
  // any subscriber about it. fireGamePayerSet announces before and after the game and
  // reports which in `gameEnded`; it only holds back a cancelled game and a game with no cost.
  // Compare each payer space on its own so a roster id is never compared against
  // a typed external name.
  const nextEventPlayerId = nextPayerEventPlayerId;
  const payerChanged =
    nextEventPlayerId !== (game.payerEventPlayerId ?? null) ||
    nextPayerExternalName !== (game.payerExternalName ?? null);
  // A cancelled game never happened: nobody is told who is collecting for it.
  if (payerChanged && game.status !== "cancelled") {
    await notifyPayerChange(eventId, gameId, game.payerEventPlayerId, nextEventPlayerId, nextPayerExternalName, actorUserId).catch(
      () => {},
    );
  }

  if ((nextEventPlayerId || nextPayerExternalName) && payerChanged) {
    await fireGamePayerSet(
      eventId,
      { id: game.id, dateTime: game.dateTime, status: game.status },
      { eventPlayerId: nextEventPlayerId, externalName: nextPayerExternalName },
    ).catch(() => {});
  }
}
// ─── Settle actions ─────────────────────────────────────────────────────────

/** Mark one share paid (owner/admin). Dual-writes the ledger credit. */
export async function settleShare(
  eventId: string,
  gameId: string,
  eventPlayerId: string,
  markedBy: string,
): Promise<void> {
  const payment = await prisma.gamePayment.findUnique({
    where: { gameId_eventPlayerId: { gameId, eventPlayerId } },
    include: { eventPlayer: { select: { name: true } } },
  });
  if (!payment) throw new Error("Payment not found for this game and player.");
  if (payment.archivedAt) throw new Error("Payment is archived.");
  if (payment.status === "paid") throw new Error("Share is already settled.");
  if (payment.method === "payer") throw new Error("The payer's share is auto-settled and cannot be re-settled.");

  await prisma.$transaction(async (tx) => {
    await tx.gamePayment.update({
      where: { id: payment.id },
      data: { status: "paid", paidAt: new Date(), markedBy },
    });
    await recordReceived({
      eventId,
      // The frozen playerName can predate a claim; settle the current roster
      // identity so the credit lands on the account that now owns the debt.
      playerName: payment.eventPlayer.name,
      markedById: markedBy,
      amount: payment.amount,
      gameId,
    });
  });
}

/**
 * Revert a settled share back to pending (owner/admin undo a mistaken settle).
 * Only manually-settled rows (not auto-settled payer rows) can be reverted.
 * Also removes the `payment_received` ledger credit so the join-gate balance
 * stays consistent with the reverted state.
 */
export async function unsettleShare(
  eventId: string,
  gameId: string,
  eventPlayerId: string,
): Promise<void> {
  const payment = await prisma.gamePayment.findUnique({
    where: { gameId_eventPlayerId: { gameId, eventPlayerId } },
  });
  if (!payment) throw new Error("Payment not found for this game and player.");
  if (payment.method === "payer") {
    throw new Error("The payer's share is auto-settled and cannot be reverted.");
  }

  const ep = await prisma.eventPlayer.findUnique({ where: { id: eventPlayerId } });

  // Resolve the ledger userId the same way recordReceived does: the player's
  // linked user, else the per-(event,player) system user.
  const ledgerUserId = ep?.userId ?? (payment.playerName ? systemUserId(eventId, payment.playerName) : null);

  await prisma.$transaction(async (tx) => {
    await tx.gamePayment.update({
      where: { id: payment.id },
      data: { status: "pending", paidAt: null, method: null, markedBy: null },
    });
    if (ledgerUserId) {
      await tx.walletTransaction.deleteMany({
        where: { eventId, eventInstanceId: gameId, reason: "payment_received", userId: ledgerUserId },
      });
    }
  });
}

/** Revert a set of debtor shares for a game in one transaction (Undo for mark-all-paid). */
export async function bulkUnsettleGame(
  eventId: string,
  gameId: string,
  eventPlayerIds: string[],
): Promise<number> {
  const payments = await prisma.gamePayment.findMany({
    where: { gameId, eventPlayerId: { in: eventPlayerIds }, archivedAt: null },
  });

  await prisma.$transaction(async (tx) => {
    for (const payment of payments) {
      if (payment.method === "payer") continue;
      const ep = await tx.eventPlayer.findUnique({ where: { id: payment.eventPlayerId } });
      const ledgerUserId =
        ep?.userId ?? (payment.playerName ? systemUserId(eventId, payment.playerName) : null);

      await tx.gamePayment.update({
        where: { id: payment.id },
        data: { status: "pending", paidAt: null, method: null, markedBy: null },
      });
      if (ledgerUserId) {
        await tx.walletTransaction.deleteMany({
          where: { eventId, eventInstanceId: gameId, reason: "payment_received", userId: ledgerUserId },
        });
      }
    }
  });

  return payments.length;
}

/** Mark all debtor shares of a game paid (owner/admin). Dual-writes each ledger credit. */
export async function bulkSettleGame(eventId: string, gameId: string, markedBy: string): Promise<number> {
  const payments = await prisma.gamePayment.findMany({
    where: { gameId, archivedAt: null, status: { not: "paid" } },
    include: { eventPlayer: { select: { name: true } } },
  });

  await prisma.$transaction(async (tx) => {
    for (const p of payments) {
      await tx.gamePayment.update({
        where: { id: p.id },
        data: { status: "paid", paidAt: new Date(), markedBy },
      });
      await recordReceived({
        eventId,
        playerName: p.eventPlayer.name,
        markedById: markedBy,
        amount: p.amount,
        gameId,
      });
    }
  });

  return payments.length;
}

/** Debtor self-report: pending → sent for their own share. Mirrors the ledger. */
export async function selfReportSent(gameId: string, eventPlayerId: string): Promise<void> {
  const payment = await prisma.gamePayment.findUnique({
    where: { gameId_eventPlayerId: { gameId, eventPlayerId } },
  });
  if (!payment) throw new Error("Payment not found.");
  if (payment.status !== "pending") {
    throw new Error("Can only mark as sent when status is pending.");
  }

  const [game, ep] = await Promise.all([
    prisma.game.findUnique({ where: { id: gameId }, select: { eventId: true } }),
    prisma.eventPlayer.findUnique({ where: { id: eventPlayerId }, select: { name: true, userId: true } }),
  ]);
  const currency = game ? (await effectiveGameCost(gameId, game.eventId)).currency : "EUR";

  await prisma.$transaction(async (tx) => {
    await tx.gamePayment.update({
      where: { id: payment.id },
      data: { status: "sent" },
    });

    // ADR 0006: `sent` clears the gate, not the balance — so the ledger must
    // see it, or the two self-report paths disagree.
    if (game && ep) {
      const userId = ep.userId ?? (await ensureSystemUserId(game.eventId, ep.name, tx));
      await postLedgerEntry(
        {
          eventId: game.eventId,
          userId,
          amountCents: Math.round(payment.amount * 100),
          currency,
          direction: "credit",
          reason: "payment_self_reported",
          statusAfter: "sent",
          eventInstanceId: gameId,
          idempotencyKey: ledgerKey("selfreported", game.eventId, userId, gameId),
        },
        tx,
      );
    }
  });
}

// ─── Settlement summary (payments page) ─────────────────────────────────────

export type ViewerRole = "owner" | "admin" | "player";

export interface SettlementGameView {
  gameId: string;
  dateTime: string;
  mode: PaymentMode;
  payerName: string | null;
  payerIsPlayer: boolean;
  /** #1236: the viewer is this game's payer — they may settle it from the page. */
  viewerIsPayer: boolean;
  total: number;
  paidCount: number;
  debtorCount: number;
  debtorNames: string[]; // owner/admin only; [] for players (privacy)
  rows: SettlementRow[];
}

export interface SettlementPersonView {
  name: string;
  isPlayer: boolean;
  isPayer: boolean;
  owedToAmount: number; // what others owe them (unpaid shares across games they paid)
  owedAmount: number; // their own unpaid shares
  lines: Array<{ gameId: string; dateTime: string; amount: number; status: string; role: "debtor" | "payer" }>;
  /**
   * Rating games played (PlayerRating.gamesPlayed) — the server's own ≤3
   * re-rank gate input. Manager-only, like the ratings endpoint itself: null
   * for every other viewer, and for external (non-player) payers.
   */
  ratingGamesPlayed: number | null;
  /** Manager + ratings on + ≤3 rating games + not the viewer's own row. */
  canRerank: boolean;
}

export interface SettlementSummaryView {
  games: SettlementGameView[];
  people: SettlementPersonView[];
  currentGameId: string | null;
  viewerRole: ViewerRole;
  viewerEventPlayerId: string | null;
  /** Active participants of the current game — informational. */
  activePlayerCount: number;
  /** Required playing slots — drives the fixed per-player share display. */
  maxPlayers: number;
  /** The Event's currency, so a surface never assumes EUR. */
  currency: string;
  totals: { unsettledGames: number; totalOwed: number; totalOwedTo: number };
}

/**
 * Per-event settlement summary for the payments page.
 * Receivers (payers) are always shown; debtor names are owner/admin-only;
 * a player sees only their own debt lines.
 */
export async function getSettlementSummary(
  eventId: string,
  viewer: { role: ViewerRole; userId?: string | null },
): Promise<SettlementSummaryView> {
  const [event, eventCost] = await Promise.all([
    prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, currentGameId: true, maxPlayers: true, eloEnabled: true },
    }),
    prisma.eventCost.findUnique({ where: { eventId }, select: { currency: true } }),
  ]);
  if (!event) throw new Error("Event not found.");
  // ADR 0007: the ledger is per-Event, so the currency is resolved once here and
  // travels with the amounts — a surface must never assume EUR.
  const currency = eventCost?.currency ?? "EUR";

  const games = await prisma.game.findMany({
    where: {
      eventId,
      // Cancelled games never incur a payment obligation (ADR 0009).
      status: { not: "cancelled" },
      // The settlement page is for expenses that have already happened —
      // a game still in the future (incl. the current upcoming recurrence)
      // must not surface as "payment requested". See #bugs aug17/aug24.
      dateTime: { lte: new Date() },
      OR: [{ paymentMode: null }, { paymentMode: "tracked" }],
    },
    include: {
      payments: { where: { archivedAt: null }, include: { eventPlayer: { select: { name: true } } } },
      payerEventPlayer: { select: { id: true, name: true } },
    },
    orderBy: { dateTime: "asc" },
  });

  // Resolve the viewer's EventPlayer (for "own debt" trimming).
  let viewerEventPlayerId: string | null = null;
  let viewerEventPlayerName: string | null = null;
  if (viewer.userId) {
    const ep = await prisma.eventPlayer.findFirst({
      where: { eventId, userId: viewer.userId },
      select: { id: true, name: true },
    });
    if (ep) {
      viewerEventPlayerId = ep.id;
      viewerEventPlayerName = ep.name;
    }
  }

  const isManager = viewer.role === "owner" || viewer.role === "admin";
  // A link holder with no identified person (an ownerless-unlisted Event read
  // through the share link, GH-1413) sees the basic view: who played and paid,
  // never how much anyone owes. A manager keeps everything, even with no roster
  // row — an owner who never joined their own Event still owns its numbers.
  const isUnidentified = !isManager && viewerEventPlayerId === null;
  const gameViews: SettlementGameView[] = [];
  const peopleMap = new Map<string, SettlementPersonView>();

  function personKey(name: string, isPlayer: boolean): string {
    return `${isPlayer ? "p:" : "e:"}${name.toLowerCase()}`;
  }
  function ensurePerson(name: string, isPlayer: boolean): SettlementPersonView {
    const key = personKey(name, isPlayer);
    let p = peopleMap.get(key);
    if (!p) {
      p = { name, isPlayer, isPayer: false, owedToAmount: 0, owedAmount: 0, lines: [], ratingGamesPlayed: null, canRerank: false };
      peopleMap.set(key, p);
    }
    return p;
  }

  // Only lineup players owe; a bench player's row is never surfaced. Falls back
  // to the persisted rows when no lineup can be resolved (e.g. teams never drawn).
  const lineups = await resolveGameLineups(prisma, event, games.map((g) => ({ id: g.id, dateTime: g.dateTime })));

  for (const game of games) {
    const lineup = lineups.get(game.id);
    const activeRows = effectivePaymentRows(
      game,
      lineup ? game.payments.filter((r) => lineup.has(r.eventPlayer.name)) : game.payments,
    );
    if (activeRows.length === 0) continue; // no tracked payments → nothing to settle

    const payerName = effectivePayerName(game);
    const payerIsPlayer = !!payerName && !!game.payerEventPlayer;
    // A stood-down payer holds no claim on the roll; the retained id is history
    // (ADR 0055), so the share they fronted is owed again, not settled.
    const payerEventPlayerId = game.payerStoodDownAt ? null : (game.payerEventPlayer?.id ?? null);

    // The payer holds the money, so they see who still owes and settle each
    // share — the same view a manager has of this one game.
    const viewerIsPayer = payerEventPlayerId !== null && payerEventPlayerId === viewerEventPlayerId;
    const seesAllRows = isManager || viewerIsPayer;

    const debtors = activeRows.filter((r) => r.status === "pending" || r.status === "sent");
    const unsettled = debtors.length > 0;
    if (!unsettled) continue; // auto-settled — drops off the page

    const totalDebt = debtors.reduce((s, r) => s + r.amount, 0);
    const debtorNames = debtors.map((r) => r.eventPlayer.name);

    gameViews.push({
      gameId: game.id,
      dateTime: game.dateTime.toISOString(),
      mode: (game.paymentMode as PaymentMode | null) ?? "tracked",
      payerName,
      payerIsPlayer,
      viewerIsPayer,
      total: isManager || !isUnidentified ? totalDebt : 0,
      paidCount: summarizePayments(activeRows).paidCount,
      debtorCount: isManager || !isUnidentified ? debtors.length : 0,
      debtorNames: seesAllRows ? debtorNames : [],
      // Privacy: a viewer who is neither a manager nor this game's payer never
      // sees other debtors' names/amounts — only their own row (receivers/payers
      // stay public via `payerName`).
      rows: activeRows
        .filter((r) => seesAllRows || r.eventPlayerId === viewerEventPlayerId)
        .map((r) => ({
          eventPlayerId: r.eventPlayerId,
          name: r.eventPlayer.name,
          amount: r.amount,
          status: r.status,
          isPayer: payerEventPlayerId === r.eventPlayerId,
        })),
    });

    // Payer is owed the sum of unpaid shares.
    if (payerName) {
      const payer = ensurePerson(payerName, payerIsPlayer);
      payer.isPayer = true;
      payer.owedToAmount += totalDebt;
      payer.lines.push({ gameId: game.id, dateTime: game.dateTime.toISOString(), amount: totalDebt, status: "owed", role: "payer" });
    }

    // Debtors owe their shares.
    for (const r of debtors) {
      const debtor = ensurePerson(r.eventPlayer.name, true);
      debtor.owedAmount += r.amount;
      debtor.lines.push({ gameId: game.id, dateTime: game.dateTime.toISOString(), amount: r.amount, status: r.status, role: "debtor" });
    }
  }

  // Trim to role: players keep receivers + their own debtor lines only.
  let people: SettlementPersonView[];
  if (isManager) {
    people = [...peopleMap.values()];
  } else {
    const key = viewerEventPlayerName ? personKey(viewerEventPlayerName, true) : null;
    people = [...peopleMap.values()].filter((p) => p.isPayer || key === personKey(p.name, p.isPlayer));
    // Other people's debtor lines are private — show only their public "receiver"
    // (payer) side. The viewer's own person keeps ALL lines (they may be both a
    // payer in one game and a debtor in another).
    people = people.map((p) => {
      if (p.isPayer && key !== personKey(p.name, p.isPlayer)) {
        p.lines = p.lines.filter((l) => l.role === "payer");
      }
      // An unidentified reader reads nobody's debt, on either side — not what
      // anyone owes (`owedAmount`) and not what anyone is owed (`owedToAmount`,
      // which is how the payer side spells "these people still owe Ana").
      if (isUnidentified) {
        p.owedAmount = 0;
        p.owedToAmount = 0;
        p.lines = p.lines.map((l) => ({ ...l, amount: 0 }));
      }
      return p;
    });
  }

  // Rating re-evaluation gate (manager-only, like GET ratings): a person with
  // no rating row reads as 0 games, matching the reset endpoint's own count.
  // The viewer's own row never offers it — the deck cannot serve a voter their
  // own comparison. Non-managers keep null/false: no leak, no trigger.
  if (isManager && event.eloEnabled) {
    const ratings = await prisma.playerRating.findMany({
      where: { eventId },
      select: { name: true, gamesPlayed: true },
    });
    const ratingGamesByName = new Map(ratings.map((r) => [r.name.toLowerCase(), r.gamesPlayed]));
    const viewerKey = viewerEventPlayerName ? personKey(viewerEventPlayerName, true) : null;
    for (const p of people) {
      if (!p.isPlayer) continue;
      const games = ratingGamesByName.get(p.name.toLowerCase()) ?? 0;
      p.ratingGamesPlayed = games;
      p.canRerank = games <= RE_RERANK_MAX_GAMES && personKey(p.name, p.isPlayer) !== viewerKey;
    }
  }

  // Active participant count of the current game — drives the per-share display.
  const activePlayerCount = event.currentGameId
    ? (await getRosterCapacity(event.id, event.maxPlayers, event.currentGameId)).totalCount
    : 0;

  return {
    games: gameViews,
    people: people.sort((a, b) => b.owedToAmount - a.owedToAmount),
    currentGameId: event.currentGameId,
    viewerRole: viewer.role,
    viewerEventPlayerId,
    activePlayerCount,
    maxPlayers: event.maxPlayers,
    currency,
    totals: {
      unsettledGames: gameViews.length,
      totalOwed: isUnidentified ? 0 : people.reduce((s, p) => s + p.owedAmount, 0),
      totalOwedTo: isUnidentified ? 0 : people.reduce((s, p) => s + p.owedToAmount, 0),
    },
  };
}

// ─── Current-game settlement (event page pills) ─────────────────────────────

export interface CurrentGameSettlement {
  gameId: string;
  mode: PaymentMode;
  payerName: string | null;
  payerIsPlayer: boolean;
  hasCost: boolean;
  rows: SettlementRow[];
}

/**
 * Build settlement rows for a game from its ACTIVE PARTICIPANTS, using synced
 * GamePayment rows when present. Derived from participants so the payer picker
 * always lists everyone on the roster — even before payment rows are synced
 * (e.g. a cost set after players joined, or an untracked game switching back).
 */
export function buildSettlementRows(
  game: { payerEventPlayerId: string | null; payments: Array<{ eventPlayerId: string; amount: number; status: string }> },
  participants: Array<{ eventPlayer: { id: string; name: string } }>,
  total: number,
  maxPlayers: number,
): SettlementRow[] {
  const share = shareFor(total, participants.length, maxPlayers);
  const paymentByPlayer = new Map(game.payments.map((p) => [p.eventPlayerId, p]));
  return participants.map((gp) => {
    const row = paymentByPlayer.get(gp.eventPlayer.id);
    const isPayer = game.payerEventPlayerId === gp.eventPlayer.id;
    return {
      eventPlayerId: gp.eventPlayer.id,
      name: gp.eventPlayer.name,
      amount: row?.amount ?? share,
      // A player-payer's computed row reads as auto-settled even before rows sync.
      status: row?.status ?? (isPayer ? "paid" : "pending"),
      isPayer,
    };
  });
}

/**
 * ADR 0055: a stood-down payer has fronted nothing, so the share auto-settled
 * because they held the role is not money in — it reverts to pending. A share
 * settled by hand keeps its money. Every reader of GamePayment rows passes them
 * through here, so no surface reports the withdrawn payer's share as paid.
 */
export function effectivePaymentRows<T extends { status: string; method?: string | null }>(
  game: { payerStoodDownAt?: Date | null },
  payments: readonly T[],
): T[] {
  if (!game.payerStoodDownAt) return [...payments];
  return payments.map((payment) =>
    payment.method === "payer" ? { ...payment, status: "pending", method: null } : payment,
  );
}

/** The Game fields the settlement projection reads. */
export interface GameSettlementSource {
  id: string;
  paymentMode: string | null;
  payerEventPlayerId: string | null;
  payerStoodDownAt?: Date | null;
  payerEventPlayer?: { name: string } | null;
  payerExternalName?: string | null;
  payments: Array<{
    eventPlayerId: string;
    amount: number;
    status: string;
    /** "payer" marks the share auto-settled because this player fronts the cost. */
    method?: string | null;
  }>;
}

/**
 * The one settlement projection every money surface reads (ADR 0055): who is
 * collecting, whether the role is Vacant, whether the game has a cost, and each
 * player's share. Callers resolve the charged participants and the effective
 * cost; they never re-derive the payer or the rows.
 */
export function projectGameSettlement(
  game: GameSettlementSource,
  participants: Array<{ eventPlayer: { id: string; name: string } }>,
  total: number,
  maxPlayers: number,
): CurrentGameSettlement {
  const payerName = effectivePayerName(game);
  return {
    gameId: game.id,
    mode: (game.paymentMode as PaymentMode | null) ?? "tracked",
    payerName,
    payerIsPlayer: !!payerName && !!game.payerEventPlayer,
    hasCost: total > 0,
    rows: buildSettlementRows(
      {
        // A stand-down vacates the role: the retained id is history (and an
        // invitation back), not a claim on a share, so no row is the payer.
        payerEventPlayerId: payerName ? game.payerEventPlayerId : null,
        payments: effectivePaymentRows(game, game.payments),
      },
      participants,
      total,
      maxPlayers,
    ),
  };
}

/**
 * The legacy-shaped payments list for a tracked game, derived from the
 * projected settlement rows so /history and /history/{id} answer alike.
 */
export function settlementPaymentsSnapshot(settlement: CurrentGameSettlement | null): string | null {
  if (!settlement || settlement.mode !== "tracked" || settlement.rows.length === 0) return null;
  return JSON.stringify(
    settlement.rows.map((r) => ({ playerName: r.name, amount: r.amount, status: r.status })),
  );
}

/** Payment config + rows for any single game (current, played, or untracked). */
export async function getGameSettlement(eventId: string, gameId: string): Promise<CurrentGameSettlement | null> {
  const game = await prisma.game.findUnique({
    where: { id: gameId },
    include: {
      payments: {
        where: { archivedAt: null },
        include: { eventPlayer: { select: { name: true } } },
        orderBy: { playerName: "asc" },
      },
      payerEventPlayer: { select: { id: true, name: true } },
    },
  });
  if (!game) return null;

  const { total, maxPlayers } = await effectiveGameCost(game.id, eventId);
  const participants = await prisma.gameParticipant.findMany({
    where: activeParticipantsWhere(game.id),
    include: { eventPlayer: { select: { id: true, name: true } } },
    orderBy: { order: "asc" },
  });

  // Only players who played owe; same rule as the roll.
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, currentGameId: true },
  });
  const lineup = event
    ? (await resolveGameLineups(prisma, event, [{ id: game.id, dateTime: game.dateTime }])).get(game.id)
    : undefined;
  const charged = chargedParticipants(participants, lineup, maxPlayers);

  return projectGameSettlement(game, charged, total, maxPlayers);
}

/**
 * The event's current game payment state — all rows (paid/sent/pending), mode,
 * and payer. Used by the event-page payment section to render pills and the
 * "who paid this game?" config. Null when the event has no current game.
 */
export async function getCurrentGameSettlement(eventId: string): Promise<CurrentGameSettlement | null> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { currentGameId: true },
  });
  if (!event?.currentGameId) return null;
  return getGameSettlement(eventId, event.currentGameId);
}

// ─── Wrap-up game payments (post-game banner) ───────────────────────────────

export interface WrapUpGameSettlement {
  gameId: string;
  mode: PaymentMode;
  payerName: string | null;
  payerIsPlayer: boolean;
  rows: SettlementRow[];
}

/**
 * The game the post-game banner settles: the event's current game when it has
 * ended (not yet reset), otherwise the most recent played game. Returns its
 * GamePayment rows + config, or null when there is nothing to settle (no game,
 * untracked, or no payment rows). Used by post-game-status so the banner pills
 * reflect the durable per-game model.
 */
export async function getWrapUpGameSettlement(eventId: string): Promise<WrapUpGameSettlement | null> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, currentGameId: true, dateTime: true },
  });
  if (!event) return null;

  const endedNow = event.currentGameId
    ? await prisma.game.findFirst({
        where: { id: event.currentGameId, status: "played" },
        include: { payments: { include: { eventPlayer: { select: { name: true } } } }, payerEventPlayer: { select: { id: true, name: true } } },
      })
    : null;

  const game = endedNow ?? (await prisma.game.findFirst({
    where: { eventId, status: "played" },
    orderBy: { dateTime: "desc" },
    include: { payments: { include: { eventPlayer: { select: { name: true } } } }, payerEventPlayer: { select: { id: true, name: true } } },
  }));

  if (!game) return null;
  const mode = (game.paymentMode as PaymentMode | null) ?? "tracked";

  // Untracked ("each one pays their own share"): everyone is settled by
  // definition — the banner must show payments as done instead of asking to
  // settle each player. Only reported when the game has a cost; otherwise
  // there is nothing to settle and the old null behaviour applies.
  if (mode === "untracked") {
    const { total } = await effectiveGameCost(game.id, eventId);
    if (total <= 0) return null;
    return { gameId: game.id, mode, payerName: null, payerIsPlayer: false, rows: [] };
  }

  const payerId = game.payerEventPlayerId;
  // Only lineup players owe — a bench player's row (if any) is never shown.
  const lineup = (await resolveGameLineups(prisma, event, [{ id: game.id, dateTime: game.dateTime }])).get(game.id);
  const activeRows = effectivePaymentRows(
    game,
    game.payments.filter((p) => !p.archivedAt && (!lineup || lineup.has(p.eventPlayer.name))),
  );
  if (activeRows.length === 0) return null;

  const wrapPayerName = effectivePayerName(game);
  return {
    gameId: game.id,
    mode,
    payerName: wrapPayerName,
    payerIsPlayer: !!wrapPayerName && !!game.payerEventPlayer,
    rows: activeRows.map((p) => ({
      eventPlayerId: p.eventPlayerId,
      name: p.eventPlayer.name,
      amount: p.amount,
      status: p.status,
      isPayer: !!wrapPayerName && payerId === p.eventPlayerId,
    })),
  };
}
