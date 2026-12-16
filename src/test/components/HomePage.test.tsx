/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor, cleanup, fireEvent, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import HomePage, { FeaturedGameCard } from "~/components/HomePage";
import { nextOccurrence } from "~/lib/recurrence";
import { formatDateInTz } from "~/lib/timezones";
import { detectLocale } from "~/lib/i18n";

// Mock __APP_VERSION__
(globalThis as any).__APP_VERSION__ = "0.0.0-test";

// Mock auth.client (imported by ResponsiveLayout / HomePage).
// Stable identity — a fresh object per render would re-trigger the
// session-dependent load effect on every re-render.
const mockSession = { data: { user: { id: "me", name: "Test User" } }, isPending: false };
vi.mock("~/lib/auth.client", () => ({
  useSession: () => mockSession,
  signOut: vi.fn(),
}));

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

const upNext = [
  {
    id: "evt-play-1",
    title: "Sunday Football",
    location: "Central Park",
    dateTime: new Date(now + 1 * DAY).toISOString(),
    timezone: "UTC",
    sport: "football-5v5",
    maxPlayers: 10,
    playerCount: 6,
    isRecurring: true,
    status: "upcoming",
  },
  {
    id: "evt-play-2",
    title: "Midweek Football",
    location: "Riverside",
    dateTime: new Date(now + 2 * DAY).toISOString(),
    timezone: "UTC",
    sport: "football-5v5",
    maxPlayers: 10,
    playerCount: 4,
    isRecurring: false,
    status: "upcoming",
  },
];

const discover = [
  {
    id: "evt-pub-1",
    url: "/events/evt-pub-1",
    title: "Open Padel",
    location: "Court 1",
    sport: "padel",
    dateTime: new Date(now + 1 * DAY).toISOString(),
    timezone: "UTC",
    maxPlayers: 4,
    playerCount: 2,
    spotsLeft: 2,
    isRecurring: false,
    ownerId: "someone",
  },
];

const homeActions = [
  {
    type: "fill_spots",
    eventId: "evt-play-1",
    eventTitle: "Sunday Football",
    dateTime: new Date(now + 1 * DAY).toISOString(),
    timezone: "UTC",
    deadline: new Date(now + 1 * DAY).toISOString(),
    spotsLeft: 4,
  },
  {
    type: "pay_share",
    eventId: "evt-play-2",
    eventTitle: "Midweek Football",
    dateTime: new Date(now + 2 * DAY).toISOString(),
    timezone: "UTC",
    deadline: new Date(now + 2 * DAY).toISOString(),
    amount: 12.5,
    currency: "EUR",
  },
];

const homePayload = { upNext, discover, actions: homeActions };

const gamesPayload = {
  owned: [
    {
      id: "evt-play-1",
      title: "Sunday Football",
      location: "Central Park",
      dateTime: new Date(now + 1 * DAY).toISOString(),
      timezone: "UTC",
      sport: "football-5v5",
      maxPlayers: 10,
      playerCount: 6,
    },
  ],
  admin: [
    {
      id: "evt-admin-1",
      title: "Saturday Basketball",
      location: "Downtown Court",
      dateTime: new Date(now + 3 * DAY).toISOString(),
      timezone: "UTC",
      sport: "basketball",
      maxPlayers: 10,
      playerCount: 3,
    },
  ],
  followed: [],
  archivedOwned: [],
  archivedAdmin: [],
  ownedNextCursor: null,
  ownedHasMore: false,
  followedNextCursor: null,
  followedHasMore: false,
};

const suggestionPayload = (names: string[]) => ({
  suggestions: names.map((name, i) => ({
    name,
    userId: `user-${name}`,
    image: null,
    gamesPlayed: 3 + i,
    coPlayCount: 1,
    score: 10 - i,
    invitedPending: false,
  })),
});

const ok = (body: unknown) =>
  Promise.resolve({ ok: true, headers: { get: () => "application/json" }, json: async () => body });

function buildFetch(home: unknown = homePayload) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url.startsWith("/api/me/home")) {
      return ok(home);
    }
    if (url.startsWith("/api/me/games")) {
      return ok(gamesPayload);
    }
    const match = /^\/api\/events\/([^/]+)\/suggestions$/.exec(url);
    if (match) {
      return ok(suggestionPayload(["Alice", "Bob"]));
    }
    if (url.includes("/invites") && init?.method === "POST") {
      return ok({ ok: true });
    }
    return Promise.resolve({ ok: false, status: 500, headers: { get: () => "application/json" }, json: async () => ({}) });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

