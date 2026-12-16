import type { APIRoute } from "astro";
import { prisma, Prisma } from "~/lib/db.server";
import { getSession } from "~/lib/auth.helpers.server";
import { rateLimitResponse } from "~/lib/apiRateLimit.server";
import { sendPlayerInviteToRegister } from "~/lib/email.server";
import { authorizeSeasonRequest, getSeasonForEvent, isSeasonRegistrationOpen } from "~/lib/seasonSetup.server";
import { notifyCaptainNominated, proposalInclude, serializeProposal } from "~/lib/crewProposals.server";
import { movePlayerLedger, systemUserId } from "~/lib/payerIdentity.server";
import { canonicalSnapshotName } from "~/lib/snapshotParticipants";

type ProposalMemberInput = {
  membershipId?: string;
  userId?: string;
  email?: string;
  name?: string;
};

class ProposalInputError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

function parseMemberInputs(body: { members?: unknown; membershipIds?: unknown }): ProposalMemberInput[] | null {
  if (Array.isArray(body.members)) {
    return body.members.map((member) => {
      if (!member || typeof member !== "object" || Array.isArray(member)) return {};
      const value = member as Record<string, unknown>;
      return {
        membershipId: typeof value.membershipId === "string" ? value.membershipId.trim() : undefined,
        userId: typeof value.userId === "string" ? value.userId.trim() : undefined,
        email: typeof value.email === "string" ? value.email.trim().toLowerCase() : undefined,
        name: typeof value.name === "string" ? value.name.trim() : undefined,
      };
    });
  }
  if (Array.isArray(body.membershipIds)) {
    return body.membershipIds.map((id) => ({ membershipId: typeof id === "string" ? id.trim() : undefined }));
  }
  return null;
}

async function resolveProposalMemberships(
  tx: Prisma.TransactionClient,
  eventId: string,
  seasonId: string,
  proposerUserId: string,
  inputs: ProposalMemberInput[],
) {
  const membershipIds: string[] = [];
  for (const input of inputs) {
    const identities = [input.membershipId, input.userId, input.email].filter(Boolean);
    if (identities.length !== 1) throw new ProposalInputError(400, "Each Crew member must identify one Season membership, user, or email.");

    if (input.membershipId) {
      membershipIds.push(input.membershipId);
      continue;
    }

    const user = input.userId
      ? await tx.user.findUnique({ where: { id: input.userId }, select: { id: true, name: true } })
      : await tx.user.findUnique({ where: { email: input.email }, select: { id: true, name: true } });
    if (!user) throw new ProposalInputError(400, "This person must register before they can join a Crew proposal.");

    const eventPlayerInEvent = await tx.eventPlayer.findFirst({ where: { eventId, userId: user.id } });
    const playedTogether = eventPlayerInEvent ? true : await tx.gameParticipant.findFirst({
      where: {
        eventPlayer: { userId: user.id },
        status: "active",
        archivedAt: null,
        game: { participants: { some: { eventPlayer: { userId: proposerUserId }, status: "active", archivedAt: null } } },
      },
      select: { id: true },
    });
    if (!playedTogether) throw new ProposalInputError(403, "Choose a player from this Event or someone you have played with.");

    let eventPlayer = eventPlayerInEvent;
    if (!eventPlayer) {
      const displayName = user.name.trim().slice(0, 50);
      const sameName = await tx.eventPlayer.findUnique({ where: { eventId_name: { eventId, name: displayName } } });
      if (sameName && sameName.userId && sameName.userId !== user.id) {
        throw new ProposalInputError(409, "This user conflicts with another Event player using the same name.");
      }
      eventPlayer = sameName
        ? await tx.eventPlayer.update({ where: { id: sameName.id }, data: { userId: user.id } })
        : await tx.eventPlayer.create({ data: { eventId, name: displayName, userId: user.id } });
      if (sameName) {
        await movePlayerLedger(tx, {
          eventId,
          fromUserId: systemUserId(eventId, sameName.name),
          toUserId: user.id,
        });
      }
    }

    const existing = await tx.seasonMembership.findUnique({ where: { seasonId_userId: { seasonId, userId: user.id } } });
    if (existing && existing.eventPlayerId !== eventPlayer.id) {
      throw new ProposalInputError(409, "This account is already registered with another Event player.");
    }
    if (existing?.status === "withdrawn") {
      throw new ProposalInputError(409, "This person has withdrawn from the Season and must rejoin before being proposed.");
    }
    const membership = existing
      ? await tx.seasonMembership.update({ where: { id: existing.id }, data: { status: "active", withdrawnAt: null } })
      : await tx.seasonMembership.create({ data: { seasonId, eventPlayerId: eventPlayer.id, userId: user.id } });
    membershipIds.push(membership.id);
  }
  return membershipIds;
}

