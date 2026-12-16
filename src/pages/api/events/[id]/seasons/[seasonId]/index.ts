import type { APIRoute } from "astro";
import { prisma } from "~/lib/db.server";
import { getSession } from "~/lib/auth.helpers.server";
import { rateLimitResponse } from "~/lib/apiRateLimit.server";
import { authorizeSeasonRequest, getSeasonForEvent, requireSeasonAdmin, seasonWindowsOverlapByDay, isSeasonCurrent } from "~/lib/seasonSetup.server";
import { computeLeaderboardPayload } from "~/lib/leaderboard.server";
import { clearSeasonRankSnapshot, computeSeasonExpectedGames, snapshotSeasonRank } from "~/lib/seasonRank.server";
import { canonicalSnapshotName } from "~/lib/snapshotParticipants";

export const GET: APIRoute = async ({ params, request }) => {
  const eventId = params.id ?? "";
  const seasonId = params.seasonId ?? "";
  const season = await getSeasonForEvent(seasonId, eventId);
  if (!season) return Response.json({ error: "Season not found." }, { status: 404 });

  const session = await getSession(request);
  let authz = await authorizeSeasonRequest(season, session, request);
  const inviteToken = new URL(request.url).searchParams.get("crewInviteToken")?.trim();
  if (!authz.allowed && inviteToken && session?.user) {
    const invite = await prisma.crewProposalInvite.findUnique({ where: { token: inviteToken }, select: { seasonId: true, email: true, status: true, claimedByUserId: true } });
    const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { email: true } });
    const tokenAccess = invite?.seasonId === season.id && user && (
      (invite.status === "pending" && user.email.toLowerCase() === invite.email)
      || (invite.status === "claimed" && invite.claimedByUserId === session.user.id)
    );
    if (tokenAccess) authz = { ...authz, allowed: true };
  }
  if (!authz.allowed) return Response.json({ error: "Event access required." }, { status: 403 });

  const [memberships, crews, viewerMembership, viewerEventPlayer] = await Promise.all([
    prisma.seasonMembership.findMany({
      where: { seasonId, status: "active", eventPlayer: { eventId } },
      include: { eventPlayer: { select: { id: true, name: true, userId: true, rating: true } } },
      orderBy: { joinedAt: "asc" },
    }),
    prisma.crew.findMany({
      where: { seasonId },
      include: {
        captainMembership: { select: { id: true, eventPlayer: { select: { name: true } } } },
        memberships: {
          where: { status: "active", eventPlayer: { eventId } },
          include: { eventPlayer: { select: { id: true, name: true, userId: true, rating: true } } },
          orderBy: { joinedAt: "asc" },
        },
      },
      orderBy: { sortOrder: "asc" },
    }),
    session?.user ? prisma.seasonMembership.findUnique({
      where: { seasonId_userId: { seasonId, userId: session.user.id } },
      select: { id: true, status: true, eventPlayerId: true },
    }) : Promise.resolve(null),
    session?.user ? prisma.eventPlayer.findFirst({
      where: { eventId, userId: session.user.id },
      select: { id: true },
    }) : Promise.resolve(null),
  ]);

  // A captain nomination stays pending until the nominee accepts (#1442). The
  // roster carries it so the mark survives a reload instead of living only in
  // the page that filed it.
  const pendingNominations = await prisma.crewProposal.findMany({
    where: { seasonId, status: "pending", proposerMembershipId: null, targetCrewId: { not: null } },
    select: {
      targetCrewId: true,
      members: { select: { seasonMembership: { select: { id: true, eventPlayer: { select: { name: true } } } } } },
    },
  });
  const pendingCaptainByCrewId = new Map(
    pendingNominations.flatMap((proposal) => proposal.targetCrewId
      ? [[proposal.targetCrewId, proposal.members[0]?.seasonMembership ?? null] as const]
      : []),
  );

  const ratings = authz.isAdmin
    ? await prisma.playerRating.findMany({ where: { eventId }, select: { userId: true, name: true, rating: true } })
    : [];
  const ratingByUserId = new Map(ratings.flatMap((rating) => rating.userId ? [[rating.userId, rating.rating] as const] : []));
  const ratingByName = new Map(ratings.map((rating) => [rating.name, rating.rating]));
  const ratingNames = [...ratingByName.keys()];
  const ratingFor = (membership: (typeof memberships)[number]) =>
    ratingByUserId.get(membership.eventPlayer.userId ?? membership.userId)
      ?? ratingByName.get(canonicalSnapshotName(membership.eventPlayer.name, [ratingNames]))
      ?? membership.eventPlayer.rating;

  const publicCrews = crews.map((crew) => ({
    name: crew.name,
    sortOrder: crew.sortOrder,
    // The captain's membership id is an internal handle: everyone gets the name,
    // only an admin needs the id to manage crews.
    captainName: crew.captainMembership?.eventPlayer.name ?? null,
    pendingCaptainName: pendingCaptainByCrewId.get(crew.id)?.eventPlayer.name ?? null,
    members: crew.memberships.map((membership) => ({ name: membership.eventPlayer.name })),
  }));

  // Another Season is already live, so this completed Season cannot be
  // reopened (single live competition, ADR 0033). Drives the UI gate.
  const hasOtherLiveSeason = (await prisma.season.count({
    where: { eventId, id: { not: season.id }, status: { in: ["active", "review"] } },
  })) > 0;

  const result: Record<string, unknown> = {
    id: season.id,
    eventId: season.eventId,
    name: season.name,
    status: season.status,
    registrationOpensAt: season.registrationOpensAt,
    registrationClosesAt: season.registrationClosesAt,
    registrationOpen: season.status === "registration" && season.registrationOpensAt <= new Date() && new Date() < season.registrationClosesAt,
    isCurrent: isSeasonCurrent(season),
    hasOtherLiveSeason,
    activatedAt: season.activatedAt,
    crews: publicCrews,
    viewerEventPlayerId: viewerEventPlayer?.id ?? null,
    viewerMembership: viewerMembership ? {
      id: viewerMembership.id,
      status: viewerMembership.status,
      eventPlayerId: viewerMembership.eventPlayerId,
    } : null,
  };

  if (authz.isAdmin) {
    result.crews = crews.map((crew) => {
      const crewMembers = crew.memberships.map((membership) => ({
        membershipId: membership.id,
        eventPlayerId: membership.eventPlayer.id,
        name: membership.eventPlayer.name,
        rating: ratingFor(membership),
      }));
      const averageRating = crewMembers.length > 0
        ? Math.round(crewMembers.reduce((sum, member) => sum + member.rating, 0) / crewMembers.length)
        : null;
      return {
        id: crew.id,
        name: crew.name,
        sortOrder: crew.sortOrder,
        averageRating,
        captainMembershipId: crew.captainMembershipId,
        captainName: crew.captainMembership?.eventPlayer.name ?? null,
        pendingCaptainMembershipId: pendingCaptainByCrewId.get(crew.id)?.id ?? null,
        pendingCaptainName: pendingCaptainByCrewId.get(crew.id)?.eventPlayer.name ?? null,
        members: crewMembers,
      };
    });
    result.activeMembers = memberships.map((membership) => ({
      membershipId: membership.id,
      eventPlayerId: membership.eventPlayer.id,
      name: membership.eventPlayer.name,
      rating: ratingFor(membership),
      crewId: membership.crewId,
    }));
  }

  // Standings for this Season, embedded so the Season page renders them in the
  // same request (no separate leaderboard fetch / layout shift).
  result.leaderboard = await computeLeaderboardPayload(eventId, seasonId, request);

  return Response.json({ season: result });
};

