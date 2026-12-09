import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../lib/db.server";
import { resetApiRateLimitStore } from "../lib/apiRateLimit.server";
import { validateTeams, removePlayerFromTeams, addPlayerToTeams, autoRandomizeIfFull } from "~/lib/teamFormation.server";
import { PUT as saveTeamNames } from "~/pages/api/events/[id]/team-names";

function putCtx(params: Record<string, string>, body: unknown) {
  const request = new Request("http://localhost/api/test", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { request, params } as any;
}

// Helper to create test user
async function seedUser(email: string, name: string) {
  return prisma.user.create({
    data: { id: `test-${email}`, email, name, role: "user" },
  });
}

// Helper to create test event
async function seedEvent(opts: { ownerId?: string; balanced?: boolean; maxPlayers?: number } = {}) {
  return prisma.event.create({
    data: {
      title: "Test Event",
      location: "Test Location",
      dateTime: new Date(Date.now() + 86400_000),
      maxPlayers: opts.maxPlayers ?? 10,
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      balanced: opts.balanced ?? false,
      ownerId: opts.ownerId,
    },
  });
}

async function seedTeams(eventId: string, teamANames: string[], teamBNames: string[]) {
  const teamA = await prisma.teamResult.create({
    data: {
      name: "Ninjas",
      eventId,
      members: { create: teamANames.map((name, i) => ({ name, order: i })) },
    },
  });
  const teamB = await prisma.teamResult.create({
    data: {
      name: "Gunas",
      eventId,
      members: { create: teamBNames.map((name, i) => ({ name, order: i })) },
    },
  });
  return [teamA, teamB];
}

describe("Team Consistency: Preventing Bench Players in Active Teams", () => {
  beforeEach(async () => {
    await prisma.teamMember.deleteMany();
    await prisma.teamResult.deleteMany();
    await prisma.player.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
    await resetApiRateLimitStore();
  });

  it("should only include active players (first maxPlayers) in randomization", async () => {
    const event = await seedEvent();

    // Create 12 players (10 active + 2 bench)
    for (let i = 0; i < 12; i++) {
      await prisma.player.create({
        data: { name: `Player ${i}`, eventId: event.id, order: i },
      });
    }

    // Simulate the randomize endpoint logic: get first maxPlayers players
    const players = await prisma.player.findMany({
      where: { eventId: event.id },
      orderBy: { order: "asc" },
      take: event.maxPlayers,
    });

    // Should have exactly 10 players
    expect(players).toHaveLength(10);

    // Should only have players with order 0-9
    expect(players.every(p => p.order < 10)).toBe(true);

    // Should not have bench players (order >= 10)
    expect(players.find(p => p.order >= 10)).toBeUndefined();
    expect(players.find(p => p.name === "Player 10")).toBeUndefined();
    expect(players.find(p => p.name === "Player 11")).toBeUndefined();
  });

  it("should include claimed player in team generation", async () => {
    const user = await seedUser("test@test.com", "Claimed User");
    const event = await seedEvent();

    // Create 9 anonymous players (order 0-8)
    for (let i = 0; i < 9; i++) {
      await prisma.player.create({
        data: { name: `Player ${i}`, eventId: event.id, order: i },
      });
    }

    // Create 1 claimed player (order 9)
    await prisma.player.create({
      data: { name: "Claimed User", eventId: event.id, order: 9, userId: user.id },
    });

    // Create 2 bench players (order 10-11)
    for (let i = 0; i < 2; i++) {
      await prisma.player.create({
        data: { name: `Bench ${i}`, eventId: event.id, order: 10 + i },
      });
    }

    // Simulate randomize logic
    const players = await prisma.player.findMany({
      where: { eventId: event.id },
      orderBy: { order: "asc" },
      take: event.maxPlayers,
    });

    // Should have exactly 10 players
    expect(players).toHaveLength(10);

    // Claimed player should be included
    const claimedPlayer = players.find(p => p.userId === user.id);
    expect(claimedPlayer).toBeDefined();
    expect(claimedPlayer?.name).toBe("Claimed User");
    expect(claimedPlayer?.order).toBe(9);

    // Bench players should be excluded
    expect(players.find(p => p.order >= 10)).toBeUndefined();
  });

  it("should detect bench players in existing teams", async () => {
    const event = await seedEvent();

    // Create 12 players
    const players = [];
    for (let i = 0; i < 12; i++) {
      const p = await prisma.player.create({
        data: { name: `Player ${i}`, eventId: event.id, order: i },
      });
      players.push(p);
    }

    // Create teams with a bench player included (simulating the bug)
    await prisma.teamResult.createMany({
      data: [
        { name: "Ninjas", eventId: event.id },
        { name: "Gunas", eventId: event.id },
      ],
    });

    const teams = await prisma.teamResult.findMany({ where: { eventId: event.id } });
    for (const team of teams) {
      const teamPlayers = team.name === "Ninjas"
        ? [players[0], players[1], players[2], players[3], players[10]] // Includes bench player (order 10)
        : [players[4], players[5], players[6], players[7], players[8]];

      await prisma.teamMember.createMany({
        data: teamPlayers.map((p, i) => ({
          name: p.name,
          order: i,
          teamResultId: team.id,
        })),
      });
    }

    // Check for bench players in teams (simulating reset-player-order validation)
    const activePlayerNames = new Set(players.slice(0, 10).map(p => p.name));
    const existingTeams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: true },
    });

    const hasBenchPlayersInTeams = existingTeams.some(team =>
      team.members.some(member => !activePlayerNames.has(member.name))
    );

    expect(hasBenchPlayersInTeams).toBe(true);
  });

  it("should validate team membership contains only active players", async () => {
    const event = await seedEvent();

    // Create 10 active players
    for (let i = 0; i < 10; i++) {
      await prisma.player.create({
        data: { name: `Active${i}`, eventId: event.id, order: i },
      });
    }

    // Create valid teams with only active players
    await prisma.teamResult.createMany({
      data: [
        { name: "Ninjas", eventId: event.id },
        { name: "Gunas", eventId: event.id },
      ],
    });

    const teams = await prisma.teamResult.findMany({ where: { eventId: event.id } });
    for (const team of teams) {
      const teamPlayers = team.name === "Ninjas"
        ? ["Active0", "Active1", "Active2", "Active3", "Active4"]
        : ["Active5", "Active6", "Active7", "Active8", "Active9"];

      await prisma.teamMember.createMany({
        data: teamPlayers.map((name, i) => ({
          name,
          order: i,
          teamResultId: team.id,
        })),
      });
    }

    // Validate: all team members should be active players
    const allPlayers = await prisma.player.findMany({
      where: { eventId: event.id },
      orderBy: { order: "asc" },
    });
    const activePlayerNames = new Set(allPlayers.slice(0, 10).map(p => p.name));
    const existingTeams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: true },
    });

    for (const team of existingTeams) {
      for (const member of team.members) {
        expect(activePlayerNames.has(member.name)).toBe(true);
      }
    }
  });
});