afterEach(() => cleanup());

describe("FeaturedGameCard live date", () => {
  const t = (key: string) => key;
  const base = {
    id: "evt-live-1", title: "Weekly Run", location: "Park", timezone: "UTC",
    sport: "football-5v5", maxPlayers: 10, playerCount: 5, isRecurring: true,
    recurrenceRule: JSON.stringify({ freq: "weekly", interval: 1 }),
  };

  it("shows today's kickoff for a live recurring game, not next week's", () => {
    const kickoff = new Date(Date.now() - 20 * 60 * 1000);
    const { container } = renderWithTheme(
      <FeaturedGameCard game={{ ...base, dateTime: kickoff.toISOString(), status: "in_progress" }} locale={"en" as never} t={t as never} />,
    );
    expect(container.querySelector("time")?.getAttribute("dateTime")).toBe(kickoff.toISOString());
  });

  it("still advances a past recurring upcoming game to its next occurrence", () => {
    const kickoff = new Date(Date.now() - 20 * 60 * 1000);
    const { container } = renderWithTheme(
      <FeaturedGameCard game={{ ...base, dateTime: kickoff.toISOString(), status: "upcoming" }} locale={"en" as never} t={t as never} />,
    );
    const shown = container.querySelector("time")?.getAttribute("dateTime");
    expect(shown).toBeTruthy();
    // Occurrence times are minute-precision.
    const expected = new Date(kickoff.getTime() + 7 * DAY);
    expected.setUTCSeconds(0, 0);
    expect(new Date(shown!).getTime()).toBe(expected.getTime());
  });
});

