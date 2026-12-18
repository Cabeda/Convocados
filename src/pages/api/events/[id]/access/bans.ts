import type { APIRoute } from "astro";
import { prisma } from "../../../../../lib/db.server";
import { getSession } from "../../../../../lib/auth.helpers.server";
import { rateLimitResponse } from "../../../../../lib/apiRateLimit.server";
import { archiveAndLeave } from "../../../../../lib/leave.server";

/**
 * Owner ban list for an event. A ban stops the account from (re)joining this
 * event through any roster-entry path (see isBannedFromEvent); banning also
 * removes the user from the current roster and drops their follow, so the
 * ban takes effect immediately rather than at their next join attempt.
 * Unbanning (DELETE) only lifts the ban — it does not re-add them.
 */

/** GET — List banned users for an event (owner only). */
export const GET: APIRoute = async ({ params, request }) => {
  const eventId = params.id ?? "";
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { ownerId: true },
  });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const session = await getSession(request);
  if (!event.ownerId || !session?.user || session.user.id !== event.ownerId) {
    return Response.json({ error: "Forbidden." }, { status: 403 });
  }

  const bans = await prisma.eventBan.findMany({
    where: { eventId },
    include: { user: { select: { id: true, name: true, email: true } } },
    orderBy: { createdAt: "asc" },
  });

  return Response.json(bans.map((b) => ({
    id: b.id,
    userId: b.userId,
    name: b.user.name,
    email: b.user.email,
    createdAt: b.createdAt.toISOString(),
  })));
};

/** POST — Ban a user by email or userId (owner only). Removes them from the roster when present. */
export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const eventId = params.id ?? "";
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { ownerId: true, currentGameId: true },
  });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const session = await getSession(request);
  if (!event.ownerId || !session?.user || session.user.id !== event.ownerId) {
    return Response.json({ error: "Forbidden." }, { status: 403 });
  }

  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const email = typeof body.email === "string" ? body.email.toLowerCase().trim() : "";
  const userId = typeof body.userId === "string" ? body.userId.trim() : "";
  if (!email && !userId) {
    return Response.json({ error: "Email or userId required." }, { status: 400 });
  }

  const user = userId
    ? await prisma.user.findUnique({ where: { id: userId } })
    : await prisma.user.findUnique({ where: { email } });
  if (!user) {
    return Response.json({ error: "User not found." }, { status: 404 });
  }

  // Don't ban the owner (also covers banning yourself: only the owner can call this).
  if (user.id === event.ownerId) {
    return Response.json({ error: "Cannot ban the event owner." }, { status: 400 });
  }

  const ban = await prisma.eventBan.upsert({
    where: { eventId_userId: { eventId, userId: user.id } },
    create: { eventId, userId: user.id },
    update: {},
    include: { user: { select: { id: true, name: true, email: true } } },
  });

  // Take effect now, not at their next join: drop the follow and archive any
  // live roster row through the shared leave path (teams/payments/notices).
  await prisma.eventFollow.deleteMany({ where: { eventId, userId: user.id } });

  const participant = event.currentGameId
    ? await prisma.gameParticipant.findFirst({
        where: {
          gameId: event.currentGameId,
          archivedAt: null,
          status: { not: "pending" },
          eventPlayer: { eventId, userId: user.id },
        },
        include: { eventPlayer: { select: { name: true } } },
      })
    : null;
  const legacy = await prisma.player.findFirst({
    where: { eventId, userId: user.id, archivedAt: null },
    select: { id: true, name: true },
  });
  if (participant || legacy) {
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "convocados.cabeda.dev";
    const proto = request.headers.get("x-forwarded-proto") ?? "https";
    await archiveAndLeave({
      eventId,
      playerId: legacy?.id ?? null,
      name: participant?.eventPlayer.name ?? legacy?.name,
      actor: { kind: "organizer", userId: session.user.id },
      origin: `${proto}://${host}`,
    });
  }

  return Response.json({
    id: ban.id,
    userId: ban.userId,
    name: ban.user.name,
    email: ban.user.email,
    createdAt: ban.createdAt.toISOString(),
  }, { status: 201 });
};

/** DELETE — Lift a ban (owner only). Does not re-add the user to the roster. */
export const DELETE: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const eventId = params.id ?? "";
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { ownerId: true },
  });
  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  const session = await getSession(request);
  if (!event.ownerId || !session?.user || session.user.id !== event.ownerId) {
    return Response.json({ error: "Forbidden." }, { status: 403 });
  }

  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const { userId } = body as { userId?: string };

  if (!userId || typeof userId !== "string") {
    return Response.json({ error: "userId required." }, { status: 400 });
  }

  await prisma.eventBan.deleteMany({
    where: { eventId, userId },
  });

  return Response.json({ ok: true });
};
