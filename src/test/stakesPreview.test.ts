import { describe, expect, it } from "vitest";
import { crewPoints } from "~/lib/leaderboard";
import {
  OUTCOMES,
  contributionFor,
  countedMembers,
  crewMapFromLineup,
  liveContribution,
  liveCrewMembers,
  liveCrewRoundScore,
  projectStakes,
  roundPoints,
  type StakesInput,
  type StakesPlayerInput,
} from "~/lib/stakesPreview";

function player(overrides: Partial<StakesPlayerInput> & { name: string }): StakesPlayerInput {
  return {
    rp: 0,
    played: 0,
    wins: 0,
    goalsFor: 0,
    goalsAgainst: 0,
    crewId: null,
    crewName: null,
    ...overrides,
  };
}

function input(overrides: Partial<StakesInput> = {}): StakesInput {
  return {
    teamOne: { players: [] },
    teamTwo: { players: [] },
    players: [],
    crews: [],
    edges: [0, 2, 5, 8, 11, 14],
    ...overrides,
  };
}

describe("stakesPreview — scoring helpers", () => {
  it("maps a side's result to Season Contribution points", () => {
    expect(contributionFor("teamOne", "teamOne")).toBe(3);
    expect(contributionFor("teamOne", "draw")).toBe(1);
    expect(contributionFor("teamOne", "teamTwo")).toBe(0);
    expect(contributionFor("teamTwo", "teamOne")).toBe(0);
    expect(contributionFor("teamTwo", "teamTwo")).toBe(3);
  });

  it("rounds Crew points half-up to whole numbers", () => {
    expect(roundPoints(1.5)).toBe(2);
    expect(roundPoints(1.4)).toBe(1);
    expect(roundPoints(2.5)).toBe(3);
    expect(roundPoints(2.4)).toBe(2);
    expect(roundPoints(0)).toBe(0);
  });

  it("sums the best six at full weight and the rest at half under season-v2", () => {
    expect(crewPoints([3, 3, 3, 3, 3, 3, 0, 0])).toBe(18);
    expect(crewPoints([3, 3, 3, 3, 3, 3, 1, 1], "season-v2")).toBe(19);
    expect(crewPoints([1, 2, 3])).toBe(6);
    expect(crewPoints([], "season-v2")).toBe(0);
  });

  it("scales the full/half split to the expected games under season-v3", () => {
    // 4 expected: 3 full + 1 half. 8 expected: the pilot's 6 + 2. 52: 39 + 13.
    expect(crewPoints([3, 3, 3, 3], "season-v3", 4)).toBeCloseTo(10.5, 5);
    expect(crewPoints([3, 3, 3, 3, 3, 3, 1, 1], "season-v3", 8)).toBeCloseTo(19, 5);
    expect(crewPoints(Array.from({ length: 52 }, () => 3), "season-v3", 52)).toBeCloseTo(136.5, 5);
    // Beyond the expected count earns nothing; a missing count keeps the pilot window.
    expect(crewPoints(Array.from({ length: 60 }, () => 3), "season-v3", 52)).toBeCloseTo(136.5, 5);
    expect(crewPoints([3, 3, 3, 3, 3, 3, 1, 1], "season-v3")).toBeCloseTo(19, 5);
    // Older rules ignore the count: a started season-v2 keeps six plus two.
    expect(crewPoints(Array.from({ length: 10 }, () => 3), "season-v2", 52)).toBe(21);
  });

  it("maps Crews per participant and omits non-participants and free agents", () => {
    const map = crewMapFromLineup([
      { name: "Ana", side: "teamOne", crewId: "c1", crewName: "Sharks", participant: true },
      { name: "Bia", side: "teamTwo", crewId: null, crewName: null, participant: true },
      { name: "Guest", side: "teamOne", crewId: null, crewName: null, participant: false },
    ]);
    expect(map.Ana).toEqual({ crewId: "c1", crewName: "Sharks" });
    expect(map.Bia).toBeNull();
    expect("Guest" in map).toBe(false);
  });

  it("derives live contributions and Crew round scores from the current sides", () => {
    const points = liveContribution(["Ana"], ["Bia"], "teamOne");
    expect(points).toEqual({ Ana: 3, Bia: 0 });
    const roundScore = liveCrewRoundScore(
      [{ name: "Ana", side: "teamOne" }, { name: "Bia", side: "teamTwo" }],
      { Ana: { crewId: "c1", crewName: "Sharks" }, Bia: { crewId: "c1", crewName: "Sharks" } },
      points,
    );
    expect(roundScore).toEqual({ c1: 1.5 });
  });

  it("lists the live names behind each Crew's live score from the same roster", () => {
    const members = liveCrewMembers(
      [
        { name: "Ana", side: "teamOne" },
        { name: "Bia", side: "teamTwo" },
        { name: "Guest", side: "teamOne" },
      ],
      { Ana: { crewId: "c1", crewName: "Sharks" }, Bia: { crewId: "c1", crewName: "Sharks" }, Guest: null },
    );
    expect(members).toEqual({ c1: ["Ana", "Bia"] });
  });
});