describe("HomePage — Up next + Discover (ADR 0041)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders Up next games from /api/me/home", async () => {
    buildFetch();
    renderWithTheme(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText("Up next")).toBeInTheDocument();
      expect(screen.getAllByText("Sunday Football").length).toBeGreaterThan(0);
      expect(screen.getAllByText("Midweek Football").length).toBeGreaterThan(0);
    });
  });

  it("gives discover cards a readable title, localized capacity, and an identifiable join link", async () => {
    const title = "Saturday football at the community sports centre";
    buildFetch({
      ...homePayload,
      discover: [
        { ...discover[0], title, location: "", spotsLeft: 1, playerCount: 3 },
        { ...discover[0], id: "evt-full", title: "Full court", spotsLeft: 0, playerCount: 4 },
      ],
    });
    renderWithTheme(<HomePage />);

    const card = await screen.findByRole("article", { name: title });
    expect(within(card).getByRole("heading", { name: title })).toBeVisible();
    expect(within(card).getByText("1 spot left")).toBeVisible();
    expect(within(card).getByRole("link", { name: `Join ${title}` })).toHaveAttribute("href", "/events/evt-pub-1");
    expect(within(screen.getByRole("article", { name: "Full court" })).getByText("Full")).toBeVisible();
  });

  it("advances a past recurring discover game to its next occurrence", async () => {
    const rule = { freq: "weekly" as const, interval: 1 };
    const past = new Date(now - 2 * DAY);
    const expected = nextOccurrence(past, rule, new Date(), "UTC");
    buildFetch({
      ...homePayload,
      discover: [{
        ...discover[0],
        id: "evt-recurring",
        title: "Weekly Padel",
        dateTime: past.toISOString(),
        isRecurring: true,
        recurrenceRule: JSON.stringify(rule),
      }],
    });
    renderWithTheme(<HomePage />);

    const locale = detectLocale();
    const kickoff = formatDateInTz(expected, locale, "UTC", {
      weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    });
    const card = await screen.findByRole("article", { name: "Weekly Padel" });
    const time = within(card).getByText(/^Next game: /);
    expect(time).toBeVisible();
    expect(time).toHaveAttribute("dateTime", expected.toISOString());
    expect(time.textContent).toBe(`Next game: ${kickoff}`);
  });

  it("loads the home feed through the API client", async () => {
    const fetchMock = buildFetch();
    renderWithTheme(<HomePage />);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/me/home", { method: "GET" });
    });
  });

  it("renders Discover games and a browse-all link to /public", async () => {
    buildFetch();
    renderWithTheme(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText("Discover")).toBeInTheDocument();
      expect(screen.getByText("Open Padel")).toBeInTheDocument();
    });
    const browseLinks = screen.getAllByText("Browse all public games");
    expect(browseLinks.length).toBeGreaterThan(0);
    expect(browseLinks[0].closest("a")).toHaveAttribute("href", "/public");
  });

  it("keeps owned/admin games in a collapsed Manage accordion", async () => {
    buildFetch();
    renderWithTheme(<HomePage />);
    const summary = await screen.findByRole("button", { name: /manage my games/i });
    // Collapsed by default.
    expect(summary).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(summary);
    await waitFor(() => {
      expect(summary).toHaveAttribute("aria-expanded", "true");
    });
    expect(screen.getByText("Games I Admin")).toBeInTheDocument();
  });

  it("still renders the ADR 0025 suggested-players panel and invites on click", async () => {
    const fetchMock = buildFetch();
    renderWithTheme(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText("Suggested players for your games")).toBeInTheDocument();
    });
    const alices = screen.getAllByText("Alice");
    fireEvent.click(alices[0]);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/events/evt-play-1/invites",
        expect.objectContaining({ method: "POST" }),
      );
    });
  });

  it("renders the Needs you queue with action labels", async () => {
    buildFetch();
    renderWithTheme(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText("Needs you")).toBeInTheDocument();
    });
    expect(screen.getByText(/invite players/i)).toBeInTheDocument();
    expect(screen.getByText(/You owe 12.50€/)).toBeInTheDocument();
  });

  it("links pay_share action to /events/{id}/payments", async () => {
    buildFetch();
    renderWithTheme(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText("Needs you")).toBeInTheDocument();
    });
    const oweLink = screen.getByText(/You owe 12.50€/).closest("a");
    expect(oweLink).toHaveAttribute("href", "/events/evt-play-2/payments");
  });

  it("links fill_spots action to /events/{id}", async () => {
    buildFetch();
    renderWithTheme(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText("Needs you")).toBeInTheDocument();
    });
    const inviteLink = screen.getByText(/invite players/i).closest("a");
    expect(inviteLink).toHaveAttribute("href", "/events/evt-play-1");
  });

  it("renders the stake card with RP, Tier, RP to next Tier and Crew Place (#2382)", async () => {
    buildFetch({
      ...homePayload,
      stake: {
        eventId: "evt-play-1", seasonId: "season-1", seasonName: "Spring",
        rp: 6, tierName: "Gold", nextTierName: "Platinum", toNextRp: 2,
        crew: { name: "Reds", place: 1, placeCount: 3 },
      },
    });
    renderWithTheme(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText(/What's at stake/)).toBeInTheDocument();
    });
    expect(screen.getByText(/Spring/)).toBeInTheDocument();
    expect(screen.getByText(/6 RP/)).toBeInTheDocument();
    expect(screen.getByText("Gold")).toBeInTheDocument();
    expect(screen.getByText("2 RP to Platinum")).toBeInTheDocument();
    expect(screen.getByText("Reds · #1 of 3")).toBeInTheDocument();
    expect(screen.getByText(/6 RP/).closest("a")).toHaveAttribute("href", "/events/evt-play-1");
  });

  it("shows the top Tier with no next Tier and no Crew line when uncrewed (#2382)", async () => {
    buildFetch({
      ...homePayload,
      stake: {
        eventId: "evt-play-1", seasonId: "season-1", seasonName: "Spring",
        rp: 15, tierName: "Master", nextTierName: null, toNextRp: null, crew: null,
      },
    });
    renderWithTheme(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText("Top tier")).toBeInTheDocument();
    });
    expect(screen.getByText("Master")).toBeInTheDocument();
    expect(screen.queryByText(/of 3/)).not.toBeInTheDocument();
  });

  it("hides the stake card when the feed carries no stake (#2382)", async () => {
    buildFetch();
    renderWithTheme(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText("Up next")).toBeInTheDocument();
    });
    expect(screen.queryByText(/What's at stake/)).not.toBeInTheDocument();
  });

  it("falls back to a create CTA when there is nothing to show", async () => {    buildFetch({ upNext: [], discover: [] });
    renderWithTheme(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText("No upcoming games yet.")).toBeInTheDocument();
    });
    expect(screen.getAllByText("Create a Game").length).toBeGreaterThan(0);
  });
});
