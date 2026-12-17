/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import PublicGamesPage from "~/components/PublicGamesPage";

// Mock __APP_VERSION__
(globalThis as any).__APP_VERSION__ = "0.0.0-test";

// Mock auth.client (imported by ResponsiveLayout)
vi.mock("~/lib/auth.client", () => ({
  useSession: () => ({ data: null, isPending: false }),
  signOut: vi.fn(),
}));

const mockEvents = [
  {
    id: "evt-1",
    title: "Sunday Football",
    location: "Central Park",
    latitude: 40.785091,
    longitude: -73.968285,
    sport: "football-5v5",
    dateTime: new Date(2026, 5, 20, 18, 0).toISOString(),
    maxPlayers: 10,
    playerCount: 7,
    spotsLeft: 3,
  },
  {
    id: "evt-2",
    title: "Basketball Night",
    location: "Downtown Court",
    latitude: null,
    longitude: null,
    sport: "basketball",
    dateTime: new Date(2026, 5, 21, 20, 0).toISOString(),
    maxPlayers: 10,
    playerCount: 10,
    spotsLeft: 0,
  },
];

const mockFetch = vi.fn();
// apiRequest reads the content-type header; these tests stub only the parsed body.
globalThis.fetch = ((...args: Parameters<typeof fetch>) =>
  Promise.resolve(mockFetch(...args)).then((res) => ({
    headers: { get: () => "application/json" },
    ...res,
  }))) as typeof fetch;

afterEach(() => cleanup());

describe("PublicGamesPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset URL params so filters from previous tests don't leak
    window.history.replaceState(null, "", window.location.pathname);
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: mockEvents, nextCursor: null, hasMore: false }),
    });
  });

  it("renders the page heading", async () => {
    renderWithTheme(<PublicGamesPage />);
    expect(screen.getByText("Public Games")).toBeInTheDocument();
  });

  it("fetches and displays events", async () => {
    renderWithTheme(<PublicGamesPage />);

    await waitFor(() => {
      expect(screen.getByText("Sunday Football")).toBeInTheDocument();
      expect(screen.getByText("Basketball Night")).toBeInTheDocument();
    });
  });

  it("shows the localized availability for open games", async () => {
    renderWithTheme(<PublicGamesPage />);

    await waitFor(() => {
      expect(screen.getByText("3 spots left")).toBeInTheDocument();
    });
  });

  it("shows full availability for full games", async () => {
    renderWithTheme(<PublicGamesPage />);

    await waitFor(() => {
      expect(screen.getByText(/Full/i)).toBeInTheDocument();
    });
  });

  it("shows join game buttons", async () => {
    renderWithTheme(<PublicGamesPage />);

    await waitFor(() => {
      const joinButtons = screen.getAllByText(/^Join$/i);
      expect(joinButtons).toHaveLength(2);
    });
  });

  it("shows location for events that have one", async () => {
    renderWithTheme(<PublicGamesPage />);

    await waitFor(() => {
      expect(screen.getByText("Central Park")).toBeInTheDocument();
      expect(screen.getByText("Downtown Court")).toBeInTheDocument();
    });
  });

  it("shows empty state when no events", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: [], nextCursor: null, hasMore: false }),
    });

    renderWithTheme(<PublicGamesPage />);

    await waitFor(() => {
      expect(screen.getByText(/No public games/i)).toBeInTheDocument();
    });
  });

  it("shows load more button when hasMore is true", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: mockEvents, nextCursor: "cursor-1", hasMore: true }),
    });

    renderWithTheme(<PublicGamesPage />);

    await waitFor(() => {
      expect(screen.getByText(/Load more/i)).toBeInTheDocument();
    });
  });

  it("filters by has spots toggle", async () => {
    const user = userEvent.setup();
    renderWithTheme(<PublicGamesPage />);

    await waitFor(() => {
      expect(screen.getByText("Sunday Football")).toBeInTheDocument();
    });

    const spotsSwitch = screen.getByLabelText(/Has spots/i);
    await user.click(spotsSwitch);

    await waitFor(() => {
      expect(screen.queryByText("Basketball Night")).not.toBeInTheDocument();
      expect(screen.getByText("Sunday Football")).toBeInTheDocument();
    });
  });

  it("shows no matching games when filter excludes all", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [mockEvents[1]], // Only the full game
        nextCursor: null,
        hasMore: false,
      }),
    });

    const user = userEvent.setup();
    renderWithTheme(<PublicGamesPage />);

    await waitFor(() => {
      expect(screen.getByText("Basketball Night")).toBeInTheDocument();
    });

    const spotsSwitch = screen.getByLabelText(/Has spots/i);
    await user.click(spotsSwitch);

    await waitFor(() => {
      expect(screen.getByText(/No games match/i)).toBeInTheDocument();
    });
  });

  it("shows the city on the card when the event has one (#1445)", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [{ ...mockEvents[0], city: "Lisboa" }],
        nextCursor: null,
        hasMore: false,
      }),
    });

    renderWithTheme(<PublicGamesPage />);

    await waitFor(() => {
      expect(screen.getByText("Lisboa")).toBeInTheDocument();
    });
  });

  it("filters by city (#1445)", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          { ...mockEvents[0], city: "Lisboa" },
          { ...mockEvents[1], city: "Porto" },
        ],
        nextCursor: null,
        hasMore: false,
      }),
    });

    window.history.replaceState(null, "", `${window.location.pathname}?city=lisboa`);

    renderWithTheme(<PublicGamesPage />);

    await waitFor(() => {
      expect(screen.queryByText("Basketball Night")).not.toBeInTheDocument();
      expect(screen.getByText("Sunday Football")).toBeInTheDocument();
    });
  });

  it("says so when the city filter matches nothing (#1445)", async () => {
    window.history.replaceState(null, "", `${window.location.pathname}?city=lisboa`);
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [{ ...mockEvents[1], city: "Porto" }],
        nextCursor: null,
        hasMore: false,
      }),
    });

    renderWithTheme(<PublicGamesPage />);

    await waitFor(() => {
      expect(screen.getByText(/No games match your filters in Lisboa/i)).toBeInTheDocument();
    });
  });

});