async function getAuthorizedSeason(eventId: string, seasonId: string, request: Request) {
  const season = await getSeasonForEvent(seasonId, eventId);
  if (!season) return { season: null, authz: null, session: null };
  const session = await getSession(request);
  const authz = await authorizeSeasonRequest(season, session, request);
  return { season, authz, session };
}

async function claimInvite(
  season: NonNullable<Awaited<ReturnType<typeof getSeasonForEvent>>>,
  userId: string,
  token: string,
) {
  return prisma.$transaction(async (tx) => {
    const invite = await tx.crewProposalInvite.findUnique({ where: { token } });
    if (!invite || invite.seasonId !== season.id) throw new ProposalInputError(404, "Crew invitation not found.");
    if (invite.status !== "pending") throw new ProposalInputError(409, "This Crew invitation has already been claimed.");
    const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true } });
    if (!user || user.email.toLowerCase() !== invite.email) throw new ProposalInputError(403, "This invitation was sent to a different email address.");

    let eventPlayer = await tx.eventPlayer.findFirst({ where: { eventId: season.eventId, userId: user.id } });
    if (!eventPlayer) {
      const displayName = user.name.trim().slice(0, 50);
      const sameName = await tx.eventPlayer.findUnique({ where: { eventId_name: { eventId: season.eventId, name: displayName } } });
      if (sameName && sameName.userId && sameName.userId !== user.id) throw new ProposalInputError(409, "Your account conflicts with another Event player using the same name.");
      eventPlayer = sameName
        ? await tx.eventPlayer.update({ where: { id: sameName.id }, data: { userId: user.id } })
        : await tx.eventPlayer.create({ data: { eventId: season.eventId, name: displayName, userId: user.id } });
      if (sameName) {
        await movePlayerLedger(tx, {
          eventId: season.eventId,
          fromUserId: systemUserId(season.eventId, sameName.name),
          toUserId: user.id,
        });
      }
    }

    const existing = await tx.seasonMembership.findUnique({ where: { seasonId_userId: { seasonId: season.id, userId: user.id } } });
    if (existing && existing.eventPlayerId !== eventPlayer.id) throw new ProposalInputError(409, "Your account is already registered with another Event player.");
    const membership = existing?.status === "active"
      ? existing
      : existing
        ? await tx.seasonMembership.update({ where: { id: existing.id }, data: { status: "active", withdrawnAt: null } })
        : await tx.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: eventPlayer.id, userId: user.id } });
    await tx.crewProposalInvite.update({ where: { id: invite.id }, data: { status: "claimed", claimedByUserId: user.id, claimedAt: new Date() } });
    return membership;
  });
}

