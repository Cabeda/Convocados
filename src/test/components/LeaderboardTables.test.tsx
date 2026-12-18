import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { cleanup, screen, fireEvent, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { LeaderboardTables, type LeaderboardPayload } from "~/components/LeaderboardTables";

afterEach(() => {
  cleanup();
});

const data: LeaderboardPayload = {
  scope: { type: "season", seasonId: "season-1", name: "Spring League", startsAt: null, endsAt: null },
  gamesCount: 4,
  players: [{ rank: 1, name: "Alice", crewName: "Red", points: 10, played: 4, wins: 3, draws: 1, losses: 0, goalsFor: 12, goalsAgainst: 4, goalDifference: 8, decidedBy: null, goals: 0, assists: 0, mvp: 0, games: [] }],
  crews: [{
    rank: 1,
    name: "Red",
    crewId: "crew-1",
    points: 10,
    tieBreakTotal: 10,
    roundsRepresented: 4,
    roundsCounted: 4,
    gameScores: [
      { gameId: "g1", score: 3, counted: true, credit: 1 },
      { gameId: "g2", score: 3, counted: true, credit: 1 },
      { gameId: "g3", score: 3, counted: true, credit: 1 },
      { gameId: "g4", score: 1, counted: true, credit: 1 },
    ],
  }],
};

describe("LeaderboardTables", () => {
  it("renders one Season standings surface with Player and Crew tabs", () => {
    renderWithTheme(<LeaderboardTables data={data} loading={false} selectedScopeId="season-1" seasonOptions={[{ id: "season-1", name: "Spring League", status: "completed" }]} onScopeChange={vi.fn()} />);

    expect(screen.getByText("Season standings")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Players" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Crews" })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("table", { name: "Player" })).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Crew" })).not.toBeInTheDocument();
    // Player standings keep their football statistics unchanged.
    expect(screen.getByText("10")).toBeInTheDocument();
    expect(screen.getByText("+8")).toBeInTheDocument();
    expect(screen.getByText("Red")).toBeInTheDocument();
  });

  it("switches to the Crew standings and back without changing the data or its order", () => {
    const ordered: LeaderboardPayload = {
      ...data,
      players: [
        data.players[0],
        { ...data.players[0], rank: 2, name: "Bob", points: 7, goalDifference: 1 },
        { ...data.players[0], rank: 3, name: "Cara", points: 4, goalDifference: -2 },
      ],
      crews: [data.crews[0], { ...data.crews[0], rank: 2, crewId: "crew-2", name: "Blue", points: 8 }],
    };
    renderWithTheme(<LeaderboardTables data={ordered} loading={false} selectedScopeId="season-1" seasonOptions={[]} onScopeChange={vi.fn()} />);

    const playerNames = () => within(screen.getByRole("table", { name: "Player" }))
      .getAllByRole("row").slice(1).map((row) => row.querySelectorAll("td")[1]?.textContent);
    expect(playerNames()).toEqual(["AliceRed", "BobRed", "CaraRed"]);

    fireEvent.click(screen.getByRole("tab", { name: "Crews" }));

    expect(screen.getByRole("tab", { name: "Players" })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tab", { name: "Crews" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("table", { name: "Player" })).not.toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Crew" })).toBeInTheDocument();
    expect(screen.getAllByText("4/4")).toHaveLength(2);
    expect(within(screen.getByRole("table", { name: "Crew" })).getAllByRole("row").slice(1)
      .map((row) => row.querySelectorAll("td")[1]?.textContent)).toEqual(["Red", "Blue"]);

    fireEvent.click(screen.getByRole("tab", { name: "Players" }));
    expect(playerNames()).toEqual(["AliceRed", "BobRed", "CaraRed"]);
  });

  it("labels the goal columns as TEAM goals while the player was on the pitch", () => {
    renderWithTheme(<LeaderboardTables data={data} loading={false} selectedScopeId="season-1" seasonOptions={[]} onScopeChange={vi.fn()} />);
    expect(screen.getByTitle("Team goals for (while on the pitch)")).toBeInTheDocument();
    expect(screen.getByTitle("Team goals against (while on the pitch)")).toBeInTheDocument();
    expect(screen.getByTitle("Team goal difference (while on the pitch)")).toBeInTheDocument();
  });

  it("links crew game-score chips to the single game page when eventId is provided", () => {
    renderWithTheme(<LeaderboardTables data={data} loading={false} selectedScopeId="season-1" seasonOptions={[]} onScopeChange={vi.fn()} eventId="evt-1" />);
    fireEvent.click(screen.getByRole("tab", { name: "Crews" }));
    const chip = screen.getByLabelText(/Game scores 1: 3/);
    expect(chip).toHaveAttribute("href", "/events/evt-1/games/g1");
  });

  it("labels rounds beyond the best six as half weight under season-v2", () => {
    const gameScores = [
      ...Array.from({ length: 6 }, (_, index) => ({ gameId: `g${index + 1}`, score: 3, counted: true, credit: 1 })),
      { gameId: "g7", score: 1, counted: false, credit: 0.5 },
    ];
    renderWithTheme(<LeaderboardTables data={{ ...data, ruleVersion: "season-v2", crews: [{ ...data.crews[0], gameScores }] }} loading={false} selectedScopeId="season-1" seasonOptions={[]} onScopeChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Crews" }));
    expect(screen.getByTitle("Counts at half weight")).toBeInTheDocument();
  });

  it("labels the scaled full and half rounds for a season-v3 Season", () => {
    const gameScores = [
      { gameId: "g1", score: 3, counted: true, credit: 1 },
      { gameId: "g2", score: 3, counted: true, credit: 1 },
      { gameId: "g3", score: 3, counted: true, credit: 1 },
      { gameId: "g4", score: 1, counted: false, credit: 0.5 },
    ];
    renderWithTheme(<LeaderboardTables data={{ ...data, ruleVersion: "season-v3", expectedGames: 4, crews: [{ ...data.crews[0], gameScores }] }} loading={false} selectedScopeId="season-1" seasonOptions={[]} onScopeChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Crews" }));
    expect(screen.getByTitle("Best 3 of 4 Games count fully, the rest count half")).toBeInTheDocument();
    expect(screen.getByTitle("The best 3 count fully, the next 1 count half")).toBeInTheDocument();
    expect(screen.getByTitle("Counts at half weight")).toBeInTheDocument();
    expect(within(screen.getByRole("table", { name: "Crew" })).getByText("4")).toBeInTheDocument();
  });

  it("labels the dropped and counted Crew chips with the season-v3 full count", () => {
    const gameScores = [
      { gameId: "g1", score: 3, counted: true, credit: 1 },
      { gameId: "g2", score: 3, counted: true, credit: 1 },
      { gameId: "g3", score: 3, counted: true, credit: 1 },
      { gameId: "g4", score: 1, counted: false, credit: 0.5 },
      { gameId: "g5", score: 0, counted: false, credit: 0 },
    ];
    renderWithTheme(<LeaderboardTables data={{ ...data, ruleVersion: "season-v3", expectedGames: 4, crews: [{ ...data.crews[0], gameScores }] }} loading={false} selectedScopeId="season-1" seasonOptions={[]} onScopeChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Crews" }));
    expect(screen.getAllByTitle("Counts toward the best 3")).toHaveLength(3);
    expect(screen.getByTitle("Dropped from the best 3")).toBeInTheDocument();
    expect(screen.getByTitle("Counts at half weight")).toBeInTheDocument();
  });

  it("keeps the legacy best-six chip tooltips for season-v1", () => {
    const gameScores = [
      { gameId: "g1", score: 3, counted: true, credit: 1 },
      { gameId: "g2", score: 0, counted: false, credit: 0 },
    ];
    renderWithTheme(<LeaderboardTables data={{ ...data, ruleVersion: "season-v1", crews: [{ ...data.crews[0], gameScores }] }} loading={false} selectedScopeId="season-1" seasonOptions={[]} onScopeChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Crews" }));
    expect(screen.getByTitle("Counts toward the best six")).toBeInTheDocument();
    expect(screen.getByTitle("Dropped from the best six")).toBeInTheDocument();
  });

  it("explains when no Crew standings exist", () => {
    renderWithTheme(<LeaderboardTables data={{ ...data, crews: [] }} loading={false} selectedScopeId="all" seasonOptions={[]} onScopeChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Crews" }));
    expect(screen.getByText("No Crew standings are available for this scope.")).toBeInTheDocument();
  });

  it("renders the crew-only surface without tabs when Player standings are replaced", () => {
    renderWithTheme(<LeaderboardTables data={data} loading={false} selectedScopeId="season-1" seasonOptions={[]} onScopeChange={vi.fn()} showPlayers={false} />);
    expect(screen.getByText("Season standings")).toBeInTheDocument();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.getByRole("table", { name: "Crew" })).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Player" })).not.toBeInTheDocument();
  });

  it("explains when competitive data is hidden for an Event-wide scope", () => {
    renderWithTheme(<LeaderboardTables data={{ ...data, hidden: true, scope: { ...data.scope, type: "event", seasonId: null, name: null } }} loading={false} selectedScopeId="all" seasonOptions={[]} onScopeChange={vi.fn()} />);
    expect(screen.getByText("Competitive standings are hidden for this event.")).toBeInTheDocument();
  });

  it("still renders the opted-in Season's Crew standings when player detail is hidden", () => {
    renderWithTheme(<LeaderboardTables data={{ ...data, hidden: true }} loading={false} selectedScopeId="season-1" seasonOptions={[]} onScopeChange={vi.fn()} showPlayers={false} />);
    expect(screen.getByText("Player details and per-game stats are hidden for this event.")).toBeInTheDocument();
    expect(screen.queryByText("Competitive standings are hidden for this event.")).not.toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Crew" })).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Player" })).not.toBeInTheDocument();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.getByText("Red")).toBeInTheDocument();
  });

  it("keeps the Players tab hidden on the history surface when a Season's detail is hidden", () => {
    renderWithTheme(<LeaderboardTables data={{ ...data, hidden: true }} loading={false} selectedScopeId="season-1" seasonOptions={[]} onScopeChange={vi.fn()} />);
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.getByRole("table", { name: "Crew" })).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Player" })).not.toBeInTheDocument();
  });

  it("keeps the detail-hidden note on a Season with no completed games", () => {
    renderWithTheme(<LeaderboardTables data={{ ...data, hidden: true, gamesCount: 0, crews: [] }} loading={false} selectedScopeId="season-1" seasonOptions={[]} onScopeChange={vi.fn()} />);
    expect(screen.getByText("Player details and per-game stats are hidden for this event.")).toBeInTheDocument();
    expect(screen.getByText("No completed competitive games in this scope.")).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Crew" })).not.toBeInTheDocument();
  });

  it("never shows the detail-hidden note for a fully hidden Event-wide scope", () => {
    renderWithTheme(<LeaderboardTables data={{ ...data, hidden: true, scope: { ...data.scope, type: "event", seasonId: null, name: null } }} loading={false} selectedScopeId="all" seasonOptions={[]} onScopeChange={vi.fn()} />);
    expect(screen.queryByText("Player details and per-game stats are hidden for this event.")).not.toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Crew" })).not.toBeInTheDocument();
  });

  it("does not offer cancelled Seasons as a leaderboard scope", () => {
    const { unmount } = renderWithTheme(<LeaderboardTables data={data} loading={false} selectedScopeId="active" seasonOptions={[{ id: "cancelled", name: "Cancelled League", status: "cancelled" }, { id: "active", name: "Active League", status: "active" }]} onScopeChange={vi.fn()} />);
    const comboboxes = screen.getAllByRole("combobox");
    fireEvent.mouseDown(comboboxes[comboboxes.length - 1]);

    expect(screen.queryByRole("option", { name: "Cancelled League" })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Active League" })).toBeInTheDocument();

    // Close the MUI menu and unmount synchronously: React 19 schedules menu
    // transition work outside act(), which otherwise flushes after jsdom
    // teardown and fails the run with an unhandled "window is not defined".
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    unmount();
  });
});

