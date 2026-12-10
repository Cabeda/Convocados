import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { screen, cleanup, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import SeasonPage from "~/components/SeasonPage";
import SeasonListPage from "~/components/SeasonListPage";
import CrewProposalPanel from "~/components/CrewProposalPanel";
import { LeaderboardTables, type LeaderboardPayload } from "~/components/LeaderboardTables";

// The typed client parses JSON by content type; a bare `new Response(body)` is text/plain.
const JSON_HEADERS = { "Content-Type": "application/json" };

const emptyProposalPanel = { canPropose: false, canReview: false, candidates: [], proposals: [] };

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("SeasonPage conditional states", () => {
  it("shows a spinner while the Season is loading", async () => {
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}));
    renderWithTheme(<SeasonPage eventId="event-1" seasonId="season-1" />);
    expect(screen.getAllByRole("progressbar").length).toBeGreaterThan(0);
  });

  it("surfaces a season load error", async () => {
    vi.mocked(fetch).mockImplementation((input) => {
      const url = String(input);
      if (url.includes("crew-proposals")) {
        return Promise.resolve(new Response(JSON.stringify(emptyProposalPanel), { status: 200, headers: JSON_HEADERS }));
      }
      return Promise.resolve(new Response(JSON.stringify({ error: "Boom" }), { status: 500, headers: JSON_HEADERS }));
    });

    renderWithTheme(<SeasonPage eventId="event-1" seasonId="season-1" />);

    expect(await screen.findByText("Boom")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Recommend Crews" })).not.toBeInTheDocument();
  });

  it("asks the viewer to sign in when the Season request is unauthorized", async () => {
    vi.mocked(fetch).mockImplementation((input) => {
      const url = String(input);
      if (url.includes("crew-proposals")) {
        return Promise.resolve(new Response(JSON.stringify(emptyProposalPanel), { status: 200, headers: JSON_HEADERS }));
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 401, headers: JSON_HEADERS }));
    });

    renderWithTheme(<SeasonPage eventId="event-1" seasonId="season-1" />);

    expect(await screen.findByText("Sign in as the event owner or an admin to manage Crews.")).toBeInTheDocument();
  });

  it("shows the Crew captain on the participant crew list", async () => {
    vi.mocked(fetch).mockImplementation((input) => {
      const url = String(input);
      if (url.includes("crew-proposals")) {
        return Promise.resolve(new Response(JSON.stringify(emptyProposalPanel), { status: 200, headers: JSON_HEADERS }));
      }
      return Promise.resolve(new Response(JSON.stringify({
        season: {
          id: "season-1",
          name: "Spring",
          status: "active",
          registrationOpensAt: "2026-01-01T00:00:00.000Z",
          registrationClosesAt: "2026-02-01T00:00:00.000Z",
          crews: [{
            name: "North",
            sortOrder: 0,
            captainMembershipId: "membership-1",
            captainName: "Ana",
            members: [{ name: "Ana" }, { name: "Bo" }],
          }],
          viewerMembership: { id: "membership-2", status: "active", eventPlayerId: "player-2" },
        },
      }), { status: 200, headers: JSON_HEADERS }));
    });

    renderWithTheme(<SeasonPage eventId="event-1" seasonId="season-1" />);

    expect(await screen.findByText("Captain: Ana")).toBeInTheDocument();
  });

  it("ships a Crew-only Season standings card with no tab row on the web Season page", async () => {
    vi.mocked(fetch).mockImplementation((input) => String(input).includes("crew-proposals")
      ? Promise.resolve(new Response(JSON.stringify(emptyProposalPanel), { status: 200, headers: JSON_HEADERS }))
      : Promise.resolve(new Response(JSON.stringify({ season: {
          id: "season-1", name: "Spring", status: "registration", registrationOpensAt: "2026-01-01T00:00:00.000Z", registrationClosesAt: "2026-02-01T00:00:00.000Z", crews: [],
          leaderboard: { gamesCount: 1, players: [], scope: { type: "season", seasonId: "season-1", name: "Spring", startsAt: null, endsAt: null },
            crews: [{ rank: 1, crewId: "crew-1", name: "Brothers", points: 3, tieBreakTotal: 3, roundsCounted: 1, roundsRepresented: 1, gameScores: [] }] },
        } }), { status: 200, headers: JSON_HEADERS })));
    renderWithTheme(<SeasonPage eventId="event-1" seasonId="season-1" />);
    // SeasonPage passes showPlayers={false}: Season Rank is the players' surface, so no tabs mount.
    expect(await screen.findByText("Season standings")).toBeInTheDocument();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.getByRole("table", { name: "Crew" })).toBeInTheDocument();
  });
});

describe("SeasonListPage conditional states", () => {
  it("shows a spinner while seasons load", async () => {
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}));
    renderWithTheme(<SeasonListPage eventId="event-1" />);
    expect(screen.getAllByRole("progressbar").length).toBeGreaterThan(0);
  });

  it("surfaces a load failure", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ error: "Nope" }), { status: 500, headers: JSON_HEADERS }));
    renderWithTheme(<SeasonListPage eventId="event-1" />);
    expect(await screen.findByText("Nope")).toBeInTheDocument();
  });

  it("shows the locked notice without season data", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ locked: true }), { status: 200, headers: JSON_HEADERS }));
    renderWithTheme(<SeasonListPage eventId="event-1" />);
    expect(await screen.findByText("This event is password-protected.")).toBeInTheDocument();
  });
});

describe("CrewProposalPanel conditional states", () => {
  it("renders nothing when the viewer has no proposal access", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(emptyProposalPanel), { status: 200, headers: JSON_HEADERS }));
    renderWithTheme(<CrewProposalPanel eventId="event-1" seasonId="season-1" />);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole("heading", { name: "Propose a Crew" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Submit Crew proposal" })).not.toBeInTheDocument();
  });

  it("renders nothing when the proposals request is forbidden", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ error: "Forbidden" }), { status: 403, headers: JSON_HEADERS }));
    renderWithTheme(<CrewProposalPanel eventId="event-1" seasonId="season-1" />);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vi.mocked(fetch)).toHaveBeenCalledWith("/api/events/event-1/seasons/season-1/crew-proposals", { method: "GET" });
    expect(screen.queryByRole("heading", { name: "Propose a Crew" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Submit Crew proposal" })).not.toBeInTheDocument();
  });
});

describe("LeaderboardTables conditional states", () => {
  const data: LeaderboardPayload = {
    scope: { type: "season", seasonId: "season-1", name: "Spring League", startsAt: null, endsAt: null },
    gamesCount: 4,
    players: [],
    crews: [],
  };

  it("shows the loading message when there is no data yet", () => {
    renderWithTheme(
      <LeaderboardTables data={null} loading selectedScopeId="all" seasonOptions={[]} onScopeChange={vi.fn()} />,
    );
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });

  it("explains an empty player league and an empty Crew league on their tabs", () => {
    renderWithTheme(
      <LeaderboardTables data={data} loading={false} selectedScopeId="all" seasonOptions={[]} onScopeChange={vi.fn()} />,
    );
    expect(screen.getByText("No completed competitive games in this scope.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Crews" }));
    expect(screen.getByText("No Crew standings are available for this scope.")).toBeInTheDocument();
  });
});