export const GET: APIRoute = async ({ params, request }) => {
  const session = await getSession(request);
  if (!session?.user) return Response.json({ error: "Authentication required." }, { status: 401 });

  const { season, authz } = await getAuthorizedSeason(params.id ?? "", params.seasonId ?? "", request);
  if (!season) return Response.json({ error: "Season not found." }, { status: 404 });
  if (!authz?.allowed) return Response.json({ error: "Event access required." }, { status: 403 });
  if (!isSeasonRegistrationOpen(season)) {
    // A captain nomination outlives registration — the nominee may answer it at any
    // time — so it stays visible here. Everything else is closed (#1442).
    const callerMembership = await prisma.seasonMembership.findUnique({
      where: { seasonId_userId: { seasonId: season.id, userId: session.user.id } },
      select: { id: true },
    });
    const nominations = callerMembership
      ? await prisma.crewProposal.findMany({
        where: {
          seasonId: season.id,
          proposerMembershipId: null,
          status: "pending",
          members: { some: { seasonMembershipId: callerMembership.id } },
        },
        include: proposalInclude,
        orderBy: { createdAt: "desc" },
      })
      : [];
    return Response.json({
      proposals: nominations.map((proposal) => serializeProposal(proposal, callerMembership?.id)),
      candidates: [],
      canPropose: false,
      canReview: authz.isAdmin,
      closed: true,
    });
  }

  const callerMembership = await prisma.seasonMembership.findUnique({
    where: { seasonId_userId: { seasonId: season.id, userId: session.user.id } },
    include: { eventPlayer: { select: { id: true, eventId: true } } },
  });
  const isParticipant = callerMembership?.status === "active" && callerMembership.eventPlayer.eventId === season.eventId;
  if (!isParticipant && !authz.isAdmin) {
    return Response.json({ proposals: [], candidates: [], canPropose: false, canReview: false });
  }

  const [proposals, candidates, assignedMemberships, seasonMemberships, eventPlayers, captainCrew, ratings] = await Promise.all([
    prisma.crewProposal.findMany({
      where: authz.isAdmin
        ? { seasonId: season.id }
        : {
          seasonId: season.id,
          // A participant sees their own proposals plus any captain nomination
          // naming them (#1442).
          OR: [
            { proposerMembershipId: callerMembership?.id },
            { proposerMembershipId: null, members: { some: { seasonMembershipId: callerMembership?.id } } },
          ],
        },
      include: proposalInclude,
      orderBy: { createdAt: "desc" },
    }),
    prisma.seasonMembership.findMany({
      where: { seasonId: season.id, status: "active", crewId: null, eventPlayer: { eventId: season.eventId } },
      include: { eventPlayer: { select: { id: true, name: true, userId: true, rating: true } } },
      orderBy: { joinedAt: "asc" },
    }),
    prisma.seasonMembership.findMany({
      where: { seasonId: season.id, status: "active", crewId: { not: null } },
      select: { userId: true },
    }),
    prisma.seasonMembership.findMany({
      where: { seasonId: season.id, eventPlayer: { eventId: season.eventId } },
      select: { userId: true, status: true },
    }),
    prisma.eventPlayer.findMany({
      where: { eventId: season.eventId, userId: { not: null } },
      select: { userId: true, name: true, gamesPlayed: true, rating: true },
      orderBy: { gamesPlayed: "desc" },
    }),
    // The caller's own crew, so a captain can propose roster changes to it (#1442).
    callerMembership
      ? prisma.crew.findFirst({
        where: { seasonId: season.id, captainMembershipId: callerMembership.id },
        select: {
          id: true,
          name: true,
          memberships: {
            where: { status: "active", eventPlayer: { eventId: season.eventId } },
            select: { id: true, eventPlayer: { select: { name: true } } },
            orderBy: { joinedAt: "asc" },
          },
        },
      })
      : Promise.resolve(null),
    // Raw Skill Rating is an owner/admin tool (see the ratings route), so only
    // an admin receives candidate ratings here.
    authz.isAdmin
      ? prisma.playerRating.findMany({ where: { eventId: season.eventId }, select: { userId: true, name: true, rating: true } })
      : Promise.resolve([]),
  ]);
  const ratingByUserId = new Map(ratings.flatMap((rating) => rating.userId ? [[rating.userId, rating.rating] as const] : []));
  const ratingByName = new Map(ratings.map((rating) => [rating.name, rating.rating]));
  const ratingNames = [...ratingByName.keys()];
  const ratingFor = (userId: string | null, name: string, fallback: number) =>
    ratingByUserId.get(userId ?? "") ??
    ratingByName.get(canonicalSnapshotName(name, [ratingNames])) ??
    fallback;
  const showRating = authz.isAdmin;
  const assignedUserIds = new Set(assignedMemberships.map((membership) => membership.userId));
  const withdrawnUserIds = new Set(seasonMemberships.filter((membership) => membership.status === "withdrawn").map((membership) => membership.userId));
  const candidateUserIds = new Set(candidates.map((membership) => membership.eventPlayer.userId));
  const externalEventCandidates = eventPlayers
    .filter((player): player is typeof player & { userId: string } => !!player.userId && !assignedUserIds.has(player.userId) && !withdrawnUserIds.has(player.userId) && !candidateUserIds.has(player.userId))
    .map((player) => ({ userId: player.userId, name: player.name, gamesPlayed: player.gamesPlayed, rating: showRating ? ratingFor(player.userId, player.name, player.rating) : undefined }));

  return Response.json({
    proposals: proposals.map((proposal) => serializeProposal(proposal, callerMembership?.id)),
    candidates: [
      ...candidates.map((membership) => ({ membershipId: membership.id, eventPlayerId: membership.eventPlayer.id, userId: membership.eventPlayer.userId, name: membership.eventPlayer.name, rating: showRating ? ratingFor(membership.eventPlayer.userId ?? membership.userId, membership.eventPlayer.name, membership.eventPlayer.rating) : undefined })),
      ...externalEventCandidates,
    ],
    excludedUserIds: assignedMemberships.map((membership) => membership.userId),
    captainOf: captainCrew
      ? {
        crewId: captainCrew.id,
        crewName: captainCrew.name,
        members: captainCrew.memberships.map((membership) => ({ membershipId: membership.id, name: membership.eventPlayer.name })),
      }
      : null,
    proposerMembershipId: isParticipant ? callerMembership?.id : null,
    canPropose: isParticipant,
    canReview: authz.isAdmin,
  });
};

