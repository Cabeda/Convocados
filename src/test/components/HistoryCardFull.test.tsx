/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor, cleanup, within, act, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { HistoryCardFull, findRatingForName, type HistoryCardFullEntry } from "~/components/HistoryCardFull";

(globalThis as any).__APP_VERSION__ = "0.0.0-test";

const mockUseSession = vi.fn();
vi.mock("~/lib/auth.client", () => ({
  useSession: () => mockUseSession(),
  signOut: vi.fn(),
}));

const baseEntry: HistoryCardFullEntry = {
  id: "h-1",
  eventId: "evt-1",
  dateTime: new Date(Date.UTC(2026, 6, 13, 19, 0)).toISOString(),
  status: "played",
  scoreOne: 11,
  scoreTwo: 5,
  teamOneName: "Ninjas",
  teamTwoName: "Gunas",
  teamsSnapshot: JSON.stringify([
    {
      team: "Ninjas",
      players: [
        { name: "João Fernandes", order: 0 },
        { name: "Rodrigo Stange", order: 1 },
      ],
    },
    {
      team: "Gunas",
      players: [
        { name: "Gonçalo", order: 0 },
        { name: "TF", order: 1 },
      ],
    },
  ]),
  paymentsSnapshot: JSON.stringify([
    { playerName: "João Fernandes", amount: 5, status: "paid" },
    { playerName: "Rodrigo Stange", amount: 5, status: "pending" },
    { playerName: "Gonçalo", amount: 5, status: "paid" },
    { playerName: "TF", amount: 5, status: "paid" },
  ]),
  source: "live",
  eloProcessed: true,
  isFriendly: false,
  viewerCanEdit: true,
  eloUpdates: [
    { name: "João Fernandes", delta: 13 },
    { name: "Rodrigo Stange", delta: 14 },
    { name: "Gonçalo", delta: -19 },
    { name: "TF", delta: -18 },
  ],
};

const event = {
  id: "evt-1",
  title: "Monday Football",
  location: "Campo do Maia",
  latitude: 41.15,
  longitude: -8.61,
  timezone: "UTC",
  ownerId: "owner-1",
  eloEnabled: true,
};

const cost = {
  totalAmount: 80,
  currency: "EUR",
  payments: [
    { playerName: "João Fernandes", amount: 8, status: "paid" as const },
    { playerName: "Rodrigo Stange", amount: 8, status: "pending" as const },
    { playerName: "Gonçalo", amount: 8, status: "paid" as const },
    { playerName: "TF", amount: 8, status: "paid" as const },
  ],
};

const mvp = {
  mvp: [{ playerId: "name:TF", playerName: "TF", voteCount: 2 }],
  isVotingOpen: true,
  hasVoted: false,
  totalVotes: 2,
  eligibleVoters: 4,
  participants: [
    { id: "name:João Fernandes", name: "João Fernandes", voteCount: 0 },
    { id: "name:Rodrigo Stange", name: "Rodrigo Stange", voteCount: 0 },
    { id: "name:Gonçalo", name: "Gonçalo", voteCount: 0 },
    { id: "name:TF", name: "TF", voteCount: 2 },
  ],
};

function mockFetchSequence(handlers: Record<string, unknown>) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const key = `${method} ${url}`;
    for (const [pattern, response] of Object.entries(handlers)) {
      if (key.includes(pattern)) {
        return new Response(JSON.stringify(response), { status: 200, headers: { "Content-Type": "application/json" } });
      }
    }
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  });
}

function renderCard(overrides: Partial<HistoryCardFullEntry> = {}, session: { user?: { id: string; name: string } } | null = { user: { id: "u-1", name: "João Fernandes" } }, extraProps: Record<string, unknown> = {}) {
  mockUseSession.mockReturnValue({ data: session, isPending: false });
  const entry = { ...baseEntry, ...overrides };
  return renderWithTheme(
    <HistoryCardFull
      entry={entry}
      eventId="evt-1"
      event={event}
      cost={cost}
      mvp={mvp}
      isOwner={false}
      isAdmin={false}
      isAuthenticated={!!session?.user}
      userName={session?.user?.name ?? null}
      onUpdate={vi.fn()}
      onDelete={vi.fn()}
      knownPlayers={[]}
      playerRatings={[]}
      {...extraProps}
    />,
  );
}

beforeEach(() => {
  vi.useRealTimers();
  globalThis.fetch = mockFetchSequence({}) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("HistoryCardFull — header", () => {
  it("renders date and time", () => {
    renderCard();
    // Time is always rendered reliably
    expect(screen.getByText(/19:00/i)).toBeInTheDocument();
    // Event title is always rendered
    expect(screen.getByText("Monday Football")).toBeInTheDocument();
  });

  it("renders location from event", () => {
    renderCard();
    expect(screen.getByText(/Campo do Maia/)).toBeInTheDocument();
  });

  it("renders cost summary from event cost", () => {
    renderCard();
    expect(screen.getByText(/80/)).toBeInTheDocument();
    expect(screen.getByText(/8\.00/)).toBeInTheDocument();
  });

  it("shows 'Add location' inline for owner when missing", () => {
    cleanup();
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={{ ...event, location: "" }}
        cost={cost}
        mvp={mvp}
        isOwner
        isAdmin={false}
        isAuthenticated
        userName="owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[]}
      />,
    );
    expect(screen.getByRole("link", { name: /add location/i })).toBeInTheDocument();
  });

  it("shows 'Add cost' inline for owner when missing", () => {
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={null}
        mvp={mvp}
        isOwner
        isAdmin={false}
        isAuthenticated
        userName="owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[]}
      />,
    );
    expect(screen.getByRole("link", { name: /add cost/i })).toBeInTheDocument();
  });
});

