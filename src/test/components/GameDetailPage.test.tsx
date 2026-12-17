import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import GameDetailPage from "~/components/GameDetailPage";

const mockUseSession = vi.fn();
vi.mock("~/lib/auth.client", () => ({
  useSession: () => mockUseSession(),
  signOut: vi.fn(),
}));

const entry = {
  id: "h-1",
  eventId: "evt-1",
  dateTime: new Date(Date.UTC(2026, 6, 13, 19, 0)).toISOString(),
  status: "played",
  scoreOne: 3,
  scoreTwo: 2,
  teamOneName: "Ninjas",
  teamTwoName: "Gunas",
  teamsSnapshot: JSON.stringify([
    { team: "Ninjas", players: [{ name: "Alice", order: 0 }] },
    { team: "Gunas", players: [{ name: "Bob", order: 0 }] },
  ]),
  paymentsSnapshot: null,
  source: "live",
  eloProcessed: true,
  isFriendly: false,
};

const eventPayload = {
  id: "evt-1",
  title: "Monday Football",
  location: "Campo",
  latitude: null,
  longitude: null,
  timezone: "UTC",
  ownerId: "owner-1",
  teamOneName: "Ninjas",
  teamTwoName: "Gunas",
  sport: "football-5v5",
  players: [],
};

function routeFetch(handlers: Record<string, unknown>) {
  return vi.fn(async (url: string) => {
    const u = String(url);
    for (const [pattern, body] of Object.entries(handlers)) {
      if (u.includes(pattern)) {
        return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      }
    }
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  });
}

beforeEach(() => {
  mockUseSession.mockReturnValue({ data: null, isPending: false });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("GameDetailPage", () => {
  it("renders a single game and links back to the history list", async () => {
    globalThis.fetch = routeFetch({
      "/mvp": { mvp: null, isVotingOpen: false, hasVoted: null, totalVotes: 0, eligibleVoters: 0, participants: [] },
      "/history/h-1": entry,
      "/known-players": { players: [] },
      "/ratings": { data: [] },
      "/cost": { totalAmount: 0, currency: "EUR", payments: [] },
      "/api/events/evt-1": eventPayload,
    }) as unknown as typeof fetch;

    renderWithTheme(<GameDetailPage eventId="evt-1" historyId="h-1" />);

    expect(await screen.findByText("Monday Football")).toBeInTheDocument();
    expect(screen.getByText("Ninjas")).toBeInTheDocument();
    expect(screen.getByText("Gunas")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /view history/i })).toHaveAttribute("href", "/events/evt-1/history");
    // No self-link on the single game page.
    expect(screen.queryByTestId("open-game-link")).not.toBeInTheDocument();
  });

  it("shows a not-found state for a missing game", async () => {
    globalThis.fetch = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes("/history/missing")) return new Response(JSON.stringify({ error: "Not found." }), { status: 404 });
      if (u.includes("/cost")) return new Response(JSON.stringify({ totalAmount: 0, currency: "EUR", payments: [] }), { status: 200 });
      return new Response(JSON.stringify(eventPayload), { status: 200 });
    }) as unknown as typeof fetch;

    renderWithTheme(<GameDetailPage eventId="evt-1" historyId="missing" />);
    expect(await screen.findByText("Game not found")).toBeInTheDocument();
  });
});

describe("GameDetailPage — settle then refetch ratings", () => {
  it("re-reads the counts after a score change so the gate follows the fresh list", async () => {
    mockUseSession.mockReturnValue({ data: { user: { id: "owner-1", name: "Owner" } }, isPending: false });
    let ratingsCalls = 0;
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      if (method === "PATCH" && u.includes("/history/h-1")) return json({ ...entry, scoreOne: 4 });
      if (u.includes("/ratings")) {
        ratingsCalls += 1;
        // Bob becomes a veteran on the settle; only a re-read retires his reset.
        return json({
          data: ratingsCalls === 1
            ? [{ name: "Alice", rating: 1000, gamesPlayed: 1 }]
            : [{ name: "Alice", rating: 1000, gamesPlayed: 1 }, { name: "Bob", rating: 1100, gamesPlayed: 9 }],
          nextCursor: null,
          hasMore: false,
        });
      }
      if (u.includes("/mvp")) {
        return json({ mvp: null, isVotingOpen: false, hasVoted: null, totalVotes: 0, eligibleVoters: 0, participants: [] });
      }
      if (u.includes("/known-players")) return json({ players: [] });
      if (u.includes("/history/h-1")) return json(entry);
      if (u.includes("/cost")) return json({ totalAmount: 0, currency: "EUR", payments: [] });
      if (u.includes("/api/events/evt-1")) return json({ ...eventPayload, eloEnabled: true });
      return json({});
    }) as unknown as typeof fetch;
    const user = userEvent.setup();
    renderWithTheme(<GameDetailPage eventId="evt-1" historyId="h-1" />);

    expect(await screen.findByText("Monday Football")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /manage ratings/i }));
    expect(await screen.findByRole("button", { name: /rank Bob again/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByTestId("manage-ratings-dialog")).not.toBeInTheDocument());
    await user.click(screen.getByTestId("score-plus"));

    await waitFor(() => expect(ratingsCalls).toBeGreaterThanOrEqual(2), { timeout: 2000 });
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    expect(await screen.findByRole("button", { name: /rank Alice again/i })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("button", { name: /rank Bob again/i })).not.toBeInTheDocument());
  });
});