export const POST: APIRoute = async ({ params, request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const session = await getSession(request);
  if (!session?.user) return Response.json({ error: "Authentication required." }, { status: 401 });
  const season = await getSeasonForEvent(params.seasonId ?? "", params.id ?? "");
  if (!season) return Response.json({ error: "Season not found." }, { status: 404 });

  let body: { action?: unknown; email?: unknown; token?: unknown; name?: unknown; members?: unknown; membershipIds?: unknown; crewId?: unknown; membershipId?: unknown; targetCrewId?: unknown };
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return Response.json({ error: "Invalid JSON." }, { status: 400 });
    body = parsed as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }

  if (body.action === "claim-invite") {
    if (!isSeasonRegistrationOpen(season)) return Response.json({ error: "Season registration is closed." }, { status: 409 });
    const token = typeof body.token === "string" ? body.token.trim() : "";
    if (!token) return Response.json({ error: "Invitation token is required." }, { status: 400 });
    try {
      const membership = await claimInvite(season, session.user.id, token);
      return Response.json({ membership }, { status: 200 });
    } catch (error) {
      if (error instanceof ProposalInputError) return Response.json({ error: error.message }, { status: error.status });
      throw error;
    }
  }

  const authz = await authorizeSeasonRequest(season, session, request);
  if (!authz.allowed) return Response.json({ error: "Event access required." }, { status: 403 });
  // A captain nomination outlives registration (#1442): the owner may replace a
  // pending or an accepted captain at any point in the season, and the nominee
  // answers whenever they see it. Every roster proposal still needs the window.
  if (body.action !== "captain" && !isSeasonRegistrationOpen(season)) {
    return Response.json({ error: "Season registration is closed." }, { status: 409 });
  }

  if (body.action === "captain") {
    if (!authz.isAdmin) return Response.json({ error: "Only the event owner or an admin can nominate a captain." }, { status: 403 });
    const crewId = typeof body.crewId === "string" ? body.crewId.trim() : "";
    const membershipId = typeof body.membershipId === "string" ? body.membershipId.trim() : "";
    if (!crewId || !membershipId) return Response.json({ error: "A crew and a participant are required." }, { status: 400 });
    try {
      const proposal = await prisma.$transaction(async (tx) => {
        const crew = await tx.crew.findFirst({ where: { id: crewId, seasonId: season.id }, select: { id: true, name: true } });
        if (!crew) throw new ProposalInputError(400, "Crew not found in this Season.");
        const nominee = await tx.seasonMembership.findFirst({
          where: { id: membershipId, seasonId: season.id, crewId: crew.id, status: "active", eventPlayer: { eventId: season.eventId } },
          select: { id: true, userId: true, eventPlayer: { select: { name: true } } },
        });
        if (!nominee) throw new ProposalInputError(400, "The captain must be an active participant of that Crew.");
        // Replacing a pending nomination: the newest one is the live offer.
        await tx.crewProposal.updateMany({
          where: { seasonId: season.id, targetCrewId: crew.id, proposerMembershipId: null, status: "pending" },
          data: { status: "rejected", rejectionReason: "Replaced by a new captain nomination.", reviewedByUserId: session.user.id, reviewedAt: new Date() },
        });
        return tx.crewProposal.create({
          data: {
            seasonId: season.id,
            kind: "add",
            targetCrewId: crew.id,
            name: crew.name,
            proposedByUserId: session.user.id,
            members: { create: [{ seasonMembershipId: nominee.id }] },
          },
          include: proposalInclude,
        });
      });
      // The nominee must learn about the offer even when they made it
      // themselves — nothing else would tell them (#1558).
      const nomineeRow = await prisma.seasonMembership.findUnique({
        where: { id: membershipId },
        select: { userId: true, eventPlayer: { select: { name: true } } },
      });
      if (nomineeRow?.userId) {
        const crewRow = await prisma.crew.findUnique({ where: { id: crewId }, select: { name: true } });
        await notifyCaptainNominated({
          eventId: season.eventId,
          seasonId: season.id,
          crewName: crewRow?.name ?? "",
          nomineeUserId: nomineeRow.userId,
          nomineeName: nomineeRow.eventPlayer.name,
        });
      }
      return Response.json({ proposal: serializeProposal(proposal) }, { status: 201 });
    } catch (error) {
      if (error instanceof ProposalInputError) return Response.json({ error: error.message }, { status: error.status });
      throw error;
    }
  }

  const proposerMembership = await prisma.seasonMembership.findUnique({
    where: { seasonId_userId: { seasonId: season.id, userId: session.user.id } },
    include: { eventPlayer: { select: { id: true, eventId: true } } },
  });
  if (!proposerMembership || proposerMembership.status !== "active" || proposerMembership.eventPlayer.eventId !== season.eventId) {
    return Response.json({ error: "Only active Season participants can propose a Crew." }, { status: 403 });
  }

  if (body.action === "invite") {
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return Response.json({ error: "Enter a valid email address." }, { status: 400 });
    const existingUser = await prisma.user.findUnique({ where: { email }, select: { id: true, name: true } });
    if (existingUser) {
      const eventPlayerInEvent = await prisma.eventPlayer.findFirst({ where: { eventId: season.eventId, userId: existingUser.id } });
      const playedTogether = eventPlayerInEvent ? true : await prisma.gameParticipant.findFirst({
        where: {
          eventPlayer: { userId: existingUser.id },
          status: "active",
          archivedAt: null,
          game: { participants: { some: { eventPlayer: { userId: session.user.id }, status: "active", archivedAt: null } } },
        },
        select: { id: true },
      });
      if (!playedTogether) return Response.json({ error: "Choose a player from this Event or someone you have played with." }, { status: 403 });
      const existingMembership = await prisma.seasonMembership.findUnique({ where: { seasonId_userId: { seasonId: season.id, userId: existingUser.id } } });
      if (existingMembership?.status === "withdrawn") return Response.json({ error: "This person has withdrawn from the Season and must rejoin before being proposed." }, { status: 409 });
      if (existingMembership?.crewId) return Response.json({ error: "This person is already assigned to a Crew." }, { status: 409 });
      return Response.json({ invited: false, registered: true, candidate: {
        membershipId: existingMembership?.id,
        eventPlayerId: eventPlayerInEvent?.id,
        userId: existingUser.id,
        name: existingUser.name,
      } });
    }
    const event = await prisma.event.findUnique({ where: { id: season.eventId }, select: { title: true, dateTime: true, location: true, timezone: true } });
    if (!event) return Response.json({ error: "Event not found." }, { status: 404 });
    const existingInvite = await prisma.crewProposalInvite.findFirst({ where: { seasonId: season.id, email, status: "pending" }, select: { id: true, token: true } });
    const invite = existingInvite ?? await prisma.crewProposalInvite.create({
      data: { seasonId: season.id, invitedByUserId: session.user.id, email, token: crypto.randomUUID() },
      select: { id: true, token: true },
    });
    const origin = `${request.headers.get("x-forwarded-proto") ?? "https"}://${request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "convocados.cabeda.dev"}`;
    try {
      await sendPlayerInviteToRegister(email, {
        eventTitle: event.title,
        dateTime: event.dateTime.toISOString(),
        location: event.location,
        eventUrl: `${origin}/events/${season.eventId}/seasons/${season.id}?crewInviteToken=${encodeURIComponent(invite.token)}`,
        inviterName: session.user.name ?? null,
        timezone: event.timezone,
      });
    } catch {
      if (!existingInvite) await prisma.crewProposalInvite.delete({ where: { id: invite.id } });
      return Response.json({ error: "The invitation could not be sent." }, { status: 502 });
    }
    return Response.json({ invited: true, email, token: invite.token }, { status: 202 });
  }

  // A crew's captain proposes player changes for that crew; the owner reviews them
  // like any other proposal (#1442). Captains act only on their own crew.
  if (body.action === "add" || body.action === "remove") {
    const kind = body.action;
    const crewId = typeof body.targetCrewId === "string" ? body.targetCrewId.trim() : "";
    const membershipIds = Array.isArray(body.membershipIds)
      ? body.membershipIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : null;
    if (!crewId) return Response.json({ error: "A crew is required." }, { status: 400 });
    if (!membershipIds || membershipIds.length === 0 || membershipIds.length > 5) {
      return Response.json({ error: "Select between 1 and 5 participants." }, { status: 400 });
    }
    const crew = await prisma.crew.findFirst({ where: { id: crewId, seasonId: season.id }, select: { id: true, name: true, captainMembershipId: true } });
    if (!crew) return Response.json({ error: "Crew not found in this Season." }, { status: 400 });
    if (crew.captainMembershipId !== proposerMembership.id) {
      return Response.json({ error: "Only this Crew's captain can propose a player change." }, { status: 403 });
    }
    if (kind === "remove" && membershipIds.includes(proposerMembership.id)) {
      return Response.json({ error: "A captain cannot propose to remove themselves." }, { status: 409 });
    }

    try {
      const proposal = await prisma.$transaction(async (tx) => {
        const memberships = await tx.seasonMembership.findMany({
          where: {
            id: { in: membershipIds },
            seasonId: season.id,
            status: "active",
            eventPlayer: { eventId: season.eventId },
            ...(kind === "add" ? { crewId: null } : { crewId: crew.id }),
          },
          select: { id: true },
        });
        if (memberships.length !== membershipIds.length) {
          throw new ProposalInputError(409, kind === "add"
            ? "Only active, unassigned participants can be added to a Crew."
            : "Only participants of this Crew can be removed.");
        }
        return tx.crewProposal.create({
          data: {
            seasonId: season.id,
            kind,
            targetCrewId: crew.id,
            proposerMembershipId: proposerMembership.id,
            name: crew.name,
            members: { create: membershipIds.map((seasonMembershipId) => ({ seasonMembershipId, action: kind })) },
          },
          include: proposalInclude,
        });
      });
      return Response.json({ proposal: serializeProposal(proposal) }, { status: 201 });
    } catch (error) {
      if (error instanceof ProposalInputError) return Response.json({ error: error.message }, { status: error.status });
      throw error;
    }
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 50) return Response.json({ error: "Crew names must be between 1 and 50 characters." }, { status: 400 });
  const memberInputs = parseMemberInputs(body);
  if (!memberInputs) return Response.json({ error: "members must be an array." }, { status: 400 });
  if (memberInputs.length < 3 || memberInputs.length > 5) return Response.json({ error: "Each Crew must contain between 3 and 5 participants." }, { status: 400 });

  try {
    const proposal = await prisma.$transaction(async (tx) => {
      const membershipIds = await resolveProposalMemberships(tx, season.eventId, season.id, session.user.id, memberInputs);
      if (new Set(membershipIds).size !== membershipIds.length) throw new ProposalInputError(400, "A participant cannot be selected more than once.");
      if (!membershipIds.includes(proposerMembership.id)) throw new ProposalInputError(400, "The proposer must be included in the Crew.");

      const selectedMemberships = await tx.seasonMembership.findMany({
        where: { id: { in: membershipIds }, seasonId: season.id, status: "active", eventPlayer: { eventId: season.eventId } },
        select: { id: true, crewId: true },
      });
      if (selectedMemberships.length !== membershipIds.length) throw new ProposalInputError(400, "Only active Season participants from this Event can be selected.");
      if (selectedMemberships.some((membership) => membership.crewId)) throw new ProposalInputError(409, "Participants already assigned to a Crew cannot be proposed.");

      const [existingCrews, existingProposal, overlappingProposal] = await Promise.all([
        tx.crew.findMany({ where: { seasonId: season.id }, select: { id: true, name: true } }),
        // Kind-scoped: a captain's add/remove (or a captain nomination) is neither
        // blocked by these guards nor allowed to block a member's create proposal.
        tx.crewProposal.findFirst({ where: { seasonId: season.id, proposerMembershipId: proposerMembership.id, kind: "create", status: "pending" }, select: { id: true } }),
        tx.crewProposalMember.findFirst({ where: { seasonMembershipId: { in: membershipIds }, proposal: { seasonId: season.id, kind: "create", status: "pending" } }, select: { id: true } }),
      ]);
      if (existingCrews.some((crew) => crew.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new ProposalInputError(409, "A Crew with this name already exists.");
      if (existingProposal) throw new ProposalInputError(409, "You already have a pending Crew proposal.");
      if (overlappingProposal) throw new ProposalInputError(409, "One or more participants are already in a pending Crew proposal.");

      return tx.crewProposal.create({
        data: { seasonId: season.id, proposerMembershipId: proposerMembership.id, name, members: { create: membershipIds.map((seasonMembershipId) => ({ seasonMembershipId })) } },
        include: proposalInclude,
      });
    });
    return Response.json({ proposal: serializeProposal(proposal) }, { status: 201 });
  } catch (error) {
    if (error instanceof ProposalInputError) return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return Response.json({ error: "A Crew proposal member already exists." }, { status: 409 });
    throw error;
  }
};
