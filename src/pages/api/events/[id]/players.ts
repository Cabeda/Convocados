import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { getSession, checkOwnership } from "../../../../lib/auth.helpers.server";
import { rateLimitResponse } from "../../../../lib/apiRateLimit.server";
import { archiveAndLeave } from "../../../../lib/leave.server";
import { authorizeEventMutation } from "../../../../lib/eventAuthz.server";
import { activeRosterEventPlayerById } from "../../../../lib/rosterChange.server";
import { applyRosterChange, resetInviteRateLimitStores } from "../../../../lib/applyRosterChange.server";
import { readPosition } from "../../../../lib/positions";
import { lineupLocked, lineupLockedResponse } from "../../../../lib/lineupLock.server";
import {
  IDEMPOTENCY_HEADER,
  getCachedResponse,
  hasConflictingEntry,
  hashPayload,
  makeCacheKey,
  storeCachedResponse,
  startIdempotencySweep,
} from "../../../../lib/idempotency";

export { resetInviteRateLimitStores };

/** Fields that define an add-player payload for Idempotency-Key replay. */
const IDEMPOTENCY_FIELDS = ["name", "linkToAccount", "email", "position"] as const;

startIdempotencySweep();

export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const eventId = params.id ?? "";
  const idemKey = request.headers.get(IDEMPOTENCY_HEADER);
  const sessionForIdem = idemKey ? await getSession(request) : null;
  const idemUserId = sessionForIdem?.user?.id ?? null;
  const idemPath = `/api/events/${eventId}/players`;
  const idemCacheKey = idemKey ? makeCacheKey(idemKey, idemPath, idemUserId) : null;

  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "convocados.cabeda.dev";
  const proto = request.headers.get("x-forwarded-proto") ?? "https";
  const origin = `${proto}://${host}`;
  const session = await getSession(request);
  const senderClientId = session?.user?.id ?? request.headers.get("x-client-id") ?? undefined;
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    include: { players: { where: { archivedAt: null }, orderBy: { order: "asc" } } },
  });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  // The cancelled/ended Game guards live in applyRosterChange, the post-body
  // core every add path shares (#1793).
  const { name, linkToAccount, email, position } = await request.json();

  const bodyHash = idemKey && idemCacheKey
    ? hashPayload({ name, linkToAccount, email, position } as Record<string, unknown>, IDEMPOTENCY_FIELDS)
    : null;

  // Idempotency replay check: if the same key + same body was already processed,
  // return the cached 2xx response. Mismatched body returns 422.
  if (idemCacheKey && bodyHash) {
    const cached = getCachedResponse(idemCacheKey, bodyHash);
    if (cached) {
      return new Response(cached.body, {
        status: cached.status,
        headers: { "content-type": cached.contentType },
      });
    }
    if (hasConflictingEntry(idemCacheKey, bodyHash)) {
      return Response.json(
        { error: "Idempotency-Key reused with different payload" },
        { status: 422 },
      );
    }
  }

  const result = await applyRosterChange({
    eventId,
    origin,
    session,
    senderClientId,
    body: { name, linkToAccount, email, position },
    event,
  });

  // Cache the 2xx response for replay on retry with the same Idempotency-Key.
  if (idemCacheKey && bodyHash && result.status >= 200 && result.status < 300) {
    const text = JSON.stringify(result.body);
    storeCachedResponse(idemCacheKey, bodyHash, result.status, text, "application/json");
  }

  return Response.json(result.body, { status: result.status });
};

/**
 * PATCH /api/events/[id]/players — set or clear one roster row's position (#1448).
 *
 * Body: `{ name, position }` where `position` is GK | DEF | MID | FWD, or null/”” to
 * clear. The row is resolved by name against the authoritative roster, the same way
 * DELETE does; an unknown name is a 404 and an unknown position is a 400.
 */
export const PATCH: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const eventId = params.id ?? "";
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, ownerId: true, dateTime: true, durationMinutes: true } });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const session = await getSession(request);
  const { isOwner, isAdmin } = await checkOwnership(request, event.ownerId, session ?? undefined, eventId);
  if (!isOwner && !isAdmin) {
    return Response.json({ error: "Only the event owner can do this." }, { status: 403 });
  }

  // The played lineup is final: corrections go through the history editor (#1787).
  if (lineupLocked(event)) return lineupLockedResponse();

  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const name = String((body as Record<string, unknown>).name ?? "").trim();
  if (!name) return Response.json({ error: "Player name is required." }, { status: 400 });

  const parsed = readPosition((body as Record<string, unknown>).position);
  if (!parsed.ok || parsed.position === undefined) {
    return Response.json({ error: "Unknown position. Use GK, DEF, MID or FWD." }, { status: 400 });
  }

  const row = await prisma.eventPlayer.findFirst({ where: { eventId, name }, select: { id: true } });
  if (!row) return Response.json({ error: "Player not found." }, { status: 404 });

  const updated = await prisma.eventPlayer.update({
    where: { id: row.id },
    data: { position: parsed.position },
    select: { id: true, name: true, position: true },
  });

  return Response.json({ ok: true, player: updated });
};

