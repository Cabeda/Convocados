import { describe, it, expect } from "vitest";
import { computeHistoryDeltas } from "~/pages/api/events/[id]/history/index";
import { computeSkillUpdates, type SkillPlayerInfo } from "~/lib/skill";

// History-page Elo chips must replay through the same OpenSkill engine that
// recalculateAllRatings writes to PlayerRating — not the retired naive K=32
// engine, whose deltas disagreed with every rating the app showed elsewhere.

function teams(a: string[], b: string[]) {
  return JSON.stringify([
    { team: "A", players: a.map((name, order) => ({ name, order })) },
    { team: "B", players: b.map((name, order) => ({ name, order })) },
  ]);
}

describe("computeHistoryDeltas", () => {
  it("matches a sequential OpenSkill replay and skips friendly games", () => {
    const history = [
      {
        id: "g1", status: "played", scoreOne: 11, scoreTwo: 5,
        legacyTeamsRaw: teams(["Ana", "Bob"], ["Cy", "Di"]),
        dateTime: new Date("2026-01-01T19:00:00Z"), isFriendly: false,
      },
      {
        id: "friendly", status: "played", scoreOne: 11, scoreTwo: 0,
        legacyTeamsRaw: teams(["Ana", "Bob"], ["Cy", "Di"]),
        dateTime: new Date("2026-01-08T19:00:00Z"), isFriendly: true,
      },
      {
        id: "g2", status: "played", scoreOne: 3, scoreTwo: 11,
        legacyTeamsRaw: teams(["Ana", "Cy"], ["Bob", "Di"]),
        dateTime: new Date("2026-01-15T19:00:00Z"), isFriendly: false,
      },
    ];

    const deltas = computeHistoryDeltas(history);

    // Expected: replay only the competitive games through computeSkillUpdates.
    const expected = new Map<string, { name: string; delta: number }[]>();
    const state = new Map<string, SkillPlayerInfo>();
    const replay = (id: string, a: string[], b: string[], s1: number, s2: number) => {
      const players = [...a, ...b].map((name) =>
        state.get(name) ?? { name, rating: 1000, gamesPlayed: 0 });
      const updates = computeSkillUpdates(players, [
        { team: "A", players: a.map((name, order) => ({ name, order })) },
        { team: "B", players: b.map((name, order) => ({ name, order })) },
      ], s1, s2);
      for (const u of updates) {
        state.set(u.name, { name: u.name, rating: u.newRating, gamesPlayed: (players.find((p) => p.name === u.name)?.gamesPlayed ?? 0) + 1, mu: u.mu, sigma: u.sigma });
      }
      expected.set(id, updates.map((u) => ({ name: u.name, delta: Math.round(u.delta) })));
    };
    replay("g1", ["Ana", "Bob"], ["Cy", "Di"], 11, 5);
    replay("g2", ["Ana", "Cy"], ["Bob", "Di"], 3, 11);

    expect(deltas.get("friendly")).toBeUndefined();
    expect(deltas.get("g1")).toEqual(expected.get("g1"));
    expect(deltas.get("g2")).toEqual(expected.get("g2"));
    // Sanity: the retired K=32 engine would have paid a first-game winner ~16;
    // OpenSkill pays a brand-new 2v2 winner a different (smaller) amount.
    expect(deltas.get("g1")!.find((d) => d.name === "Ana")!.delta).not.toBe(16);
  });

  it("seeds a player from their manual initial rating", () => {
    const history = [
      {
        id: "g1", status: "played", scoreOne: 11, scoreTwo: 5,
        legacyTeamsRaw: teams(["Ana", "Bob"], ["Cy", "Di"]),
        dateTime: new Date("2026-01-01T19:00:00Z"), isFriendly: false,
      },
    ];
    const withSeed = computeHistoryDeltas(history, new Map([["Ana", 1200]]));
    const updates = computeSkillUpdates(
      [{ name: "Ana", rating: 1200, gamesPlayed: 0 }],
      [
        { team: "A", players: [{ name: "Ana", order: 0 }, { name: "Bob", order: 1 }] },
        { team: "B", players: [{ name: "Cy", order: 0 }, { name: "Di", order: 1 }] },
      ],
      11, 5,
    );
    expect(withSeed.get("g1")!.find((d) => d.name === "Ana")!.delta)
      .toBe(Math.round(updates.find((u) => u.name === "Ana")!.delta));
  });
});
