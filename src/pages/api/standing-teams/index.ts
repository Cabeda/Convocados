import type { APIRoute } from "astro";
import { prisma } from "~/lib/db.server";
import { getSession } from "~/lib/auth.helpers.server";
import { rateLimitResponse } from "~/lib/apiRateLimit.server";
import { createStandingTeam, readJsonObject, serializeStandingTeam, standingTeamErrorResponse, standingTeamInclude } from "~/lib/standingTeams.server";

export const GET: APIRoute = async ({ request }) => {
  const session = await getSession(request);
  if (!session?.user) return Response.json({ error: "Authentication required." }, { status: 401 });
  const teams = await prisma.standingTeam.findMany({
    where: { members: { some: { userId: session.user.id } } },
    include: standingTeamInclude,
    orderBy: { name: "asc" },
  });
  return Response.json({ teams: teams.map(serializeStandingTeam) });
};

export const POST: APIRoute = async ({ request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;
  const session = await getSession(request);
  if (!session?.user) return Response.json({ error: "Authentication required." }, { status: 401 });
  const body = await readJsonObject(request);
  if (!body) return Response.json({ error: "Invalid JSON." }, { status: 400 });
  try {
    const team = await createStandingTeam({ actorUserId: session.user.id, name: body.name, memberUserIds: body.memberUserIds });
    return Response.json({ team }, { status: 201 });
  } catch (error) {
    return standingTeamErrorResponse(error);
  }
};