export const DELETE: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const eventId = params.id ?? "";
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "convocados.cabeda.dev";
  const proto = request.headers.get("x-forwarded-proto") ?? "https";
  const origin = `${proto}://${host}`;
  const { playerId } = await request.json();
  const session = await getSession(request);

  // ADR 0016: the roster the event page renders is GameParticipant + EventPlayer,
  // but this gate looked only for an un-archived legacy Player row. Reactivation
  // paths — accepting a re-invite, confirming a priority spot — put someone back on
  // the roster without restoring that row, so the x answered 404 for a player the
  // list was showing, with no way off it (#1237). Resolve the roster name and let
  // archiveAndLeave work from it, the same way the self-leave path does.
  //
  // This only reads. Keeping resolution side-effect free is what guarantees the 403
  // below has not already changed anything.
  const owner = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, ownerId: true, isPublic: true, accessPassword: true, dateTime: true, durationMinutes: true } });
  if (!owner) return Response.json({ error: "Not found." }, { status: 404 });

  const row = await prisma.player.findFirst({
    where: { id: playerId, eventId, archivedAt: null },
    select: { id: true, name: true, userId: true },
  });
  // The event GET hands out EventPlayer ids (ADR 0016), so that is the common case.
  // Restricted to the *active* roster: a pending invite ghost is not a player yet
  // (ADR 0025) and is retracted by its own action, so the x must not act on one —
  // otherwise an anonymous caller could cancel someone's invite.
  const roster = row ? null : await activeRosterEventPlayerById(eventId, playerId);
  const name = row?.name ?? roster?.name;
  if (!name) return Response.json({ error: "Not found." }, { status: 404 });
  // The legacy Player row carries the authoritative account link — the read path
  // trusts Player.userId for exactly this reason (index.ts). A roster row with no
  // userId must therefore still fall back to it, including when that Player row is
  // archived: gameDualWrite creates unlinked EventPlayers, so "no userId on the
  // roster row" does not mean "anonymous", and trusting that alone would skip the
  // gate below and let an unauthenticated x remove an account-linked player.
  const linked = row ?? await prisma.player.findFirst({
    where: { eventId, name },
    select: { id: true, name: true, userId: true },
  });
  const subjectUserId = roster?.userId ?? linked?.userId ?? null;

  // Protected player check: players with userId can only be removed by themselves or the event owner.
  if (subjectUserId) {
    const isSelf = session?.user?.id === subjectUserId;
    const { isOwner, isAdmin } = await checkOwnership(request, owner.ownerId, session, eventId);
    if (!isSelf && !isOwner && !isAdmin) {
      return Response.json({ error: "This player is account-linked and can only be removed by themselves or the event owner." }, { status: 403 });
    }
  }

  // The played lineup is final: corrections go through the history editor (#1787).
  if (lineupLocked(owner)) return lineupLockedResponse();

  // Soft-archive + notify + log + re-index, with the warn-the-rest push gated on (48h + bench-empty).
  // Self-removal (the player is removing themselves) uses actor.kind="self" so the auto-unfollow fires.
  const isSelf = !!session?.user?.id && subjectUserId === session.user.id;
  // For unauthenticated requests, pass null as the actor id (lib skips the Rsvp audit row,
  // which has a FK to User). Real authenticated users get a FK-safe actor id.
  const actorUserId = session?.user?.id ?? owner.ownerId ?? null;
  const result = await archiveAndLeave({
    eventId,
    // The Player row only when it is the active row we just resolved — otherwise
    // archiveAndLeave works from `name`, which is how it finds the roster row for a
    // player whose Player row is archived or absent. `linked` is resolved by name,
    // so it is the row the list is showing: without it a remove that arrived with
    // an EventPlayer id archived the game row but left the legacy Player row live.
    playerId: row?.id ?? linked?.id ?? null,
    name,
    actor: isSelf
      ? { kind: "self", userId: actorUserId }
      : { kind: "organizer", userId: actorUserId },
    origin,
  });
  // The undo token goes only to people undo-remove will accept: the player taking their own place back, and organizers.
  const mayUndo = isSelf || (await authorizeEventMutation(request, owner, session)).allowed;
  return Response.json({
    ok: true,
    warned: result.warned,
    undo: mayUndo ? result.undo : null,
  });
};
