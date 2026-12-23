/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import PublicGamesPage from "~/components/PublicGamesPage";
import { formatDateInTz, dateFormatTag } from "~/lib/timezones";
import { detectLocale } from "~/lib/i18n";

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

// #2491 — an event whose kickoff is 08:18 in Pacific/Auckland (13h ahead of the
// UTC reader). The discovery list used to show a bare "08:18" with no zone.
const aucklandEvent = {
  id: "evt-auckland",
  title: "Auckland Kickoff",
  location: "Auckland",
  city: null,
  latitude: null,
  longitude: null,
  sport: "football-5v5",
  dateTime: "2026-12-23T19:18:00.000Z",
  timezone: "Pacific/Auckland",
  maxPlayers: 10,
  playerCount: 2,
  spotsLeft: 8,
  isRecurring: false,
};

// Same options the page uses, with the short zone name the fix adds. Deriving
// the expected text from the shared helper/Intl keeps all six locales covered
// and avoids hardcoding an English abbreviation in the assertion.
const kickoffOptions = {
  weekday: "short", month: "short", day: "numeric",
  hour: "2-digit", minute: "2-digit", timeZoneName: "short",
} as const;

function expectedKickoff() {
  const locale = detectLocale();
  const date = new Date(aucklandEvent.dateTime);
  const zoneName = new Intl.DateTimeFormat(dateFormatTag(locale), {
    timeZone: "Pacific/Auckland", timeZoneName: "short",
  }).formatToParts(date).find((p) => p.type === "timeZoneName")?.value ?? "";
  const text = formatDateInTz(date, locale, "Pacific/Auckland", kickoffOptions);
  return { zoneName, text };
}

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

  it("labels the card kickoff with the event timezone (#2491)", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: [aucklandEvent], nextCursor: null, hasMore: false }),
    });

    renderWithTheme(<PublicGamesPage />);

    const title = await screen.findByText("Auckland Kickoff");
    const time = title.closest("article")?.querySelector("time");
    expect(time).not.toBeNull();

    const { zoneName, text } = expectedKickoff();
    expect(zoneName).toBeTruthy();
    expect(time?.textContent).toBe(text);
    expect(time?.textContent).toContain(zoneName);
    expect(time?.textContent).toContain("08:18");
  });

  it("labels the table Date & time cell with the event timezone (#2491)", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: [aucklandEvent], nextCursor: null, hasMore: false }),
    });

    const user = userEvent.setup();
    renderWithTheme(<PublicGamesPage />);

    await screen.findByText("Auckland Kickoff");
    await user.click(screen.getByRole("button", { name: "Table" }));

    const row = screen.getByText("Auckland Kickoff").closest("tr");
    expect(row).not.toBeNull();
    const cells = row!.querySelectorAll("td");
    const { zoneName, text } = expectedKickoff();
    expect(cells[3]?.textContent).toBe(text);
    expect(cells[3]?.textContent).toContain(zoneName);
  });

  it("wraps the table kickoff and keeps the Join action in the last cell (#2501)", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: [aucklandEvent], nextCursor: null, hasMore: false }),
    });

    window.history.replaceState(null, "", `${window.location.pathname}?view=table`);
    renderWithTheme(<PublicGamesPage />);

    const row = await screen.findByText("Auckland Kickoff").then((title) => title.closest("tr"));
    expect(row).not.toBeNull();
    const cells = row!.querySelectorAll("td");
    expect(cells).toHaveLength(8);

    // A noWrap Typography clips the short timezone token in the ~840px table card.
    const kickoff = cells[3]!.querySelector("p");
    expect(kickoff).not.toBeNull();
    expect(kickoff!.className).not.toContain("MuiTypography-noWrap");
    expect(kickoff!.textContent).toBe(expectedKickoff().text);

    const join = cells[7]!.querySelector("a");
    expect(join).not.toBeNull();
    expect(join!.getAttribute("href")).toBe(`/events/${aucklandEvent.id}`);
    expect(join!.textContent).toMatch(/^Join$/i);
  });

});