const TERMINAL_STATUSES = ["completed", "cancelled"];
const LIVE_STATUSES = ["active", "review"];

/**
 * Update a Season's name and/or registration period (admin-only, non-terminal
 * Seasons only). Standings follow the period automatically since the
 * leaderboard is computed live from the registration window.
 */
async function updateSeasonDetails(
  season: NonNullable<Awaited<ReturnType<typeof getSeasonForEvent>>>,
  body: { name?: unknown; registrationOpensAt?: unknown; registrationClosesAt?: unknown },
) {
  if (TERMINAL_STATUSES.includes(season.status)) {
    return Response.json({ error: "Completed Seasons are read-only." }, { status: 409 });
  }

  const data: { name?: string; registrationOpensAt?: Date; registrationClosesAt?: Date; expectedGames?: number } = {};
  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 100) {
      return Response.json({ error: "Season name must be between 1 and 100 characters." }, { status: 400 });
    }
    data.name = name;
  }
  const opensAt = body.registrationOpensAt === undefined
    ? season.registrationOpensAt
    : typeof body.registrationOpensAt === "string" ? new Date(body.registrationOpensAt) : null;
  const closesAt = body.registrationClosesAt === undefined
    ? season.registrationClosesAt
    : typeof body.registrationClosesAt === "string" ? new Date(body.registrationClosesAt) : null;
  if (body.registrationOpensAt !== undefined || body.registrationClosesAt !== undefined) {
    if (!opensAt || Number.isNaN(opensAt.getTime()) || !closesAt || Number.isNaN(closesAt.getTime())) {
      return Response.json({ error: "Registration dates must be valid dates." }, { status: 400 });
    }
    if (closesAt <= opensAt) {
      return Response.json({ error: "Registration must close after it opens." }, { status: 400 });
    }
    const others = await prisma.season.findMany({
      where: { eventId: season.eventId, id: { not: season.id }, status: { not: "cancelled" } },
      select: { name: true, status: true, registrationOpensAt: true, registrationClosesAt: true },
    });
    // Date-only, exclusive edges: sharing a boundary day is adjacency.
    const clash = others.find((other) =>
      seasonWindowsOverlapByDay(
        { registrationOpensAt: opensAt, registrationClosesAt: closesAt },
        other,
      ),
    );
    if (clash) {
      if (TERMINAL_STATUSES.includes(clash.status)) {
        return Response.json({ error: "This Season's period overlaps an existing Season." }, { status: 409 });
      }
      return Response.json({ error: `This Season's period overlaps an open Season ("${clash.name}", ${clash.status}).` }, { status: 409 });
    }
    data.registrationOpensAt = opensAt;
    data.registrationClosesAt = closesAt;
    // A running Season's Tier cut-offs follow its window (ADR 0058). A Season
    // still in registration computes them when it is activated.
    if (LIVE_STATUSES.includes(season.status)) {
      data.expectedGames = await computeSeasonExpectedGames(season.eventId, { registrationOpensAt: opensAt, registrationClosesAt: closesAt });
    }
  }
  if (Object.keys(data).length === 0) {
    return Response.json({ error: "Nothing to update." }, { status: 400 });
  }

  const updated = await prisma.season.update({ where: { id: season.id }, data });
  return Response.json({
    season: {
      id: updated.id,
      name: updated.name,
      status: updated.status,
      registrationOpensAt: updated.registrationOpensAt,
      registrationClosesAt: updated.registrationClosesAt,
    },
  });
}
/**
 * Cancel a Season (admin-only, non-terminal only). Cancelled Seasons keep
 * their history, free the registration window for a new Season, and are
 * excluded from standings. The optional reason is recorded for the audit.
 */
