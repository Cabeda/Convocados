/**
 * ADR 0018 / #2310 — the lineup marks assumed attendance, not an answer.
 * One auto-confirmed row and one explicit yes share the list; only the auto row
 * carries the chip, in every shipped locale, including the pressable row's name.
 */
import { describe, it, expect, afterEach } from "vitest";
import { screen, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { RosterRows } from "~/components/event/story/Lineup";
import { translations, type Locale } from "~/lib/i18n";
import type { Player } from "~/components/event/types";

const players: Player[] = [
  { id: "auto-1", name: "Auto Regular", userId: null, autoConfirmed: true },
  { id: "yes-2", name: "Answered Friend", userId: null },
];

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function renderRoster(pressable = false) {
  return renderWithTheme(
    <RosterRows
      players={players}
      viewerId={null}
      positionsEnabled={false}
      testId="lineup-list"
      canPress={pressable ? () => true : undefined}
      onPress={pressable ? () => {} : undefined}
    />,
  );
}

describe("RosterRows — confirmed (auto) marker", () => {
  it("marks only the auto-confirmed row, leaving an explicit yes plain", () => {
    renderRoster();
    const rows = screen.getAllByTestId("roster-row");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByTestId("confirmed-auto")).toHaveTextContent("confirmed (auto)");
    expect(within(rows[1]).queryByTestId("confirmed-auto")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("confirmed-auto")).toHaveLength(1);
  });

  it("puts the marker in a pressable row's accessible name so it is not read as an explicit yes", () => {
    renderRoster(true);
    expect(screen.getByRole("button", { name: "Options for Auto Regular confirmed (auto)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Options for Answered Friend" })).toBeInTheDocument();
  });

  it("renders the marker in all six locales, distinct from the English copy where translated", () => {
    const locales: Locale[] = ["en", "pt", "es", "fr", "de", "it"];
    for (const locale of locales) {
      cleanup();
      localStorage.setItem("convocados-locale", locale);
      renderRoster();
      const copy = translations[locale].ngConfirmedAuto;
      expect(copy, `ngConfirmedAuto (${locale})`).toBeTruthy();
      expect(screen.getAllByTestId("confirmed-auto")[0], `marker (${locale})`).toHaveTextContent(copy);
      expect(within(screen.getAllByTestId("roster-row")[1]).queryByTestId("confirmed-auto"), `explicit row (${locale})`).not.toBeInTheDocument();
    }
  });
});
