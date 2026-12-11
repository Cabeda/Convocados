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

    it("trims team and player names", () => {
      expect(
        parseTeamsSnapshot(
          JSON.stringify([
            { team: " Ninjas ", players: [{ name: " Alice " }, { name: "Bob" }] },
            { team: "Gunas", players: [{ name: " Cara" }, { name: "Dan " }] },
          ]),
        ),
      ).toEqual([
        { name: "Ninjas", players: ["Alice", "Bob"] },
        { name: "Gunas", players: ["Cara", "Dan"] },
      ]);
    });

    it("rejects a player listed twice within one team", () => {
      expect(
        parseTeamsSnapshot(
          JSON.stringify([
            { team: "Ninjas", players: [{ name: "Alice" }, { name: "Alice" }] },
            { team: "Gunas", players: [{ name: "Cara" }] },
          ]),
        ),
      ).toBeNull();
    });

    it("rejects a player listed on both teams, including case/space variants", () => {
      expect(
        parseTeamsSnapshot(
          JSON.stringify([
            { team: "Ninjas", players: [{ name: "Alice" }] },
            { team: "Gunas", players: [{ name: " alice " }] },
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
  });
});
