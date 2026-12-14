import { describe, expect, it } from "vitest";
import {
  calculateLeaderboard,
  type GameStatsByGame,
  type LeaderboardGame,
  type PlayerStanding,
  type SeasonMember,
} from "~/lib/leaderboard";

let counter = 0;
function game(
  id: string,
  scoreOne: number,
  scoreTwo: number,
  teamOne: string[],
  teamTwo: string[],
): LeaderboardGame {
  counter += 1;
  return {
    id,
    dateTime: new Date(Date.UTC(2026, 0, counter)),
    status: "played",
    isFriendly: false,
    scoreOne,
    scoreTwo,
    teams: [
      { name: "Ninjas", players: teamOne },
      { name: "Gunas", players: teamTwo },
    ],
  };
}

function members(...names: string[]): SeasonMember[] {
  return names.map((name) => ({ membershipId: `m-${name}`, name, crewId: null, crewName: null, withdrawnAt: null }));
}

function rows(result: ReturnType<typeof calculateLeaderboard>, ...names: string[]): PlayerStanding[] {
  return names.map((name) => result.players.find((p) => p.name === name)!);
}

describe("Season table order and Places (ADR 0058)", () => {
  it("orders by RP first", () => {
    const result = calculateLeaderboard(
      [game("g1", 1, 0, ["Ana"], ["Guest"]), game("g2", 0, 3, ["Bea"], ["Guest"])],
      members("Ana", "Bea"),
    );
    // The guest who played ranks too: Ana and Guest both have 3 RP, Ana played fewer games.
    expect(result.players.map((p) => p.name)).toEqual(["Ana", "Guest", "Bea"]);
    expect(result.players.map((p) => p.rank)).toEqual([1, 2, 3]);
    expect(result.players[0].decidedBy).toBe("games");
    expect(result.players[1].decidedBy).toBe("rp");
  });

  it("breaks equal RP with fewer games played", () => {
    // Ana: one win (3 pts, 1 game). Bea: one win and one draw... no — one win, one loss (3 pts, 2 games).
    const result = calculateLeaderboard(
      [
        game("g1", 1, 0, ["Ana"], ["Guest"]),
        game("g2", 1, 0, ["Bea"], ["Guest"]),
        game("g3", 0, 1, ["Bea"], ["Guest"]),
      ],
      members("Ana", "Bea"),
    );
    const [ana, bea] = rows(result, "Ana", "Bea");
    expect([ana.points, bea.points]).toEqual([3, 3]);
    expect([ana.played, bea.played]).toEqual([1, 2]);
    expect(result.players.map((p) => p.name)).toEqual(["Ana", "Bea", "Guest"]);
    expect(ana.decidedBy).toBe("games");
  });

  it("breaks equal RP and games with goal difference", () => {
    const result = calculateLeaderboard(
      [game("g1", 4, 0, ["Ana"], ["Guest"]), game("g2", 1, 0, ["Bea"], ["Guest"])],
      members("Ana", "Bea"),
    );
    const [ana, bea] = rows(result, "Ana", "Bea");
    expect([ana.goalDifference, bea.goalDifference]).toEqual([4, 1]);
    expect(result.players.map((p) => p.name)).toEqual(["Ana", "Bea", "Guest"]);
    expect(ana.decidedBy).toBe("goalDifference");
  });

  it("breaks equal goal difference with goals for", () => {
    const result = calculateLeaderboard(
      [game("g1", 3, 1, ["Ana"], ["Guest"]), game("g2", 2, 0, ["Bea"], ["Guest"])],
      members("Ana", "Bea"),
    );
    const [ana, bea] = rows(result, "Ana", "Bea");
    expect([ana.goalDifference, bea.goalDifference]).toEqual([2, 2]);
    expect([ana.goalsFor, bea.goalsFor]).toEqual([3, 2]);
    expect(result.players.map((p) => p.name)).toEqual(["Ana", "Bea", "Guest"]);
    expect(ana.decidedBy).toBe("goalsFor");
  });

  it("breaks equal RP, games, goal difference and goals for with wins", () => {
    // Ana: W 3-0, L 0-1, L 0-2 -> 3 pts, 3 games, GF 3, GA 3. Bea: three 1-1 draws -> 3 pts, 3 games, GF 3, GA 3.
    const result = calculateLeaderboard(
      [
        game("a1", 3, 0, ["Ana"], ["Guest"]),
        game("a2", 0, 1, ["Ana"], ["Guest"]),
        game("a3", 0, 2, ["Ana"], ["Guest"]),
        game("b1", 1, 1, ["Bea"], ["Guest"]),
        game("b2", 1, 1, ["Bea"], ["Guest"]),
        game("b3", 1, 1, ["Bea"], ["Guest"]),
      ],
      members("Ana", "Bea"),
    );
    const [ana, bea] = rows(result, "Ana", "Bea");
    expect([ana.points, bea.points]).toEqual([3, 3]);
    expect([ana.played, bea.played]).toEqual([3, 3]);
    expect([ana.goalDifference, bea.goalDifference]).toEqual([0, 0]);
    expect([ana.goalsFor, bea.goalsFor]).toEqual([3, 3]);
    expect([ana.wins, bea.wins]).toEqual([1, 0]);
    // Guest played every game (9 RP) and tops the table; Ana still beats Bea on wins.
    expect(result.players.map((p) => p.name)).toEqual(["Guest", "Ana", "Bea"]);
    expect(ana.decidedBy).toBe("wins");
  });

  it("shares one Place between rows level on every criterion and never splits it by name", () => {
    const result = calculateLeaderboard(
      [
        game("g1", 1, 0, ["Zed"], ["Guest"]),
        game("g2", 1, 0, ["Amy"], ["Guest"]),
      ],
      members("Zed", "Amy"),
    );
    expect(result.players.map((p) => p.name)).toEqual(["Amy", "Zed", "Guest"]); // display order only
    expect(result.players.map((p) => p.rank)).toEqual([1, 1, 3]);
    expect(result.players.map((p) => p.decidedBy)).toEqual([null, "rp", null]);
  });

  it("numbers Places 1, 2, 2, 4 and reports what separates each row from the one below", () => {
    const result = calculateLeaderboard(
      [
        game("g1", 1, 0, ["Ana"], ["Guest"]),
        game("g2", 1, 0, ["Ana"], ["Guest"]),
        game("g3", 1, 0, ["Bea"], ["Guest"]),
        game("g4", 1, 0, ["Cy"], ["Guest"]),
        game("g5", 0, 1, ["Dee"], ["Guest"]),
      ],
      members("Ana", "Bea", "Cy", "Dee"),
    );
    // Guest (3 RP from 5 games) sits between the shared Place 2 and Dee.
    expect(result.players.map((p) => [p.name, p.rank])).toEqual([
      ["Ana", 1],
      ["Bea", 2],
      ["Cy", 2],
      ["Guest", 4],
      ["Dee", 5],
    ]);
    expect(result.players.map((p) => p.decidedBy)).toEqual(["rp", null, "games", "rp", null]);
  });

  it("places a member who played and lost above a member who has not played at all", () => {
    const result = calculateLeaderboard([game("g1", 1, 0, ["Ana"], ["Bea"])], members("Ana", "Bea", "Cy"));
    expect(result.players.map((p) => [p.name, p.rank])).toEqual([["Ana", 1], ["Bea", 2], ["Cy", 3]]);
  });

  it("gives members with no games a Place level with each other", () => {
    const result = calculateLeaderboard([game("g1", 1, 0, ["Ana"], ["Guest"])], members("Ana", "Bea", "Cy"));
    // Guest played and lost, so ranks above the members who have not played at all.
    expect(result.players.map((p) => [p.name, p.rank])).toEqual([["Ana", 1], ["Guest", 2], ["Bea", 3], ["Cy", 3]]);
    expect(result.players[3].played).toBe(0);
    expect(result.players[3].games).toEqual([]);
  });
});

