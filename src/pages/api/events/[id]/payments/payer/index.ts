import type { APIRoute } from "astro";
import { prisma } from "~/lib/db.server";
import { authenticateRequest } from "~/lib/authenticate.server";
import { getSession } from "~/lib/auth.helpers.server";

import { canReadEventFinances } from "~/lib/eventReadAccess.server";

import { activeParticipantsWhere } from "~/lib/activeParticipants.server";
import { authorizeEventMutation } from "~/lib/eventAuthz.server";
import { resolvePaymentDetails } from "~/lib/paymentDetailsResolve.server";
import { payerPaymentDetailsPath } from "~/lib/paymentDetailsLink";

const NO_GAME = {
  gameId: null,
  mode: "tracked",
  hasCost: false,
  payerName: null,
  isPayer: false,
  isRosterPlayer: false,
  payerHasDetails: false,
  vacant: false,
};

/**
 * GET /api/events/[id]/payments/payer
 *
 * Who is collecting for the current Game, and what the viewer may do about it
 * (ADR 0055). Deliberately small: the payments screen does not need the whole
 * settlement roll to render one name and two buttons.
 *
 * Whoever may mutate the Event (Owner, Admin, or the link holder of an ownerless
 * unlisted Event, the same set `PATCH /payments/config` accepts) also gets `canManage` and the roster `candidates`, so they
 * can put someone else in the role (a player who cannot claim it themselves, or
 * a Vacant role nobody has picked up). Players never see the roster here.
 */
export const GET: APIRoute = async ({ params, request }) => {
  const eventId = params.id ?? "";
  const authCtx = await authenticateRequest(request);
  const userId = authCtx?.userId ?? (await getSession(request))?.user?.id ?? null;
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, currentGameId: true, ownerId: true, isPublic: true, accessPassword: true },
  });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  // The seam resolves the password gate (owner/invitee/admin/cookie) and the
  // unlocked read gate (owner/admin/participant or ownerless-unlisted link) for
  // every auth method, so this route no longer re-implements either.
  if (!(await canReadEventFinances(request, event, userId))) {
    return Response.json({ locked: true, error: "This event is locked." }, { status: 403 });
  }
  const manager = (await authorizeEventMutation(request, event)).allowed;
  const noGame = { ...NO_GAME, canManage: manager, candidates: [] };
  if (!event.currentGameId) {
    return Response.json(noGame);
  }

  const [game, cost, me, roster] = await Promise.all([
    prisma.game.findUnique({
      where: { id: event.currentGameId },
      select: {
        id: true,
        paymentMode: true,
        payerStoodDownAt: true,
        payerExternalName: true,
        payerEventPlayer: { select: { name: true, userId: true } },
      },
    }),
    prisma.eventCost.findUnique({ where: { eventId }, select: { totalAmount: true } }),
    prisma.gameParticipant.findFirst({
      where: { ...activeParticipantsWhere(event.currentGameId), eventPlayer: { eventId, userId } },
      select: { id: true },
    }),
    manager
      ? prisma.gameParticipant.findMany({
          where: activeParticipantsWhere(event.currentGameId),
          select: { eventPlayer: { select: { id: true, name: true } } },
          orderBy: { order: "asc" },
        })
      : Promise.resolve([]),
  ]);

  if (!game) {
    return Response.json(noGame);
  }

  const vacant = Boolean(game.payerStoodDownAt);
  const payerName = game.payerEventPlayer?.name ?? game.payerExternalName ?? null;
  const canClaim = Boolean(me);
  const isPayer = !vacant && Boolean(payerName) && game.payerEventPlayer?.userId === userId;
  let payerDetailsUrl: string | null = null;
  if (isPayer && userId) {
    const profile = await prisma.user.findUnique({
      where: { id: userId },
      select: { paymentDetails: true, sharePaymentDetails: true },
    });
    if (!profile?.sharePaymentDetails || !profile.paymentDetails) {
      payerDetailsUrl = payerPaymentDetailsPath(userId);
    }
  }

  // Only whether there is somewhere to pay, never what it is: the reminder is as useful as the link it carries, and
  // the page can say so honestly without handing the details to everyone who can read the roster.
  const payerHasDetails =
    !vacant && Boolean(payerName) && (await resolvePaymentDetails(eventId, game.id)).methods.length > 0;

  return Response.json({
    gameId: game.id,
    mode: game.paymentMode === "untracked" ? "untracked" : "tracked",
    hasCost: (cost?.totalAmount ?? 0) > 0,
    payerName,
    isPayer,
    isRosterPlayer: canClaim,
    canClaim,
    payerDetailsUrl,
    payerHasDetails,
    vacant,
    canManage: manager,
    candidates: roster.map((p) => ({ eventPlayerId: p.eventPlayer.id, name: p.eventPlayer.name })),
  });
};
