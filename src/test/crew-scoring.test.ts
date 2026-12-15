import { describe, expect, it } from "vitest";
import { calculateLeaderboard, crewPoints, crewScoringWindow, type LeaderboardGame, type SeasonMember } from "~/lib/leaderboard";
import { projectStakes } from "~/lib/stakesPreview";

/**
 * Spec: docs/friendly-competition-pilot.md
 *
 * Crew scoring (season-v1):
 * - A member earns 3 for a win, 1 for a draw, 0 for a loss, from THEIR OWN
 *   match side — even when crewmates play on the opposite side.
 * - A Crew's per-game score is the arithmetic mean of every member who
 *   participated in that game. A game with no participant is not a
 *   represented round and contributes nothing.
 * - A Crew's total counts its best six per-game scores from the eight
 *   eligible games. Missing represented games count as nothing (they are
 *   simply absent from the best-six sum); crews with fewer than six
 *   represented games remain ranked.
 * - Ranking is on the unrounded best-six total. Ties break on the total
 *   across ALL represented games (including dropped scores), then by name.
 */

function game(
  id: string,
  dateTime: string,
  scoreOne: number | null,
  scoreTwo: number | null,
  teamOne: string[],
  teamTwo: string[],
  options: Partial<Pick<LeaderboardGame, "status" | "isFriendly">> = {},
): LeaderboardGame {
  return {
    id,
    dateTime: new Date(dateTime),
    status: options.status ?? "played",
    isFriendly: options.isFriendly ?? false,
    scoreOne,
    scoreTwo,
    teams: [
      { name: "Team One", players: teamOne },
      { name: "Team Two", players: teamTwo },
    ],
  };
}

function member(id: string, name: string, crewId: string, crewName: string): SeasonMember {
  return { membershipId: id, name, crewId, crewName, withdrawnAt: null };
}

function crewByName(result: ReturnType<typeof calculateLeaderboard>, name: string) {
  const crew = result.crews.find((entry) => entry.name === name);
  if (!crew) throw new Error(`Crew ${name} not found`);
  return crew;
}

