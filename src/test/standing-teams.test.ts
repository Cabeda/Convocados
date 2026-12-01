import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { APIContext } from "astro";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { applyStandingTeamAction, StandingTeamError } from "~/lib/standingTeams.server";
import { GET as listTeams, POST as createTeam } from "~/pages/api/standing-teams/index";
import { GET as getTeam, PATCH as actOnTeam } from "~/pages/api/standing-teams/[teamId]";

const mockGetSession = vi.fn();
vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: (...args: unknown[]) => mockGetSession(...args),
  checkEventAdmin: async () => false,
}));
function context(params: Record<string, string>, method: string, body?: unknown) {
  const request = new Request("http://localhost/api/standing-teams", {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  return { request, params, url: new URL(request.url) } as unknown as APIContext;
}
const as = (userId: string | null) => mockGetSession.mockResolvedValue(userId ? { user: { id: userId } } : null);

async function seedUsers(count: number) {
  for (let index = 1; index <= count; index += 1) {
    await prisma.user.create({ data: { id: `team-user-${index}`, name: `Player ${index}`, email: `team-user-${index}@example.test` } });
  }
}
async function create(actor: string, name: unknown, memberUserIds?: unknown) {
  as(actor);
  const response = await createTeam(context({}, "POST", { name, memberUserIds }));
  return { response, body: await response.json() };
}
async function mutate(actor: string, teamId: string, body: unknown) {
  as(actor);
  const response = await actOnTeam(context({ teamId }, "PATCH", body));
  return { response, body: await response.json() };
}
beforeEach(async () => {
  await resetApiRateLimitStore();
  await prisma.standingTeamMember.deleteMany();
  await prisma.crew.deleteMany();
  await prisma.crewProposalMember.deleteMany();
  await prisma.crewProposal.deleteMany();
  await prisma.seasonMembership.deleteMany();
  await prisma.season.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.event.deleteMany();
  await prisma.standingTeam.deleteMany();
  await prisma.user.deleteMany();
  as(null);
});

afterEach(() => vi.restoreAllMocks());

describe("Standing teams", () => {
  it("keeps one identity across a rename, an addition and a removal, and lists only memberships", async () => {
    await seedUsers(4);
    const { response, body } = await create("team-user-1", "Night Owls", ["team-user-2", "team-user-3"]);
    expect(response.status).toBe(201);
    expect(body.team).toMatchObject({ name: "Night Owls", captainUserId: "team-user-1" });

    const renamed = await mutate("team-user-1", body.team.id, { action: "rename", name: "Early Owls" });
    expect(renamed.body.team).toMatchObject({ id: body.team.id, name: "Early Owls" });
    expect((await mutate("team-user-1", body.team.id, { action: "add", userId: "team-user-4" })).response.status).toBe(200);
    expect((await mutate("team-user-1", body.team.id, { action: "remove", userId: "team-user-2" })).response.status).toBe(200);

    as("team-user-3");
    const read = await getTeam(context({ teamId: body.team.id }, "GET"));
    expect((await read.json()).team.members.map((member: { userId: string }) => member.userId)).toEqual(["team-user-1", "team-user-3", "team-user-4"]);
    expect((await (await listTeams(context({}, "GET"))).json()).teams.map((team: { name: string }) => team.name)).toEqual(["Early Owls"]);
    expect(await prisma.standingTeam.count()).toBe(1);
  });

  it("rejects bad creation input before writing anything", async () => {
    await seedUsers(2);
    expect((await createTeam(context({}, "POST", { name: "No session" }))).status).toBe(401);
    expect((await listTeams(context({}, "GET"))).status).toBe(401);
    for (const [name, members] of [["", undefined], ["x".repeat(51), undefined], ["Ok", "team-user-2"], ["Ok", [123]], ["Ok", ["missing-user"]]]) {
      expect((await create("team-user-1", name, members)).response.status).toBe(400);
    }
    as("team-user-1");
    expect((await createTeam(context({}, "POST", "{not json"))).status).toBe(400);
    expect(await prisma.standingTeam.count()).toBe(0);
  });

  it("lets a member leave, and only the captain change anyone else", async () => {
    await seedUsers(5);
    const { body } = await create("team-user-1", "North", ["team-user-2", "team-user-3"]);
    const teamId = body.team.id;
    expect((await mutate("team-user-2", teamId, { action: "rename", name: "Hijack" })).response.status).toBe(403);
    expect((await mutate("team-user-2", teamId, { action: "add", userId: "team-user-4" })).response.status).toBe(403);
    expect((await mutate("team-user-2", teamId, { action: "remove", userId: "team-user-3" })).response.status).toBe(403);
    expect((await mutate("team-user-2", teamId, { action: "remove" })).response.status).toBe(400);
    expect((await mutate("team-user-2", teamId, { action: "leave" })).response.status).toBe(200);
    expect((await mutate("team-user-3", teamId, { action: "remove", userId: "team-user-3" })).response.status).toBe(200);

    expect((await mutate("team-user-1", teamId, { action: "add", userId: "missing-user" })).response.status).toBe(400);
    expect((await mutate("team-user-1", teamId, { action: "add", userId: "team-user-1" })).response.status).toBe(409);
    expect((await mutate("team-user-1", teamId, { action: "add", userId: "team-user-4" })).response.status).toBe(200);
    expect((await mutate("team-user-1", teamId, { action: "remove", userId: "team-user-5" })).response.status).toBe(404);
  });

  it("hands off the captaincy and lets a member claim a vacant team", async () => {
    await seedUsers(4);
    const { body } = await create("team-user-1", "North", ["team-user-2", "team-user-3"]);
    const teamId = body.team.id;
    expect((await mutate("team-user-2", teamId, { action: "handoff", userId: "team-user-3" })).response.status).toBe(403);
    expect((await mutate("team-user-1", teamId, { action: "handoff", userId: "team-user-4" })).response.status).toBe(404);
    const handed = await mutate("team-user-1", teamId, { action: "handoff", userId: "team-user-2" });
    expect(handed.body.team.captainUserId).toBe("team-user-2");
    expect((await mutate("team-user-1", teamId, { action: "claim" })).response.status).toBe(409);
    expect((await mutate("team-user-2", teamId, { action: "leave" })).response.status).toBe(200);
    expect((await mutate("team-user-4", teamId, { action: "claim" })).response.status).toBe(403);
    expect((await mutate("team-user-1", teamId, { action: "claim" })).response.status).toBe(200);
  });

  it("leaves exactly one captain when two members claim a vacant team at once", async () => {
    await seedUsers(3);
    const { body } = await create("team-user-1", "North", ["team-user-2", "team-user-3"]);
    const teamId = body.team.id;
    expect((await mutate("team-user-1", teamId, { action: "leave" })).response.status).toBe(200);

    // Hold both initial reads until each has loaded the vacant team, so the
    // claim that follows is the same read-then-write window two taps create.
    const realFindUnique = prisma.standingTeam.findUnique.bind(prisma.standingTeam);
    let arrivals = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const spy = vi.spyOn(prisma.standingTeam, "findUnique").mockImplementation((async (
      args: Parameters<typeof realFindUnique>[0],
    ) => {
      arrivals += 1;
      if (arrivals <= 2) {
        if (arrivals === 2) release();
        await gate;
      }
      return realFindUnique(args);
    }) as never);

    const results = await Promise.allSettled([
      applyStandingTeamAction(teamId, "team-user-2", { action: "claim" }),
      applyStandingTeamAction(teamId, "team-user-3", { action: "claim" }),
    ]);
    spy.mockRestore();

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(StandingTeamError);
    expect((rejected[0].reason as StandingTeamError).status).toBe(409);
    expect(await prisma.standingTeamMember.count({ where: { standingTeamId: teamId, captain: true } })).toBe(1);
  });

  it("rejects unknown teams, actions and malformed bodies", async () => {
    await seedUsers(2);
    const { body } = await create("team-user-1", "North", ["team-user-2"]);
    as(null);
    expect((await getTeam(context({ teamId: body.team.id }, "GET"))).status).toBe(401);
    expect((await actOnTeam(context({ teamId: body.team.id }, "PATCH", { action: "leave" }))).status).toBe(401);
    as("team-user-2");
    expect((await getTeam(context({ teamId: "missing" }, "GET"))).status).toBe(404);
    expect((await mutate("team-user-1", "missing", { action: "leave" })).response.status).toBe(404);
    as("team-user-1");
    expect((await actOnTeam(context({ teamId: body.team.id }, "PATCH", "{bad"))).status).toBe(400);
    expect((await actOnTeam(context({ teamId: body.team.id }, "PATCH", { action: "explode" }))).status).toBe(400);
  });

  it("keeps a crew's roster frozen when the team changes afterwards", async () => {
    await seedUsers(3);
    const { body } = await create("team-user-1", "Night Owls", ["team-user-2", "team-user-3"]);
    const event = await prisma.event.create({
      data: { title: "Standing Event", location: "Pitch A", dateTime: new Date(Date.now() + 86400_000), ownerId: "team-user-1" },
    });
    const season = await prisma.season.create({
      data: { eventId: event.id, name: "Next Season", registrationOpensAt: new Date(Date.now() - 86400_000), registrationClosesAt: new Date(Date.now() + 86400_000) },
    });
    const memberships = [];
    for (const [index, userId] of ["team-user-2", "team-user-3"].entries()) {
      const player = await prisma.eventPlayer.create({ data: { eventId: event.id, name: `Player ${index + 2}`, userId } });
      memberships.push(await prisma.seasonMembership.create({ data: { seasonId: season.id, eventPlayerId: player.id, userId } }));
    }
    const crew = await prisma.crew.create({
      data: { seasonId: season.id, name: body.team.name, sortOrder: 0, standingTeamId: body.team.id, memberships: { connect: memberships.map((membership) => ({ id: membership.id })) } },
    });

    expect((await mutate("team-user-1", body.team.id, { action: "remove", userId: "team-user-3" })).response.status).toBe(200);
    const frozen = await prisma.crew.findUniqueOrThrow({ where: { id: crew.id }, include: { memberships: true } });
    expect(frozen).toMatchObject({ standingTeamId: body.team.id, name: "Night Owls" });
    expect(frozen.memberships).toHaveLength(2);
  });
});
