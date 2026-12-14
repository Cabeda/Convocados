import type { Player } from "@prisma/client";
import { prisma } from "./db.server";
import { checkAccess } from "./eventAccess";
import { movePlayerLedger, systemUserId } from "./payerIdentity.server";
import { enqueuePushSetupHintSafe } from "./pushSetupHint";
import { backfillUnifiedModel } from "./backfillUnified.server";

export interface ClaimPlayerInput {
  playerId: string;
  userId: string;
  userName: string;
  /** The incoming request; its `ev_access` cookie is the locked-Event capability. */
  request?: Request;
  /** The PlayerInvite token from an invite landing page. */
  inviteToken?: string | null;
}

export interface ClaimPlayerResult {
  ok: true;
  claimedPlayerId: string;
}

interface ClaimableEvent {
  id: string;
  ownerId: string | null;
  accessPassword: string | null;
}

/**
 * A claim writes a person's identity, so the link alone is not enough on a
 * locked Event: the caller must own/admin it, hold the password, or present the
 * PlayerInvite token for this exact player. An unlocked Event keeps the
 * self-service claim (the share link is its capability).
 *
 * Returns whether the per-player invite token is what authorized the claim.
 * That token proves this is the person behind the row, so — like an unlocked
 * Event's link — it may inherit the row's own settled history.
 */
async function authorizeClaim(
  event: ClaimableEvent,
  oldName: string,
  input: ClaimPlayerInput,
): Promise<{ viaInvite: boolean }> {
  if (event.ownerId === input.userId) return { viaInvite: false };
  if (!event.accessPassword) return { viaInvite: false };

  const isAdmin = await prisma.eventAdmin.count({
    where: { eventId: event.id, userId: input.userId },
  });
  const access = checkAccess({
    eventOwnerId: event.ownerId,
    accessPassword: event.accessPassword,
    requestUserId: input.userId,
    cookieHeader: input.request?.headers.get("cookie") ?? null,
    eventId: event.id,
    isInvited: isAdmin > 0,
  });
  if (access.granted) return { viaInvite: false };

  if (input.inviteToken) {
    const invite = await prisma.playerInvite.findUnique({
      where: { token: input.inviteToken },
      select: {
        status: true,
        eventPlayer: { select: { eventId: true, name: true, userId: true } },
        game: { select: { dateTime: true } },
      },
    });
    const usable = !!invite && (invite.status === "pending" || invite.status === "accepted");
    const matchesTarget =
      usable &&
      invite.eventPlayer.eventId === event.id &&
      invite.eventPlayer.name === oldName &&
      invite.eventPlayer.userId === null;
    const live = !!invite && (invite.status === "accepted" || !invite.game || invite.game.dateTime > new Date());
    if (matchesTarget && live) return { viaInvite: true };
  }

  throw new Error("Event access required.");
}

/**
 * Player names in a frozen teams snapshot, leniently: any team count, empty
 * teams tolerated, string or `{name}` players. Deliberately NOT the strict
 * two-team parse used for serving — this extraction feeds a fail-closed
 * security guard, where an unparseable-by-strict-rules shape must still
 * count as evidence.
 */
function snapshotNames(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    const names: string[] = [];
    for (const team of parsed as Array<{ players?: unknown }>) {
      if (!Array.isArray(team?.players)) continue;
      for (const p of team.players as unknown[]) {
        if (typeof p === "string" && p) names.push(p);
        else if (p && typeof p === "object" && typeof (p as { name?: unknown }).name === "string") {
          names.push((p as { name: string }).name);
        }
      }
    }
    return names;
  } catch {
    return [];
  }
}

/**
 * Whether this anonymous identity already owns settled results. A scoreless
 * occurrence is not history; reads the durable roll, not snapshots.
 */
