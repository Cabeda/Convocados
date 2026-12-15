import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { getSession, checkOwnership } from "../../../../lib/auth.helpers.server";
import { resolveEventReadAccess } from "../../../../lib/eventReadAccess.server";
import { rateLimitResponse } from "../../../../lib/apiRateLimit.server";
import { getScoringType, hasCompletedMatch, matchScoreFromSets, parseScoreSets, serializeScoreSets, validateScoreSets, type SetScore } from "../../../../lib/scoring";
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
  if (!event.currentGameId) return fail(409, "No game in progress.");
  const game = await prisma.game.findUnique({ where: { id: event.currentGameId }, select: { id: true, status: true, scoreOne: true, scoreTwo: true } });
  if (!game || game.status === "cancelled" || game.status === "played") return fail(409, "This game is not in progress.");
  return { game, sport: event.sport };
}
/** Read the live score under the same gate as the event page: unlocked events stay public, a locked one needs the password. */
export const GET: APIRoute = async ({ params, request }) => {
  const event = await prisma.event.findUnique({ where: { id: params.id }, select: { id: true, ownerId: true, accessPassword: true, currentGameId: true } });
  if (!event) return fail(404, "Not found.");
  const access = await resolveEventReadAccess(request, event, await getSession(request));
  if (!access.granted) return fail(403, "This event is password protected.");
  const game = event.currentGameId ? await prisma.game.findUnique({ where: { id: event.currentGameId }, select: { scoreOne: true, scoreTwo: true, scoreSets: true } }) : null;
  return Response.json({ scoreOne: game?.scoreOne ?? null, scoreTwo: game?.scoreTwo ?? null, scoreSets: parseScoreSets(game?.scoreSets) });
};
/** POST `{ side, delta }` increments atomically; `{ side, score }` writes a typed correction. */
export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write"); if (limited) return limited;
  const resolved = await liveGame(params, request); if (resolved instanceof Response) return resolved;
  const { game, sport } = resolved;
  let body: { side?: Side; delta?: unknown; score?: unknown; scoreSets?: unknown };
  try {
    body = await request.json();
  } catch {
    return fail(400, "Invalid JSON body.");
  }
  // Null counts as absent: clients that encode every field must not turn an
  // increment into a typed 0, or a sets write into a mixed payload.
  const present = (value: unknown) => value !== undefined && value !== null;
  const isTennis = getScoringType(sport) === "tennis";
  const scalarField = present(body?.side) || present(body?.delta) || present(body?.score);
  if (present(body?.scoreSets) || (body?.scoreSets === null && !scalarField)) {
    // Sets write: the whole list, validated exactly as the history/watch
    // writes are, with the scalar score derived the same way (the sets won,
    // and only once every recorded set is complete).
    if (!isTennis) return fail(400, "scoreSets are only supported for tennis and padel events.");
    if (scalarField) return fail(400, "Send either scoreSets or a scalar score, not both.");
    if (body.scoreSets === null) {
      await prisma.game.update({ where: { id: game.id }, data: { scoreOne: null, scoreTwo: null, scoreSets: null } });
      return Response.json({ scoreOne: null, scoreTwo: null, scoreSets: null });
    }
    const errors = validateScoreSets(body.scoreSets);
    if (errors.length > 0) return fail(400, errors[0]);
    const sets = body.scoreSets as SetScore[];
    const match = matchScoreFromSets(sets);
    const complete = hasCompletedMatch(sets);
    const updatedSets = await prisma.game.update({
      where: { id: game.id },
      data: { scoreSets: serializeScoreSets(sets), scoreOne: complete ? match.teamOne : null, scoreTwo: complete ? match.teamTwo : null },
      select: { scoreOne: true, scoreTwo: true, scoreSets: true },
    });
    return Response.json({ scoreOne: updatedSets.scoreOne, scoreTwo: updatedSets.scoreTwo, scoreSets: parseScoreSets(updatedSets.scoreSets) });
  }
  if (isTennis) return fail(400, "Set-scored sports use scoreSets here; a single number cannot score a tennis or padel game.");
  const side = body?.side; if (side !== "one" && side !== "two") return fail(400, "side must be \"one\" or \"two\".");
  let updated: { scoreOne: number | null; scoreTwo: number | null };
  if (present(body.score)) {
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