describe("stakesPreview — scenarios", () => {
  it("returns the three side-result scenarios in order", () => {
    const scenarios = projectStakes(input());
    expect(scenarios.map((s) => s.outcome)).toEqual(OUTCOMES);
  });

  it("projects each player's contribution from their own side's result", () => {
    const scenarios = projectStakes(
      input({
        teamOne: { players: ["A"] },
        teamTwo: { players: ["B"] },
        players: [player({ name: "A" }), player({ name: "B" })],
      }),
    );
    const oneWins = scenarios.find((s) => s.outcome === "teamOne")!;
    const draw = scenarios.find((s) => s.outcome === "draw")!;
    expect(oneWins.players.find((p) => p.name === "A")!.contribution).toBe(3);
    expect(oneWins.players.find((p) => p.name === "B")!.contribution).toBe(0);
    expect(draw.players.find((p) => p.name === "A")!.contribution).toBe(1);
    expect(draw.players.find((p) => p.name === "B")!.contribution).toBe(1);
  });

  it("derives a Crew's round score as the mean of its lineup members, split sides included", () => {
    const scenarios = projectStakes(
      input({
        teamOne: { players: ["A"] },
        teamTwo: { players: ["B"] },
        players: [
          player({ name: "A", crewId: "c1", crewName: "Sharks" }),
          player({ name: "B", crewId: "c1", crewName: "Sharks" }),
        ],
        crews: [{ crewId: "c1", name: "Sharks", scores: [] }],
      }),
    );
    const oneWins = scenarios.find((s) => s.outcome === "teamOne")!;
    const crew = oneWins.crews.find((c) => c.crewId === "c1")!;
    // 3 (win) + 0 (loss) → mean 1.5 → rounded half-up to 2.
    expect(crew.roundScore).toBe(2);
    expect(crew.membersInLineup).toBe(2);
  });

  it("ignores lineup players who are not Season participants", () => {
    const scenarios = projectStakes(
      input({
        teamOne: { players: ["A", "Guest"] },
        players: [player({ name: "A" })],
      }),
    );
    expect(scenarios[0].players.map((p) => p.name)).toEqual(["A"]);
  });
});

describe("stakesPreview — counting members", () => {
  /** A, B and Benched have the Crew; W has none; Benched is not drawn; Guest is not a participant. */
  const lineupWithNoise = (withNoise: boolean) =>
    input({
      teamOne: { players: withNoise ? ["A", "Guest"] : ["A"] },
      teamTwo: { players: withNoise ? ["B", "W"] : ["B"] },
      players: [
        player({ name: "A", crewId: "c1", crewName: "Sharks" }),
        player({ name: "B", crewId: "c1", crewName: "Sharks" }),
        ...(withNoise
          ? [
              // Withdrawn member: still a Season participant, but carries no Crew id.
              player({ name: "W" }),
              // A Crew member who is not in either lineup.
              player({ name: "Benched", crewId: "c1", crewName: "Sharks" }),
            ]
          : []),
      ],
      crews: [{ crewId: "c1", name: "Sharks", scores: [] }],
    });

  it("lists only the lineup players whose points make up the Crew's projected result", () => {
    const scenario = projectStakes(lineupWithNoise(true)).find((s) => s.outcome === "teamOne")!;
    const crew = scenario.crews.find((c) => c.crewId === "c1")!;

    expect(countedMembers(scenario, "c1")).toEqual(["A", "B"]);
    expect(countedMembers(scenario, "c1")).toHaveLength(crew.membersInLineup);
    // The non-counting names change neither the score nor the place.
    expect(crew.roundScore).toBe(2);
    expect(crew.positionAfter).toBe(1);
  });

  it("leaves the projected Crew result untouched when non-counting members appear", () => {
    const base = projectStakes(lineupWithNoise(false));
    const withNoise = projectStakes(lineupWithNoise(true));
    expect(withNoise.map((s) => s.crews)).toEqual(base.map((s) => s.crews));
  });

  it("returns no names for a Crew that is fielding nobody", () => {
    const scenario = projectStakes(
      input({
        teamOne: { players: ["A"] },
        players: [player({ name: "A", crewId: "c1", crewName: "Sharks" })],
        crews: [
          { crewId: "c1", name: "Sharks", scores: [] },
          { crewId: "c2", name: "Wolves", scores: [1] },
        ],
      }),
    )[0];
    expect(countedMembers(scenario, "c1")).toEqual(["A"]);
    expect(countedMembers(scenario, "c2")).toEqual([]);
  });
});

