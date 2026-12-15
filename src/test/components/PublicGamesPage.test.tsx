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

// jsdom has no layout engine, so a 390px assertion cannot measure real boxes
// (e2e/public-games.spec.ts does that in Chromium). What it can prove at a
// stubbed 390px viewport is the style contract that makes the overflow
// impossible: every filter control may shrink to 0 and wrap to the next line
// instead of forcing the row past the card's inner width.
function stubViewportWidth(width: number) {
  const originalInnerWidth = window.innerWidth;
  const originalMatchMedia = window.matchMedia;
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
  window.matchMedia = ((query: string) => {
    const min = /min-width:\s*([\d.]+)px/.exec(query);
    const max = /max-width:\s*([\d.]+)px/.exec(query);
    const matches = (!min || width >= Number(min[1])) && (!max || width <= Number(max[1]));
    return {
      matches,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    };
  }) as typeof window.matchMedia;
  return () => {
    Object.defineProperty(window, "innerWidth", { value: originalInnerWidth, configurable: true });
    window.matchMedia = originalMatchMedia;
  };
}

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

  it("shows spots left chip for available games", async () => {
    renderWithTheme(<PublicGamesPage />);

    await waitFor(() => {
      expect(screen.getByText(/3 spot\(s\) left/i)).toBeInTheDocument();
    });
  });

  it("shows full chip for full games", async () => {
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

  it("at 390px keeps every filter inside the card by letting controls shrink and wrap (#2242)", async () => {
    const restoreViewport = stubViewportWidth(390);
    try {
      renderWithTheme(<PublicGamesPage />);

      // Asserted before the fetch resolves too: the filter card renders above
      // the loading state, so this also covers the loading/empty paths. The
      // card is found from the Type control itself, not a test hook, so a
      // regression fails on the style assertions below.
      const filterCard = screen.getByRole("combobox", { name: "Type" }).closest(".MuiPaper-root") as Element;
      expect(filterCard, "filter card").not.toBeNull();
      for (const name of ["Sport", "City", "Type"] as const) {
        const control = screen.getByRole("combobox", { name }).closest(".MuiFormControl-root");
        expect(control, `${name} select`).not.toBeNull();
        expect(filterCard.contains(control)).toBe(true);
        // Pre-fix these were minWidth 160px/160px/140px: three of them plus gaps
        // cannot fit the ~326px inside the card at 390px, so Type was clipped.
        expect(getComputedStyle(control as Element).minWidth).toBe("0px");
      }
      const spotsSwitch = screen.getByLabelText(/Has spots/i);
      expect(filterCard.contains(spotsSwitch)).toBe(true);
      const spotsLabel = spotsSwitch.closest(".MuiFormControlLabel-root");
      expect(spotsLabel, "Has spots switch").not.toBeNull();
      expect(getComputedStyle(spotsLabel as Element).minWidth).toBe("0px");

      const typeControl = screen.getByRole("combobox", { name: "Type" }).closest(".MuiFormControl-root") as Element;
      const controlsRow = typeControl.parentElement as Element;
      expect(getComputedStyle(controlsRow).flexWrap).toBe("wrap");
      expect(getComputedStyle(controlsRow).minWidth).toBe("0px");
      expect(getComputedStyle(controlsRow).maxWidth).toBe("100%");

      await waitFor(() => {
        expect(screen.getByText("Sunday Football")).toBeInTheDocument();
      });
      expect(filterCard.contains(screen.getByRole("button", { name: "Cards" }))).toBe(true);
    } finally {
      restoreViewport();
    }
  });

  it("wraps a card title in full instead of truncating it beside the chips (#2242)", async () => {
    const longTitle = "Thursday night five-a-side football with the old school crew";
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [{ ...mockEvents[0], title: longTitle, isRecurring: true, recurrenceRule: null }],
        nextCursor: null,
        hasMore: false,
      }),
    });

    renderWithTheme(<PublicGamesPage />);

    const title = await screen.findByText(longTitle);
    // Pre-fix: noWrap beside flexShrink:0 chips rendered it as partial words.
    expect(getComputedStyle(title).whiteSpace).not.toBe("nowrap");
    const chips = screen.getByTestId("public-game-chips");
    expect(title.nextElementSibling).toBe(chips);
    expect(chips).toHaveTextContent(/Recurring/i);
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
