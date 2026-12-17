import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { getSession, checkOwnership } from "../../../../lib/auth.helpers.server";
import { resolveEventReadAccess } from "../../../../lib/eventReadAccess.server";
import { rateLimitResponse } from "../../../../lib/apiRateLimit.server";
import { getScoringType, hasCompletedMatch, matchScoreFromSets, parseScoreSets, validateScoreSets, type SetScore } from "../../../../lib/scoring";
type Side = "one" | "two";
const fail = (status: number, error: string) => Response.json({ error }, { status });
/**
 * The live Game an authorized scorer may edit, or the response explaining why not.
 * Set-scored sports take a whole set list; scalar taps belong to the other sports.
 * The gate is the one #1480 chose: owner, admin, or a player of this event.
 */
async function liveGame(params: { id?: string }, request: Request, kind: "sets" | "scalar") {
  const event = await prisma.event.findUnique({ where: { id: params.id }, select: { id: true, ownerId: true, currentGameId: true, sport: true } });
  if (!event) return fail(404, "Not found.");
  const session = await getSession(request);
  if (!session?.user) return fail(401, "Authentication required.");
  const { isOwner, isAdmin } = await checkOwnership(request, event.ownerId, session, event.id);
  const isPlayer = await prisma.player.findFirst({ where: { eventId: event.id, userId: session.user.id, archivedAt: null } });
  if (!isOwner && !isAdmin && !isPlayer) return fail(403, "Only the event owner, an admin, or a player may score.");
  const isSetsSport = getScoringType(event.sport) === "tennis";
  if (kind === "sets" && !isSetsSport) return fail(400, "scoreSets are only supported for tennis and padel events.");
  if (kind === "scalar" && isSetsSport) return fail(400, "Set-scored sports are not supported here.");
  if (!event.currentGameId) return fail(409, "No game in progress.");
  const game = await prisma.game.findUnique({ where: { id: event.currentGameId }, select: { id: true, status: true, scoreOne: true, scoreTwo: true, scoreSets: true } });
  if (!game || game.status === "cancelled" || game.status === "played") return fail(409, "This game is not in progress.");
  return { game };
}
/** Read the live score under the same gate as the event page: unlocked events stay public, a locked one needs the password. */
export const GET: APIRoute = async ({ params, request }) => {
  const event = await prisma.event.findUnique({ where: { id: params.id }, select: { id: true, ownerId: true, accessPassword: true, currentGameId: true } });
  if (!event) return fail(404, "Not found.");
  const access = await resolveEventReadAccess(request, event, await getSession(request));
  if (!access.granted) return fail(403, "This event is password protected.");
  const game = event.currentGameId ? await prisma.game.findUnique({ where: { id: event.currentGameId }, select: { scoreOne: true, scoreTwo: true, scoreSets: true } }) : null;
  const scoreSets = parseScoreSets(game?.scoreSets);
  return Response.json({ scoreOne: game?.scoreOne ?? null, scoreTwo: game?.scoreTwo ?? null, ...(scoreSets ? { scoreSets } : {}) });
};
/** POST `{ side, delta }` or `{ side, score }` for one number; `{ scoreSets }` for the whole set list of a tennis/padel game. */
export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write"); if (limited) return limited;
  let body: { side?: Side; delta?: unknown; score?: unknown; scoreSets?: unknown } | undefined;
  let invalidBody = false;
  try {
    body = await request.json();
  } catch {
    invalidBody = true;
  }
  const setsProvided = !!body && Object.prototype.hasOwnProperty.call(body, "scoreSets");
  const resolved = await liveGame(params, request, setsProvided ? "sets" : "scalar");
  if (resolved instanceof Response) return resolved;
  if (invalidBody) return fail(400, "Invalid JSON body.");
  const { game } = resolved;
  if (setsProvided) {
    if (body!.scoreSets === null) {
      await prisma.game.update({ where: { id: game.id }, data: { scoreSets: null, scoreOne: null, scoreTwo: null } });
      return Response.json({ scoreOne: null, scoreTwo: null, scoreSets: null });
    }
    const errors = validateScoreSets(body!.scoreSets);
    if (errors.length > 0) return fail(400, errors[0]);
    const sets = body!.scoreSets as SetScore[];
    // The scalar scoreboard claims a result only once every set is won — the
    // same completion rule the watch uses, so the two surfaces cannot disagree.
    const final = hasCompletedMatch(sets) ? matchScoreFromSets(sets) : null;
    const updated = await prisma.game.update({
      where: { id: game.id },
      data: { scoreSets: JSON.stringify(sets), scoreOne: final?.teamOne ?? null, scoreTwo: final?.teamTwo ?? null },
      select: { scoreOne: true, scoreTwo: true, scoreSets: true },
    });
    return Response.json({ scoreOne: updated.scoreOne, scoreTwo: updated.scoreTwo, scoreSets: parseScoreSets(updated.scoreSets) });
  }
  const side = body?.side; if (side !== "one" && side !== "two") return fail(400, "side must be \"one\" or \"two\".");
  if (!body) return fail(400, "Invalid JSON body.");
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