describe("LeaderboardTables — mobile crew standings", () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    window.matchMedia = ((query: string) => ({
      matches: query.includes("max-width"),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  });

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
  });

  it("shows the crew standings as cards on the Crew tab and the player table on the Player tab", () => {
    renderWithTheme(<LeaderboardTables data={data} loading={false} selectedScopeId="season-1" seasonOptions={[]} onScopeChange={vi.fn()} />);

    // The player league keeps the scrollable table and is the first tab.
    expect(screen.getByRole("table", { name: "Player" })).toBeInTheDocument();
    expect(screen.queryByTestId("crew-standings-mobile")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Crews" }));

    expect(screen.getByTestId("crew-standings-mobile")).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Player" })).not.toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Crew" })).not.toBeInTheDocument();
    expect(screen.getAllByText("Red").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("10").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/4\/4/)).toBeInTheDocument();
    // Game score chips still render.
    expect(screen.getByLabelText(/Game scores 1: 3/)).toBeInTheDocument();
  });

  it("labels the dropped chip with the season-v3 full count on the mobile crew cards", () => {
    const gameScores = [
      { gameId: "g1", score: 3, counted: true, credit: 1 },
      { gameId: "g2", score: 0, counted: false, credit: 0 },
    ];
    renderWithTheme(<LeaderboardTables data={{ ...data, ruleVersion: "season-v3", expectedGames: 4, crews: [{ ...data.crews[0], gameScores }] }} loading={false} selectedScopeId="season-1" seasonOptions={[]} onScopeChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Crews" }));
    expect(screen.getByTitle("Dropped from the best 3")).toBeInTheDocument();
  });
});
