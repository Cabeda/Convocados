import type { APIRoute } from "astro";
import { prisma } from "../../../../../lib/db.server";
import { rateLimitResponse } from "../../../../../lib/apiRateLimit.server";
import { authorizeEventMutation, eventMutationDenied } from "../../../../../lib/eventAuthz.server";
import { resetCandidate } from "../../../../../lib/playerSeeding.server";

/**
 * POST — admin-only seed reset: `{ candidateName }`. Clears a pre-debut
 * player's ranking reads so the group ranks them again. Players with real
 * games are refused (400) — their initial rating is the tool there.
 */
export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const event = await prisma.event.findUnique({ where: { id: params.id } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });
  if (!event.eloEnabled) return Response.json({ error: "Ratings are turned off for this event." }, { status: 403 });

  const authz = await authorizeEventMutation(request, event);
  if (!authz.allowed) {
    return eventMutationDenied(authz, "Only the event owner or admin can reset a ranking.");
  }

  let body: { candidateName?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (typeof body.candidateName !== "string" || !body.candidateName.trim()) {
    return Response.json({ error: "candidateName is required." }, { status: 400 });
  }

  const result = await resetCandidate(
    event.id,
    body.candidateName,
    authz.session?.user?.name ?? null,
    authz.session?.user?.id ?? null,
    new URL(request.url).origin,
  );
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
  return Response.json({ ok: true });
};
