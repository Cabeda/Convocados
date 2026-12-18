import { createHash } from "node:crypto";
import type { APIRoute } from "astro";
import {
  IDEMPOTENCY_HEADER,
  getCachedResponse,
  hasConflictingEntry,
  makeCacheKey,
  storeCachedResponse,
} from "../../../../../../lib/idempotency";
import { prisma, Prisma } from "../../../../../../lib/db.server";
import { getSession } from "../../../../../../lib/auth.helpers.server";
import { rateLimitResponse } from "../../../../../../lib/apiRateLimit.server";
import { logEvent } from "../../../../../../lib/eventLog.server";
import { getScoringType } from "../../../../../../lib/scoring";
import {
  deriveScoreFromGoals,
  type MatchEventTeam,
  type MatchEventType,
} from "../../../../../../lib/matchEvents";
import { isSettledGameParticipant } from "../../../../../../lib/participants.server";
import { authorizeEventMutation, eventMutationDenied, hasEventPasswordAccess } from "../../../../../../lib/eventAuthz.server";
import { resolveCompetitiveDataAccess } from "../../../../../../lib/eventReadAccess.server";

const EVENT_TYPES: MatchEventType[] = ["goal", "assist"];
const TEAMS: MatchEventTeam[] = ["one", "two", "unknown"];
const IDEMPOTENCY_FIELDS = [
  "type", "team", "minute", "count", "ownGoal", "penalty",
  "scorerEventPlayerId", "scorerName", "assistEventPlayerId", "assistName",
] as const;

function matchEventPayloadHash(body: Record<string, unknown>): string {
  const canonical: Record<string, unknown> = {};
  for (const key of [...IDEMPOTENCY_FIELDS].sort()) {
    if (body[key] !== undefined) canonical[key] = body[key];
  }
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

type MatchEventRow = Awaited<ReturnType<typeof prisma.matchEvent.create>>;

/** The wire shape the watch parses; shared by the create and replay paths. */
function eventPayload(e: MatchEventRow) {
  return {
    id: e.id,
    type: e.type,
    team: e.team,
    minute: e.minute,
    count: e.count,
    ownGoal: e.ownGoal,
    penalty: e.penalty,
    scorerEventPlayerId: e.scorerEventPlayerId,
    scorerName: e.scorerName,
    assistEventPlayerId: e.assistEventPlayerId,
    assistName: e.assistName,
    createdAt: e.createdAt.toISOString(),
  };
}

function toTeam(value: unknown): MatchEventTeam | undefined {
  return typeof value === "string" && (TEAMS as string[]).includes(value)
    ? (value as MatchEventTeam)
    : undefined;
}

function toMinute(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 200) {
    return undefined;
  }
  return value;
}

/** How many goals one entry represents. Absent means one. */
function toCount(value: unknown): number | undefined {
  if (value === undefined || value === null) return 1;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 99) {
    return undefined;
  }
  return value;
}

async function resolveScorer(eventId: string, eventPlayerId: unknown, fallbackName: unknown) {
  if (typeof eventPlayerId === "string" && eventPlayerId) {
    const player = await prisma.eventPlayer.findFirst({ where: { id: eventPlayerId, eventId } });
    if (!player) return null;
    return { id: player.id, name: player.name };
  }
  if (typeof fallbackName === "string" && fallbackName.trim()) {
    const name = fallbackName.trim();
    const player = await prisma.eventPlayer.findFirst({ where: { eventId, name } });
    return { id: player?.id ?? null, name: player?.name ?? name };
  }
  return null;
}