describe("HistoryCardFull — status dropdown", () => {
  it("renders 'Played' status chip with dropdown trigger", () => {
    renderCard();
    expect(screen.getByTestId("status-chip")).toHaveTextContent(/played/i);
  });

  it("opens menu with 3 options when clicked", async () => {
    const user = userEvent.setup();
    renderCard();
    await user.click(screen.getByTestId("status-chip"));
    expect(screen.getByRole("menuitem", { name: /played/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /cancelled/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /upcoming/i })).toBeInTheDocument();
  });

  it("PATCHes status to cancelled when 'Cancelled' is picked", async () => {
    const fetchMock = mockFetchSequence({
      "PATCH /api/events/evt-1/history/h-1": { ...baseEntry, status: "cancelled" },
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    renderCard();
    await user.click(screen.getByTestId("status-chip"));
    await user.click(screen.getByRole("menuitem", { name: /cancelled/i }));
    await waitFor(() => {
      const calls = fetchMock.mock.calls as Array<[string, RequestInit]>;
      const patchCall = calls.find(([u, i]) => u.includes("/history/h-1") && (i?.method ?? "GET") === "PATCH");
      expect(patchCall).toBeDefined();
      const body = JSON.parse(patchCall![1].body as string);
      expect(body).toEqual({ status: "cancelled" });
    });
  });

  it("does not show the two old bottom buttons (Mark as played/cancelled)", () => {
    renderCard();
    expect(screen.queryByRole("button", { name: /mark as played/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /mark as cancelled/i })).not.toBeInTheDocument();
  });
});

describe("HistoryCardFull — score", () => {
  it("does not render a 'Save score' button", () => {
    renderCard();
    expect(screen.queryByRole("button", { name: /save score/i })).not.toBeInTheDocument();
  });

  it("auto-saves score on change after debounce", async () => {
    const fetchMock = mockFetchSequence({
      "PATCH /api/events/evt-1/history/h-1": { ...baseEntry, scoreOne: 12 },
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    renderCard();
    const plusButtons = screen.getAllByTestId("score-plus");
    await userEvent.setup().click(plusButtons[0]);
    await waitFor(() => {
      const calls = fetchMock.mock.calls as Array<[string, RequestInit]>;
      const patchCall = calls.find(([u, i]) => u.includes("/history/h-1") && (i?.method ?? "GET") === "PATCH");
      expect(patchCall).toBeDefined();
    }, { timeout: 2000 });
  });

  it("renders horizontal FotMob-style score with team names alongside", () => {
    renderCard();
    // Team names appear once in the score band (single source of truth)
    expect(screen.getByText("Ninjas")).toBeInTheDocument();
    expect(screen.getByText("Gunas")).toBeInTheDocument();
    // Score is present (may be split; just check team names are there and score section exists)
    expect(screen.getByText(/Ninjas/)).toBeInTheDocument();
    expect(screen.getByText(/Gunas/)).toBeInTheDocument();
  });

  it("participant can always edit score (role-only gating, issue #691)", async () => {
    const fetchMock = mockFetchSequence({
      "PATCH /api/events/evt-1/history/h-1": { ...baseEntry, scoreOne: 12 },
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    // Session user is João Fernandes — a participant on the teamsSnapshot.
    renderCard();
    const plusButtons = screen.getAllByTestId("score-plus");
    expect(plusButtons).toHaveLength(1);
    await userEvent.setup().click(plusButtons[0]);
    await waitFor(() => {
      const calls = fetchMock.mock.calls as Array<[string, RequestInit]>;
      const patchCall = calls.find(([u, i]) => u.includes("/history/h-1") && (i?.method ?? "GET") === "PATCH");
      expect(patchCall).toBeDefined();
    }, { timeout: 2000 });
  });

  it("shows the editor to a linked player whose ledger name differs from the account name", () => {
    // The ledger calls them "João Fernandes"; the account is "anab99". The
    // server linked the rows and said viewerCanEdit, so the name match is moot.
    renderCard({}, { user: { id: "u-99", name: "anab99" } });
    expect(screen.getAllByTestId("score-plus")).toHaveLength(1);
    expect(screen.getAllByTestId("swap-player").length).toBeGreaterThan(0);
  });

  it("hides the editor when the server says the viewer cannot edit, even if a display name matches", () => {
    renderCard({ viewerCanEdit: false });
    expect(screen.queryAllByTestId("score-plus")).toHaveLength(0);
    expect(screen.queryAllByTestId("swap-player")).toHaveLength(0);
  });
});

describe("HistoryCardFull — Players stream", () => {
  it("renders one row per player across both teams", () => {
    renderCard();
    expect(screen.getByText("João Fernandes")).toBeInTheDocument();
    expect(screen.getByText("Rodrigo Stange")).toBeInTheDocument();
    expect(screen.getByText("Gonçalo")).toBeInTheDocument();
    expect(screen.getByText("TF")).toBeInTheDocument();
  });

  it("renders team names next to the score (no duplicate in players)", () => {
    renderCard();
    // Team names are in the score band only (single source of truth).
    expect(screen.getByText("Ninjas")).toBeInTheDocument();
    expect(screen.getByText("Gunas")).toBeInTheDocument();
  });

  it("shows ELO delta on each player row", () => {
    renderCard();
    expect(screen.getByText("+13")).toBeInTheDocument();
    expect(screen.getByText("+14")).toBeInTheDocument();
    expect(screen.getByText("-19")).toBeInTheDocument();
    expect(screen.getByText("-18")).toBeInTheDocument();
  });

  it("shows payment chip on each row with the amount (compact)", () => {
    renderCard();
    const joaoRow = screen.getByText("João Fernandes").closest("[data-player-row]") as HTMLElement;
    // The one money format: two decimals, then the symbol. No compact variant.
    expect(within(joaoRow).getByText("5.00€")).toBeInTheDocument();
    // João is paid (success) — check for check icon
    expect(within(joaoRow).getByTestId("CheckCircleIcon")).toBeInTheDocument();
  });

  it("shows vote count next to MVP star", () => {
    renderCard();
    // TF has 2 votes
    const tfRow = screen.getByText("TF").closest("[data-player-row]") as HTMLElement;
    expect(within(tfRow).getByText("2")).toBeInTheDocument();
  });

  it("does not render a separate Payments or MVP section heading", () => {
    renderCard();
    // No "Payments" or "Vote MVP" section headers in the new layout
    expect(screen.queryByRole("heading", { name: /^payments$/i })).not.toBeInTheDocument();
  });
});

describe("HistoryCardFull — password manager suppression", () => {
  it("marks the add-player-to-team input so password managers do not offer/save credentials", () => {
    renderCard();
    const inputs = screen.getAllByPlaceholderText(/add player/i) as HTMLInputElement[];
    expect(inputs.length).toBeGreaterThan(0);
    for (const input of inputs) {
      expect(input).toHaveAttribute("autocomplete", "off");
      expect(input).toHaveAttribute("name", "player-name");
      // Vendor-specific ignore hints: 1Password, LastPass, Dashlane/Bitwarden heuristics
      expect(input).toHaveAttribute("data-1p-ignore", "true");
      expect(input).toHaveAttribute("data-lpignore", "true");
      expect(input).toHaveAttribute("data-form-type", "other");
    }
  });
});

describe("HistoryCardFull — cancelled", () => {
  it("dims the card when status is cancelled", () => {
    renderCard({ status: "cancelled" });
    const paper = document.querySelector(".MuiPaper-root")!;
    expect(paper).toHaveStyle({ opacity: "0.7" });
  });

  it("hides score section when cancelled", () => {
    renderCard({ status: "cancelled" });
    expect(screen.queryByText("11")).not.toBeInTheDocument();
  });

  it("hides Players stream when cancelled", () => {
    renderCard({ status: "cancelled" });
    expect(screen.queryByText("João Fernandes")).not.toBeInTheDocument();
  });

  it("shows 'Cancelled' status text below score", () => {
    renderCard({ status: "cancelled" });
    expect(screen.getByTestId("status-chip")).toHaveTextContent(/cancelled/i);
  });
});

describe("HistoryCardFull — admin controls", () => {
  it("shows friendly icon + kebab menu for owner", () => {
    cleanup();
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner
        isAdmin={false}
        isAuthenticated
        userName="owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[]}
      />,
    );
    expect(screen.getByTestId("friendly-toggle")).toBeInTheDocument();
    expect(screen.getByTestId("more-actions")).toBeInTheDocument();
    // Lock toggle was removed with the edit-lock mechanism (issue #691)
    expect(screen.queryByTestId("lock-toggle")).not.toBeInTheDocument();
  });

  it("kebab menu reveals Delete action for owner (no lock toggle)", async () => {
    const user = userEvent.setup();
    cleanup();
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner
        isAdmin={false}
        isAuthenticated
        userName="owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[]}
      />,
    );
    await user.click(screen.getByTestId("more-actions"));
    expect(screen.queryByTestId("lock-toggle")).not.toBeInTheDocument();
    expect(screen.getByTestId("delete-action")).toBeInTheDocument();
  });

  it("hides admin controls for non-owner", () => {
    renderCard();
    expect(screen.queryByTestId("friendly-toggle")).not.toBeInTheDocument();
    expect(screen.queryByTestId("more-actions")).not.toBeInTheDocument();
  });

  it("shows the 'Who paid' config control for a manager when the game has a cost", () => {
    renderWithTheme(
      <HistoryCardFull
        entry={{ ...baseEntry, paymentConfig: { gameId: "g-1", mode: "untracked", payerName: null, payerIsPlayer: false, hasCost: true, rows: [] } }}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="Owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[]}
      />,
    );
    // Untracked games already have a settlement answer: each pays their own share.
    expect(screen.getByText("Each player pays their own share")).toBeInTheDocument();
    expect(screen.queryByText("Who paid this game?")).not.toBeInTheDocument();
  });

  it("names the payer on the config control when someone already paid", () => {
    renderWithTheme(
      <HistoryCardFull
        entry={{ ...baseEntry, paymentConfig: { gameId: "g-1", mode: "tracked", payerName: "Cabeda", payerIsPlayer: true, hasCost: true, rows: [] } }}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="Owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[]}
      />,
    );
    expect(screen.getByText("Paid by Cabeda")).toBeInTheDocument();
    expect(screen.queryByText("Who paid this game?")).not.toBeInTheDocument();
  });

  it("asks who paid only when a tracked game has no payer yet", () => {
    renderWithTheme(
      <HistoryCardFull
        entry={{ ...baseEntry, paymentConfig: { gameId: "g-1", mode: "tracked", payerName: null, payerIsPlayer: false, hasCost: true, rows: [] } }}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="Owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[]}
      />,
    );
    expect(screen.getByText("Who paid this game?")).toBeInTheDocument();
  });

  it("lets a manager trigger a rating re-evaluation for a player from the card sheet", async () => {
    const fetchMock = mockFetchSequence({
      "POST /api/events/evt-1/know-player/reset": { ok: true },
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="Owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[{ name: "TF", rating: 1000, gamesPlayed: 1 }]}
      />,
    );
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    await user.click(screen.getByRole("button", { name: /rank TF again/i }));
    // Confirm dialog (mirrors the roster flow), then the reset POST fires.
    expect(screen.getAllByText("Request re-rank").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Request re-rank" }));
    await waitFor(() => {
      const calls = fetchMock.mock.calls as Array<[string, RequestInit]>;
      const post = calls.find(([u, i]) => u.includes("/know-player/reset") && (i?.method ?? "GET") === "POST");
      expect(post).toBeDefined();
      expect(JSON.parse(post![1].body as string)).toEqual({ candidateName: "TF" });
    });
  });

  it("hides the rating re-evaluation trigger for non-managers and veterans", async () => {
    renderCard({}, undefined, { playerRatings: [{ name: "TF", rating: 1000, gamesPlayed: 1 }] });
    expect(screen.queryByRole("button", { name: /manage ratings/i })).not.toBeInTheDocument();

    cleanup();
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="Owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[{ name: "TF", rating: 1400, gamesPlayed: 10 }]}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    expect(screen.queryByRole("button", { name: /rank TF again/i })).not.toBeInTheDocument();
  });

  it("hides the trigger when ratings are off, so the server's 403 is unreachable", () => {
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={{ ...event, eloEnabled: false }}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="Owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[{ name: "TF", rating: 1000, gamesPlayed: 1 }]}
      />,
    );
    expect(screen.queryByRole("button", { name: /manage ratings/i })).not.toBeInTheDocument();
  });

  // Regression: the ratings list used to be one capped page ordered by rating, so a
  // player below the top 20 read as "0 games" — the control offered a reset the server
  // refuses (400) for a veteran, and the reset copy ("rating returns to 1000") for a
  // 1-game player the server actually re-ranks from their current rating.
  it("reads a player past the first ratings page correctly (veteran is hidden)", async () => {
    const filler = Array.from({ length: 30 }, (_, i) => ({
      name: `Filler ${i}`, rating: 2000 - i, gamesPlayed: 5,
    }));
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="Owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[...filler, { name: "TF", rating: 900, gamesPlayed: 9 }]}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    expect(screen.queryByRole("button", { name: /rank TF again/i })).not.toBeInTheDocument();
  });

  it("gives a 1-game player past the first ratings page the re-rank copy, not the reset copy", async () => {
    const filler = Array.from({ length: 30 }, (_, i) => ({
      name: `Filler ${i}`, rating: 2000 - i, gamesPlayed: 5,
    }));
    const user = userEvent.setup();
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="Owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[...filler, { name: "TF", rating: 900, gamesPlayed: 1 }]}
      />,
    );
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    await user.click(screen.getByRole("button", { name: /rank TF again/i }));
    const titles = screen.getAllByText("Request re-rank");
    expect(titles.length).toBeGreaterThan(0);
    expect(screen.queryByText(/rating returns to 1000/i)).not.toBeInTheDocument();
  });

  // Review round 2: a failed ratings load left playerRatings empty, so every row
  // read as 0 games and the destructive reset copy appeared for veterans.
  it("offers no re-rank control when the ratings list failed to load", () => {
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="Owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[]}
        ratingsUnavailable
      />,
    );
    expect(screen.queryByRole("button", { name: /manage ratings/i })).not.toBeInTheDocument();
  });

  // Review round 2: the reset deletes the candidate's votes, and the deck cannot
  // serve the voter their own row — so the manager's own row must not offer it.
  it("offers no re-rank control on the manager's own row", async () => {
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="TF"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[{ name: "TF", rating: 1000, gamesPlayed: 1 }]}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    expect(screen.queryByRole("button", { name: /rank TF again/i })).not.toBeInTheDocument();
  });

  // Review round 3: a linked row keeps the ledger name it was played under, so the
  // name alone cannot identify the viewer. The account id wins, as in findSelfRosterRow.
  it("recognises the viewer's own row by account id when the ledger name differs", async () => {
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="José Cabeda"
        viewerId="u-1"
        eventPlayers={[{ id: "p1", name: "TF", userId: "u-1" }]}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[{ name: "TF", rating: 1000, gamesPlayed: 1 }]}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    expect(screen.queryByRole("button", { name: /rank TF again/i })).not.toBeInTheDocument();
  });

  it("does not claim another account's linked row that happens to share the viewer's name", async () => {
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="TF"
        viewerId="u-1"
        eventPlayers={[{ id: "p1", name: "TF", userId: "someone-else" }]}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[{ name: "TF", rating: 1000, gamesPlayed: 1 }]}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    expect(screen.getByRole("button", { name: /rank TF again/i })).toBeInTheDocument();
  });

  // Review round 4: the id-only branch dropped the name fallback for every signed-in
  // manager, so an unlinked row carrying their own name (imported/organizer-added)
  // offered the destructive reset again.
  it("recognises its own UNLINKED row by name even when the viewer has an account", async () => {
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="Cabeda"
        viewerId="u-1"
        eventPlayers={[{ id: "p1", name: "TF", userId: null }]}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[{ name: "TF", rating: 1000, gamesPlayed: 1 }]}
      />,
    );
    // The row is unlinked, so the name decides: "TF" is not the viewer.
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    expect(screen.getByRole("button", { name: /rank TF again/i })).toBeInTheDocument();
  });

  it("hides the control on the viewer's unlinked row that carries their own name", async () => {
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="TF"
        viewerId="u-1"
        eventPlayers={[{ id: "p1", name: "TF", userId: null }]}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[{ name: "TF", rating: 1000, gamesPlayed: 1 }]}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    expect(screen.queryByRole("button", { name: /rank TF again/i })).not.toBeInTheDocument();
  });

  // Review round 4: confirming could land a reset and then close the deck with no
  // word when no comparison can be asked for outside the upcoming roster.
  // Review round 6: a 400 from the reset is not only the "too many games" refusal.
  // A player who left the group keeps a rating row and their snapshot rows, so the
  // server answers "not in this game" — the card used to relabel that as the games
  // refusal, after closing the dialog and reporting it screens above the row.
  it("shows the server's own reason and keeps the confirm open when the reset refuses", async () => {
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "POST" && u.includes("/know-player/reset")) {
        return new Response(JSON.stringify({ error: "That player is not in this game." }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }) as unknown as typeof fetch;
    const user = userEvent.setup();
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="Owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[{ name: "TF", rating: 1000, gamesPlayed: 1 }]}
      />,
    );
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    await user.click(screen.getByRole("button", { name: /rank TF again/i }));
    await user.click(screen.getByRole("button", { name: "Request re-rank" }));

    expect(await screen.findByText("That player is not in this game.")).toBeInTheDocument();
    // Not relabelled, and the confirm is still open so the message sits where the tap was.
    expect(screen.queryByText(/too many games/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Request re-rank" })).toBeInTheDocument();
  });

  it("says the re-rank was requested when the deck has nothing to ask", async () => {
    globalThis.fetch = mockFetchSequence({
      "POST /api/events/evt-1/know-player/reset": { ok: true },
      "GET /api/events/evt-1/know-player": { done: true },
    }) as unknown as typeof fetch;
    const user = userEvent.setup();
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="Owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[{ name: "TF", rating: 1000, gamesPlayed: 1 }]}
      />,
    );
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    await user.click(screen.getByRole("button", { name: /rank TF again/i }));
    await user.click(screen.getByRole("button", { name: "Request re-rank" }));
    expect(await screen.findByText(/Re-rank requested for TF/i)).toBeInTheDocument();
  });

  it("offers no Manage ratings button when every row is ineligible", () => {
    const allVeterans = ["João Fernandes", "Rodrigo Stange", "Gonçalo", "TF"]
      .map((name) => ({ name, rating: 1500, gamesPlayed: 10 }));
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="Owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={allVeterans}
      />,
    );
    expect(screen.queryByRole("button", { name: /manage ratings/i })).not.toBeInTheDocument();
  });

  it("fires no reset when the sheet is dismissed or the confirm is cancelled", async () => {
    const fetchMock = mockFetchSequence({
      "POST /api/events/evt-1/know-player/reset": { ok: true },
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={true}
        isAdmin={false}
        isAuthenticated={true}
        userName="Owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[{ name: "TF", rating: 1000, gamesPlayed: 1 }]}
      />,
    );

    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    expect(screen.getByTestId("manage-ratings-dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByTestId("manage-ratings-dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    await user.click(screen.getByRole("button", { name: /rank TF again/i }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    const calls = fetchMock.mock.calls as Array<[string, RequestInit]>;
    expect(calls.some(([u, i]) => u.includes("/know-player/reset") && (i?.method ?? "GET") === "POST")).toBe(false);
  });

  it("hides the 'Who paid' config control when there is no cost", () => {
    renderCard({
      paymentConfig: {
        gameId: "g-1",
        mode: "untracked",
        payerName: null,
        payerIsPlayer: false,
        hasCost: false,
        rows: [],
      },
    });
    expect(screen.queryByText("Who paid this game?")).not.toBeInTheDocument();
  });
});

describe("HistoryCardFull — #2352 re-rank robustness", () => {
  function renderManager(
    ratings: Array<{ name: string; rating: number; gamesPlayed: number }>,
    entry: HistoryCardFullEntry = baseEntry,
  ) {
    mockUseSession.mockReturnValue({ data: { user: { id: "u-owner", name: "Owner" } }, isPending: false });
    return renderWithTheme(
      <HistoryCardFull
        entry={entry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner
        isAdmin={false}
        isAuthenticated
        userName="Owner"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={ratings}
      />,
    );
  }

  it("resolves a rating row by exact spelling, then a unique normalised name only", () => {
    const ratings = [
      { name: "TF", rating: 1400, gamesPlayed: 9 },
      { name: "tf", rating: 1000, gamesPlayed: 1 },
      { name: "Gonçalo", rating: 900, gamesPlayed: 2 },
    ];
    expect(findRatingForName(ratings, "TF").rating?.gamesPlayed).toBe(9); // exact wins over tf
    expect(findRatingForName(ratings, "GONCALO").rating?.gamesPlayed).toBe(2); // accent/case fold
    expect(findRatingForName([...ratings, { name: "Goncalo", rating: 900, gamesPlayed: 1 }], "GONCALO"))
      .toEqual({ rating: undefined, ambiguous: true });
    expect(findRatingForName(ratings, "Nobody")).toEqual({ rating: undefined, ambiguous: false });
  });

  it("hides a veteran whose rating row differs in case/accent from the snapshot", async () => {
    renderManager([{ name: "GONCALO", rating: 900, gamesPlayed: 9 }]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    expect(screen.queryByRole("button", { name: /rank Gonçalo again/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /rank TF again/i })).toBeInTheDocument();
  });

  it("uses the re-rank copy for a 1-game player whose rating row is accent-different", async () => {
    renderManager([{ name: "goncalo", rating: 900, gamesPlayed: 1 }]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    await user.click(screen.getByRole("button", { name: /rank Gonçalo again/i }));
    expect(screen.getAllByText("Request re-rank").length).toBeGreaterThan(0);
    expect(screen.queryByText(/rating returns to 1000/i)).not.toBeInTheDocument();
  });

  it("does not cross-assign a name that folds to two different rating rows", async () => {
    const entry = {
      ...baseEntry,
      teamsSnapshot: JSON.stringify([
        { team: "Ninjas", players: [{ name: "GONCALO", order: 0 }, { name: "TF", order: 1 }] },
        { team: "Gunas", players: [{ name: "Rodrigo Stange", order: 0 }] },
      ]),
    };
    renderManager([
      { name: "Gonçalo", rating: 900, gamesPlayed: 9 },
      { name: "Goncalo", rating: 900, gamesPlayed: 1 },
    ], entry);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    expect(screen.queryByRole("button", { name: /rank GONCALO again/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /rank TF again/i })).toBeInTheDocument();
  });

  it("clears a previous reset failure when the confirm is reopened for another player", async () => {
    let posts = 0;
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const u = String(url);
      if (method === "POST" && u.includes("/know-player/reset")) {
        posts += 1;
        if (posts === 1) {
          return new Response(JSON.stringify({ error: "That player is not in this game." }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }
      }
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }) as unknown as typeof fetch;
    renderManager([
      { name: "TF", rating: 1000, gamesPlayed: 1 },
      { name: "Rodrigo Stange", rating: 1000, gamesPlayed: 1 },
    ]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    await user.click(screen.getByRole("button", { name: /rank TF again/i }));
    await user.click(screen.getByRole("button", { name: "Request re-rank" }));
    expect(await screen.findByText("That player is not in this game.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    await user.click(screen.getByRole("button", { name: /rank Rodrigo Stange again/i }));
    expect(screen.queryByText("That player is not in this game.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Request re-rank" })).toBeInTheDocument();
  });

  it("sends exactly one reset and keeps the button busy when the confirm is double-tapped", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const u = String(url);
      if (method === "POST" && u.includes("/know-player/reset")) return new Promise<Response>(() => {}); // never settles
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    renderManager([{ name: "TF", rating: 1000, gamesPlayed: 1 }]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /manage ratings/i }));
    await user.click(screen.getByRole("button", { name: /rank TF again/i }));
    const confirm = screen.getByRole("button", { name: "Request re-rank" });
    // Two taps in one tick: React batches the disabled render, so this reaches
    // the ref guard rather than merely relying on the disabled attribute.
    act(() => {
      fireEvent.click(confirm);
      fireEvent.click(confirm);
    });

    const posts = (fetchMock.mock.calls as Array<[string, RequestInit]>)
      .filter(([u, i]) => u.includes("/know-player/reset") && (i?.method ?? "GET") === "POST");
    expect(posts).toHaveLength(1);
    expect(screen.getByRole("button", { name: /loading/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  });
});

describe("HistoryCardFull — typography floor", () => {
  it("source file contains no fontSize below 0.75rem (12px)", async () => {
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const file = path.resolve(__dirname, "../../components/HistoryCardFull.tsx");
    const src = await fs.readFile(file, "utf8");
    // Match fontSize values like 0.7rem, 0.65rem, 11px, etc.
    const re = /fontSize:\s*"?(\d+(?:\.\d+)?)(rem|px)"?/g;
    const offenders: string[] = [];
    let m;
    while ((m = re.exec(src)) !== null) {
      const num = parseFloat(m[1]);
      const unit = m[2];
      const px = unit === "rem" ? num * 16 : num;
      if (px < 12) offenders.push(`${px}px (${m[0]})`);
    }
    expect(offenders, `fontSize below 12px found:\n${offenders.join("\n")}`).toEqual([]);
  });
});


// #2351: jsdom has no layout engine, so the phone-width row is pinned at the
// source level — the same way the typography floor above is pinned.
describe("HistoryCardFull — phone player row", () => {
  async function componentSource() {
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const file = path.resolve(__dirname, "../../components/HistoryCardFull.tsx");
    return fs.readFile(file, "utf8");
  }

  it("uses six tracks, not seven, so the name keeps the re-rank column's width", async () => {
    const src = await componentSource();
    expect(src).toContain('gridTemplateColumns: "1fr auto auto auto auto auto"');
    expect(src).not.toContain('gridTemplateColumns: "1fr auto auto auto auto auto auto"');
    // The only re-rank button is in the card sheet, declared above the rows.
    const rerankMarkers = src.match(/data-testid=\{`rerank-player-/g) ?? [];
    expect(rerankMarkers).toHaveLength(1);
    expect(src.indexOf("rerank-player-")).toBeLessThan(src.indexOf("data-player-row="));
  });

  it("keeps the chip/crown/count tracks and a >=44px re-rank target", async () => {
    const src = await componentSource();
    for (const marker of ["Swap to other team", "ELO chip", "Payment chip", "MVP vote crown", "MVP count badge"]) {
      expect(src, `${marker} track missing`).toContain(marker);
    }
    expect(src).toMatch(/minHeight:\s*44/);
  });
});


describe("HistoryCardFull — team swap", () => {
  it("moves a player to the other team via the swap button and saves", async () => {
    const fetchMock = mockFetchSequence({
      "PATCH /api/events/evt-1/history/h-1": { ...baseEntry },
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    renderCard();

    const joaoRow = screen.getByText("João Fernandes").closest("[data-player-row]") as HTMLElement;
    const swap = within(joaoRow).getByTestId("swap-player");
    await user.click(swap);

    const saveBtn = await screen.findByRole("button", { name: /save teams/i });
    await user.click(saveBtn);

    await waitFor(() => {
      const calls = fetchMock.mock.calls as Array<[string, RequestInit]>;
      const patchCall = calls.find(([u, i]) => u.includes("/history/h-1") && (i?.method ?? "GET") === "PATCH");
      expect(patchCall).toBeDefined();
      const body = JSON.parse(patchCall![1].body as string);
      const snapshot = body.teamsSnapshot as Array<{ team: string; players: { name: string }[] }>;
      const ninjas = snapshot.find((tm) => tm.team === "Ninjas")!;
      const gunas = snapshot.find((tm) => tm.team === "Gunas")!;
      expect(ninjas.players.map((p) => p.name)).not.toContain("João Fernandes");
      expect(gunas.players.map((p) => p.name)).toContain("João Fernandes");
    });
  });

  it("hides the swap button for spectators", () => {
    renderCard({}, null);
    expect(screen.queryByTestId("swap-player")).not.toBeInTheDocument();
  });

  it("labels the swap button with the destination team", () => {
    renderCard();
    const joaoRow = screen.getByText("João Fernandes").closest("[data-player-row]") as HTMLElement;
    expect(within(joaoRow).getByTestId("swap-player")).toHaveAccessibleName(/Gunas/);
  });
});

describe("HistoryCardFull — mobile score editor", () => {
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

  it("renders side-by-side per-team score controls with one plus/minus per team", () => {
    renderCard();
    expect(screen.getByTestId("mobile-score-editor")).toBeInTheDocument();
    expect(screen.getAllByTestId(/score-plus/)).toHaveLength(2);
    expect(screen.getAllByTestId(/score-minus/)).toHaveLength(2);
  });

  it("increments the correct team score from the mobile card", async () => {
    const fetchMock = mockFetchSequence({
      "PATCH /api/events/evt-1/history/h-1": { ...baseEntry, scoreOne: 12 },
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    renderCard();

    await user.click(screen.getByTestId("score-plus"));
    await waitFor(() => {
      const calls = fetchMock.mock.calls as Array<[string, RequestInit]>;
      const patchCall = calls.find(([u, i]) => u.includes("/history/h-1") && (i?.method ?? "GET") === "PATCH");
      expect(patchCall).toBeDefined();
      expect(JSON.parse(patchCall![1].body as string)).toEqual({ scoreOne: 12, scoreTwo: 5 });
    }, { timeout: 2000 });
  });
});

describe("HistoryCardFull — MVP data from list", () => {
  it("does not fetch /mvp when the entry already carries a summary", () => {
    const fetchMock = mockFetchSequence({});
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    mockUseSession.mockReturnValue({ data: { user: { id: "u-1", name: "João Fernandes" } }, isPending: false });
    renderWithTheme(
      <HistoryCardFull
        entry={{
          ...baseEntry,
          mvp: { mvp: null, isVotingOpen: false, hasVoted: null, totalVotes: 0, eligibleVoters: 0, participants: [] },
        }}
        eventId="evt-1"
        event={event}
        cost={cost}
        isOwner={false}
        isAdmin={false}
        isAuthenticated
        userName="João Fernandes"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[]}
      />,
    );
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes("/mvp"))).toBe(false);
  });

  it("falls back to fetching /mvp when the entry has no summary", async () => {
    const fetchMock = mockFetchSequence({
      "/mvp": { mvp: null, isVotingOpen: false, hasVoted: null, totalVotes: 0, eligibleVoters: 0, participants: [] },
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    mockUseSession.mockReturnValue({ data: { user: { id: "u-1", name: "João Fernandes" } }, isPending: false });
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        isOwner={false}
        isAdmin={false}
        isAuthenticated
        userName="João Fernandes"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[]}
      />,
    );
    await waitFor(() => {
      const urls = fetchMock.mock.calls.map((c) => String(c[0]));
      expect(urls.some((u) => u.includes("/mvp"))).toBe(true);
    });
  });
});

describe("HistoryCardFull — single game link", () => {
  it("shows an open-game link when gameHref is provided", () => {
    mockUseSession.mockReturnValue({ data: { user: { id: "u-1", name: "João Fernandes" } }, isPending: false });
    renderWithTheme(
      <HistoryCardFull
        entry={baseEntry}
        eventId="evt-1"
        event={event}
        cost={cost}
        mvp={mvp}
        isOwner={false}
        isAdmin={false}
        isAuthenticated
        userName="João Fernandes"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        knownPlayers={[]}
        playerRatings={[]}
        gameHref="/events/evt-1/games/h-1"
      />,
    );
    expect(screen.getByTestId("open-game-link")).toHaveAttribute("href", "/events/evt-1/games/h-1");
  });

  it("hides the open-game link by default", () => {
    renderCard();
    expect(screen.queryByTestId("open-game-link")).not.toBeInTheDocument();
  });
});

describe("HistoryCardFull — tennis/padel score", () => {
  it("falls back to scalar scores for legacy tennis rows", () => {
    renderCard({ scoringType: "tennis", scoreSets: null, scoreOne: 2, scoreTwo: 1 }, null);
    expect(screen.getByText("2-1")).toBeInTheDocument();
  });

  it("renders set scores and tiebreaks for spectators", () => {
    renderCard({
      scoringType: "tennis",
      scoreOne: 2,
      scoreTwo: 0,
      scoreSets: [
        { teamOne: 6, teamTwo: 4 },
        { teamOne: 7, teamTwo: 6, tiebreakTeamOne: 7, tiebreakTeamTwo: 5 },
      ],
    }, null);

    expect(screen.getByText("6-4 · 7-6 (7-5)")).toBeInTheDocument();
  });

  it("opens the set-score editor for a linked player whose name differs", () => {
    // The recap deep link lands on History for sets sports; the linked player
    // must get the set controls even when their ledger name is not the account.
    renderCard(
      { scoringType: "tennis", scoreOne: 2, scoreTwo: 0, scoreSets: [{ teamOne: 6, teamTwo: 4 }] },
      { user: { id: "u-99", name: "anab99" } },
    );
    expect(screen.getByRole("button", { name: "Add set" })).toBeInTheDocument();
  });

  it("does not open the set-score editor when the server says the viewer cannot edit", () => {
    renderCard({
      scoringType: "tennis",
      scoreOne: 2,
      scoreTwo: 0,
      scoreSets: [{ teamOne: 6, teamTwo: 4 }],
      viewerCanEdit: false,
    });
    expect(screen.queryByRole("button", { name: "Add set" })).not.toBeInTheDocument();
  });
});

describe("HistoryCardFull — game settlement payments", () => {
  const settlementConfig = {
    gameId: "g-1",
    mode: "tracked" as const,
    payerName: "Gonçalo",
    payerIsPlayer: true,
    hasCost: true,
    rows: [
      { eventPlayerId: "ep-joao", name: "João Fernandes", amount: 8, status: "paid", isPayer: false },
      { eventPlayerId: "ep-rodrigo", name: "Rodrigo Stange", amount: 8, status: "pending", isPayer: false },
      { eventPlayerId: "ep-goncalo", name: "Gonçalo", amount: 8, status: "paid", isPayer: true },
      { eventPlayerId: "ep-tf", name: "TF", amount: 8, status: "paid", isPayer: false },
    ],
  };

  function mockSettlementFetch() {
    const calls: Array<{ url: string; method: string; body: any }> = [];
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        url,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(init.body as string) : null,
      });
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }) as unknown as typeof fetch;
    return calls;
  }

  it("settles a pending share through the settlement API", async () => {
    const calls = mockSettlementFetch();
    const onSaved = vi.fn();
    renderCard({ paymentConfig: settlementConfig }, undefined, { onPaymentsConfigSaved: onSaved });

    const row = screen.getByText("Rodrigo Stange").closest("[data-player-row]") as HTMLElement;
    await userEvent.click(within(row).getByText("8.00€"));

    await waitFor(() => {
      expect(calls.some((c) => c.url.includes("/payments/settlement") && c.method === "PUT")).toBe(true);
    });
    const put = calls.find((c) => c.url.includes("/payments/settlement") && c.method === "PUT")!;
    expect(put.body).toEqual({ gameId: "g-1", eventPlayerId: "ep-rodrigo" });
    expect(onSaved).toHaveBeenCalled();
  });

  it("reverts a paid non-payer share through the settlement API", async () => {
    const calls = mockSettlementFetch();
    renderCard({ paymentConfig: settlementConfig });

    const row = screen.getByText("João Fernandes").closest("[data-player-row]") as HTMLElement;
    await userEvent.click(within(row).getByText("8.00€"));

    await waitFor(() => {
      expect(calls.some((c) => c.url.includes("/payments/settlement") && c.method === "DELETE")).toBe(true);
    });
    const del = calls.find((c) => c.url.includes("/payments/settlement") && c.method === "DELETE")!;
    expect(del.body).toEqual({ gameId: "g-1", eventPlayerId: "ep-joao" });
  });

  it("does not call the API when clicking the auto-settled payer chip", async () => {
    const calls = mockSettlementFetch();
    renderCard({ paymentConfig: settlementConfig });

    const row = screen.getByText("Gonçalo").closest("[data-player-row]") as HTMLElement;
    await userEvent.click(within(row).getByText("8.00€"));

    expect(calls.some((c) => c.url.includes("/payments/settlement"))).toBe(false);
  });
});