describe("crew scoring (season-v1 mean-of-members)", () => {
  it("scores a Crew as the mean of its participating members' own-side points", () => {
    const members = [
      member("m-a", "Alice", "red", "Red"),
      member("m-b", "Bob", "red", "Red"),
    ];
    // Alice wins (3), Bob loses (0) on opposite sides → Red mean = 1.5
    const result = calculateLeaderboard(
      [game("g1", "2026-01-01", 3, 1, ["Alice"], ["Bob"])],
      members,
    );
    const red = crewByName(result, "Red");
    expect(red.points).toBeCloseTo(1.5, 5);
    expect(red.roundsRepresented).toBe(1);
    expect(red.roundsCounted).toBe(1);
  });

  it("counts a member's own-side result even when crewmates are opponents", () => {
    const members = [
      member("m-a", "Alice", "red", "Red"),
      member("m-b", "Bob", "red", "Red"),
      member("m-c", "Carol", "red", "Red"),
    ];
    // Alice+Bob win (3 each), Carol loses (0) → Red mean = (3+3+0)/3 = 2
    const result = calculateLeaderboard(
      [game("g1", "2026-01-01", 2, 0, ["Alice", "Bob"], ["Carol"])],
      members,
    );
    expect(crewByName(result, "Red").points).toBeCloseTo(2, 5);
  });

  it("sums only the best six of eight eligible per-game scores", () => {
    const members = [member("m-a", "Alice", "red", "Red")];
    // 8 games: six wins (3) and two losses (0). Best six = 6*3 = 18.
    const games = [
      game("g1", "2026-01-01", 1, 0, ["Alice"], ["X"]),
      game("g2", "2026-01-02", 1, 0, ["Alice"], ["X"]),
      game("g3", "2026-01-03", 1, 0, ["Alice"], ["X"]),
      game("g4", "2026-01-04", 1, 0, ["Alice"], ["X"]),
      game("g5", "2026-01-05", 1, 0, ["Alice"], ["X"]),
      game("g6", "2026-01-06", 1, 0, ["Alice"], ["X"]),
      game("g7", "2026-01-07", 0, 1, ["Alice"], ["X"]),
      game("g8", "2026-01-08", 0, 1, ["Alice"], ["X"]),
    ];
    const red = crewByName(calculateLeaderboard(games, members), "Red");
    expect(red.points).toBeCloseTo(18, 5);
    expect(red.roundsRepresented).toBe(8);
    expect(red.roundsCounted).toBe(6);
  });

  it("keeps a Crew ranked with fewer than six represented games", () => {
    const members = [member("m-a", "Alice", "red", "Red")];
    const games = [
      game("g1", "2026-01-01", 1, 0, ["Alice"], ["X"]),
      game("g2", "2026-01-02", 1, 0, ["Alice"], ["X"]),
    ];
    const red = crewByName(calculateLeaderboard(games, members), "Red");
    expect(red.points).toBeCloseTo(6, 5);
    expect(red.roundsRepresented).toBe(2);
    expect(red.roundsCounted).toBe(2);
  });

  it("breaks a best-six tie using the total across all represented games", () => {
    const members = [
      member("m-a", "Alice", "red", "Red"),
      member("m-b", "Bob", "blue", "Blue"),
    ];
    // Both crews have best-six total 18 (six wins). In the two dropped games
    // Alice (Red) draws while Bob (Blue) loses, so Red's all-games total (20)
    // beats Blue's (18) and Red ranks first on the tie-break.
    const games = [
      game("g1", "2026-01-01", 1, 0, ["Alice", "Bob"], ["X"]),
      game("g2", "2026-01-02", 1, 0, ["Alice", "Bob"], ["X"]),
      game("g3", "2026-01-03", 1, 0, ["Alice", "Bob"], ["X"]),
      game("g4", "2026-01-04", 1, 0, ["Alice", "Bob"], ["X"]),
      game("g5", "2026-01-05", 1, 0, ["Alice", "Bob"], ["X"]),
      game("g6", "2026-01-06", 1, 0, ["Alice", "Bob"], ["X"]),
      // dropped seventh/eighth: Alice draws (Team One), Bob loses (Team Two)
      game("g7", "2026-01-07", 1, 1, ["Alice"], ["Y"]),
      game("g8", "2026-01-08", 2, 0, ["Alice"], ["Bob"]),
    ];
    const result = calculateLeaderboard(games, members);
    expect(result.crews.map((crew) => crew.name)).toEqual(["Red", "Blue"]);
    expect(result.crews[0]).toMatchObject({ name: "Red", rank: 1 });
    expect(result.crews[1]).toMatchObject({ name: "Blue", rank: 2 });
  });

  it("exposes per-game scores marking which count toward the best six", () => {
    const members = [member("m-a", "Alice", "red", "Red")];
    const games = [
      game("g1", "2026-01-01", 1, 0, ["Alice"], ["X"]),
      game("g2", "2026-01-02", 0, 1, ["Alice"], ["X"]),
    ];
    const red = crewByName(calculateLeaderboard(games, members), "Red");
    expect(red.gameScores).toHaveLength(2);
    expect(red.gameScores).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ gameId: "g1", score: 3, counted: true }),
        expect.objectContaining({ gameId: "g2", score: 0, counted: true }),
      ]),
    );
  });

  it("ignores a Crew with no participating member in any eligible game", () => {
    const members = [
      member("m-a", "Alice", "red", "Red"),
      member("m-ghost", "Ghost", "blue", "Blue"),
    ];
    const result = calculateLeaderboard(
      [game("g1", "2026-01-01", 1, 0, ["Alice"], ["X"])],
      members,
    );
    expect(result.crews.map((crew) => crew.name)).toEqual(["Red"]);
  });

  it("labels each player row with its Crew name (null when unassigned)", () => {
    const members = [
      member("m-a", "Alice", "red", "Red"),
      { membershipId: "m-b", name: "Bob", crewId: null, crewName: null, withdrawnAt: null },
    ];
    const result = calculateLeaderboard(
      [game("g1", "2026-01-01", 1, 0, ["Alice"], ["Bob"])],
      members,
    );
    expect(result.players.find((p) => p.name === "Alice")?.crewName).toBe("Red");
    expect(result.players.find((p) => p.name === "Bob")?.crewName).toBeNull();
  });
});

/**
 * Spec: docs/friendly-competition-pilot.md
 *
 * Crew scoring (season-v2) keeps season-v1's mean-of-members round score and
 * best-six protection, but the Games beyond the best six are no longer worth
 * nothing: they count at half weight. Playing all eight Games can therefore
 * always beat stopping at six, and missing a Game costs at most half a win.
 */
