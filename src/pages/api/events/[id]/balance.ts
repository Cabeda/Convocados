import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { getSession, checkOwnership } from "../../../../lib/auth.helpers.server";
import { authenticateRequest } from "../../../../lib/authenticate.server";
import { canReadEventFinances } from "../../../../lib/eventReadAccess.server";
import { getOutstandingBalance, getGateBalance, getEventBalanceSummary } from "../../../../lib/balance.server";

/**
 * GET /api/events/[id]/balance
 * Returns the caller's own balance + aggregate summary.
 * Owner/Admin also get the full per-player breakdown.
 * Names are visible to regular players only if showDebtorNames is enabled.
 */
export const GET: APIRoute = async ({ params, request }) => {
  const eventId = params.id ?? "";
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      ownerId: true,
      isPublic: true,
      accessPassword: true,
      showDebtorNames: true,
      paymentEnforcementLevel: true,
      paymentGateThreshold: true,
    },
  });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const authCtx = await authenticateRequest(request);
  const session = await getSession(request);
  const userId = authCtx?.userId ?? session?.user?.id ?? null;

  // The finance seam is the one answer to who may read an Event's money
  // (owner/admin, participant, or ownerless-unlisted link access). /balance
  // used to re-implement only the password branch, so an anonymous link
  // holder on an unlocked owned Event read every debtor's name and amount
  // once showDebtorNames was on.
  const canReadFinances = await canReadEventFinances(request, event, userId);

  // A password-locked Event keeps the 403 it answers today.
  if (event.accessPassword && !canReadFinances) {
    return Response.json({ error: "Access denied." }, { status: 403 });
  }

  const { isOwner, isAdmin } = await checkOwnership(request, event.ownerId, session, eventId);
  const isPrivileged = isOwner || isAdmin;

  // Find the caller's player name in this event
  let callerBalance = null;
  let callerGateAmount: number | null = null;
  if (session?.user) {
    const player = await prisma.player.findFirst({
      where: { eventId, userId: session.user.id },
      select: { name: true },
    });
    if (player) {
      callerBalance = await getOutstandingBalance(eventId, player.name);
      // Same gate-balance input the join path feeds decidePaymentGate — lets
      // the client's Quick Join mirror share the server's decision exactly.
      callerGateAmount = await getGateBalance(eventId, player.name);
    }
  }

  const summary = await getEventBalanceSummary(eventId);

  // Per-player rows need the finance gate; a non-privileged caller also needs
  // the group to have opted into names. Everyone else gets at most their own
  // row. The aggregate social proof stays available to link holders (ADR 0034).
  let balances = summary.balances;
  if (!canReadFinances || (!isPrivileged && !event.showDebtorNames)) {
    balances = callerBalance && callerBalance.amount > 0 ? [callerBalance] : [];
  }

  return Response.json({
    enforcement: event.paymentEnforcementLevel,
    threshold: event.paymentGateThreshold,
    callerBalance,
    gateAmount: callerGateAmount,
    aggregate: { paidCount: summary.paidCount, totalCount: summary.totalCount },
    balances,
  });
};
