import type { APIRoute } from "astro";
import { prisma } from "~/lib/db.server";
import { getSession } from "~/lib/auth.helpers.server";
import { rateLimitResponse } from "~/lib/apiRateLimit.server";
import { applyStandingTeamAction, readJsonObject, serializeStandingTeam, standingTeamErrorResponse, standingTeamInclude, type StandingTeamAction } from "~/lib/standingTeams.server";

export const GET: APIRoute = async ({ params, request }) => {
  const session = await getSession(request);
  if (!session?.user) return Response.json({ error: "Authentication required." }, { status: 401 });
  const team = await prisma.standingTeam.findFirst({
    where: { id: params.teamId ?? "", members: { some: { userId: session.user.id } } },
    include: standingTeamInclude,
  });
  if (!team) return Response.json({ error: "Standing team not found." }, { status: 404 });
  return Response.json({ team: serializeStandingTeam(team) });
};

export const PATCH: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;
  const session = await getSession(request);
  if (!session?.user) return Response.json({ error: "Authentication required." }, { status: 401 });
  const body = await readJsonObject(request);
  if (!body || typeof body.action !== "string") return Response.json({ error: "Unknown team action." }, { status: 400 });
  try {
    const team = await applyStandingTeamAction(params.teamId ?? "", session.user.id, body as StandingTeamAction);
    return Response.json({ team });
  } catch (error) {
    return standingTeamErrorResponse(error);
  }
};