describe("stakesPreview — Rank movement", () => {
  it("pays exactly 3 RP for a win, 1 for a draw and 0 for a loss", () => {
    const scenarios = projectStakes(
      input({
        teamOne: { players: ["A"] },
        teamTwo: { players: ["B"] },
        players: [player({ name: "A", rp: 5, played: 2 }), player({ name: "B", rp: 5, played: 2 })],
      }),
    );
    const delta = (o: string, n: string) =>
      scenarios.find((s) => s.outcome === o)!.players.find((p) => p.name === n)!.rpDelta;
    expect([delta("teamOne", "A"), delta("draw", "A"), delta("teamTwo", "A")]).toEqual([3, 1, 0]);
    expect([delta("teamOne", "B"), delta("draw", "B"), delta("teamTwo", "B")]).toEqual([0, 1, 3]);
  });

  it("sets rankAfter to RP plus the delta, never provisional", () => {
    const scenarios = projectStakes(
      input({
        teamOne: { players: ["A"] },
        teamTwo: { players: ["B"] },
        players: [player({ name: "A", rp: 5, played: 2 }), player({ name: "B" })],
      }),
    );
    for (const s of scenarios) {
      for (const p of s.players) {
        expect(p.rankAfter).toBe(p.rankBefore + p.rpDelta);
        expect(p.provisional).toBe(false);
      }
    }
    const lost = scenarios.find((s) => s.outcome === "teamTwo")!.players.find((p) => p.name === "A")!;
    expect(lost.rankAfter).toBe(5);
  });

  it("pays every member of a side the same, whatever their own history", () => {
    const scenarios = projectStakes(
      input({
        teamOne: { players: ["Pro", "Rookie"] },
        teamTwo: { players: ["C", "D"] },
        players: [
          player({ name: "Pro", rp: 12, played: 6, wins: 4 }),
          player({ name: "Rookie" }),
          player({ name: "C" }),
          player({ name: "D" }),
        ],
      }),
    );
    const won = scenarios.find((s) => s.outcome === "teamOne")!;
    const delta = (n: string) => won.players.find((p) => p.name === n)!.rpDelta;
    expect(delta("Pro")).toBe(3);
    expect(delta("Rookie")).toBe(3);
    expect(delta("C")).toBe(0);
  });

  it("derives Tiers from the Season's own cut-offs", () => {
    const scenarios = projectStakes(
      input({
        teamOne: { players: ["A"] },
        teamTwo: { players: ["B"] },
        players: [player({ name: "A", rp: 3, played: 1, wins: 1 }), player({ name: "B" })],
      }),
    );
    const a = scenarios.find((s) => s.outcome === "teamOne")!.players.find((p) => p.name === "A")!;
    // edges [0, 2, 5, 8, 11, 14]: 3 RP is Silver, 6 RP is Gold.
    expect([a.tierBefore, a.tierAfter]).toEqual([1, 2]);
  });

  it("moves a winning underdog up the table and reports how many Places it passed", () => {
    const scenarios = projectStakes(
      input({
        teamOne: { players: ["under"] },
        teamTwo: { players: ["lead"] },
        players: [
          player({ name: "lead", rp: 6, played: 2, wins: 2, goalsFor: 2 }),
          player({ name: "mid", rp: 3, played: 1, wins: 1, goalsFor: 1 }),
          player({ name: "under", rp: 1, played: 1, goalsFor: 0 }),
        ],
      }),
    );
    const p = scenarios.find((s) => s.outcome === "teamOne")!.players.find((x) => x.name === "under")!;
    expect(p.placeBefore).toBe(3);
    // 4 RP in 2 games overtakes mid's 3, not lead's 6 (which falls to 6 RP in 3 games).
    expect(p.placeAfter).toBe(2);
    expect(p.passed).toBe(1);
    expect(p.positionBefore).toBe(p.placeBefore);
    expect(p.positionAfter).toBe(p.placeAfter);
  });

  it("projects a shared Place with the narrowest scoreline as the assumed margin", () => {
    // Two players level on everything share Place 1; a 1-0 win gives the winner the lead alone.
    const scenarios = projectStakes(
      input({
        teamOne: { players: ["A"] },
        teamTwo: { players: ["B"] },
        players: [player({ name: "A" }), player({ name: "B" })],
      }),
    );
    const win = scenarios.find((s) => s.outcome === "teamOne")!;
    expect(win.players.map((p) => [p.name, p.placeBefore, p.placeAfter])).toEqual([["A", 1, 1], ["B", 1, 2]]);
    const draw = scenarios.find((s) => s.outcome === "draw")!;
    expect(draw.players.map((p) => p.placeAfter)).toEqual([1, 1]);
  });

  it("does not move a player who is not on either lineup", () => {
    const scenarios = projectStakes(
      input({
        teamOne: { players: ["A"] },
        players: [player({ name: "A", rp: 3, played: 1 }), player({ name: "benched", rp: 1, played: 1 })],
      }),
    );
    const b = scenarios[0];
    expect(b.players.some((p) => p.name === "benched")).toBe(false);
    expect(b.crews.length).toBe(0);
  });
});

