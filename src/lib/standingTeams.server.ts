import { prisma, type Prisma } from "~/lib/db.server";

export const standingTeamInclude = { members: { orderBy: { joinedAt: "asc" as const }, include: { user: { select: { id: true, name: true } } } } } as const;

type Team = Prisma.StandingTeamGetPayload<{ include: typeof standingTeamInclude }>;

export class StandingTeamError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}
export function standingTeamErrorResponse(error: unknown) {
  if (error instanceof StandingTeamError) return Response.json({ error: error.message }, { status: error.status });
  throw error;
}

export async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await request.json();
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch { return null; }
}

export function serializeStandingTeam(team: Team) {
  return { id: team.id, name: team.name, captainUserId: team.members.find((member) => member.captain)?.userId ?? null,
    members: team.members.map((member) => ({ userId: member.userId, name: member.user.name, captain: member.captain })) };
}

const NAME_MAX = 50;
function cleanName(value: unknown) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > NAME_MAX) throw new StandingTeamError(400, "Team names must be between 1 and 50 characters.");
  return name;
}

function requireUserId(value: unknown) {
  if (typeof value !== "string" || !value) throw new StandingTeamError(400, "userId is required.");
  return value;
}
async function loadTeam(teamId: string) {
  const team = await prisma.standingTeam.findUnique({ where: { id: teamId }, include: standingTeamInclude });
  if (!team) throw new StandingTeamError(404, "Standing team not found.");
  return team;
}

const memberOf = (team: Team, userId: string) => team.members.find((member) => member.userId === userId) ?? null;
function requireMember(team: Team, userId: string) {
  const member = memberOf(team, userId);
  if (!member) throw new StandingTeamError(403, "Only team members can do this.");
  return member;
}

function requireCaptain(team: Team, userId: string) {
  if (!memberOf(team, userId)?.captain) throw new StandingTeamError(403, "Only the captain can do this.");
}
export async function createStandingTeam(input: { actorUserId: string; name: unknown; memberUserIds?: unknown }) {
  const name = cleanName(input.name);
  if (input.memberUserIds !== undefined && !Array.isArray(input.memberUserIds)) {
    throw new StandingTeamError(400, "memberUserIds must be an array.");
  }
  const supplied = Array.isArray(input.memberUserIds) ? input.memberUserIds : [];
  const memberUserIds = supplied.filter((id): id is string => typeof id === "string" && id.length > 0);
  if (memberUserIds.length !== supplied.length) throw new StandingTeamError(400, "Member user IDs must be non-empty strings.");
  const userIds = [...new Set([input.actorUserId, ...memberUserIds])];
  const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true } });
  if (users.length !== userIds.length) throw new StandingTeamError(400, "Every member must have an account.");
  return serializeStandingTeam(await prisma.standingTeam.create({
    data: { name, members: { create: userIds.map((userId) => ({ userId, captain: userId === input.actorUserId })) } },
    include: standingTeamInclude,
  }));
}

export type StandingTeamAction =
  | { action: "rename"; name: unknown }
  | { action: "add"; userId: unknown }
  | { action: "remove"; userId: unknown }
  | { action: "leave" }
  | { action: "handoff"; userId: unknown }
  | { action: "claim" };

export async function applyStandingTeamAction(teamId: string, actorUserId: string, input: StandingTeamAction) {
  const team = await loadTeam(teamId);
  switch (input.action) {
    case "rename":
      requireCaptain(team, actorUserId);
      await prisma.standingTeam.update({ where: { id: teamId }, data: { name: cleanName(input.name) } });
      break;
    case "add": {
      requireCaptain(team, actorUserId);
      const userId = requireUserId(input.userId);
      if (!(await prisma.user.findUnique({ where: { id: userId }, select: { id: true } }))) {
        throw new StandingTeamError(400, "That person has no account.");
      }
      if (memberOf(team, userId)) throw new StandingTeamError(409, "This person is already on the team.");
      await prisma.standingTeamMember.create({ data: { standingTeamId: teamId, userId } });
      break;
    }
    case "remove": {
      const actor = requireMember(team, actorUserId);
      const userId = requireUserId(input.userId);
      if (!actor.captain && userId !== actorUserId) throw new StandingTeamError(403, "Only the captain can remove another member.");
      const target = memberOf(team, userId);
      if (!target) throw new StandingTeamError(404, "This person is not on the team.");
      await prisma.standingTeamMember.delete({ where: { id: target.id } });
      break;
    }
    case "leave":
      await prisma.standingTeamMember.delete({ where: { id: requireMember(team, actorUserId).id } });
      break;
    case "handoff": {
      const actor = requireMember(team, actorUserId);
      if (!actor.captain) throw new StandingTeamError(403, "Only the captain can hand off the captaincy.");
      const target = memberOf(team, requireUserId(input.userId));
      if (!target) throw new StandingTeamError(404, "The next captain must be a member.");
      await prisma.$transaction([
        prisma.standingTeamMember.updateMany({ where: { standingTeamId: teamId }, data: { captain: false } }),
        prisma.standingTeamMember.update({ where: { id: target.id }, data: { captain: true } }),
      ]);
      break;
    }
    case "claim": {
      const actor = requireMember(team, actorUserId);
      if (team.members.some((member) => member.captain)) throw new StandingTeamError(409, "This team already has a captain.");
      // The captain check and the write are one statement: two members who both
      // saw a vacant team cannot both become captain (#2011).
      const claimed = await prisma.standingTeamMember.updateMany({
        where: { id: actor.id, standingTeamId: teamId, standingTeam: { members: { none: { captain: true } } } },
        data: { captain: true },
      });
      if (claimed.count === 0) throw new StandingTeamError(409, "This team already has a captain.");
      break;
    }
    default:
      throw new StandingTeamError(400, "Unknown team action.");
  }
  return serializeStandingTeam(await loadTeam(teamId));
}