async function cancelSeason(
  season: NonNullable<Awaited<ReturnType<typeof getSeasonForEvent>>>,
  reason: unknown,
) {
  if (TERMINAL_STATUSES.includes(season.status)) {
    return Response.json({ error: "Completed Seasons are read-only." }, { status: 409 });
  }
  const cancellationReason = typeof reason === "string" ? reason.trim() : "";
  if (cancellationReason.length > 500) {
    return Response.json({ error: "Cancellation reason must be 500 characters or fewer." }, { status: 400 });
  }
  const updated = await prisma.season.update({
    where: { id: season.id },
    data: { status: "cancelled", cancelledAt: new Date(), cancellationReason: cancellationReason || null },
  });
  // ADR 0031: a cancelled Season leaves no Rank ladder footprint.
  await clearSeasonRankSnapshot(season.id);
  return Response.json({
    season: {
      id: updated.id,
      status: updated.status,
      cancelledAt: updated.cancelledAt,
      cancellationReason: updated.cancellationReason,
    },
  });
}

const MIN_CREWS = 3;
const MIN_PARTICIPANTS = 9;const MIN_CREW_SIZE = 3;
const MAX_CREW_SIZE = 5;

/**
 * Activate a Season (registration → active). Admin-only. Enforces the pilot
 * gate — at least three qualifying Crews (3–5 confirmed members) and at least
 * nine participants — then locks registration and crew membership. Crews that
 * do not reach three members do not qualify: their members become free agents
 * whose opt-ins expire (spec: friendly-competition-pilot.md).
 */
