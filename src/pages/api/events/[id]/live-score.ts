import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { getSession, checkOwnership } from "../../../../lib/auth.helpers.server";
import { resolveEventReadAccess } from "../../../../lib/eventReadAccess.server";
import { rateLimitResponse } from "../../../../lib/apiRateLimit.server";
import { getScoringType } from "../../../../lib/scoring";
type Side = "one" | "two";
const fail = (status: number, error: string) => Response.json({ error }, { status });
/** The live Game an authorized scorer may edit, or the response explaining why not. */
async function liveGame(params: { id?: string }, request: Request) {
  const event = await prisma.event.findUnique({ where: { id: params.id }, select: { id: true, ownerId: true, currentGameId: true, sport: true } });
  if (!event) return fail(404, "Not found.");
  const session = await getSession(request);
  if (!session?.user) return fail(401, "Authentication required.");
  const { isOwner, isAdmin } = await checkOwnership(request, event.ownerId, session, event.id);
  const isPlayer = await prisma.player.findFirst({ where: { eventId: event.id, userId: session.user.id, archivedAt: null } });
  if (!isOwner && !isAdmin && !isPlayer) return fail(403, "Only the event owner, an admin, or a player may score.");
  if (getScoringType(event.sport) === "tennis") return fail(400, "Set-scored sports are not supported here.");
  if (!event.currentGameId) return fail(409, "No game in progress.");
  const game = await prisma.game.findUnique({ where: { id: event.currentGameId }, select: { id: true, status: true, scoreOne: true, scoreTwo: true } });
  if (!game || game.status === "cancelled" || game.status === "played") return fail(409, "This game is not in progress.");
  return { game };
}
/** Read the live score under the same gate as the event page: unlocked events stay public, a locked one needs the password. */
export const GET: APIRoute = async ({ params, request }) => {
  const event = await prisma.event.findUnique({ where: { id: params.id }, select: { id: true, ownerId: true, accessPassword: true, currentGameId: true } });
  if (!event) return fail(404, "Not found.");
  const access = await resolveEventReadAccess(request, event, await getSession(request));
  if (!access.granted) return fail(403, "This event is password protected.");
  const game = event.currentGameId ? await prisma.game.findUnique({ where: { id: event.currentGameId }, select: { scoreOne: true, scoreTwo: true } }) : null;
  return Response.json({ scoreOne: game?.scoreOne ?? null, scoreTwo: game?.scoreTwo ?? null });
};
/** POST `{ side, delta }` increments atomically; `{ side, score }` writes a typed correction. */
export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write"); if (limited) return limited;
  const resolved = await liveGame(params, request); if (resolved instanceof Response) return resolved;
  const { game } = resolved;
  let body: { side?: Side; delta?: unknown; score?: unknown };
  try {
    body = await request.json();
  } catch {
    return fail(400, "Invalid JSON body.");
  }
  const side = body?.side; if (side !== "one" && side !== "two") return fail(400, "side must be \"one\" or \"two\".");
  let updated: { scoreOne: number | null; scoreTwo: number | null };
  if (body.score !== undefined) {
    const score = Number(body.score);
    if (!Number.isInteger(score) || score < 0) return fail(400, "Scores must be non-negative integers.");
    updated = await prisma.game.update({ where: { id: game.id }, data: side === "one" ? { scoreOne: score } : { scoreTwo: score }, select: { scoreOne: true, scoreTwo: true } });
  } else {
    const delta = Number(body.delta ?? 1);
    if (!Number.isInteger(delta) || delta < 1) return fail(400, "delta must be a positive integer.");
    // COALESCE(score, 0) + delta in one UPDATE: NULL + 1 is NULL in SQL, and a
    // read-then-write here would lose one of two taps that land together.
    const column = side === "one" ? "scoreOne" : "scoreTwo";
    await prisma.$executeRawUnsafe(`UPDATE "Game" SET "${column}" = COALESCE("${column}", 0) + ? WHERE "id" = ?`, delta, game.id);
    updated = await prisma.game.findUniqueOrThrow({ where: { id: game.id }, select: { scoreOne: true, scoreTwo: true } });
  }
  return Response.json(updated);
};
