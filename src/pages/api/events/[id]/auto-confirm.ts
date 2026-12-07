import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { authorizeEventMutation, eventMutationDenied } from "../../../../lib/eventAuthz.server";
import { rateLimitResponse } from "../../../../lib/apiRateLimit.server";

/** ADR 0018: N consecutive games attended to earn auto-confirm. */
const MIN_THRESHOLD = 2;
const MAX_THRESHOLD = 5;

/**
 * Auto-confirm attendance — the opt-in switch ADR 0018 specifies but that no
 * writer ever exposed, so `autoConfirm.server.ts` stayed inert for every event.
 *
 * PUT /api/events/[id]/auto-confirm — owner/admin only. The read path already
 * guards on `isRecurring`, so a one-off event cannot confirm anyone.
 */
export const PUT: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const event = await prisma.event.findUnique({
    where: { id: params.id },
    select: { id: true, ownerId: true, isPublic: true, accessPassword: true },
  });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const authz = await authorizeEventMutation(request, event);
  if (!authz.allowed) return eventMutationDenied(authz, "Only the event owner can do this.");

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const data: { autoConfirmEnabled?: boolean; autoConfirmThreshold?: number } = {};

  if ("autoConfirmEnabled" in body) {
    if (typeof body.autoConfirmEnabled !== "boolean") {
      return Response.json({ error: `"autoConfirmEnabled" must be boolean` }, { status: 400 });
    }
    data.autoConfirmEnabled = body.autoConfirmEnabled;
  }

  if ("autoConfirmThreshold" in body) {
    const threshold = body.autoConfirmThreshold;
    if (typeof threshold !== "number" || !Number.isInteger(threshold) || threshold < MIN_THRESHOLD || threshold > MAX_THRESHOLD) {
      return Response.json(
        { error: `"autoConfirmThreshold" must be an integer between ${MIN_THRESHOLD} and ${MAX_THRESHOLD}` },
        { status: 400 },
      );
    }
    data.autoConfirmThreshold = threshold;
  }

  if (Object.keys(data).length === 0) return Response.json({ error: "Nothing to update." }, { status: 400 });

  const updated = await prisma.event.update({
    where: { id: event.id },
    data,
    select: { autoConfirmEnabled: true, autoConfirmThreshold: true },
  });
  return Response.json(updated);
};
