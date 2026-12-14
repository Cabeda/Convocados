import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { processGame, recalculateAllRatings } from "~/lib/elo.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn(),
  checkOwnership: vi.fn(),
}));

vi.mock("~/lib/eventLog.server", () => ({
  logEvent: vi.fn().mockResolvedValue(undefined),
}));

// processGame mirrors the replay's games/W-D-L onto EventPlayer as a cache for
// the MCP/crew fallbacks. recalculateAllRatings deletes PlayerRating and replays,
// so that mirror must be zeroed first — otherwise a player dropped from a lineup
// keeps the games and wins the mirror wrote, with no PlayerRating left to correct it.

const eventId = "evt-counter-mirror";

const originalTeams = [
  { team: "Ninjas", players: [{ name: "Alice", order: 0 }] },
  { team: "Gunas", players: [{ name: "Bob", order: 0 }] },
];
const editedTeams = [
  { team: "Ninjas", players: [{ name: "Alice", order: 0 }] },
  { team: "Gunas", players: [{ name: "Charlie", order: 0 }] },
];

async function seedPlayers(...names: string[]) {
  for (const name of names) {
    await prisma.eventPlayer.create({ data: { eventId, name } });
  }
}

async function counters(name: string) {
  const row = await prisma.eventPlayer.findUnique({ where: { eventId_name: { eventId, name } } });
  return row ? { gamesPlayed: row.gamesPlayed, wins: row.wins, losses: row.losses } : null;
}

beforeEach(async () => {
  await prisma.gameHistory.deleteMany({ where: { eventId } });
  await prisma.playerRating.deleteMany({ where: { eventId } });
  await prisma.eventPlayer.deleteMany({ where: { eventId } });
  await prisma.event.deleteMany({ where: { id: eventId } });
  await prisma.event.create({ data: { id: eventId, title: "Counter mirror", location: "Test", dateTime: new Date() } });
  resetRateLimitStore();
  resetApiRateLimitStore();
  vi.clearAllMocks();
});

describe("EventPlayer counter mirror", () => {
  it("writes the replayed games and record onto EventPlayer", async () => {
    await seedPlayers("Alice", "Bob");
    const game = await prisma.gameHistory.create({
      data: {
        eventId,
        dateTime: new Date(),
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        scoreOne: 3,
        scoreTwo: 1,
        status: "played",
        teamsSnapshot: JSON.stringify(originalTeams),
      },
    });

    await processGame(eventId, game.id, originalTeams, 3, 1);

    expect(await counters("Alice")).toEqual({ gamesPlayed: 1, wins: 1, losses: 0 });
    expect(await counters("Bob")).toEqual({ gamesPlayed: 1, wins: 0, losses: 1 });
  });

  it("clears the counters of a player a lineup edit removed", async () => {
    await seedPlayers("Alice", "Bob", "Charlie");
    const game = await prisma.gameHistory.create({
      data: {
        eventId,
        dateTime: new Date(),
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
        scoreOne: 3,
        scoreTwo: 1,
        status: "played",
        teamsSnapshot: JSON.stringify(originalTeams),
      },
    });
    await processGame(eventId, game.id, originalTeams, 3, 1);
    expect(await counters("Bob")).toEqual({ gamesPlayed: 1, wins: 0, losses: 1 });

    // What PATCH /history/{id} does after rewriting the snapshot (auth-api.test.ts).
    await prisma.gameHistory.update({
      where: { id: game.id },
      data: { teamsSnapshot: JSON.stringify(editedTeams) },
    });
    await recalculateAllRatings(eventId);

    expect(await counters("Bob")).toEqual({ gamesPlayed: 0, wins: 0, losses: 0 });
    expect(await counters("Charlie")).toEqual({ gamesPlayed: 1, wins: 0, losses: 1 });
    expect(await counters("Alice")).toEqual({ gamesPlayed: 1, wins: 1, losses: 0 });
    // And the authoritative row is gone, not merely zero.
    expect(await prisma.playerRating.findUnique({ where: { eventId_name: { eventId, name: "Bob" } } })).toBeNull();
  });
});