describe("crew scoring (season-v2 half credit)", () => {
  it("counts the Games beyond the best six at half weight", () => {
    const members = [member("m-a", "Alice", "red", "Red")];
    const games = Array.from({ length: 8 }, (_, index) =>
      game(`g${index + 1}`, `2026-01-0${index + 1}`, 1, 0, ["Alice"], ["X"]));
    const red = crewByName(calculateLeaderboard(games, members, { ruleVersion: "season-v2" }), "Red");
    // Six wins at full weight (18) + two at half (3) = 21.
    expect(red.points).toBeCloseTo(21, 5);
    expect(red.roundsCounted).toBe(6);
    expect(red.tieBreakTotal).toBeCloseTo(24, 5);
    expect(red.gameScores.filter((entry) => entry.credit === 0.5)).toHaveLength(2);
  });

  it("keeps the season-v1 total when no rule version is given", () => {
    const members = [member("m-a", "Alice", "red", "Red")];
    const games = Array.from({ length: 8 }, (_, index) =>
      game(`g${index + 1}`, `2026-01-0${index + 1}`, 1, 0, ["Alice"], ["X"]));
    expect(crewByName(calculateLeaderboard(games, members), "Red").points).toBeCloseTo(18, 5);
  });

  it("ranks a Crew that played all eight above one that stopped at six", () => {
    const members = [
      member("m-a", "Alice", "red", "Red"),
      member("m-b", "Bob", "blue", "Blue"),
    ];
    // Six shared wins, then two more wins for Red only.
    const games = [
      ...Array.from({ length: 6 }, (_, index) =>
        game(`shared${index + 1}`, `2026-01-0${index + 1}`, 1, 0, ["Alice", "Bob"], ["X"])),
      game("extra1", "2026-01-07", 1, 0, ["Alice"], ["X"]),
      game("extra2", "2026-01-08", 1, 0, ["Alice"], ["X"]),
    ];
    const result = calculateLeaderboard(games, members, { ruleVersion: "season-v2" });
    expect(result.crews.map((crew) => crew.name)).toEqual(["Red", "Blue"]);
    expect(result.crews[0].points).toBeCloseTo(21, 5);
    expect(result.crews[1].points).toBeCloseTo(18, 5);
  });

  it("caps the half credit at the pilot's eight Games", () => {
    const members = [member("m-a", "Alice", "red", "Red")];
    const games = Array.from({ length: 10 }, (_, index) =>
      game(`g${index + 1}`, `2026-01-${String(index + 1).padStart(2, "0")}`, 1, 0, ["Alice"], ["X"]));
    // Top eight: six at 3 plus two at 1.5 = 21. The ninth and tenth add nothing.
    const red = crewByName(calculateLeaderboard(games, members, { ruleVersion: "season-v2" }), "Red");
    expect(red.points).toBeCloseTo(21, 5);
    expect(red.gameScores.filter((entry) => entry.credit === 0.5)).toHaveLength(2);
    expect(red.gameScores.filter((entry) => entry.credit === 0)).toHaveLength(2);
  });

  it("ranks the Stakes Preview the same way as the standings", () => {
    const members = [
      member("m-a", "Alice", "red", "Red"),
      member("m-b", "Bob", "blue", "Blue"),
    ];
    const games = [
      game("g1", "2026-01-01", 3, 0, ["Alice"], ["Bob"]),
      game("g2", "2026-01-02", 1, 1, ["Alice"], ["Bob"]),
      game("g3", "2026-01-03", 0, 2, ["Alice"], ["Bob"]),
    ];
    const standings = calculateLeaderboard(games, members, { ruleVersion: "season-v2" }).crews;
    const [scenario] = projectStakes({
      teamOne: { players: [] },
      teamTwo: { players: [] },
      players: [],
      edges: [],
      crews: standings.map((crew) => ({ crewId: crew.crewId, name: crew.name, scores: crew.gameScores.map((entry) => entry.score) })),
      ruleVersion: "season-v2",
    });
    const projected = new Map(scenario.crews.map((crew) => [crew.crewId, crew.positionBefore]));
    for (const crew of standings) expect(projected.get(crew.crewId)).toBe(crew.rank);
  });
});

/**
 * Spec: #2227 / ADR 0060. season-v3 scales the pilot's six-full-plus-two-half
 * split to the Season's expected games: three quarters at full weight and the
 * rest at half, totalling the expected count (4 → 3 + 1, 8 → 6 + 2, 52 →
 * 39 + 13). Seasons stamped season-v1/season-v2 ignore the expected count, so
 * started and completed Seasons keep their existing totals. The all-games
 * tie-break is unchanged.
 */
