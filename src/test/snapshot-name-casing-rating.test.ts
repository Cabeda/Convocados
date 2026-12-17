import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { canonicalSnapshotName } from "~/lib/snapshotParticipants";
import { processGame, recalculateAllRatings } from "~/lib/elo.server";
import { computeLeaderboardPayload } from "~/lib/leaderboard.server";
import { getLifetimeSkill } from "~/lib/skill.server";
import { addPlayerToTeams } from "~/lib/teamFormation.server";
import { MVP_ELO_BONUS } from "~/lib/mvp.constants";

// A frozen snapshot keeps the stored spelling; the roster row is "Sam".
const VARIANT_SNAPSHOT = JSON.stringify([
  { team: "Ninjas", players: [{ name: "sam", order: 0 }] },
  { team: "Gunas", players: [{ name: "Alex", order: 0 }] },
]);

beforeEach(async () => {
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

async function seedCaseVariantEvent() {
  const event = await prisma.event.create({
    data: {
      title: "Casing",
      location: "Pitch",
      dateTime: new Date("2026-01-05T00:00:00Z"),
      maxPlayers: 2,
      eloEnabled: true,
      mvpEloEnabled: true,
      showCompetitiveData: true,
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
    },
  });
  for (const name of ["Sam", "Alex"]) {
    await prisma.eventPlayer.create({ data: { eventId: event.id, name } });
  }
  const history = await prisma.gameHistory.create({
    data: {
      eventId: event.id,
      dateTime: event.dateTime,
      status: "played",
      scoreOne: 1,
      scoreTwo: 0,
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      teamsSnapshot: VARIANT_SNAPSHOT,
    },
  });
  return { event, history };
}

describe("snapshot name casing at the replay/rating seam", () => {
  it("resolves standings, the ELO row and the rating lookup to the canonical player", async () => {
    const { event } = await seedCaseVariantEvent();

    // Standings (replay seam) show the roster spelling, never the frozen variant.
    const board = await computeLeaderboardPayload(event.id, null, new Request("http://localhost"));
    expect(board!.players.map((p) => p.name).sort()).toEqual(["Alex", "Sam"]);
    expect(board!.players.some((p) => p.name === "sam")).toBe(false);

    // ELO (rating seam) writes one canonical row, not a second "sam" row.
    expect(await recalculateAllRatings(event.id)).toBe(1);
    const rows = await prisma.playerRating.findMany({ where: { eventId: event.id } });
    expect(rows.map((r) => r.name).sort()).toEqual(["Alex", "Sam"]);
    const sam = rows.find((r) => r.name === "Sam")!;
    expect(sam.gamesPlayed).toBe(1);
    expect(sam.rating).toBeGreaterThan(1000);
    expect(
      await prisma.playerRating.findUnique({
        where: { eventId_name: { eventId: event.id, name: "sam" } },
      }),
    ).toBeNull();

    // The canonical rating accessor (and, by the same row name, formation's
    // exact-name lookup) sees the rated player instead of a 1000 default.
    const skill = await getLifetimeSkill(event.id, ["Sam"]);
    expect(skill.get("Sam")!.rating).toBe(sam.rating);
    expect(skill.get("Sam")!.gamesPlayed).toBe(1);
  });

  it("canonicalizes a raw snapshot lineup passed straight to processGame (MCP path)", async () => {
    const { event, history } = await seedCaseVariantEvent();

    await processGame(event.id, history.id, JSON.parse(VARIANT_SNAPSHOT), 1, 0);

    const rows = await prisma.playerRating.findMany({ where: { eventId: event.id } });
    expect(rows.map((r) => r.name).sort()).toEqual(["Alex", "Sam"]);
    expect(rows.find((r) => r.name === "Sam")!.gamesPlayed).toBe(1);
    expect(
      await prisma.playerRating.findUnique({
        where: { eventId_name: { eventId: event.id, name: "sam" } },
      }),
    ).toBeNull();
  });

  it("applies a case-variant MVP vote's bonus to the canonical rating row", async () => {
    const withVote = await seedCaseVariantEvent();
    const withoutVote = await seedCaseVariantEvent();
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: withVote.history.id,
        voterPlayerId: "voter-1",
        voterName: "Alex",
        votedForPlayerId: "name:sam",
        votedForName: "sam",
      },
    });

    const teams = JSON.parse(VARIANT_SNAPSHOT);
    await processGame(withVote.event.id, withVote.history.id, teams, 1, 0);
    await processGame(withoutVote.event.id, withoutVote.history.id, teams, 1, 0);

    const rated = async (eventId: string) =>
      (await prisma.playerRating.findUnique({
        where: { eventId_name: { eventId, name: "Sam" } },
      }))!.rating;
    expect((await rated(withVote.event.id)) - (await rated(withoutVote.event.id))).toBe(MVP_ELO_BONUS);
    expect(
      await prisma.playerRating.findUnique({
        where: { eventId_name: { eventId: withVote.event.id, name: "sam" } },
      }),
    ).toBeNull();
  });

  it("lets team formation read the canonical rating row instead of a 1000 default", async () => {
    const event = await prisma.event.create({
      data: {
        title: "Formation",
        location: "Pitch",
        dateTime: new Date("2026-01-05T00:00:00Z"),
        maxPlayers: 4,
        balanced: true,
        teamOneName: "Ninjas",
        teamTwoName: "Gunas",
      },
    });
    const names = ["Sam", "Alex", "Bob", "Carl"];
    for (const [order, name] of names.entries()) {
      await prisma.player.create({ data: { eventId: event.id, name, order } });
    }
    await prisma.teamResult.create({
      data: {
        eventId: event.id,
        name: "Ninjas",
        members: { create: [{ name: "Sam", order: 0 }, { name: "Alex", order: 1 }] },
      },
    });
    await prisma.teamResult.create({
      data: {
        eventId: event.id,
        name: "Gunas",
        members: { create: [{ name: "Bob", order: 0 }, { name: "Carl", order: 1 }] },
      },
    });
    // Both strong players are seeded under their canonical roster names; the
    // balance pass swaps one onto Gunas only if those rows are found.
    for (const name of ["Sam", "Alex"]) {
      await prisma.playerRating.create({ data: { eventId: event.id, name, rating: 1400 } });
    }

    await addPlayerToTeams(event.id, "Sam");

    const gunas = await prisma.teamResult.findFirst({
      where: { eventId: event.id, name: "Gunas" },
      include: { members: true },
    });
    expect(gunas!.members.map((m) => m.name)).toContain("Sam");
  });

  it("re-seeds a case-variant manual initial rating on the canonical row", async () => {
    const { event } = await seedCaseVariantEvent();
    await prisma.playerRating.create({
      data: { eventId: event.id, name: "sam", rating: 1200, initialRating: 1200 },
    });

    await recalculateAllRatings(event.id);

    const rows = await prisma.playerRating.findMany({ where: { eventId: event.id } });
    expect(rows.map((r) => r.name).sort()).toEqual(["Alex", "Sam"]);
    expect(rows.find((r) => r.name === "Sam")!.initialRating).toBe(1200);
    expect(
      await prisma.playerRating.findUnique({
        where: { eventId_name: { eventId: event.id, name: "sam" } },
      }),
    ).toBeNull();
  });
});

describe("canonicalSnapshotName", () => {
  it("names an exact trimmed match its own row, even beside a namesake", () => {
    expect(canonicalSnapshotName(["Sam", "SAM"], " Sam ")).toBe("Sam");
    expect(canonicalSnapshotName(["Sam", "SAM"], "SAM")).toBe("SAM");
  });

  it("resolves a sole case variant to the roster spelling", () => {
    expect(canonicalSnapshotName(["Sam", "Alex"], "sam")).toBe("Sam");
  });

  it("never guesses between two real case-variant namesakes", () => {
    expect(canonicalSnapshotName(["Sam", "SAM"], "sAm")).toBe("sAm");
  });

  it("leaves unmatched and empty names untouched", () => {
    expect(canonicalSnapshotName(["Sam"], "Alex")).toBe("Alex");
    expect(canonicalSnapshotName(["Sam"], "  ")).toBe("  ");
    expect(canonicalSnapshotName(["Sam"], null)).toBe("");
  });
});
