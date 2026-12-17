import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import SeasonPage from "~/components/SeasonPage";

const JSON_HEADERS = { "Content-Type": "application/json" };
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: JSON_HEADERS });

function season(status: string, crewPoints: number, hidden = false) {
  return {
    season: {
      id: "season-1", name: "September Season", status,
      registrationOpensAt: "2026-09-01T00:00:00.000Z", registrationClosesAt: "2026-09-30T00:00:00.000Z",
      crews: [], hasOtherLiveSeason: false,
      leaderboard: {
        scope: { type: "season", seasonId: "season-1", name: "September Season", startsAt: null, endsAt: null },
        gamesCount: 1, hidden, players: [],
        crews: [{ rank: 1, crewId: "c1", name: "Brothers", points: crewPoints, tieBreakTotal: crewPoints, roundsCounted: 1, roundsRepresented: 1, gameScores: [] }],
      },
    },
  };
}

const rank = { seasonId: "season-1", players: [], edges: [0, 3, 6, 10, 14, 18], expectedGames: 10, maxPoints: 30, anchor: 0, gamesCount: 1, enabled: true, youName: null };

function route(status: string) {
  let crewPoints = 3;
  vi.mocked(fetch).mockImplementation((input) => {
    const url = String(input);
    if (url.endsWith("/rank")) return Promise.resolve(json(rank));
    if (url.includes("crew-proposals")) return Promise.resolve(json({ canPropose: false, canReview: false, candidates: [], proposals: [] }));
    return Promise.resolve(json(season(status, crewPoints)));
  });
  return { bump: () => { crewPoints = 7; } };
}
const seasonGets = () => vi.mocked(fetch).mock.calls.filter(([u]) => String(u) === "/api/events/event-1/seasons/season-1").length;
const rankGets = () => vi.mocked(fetch).mock.calls.filter(([u]) => String(u).endsWith("/rank")).length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("SeasonPage — live standings", () => {
  it("refetches the standings and the rank table every 15 s while the Season is active, without a loading flash", async () => {
    const server = route("active");
    renderWithTheme(<SeasonPage eventId="event-1" seasonId="season-1" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("Brothers")).toBeInTheDocument();
    const before = { season: seasonGets(), rank: rankGets() };

    server.bump();
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(seasonGets()).toBe(before.season + 1);
    expect(rankGets()).toBe(before.rank + 1);
    // The page stays put while it refreshes; only the numbers move.
    expect(screen.getByRole("heading", { name: "September Season" })).toBeInTheDocument();
    expect(screen.getByText("7")).toBeInTheDocument();
  });

  it("does not poll a completed Season: nothing about it can change", async () => {
    route("completed");
    renderWithTheme(<SeasonPage eventId="event-1" seasonId="season-1" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const before = { season: seasonGets(), rank: rankGets() };
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(seasonGets()).toBe(before.season);
    expect(rankGets()).toBe(before.rank);
  });

  it("keeps Crew standings visible when the embedded leaderboard hides player detail", async () => {
    vi.mocked(fetch).mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/rank")) return Promise.resolve(json(rank));
      if (url.includes("crew-proposals")) return Promise.resolve(json({ canPropose: false, canReview: false, candidates: [], proposals: [] }));
      return Promise.resolve(json(season("active", 3, true)));
    });
    renderWithTheme(<SeasonPage eventId="event-1" seasonId="season-1" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("Brothers")).toBeInTheDocument();
  });
});