function winGames(count: number, prefix = "g"): LeaderboardGame[] {
  return Array.from({ length: count }, (_, index) =>
    game(`${prefix}${index + 1}`, new Date(Date.UTC(2026, 0, 1) + index * 7 * 86_400_000).toISOString(), 1, 0, ["Alice"], ["X"]));
}

describe("crew scoring (season-v3 scaled window)", () => {
  it("scales the window to the expected games named by the owner", () => {
    expect(crewScoringWindow("season-v3", 4)).toEqual({ fullRounds: 3, halfRounds: 1 });
    expect(crewScoringWindow("season-v3", 8)).toEqual({ fullRounds: 6, halfRounds: 2 });
    expect(crewScoringWindow("season-v3", 52)).toEqual({ fullRounds: 39, halfRounds: 13 });
  });

  it("rounds odd expected counts to the nearest split that totals the expected games", () => {
    expect(crewScoringWindow("season-v3", 5)).toEqual({ fullRounds: 4, halfRounds: 1 });
    expect(crewScoringWindow("season-v3", 6)).toEqual({ fullRounds: 5, halfRounds: 1 });
    expect(crewScoringWindow("season-v3", 7)).toEqual({ fullRounds: 5, halfRounds: 2 });
    expect(crewScoringWindow("season-v3", 9)).toEqual({ fullRounds: 7, halfRounds: 2 });
  });

  it("counts a short Season's Games as three full plus one half at four expected games", () => {
    const members = [member("m-a", "Alice", "red", "Red")];
    const red = crewByName(
      calculateLeaderboard(winGames(4), members, { ruleVersion: "season-v3", expectedGames: 4 }),
      "Red",
    );
    // Three wins at full weight (9) + one at half (1.5).
    expect(red.points).toBeCloseTo(10.5, 5);
    expect(red.roundsCounted).toBe(3);
    expect(red.gameScores.filter((entry) => entry.credit === 1)).toHaveLength(3);
    expect(red.gameScores.filter((entry) => entry.credit === 0.5)).toHaveLength(1);
  });

  it("decides a year-long Season over 39 full plus 13 half Games, not the best six", () => {
    const members = [member("m-a", "Alice", "red", "Red")];
    const red = crewByName(
      calculateLeaderboard(winGames(54), members, { ruleVersion: "season-v3", expectedGames: 52 }),
      "Red",
    );
    // 39 * 3 + 13 * 1.5 = 136.5; the two Games beyond the expected 52 earn nothing.
    expect(red.points).toBeCloseTo(136.5, 5);
    expect(red.roundsCounted).toBe(39);
    expect(red.roundsRepresented).toBe(54);
    expect(red.tieBreakTotal).toBeCloseTo(162, 5);
    expect(red.gameScores.filter((entry) => entry.credit === 1)).toHaveLength(39);
    expect(red.gameScores.filter((entry) => entry.credit === 0.5)).toHaveLength(13);
    expect(red.gameScores.filter((entry) => entry.credit === 0)).toHaveLength(2);
  });

  it("matches the season-v2 total at eight expected games", () => {
    expect(crewPoints(Array.from({ length: 8 }, () => 3), "season-v3", 8)).toBeCloseTo(21, 5);
    expect(crewPoints(Array.from({ length: 52 }, () => 3), "season-v3", 52)).toBeCloseTo(136.5, 5);
    expect(crewPoints([3, 3, 3, 3], "season-v3", 4)).toBeCloseTo(10.5, 5);
  });

  it("falls back to the pilot's six-plus-two when the expected count is missing or invalid", () => {
    const eightWins = Array.from({ length: 8 }, () => 3);
    expect(crewScoringWindow("season-v3")).toEqual({ fullRounds: 6, halfRounds: 2 });
    expect(crewScoringWindow("season-v3", null)).toEqual({ fullRounds: 6, halfRounds: 2 });
    expect(crewScoringWindow("season-v3", 0)).toEqual({ fullRounds: 6, halfRounds: 2 });
    expect(crewScoringWindow("season-v3", Number.NaN)).toEqual({ fullRounds: 6, halfRounds: 2 });
    expect(crewPoints(eightWins, "season-v3")).toBeCloseTo(21, 5);
    expect(crewPoints(eightWins, "season-v3", null)).toBeCloseTo(21, 5);
    expect(crewPoints([], "season-v3", 52)).toBe(0);
  });

  it("keeps started Seasons on their stored rule whatever the expected count", () => {
    // A season-v2 Season on a year-long window still counts six plus two.
    expect(crewScoringWindow("season-v2", 52)).toEqual({ fullRounds: 6, halfRounds: 2 });
    expect(crewPoints(Array.from({ length: 10 }, () => 3), "season-v2", 52)).toBeCloseTo(21, 5);
    // And season-v1 (the default) still counts only the best six.
    expect(crewScoringWindow("season-v1", 52)).toEqual({ fullRounds: 6, halfRounds: 0 });
    expect(crewPoints(Array.from({ length: 10 }, () => 3), "season-v1", 52)).toBeCloseTo(18, 5);
    expect(crewPoints(Array.from({ length: 10 }, () => 3), undefined, 52)).toBeCloseTo(18, 5);
  });

  it("keeps a Crew ranked with fewer represented Games than the scaled window", () => {
    const members = [member("m-a", "Alice", "red", "Red")];
    const red = crewByName(
      calculateLeaderboard(winGames(2), members, { ruleVersion: "season-v3", expectedGames: 52 }),
      "Red",
    );
    expect(red.points).toBeCloseTo(6, 5);
    expect(red.roundsCounted).toBe(2);
    expect(red.roundsRepresented).toBe(2);
  });

  it("breaks a scaled tie on the total across all represented Games", () => {
    const members = [
      member("m-a", "Alice", "red", "Red"),
      member("m-b", "Bob", "blue", "Blue"),
    ];
    // Four expected Games (3 + 1): both Crews win their first four Games, so
    // both score 9 + 1.5 = 10.5. Beyond the window Red draws (worth nothing to
    // the total, 1 to the tie-break) while Blue loses (0 everywhere).
    const games = [
      ...Array.from({ length: 4 }, (_, index) =>
        game(`shared${index + 1}`, `2026-01-0${index + 1}`, 1, 0, ["Alice", "Bob"], ["X"])),
      game("extra-red", "2026-01-05", 1, 1, ["Alice"], ["Y"]),
      game("extra-blue", "2026-01-06", 1, 0, ["Y"], ["Bob"]),
    ];
    const result = calculateLeaderboard(games, members, { ruleVersion: "season-v3", expectedGames: 4 });
    const [red, blue] = result.crews;
    expect(red.points).toBeCloseTo(10.5, 5);
    expect(blue.points).toBeCloseTo(10.5, 5);
    expect(red.tieBreakTotal).toBeCloseTo(13, 5);
    expect(blue.tieBreakTotal).toBeCloseTo(12, 5);
    expect(result.crews.map((crew) => crew.name)).toEqual(["Red", "Blue"]);
  });

  it("replays without a Game that stops being eligible (friendly, cancelled, unplayed)", () => {
    const members = [member("m-a", "Alice", "red", "Red")];
    const games = winGames(4);
    games[3].status = "played";
    games[3].isFriendly = true;
    const red = crewByName(
      calculateLeaderboard(games, members, { ruleVersion: "season-v3", expectedGames: 4 }),
      "Red",
    );
    // The friendly Game drops out of the replay: three wins at full weight.
    expect(red.points).toBeCloseTo(9, 5);
    expect(red.roundsRepresented).toBe(3);
  });

  it("ranks the Stakes Preview the same scaled way as the standings", () => {
    const members = [
      member("m-a", "Alice", "red", "Red"),
      member("m-b", "Bob", "blue", "Blue"),
    ];
    const games = [
      game("g1", "2026-01-01", 3, 0, ["Alice"], ["Bob"]),
      game("g2", "2026-01-02", 1, 1, ["Alice"], ["Bob"]),
      game("g3", "2026-01-03", 0, 2, ["Alice"], ["Bob"]),
      game("g4", "2026-01-04", 1, 0, ["Alice"], ["Bob"]),
    ];
    const standings = calculateLeaderboard(games, members, { ruleVersion: "season-v3", expectedGames: 4 }).crews;
    const [scenario] = projectStakes({
      teamOne: { players: [] },
      teamTwo: { players: [] },
      players: [],
      edges: [],
      crews: standings.map((crew) => ({ crewId: crew.crewId, name: crew.name, scores: crew.gameScores.map((entry) => entry.score) })),
      ruleVersion: "season-v3",
      expectedGames: 4,
    });
    const projected = new Map(scenario.crews.map((crew) => [crew.crewId, crew.positionBefore]));
    for (const crew of standings) expect(projected.get(crew.crewId)).toBe(crew.rank);
  });
});
