import type { APIRoute } from "astro";
import { getSession, checkEventAdmin } from "~/lib/auth.helpers.server";
import { isAdmin } from "~/lib/admin.server";
import { prisma } from "~/lib/db.server";
import { rateLimitResponse } from "~/lib/apiRateLimit.server";
import {
  CrewMigrationError,
  previewCrewMigration,
  runCrewMigration,
  undoCrewMigration,
  splitCrewMigration,
  type ConfirmedRename,
} from "~/lib/crewMigration.server";

/** Preview is read-only; run/undo/split are owner or admin only. */
async function authorize(request: Request, eventId: string) {
  const session = await getSession(request);
  if (!session?.user?.id) return { status: 401, error: "Authentication required." } as const;
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { ownerId: true } });
  if (!event) return { status: 404, error: "Event not found." } as const;
  const userId = session.user.id;
  const allowed = event.ownerId === userId
    || await checkEventAdmin(eventId, userId)
    || await isAdmin(userId);
  if (!allowed) return { status: 403, error: "Only the event owner or an admin can migrate Crews." } as const;
  return { actor: session.user.name ?? null, actorId: userId } as const;
}

export const GET: APIRoute = async ({ params, request }) => {
  const auth = await authorize(request, params.id ?? "");
  if ("error" in auth) return Response.json({ error: auth.error }, { status: auth.status });
  const preview = await previewCrewMigration(params.id ?? "");
  if (!preview) return Response.json({ error: "Event not found." }, { status: 404 });
  return Response.json({ preview }, { headers: { "Cache-Control": "no-store" } });
};

export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;
  const auth = await authorize(request, params.id ?? "");
  if ("error" in auth) return Response.json({ error: auth.error }, { status: auth.status });
  const eventId = params.id ?? "";

  let body: { action?: unknown; crewId?: unknown; confirmedRenames?: unknown };
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid body");
    body = parsed as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }

  try {
    if (body.action === "run") {
      const renames = body.confirmedRenames ?? [];
      if (!Array.isArray(renames)) {
        return Response.json({ error: "confirmedRenames must be an array." }, { status: 400 });
      }
      const result = await runCrewMigration(eventId, auth.actor, auth.actorId, renames as ConfirmedRename[]);
      return Response.json(result);
    }
    if (body.action === "undo") {
      return Response.json(await undoCrewMigration(eventId, auth.actor, auth.actorId));
    }
    if (body.action === "split") {
      if (typeof body.crewId !== "string" || !body.crewId) {
        return Response.json({ error: "crewId is required." }, { status: 400 });
      }
      return Response.json(await splitCrewMigration(eventId, body.crewId, auth.actor, auth.actorId));
    }
    return Response.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    if (error instanceof CrewMigrationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
};