describe("stakesPreview — Crew standings movement", () => {
  it("ranks by the half-credit total under season-v2", () => {
    const crews = [
      { crewId: "a", name: "A", scores: [3, 3, 3, 3, 3, 3] }, // 18
      { crewId: "b", name: "B", scores: [3, 3, 3, 3, 3, 2, 2, 2] }, // 17 + 2 = 19
    ];
    const position = (ruleVersion: string, crewId: string) =>
      projectStakes(input({ crews, ruleVersion }))[0].crews.find((crew) => crew.crewId === crewId)!.positionBefore;

    expect(position("season-v1", "a")).toBe(1);
    expect(position("season-v1", "b")).toBe(2);
    expect(position("season-v2", "a")).toBe(2);
    expect(position("season-v2", "b")).toBe(1);
  });

  it("ranks by the scaled total under season-v3, where season-v2 would differ", () => {
    const crews = [
      { crewId: "a", name: "A", scores: [3, 3, 3, 3] },
      { crewId: "b", name: "B", scores: [3, 3, 3, 1, 1, 1, 1, 1] },
    ];
    const position = (ruleVersion: string, expectedGames: number | undefined, crewId: string) =>
      projectStakes(input({ crews, ruleVersion, expectedGames }))[0].crews.find((crew) => crew.crewId === crewId)!.positionBefore;

    // season-v2: A = 12, B = 12 + 1 = 13 — B leads. season-v3 at 4 expected
    // games (3 + 1): A = 9 + 1.5 = 10.5, B = 9 + 0.5 = 9.5 — A leads.
    expect(position("season-v2", undefined, "b")).toBe(1);
    expect(position("season-v3", 4, "a")).toBe(1);
    expect(position("season-v3", 4, "b")).toBe(2);
  });

  it("breaks an equal Season total on the all-games total", () => {
    const crews = [
      { crewId: "a", name: "A", scores: [3, 3, 3, 3, 3, 2, 2, 2] }, // 17 + 2 = 19, total 21
      { crewId: "b", name: "B", scores: [3, 3, 3, 3, 3, 3, 2] }, // 18 + 1 = 19, total 20
    ];
    const [scenario] = projectStakes(input({ crews, ruleVersion: "season-v2" }));
    expect(scenario.crews.find((crew) => crew.crewId === "a")!.positionBefore).toBe(1);
    expect(scenario.crews.find((crew) => crew.crewId === "b")!.positionBefore).toBe(2);
  });

  it("shows a Crew passing another when the projected round score lifts its best six", () => {
    const scenarios = projectStakes(
      input({
        teamOne: { players: ["b1"] },
        players: [
          player({ name: "b1", crewId: "c2", crewName: "Second" }),
        ],
        crews: [
          { crewId: "c1", name: "First", scores: [3] },
          { crewId: "c2", name: "Second", scores: [3] },
        ],
      }),
    );
    const oneWins = scenarios.find((s) => s.outcome === "teamOne")!;
    const second = oneWins.crews.find((c) => c.crewId === "c2")!;
    const first = oneWins.crews.find((c) => c.crewId === "c1")!;
    // Second's member wins (3), First's member is not playing (0) → 6 vs 3.
    expect(second.roundScore).toBe(3);
    expect(second.positionBefore).toBe(2);
    expect(second.positionAfter).toBe(1);
    expect(second.passed).toBe(1);
    expect(first.passed).toBe(-1);
  });
});
