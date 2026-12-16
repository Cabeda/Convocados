/**
 * Snapshot name casing must not split rating identity from the canonical
 * roster player (#2335, follow-up from #2332 round-2 review).
 *
 * Standings already key players case-insensitively and a frozen snapshot
 * keeps its stored casing (trimmed only). But the ELO writer upserted
 * `PlayerRating` by the exact snapshot spelling, so a case-variant snapshot
 * name ("sam" for the roster's "Sam") wrote a separate rating row that team
 * formation — which looks ratings up by canonical roster name — treated as
 * unrated (1000). These tests pin the one resolution rule (exact match
 * first, then a unique normalized match, ambiguity never guessed) at the
 * replay/rating seam and at every formation lookup.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { processGame, recalculateAllRatings } from "~/lib/elo.server";
import { computeLeaderboardPayload } from "~/lib/leaderboard.server";
import { autoRandomizeIfFull } from "~/lib/teamFormation.server";
import { getLifetimeSkill } from "~/lib/skill.server";
import { computeSkillUpdates } from "~/lib/skill";
import { computeHistoryDeltas } from "~/pages/api/events/[id]/history/index";
import { MVP_ELO_BONUS } from "~/lib/mvp.constants";

const snap = (teamOne: string[], teamTwo: string[]) =>
  JSON.stringify([
    { team: "Ninjas", players: teamOne.map((name, order) => ({ name, order })) },
    { team: "Gunas", players: teamTwo.map((name, order) => ({ name, order })) },
  ]);

async function seedEvent(overrides: Record<string, unknown> = {}) {
  return prisma.event.create({
    data: {
      title: "Casing",
      location: "Pitch",
      dateTime: new Date("2026-01-05T00:00:00Z"),
      maxPlayers: 4,
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      eloEnabled: true,
      ...overrides,
    },
  });
}

async function seedRoster(eventId: string, names: string[]) {
  for (const name of names) {
    await prisma.eventPlayer.create({ data: { eventId, name } });
  }
}

async function seedHistory(eventId: string, teamsSnapshot: string, scoreOne = 3, scoreTwo = 1, dateTime = new Date("2026-01-05T00:00:00Z")) {
  return prisma.gameHistory.create({
    data: {
      eventId,
      dateTime,
      status: "played",
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      teamsSnapshot,
      scoreOne,
      scoreTwo,
    },
  });
}

const ratingNames = async (eventId: string) =>
  (await prisma.playerRating.findMany({ where: { eventId }, orderBy: { name: "asc" } })).map((r) => r.name);

beforeEach(async () => {
  await prisma.mvpVote.deleteMany();
  await prisma.teamMember.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.game.deleteMany();
  await prisma.player.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("snapshot-to-roster identity at the replay/rating seam", () => {
  it("standings and the ELO replay resolve a case-variant snapshot name to the canonical roster player", async () => {
    const event = await seedEvent();
    await seedRoster(event.id, ["Sam", "Ana", "Bob", "Cy"]);
    // No Game row: the replay falls back to the frozen snapshot, whose stored
    // casing ("sam") differs from the roster's ("Sam").
    await seedHistory(event.id, snap(["sam", "Ana"], ["Bob", "Cy"]));

    const board = await computeLeaderboardPayload(event.id, null, new Request("http://localhost"));
    expect(board?.gamesCount).toBe(1);
    const sam = board!.players.find((p) => p.name.toLowerCase() === "sam");
    expect(sam?.name).toBe("Sam");
    expect(board!.players.filter((p) => p.name.toLowerCase() === "sam")).toHaveLength(1);
    expect(sam?.played).toBe(1);
    expect(sam?.wins).toBe(1);

    await recalculateAllRatings(event.id);

    expect(await ratingNames(event.id)).toEqual(["Ana", "Bob", "Cy", "Sam"]);
    const samRow = await prisma.playerRating.findUnique({
      where: { eventId_name: { eventId: event.id, name: "Sam" } },
    });
    expect(samRow?.gamesPlayed).toBe(1);
    expect(samRow?.wins).toBe(1);
    expect(
      await prisma.playerRating.findUnique({
        where: { eventId_name: { eventId: event.id, name: "sam" } },
      }),
    ).toBeNull();

    // The skill accessor formation and Rank read through agrees.
    const skill = await getLifetimeSkill(event.id, ["Sam"]);
    expect(skill.get("Sam")?.gamesPlayed).toBe(1);
    expect(skill.get("Sam")?.rating).toBe(samRow!.rating);
  });

  it("processGame canonicalizes before upserting, including the direct snapshot writer MCP uses", async () => {
    const event = await seedEvent();
    await seedRoster(event.id, ["Sam", "Bob"]);
    const history = await seedHistory(event.id, snap(["sam"], ["Bob"]), 1, 0);

    // MCP setScore drives processGame with the raw parsed snapshot.
    const updates = await processGame(event.id, history.id, JSON.parse(history.teamsSnapshot!), 1, 0);

    expect(updates.map((u) => u.name)).toContain("Sam");
    expect(updates.map((u) => u.name)).not.toContain("sam");
    expect(await ratingNames(event.id)).toEqual(["Bob", "Sam"]);

    // A guest the roster never recorded keeps their (trimmed) spelling.
    const guestGame = await seedHistory(event.id, snap(["  Zed "], ["Bob"]), 1, 0, new Date("2026-01-12T00:00:00Z"));
    await processGame(event.id, guestGame.id, JSON.parse(guestGame.teamsSnapshot!), 1, 0);
    expect(await ratingNames(event.id)).toEqual(["Bob", "Sam", "Zed"]);
  });

  it("formation resolves a pre-existing case-variant rating row instead of defaulting the roster player to 1000", async () => {
    const event = await seedEvent({ balanced: true, maxPlayers: 6 });
    // Legacy roster (no current Game): formation reads these names.
    const roster = ["Sam", "Ana", "Bob", "Cy", "Di", "Ed"];
    for (const [order, name] of roster.entries()) {
      await prisma.player.create({ data: { eventId: event.id, name, order } });
    }
    // The split row the bug wrote: snapshot casing, rated 1800. Priced
    // correctly last week's sides average 1000 v 1000 — perfectly balanced,
    // so the draw must not move anyone. Priced at the 1000 default (the
    // exact-name miss), team one averages 733 and the balancer "fixes" it
    // by swapping Ana out — Sam's games are invisible to the draw.
    await prisma.playerRating.create({ data: { eventId: event.id, name: "sam", rating: 1800, gamesPlayed: 10 } });
    for (const [name, rating] of [["Ana", 600], ["Bob", 600], ["Cy", 1000], ["Di", 1000], ["Ed", 1000]] as const) {
      await prisma.playerRating.create({ data: { eventId: event.id, name, rating, gamesPlayed: 10 } });
    }
    await seedHistory(event.id, snap(["Sam", "Ana", "Bob"], ["Cy", "Di", "Ed"]), 2, 1, new Date("2026-01-01T00:00:00Z"));

    expect((await getLifetimeSkill(event.id, ["Sam"])).get("Sam")?.rating).toBe(1800);

    await autoRandomizeIfFull(event.id, 6);

    const teams = await prisma.teamResult.findMany({
      where: { eventId: event.id },
      include: { members: true },
    });
    expect(teams).toHaveLength(2);
    expect(teams.flatMap((t) => t.members)).toHaveLength(6);
    const ninjas = teams.find((t) => t.name === "Ninjas")!;
    expect(ninjas.members.map((m) => m.name).sort()).toEqual(["Ana", "Bob", "Sam"]);
  });

  it("does not guess between ambiguous case-variant roster namesakes (Sam beside SAM)", async () => {
    const event = await seedEvent();
    await seedRoster(event.id, ["Sam", "SAM", "Bob"]);
    const history = await seedHistory(event.id, snap(["sam"], ["Bob"]), 1, 0);

    await processGame(event.id, history.id, JSON.parse(history.teamsSnapshot!), 1, 0);

    // Neither-exact "sam" matches two roster rows, so it resolves to nobody
    // and keeps its own (raw) row — the established snapshot-bridge policy.
    // This guard passes before and after the fix by design.
    expect(await ratingNames(event.id)).toEqual(["Bob", "sam"]);
  });

  it("recalculateAllRatings seeds a manual initial rating onto the canonical row", async () => {
    const event = await seedEvent();
    await seedRoster(event.id, ["Sam", "Bob"]);
    // Manual initial recorded under the snapshot-era spelling.
    await prisma.playerRating.create({
      data: { eventId: event.id, name: "sam", rating: 1200, ratingMu: 25 + 200 / 22, initialRating: 1200 },
    });
    await seedHistory(event.id, snap(["sam"], ["Bob"]));

    await recalculateAllRatings(event.id);

    expect(await ratingNames(event.id)).toEqual(["Bob", "Sam"]);
    const samRow = await prisma.playerRating.findUnique({
      where: { eventId_name: { eventId: event.id, name: "Sam" } },
    });
    expect(samRow?.initialRating).toBe(1200);
    expect(samRow?.gamesPlayed).toBe(1);
  });

  it("credits the MVP bonus to the canonical player when the vote carries the snapshot spelling", async () => {
    const seedMvpEvent = async (mvpEloEnabled: boolean) => {
      const event = await seedEvent({ mvpEloEnabled });
      await seedRoster(event.id, ["Sam", "Ana", "Bob", "Cy"]);
      const history = await seedHistory(event.id, snap(["Sam", "Ana"], ["Bob", "Cy"]));
      for (const suffix of ["1", "2"]) {
        await prisma.mvpVote.create({
          data: {
            gameHistoryId: history.id,
            voterPlayerId: `${event.id}-voter-${suffix}`,
            voterName: "Ana",
            votedForPlayerId: "sam",
            votedForName: "sam",
          },
        });
      }
      return { event, history };
    };

    const on = await seedMvpEvent(true);
    const off = await seedMvpEvent(false);
    const onUpdates = await processGame(on.event.id, on.history.id, JSON.parse(on.history.teamsSnapshot!), 3, 1);
    const offUpdates = await processGame(off.event.id, off.history.id, JSON.parse(off.history.teamsSnapshot!), 3, 1);

    const samOn = onUpdates.find((u) => u.name === "Sam")!;
    const samOff = offUpdates.find((u) => u.name === "Sam")!;
    expect(samOn.delta - samOff.delta).toBeCloseTo(MVP_ELO_BONUS, 10);
  });

  it("history deltas carry one posterior across snapshot spellings while keeping the served name", () => {
    const game = (id: string, teamsSnapshot: string, dateTime: string) => ({
      id,
      status: "played",
      scoreOne: 11,
      scoreTwo: 5,
      teamsSnapshot,
      dateTime: new Date(dateTime),
      isFriendly: false,
    });
    const g1 = game("g1", snap(["sam", "Bob"], ["Cy", "Di"]), "2026-01-01T19:00:00Z");
    const g2 = game("g2", snap(["Sam", "Bob"], ["Cy", "Di"]), "2026-01-08T19:00:00Z");

    // Expected: replay g1, then carry every posterior into g2 (where the
    // snapshot spells Sam canonically) through the same engine.
    const first = computeSkillUpdates([], JSON.parse(g1.teamsSnapshot), 11, 5);
    const carried = first.map((u) => ({
      name: u.name,
      rating: u.newRating,
      gamesPlayed: 1,
      mu: u.mu,
      sigma: u.sigma,
    }));
    const second = computeSkillUpdates(carried, JSON.parse(g2.teamsSnapshot), 11, 5);
    const expectedSamDelta = Math.round(second.find((u) => u.name === "Sam")!.delta);

    const deltas = computeHistoryDeltas([g1, g2]);

    expect(deltas.get("g1")!.find((d) => d.name === "sam")).toBeDefined();
    // The chip keeps g2's served spelling so the card can attach it to the
    // lineup it renders, but prices Sam from the carried posterior.
    expect(deltas.get("g2")!.find((d) => d.name === "Sam")!.delta).toBe(expectedSamDelta);

    // A manual initial seeded under a variant spelling seeds the served name.
    const seeded = computeHistoryDeltas(
      [game("g-seed", snap(["Ana", "Bob"], ["Cy", "Di"]), "2026-01-15T19:00:00Z")],
      new Map([["ana", 1200]]),
    );
    const expectedSeeded = computeSkillUpdates(
      [{ name: "Ana", rating: 1200, gamesPlayed: 0 }],
      JSON.parse(snap(["Ana", "Bob"], ["Cy", "Di"])),
      11,
      5,
    );
    expect(seeded.get("g-seed")!.find((d) => d.name === "Ana")!.delta)
      .toBe(Math.round(expectedSeeded.find((u) => u.name === "Ana")!.delta));
  });
});