export const PATCH: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const session = await getSession(request);
  if (!session?.user) return Response.json({ error: "Authentication required." }, { status: 401 });

  const eventId = params.id ?? "";
  const seasonId = params.seasonId ?? "";
  const season = await getSeasonForEvent(seasonId, eventId);
  if (!season) return Response.json({ error: "Season not found." }, { status: 404 });

  const authz = await requireSeasonAdmin(season, session, request);
  if (!authz.allowed) return Response.json({ error: "Event access required." }, { status: 403 });
  if (!authz.isAdmin) return Response.json({ error: "Only the event owner or an admin can manage a Season." }, { status: 403 });

  let body: { action?: unknown; name?: unknown; registrationOpensAt?: unknown; registrationClosesAt?: unknown; reason?: unknown };
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return Response.json({ error: "Invalid JSON." }, { status: 400 });
    body = parsed as { action?: unknown; name?: unknown; registrationOpensAt?: unknown; registrationClosesAt?: unknown; reason?: unknown };
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }

  if (body.action === "update") {
    return updateSeasonDetails(season, body);
  }
  if (body.action === "complete") {
    return completeSeason(season);
  }
  if (body.action === "cancel") {
    return cancelSeason(season, body.reason);
  }
  if (body.action === "reopen") {
    return reopenSeason(season);
  }
  if (body.action !== "activate") {
    return Response.json({ error: "Unsupported action." }, { status: 400 });
  }
  if (season.status !== "registration") {
    return Response.json({ error: "Only a Season in registration can be started." }, { status: 409 });
  }

  // Single live competition: registration Seasons may coexist (past/future
  // prep), but only one Season may be active or under review at a time.
  const rival = await prisma.season.findFirst({
    where: { eventId: season.eventId, id: { not: season.id }, status: { in: ["active", "review"] } },
    select: { name: true, status: true },
  });
  if (rival) {
    return Response.json({ error: `This event already has an open Season ("${rival.name}", ${rival.status}). Complete or cancel it before starting a new one.` }, { status: 409 });
  }

  const crews = await prisma.crew.findMany({
    where: { seasonId },
    select: {
      id: true,
      _count: { select: { memberships: { where: { status: "active", eventPlayer: { eventId } } } } },
    },
  });
  const participantCount = await prisma.seasonMembership.count({
    where: { seasonId, status: "active", eventPlayer: { eventId } },
  });

  const qualifyingCrews = crews.filter((crew) => crew._count.memberships >= MIN_CREW_SIZE && crew._count.memberships <= MAX_CREW_SIZE);
  const oversizedCrew = crews.find((crew) => crew._count.memberships > MAX_CREW_SIZE);
  if (oversizedCrew) {
    return Response.json({ error: `A Crew cannot have more than ${MAX_CREW_SIZE} members.` }, { status: 409 });
  }
  if (qualifyingCrews.length < MIN_CREWS || participantCount < MIN_PARTICIPANTS) {
    return Response.json({
      error: `Starting the Season needs at least ${MIN_CREWS} Crews of ${MIN_CREW_SIZE}–${MAX_CREW_SIZE} and ${MIN_PARTICIPANTS} participants.`,
      requirements: { minCrews: MIN_CREWS, minParticipants: MIN_PARTICIPANTS, qualifyingCrews: qualifyingCrews.length, participants: participantCount },
    }, { status: 409 });
  }

  // The Tier cut-offs scale with the games the Season is expected to hold; fixed
  // here so they do not move mid-Season.
  const expectedGames = await computeSeasonExpectedGames(season.eventId, season);

  const qualifyingIds = new Set(qualifyingCrews.map((crew) => crew.id));
  const nonQualifyingCrewIds = crews.filter((crew) => !qualifyingIds.has(crew.id)).map((crew) => crew.id);

  const updated = await prisma.$transaction(async (tx) => {
    // Non-qualifying Crews dissolve: members become free agents and their
    // opt-ins expire (withdrawn); the empty Crews are removed.
    if (nonQualifyingCrewIds.length > 0) {
      await tx.seasonMembership.updateMany({
        where: { seasonId, crewId: { in: nonQualifyingCrewIds } },
        data: { crewId: null, status: "withdrawn", withdrawnAt: new Date() },
      });
      await tx.crew.deleteMany({ where: { id: { in: nonQualifyingCrewIds } } });
    }
    // Remaining free agents (no Crew) never joined a Crew — their opt-in
    // expires when registration closes.
    await tx.seasonMembership.updateMany({
      where: { seasonId, status: "active", crewId: null },
      data: { status: "withdrawn", withdrawnAt: new Date() },
    });
    return tx.season.update({
      where: { id: seasonId },
      data: { status: "active", activatedAt: new Date(), expectedGames },
    });
  });

  return Response.json({ season: { id: updated.id, status: updated.status, activatedAt: updated.activatedAt } });
};

