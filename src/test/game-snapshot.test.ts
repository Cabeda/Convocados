import { describe, it, expect } from "vitest";
import { parseTeamsSnapshot } from "~/lib/gameSnapshot";

const valid = JSON.stringify([
  { team: "Ninjas", players: [{ name: "Alice" }, { name: "Bob" }] },
  { team: "Gunas", players: [{ name: "Cara" }, { name: "Dan" }] },
]);

describe("gameSnapshot", () => {
  describe("parseTeamsSnapshot", () => {
    it("parses a valid two-team snapshot", () => {
      expect(parseTeamsSnapshot(valid)).toEqual([
        { name: "Ninjas", players: ["Alice", "Bob"] },
        { name: "Gunas", players: ["Cara", "Dan"] },
      ]);
    });

    it("returns null for null or malformed input", () => {
      expect(parseTeamsSnapshot(null)).toBeNull();
      expect(parseTeamsSnapshot("not json")).toBeNull();
      expect(parseTeamsSnapshot(JSON.stringify([{ team: "Only", players: [{ name: "A" }] }]))).toBeNull();
    });

    it("rejects a snapshot with an empty team or player name", () => {
      expect(
        parseTeamsSnapshot(
          JSON.stringify([
            { team: "  ", players: [{ name: "A" }] },
            { team: "Gunas", players: [{ name: "B" }] },
          ]),
        ),
      ).toBeNull();
      expect(
        parseTeamsSnapshot(
          JSON.stringify([
            { team: "Ninjas", players: [{ name: "  " }] },
            { team: "Gunas", players: [{ name: "B" }] },
          ]),
        ),
      ).toBeNull();
    });

    it("rejects a team with no players", () => {
      expect(
        parseTeamsSnapshot(
          JSON.stringify([
            { team: "Ninjas", players: [] },
            { team: "Gunas", players: [{ name: "B" }] },
          ]),
        ),
      ).toBeNull();
    });

    it("rejects a duplicate player, within a side or across both, case-insensitively", () => {
      const sameSide = JSON.stringify([
        { team: "Ninjas", players: [{ name: "Alice" }, { name: " alice " }] },
        { team: "Gunas", players: [{ name: "Bob" }] },
      ]);
      const bothSides = JSON.stringify([
        { team: "Ninjas", players: [{ name: "Alice" }] },
        { team: "Gunas", players: [{ name: "ALICE" }] },
      ]);
      expect(parseTeamsSnapshot(sameSide)).toBeNull();
      expect(parseTeamsSnapshot(bothSides)).toBeNull();
    });

    it("keeps distinct names that merely share a prefix", () => {
      expect(
        parseTeamsSnapshot(
          JSON.stringify([
            { team: "Ninjas", players: [{ name: "Sam" }, { name: "Sammy" }] },
            { team: "Gunas", players: [{ name: "Bob" }] },
          ]),
        ),
      ).not.toBeNull();
    });
  });
});
