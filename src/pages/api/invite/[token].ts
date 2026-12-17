import type { APIRoute } from "astro";
import { prisma } from "~/lib/db.server";
import { getSession } from "~/lib/auth.helpers.server";
import { rateLimitResponse } from "~/lib/apiRateLimit.server";
import { expirePendingInvites, acceptPlayerInvite, declinePlayerInvite } from "~/lib/invite.server";
import { finishRosterAdd } from "~/lib/teamFormation.server";
import { activeParticipantsWhere } from "~/lib/activeParticipants.server";
import { splitRoster } from "~/lib/rosterCapacity";
import { isBannedFromEvent } from "~/lib/eventAuthz.server";

/**
 * ADR 0025 — invite-by-link.
 *
 * GET  /api/invite/[token] — public invite lookup (lazy-expires pending invites)
 * POST /api/invite/[token] — { action: "accept" | "decline" } (auth required)
 */
export const GET: APIRoute = async ({ params, request }) => {
  const token = params.token ?? "";
  const invite = await prisma.playerInvite.findUnique({
    where: { token },
    include: {
      invitedBy: { select: { name: true } },
      game: { select: { dateTime: true } },
      eventPlayer: {
        select: {
          name: true,
          userId: true,
          event: {
            select: { id: true, title: true, location: true, dateTime: true, timezone: true, maxPlayers: true, sport: true, durationMinutes: true, isRecurring: true, recurrenceRule: true },
          },
        },
      },
    },
  });

  if (!invite) return Response.json({ valid: false, status: "not_found" });

  await expirePendingInvites(invite.gameId);
  const fresh = await prisma.playerInvite.findUnique({ where: { token }, include: { eventPlayer: { select: { userId: true } } } });

  const session = await getSession(request);
  const isInvitee = !!session?.user && session.user.id === invite.eventPlayer.userId;
  // Guest link: anonymous shell — claimable while pending; after acceptance the
  // unclaimed row id powers the "this is me" bind CTA (capability stays with
  // the token holder, which is who we issued it to).
  const unclaimedShell = !!fresh && !fresh.eventPlayer.userId;
  const claimable = !!fresh && fresh.status === "pending" && unclaimedShell;

  let viewerName: string | null = null;
  if (session?.user) {
    viewerName = (await prisma.user.findUnique({ where: { id: session.user.id }, select: { name: true } }))?.name ?? null;
  }

  // Social proof for the "X invited you" landing: who is already in, and how
  // many spots remain. `active` is the Game's Roster already filtered (ADR 0025
  // invite ghosts out), so remaining capacity is splitRoster's answer over it.
  const active = await prisma.gameParticipant.findMany({
    where: activeParticipantsWhere(invite.gameId),
    include: { eventPlayer: { select: { name: true } } },
    orderBy: { order: "asc" },
  });
  const guests = active.map((p) => p.eventPlayer.name);
  const maxPlayers = invite.eventPlayer.event.maxPlayers;
  const { spotsLeft } = splitRoster(guests, maxPlayers);

  return Response.json({
    valid: true,
    status: fresh?.status ?? invite.status,
    token,
    isInvitee,
    claimable,
    claimPlayerId: unclaimedShell ? invite.eventPlayerId : null,
    viewerName,
    authenticated: !!session?.user,
    inviteeName: invite.eventPlayer.name,
    invitedByName: invite.invitedBy.name,
    gameId: invite.gameId,
    spotsLeft,
    guests,
    game: {
      id: invite.eventPlayer.event.id,
      title: invite.eventPlayer.event.title,
      location: invite.eventPlayer.event.location,
      // The invite points at one Game; the same row the handler expires on.
      dateTime: invite.game.dateTime,
      timezone: invite.eventPlayer.event.timezone,
      maxPlayers,
      sport: invite.eventPlayer.event.sport,
      durationMinutes: invite.eventPlayer.event.durationMinutes,
      isRecurring: invite.eventPlayer.event.isRecurring,
      recurrenceRule: invite.eventPlayer.event.recurrenceRule,
    },
  });
};

