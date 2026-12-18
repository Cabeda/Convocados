/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, within, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { cssFor } from "../emotionCss";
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

  // #2242 — jsdom has no layout engine, so "inside the card" is asserted as the
  // CSS that caps the row at the card width and lets its controls shrink/wrap.
  // The real geometry is covered by e2e/public-games.spec.ts at 320px.
  it("keeps every filter and the view toggle inside the filter card at 390px (#2242)", () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    try {
      renderWithTheme(<PublicGamesPage />);

      // The bar is mounted while the feed is still loading — no state hides it
      // behind the spinner, so the same containment holds on every render path.
      const spotsSwitch = screen.getByLabelText(/Has spots/i);
      const card = spotsSwitch.closest(".MuiPaper-root") as HTMLElement;
      expect(card).not.toBeNull();

      // Sport, City, Type in DOM order (the e2e geometry test uses the same order).
      const combos = within(card).getAllByRole("combobox");
      expect(combos).toHaveLength(3);
      const [sport, city, type] = combos;
      const toggles = ["Cards", "Table", "Map"].map((name) =>
        within(card).getByRole("button", { name })
      );

      // All four filters and the view toggle live inside the one filter card.
      for (const control of [sport, city, type, spotsSwitch, ...toggles]) {
        expect(card!.contains(control)).toBe(true);
      }

      // The row shrinks to the card and wraps its controls instead of
      // overflowing; none of the controls has a fixed minimum width.
      const row = sport.closest(".MuiFormControl-root")!.parentElement as HTMLElement;
      expect(cssFor(row)).toMatch(/flex-wrap:\s*wrap/);
      expect(cssFor(row)).toMatch(/min-width:\s*0/);
      for (const control of [sport, city, type]) {
        expect(cssFor(control.closest(".MuiFormControl-root") as HTMLElement))
          .toMatch(/min-width:\s*0/);
      }
      expect(cssFor(toggles[0].parentElement as HTMLElement))
        .toMatch(/flex-shrink:\s*0/);
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    }
  });

  it("wraps a long card title instead of truncating it beside chips (#2242)", async () => {
    const longTitle = "Friday night five-a-side at the riverside pitch with everyone";
    // ResponsiveLayout also fetches (/api/admin/check), so override the default
    // for every call in this test rather than queuing a one-shot response.
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [{ ...mockEvents[0], title: longTitle }],
        nextCursor: null,
        hasMore: false,
      }),
    });

    renderWithTheme(<PublicGamesPage />);

    const title = await screen.findByRole("heading", { name: longTitle });
    const css = cssFor(title);
    expect(css).not.toMatch(/white-space:\s*nowrap/);
    expect(css).not.toMatch(/text-overflow:\s*ellipsis/);

    const card = title.closest(".MuiPaper-root") as HTMLElement;
    expect(cssFor(card)).toMatch(/overflow-wrap:\s*anywhere/);
    // The sport/recurrence labels are captions, never chips beside the title.
    expect(card.querySelector(".MuiChip-root")).toBeNull();
  });

});
