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

function buildFetch(home: unknown = homePayload, flags: Record<string, boolean> = {}, gamesData: unknown = gamesPayload) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url.startsWith("/api/feature-flags")) {
      return ok({ flags });
    }
    if (url.startsWith("/api/me/home")) {
      return ok(home);
    }
    if (url.startsWith("/api/me/games")) {
      return ok(gamesData);
    }
    const match = /^\/api\/events\/([^/]+)\/suggestions$/.exec(url);
    if (match) {
      return ok(suggestionPayload(["Alice", "Bob"]));
    }
    if (/^\/api\/events\/[^/]+\/status$/.test(url)) {
      return ok({
        teamOneName: "Reds",
        teamTwoName: "Blues",
        players: { active: [{ name: "Alice" }] },
        teams: [{ name: "Reds", players: ["Alice"] }, { name: "Blues", players: ["Bob"] }],
      });
    }
    if (url.startsWith("/api/me/money")) {
      return ok({ charges: [{ id: "owe:1" }] });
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

  it("falls back to a create CTA when there is nothing to show", async () => {    buildFetch({ upNext: [], discover: [] });
    renderWithTheme(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText("No upcoming games yet.")).toBeInTheDocument();
    });
    expect(screen.getAllByText("Create a Game").length).toBeGreaterThan(0);
  });

  it("keeps the legacy Add your other games prompt when playerHome is off", async () => {
    buildFetch({ ...homePayload, suggestAddGames: true });
    renderWithTheme(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText("Add your other games")).toBeInTheDocument();
    });
    expect(screen.queryByText("Your groups")).not.toBeInTheDocument();
  });

  it("shows only upcoming involved groups, labels relationships, and pre-fills from the nearest group", async () => {
    const future = (days: number) => new Date(now + days * DAY).toISOString();
    const ownedFuture = { id: "evt-owned", title: "Owned Future", location: "Owned Venue", dateTime: future(1), timezone: "UTC", sport: "padel", maxPlayers: 8, playerCount: 2 };
    const joinedFuture = { ...upNext[0], id: "evt-joined", title: "Tuesday Futsal", location: "Central Park", dateTime: future(2), sport: "football-5v5", maxPlayers: 12, playerCount: 7 };
    const adminFuture = { id: "evt-admin", title: "Admin Future", location: "Admin Court", dateTime: future(3), timezone: "UTC", sport: "basketball", maxPlayers: 10, playerCount: 1 };
    const cancelledFuture = { ...ownedFuture, id: "evt-cancelled", title: "Cancelled Future", location: "Cancelled Venue", dateTime: future(0.5), currentGameStatus: "cancelled" };
    const pastOwned = { ...ownedFuture, id: "evt-past", title: "Past Owned", location: "Old Venue", dateTime: future(-5) };
    const followedOnly = { ...ownedFuture, id: "evt-followed", title: "Followed Only", location: "Followed Court", dateTime: future(0.5) };
    buildFetch(
      { ...homePayload, upNext: [joinedFuture, ownedFuture], suggestAddGames: true },
      { playerHome: true },
      { ...gamesPayload, owned: [cancelledFuture, pastOwned, ownedFuture], admin: [adminFuture], followed: [followedOnly] },
    );
    renderWithTheme(<HomePage />);

    await waitFor(() => {
      expect(screen.getByText("Your groups")).toBeInTheDocument();
    });
    const shelf = screen.getByTestId("groups-shelf");
    expect(screen.queryByText("Add your other games")).not.toBeInTheDocument();
    expect(screen.queryByText("Up next")).not.toBeInTheDocument();
    expect(within(shelf).queryByText("Past Owned")).not.toBeInTheDocument();
    expect(within(shelf).queryByText("Followed Only")).not.toBeInTheDocument();
    expect(within(shelf).queryByText("Cancelled Future")).not.toBeInTheDocument();
    expect(within(shelf).getAllByTestId(/^group-card-/).map((card) => card.getAttribute("data-testid"))).toEqual([
      "group-card-evt-owned", "group-card-evt-joined", "group-card-evt-admin",
    ]);
    expect(within(within(shelf).getByTestId("group-card-evt-owned")).getByRole("link", { name: "Open game" })).toHaveAttribute("href", "/events/evt-owned");
    expect(within(within(shelf).getByTestId("group-card-evt-owned")).getByText("My Games")).toBeInTheDocument();
    expect(within(within(shelf).getByTestId("group-card-evt-joined")).getByText("You're in")).toBeInTheDocument();
    expect(within(within(shelf).getByTestId("group-card-evt-admin")).getByText("Games I Admin")).toBeInTheDocument();
    expect(within(shelf).getAllByText("Owned Future")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Start their sheet" }));
    expect(screen.getByText("Same setup, different crew. We pre-filled what we know — change anything.")).toBeVisible();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("spinbutton", { name: "Max players" })).toHaveValue(8);
    expect(within(dialog).getByLabelText(/Location/i)).toHaveValue("Owned Venue");
    expect(within(dialog).getAllByText(/Padel/).length).toBeGreaterThan(0);
  });

  it("does not claim a prefill when the player has no groups", async () => {
    const emptyGames = { ...gamesPayload, owned: [], admin: [], followed: [] };
    buildFetch({ upNext: [], discover: [], actions: [], suggestAddGames: false }, { playerHome: true }, emptyGames);
    renderWithTheme(<HomePage />);

    await waitFor(() => expect(screen.getByText("Your groups")).toBeInTheDocument());
    expect(screen.queryByText("No upcoming games yet.")).not.toBeInTheDocument();
    expect(screen.getByText("Manage my games")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start their sheet" }));
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(screen.queryByText("Same setup, different crew. We pre-filled what we know — change anything.")).not.toBeInTheDocument();
  });

  it("pre-fills from a joined-only upcoming group and shows Live now", async () => {
    const joined = {
      ...upNext[0],
      id: "evt-joined-only",
      title: "Joined Crew",
      location: "Joined Venue",
      dateTime: new Date(now + 2 * DAY).toISOString(),
      sport: "padel",
      maxPlayers: 6,
      status: "in_progress",
      relation: "player" as const,
    };
    buildFetch(
      { ...homePayload, upNext: [joined], discover: [], actions: [], suggestAddGames: false },
      { playerHome: true },
      { ...gamesPayload, owned: [], admin: [], followed: [] },
    );
    renderWithTheme(<HomePage />);

    await waitFor(() => expect(screen.getByTestId("group-card-evt-joined-only")).toBeInTheDocument());
    const card = screen.getByTestId("group-card-evt-joined-only");
    expect(within(card).getByText("You're in")).toBeInTheDocument();
    expect(within(card).getByText("Live now")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Start their sheet" }));
    expect(screen.getByText("Same setup, different crew. We pre-filled what we know — change anything.")).toBeVisible();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("spinbutton", { name: "Max players" })).toHaveValue(6);
    expect(within(dialog).getByLabelText(/Location/i)).toHaveValue("Joined Venue");
    expect(within(dialog).getAllByText(/Padel/).length).toBeGreaterThan(0);
  });

  it("does not label declined RSVPs or pending invites as You're in", async () => {
    const declined = { ...upNext[0], id: "evt-declined", title: "Declined Crew", relation: "player" as const, playerState: "out" as const };
    const pending = { ...upNext[1], id: "evt-pending", title: "Pending Crew", relation: "player" as const, playerState: "pending" as const };
    buildFetch({ ...homePayload, upNext: [declined, pending], discover: [], actions: [], suggestAddGames: false }, { playerHome: true }, { ...gamesPayload, owned: [], admin: [], followed: [] });
    renderWithTheme(<HomePage />);
    await waitFor(() => expect(screen.getByTestId("group-card-evt-declined")).toBeInTheDocument());
    expect(within(screen.getByTestId("group-card-evt-declined")).getByText("You're out")).toBeInTheDocument();
    expect(within(screen.getByTestId("group-card-evt-declined")).queryByText("You're in")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("group-card-evt-pending")).getByText("Invite pending")).toBeInTheDocument();
    expect(within(screen.getByTestId("group-card-evt-pending")).queryByText("You're in")).not.toBeInTheDocument();
  });

  it("drops an owned group and changes the prefill source once the game has ended", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    try {
      const first = { ...upNext[0], id: "evt-first", title: "First Crew", location: "First Venue", dateTime: new Date(now + DAY).toISOString(), sport: "padel", maxPlayers: 6 };
      const second = { ...upNext[1], id: "evt-second", title: "Second Crew", location: "Second Venue", dateTime: new Date(now + 2 * DAY).toISOString(), sport: "football-5v5", maxPlayers: 10 };
      buildFetch({ ...homePayload, upNext: [first, second], discover: [], actions: [], suggestAddGames: false }, { playerHome: true }, { ...gamesPayload, owned: [], admin: [], followed: [] });
      renderWithTheme(<HomePage />);
      await waitFor(() => expect(screen.getByTestId("group-card-evt-first")).toBeInTheDocument());
      expect(within(screen.getByTestId("group-card-evt-first")).getByRole("link", { name: "Open game" })).toHaveAttribute("href", "/events/evt-first");

      vi.setSystemTime(now + 1.5 * DAY);
      document.dispatchEvent(new Event("visibilitychange"));
      await waitFor(() => expect(screen.queryByTestId("group-card-evt-first")).not.toBeInTheDocument());
      expect(screen.getByTestId("group-card-evt-second")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Start their sheet" }));
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).getByRole("spinbutton", { name: "Max players" })).toHaveValue(10);
      expect(within(dialog).getByLabelText(/Location/i)).toHaveValue("Second Venue");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps normal Create a Game blank when playerHome is on", async () => {
    const nearest = { ...upNext[0], id: "evt-nearest", title: "Nearest Crew", location: "Nearest Venue", dateTime: new Date(now + DAY).toISOString(), sport: "padel", maxPlayers: 6 };
    buildFetch({ ...homePayload, upNext: [nearest], discover: [], actions: [], suggestAddGames: false }, { playerHome: true }, { ...gamesPayload, owned: [], admin: [], followed: [] });
    renderWithTheme(<HomePage />);
    await waitFor(() => expect(screen.getByTestId("group-card-evt-nearest")).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole("button", { name: "Create a Game" })[0]);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByText("Same setup, different crew. We pre-filled what we know — change anything.")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("spinbutton", { name: "Max players" })).toHaveValue(10);
    expect(within(dialog).getByLabelText(/Location/i)).toHaveValue("");
    expect(within(dialog).getAllByText(/Football 5v5/).length).toBeGreaterThan(0);
  });

  it("keeps the empty-state Create CTA blank when playerHome is off", async () => {
    buildFetch({ upNext: [], discover: [], actions: [] });
    renderWithTheme(<HomePage />);
    await waitFor(() => expect(screen.getByText("No upcoming games yet.")).toBeInTheDocument());
    const createButtons = screen.getAllByRole("button", { name: "Create a Game" });
    fireEvent.click(createButtons[createButtons.length - 1]);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByText("Same setup, different crew. We pre-filled what we know — change anything.")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("spinbutton", { name: "Max players" })).toHaveValue(10);
    expect(within(dialog).getByLabelText(/Location/i)).toHaveValue("");
  });

  it("uses the upNext relation when the paginated owned list omits the event", async () => {
    const ownedBeyondPage = {
      ...upNext[1],
      id: "evt-owned-beyond",
      title: "Owned Beyond Page",
      dateTime: new Date(now + DAY).toISOString(),
      relation: "organizer" as const,
    };
    buildFetch(
      { ...homePayload, upNext: [ownedBeyondPage], discover: [], actions: [], suggestAddGames: false },
      { playerHome: true },
      { ...gamesPayload, owned: [], admin: [], followed: [] },
    );
    renderWithTheme(<HomePage />);
    await waitFor(() => expect(screen.getByTestId("group-card-evt-owned-beyond")).toBeInTheDocument());
    const card = screen.getByTestId("group-card-evt-owned-beyond");
    expect(within(card).getByText("My Games")).toBeInTheDocument();
    expect(within(card).queryByText("You're in")).not.toBeInTheDocument();
  });
  it("renders the multi-group journey home behind its flag with real groups, sheet, week and money", async () => {
    buildFetch({ ...homePayload, suggestAddGames: false }, { multiGroupJourney: true });
    renderWithTheme(<HomePage />);
    await waitFor(() => expect(screen.getByTestId("journey-home")).toBeInTheDocument());
    expect(screen.getByText("This week")).toBeInTheDocument();
    expect(screen.getAllByText("Sunday Football").length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByTestId("journey-selected-sheet")).toHaveTextContent("Alice"));
    await waitFor(() => expect(screen.getByText("1 open splits")).toBeInTheDocument());
  });

});

