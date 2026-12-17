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

    it("rejects a duplicate player, within one side or across both sides", () => {
      // Same normalized name twice is the malformed record standings rejects,
      // so replay falls back to the Game instead of crediting a first-listed
      // side. Case and whitespace are normalized the same way there.
      expect(
        parseTeamsSnapshot(
          JSON.stringify([
            { team: "Ninjas", players: [{ name: "Alice" }, { name: " alice " }] },
            { team: "Gunas", players: [{ name: "Dan" }] },
          ]),
        ),
      ).toBeNull();
      expect(
        parseTeamsSnapshot(
          JSON.stringify([
            { team: "Ninjas", players: [{ name: "Alice" }, { name: "Bob" }] },
            { team: "Gunas", players: [{ name: "alice" }, { name: "Dan" }] },
          ]),
        ),
      ).toBeNull();
    });
  });
});