/** GET — the game's Match Event timeline and the score derived from its goals. */
export const GET: APIRoute = async ({ params, request }) => {
  const event = await prisma.event.findUnique({ where: { id: params.id } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const history = await prisma.gameHistory.findUnique({
    where: { id: params.historyId, eventId: params.id },
  });
  if (!history) return Response.json({ error: "Game not found." }, { status: 404 });

  const session = await getSession(request);
  // The same competitive-data verdict as /history, /history/[historyId] and
  // /match-stats: owner and admin see the timeline, everyone else gets a 403
  // while showCompetitiveData is off.
  const competitive = await resolveCompetitiveDataAccess(event, session?.user?.id ?? null);
  if (!competitive.visible) {
    return Response.json({ error: "Forbidden." }, { status: 403 });
  }

  const events = await prisma.matchEvent.findMany({
    where: { gameHistoryId: history.id },
    orderBy: [{ minute: "asc" }, { createdAt: "asc" }],
  });

  const goals = events.filter((e) => e.type === "goal");
  const score = deriveScoreFromGoals(
    goals.map((g) => ({ team: g.team as MatchEventTeam, ownGoal: g.ownGoal, count: g.count })),
  );

  return Response.json({
    events: events.map((e) => ({
      id: e.id,
      type: e.type,
      team: e.team,
      minute: e.minute,
      count: e.count,
      ownGoal: e.ownGoal,
      penalty: e.penalty,
      scorerEventPlayerId: e.scorerEventPlayerId,
      scorerName: e.scorerName,
      assistEventPlayerId: e.assistEventPlayerId,
      assistName: e.assistName,
      createdAt: e.createdAt.toISOString(),
    })),
    score,
    scoringType: getScoringType(event.sport),
  });
};

/**
 * POST — log a Match Event on a settled Game.
 *
 * Allowed for the Owner, an Admin, a Statistician (this route only), or a
 * participant of that Game (ADR 0039). Set-based sports keep their set score.
 */
export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const event = await prisma.event.findUnique({ where: { id: params.id } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const session = await getSession(request);
  const userId = session?.user?.id;
  if (!userId) return Response.json({ error: "Authentication required." }, { status: 401 });

  if (getScoringType(event.sport) === "tennis") {
    return Response.json(
      { error: "Match events are not supported for set-based sports." },
      { status: 400 },
    );
  }

  const history = await prisma.gameHistory.findUnique({
    where: { id: params.historyId, eventId: params.id },
  });
  if (!history) return Response.json({ error: "Game not found." }, { status: 404 });
  if (history.status !== "played") {
    return Response.json({ error: "Match events can only be logged on played games." }, { status: 400 });
  }

  const authz = await authorizeEventMutation(request, event, session);
  const passwordHeld = event.accessPassword
    ? await hasEventPasswordAccess(request, event, session)
    : false;
  // A participant is the account's linked roster row, never their editable name.
  const isParticipant = session?.user
    ? await isSettledGameParticipant({ sessionUser: session.user, event, latestHistory: history })
    : false;
  // `allowed` carries the bearer's write scope: a read-only token keeps
  // isOwner true, so checking the flags alone would let it write.
  if (!authz.allowed && !passwordHeld && !(isParticipant && !event.accessPassword)) {
    return eventMutationDenied(
      event.accessPassword ? { ...authz, reason: "password_required" } : authz,
      "Forbidden.",
    );
  }

  const body = await request.json();
  const idemKey = request.headers.get(IDEMPOTENCY_HEADER);
  const idemCacheKey = idemKey
    ? makeCacheKey(idemKey, `/api/events/${params.id}/history/${params.historyId}/match-events`, userId)
    : null;
  const payloadHash = matchEventPayloadHash(body as Record<string, unknown>);
  if (idemCacheKey) {
    const cached = getCachedResponse(idemCacheKey, payloadHash);
    if (cached) {
      return new Response(cached.body, {
        status: cached.status,
        headers: { "content-type": cached.contentType },
      });
    }
    if (hasConflictingEntry(idemCacheKey, payloadHash)) {
      return Response.json(
        { error: "Idempotency-Key reused with different payload" },
        { status: 422 },
      );
    }
  }
  // Durable replay guard: the cache above is in-process and expires, while the
  // watch can replay a queued goal after a restart, so the key is also stored
  // on the row it created.
  if (idemKey) {
    const replay = await prisma.matchEvent.findFirst({
      where: { clientKey: idemKey, createdById: userId, gameHistoryId: history.id },
    });
    if (replay) {
      return Response.json({
        ok: true,
        event: eventPayload(replay),
        score: { teamOne: history.scoreOne ?? 0, teamTwo: history.scoreTwo ?? 0 },
      });
    }
  }
  const type = typeof body.type === "string" && (EVENT_TYPES as string[]).includes(body.type)
    ? (body.type as MatchEventType)
    : "goal";
  const team = toTeam(body.team);
  if (type === "goal" && team !== "one" && team !== "two") {
    return Response.json({ error: "team must be one or two for a goal." }, { status: 400 });
  }
  const minute = toMinute(body.minute);
  if (minute === undefined) {
    return Response.json({ error: "minute must be an integer between 0 and 200." }, { status: 400 });
  }
  const count = toCount(body.count);
  if (count === undefined) {
    return Response.json({ error: "count must be a positive integer." }, { status: 400 });
  }

  // A goal may be unattributed (team score, no scorer); an assist still needs
  // one. Supplying a scorer that cannot be resolved is rejected as before.
  const hasScorerInput =
    (typeof body.scorerEventPlayerId === "string" && body.scorerEventPlayerId.length > 0) ||
    (typeof body.scorerName === "string" && body.scorerName.trim().length > 0);
  const scorer = hasScorerInput
    ? await resolveScorer(params.id ?? "", body.scorerEventPlayerId, body.scorerName)
    : null;
  if (hasScorerInput && !scorer) {
    return Response.json({ error: "Scorer not found." }, { status: 400 });
  }
  if (type !== "goal" && !scorer) {
    return Response.json({ error: "scorerEventPlayerId or scorerName is required." }, { status: 400 });
  }

  const assist = body.assistEventPlayerId || body.assistName
    ? await resolveScorer(params.id ?? "", body.assistEventPlayerId, body.assistName)
    : null;

  let created: MatchEventRow;
  try {
    created = await prisma.matchEvent.create({
      data: {
        gameHistoryId: history.id,
        type,
        team: team ?? "unknown",
        minute: minute ?? null,
        // "Player X scored 3" is one row with count=3 rather than three rows.
        count: type === "goal" ? count : 1,
        ownGoal: body.ownGoal === true,
        penalty: body.penalty === true,
        scorerEventPlayerId: scorer?.id ?? null,
        scorerName: scorer?.name ?? null,
        assistEventPlayerId: assist?.id ?? null,
        assistName: assist?.name ?? null,
        createdById: userId,
        clientKey: idemKey,
      },
    });
  } catch (e) {
    // A concurrent replay raced the unique key: answer with the row it created.
    const raced = idemKey && e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002"
      ? await prisma.matchEvent.findFirst({
          where: { clientKey: idemKey, createdById: userId, gameHistoryId: history.id },
        })
      : null;
    if (!raced) throw e;
    return Response.json({
      ok: true,
      event: eventPayload(raced),
      score: { teamOne: history.scoreOne ?? 0, teamTwo: history.scoreTwo ?? 0 },
    });
  }

  const storedGoals = await prisma.matchEvent.findMany({
    where: { gameHistoryId: history.id, type: "goal" },
  });
  const derived = deriveScoreFromGoals(
    storedGoals.map((g) => ({ team: g.team as MatchEventTeam, ownGoal: g.ownGoal, count: g.count })),
  );

  const updated = derived
    ? await prisma.gameHistory.update({
        where: { id: history.id },
        data: { scoreOne: derived.teamOne, scoreTwo: derived.teamTwo, scoreDerivedFromGoals: true },
      })
    : history;

  logEvent(
    params.id ?? "",
    "history_match_event_created",
    session?.user?.name ?? null,
    userId,
    { historyId: history.id, type, team: team ?? "unknown", scorerName: scorer?.name ?? null },
  ).catch(() => {});

  const payload = {
    ok: true,
    event: eventPayload(created),
    score: derived ?? { teamOne: updated.scoreOne ?? 0, teamTwo: updated.scoreTwo ?? 0 },
  };
  if (idemCacheKey) {
    storeCachedResponse(idemCacheKey, payloadHash, 201, JSON.stringify(payload), "application/json");
  }
  return Response.json(payload, { status: 201 });
};