describe("Team Roster Mutations: Minimal Movements", () => {
  beforeEach(async () => {
    await prisma.teamMember.deleteMany();
    await prisma.teamResult.deleteMany();
    await prisma.playerRating.deleteMany();
    await prisma.player.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
    await resetApiRateLimitStore();
  });

  it("removePlayerFromTeams with bench promotion re-draws the active roster", async () => {
    const event = await seedEvent();

    // 11 players: 10 active + 1 bench
    for (let i = 0; i < 11; i++) {
      await prisma.player.create({
        data: { name: `P${i}`, eventId: event.id, order: i },
      });
    }

    // Teams: Ninjas=[P0,P1,P2,P3,P4], Gunas=[P5,P6,P7,P8,P9]
    await seedTeams(event.id, ["P0", "P1", "P2", "P3", "P4"], ["P5", "P6", "P7", "P8", "P9"]);

    // P3 leaves, P10 (bench) promoted → the draw is re-run over the new
    // active roster (not slot-filled into P3's old team).
    await removePlayerFromTeams(event.id, "P3", "P10");

    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: { orderBy: { order: "asc" } } },
    });

    const ninjas = teams.find(t => t.name === "Ninjas")!;
    const gunas = teams.find(t => t.name === "Gunas")!;

    // Leaver is gone, promoted player is on the pitch
    const allNames = [...ninjas.members, ...gunas.members].map(m => m.name);
    expect(allNames).not.toContain("P3");
    expect(allNames).toContain("P10");
    // Re-draw covers exactly the new active roster, evenly split
    expect(allNames.sort()).toEqual(["P0", "P1", "P10", "P2", "P4", "P5", "P6", "P7", "P8", "P9"]);
    expect(ninjas.members).toHaveLength(5);
    expect(gunas.members).toHaveLength(5);
  });

  it("removePlayerFromTeams with no bench keeps team short", async () => {
    const event = await seedEvent();

    for (let i = 0; i < 10; i++) {
      await prisma.player.create({
        data: { name: `P${i}`, eventId: event.id, order: i },
      });
    }

    await seedTeams(event.id, ["P0", "P1", "P2", "P3", "P4"], ["P5", "P6", "P7", "P8", "P9"]);

    // P3 leaves, no bench player
    await removePlayerFromTeams(event.id, "P3");

    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: { orderBy: { order: "asc" } } },
    });

    const ninjas = teams.find(t => t.name === "Ninjas")!;
    const gunas = teams.find(t => t.name === "Gunas")!;

    // Ninjas should have 4 players (P3 removed, no replacement)
    expect(ninjas.members).toHaveLength(4);
    expect(ninjas.members.map(m => m.name)).not.toContain("P3");
    // Gunas unchanged
    expect(gunas.members).toHaveLength(5);
  });

  it("validateTeams removes bench players from teams without clearing valid members", async () => {
    const event = await seedEvent();

    // 12 players: 10 active + 2 bench
    for (let i = 0; i < 12; i++) {
      await prisma.player.create({
        data: { name: `P${i}`, eventId: event.id, order: i },
      });
    }

    // Teams with a bench player (P10) incorrectly in Ninjas
    await seedTeams(event.id, ["P0", "P1", "P2", "P3", "P10"], ["P5", "P6", "P7", "P8", "P9"]);

    const cleared = await validateTeams(event.id, event.maxPlayers);
    expect(cleared).toBe(true);

    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: { orderBy: { order: "asc" } } },
    });

    const ninjas = teams.find(t => t.name === "Ninjas")!;
    const gunas = teams.find(t => t.name === "Gunas")!;

    // P10 should be removed, valid members kept
    expect(ninjas.members.map(m => m.name)).not.toContain("P10");
    expect(ninjas.members.map(m => m.name)).toEqual(expect.arrayContaining(["P0", "P1", "P2", "P3"]));
    // Gunas unchanged
    expect(gunas.members).toHaveLength(5);
  });

  it("validateTeams returns false when all team members are valid", async () => {
    const event = await seedEvent();

    for (let i = 0; i < 10; i++) {
      await prisma.player.create({
        data: { name: `P${i}`, eventId: event.id, order: i },
      });
    }

    await seedTeams(event.id, ["P0", "P1", "P2", "P3", "P4"], ["P5", "P6", "P7", "P8", "P9"]);

    const cleared = await validateTeams(event.id, event.maxPlayers);
    expect(cleared).toBe(false);

    // Teams should be untouched
    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: true },
    });
    expect(teams[0].members).toHaveLength(5);
    expect(teams[1].members).toHaveLength(5);
  });

  it("removePlayerFromTeams with balanced event swaps promoted player to better team for ELO", async () => {
    const event = await seedEvent({ balanced: true });

    // Create 11 players with ratings
    for (let i = 0; i < 11; i++) {
      await prisma.player.create({
        data: { name: `P${i}`, eventId: event.id, order: i },
      });
    }

    // Ninjas: P0(1500), P1(1400), P2(1300), P3(1200), P4(1100) = total 6500
    // Gunas: P5(900), P6(800), P7(700), P8(600), P9(500) = total 3500
    // Gap = 3000
    const ratings = [1500, 1400, 1300, 1200, 1100, 900, 800, 700, 600, 500, 1000];
    for (let i = 0; i < 11; i++) {
      await prisma.playerRating.create({
        data: { eventId: event.id, name: `P${i}`, rating: ratings[i] },
      });
    }

    await seedTeams(event.id, ["P0", "P1", "P2", "P3", "P4"], ["P5", "P6", "P7", "P8", "P9"]);

    // P4 (1100) leaves Ninjas, P10 (1000) promoted
    // Full rebalance: P10(1000) joins the pool, balanceTeams redistributes optimally.
    // The exact placement depends on the algorithm but both teams should have 5 players
    // and the ELO gap should be minimized.
    await removePlayerFromTeams(event.id, "P4", "P10");

    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: { orderBy: { order: "asc" } } },
    });

    const ninjas = teams.find(t => t.name === "Ninjas")!;
    const gunas = teams.find(t => t.name === "Gunas")!;

    // Both teams should still have 5 players
    expect(ninjas.members).toHaveLength(5);
    expect(gunas.members).toHaveLength(5);

    // P4 should not be on any team (removed)
    expect(ninjas.members.map(m => m.name)).not.toContain("P4");
    expect(gunas.members.map(m => m.name)).not.toContain("P4");

    // P10 should be on one of the teams
    const allNames = [...ninjas.members, ...gunas.members].map(m => m.name);
    expect(allNames).toContain("P10");
  });

  it("removePlayerFromTeams with balanced event does NOT swap when it wouldn't improve balance", async () => {
    const event = await seedEvent({ balanced: true });

    // Create 11 players
    for (let i = 0; i < 11; i++) {
      await prisma.player.create({
        data: { name: `P${i}`, eventId: event.id, order: i },
      });
    }

    // Balanced teams: Ninjas and Gunas have similar ELO
    // Ninjas: P0(1000), P1(1000), P2(1000), P3(1000), P4(1000) = 5000
    // Gunas: P5(1000), P6(1000), P7(1000), P8(1000), P9(1000) = 5000
    // P10 (bench) also 1000
    for (let i = 0; i < 11; i++) {
      await prisma.playerRating.create({
        data: { eventId: event.id, name: `P${i}`, rating: 1000 },
      });
    }

    await seedTeams(event.id, ["P0", "P1", "P2", "P3", "P4"], ["P5", "P6", "P7", "P8", "P9"]);

    // P4 leaves Ninjas, P10 promoted — all equal ratings, full rebalance runs.
    // Since all ratings are equal, both teams should have 5 players.
    await removePlayerFromTeams(event.id, "P4", "P10");

    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: { orderBy: { order: "asc" } } },
    });

    const ninjas = teams.find(t => t.name === "Ninjas")!;
    const gunas = teams.find(t => t.name === "Gunas")!;

    // Both teams should have 5 players
    expect(ninjas.members).toHaveLength(5);
    expect(gunas.members).toHaveLength(5);

    // P10 should be on one of the teams
    const allNames = [...ninjas.members, ...gunas.members].map(m => m.name);
    expect(allNames).toContain("P10");
    expect(allNames).not.toContain("P4");
  });

  it("removePlayerFromTeams without balanced flag re-draws randomly (no ELO influence)", async () => {
    const event = await seedEvent({ balanced: false });

    for (let i = 0; i < 11; i++) {
      await prisma.player.create({
        data: { name: `P${i}`, eventId: event.id, order: i },
      });
    }

    // Heavily skewed ratings — but balanced is off, so the re-draw must not
    // cluster high/low ELO: placement comes from Randomize, not balanceTeams.
    const ratings = [1500, 1400, 1300, 1200, 1100, 900, 800, 700, 600, 500, 1000];
    for (let i = 0; i < 11; i++) {
      await prisma.playerRating.create({
        data: { eventId: event.id, name: `P${i}`, rating: ratings[i] },
      });
    }

    await seedTeams(event.id, ["P0", "P1", "P2", "P3", "P4"], ["P5", "P6", "P7", "P8", "P9"]);

    // P4 leaves, P10 promoted — non-balanced events re-draw with Randomize
    await removePlayerFromTeams(event.id, "P4", "P10");

    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: { orderBy: { order: "asc" } } },
    });

    const ninjas = teams.find(t => t.name === "Ninjas")!;
    const gunas = teams.find(t => t.name === "Gunas")!;

    // Full re-draw of the new active roster: leaver gone, promoted placed
    const allNames = [...ninjas.members, ...gunas.members].map(m => m.name);
    expect(allNames).not.toContain("P4");
    expect(allNames).toContain("P10");
    expect(allNames.sort()).toEqual(["P0", "P1", "P10", "P2", "P3", "P5", "P6", "P7", "P8", "P9"]);
    expect(ninjas.members).toHaveLength(5);
    expect(gunas.members).toHaveLength(5);
  });

  it("addPlayerToTeams with balanced event full-rebalances when player is in active range", async () => {
    const event = await seedEvent({ balanced: true });

    for (let i = 0; i < 10; i++) {
      await prisma.player.create({
        data: { name: `P${i}`, eventId: event.id, order: i },
      });
    }
    // Skewed ratings: Ninjas strong, Gunas weak → rebalance should redistribute
    const ratings = [1500, 1400, 1300, 1200, 1100, 900, 800, 700, 600, 500];
    for (let i = 0; i < 10; i++) {
      await prisma.playerRating.create({
        data: { eventId: event.id, name: `P${i}`, rating: ratings[i] },
      });
    }

    await seedTeams(event.id, ["P0", "P1", "P2", "P3", "P4"], ["P5", "P6", "P7", "P8", "P9"]);

    // Add an active-range player (order < maxPlayers) → triggers full rebalance
    await addPlayerToTeams(event.id, "P3");

    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: { orderBy: { order: "asc" } } },
    });
    expect(teams).toHaveLength(2);
    for (const t of teams) {
      expect(t.members).toHaveLength(5);
    }
  });

  it("addPlayerToTeams with balanced event never draws a bench player onto the pitch", async () => {
    const event = await seedEvent({ balanced: true, maxPlayers: 10 });

    for (let i = 0; i < 12; i++) {
      await prisma.player.create({
        data: { name: `P${i}`, eventId: event.id, order: i },
      });
    }
    for (let i = 0; i < 12; i++) {
      await prisma.playerRating.create({
        data: { eventId: event.id, name: `P${i}`, rating: 1000 },
      });
    }
    await seedTeams(event.id, ["P0", "P1", "P2", "P3", "P4"], ["P5", "P6", "P7", "P8", "P9"]);

    // Bench player (order >= maxPlayers) → never drawn onto the pitch
    await addPlayerToTeams(event.id, "P11");

    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: { orderBy: { order: "asc" } } },
    });
    // P11 is outside the active slice, so no team absorbs them: the draw stays
    // 5/5. Appending a bench player here used to yield 5/6 — a team carrying
    // more members than its formation has slots, i.e. the teams panel showing
    // a formation label that contradicts the split. That state is the bug this
    // invariant forbids, so the old [5, 6] expectation is deliberately gone.
    const counts = teams.map(t => t.members.length).sort();
    expect(counts).toEqual([5, 5]);
    const allNames = teams.flatMap(t => t.members.map(m => m.name));
    expect(allNames).not.toContain("P11");
  });

  it("addPlayerToTeams is a no-op when no teams exist yet", async () => {
    const event = await seedEvent({ balanced: true });
    await prisma.player.create({ data: { name: "P0", eventId: event.id, order: 0 } });

    // No teamResults → addPlayerToTeams returns without creating anything
    await addPlayerToTeams(event.id, "P0");
    const teams = await prisma.teamResult.findMany({ where: { eventId: event.id } });
    expect(teams).toHaveLength(0);
  });

  it("renaming both teams also renames the stored TeamResult labels", async () => {
    const event = await seedEvent({ balanced: true });
    await seedTeams(event.id, ["P0", "P1"], ["P2", "P3"]);

    const res = await saveTeamNames(putCtx({ id: event.id }, { teamOneName: "Eagles", teamTwoName: "Lions" }));
    expect(res.status).toBe(200);

    // The Event labels and the TeamResult rows must carry the same names:
    // the balanced rebalance keys its draw by Event labels and writes members
    // back by TeamResult name.
    const stored = await prisma.teamResult.findMany({ where: { eventId: event.id } });
    expect(stored.map((t) => t.name)).toEqual(["Eagles", "Lions"]);
  });

  it("a rebalance after renaming both teams keeps both lineups intact", async () => {
    const event = await seedEvent({ balanced: true, maxPlayers: 10 });

    for (let i = 0; i < 10; i++) {
      await prisma.player.create({ data: { name: `P${i}`, eventId: event.id, order: i } });
      await prisma.playerRating.create({ data: { eventId: event.id, name: `P${i}`, rating: 1000 } });
    }
    await seedTeams(event.id, ["P0", "P1", "P2", "P3", "P4"], ["P5", "P6", "P7", "P8", "P9"]);

    await saveTeamNames(putCtx({ id: event.id }, { teamOneName: "Eagles", teamTwoName: "Lions" }));

    // Membership change → full rebalance on the renamed event
    await addPlayerToTeams(event.id, "P3");

    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: { orderBy: { order: "asc" } } },
    });
    expect(teams.map((t) => t.name)).toEqual(["Eagles", "Lions"]);
    expect(teams).toHaveLength(2);
    for (const t of teams) {
      expect(t.members).toHaveLength(5);
    }
    const all = teams.flatMap((t) => t.members.map((m) => m.name)).sort();
    expect(all).toEqual(
      ["P0", "P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8", "P9"].sort(),
    );
  });

  it("rebalance still fills both lineups when TeamResult labels lag a legacy rename", async () => {
    const event = await seedEvent({ balanced: true, maxPlayers: 10 });

    for (let i = 0; i < 10; i++) {
      await prisma.player.create({ data: { name: `P${i}`, eventId: event.id, order: i } });
      await prisma.playerRating.create({ data: { eventId: event.id, name: `P${i}`, rating: 1000 } });
    }
    await seedTeams(event.id, ["P0", "P1", "P2", "P3", "P4"], ["P5", "P6", "P7", "P8", "P9"]);

    // Pre-fix renames touched only the Event: rows keep the old labels.
    await prisma.event.update({
      where: { id: event.id },
      data: { teamOneName: "Eagles", teamTwoName: "Lions" },
    });

    await addPlayerToTeams(event.id, "P3");

    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: { orderBy: { order: "asc" } } },
    });
    expect(teams).toHaveLength(2);
    for (const t of teams) {
      expect(t.members).toHaveLength(5);
    }
    const all = teams.flatMap((t) => t.members.map((m) => m.name)).sort();
    expect(all).toEqual(
      ["P0", "P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8", "P9"].sort(),
    );
  });

  it("rebalance keeps both lineups when a stale row label equals the other side's name", async () => {
    const event = await seedEvent({ balanced: true, maxPlayers: 10 });

    for (let i = 0; i < 10; i++) {
      await prisma.player.create({ data: { name: `P${i}`, eventId: event.id, order: i } });
      await prisma.playerRating.create({ data: { eventId: event.id, name: `P${i}`, rating: 1000 } });
    }
    // Rows: team one "Ninjas", team two "Gunas".
    await seedTeams(event.id, ["P0", "P1", "P2", "P3", "P4"], ["P5", "P6", "P7", "P8", "P9"]);

    // Legacy drift: the Event's team ONE label matches no row, while its team
    // TWO label ("Ninjas") equals the stale label on the TEAM ONE row. A
    // name-first lookup therefore hands both drawn sides to the same row.
    await prisma.event.update({
      where: { id: event.id },
      data: { teamOneName: "Eagles", teamTwoName: "Ninjas" },
    });

    await addPlayerToTeams(event.id, "P3");

    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: { orderBy: { order: "asc" } } },
    });
    expect(teams).toHaveLength(2);
    for (const t of teams) {
      expect(t.members).toHaveLength(5);
    }
    const all = teams.flatMap((t) => t.members.map((m) => m.name)).sort();
    expect(all).toEqual(
      ["P0", "P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8", "P9"].sort(),
    );
  });

  it("renaming both teams to the same name still keeps both lineups intact", async () => {
    const event = await seedEvent({ balanced: true, maxPlayers: 10 });

    for (let i = 0; i < 10; i++) {
      await prisma.player.create({ data: { name: `P${i}`, eventId: event.id, order: i } });
      await prisma.playerRating.create({ data: { eventId: event.id, name: `P${i}`, rating: 1000 } });
    }
    await seedTeams(event.id, ["P0", "P1", "P2", "P3", "P4"], ["P5", "P6", "P7", "P8", "P9"]);

    // The rename route accepts identical labels (nothing validates them apart),
    // and now writes them onto both rows: both drawn sides then name-match the
    // same row and the other lineup empties.
    await saveTeamNames(putCtx({ id: event.id }, { teamOneName: "Lions", teamTwoName: "Lions" }));

    await addPlayerToTeams(event.id, "P3");

    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: { orderBy: { order: "asc" } } },
    });
    expect(teams).toHaveLength(2);
    for (const t of teams) {
      expect(t.members).toHaveLength(5);
    }
    const all = teams.flatMap((t) => t.members.map((m) => m.name)).sort();
    expect(all).toEqual(
      ["P0", "P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8", "P9"].sort(),
    );
  });
});