describe("HomePage — Season stake card (Issue #2382)", () => {
  const stake = {
    eventId: "evt-play-1",
    eventTitle: "Sunday Football",
    rp: 12,
    tierName: "Gold",
    nextTierName: "Platinum",
    toNextRp: 3,
    pct: 60,
    crewPlace: 2,
  };

  it("renders the viewer's RP, Tier, Crew place and RP to next Tier above Up next", async () => {
    buildFetch({ ...homePayload, stake });
    renderWithTheme(<HomePage />);

    const card = await screen.findByTestId("home-stake-card");
    expect(within(card).getByTestId("home-stake-rp")).toHaveTextContent("12 RP");
    expect(within(card).getByTestId("home-stake-tier")).toHaveTextContent("Tier Gold");
    expect(within(card).getByTestId("home-stake-crew")).toHaveTextContent("Crew #2");
    expect(within(card).getByTestId("home-stake-to-next")).toHaveTextContent("3 RP from Platinum");
    expect(within(card).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "60");
    expect(card).toHaveAttribute("href", "/events/evt-play-1");
  });

  it("hides the card entirely when there is no stake", async () => {
    buildFetch({ ...homePayload, stake: null });
    renderWithTheme(<HomePage />);

    await screen.findByText("Up next");
    expect(screen.queryByTestId("home-stake-card")).not.toBeInTheDocument();
  });

  it("hides the next-Tier chase at the top Tier", async () => {
    buildFetch({ ...homePayload, stake: { ...stake, toNextRp: null, nextTierName: null, pct: 100 } });
    renderWithTheme(<HomePage />);

    const card = await screen.findByTestId("home-stake-card");
    expect(within(card).getByTestId("home-stake-rp")).toHaveTextContent("12 RP");
    expect(screen.queryByTestId("home-stake-to-next")).not.toBeInTheDocument();
  });

  it("hides the Crew place for an uncrewed viewer but keeps the RP line", async () => {
    buildFetch({ ...homePayload, stake: { ...stake, crewPlace: null } });
    renderWithTheme(<HomePage />);

    const card = await screen.findByTestId("home-stake-card");
    expect(within(card).getByTestId("home-stake-rp")).toHaveTextContent("12 RP");
    expect(screen.queryByTestId("home-stake-crew")).not.toBeInTheDocument();
  });

  it("still shows the stake when playerHome replaces Up next with the groups shelf", async () => {
    buildFetch({ ...homePayload, stake }, { playerHome: true });
    renderWithTheme(<HomePage />);

    expect(await screen.findByTestId("home-stake-card")).toBeInTheDocument();
    expect(screen.queryByText("Up next")).not.toBeInTheDocument();
  });
});
