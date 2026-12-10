import type { APIRoute } from "astro";
import { prisma } from "../../../../../lib/db.server";
import { rateLimitResponse } from "../../../../../lib/apiRateLimit.server";
import {
  nextComparison,
  recordVote,
  resolveSeedingVoter,
  type NextComparison,
} from "../../../../../lib/playerSeeding.server";
import { SEED_VOTES_NEEDED, type SeedingChoice } from "../../../../../lib/playerSeeding";
import { denyMissingEventWriteScope } from "../../../../../lib/eventAuthz.server";

function voterDenied(resolved: { error: string; status: number; locked?: true }): Response {
  return Response.json(
    resolved.locked ? { error: resolved.error, locked: true } : { error: resolved.error },
    { status: resolved.status },
  );
}

const CHOICES: SeedingChoice[] = ["candidate", "anchor", "tie", "skip"];

function serializeNext(next: NextComparison) {
  return next.kind === "done"
    ? { done: true as const }
    : {
        done: false as const,
        candidateName: next.candidateName,
        anchorName: next.anchorName,
        candidateImageUrl: next.candidateImageUrl,
        anchorImageUrl: next.anchorImageUrl,
        informativeVotes: next.informativeVotes,
        votesNeeded: next.votesNeeded ?? SEED_VOTES_NEEDED,
      };
}

/**
 * GET — the next "who's stronger?" pair for this voter, or `{ done: true }`.
 * Names and progress only: no rating ever leaves this endpoint, so it is safe
 * for participants while raw ratings stay owner/admin-only.
 */
export const GET: APIRoute = async ({ params, request }) => {
  const event = await prisma.event.findUnique({ where: { id: params.id } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const resolved = await resolveSeedingVoter(request, event);
  if ("error" in resolved) return voterDenied(resolved);

  // `?candidate=` is the post-add deck asking for the player just named.
  const preferred = new URL(request.url).searchParams.get("candidate") ?? undefined;
  return Response.json(serializeNext(await nextComparison(event.id, resolved.voter, preferred)));
};

/**
 * POST — record one answer: `{ candidateName, anchorName, choice }` where
 * choice is "candidate" | "anchor" | "tie" | "skip" (don't know — recorded so
 * the pair is never re-asked, but never moves the estimate).
 */
export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  // A read-only bearer must not rewrite ratings through the participant path.
  const scopeDenied = await denyMissingEventWriteScope(request);
  if (scopeDenied) return scopeDenied;

  const event = await prisma.event.findUnique({ where: { id: params.id } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const resolved = await resolveSeedingVoter(request, event);
  if ("error" in resolved) return voterDenied(resolved);

  let body: { candidateName?: unknown; anchorName?: unknown; choice?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const { candidateName, anchorName, choice } = body;
  if (
    typeof candidateName !== "string" || !candidateName.trim() ||
    typeof anchorName !== "string" || !anchorName.trim() ||
    typeof choice !== "string" || !(CHOICES as string[]).includes(choice)
  ) {
    return Response.json({ error: "candidateName, anchorName and a valid choice are required." }, { status: 400 });
  }

  const result = await recordVote(event.id, resolved.voter, {
    candidateName,
    anchorName,
    choice: choice as SeedingChoice,
  });
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
  return Response.json({ ok: true, next: serializeNext(result.next) });
};
