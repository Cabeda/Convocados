import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi, afterEach } from "vitest";
import { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { TeamField, columnsFor, linesOfSlots } from "~/components/TeamField";
import { cssFor } from "../emotionCss";
import { getFormationsForSport } from "~/lib/formations";
import type { Imatch } from "~/lib/random";

const initialMatches: Imatch[] = [
  { team: "Blue", players: [{ name: "Alice", order: 0 }, { name: "Carol", order: 1 }] },
  { team: "Red", players: [{ name: "Bob", order: 0 }] },
];

function TeamFieldHarness({
  shuffleKey = 0,
  ratingsMap,
  sport = "football-5v5",
  canEdit = true,
  initial = initialMatches,
  viewerTeam,
  viewerName,
  positions,
  onResultChange,
}: {
  shuffleKey?: number;
  ratingsMap?: Record<string, number>;
  sport?: string;
  canEdit?: boolean;
  initial?: Imatch[];
  viewerTeam?: number | null;
  viewerName?: string | null;
  positions?: Record<string, string | null | undefined>;
  onResultChange?: (m: Imatch[]) => void;
}) {
  const [matches, setMatches] = useState(initial);
  return (
    <TeamField
      matches={matches}
      onResultChange={(m) => {
        setMatches(m);
        onResultChange?.(m);
      }}
      ratingsMap={ratingsMap}
      shuffleKey={shuffleKey}
      sport={sport}
      canEdit={canEdit}
      viewerTeam={viewerTeam}
      viewerName={viewerName}
      positions={positions}
    />
  );
}

function mockHalfRects() {
  const halves = screen.getAllByTestId("field-half");
  const blue = halves.find((h) => h.getAttribute("data-team") === "Blue")!;
  const red = halves.find((h) => h.getAttribute("data-team") === "Red")!;
  vi.spyOn(blue, "getBoundingClientRect").mockReturnValue({
    left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100, x: 0, y: 0,
    toJSON: () => ({}),
  });
  vi.spyOn(red, "getBoundingClientRect").mockReturnValue({
    left: 101, right: 200, top: 0, bottom: 100, width: 99, height: 100, x: 101, y: 0,
    toJSON: () => ({}),
  });
  return { blue, red };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("TeamField", () => {
  it("renders both halves with their players", () => {
    renderWithTheme(<TeamFieldHarness />);

    const halves = screen.getAllByTestId("field-half");
    expect(halves).toHaveLength(2);
    expect(halves.map((h) => h.getAttribute("data-team"))).toEqual(["Blue", "Red"]);

    expect(screen.getByTestId("field-player-Alice")).toBeInTheDocument();
    expect(screen.getByTestId("field-player-Carol")).toBeInTheDocument();
    expect(screen.getByTestId("field-player-Bob")).toBeInTheDocument();
  });

  it("moves a player to the other half when dragged across the field", () => {
    const onResultChange = vi.fn();
    renderWithTheme(<TeamFieldHarness onResultChange={onResultChange} />);
    mockHalfRects();

    fireEvent.pointerDown(screen.getByTestId("field-player-Alice"), {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerUp(screen.getByTestId("team-field"), {
      pointerId: 1,
      clientX: 150,
      clientY: 50,
    });

    expect(onResultChange).toHaveBeenCalledTimes(1);
    const updated = onResultChange.mock.calls[0][0] as Imatch[];
    const red = updated.find((m) => m.team === "Red")!;
    const blue = updated.find((m) => m.team === "Blue")!;
    expect(red.players.map((p) => p.name)).toContain("Alice");
    expect(blue.players.map((p) => p.name)).toEqual(["Carol"]);
  });

  it("places a player into a specific slot when dropped on it", () => {
    const onResultChange = vi.fn();
    renderWithTheme(<TeamFieldHarness onResultChange={onResultChange} />);

    const targetSlot = screen.getByTestId("field-slot-Red-1");
    vi.spyOn(targetSlot, "getBoundingClientRect").mockReturnValue({
      left: 150, right: 160, top: 40, bottom: 50, width: 10, height: 10, x: 150, y: 40,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(screen.getByTestId("field-player-Alice"), {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerUp(screen.getByTestId("team-field"), {
      pointerId: 1,
      clientX: 155,
      clientY: 45,
    });

    const updated = onResultChange.mock.calls[0][0] as Imatch[];
    const red = updated.find((m) => m.team === "Red")!;
    expect(red.players.find((p) => p.name === "Alice")!.slot).toBe(1);
  });

  it("moves a player to the other half's first free slot with one tap and undoes it", () => {
    const onResultChange = vi.fn();
    renderWithTheme(<TeamFieldHarness onResultChange={onResultChange} />);

    const alice = screen.getByTestId("field-player-Alice");
    fireEvent.pointerDown(alice, {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerUp(screen.getByTestId("team-field"), {
      pointerId: 1,
      clientX: 10,
      clientY: 10,
    });

    expect(onResultChange).toHaveBeenCalledTimes(1);
    const moved = onResultChange.mock.calls[0][0] as Imatch[];
    expect(moved.find((m) => m.team === "Blue")!.players.map((p) => p.name)).toEqual(["Carol"]);
    const red = moved.find((m) => m.team === "Red")!;
    expect(red.players.map((p) => p.name)).toEqual(["Bob", "Alice"]);
    expect(red.players.find((p) => p.name === "Alice")!.slot).toBe(1);
    expect(screen.getByText("Alice moved to Red")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Undo"));

    expect(onResultChange).toHaveBeenCalledTimes(2);
    const restored = onResultChange.mock.calls[1][0] as Imatch[];
    expect(restored.find((m) => m.team === "Blue")!.players.map((p) => p.name)).toEqual([
      "Alice",
      "Carol",
    ]);
    expect(restored.find((m) => m.team === "Red")!.players.map((p) => p.name)).toEqual(["Bob"]);
  });

  it("does not tap-move when the pointer moved far enough to start a drag", () => {
    const onResultChange = vi.fn();
    renderWithTheme(<TeamFieldHarness onResultChange={onResultChange} />);

    fireEvent.pointerDown(screen.getByTestId("field-player-Alice"), {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerMove(screen.getByTestId("team-field"), {
      pointerId: 1,
      clientX: 40,
      clientY: 10,
    });
    fireEvent.pointerUp(screen.getByTestId("team-field"), {
      pointerId: 1,
      clientX: 12,
      clientY: 10,
    });

    expect(onResultChange).not.toHaveBeenCalled();
  });

  it("does not move a player dropped back on their own half", () => {
    const onResultChange = vi.fn();
    renderWithTheme(<TeamFieldHarness onResultChange={onResultChange} />);
    mockHalfRects();

    fireEvent.pointerDown(screen.getByTestId("field-player-Alice"), {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerUp(screen.getByTestId("team-field"), {
      pointerId: 1,
      clientX: 50,
      clientY: 50,
    });

    expect(onResultChange).not.toHaveBeenCalled();
  });

  it("does not move a player dropped outside every half", () => {
    const onResultChange = vi.fn();
    renderWithTheme(<TeamFieldHarness onResultChange={onResultChange} />);
    mockHalfRects();

    fireEvent.pointerDown(screen.getByTestId("field-player-Alice"), {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerUp(screen.getByTestId("team-field"), {
      pointerId: 1,
      clientX: 9999,
      clientY: 9999,
    });

    expect(onResultChange).not.toHaveBeenCalled();
  });

  it("renders a formation selector with the sport's options", () => {
    renderWithTheme(<TeamFieldHarness sport="football-5v5" />);

    const select = screen.getByTestId("field-formation-Blue");
    expect(select).toHaveTextContent("2-2");

    fireEvent.mouseDown(within(select).getByRole("combobox"));
    expect(screen.getByRole("option", { name: "1-2-1" })).toBeInTheDocument();
  });

  it("applies a new formation when one is chosen", () => {
    const onResultChange = vi.fn();
    renderWithTheme(<TeamFieldHarness onResultChange={onResultChange} />);

    const select = screen.getByTestId("field-formation-Blue");
    fireEvent.mouseDown(within(select).getByRole("combobox"));
    fireEvent.click(screen.getByRole("option", { name: "1-2-1" }));

    expect(onResultChange).toHaveBeenCalledTimes(1);
    const updated = onResultChange.mock.calls[0][0] as Imatch[];
    expect(updated.find((m) => m.team === "Blue")!.formation).toBe("1-2-1");
  });

  it("exposes a transient shuffle state when the shuffle key changes", () => {
    vi.useFakeTimers();
    const { rerender } = renderWithTheme(<TeamFieldHarness shuffleKey={0} />);

    rerender(<TeamFieldHarness shuffleKey={1} />);
    expect(screen.getByTestId("team-field")).toHaveAttribute("data-shuffling", "true");

    act(() => vi.advanceTimersByTime(700));
    expect(screen.getByTestId("team-field")).toHaveAttribute("data-shuffling", "false");
  });

  it("shows the average rating per team when ratings are available", () => {
    renderWithTheme(
      <TeamFieldHarness ratingsMap={{ Alice: 1200, Carol: 1000, Bob: 800 }} />,
    );

    expect(screen.getByTestId("field-half-elo-Blue")).toHaveTextContent("rating 1100");
    expect(screen.getByTestId("field-half-elo-Red")).toHaveTextContent("rating 800");
  });

  it("is read-only when the viewer cannot edit teams", () => {
    const onResultChange = vi.fn();
    renderWithTheme(<TeamFieldHarness canEdit={false} onResultChange={onResultChange} />);

    expect(screen.getByTestId("team-field")).toHaveAttribute("data-can-edit", "false");
    expect(screen.getByTestId("field-formation-Blue")).toHaveTextContent("2-2");
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByTestId("field-slot-Red-1")).not.toBeInTheDocument();

    mockHalfRects();
    fireEvent.pointerDown(screen.getByTestId("field-player-Alice"), { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(screen.getByTestId("team-field"), { pointerId: 1, clientX: 150, clientY: 50 });

    expect(onResultChange).not.toHaveBeenCalled();
  });

  it("moves a player with a click or a key press, without a pointer", () => {
    const onResultChange = vi.fn();
    renderWithTheme(<TeamFieldHarness onResultChange={onResultChange} />);

    fireEvent.click(screen.getByRole("button", { name: "Move Carol to Red" }));

    const moved = onResultChange.mock.calls[0][0] as Imatch[];
    expect(moved.find((m) => m.team === "Red")!.players.map((p) => p.name)).toEqual(["Bob", "Carol"]);
    expect(screen.getByText("Carol moved to Red")).toBeInTheDocument();
  });

  it("moves rather than swaps when the other half has no free spot, so the teams change size", () => {
    const onResultChange = vi.fn();
    renderWithTheme(<TeamFieldHarness initial={sizedTeams(5)} sport="football-5v5" onResultChange={onResultChange} />);

    fireEvent.click(screen.getByTestId("field-player-Ana Silva"));

    const moved = onResultChange.mock.calls[0][0] as Imatch[];
    expect(moved.find((m) => m.team === "Blue")!.players).toHaveLength(4);
    expect(moved.find((m) => m.team === "Red")!.players).toHaveLength(6);
    expect(within(screen.getByRole("group", { name: "Red" })).getByTestId("field-player-Ana Silva")).toBeInTheDocument();
  });

  it("still undoes after the server refilled the slots, but not after a different edit", () => {
    const onResultChange = vi.fn();
    const { rerender } = renderWithTheme(<TeamField matches={initialMatches} onResultChange={onResultChange} sport="football-5v5" />);

    fireEvent.click(screen.getByTestId("field-player-Alice"));
    const moved = onResultChange.mock.calls[0][0] as Imatch[];
    // What the server sends back: the same people on the same teams, slots and order settled differently.
    const settled = moved.map((m) => ({ ...m, players: [...m.players].reverse().map((p, i) => ({ ...p, order: i, slot: i })) }));
    rerender(<TeamField matches={settled} onResultChange={onResultChange} sport="football-5v5" />);
    fireEvent.click(screen.getByText("Undo"));
    expect(onResultChange).toHaveBeenCalledTimes(2);

    onResultChange.mockClear();
    fireEvent.click(screen.getByTestId("field-player-Bob"));
    const second = onResultChange.mock.calls[0][0] as Imatch[];
    rerender(<TeamField matches={second.map((m) => ({ ...m, players: m.players.filter((p) => p.name !== "Carol") }))} onResultChange={onResultChange} sport="football-5v5" />);
    fireEvent.click(screen.getByText("Undo"));
    expect(onResultChange).toHaveBeenCalledTimes(1);
  });

  it("names every marker for a screen reader, the viewer included", () => {
    renderWithTheme(<TeamFieldHarness viewerTeam={1} viewerName="Bob" />);

    expect(screen.getByRole("button", { name: "Move Bob to Blue (you)" })).toBeInTheDocument();
    expect(screen.getByTestId("field-player-Bob")).toHaveAttribute("data-you", "true");
    expect(screen.getByTestId("field-player-Alice")).not.toHaveAttribute("data-you");
    expect(screen.getByRole("group", { name: "Red" })).toHaveAttribute("data-viewer-team", "true");
    expect(screen.getByRole("group", { name: "Blue" })).not.toHaveAttribute("data-viewer-team");
  });

  it("calls the stock teams Team 1 and Team 2 and a renamed team by its name", () => {
    renderWithTheme(
      <TeamFieldHarness initial={[{ team: "Reds", players: [{ name: "Ana Silva", order: 0 }] }, { team: "Gunas", players: [{ name: "Bruno Costa", order: 0 }] }]} />,
    );

    expect(screen.getByRole("group", { name: "Reds" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Team 2" })).toBeInTheDocument();
    // First name and last initial, like the list; the full name is the accessible one.
    expect(screen.getByTestId("field-player-Ana Silva")).toHaveTextContent("Ana S.");
    expect(screen.getByRole("button", { name: "Move Ana Silva to Team 2" })).toBeInTheDocument();
  });

  it("shows a rating only when ratings are passed, and a position only when positions are", () => {
    const { unmount } = renderWithTheme(<TeamFieldHarness />);
    expect(screen.getByTestId("field-player-Alice")).toHaveTextContent(/^Alice$/);
    expect(screen.queryByText(/rating/)).not.toBeInTheDocument();
    unmount();

    renderWithTheme(<TeamFieldHarness ratingsMap={{ Alice: 1200 }} positions={{ Alice: "GK" }} />);
    expect(screen.getByTestId("field-player-Alice")).toHaveTextContent("GK 1200");
    expect(screen.getByTestId("field-player-Alice")).toHaveTextContent("Goalkeeper");
    expect(screen.getByTestId("field-player-Carol")).not.toHaveTextContent("GK");
  });

  it("lines the pitch up by formation: the goalkeeper first, then each line in turn", () => {
    renderWithTheme(<TeamFieldHarness initial={sizedTeams(11)} sport="football-11v11" />);

    const blue = screen.getByRole("group", { name: "Blue" });
    const lines = within(blue).getAllByTestId("field-line");
    expect(lines.map((l) => within(l).queryAllByTestId(/^field-player-/).length)).toEqual([1, 4, 4, 2]);
    // The other team defends the other goal: same DOM order, mirrored on screen.
    const red = screen.getByRole("group", { name: "Red" });
    expect(within(red).getAllByTestId("field-line")).toHaveLength(4);
  });

  it("puts someone the formation has no room for on the front line", () => {
    renderWithTheme(<TeamFieldHarness initial={sizedTeams(8)} sport="football-5v5" />);

    const blue = screen.getByRole("group", { name: "Blue" });
    const lines = within(blue).getAllByTestId("field-line");
    expect(lines.map((l) => within(l).queryAllByTestId(/^field-player-/).length)).toEqual([1, 2, 5]);
  });

  it("changes a team's formation from the keyboard-reachable select", () => {
    const onResultChange = vi.fn();
    renderWithTheme(<TeamFieldHarness sport="football-11v11" initial={sizedTeams(11)} onResultChange={onResultChange} />);

    expect(screen.getByRole("combobox", { name: "Formation Blue" })).toBeInTheDocument();
    fireEvent.mouseDown(within(screen.getByTestId("field-formation-Red")).getByRole("combobox"));
    fireEvent.click(screen.getByRole("option", { name: "4-3-3" }));

    const updated = onResultChange.mock.calls[0][0] as Imatch[];
    expect(updated.find((m) => m.team === "Red")!.formation).toBe("4-3-3");
    expect(updated.find((m) => m.team === "Blue")!.formation).toBe("4-4-2");
  });

  describe.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])("with %i per side", (per) => {
    it.each(["football-5v5", "football-11v11", "basketball", "padel", "other"])("shows every player exactly once on %s", (sport) => {
      const teams = sizedTeams(per);
      renderWithTheme(<TeamFieldHarness initial={teams} sport={sport} />);

      const shown = screen.getAllByTestId(/^field-player-/).map((el) => el.getAttribute("data-testid"));
      const expected = teams.flatMap((m) => m.players.map((p) => `field-player-${p.name}`));
      expect([...shown].sort()).toEqual([...expected].sort());
      expect(new Set(shown).size).toBe(per * 2);
      for (const half of screen.getAllByTestId("field-half")) {
        expect(within(half).getAllByTestId(/^field-player-/)).toHaveLength(per);
      }
    });
  });
});

describe("TeamField layout rules", () => {
  it("groups a formation's slots into the lines they were drawn in", () => {
    for (const sport of ["football-5v5", "football-7v7", "football-11v11", "futsal", "basketball", "volleyball", "padel", "other"]) {
      for (const f of getFormationsForSport(sport)) {
        const lines = linesOfSlots(f.slots);
        expect(lines.flat()).toEqual(f.slots.map((_, i) => i));
      }
    }
    expect(linesOfSlots(getFormationsForSport("football-11v11")[0].slots).map((l) => l.length)).toEqual([1, 4, 4, 2]);
  });

  it("splits a line that does not fit into balanced rows, never an orphan", () => {
    expect(columnsFor(1, 300)).toBe(1);
    expect(columnsFor(4, 340)).toBe(4);
    expect(columnsFor(5, 340)).toBe(3);
    expect(columnsFor(5, 568)).toBe(5);
    expect(columnsFor(5, 256)).toBe(3);
    expect(columnsFor(4, 256)).toBe(2);
    expect(columnsFor(5, 170)).toBe(2);
    expect(columnsFor(3, 10)).toBe(1);
  });
});

describe("TeamField crew chips", () => {
  it("shows the crew race chip at phone width instead of hiding it below sm", () => {
    renderWithTheme(
      <TeamField
        matches={initialMatches}
        onResultChange={() => undefined}
        sport="football-5v5"
        canEdit={false}
        crewChipsByTeamIndex={[[{ crewId: "c1", name: "Wolves", roundScore: 2, positionAfter: 2, passed: 1 }], []]}
      />,
    );
    const chip = screen.getByTestId("field-crew-chip-c1");
    expect(chip).toBeInTheDocument();
    // The regression this guards: `display: { xs: "none" }` compiled to a
    // max-width media query hiding the chip on every phone.
    expect(cssFor(chip)).not.toMatch(/display:\s*none/);
  });
});

/** Two teams of `per` players: names of very different lengths, one with an emoji and one in CJK. */
function sizedTeams(per: number): Imatch[] {
  const pool = ["Ana Silva", "Bruno", "Marta Silva-Nogueira", "李小龍", "Rui ⚽ Costa", "Zé", "João Pedro Albuquerque Mendonça", "Inês Ribeiro", "Tomás Ventura", "Beatriz Lopes", "Nuno Matos", "Sara Pinto", "Vasco Rocha", "Xavier Teles", "Yara Uchoa", "Wilson Xu", "Eva Faria", "Hugo Inácio", "Carla Dias", "Diogo Eira", "Filipe Gomes", "Gabriela Henriques"];
  const make = (offset: number) => Array.from({ length: per }, (_, i) => ({ name: pool[offset + i], order: i }));
  return [{ team: "Blue", players: make(0) }, { team: "Red", players: make(11) }];
}