async function hasSettledGames(eventId: string, name: string): Promise<boolean> {
  const rating = await prisma.playerRating.findUnique({
    where: { eventId_name: { eventId, name } },
    select: { gamesPlayed: true },
  });
  if (rating && rating.gamesPlayed > 0) return true;

  // Settled history means actually drawn into a scored game, judged row by
  // row — the same drawn rule the roster reads apply:
  // - a team assignment proves drawn, even when the row was archived after
  //   playing (removed mid-game; a friendly game leaves no rating above);
  // - a pending row is an invite ghost that never joined the roster or draw;
  // - a teamless archived row was removed before ever playing;
  // - a teamless active row is bench when its teammates were drawn, and only
  //   counts when no teammate was drawn (a never-drawn roll settled as-is).
  const rows = await prisma.gameParticipant.findMany({
    where: {
      eventPlayer: { eventId, name },
      game: {
        eventId,
        OR: [{ scoreOne: { not: null } }, { scoreTwo: { not: null } }, { eloProcessed: true }],
      },
    },
    select: { gameId: true, team: true, archivedAt: true, status: true },
  });
  for (const row of rows) {
    if (row.status === "pending") continue;
    if (row.team?.trim()) return true;
    if (row.archivedAt) continue;
    const teammates = await prisma.gameParticipant.findMany({
      where: { gameId: row.gameId, archivedAt: null, status: { not: "pending" }, team: { not: null } },
      select: { team: true },
    });
    if (!teammates.some((teammate) => teammate.team?.trim())) return true;
  }

  // Snapshot-only settled occurrence: the frozen lineup names this identity
  // as drawn, but the expand never seeds a row onto a pre-existing Game, so
  // the durable-row checks above see nothing. The snapshot is blocking
  // evidence only here (never served as a roster): a password-only claim
  // must not adopt it. Fail-safe: a same-name identity re-created after a
  // purge waits for the invite-token or unlocked claim path.
  // Extraction is lenient (any team count, empty teams tolerated, string or
  // object players) and the query restores the pre-change eloProcessed
  // condition: a strict two-team parse returning null must fail CLOSED
  // here, never open — this guard is the only thing between event-password
  // access and adopting a settled identity.
  const histories = await prisma.gameHistory.findMany({
    where: { eventId, OR: [{ scoreOne: { not: null } }, { scoreTwo: { not: null } }, { eloProcessed: true }] },
    select: { teamsSnapshot: true, dateTime: true },
  });
  for (const h of histories) {
    if (!snapshotNames(h.teamsSnapshot).includes(name)) continue;
    const game = await prisma.game.findFirst({
      where: { eventId, dateTime: h.dateTime },
      select: { id: true },
    });
    if (game) {
      const durableRow = await prisma.gameParticipant.findFirst({
        where: { gameId: game.id, eventPlayer: { eventId, name } },
        select: { id: true },
      });
      if (durableRow) continue; // already judged by the durable-row rules above
    }
    return true;
  }
  return false;
}

