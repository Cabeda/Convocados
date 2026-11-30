import type { Player } from "@prisma/client";
import { prisma } from "./db.server";
import { checkAccess } from "./eventAccess";
import { movePlayerLedger, systemUserId } from "./payerIdentity.server";
import { enqueuePushSetupHintSafe } from "./pushSetupHint";

export interface ClaimPlayerInput {
  playerId: string;
  userId: string;
  userName: string;
  /**
   * The incoming request, when the caller has one. Its `ev_access` cookie is
   * the password capability for a locked Event; a direct/MCP caller omits it.
   */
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
 */
async function authorizeClaim(
  event: ClaimableEvent,
  oldName: string,
  input: ClaimPlayerInput,
): Promise<void> {
  if (event.ownerId === input.userId) return;
  if (!event.accessPassword) return;

  const [isAdmin, isEventInvited] = await Promise.all([
    prisma.eventAdmin.count({ where: { eventId: event.id, userId: input.userId } }),
    prisma.eventInvite.count({ where: { eventId: event.id, userId: input.userId } }),
  ]);
  const access = checkAccess({
    eventOwnerId: event.ownerId,
    accessPassword: event.accessPassword,
    requestUserId: input.userId,
    cookieHeader: input.request?.headers.get("cookie") ?? null,
    eventId: event.id,
    isInvited: isAdmin > 0 || isEventInvited > 0,
  });
  if (access.granted) return;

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
    if (matchesTarget && live) return;
  }

  throw new Error("Event access required.");
}

/**
 * Whether this anonymous identity already owns settled results. Renaming a
 * claimed player must never rewrite a played snapshot or move an ELO profile
 * that carries games, so such a row is refused rather than half-migrated.
 */
async function hasSettledGames(eventId: string, name: string): Promise<boolean> {
  const rating = await prisma.playerRating.findUnique({
    where: { eventId_name: { eventId, name } },
    select: { gamesPlayed: true },
  });
  if (rating && rating.gamesPlayed > 0) return true;

  const histories = await prisma.gameHistory.findMany({
    where: { eventId, teamsSnapshot: { contains: name } },
    select: { teamsSnapshot: true },
  });
  for (const history of histories) {
    if (!history.teamsSnapshot) continue;
    try {
      const teams = JSON.parse(history.teamsSnapshot) as {
        players?: { name?: string }[];
      }[];
      if (teams.some((team) => team.players?.some((p) => p.name === name))) return true;
    } catch {
      // malformed JSON — not a match
    }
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

  await authorizeClaim(event, oldName, input);
  if (target?.archivedAt) throw new Error("This player is archived.");
  if (await hasSettledGames(eventId, oldName)) {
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

      const anonRating = await tx.playerRating.findUnique({
        where: { eventId_name: { eventId, name: oldName } },
      });
      if (anonRating) {
        await tx.playerRating.update({
          where: { id: anonRating.id },
          data: { name: userName, userId },
        });
      }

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
