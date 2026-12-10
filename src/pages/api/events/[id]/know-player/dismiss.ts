import type { APIRoute } from "astro";
import { prisma } from "../../../../../lib/db.server";
import { rateLimitResponse } from "../../../../../lib/apiRateLimit.server";
import { dismissCandidate, resolveSeedingVoter } from "../../../../../lib/playerSeeding.server";
import { denyMissingEventWriteScope } from "../../../../../lib/eventAuthz.server";

/**
 * POST — the notification's "Don't know him" action: `{ candidateName }`.
 * Records an anchorless skip so this voter is never asked about that
 * candidate again, and marks the ping read. Idempotent.
 */
export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const scopeDenied = await denyMissingEventWriteScope(request);
  if (scopeDenied) return scopeDenied;

  const event = await prisma.event.findUnique({ where: { id: params.id } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const resolved = await resolveSeedingVoter(request, event);
  if ("error" in resolved) {
    return Response.json(
      resolved.locked ? { error: resolved.error, locked: true } : { error: resolved.error },
      { status: resolved.status },
    );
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

  const result = await dismissCandidate(event.id, resolved.voter, body.candidateName);
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
  return Response.json({ ok: true });
};