export async function claimPlayer(
  eventId: string,
  input: ClaimPlayerInput,
): Promise<ClaimPlayerResult> {
  const { playerId, userId, userName } = input;

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    include: { players: { orderBy: { order: "asc" } } },
  });
  if (!event) throw new Error("Event not found");

  let target = event.players.find((p: Player) => p.id === playerId);
  if (!target) {
    const ep = await prisma.eventPlayer.findFirst({ where: { id: playerId, eventId } });
    if (ep) {
      target = event.players.find((p: Player) => p.name === ep.name && !p.archivedAt)
        ?? event.players.find((p: Player) => p.name === ep.name);
    }
  }

  let guestEp: { id: string; userId: string | null; name: string } | null = null;
  if (!target) {
    const ep = await prisma.eventPlayer.findFirst({ where: { id: playerId, eventId } });
    if (ep && !ep.userId) {
      guestEp = { id: ep.id, userId: ep.userId, name: ep.name };
    }
  }
  if (!target && !guestEp) throw new Error("Player not found.");

  if (target?.userId) {
    throw new Error("This player is already linked to an account.");
  }

  const existing = event.players.find((p: Player) => p.userId === userId);
  if (existing) {
    throw new Error("You already have a linked player in this event.");
  }
  const existingEp = await prisma.eventPlayer.findFirst({
    where: { eventId, userId },
    select: { id: true },
  });
  if (existingEp) {
    throw new Error("You already have a linked player in this event.");
  }

  const oldName: string = target?.name ?? guestEp?.name ?? "";

  const { viaInvite } = await authorizeClaim(event, oldName, input);
  if (target?.archivedAt) throw new Error("This player is archived.");

  // The claim below only repoints durable rows (EventPlayer and its children),
  // so materialise the frozen lineups into that roll first. A pre-backfill
  // occurrence otherwise keeps reading the anonymous name out of its snapshot
  // here — in the settled-history guard — and in every later roster/ELO read.
  // Idempotent expand step.
  await backfillUnifiedModel({ eventId });

  // Event-level access on a locked Event (owner, admin, password) is not proof
  // of this specific identity, so it may not adopt settled history. The
  // per-player invite token and an unlocked Event's link both are that proof
  // (ADR 0026: claimed rows inherit their history).
  const selfService = !event.accessPassword || viaInvite;
  if (!selfService && (await hasSettledGames(eventId, oldName))) {
    throw new Error("This player has already played in this event and cannot be claimed.");
  }

  try {
    await prisma.$transaction(async (tx) => {
      if (target) {
        const claimed = await tx.player.updateMany({
          where: { id: target.id, eventId, userId: null },
          data: { userId, name: userName },
        });
        if (claimed.count === 0) throw new Error("CLAIM_RACE");
        // Bind the unified roster identity too. RSVP resolves by userId and
        // refuses to relink an unclaimed guest row by display name, so leaving
        // the EventPlayer anonymous would strand the account that just claimed.
        await tx.eventPlayer.updateMany({
          where: { eventId, name: oldName, userId: null },
          data: { userId, name: userName },
        });
      } else {
        const claimed = await tx.eventPlayer.updateMany({
          where: { id: playerId, eventId, userId: null },
          data: { userId, name: userName },
        });
        if (claimed.count === 0) throw new Error("CLAIM_RACE");
      }

      // Money follows the roster identity (ADR 0026): move the anonymous
      // player's ledger and rewrite its name-derived keys in the same
      // transaction, or the claimed account reads 0 and the next sync charges
      // the share again under the new id.
      await movePlayerLedger(tx, {
        eventId,
        fromUserId: systemUserId(eventId, oldName),
        toUserId: userId,
      });

      await tx.teamMember.updateMany({
        where: { name: oldName, team: { eventId } },
        data: { name: userName },
      });

      // Votes cast for/against the guest name before the claim must tally
      // under the claimed identity (merge already renames; claim is the one
      // identity path that stranded them, bonus included). Name-derived
      // voter ids (`name:<old>`) rewrite too — rows colliding with an
      // existing `name:<new>` vote on the same history are dropped first
      // so the unique (gameHistoryId, voterPlayerId) constraint holds.
      await tx.mvpVote.updateMany({
        where: { voterName: oldName, gameHistory: { eventId } },
        data: { voterName: userName },
      });
      await tx.mvpVote.updateMany({
        where: { votedForName: oldName, gameHistory: { eventId } },
        data: { votedForName: userName },
      });
      const collapsing = await tx.mvpVote.findMany({
        where: { voterPlayerId: `name:${oldName}`, gameHistory: { eventId } },
        select: { id: true, gameHistoryId: true },
      });
      for (const vote of collapsing) {
        const clash = await tx.mvpVote.findFirst({
          where: { gameHistoryId: vote.gameHistoryId, voterPlayerId: `name:${userName}` },
          select: { id: true },
        });
        if (clash) await tx.mvpVote.delete({ where: { id: vote.id } });
      }
      await tx.mvpVote.updateMany({
        where: { voterPlayerId: `name:${oldName}`, gameHistory: { eventId } },
        data: { voterPlayerId: `name:${userName}` },
      });
      await tx.mvpVote.updateMany({
        where: { votedForPlayerId: `name:${oldName}`, gameHistory: { eventId } },
        data: { votedForPlayerId: `name:${userName}` },
      });

      const anonRating = await tx.playerRating.findUnique({
        where: { eventId_name: { eventId, name: oldName } },
      });
      if (anonRating) {
        await tx.playerRating.update({
          where: { id: anonRating.id },
          data: { name: userName, userId },
        });
      }

      // Keep the denormalized payment name on the roster identity (ADR 0016).
      await tx.gamePayment.updateMany({
        where: { playerName: oldName, game: { eventId } },
        data: { playerName: userName },
      });

      // Adoption, not a snapshot rewrite: the stable EventPlayer id already owns
      // the claimed identity's durable rows (ADR 0026).
    });
  } catch (err: unknown) {
    if (err instanceof Error && err.message === "CLAIM_RACE") {
      throw new Error("This player was already claimed by someone else.", { cause: err });
    }
    throw err;
  }

  await prisma.eventFollow.upsert({
    where: { eventId_userId: { eventId, userId } },
    create: { eventId, userId },
    update: {},
  });
  enqueuePushSetupHintSafe(userId, eventId);

  return {
    ok: true,
    claimedPlayerId: target?.id ?? playerId,
  };
}
