import { cleanup, screen, within } from "@testing-library/react";
import { describe, expect, it, vi, afterEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { RosterRows } from "~/components/event/story/Lineup";
import type { Player } from "~/components/event/types";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

// ADR 0018: an auto-confirmed player is shown as "confirmed (auto)", distinct
// from an explicit yes (which carries no chip — answering is the distinction).
describe("RosterRows — confirmed (auto)", () => {
  const players: Player[] = [
    { id: "auto", name: "Auto", userId: null, autoConfirmed: true },
    { id: "explicit", name: "Explicit", userId: null, autoConfirmed: false },
    { id: "plain", name: "Plain", userId: null },
  ];

  it("chips only the auto-confirmed row", () => {
    renderWithTheme(<RosterRows players={players} viewerId={null} positionsEnabled={false} />);
    const rows = screen.getAllByTestId("roster-row");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText("confirmed (auto)")).toBeInTheDocument();
    expect(within(rows[1]).queryByText("confirmed (auto)")).not.toBeInTheDocument();
    expect(within(rows[2]).queryByText("confirmed (auto)")).not.toBeInTheDocument();
  });

  it("says it in the row's accessible name when the row is a button", () => {
    renderWithTheme(
      <RosterRows
        players={players}
        viewerId={null}
        positionsEnabled={false}
        canPress={() => true}
        onPress={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Options for Auto confirmed (auto)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Options for Explicit" })).toBeInTheDocument();
  });
});