// #2242 — the discovery page is the only place a new player can find a game, so
// its controls and card titles must survive a phone/tablet width. jsdom has no
// layout engine (no real flex wrapping or bounding boxes), so the geometry is
// asserted where it is decided: one shared card, a wrapping/minWidth:0 row and
// a non-shrinking toggle. Real-browser boxes are covered by the e2e spec.
describe("PublicGamesPage — compact layout (#2242)", () => {
  const originalInnerWidth = window.innerWidth;

  afterEach(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
  });

  it("keeps all four filters and the view toggle inside one card at 390px", () => {
    // A phone viewport. matchMedia is stubbed false for every query by the
    // jsdom setup, i.e. the xs (column) branch of the filter Stack.
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    // Leave the fetch pending: the loading path still shows the filter card,
    // and with no game cards mounted it is the only Paper in the tree.
    mockFetch.mockImplementation(() => new Promise(() => {}));
    renderWithTheme(<PublicGamesPage />);

    // Sport, City and Type are the three Selects; Has spots is the fourth filter.
    const selects = screen.getAllByRole("combobox");
    expect(selects).toHaveLength(3);
    const spotsSwitch = screen.getByLabelText(/Has spots/i);
    const card = selects[0].closest(".MuiPaper-root");
    expect(card).not.toBeNull();

    // Every control — including the view toggle — lives inside the same card.
    for (const control of [...selects, spotsSwitch]) {
      expect(card).toContainElement(control);
    }
    expect(card!.querySelector('[role="group"]')).not.toBeNull(); // ToggleButtonGroup

    // The inner row wraps and can shrink; each control may shrink below its
    // content width instead of forcing the row past the padded card edge.
    const row = selects[0].closest(".MuiFormControl-root")!.parentElement!;
    expect(row).toHaveStyle({ flexWrap: "wrap", minWidth: "0px" });
    for (const select of selects) {
      expect(select.closest(".MuiFormControl-root")).toHaveStyle({ minWidth: "0px" });
    }
  });

  it("wraps a long card title instead of truncating it beside the chips", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [{
          ...mockEvents[0],
          id: "long-title",
          title: "A very long recurring football game title that used to read as partial words",
          isRecurring: true,
          recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1, byDay: "SU" }),
        }],
        nextCursor: null,
        hasMore: false,
      }),
    });

    renderWithTheme(<PublicGamesPage />);

    const title = await screen.findByRole("heading", { level: 3 });
    expect(title).toHaveTextContent("A very long recurring football game title");
    // Pre-fix the title was `noWrap` beside flexShrink:0 chips, so it got only
    // the leftover width and rendered as "L... T... I G".
    expect(title).not.toHaveStyle({ whiteSpace: "nowrap" });
    // The sport/recurring chips sit below the title, not beside it.
    expect(title.parentElement).not.toHaveTextContent(/spots left/i);
    expect(screen.getByText("3 spots left")).toBeInTheDocument();
  });
});