describe("Balanced draw keeps the teams the same where it can", () => {
  beforeEach(async () => {
    await prisma.teamMember.deleteMany();
    await prisma.teamResult.deleteMany();
    await prisma.gameHistory.deleteMany();
    await prisma.playerRating.deleteMany();
    await prisma.player.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
    await resetApiRateLimitStore();
  });

  async function seedRoster(eventId: string, ratings: number[]) {
    for (const [i, rating] of ratings.entries()) {
      await prisma.player.create({ data: { name: `P${i}`, eventId, order: i } });
      await prisma.playerRating.create({ data: { eventId, name: `P${i}`, rating } });
    }
  }

  const lineup = async (eventId: string) => {
    const teams = await prisma.teamResult.findMany({ where: { eventId }, include: { members: true } });
    const names = (team: string) => teams.find((t) => t.name === team)!.members.map((m) => m.name).sort();
    return { ninjas: names("Ninjas"), gunas: names("Gunas") };
  };

  it("a leave with a bench promotion keeps every remaining player on their side when it stays even", async () => {
    const event = await seedEvent({ balanced: true });
    await seedRoster(event.id, Array.from({ length: 11 }, () => 1000));
    await seedTeams(event.id, ["P0", "P1", "P2", "P3", "P4"], ["P5", "P6", "P7", "P8", "P9"]);

    await removePlayerFromTeams(event.id, "P4", "P10");

    const { ninjas, gunas } = await lineup(event.id);
    expect(ninjas).toEqual(["P0", "P1", "P10", "P2", "P3"]); // P10 takes the leaver's side
    expect(gunas).toEqual(["P5", "P6", "P7", "P8", "P9"]);
  });

  it("keeps each lineup in its own row when only one team was renamed", async () => {
    const event = await seedEvent({ balanced: true });
    await seedRoster(event.id, Array.from({ length: 11 }, () => 1000));
    // Row one carries a stale label; row two already carries the Event's team-one name.
    await prisma.teamResult.create({ data: { name: "Old Name", eventId: event.id, members: { create: ["P0", "P1", "P2", "P3", "P4"].map((name, order) => ({ name, order })) } } });
    await prisma.teamResult.create({ data: { name: "Ninjas", eventId: event.id, members: { create: ["P5", "P6", "P7", "P8", "P9"].map((name, order) => ({ name, order })) } } });

    await removePlayerFromTeams(event.id, "P4", "P10");

    const rows = await prisma.teamResult.findMany({ where: { eventId: event.id }, include: { members: true }, orderBy: { id: "asc" } });
    expect(rows[0].members.map((m) => m.name).sort()).toEqual(["P0", "P1", "P10", "P2", "P3"]);
    expect(rows[1].members.map((m) => m.name).sort()).toEqual(["P5", "P6", "P7", "P8", "P9"]);
  });

  it("the first draw of a new week starts from last week's teams", async () => {
    const event = await seedEvent({ balanced: true, maxPlayers: 4 });
    await seedRoster(event.id, [1000, 1000, 1000, 1000]);
    await prisma.gameHistory.create({
      data: {
        eventId: event.id, dateTime: new Date(Date.now() - 7 * 86400_000), status: "played",
        scoreOne: 1, scoreTwo: 0, teamOneName: "Ninjas", teamTwoName: "Gunas",
        teamsSnapshot: JSON.stringify([
          { team: "Ninjas", players: [{ name: "P0", order: 0 }, { name: "P3", order: 1 }] },
          { team: "Gunas", players: [{ name: "P1", order: 0 }, { name: "P2", order: 1 }] },
        ]),
      },
    });

    await autoRandomizeIfFull(event.id, 4);

    expect(await lineup(event.id)).toEqual({ ninjas: ["P0", "P3"], gunas: ["P1", "P2"] });
  });

  it("skips a later played occurrence with no lineup when seeding the first draw", async () => {
    const event = await seedEvent({ balanced: true, maxPlayers: 4 });
    await seedRoster(event.id, [1000, 1000, 1000, 1000]);
    const snapshot = [{ team: "Ninjas", players: [{ name: "P0", order: 0 }, { name: "P3", order: 1 }] }, { team: "Gunas", players: [{ name: "P1", order: 0 }, { name: "P2", order: 1 }] }];
    await prisma.gameHistory.create({ data: { eventId: event.id, dateTime: new Date(Date.now() - 7 * 86400_000), status: "played", scoreOne: 1, scoreTwo: 0, teamOneName: "Ninjas", teamTwoName: "Gunas", teamsSnapshot: JSON.stringify(snapshot) } });
    // Backfilled played occurrence whose Game has no team assignment.
    const dateTime = new Date(Date.now() - 2 * 86400_000);
    await prisma.gameHistory.create({ data: { eventId: event.id, dateTime, status: "played", scoreOne: 1, scoreTwo: 0, teamOneName: "Ninjas", teamTwoName: "Gunas" } });
    await prisma.game.create({ data: { eventId: event.id, dateTime, status: "played", scoreOne: 1, scoreTwo: 0 } });

    await autoRandomizeIfFull(event.id, 4);

    expect(await lineup(event.id)).toEqual({ ninjas: ["P0", "P3"], gunas: ["P1", "P2"] });
  });
});