describe("per-game results", () => {
  it("records side, scores, result and RP for every game, oldest first", () => {
    const result = calculateLeaderboard(
      [
        game("g1", 3, 1, ["Ana"], ["Bea"]),
        game("g2", 2, 2, ["Bea"], ["Ana"]),
        game("g3", 0, 2, ["Ana"], ["Bea"]),
      ],
      members("Ana", "Bea"),
    );
    const [ana, bea] = rows(result, "Ana", "Bea");
    expect(ana.games.map((g) => [g.gameId, g.side, g.ownScore, g.opponentScore, g.result, g.rp])).toEqual([
      ["g1", 1, 3, 1, "W", 3],
      ["g2", 2, 2, 2, "D", 1],
      ["g3", 1, 0, 2, "L", 0],
    ]);
    expect(bea.games.map((g) => [g.side, g.result, g.rp])).toEqual([[2, "L", 0], [1, "D", 1], [2, "W", 3]]);
    expect(ana.games[0].dateTime).toBe(new Date(Date.UTC(2026, 0, counter - 2)).toISOString());
    expect(ana.games.reduce((sum, g) => sum + g.rp, 0)).toBe(ana.points);
  });

  it("defaults goals, assists and MVP to zero until the server fills them", () => {
    const result = calculateLeaderboard([game("g1", 1, 0, ["Ana"], ["Guest"])], members("Ana"));
    expect(result.players[0]).toMatchObject({ goals: 0, assists: 0, mvp: 0 });
    expect(result.players[0].games[0]).toMatchObject({ goals: 0, assists: 0, mvp: false });
  });

  it("fills per-game and season goals, assists and MVP from the supplied stats, matching names loosely", () => {
    const gameStats: GameStatsByGame = new Map([
      ["g1", new Map([["ana", { goals: 2, assists: 1, mvp: true }]])],
      ["g2", new Map([["ana", { goals: 1, assists: 0, mvp: false }], ["bea", { goals: 0, assists: 3, mvp: true }]])],
    ]);
    const result = calculateLeaderboard(
      [game("g1", 3, 0, ["Ana"], ["Bea"]), game("g2", 1, 1, ["Ana"], ["Bea"])],
      members("Ana", "Bea"),
      { gameStats },
    );
    const [ana, bea] = rows(result, "Ana", "Bea");
    expect(ana).toMatchObject({ goals: 3, assists: 1, mvp: 1 });
    expect(ana.games.map((g) => [g.goals, g.assists, g.mvp])).toEqual([[2, 1, true], [1, 0, false]]);
    expect(bea).toMatchObject({ goals: 0, assists: 3, mvp: 1 });
  });

  it("never lets goals, assists or MVP change the order", () => {
    const gameStats: GameStatsByGame = new Map([["g2", new Map([["bea", { goals: 9, assists: 9, mvp: true }]])]]);
    const result = calculateLeaderboard(
      [game("g1", 1, 0, ["Ana"], ["Guest"]), game("g2", 1, 0, ["Bea"], ["Guest"])],
      members("Ana", "Bea"),
      { gameStats },
    );
    expect(result.players.map((p) => p.name)).toEqual(["Ana", "Bea", "Guest"]);
    expect(result.players.map((p) => p.rank)).toEqual([1, 1, 3]);
  });
});