/** Active/review -> completed. Freezes the Season Rank + Crew history snapshot. */
async function completeSeason(season: NonNullable<Awaited<ReturnType<typeof getSeasonForEvent>>>) {
  if (season.status !== "active" && season.status !== "review") {
    return Response.json({ error: "Only an active or under-review Season can be completed." }, { status: 409 });
  }
  const updated = await prisma.season.update({
    where: { id: season.id },
    data: { status: "completed", completedAt: new Date() },
  });
  await snapshotSeasonRank(season.eventId, season.id);
  return Response.json({ season: { id: updated.id, status: updated.status, completedAt: updated.completedAt } });
}

/** completed -> active. Drops the snapshot so Rank derives live again. */
async function reopenSeason(season: NonNullable<Awaited<ReturnType<typeof getSeasonForEvent>>>) {
  if (season.status !== "completed") {
    return Response.json({ error: "Only a completed Season can be reopened." }, { status: 409 });
  }
  // Single live competition: a completed Season cannot come back while another
  // Season is already active or under review (ADR 0033).
  const rival = await prisma.season.findFirst({
    where: { eventId: season.eventId, id: { not: season.id }, status: { in: ["active", "review"] } },
    select: { name: true, status: true },
  });
  if (rival) {
    return Response.json({ error: `This event already has an open Season ("${rival.name}", ${rival.status}). Complete or cancel it before reopening this one.` }, { status: 409 });
  }
  const updated = await prisma.season.update({
    where: { id: season.id },
    data: { status: "active", completedAt: null },
  });
  await clearSeasonRankSnapshot(season.id);
  return Response.json({ season: { id: updated.id, status: updated.status } });
}