export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const token = params.token ?? "";
  const session = await getSession(request);

  let body: { action?: unknown; asGuest?: unknown };
  try { body = await request.json(); } catch { return Response.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (body.action !== "accept" && body.action !== "decline") {
    return Response.json({ error: "action must be 'accept' or 'decline'." }, { status: 400 });
  }
  const asGuest = body.asGuest === true;

  const invite = await prisma.playerInvite.findUnique({
    where: { token },
    include: { eventPlayer: { select: { userId: true, name: true, eventId: true } } },
  });
  if (!invite) return Response.json({ error: "Invite not found." }, { status: 404 });

  // ADR 0026 caller classes:
  //  - anonymous shell (guest link): the token IS the authority — anyone may
  //    accept/decline; a logged-in viewer picks claim vs join-as-guest.
  //  - claimed shell: only the owning account, authenticated.
  if (invite.eventPlayer.userId !== null) {
    if (!session?.user) return Response.json({ error: "Authentication required." }, { status: 401 });
    if (invite.eventPlayer.userId !== session.user.id) {
      return Response.json({ error: "This invite is not for your account." }, { status: 403 });
    }
  }
  // A banned account cannot accept its way back onto this roster. Declining
  // stays allowed; an anonymous guest accept carries no account to match.
  if (
    body.action === "accept" &&
    session?.user &&
    (await isBannedFromEvent(invite.eventPlayer.eventId, session.user.id))
  ) {
    return Response.json({ error: "This account is banned from this event.", code: "EVENT_BANNED" }, { status: 403 });
  }
  const actingUserId = asGuest || !session?.user ? null : session.user.id;

  const game = await prisma.game.findUnique({
    where: { id: invite.gameId },
    select: { eventId: true, dateTime: true, status: true, event: { select: { currentGameId: true } } },
  });
  if (!game) return Response.json({ error: "Game not found." }, { status: 404 });

  // Expire + clean the pending roster ghost the invite planted (same
  // transactional shape as expirePendingInvites — see invite.server.ts).
  const refuse = async (error: string, status: number) => {
    await prisma.$transaction([
      prisma.playerInvite.update({ where: { id: invite.id }, data: { status: "expired" } }),
      prisma.gameParticipant.deleteMany({
        where: { gameId: invite.gameId, eventPlayerId: invite.eventPlayerId, status: "pending" },
      }),
      prisma.rsvp.deleteMany({ where: { gameId: invite.gameId, eventPlayerId: invite.eventPlayerId } }),
    ]);
    return Response.json({ error }, { status });
  };

  // Cancelling the Game freezes that occurrence's roster, and a recurring
  // Event has already advanced currentGameId — so the invite can never join.
  if (game.status === "cancelled") return refuse("This game has been cancelled.", 409);
  if (invite.gameId !== game.event.currentGameId) {
    return refuse("This invite is no longer for the current game.", 410);
  }
  if (game.dateTime <= new Date()) {
    return refuse("This invite has expired.", 410);
  }

  try {
    if (body.action === "accept") {
      const event = await prisma.event.findUnique({ where: { id: invite.eventPlayer.eventId }, select: { maxPlayers: true } });
      const result = await acceptPlayerInvite({
        token,
        userId: actingUserId,
        eventId: invite.eventPlayer.eventId,
        gameId: invite.gameId,
        maxPlayers: event?.maxPlayers ?? 0,
        asGuest,
      });

      // Team sync seam (placement keyed on the canonical roster name) +
      // per-game payments in sync with the new participant.
      await finishRosterAdd(invite.eventPlayer.eventId, invite.eventPlayer.name, event?.maxPlayers ?? 0, invite.gameId);

      return Response.json({ ok: true, action: "accepted", bench: result.bench });
    }

    const result = await declinePlayerInvite({ token, userId: actingUserId, gameId: invite.gameId });
    return Response.json({ ok: true, action: "declined", status: result.status });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to process invite.";
    const status = /expired/i.test(message) ? 410 : /no longer pending/i.test(message) ? 409 : 400;
    return Response.json({ error: message }, { status });
  }
};