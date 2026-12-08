import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { screen, cleanup, waitFor, fireEvent, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import PaymentsPage from "~/components/PaymentsPage";
import { formatMoney, formatShortDate, toCents } from "~/lib/money";

function mockFetch(routes: Record<string, unknown>) {
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => {
    const u = String(url);
    const body = routes[u];
    const headers = new Headers({ "Content-Type": "application/json" });
    if (body === undefined) {
      return Promise.resolve({ ok: false, status: 404, headers, json: async () => ({ error: "not found" }) });
    }
    return Promise.resolve({ ok: true, status: 200, headers, json: async () => body });
  }));
}

const SETTLEMENT_URL = "/api/events/e1/payments/settlement";

function unsettledGame(overrides: Record<string, unknown> = {}) {
  return {
    gameId: "g1",
    dateTime: "2026-08-01T20:00:00Z",
    mode: "tracked",
    payerName: "Ana",
    payerIsPlayer: true,
    total: 12,
    paidCount: 1,
    debtorCount: 2,
    debtorNames: [],
    rows: [],
    ...overrides,
  };
}

function summary(overrides: Record<string, unknown> = {}) {
  return {
    games: [unsettledGame()],
    people: [],
    currentGameId: "g1",
    viewerRole: "player",
    viewerEventPlayerId: "ep-ana",
    activePlayerCount: 3,
    maxPlayers: 10,
    totals: { unsettledGames: 1, totalOwed: 12, totalOwedTo: 12 },
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  mockFetch({});
});

describe("PaymentsPage settle-all affordance (#1236)", () => {
  it("lets a non-manager payer settle the whole game from the event page", async () => {
    mockFetch({ [SETTLEMENT_URL]: summary({ games: [unsettledGame({ viewerIsPayer: true })] }) });
    renderWithTheme(<PaymentsPage eventId="e1" />);

    const button = await screen.findByRole("button", { name: /mark all paid/i });
    fireEvent.click(button);

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/events/e1/payments/payer-check-in/mark-all-paid",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("hides settle-all from a player who is not the payer", async () => {
    mockFetch({ [SETTLEMENT_URL]: summary({ games: [unsettledGame({ viewerIsPayer: false })] }) });
    renderWithTheme(<PaymentsPage eventId="e1" />);

    await screen.findByRole("heading", { name: /unsettled games/i });
    expect(screen.queryByRole("button", { name: /mark all paid/i })).not.toBeInTheDocument();
  });

  it("lets a non-manager payer see who has not paid and settle each share", async () => {
    const rows = [
      { eventPlayerId: "ep-b", name: "Bob", amount: 6, status: "pending", isPayer: false },
      { eventPlayerId: "ep-c", name: "Cara", amount: 6, status: "sent", isPayer: false },
    ];
    mockFetch({
      [SETTLEMENT_URL]: summary({ games: [unsettledGame({ viewerIsPayer: true, debtorNames: ["Bob", "Cara"], rows })] }),
    });
    renderWithTheme(<PaymentsPage eventId="e1" />);

    expect(await screen.findByText("Bob")).toBeInTheDocument();
    expect(screen.getByText("Cara")).toBeInTheDocument();

    const bobRow = screen.getByText("Bob").closest("li") as HTMLElement;
    fireEvent.click(within(bobRow).getByRole("button", { name: /mark paid/i }));

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        SETTLEMENT_URL,
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({ gameId: "g1", eventPlayerId: "ep-b" }),
        }),
      ),
    );
  });

  it("does not list other players' rows for a player who is not the payer", async () => {
    mockFetch({
      [SETTLEMENT_URL]: summary({
        games: [unsettledGame({
          viewerIsPayer: false,
          rows: [{ eventPlayerId: "ep-ana", name: "Ana", amount: 6, status: "pending", isPayer: false }],
        })],
      }),
    });
    renderWithTheme(<PaymentsPage eventId="e1" />);

    await screen.findByRole("heading", { name: /unsettled games/i });
    expect(screen.queryByRole("button", { name: /^mark paid$/i })).not.toBeInTheDocument();
  });

  it("offers Undo after mark-all-paid and reverts each share", async () => {
    const requests: Array<{ url: string; method?: string; body?: string }> = [];
    vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      requests.push({ url: u, method: init?.method, body: String(init?.body ?? "") });
      const headers = new Headers({ "Content-Type": "application/json" });
      if (u === SETTLEMENT_URL) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers,
          json: async () => summary({
            viewerRole: "owner",
            games: [unsettledGame({
              rows: [
                { eventPlayerId: "ep-b", name: "Bob", amount: 6, status: "pending", isPayer: false },
                { eventPlayerId: "ep-c", name: "Cara", amount: 6, status: "pending", isPayer: false },
              ],
            })],
          }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, headers, json: async () => ({ ok: true, updated: 2 }) });
    }));

    renderWithTheme(<PaymentsPage eventId="e1" />);
    fireEvent.click(await screen.findByRole("button", { name: /mark all paid/i }));

    expect(await screen.findByText("All shares marked paid.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /undo/i }));

    await waitFor(() => {
      const undos = requests.filter((r) => r.method === "POST" && r.url.includes("bulk-undo"));
      expect(undos).toHaveLength(1);
      expect(JSON.parse(undos[0].body!).eventPlayerIds.sort()).toEqual(["ep-b", "ep-c"]);
    });
  });

  it("keeps the manager on the owner/admin settle-all route", async () => {
    mockFetch({ [SETTLEMENT_URL]: summary({ viewerRole: "owner", games: [unsettledGame({ viewerIsPayer: false })] }) });
    renderWithTheme(<PaymentsPage eventId="e1" />);

    const button = await screen.findByRole("button", { name: /mark all paid/i });
    fireEvent.click(button);

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/events/e1/payments/settlement/bulk",
        expect.objectContaining({ method: "PUT" }),
      ),
    );
  });
});

describe("PaymentsPage payer card (moved here from the event header)", () => {
  it("lets a roster player claim the collector role when nobody has it", async () => {
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      requests.push(`${init?.method ?? "GET"} ${u}`);
      const headers = new Headers({ "Content-Type": "application/json" });
      const body = u === SETTLEMENT_URL ? summary()
        : u === "/api/events/e1/payments/payer"
          ? { gameId: "g1", mode: "tracked", hasCost: true, payerName: null, isPayer: false, isRosterPlayer: true, vacant: true }
          : {};
      return Promise.resolve({ ok: true, status: 200, headers, json: async () => body });
    }));
    renderWithTheme(<PaymentsPage eventId="e1" />);
    fireEvent.click(await screen.findByRole("button", { name: /collect/i }));
    await waitFor(() => expect(requests).toContain("POST /api/events/e1/payments/payer/claim"));
  });
});

describe("PaymentsPage — 'Who collects?' from the event page opens the question for the coming game", () => {
  afterEach(() => window.history.pushState({}, "", "/"));

  const PAYER_URL = "/api/events/e1/payments/payer";
  // The settlement summary never lists the coming game (it is for expenses that already happened), so the question
  // has to be answered from the payer endpoint, which does know it. A fixture that lists the coming game in `games`
  // hid exactly that: the dialog opened in the test and never in production (Ninjas da Areosa, 2026-12-07).
  const comingGameOnly = (viewerRole: string) => summary({ viewerRole, games: [] });
  const payer = (canManage: boolean) => ({
    gameId: "g1", mode: "tracked", hasCost: true, payerName: null, isPayer: false, isRosterPlayer: false, vacant: true,
    canManage, candidates: canManage ? [{ eventPlayerId: "ep1", name: "Ana" }, { eventPlayerId: "ep2", name: "Bruno" }] : [],
  });

  it("opens the chooser for the coming game, once, and clears the link's mark", async () => {
    window.history.pushState({}, "", "/events/e1/payments?collect=1");
    mockFetch({ [SETTLEMENT_URL]: comingGameOnly("owner"), [PAYER_URL]: payer(true) });
    renderWithTheme(<PaymentsPage eventId="e1" />);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Choose who collects")).toBeInTheDocument();
    expect(window.location.search).toBe("");
  });

  it("does not open it for a player, who may not choose, or without the mark", async () => {
    window.history.pushState({}, "", "/events/e1/payments?collect=1");
    mockFetch({ [SETTLEMENT_URL]: comingGameOnly("player"), [PAYER_URL]: payer(false) });
    renderWithTheme(<PaymentsPage eventId="e1" />);
    await screen.findByText("Nobody's collecting yet");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    cleanup();
    window.history.pushState({}, "", "/events/e1/payments");
    mockFetch({ [SETTLEMENT_URL]: comingGameOnly("owner"), [PAYER_URL]: payer(true) });
    renderWithTheme(<PaymentsPage eventId="e1" />);
    await screen.findByText("Nobody's collecting yet");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("PaymentsPage self-report rows (#1757)", () => {
  function twoGameSummary() {
    return summary({
      games: [
        unsettledGame({
          gameId: "g1",
          dateTime: "2026-08-01T20:00:00Z",
          rows: [{ eventPlayerId: "ep-ana", name: "Ana", amount: 6, status: "pending", isPayer: false }],
        }),
        unsettledGame({
          gameId: "g2",
          dateTime: "2026-08-08T20:00:00Z",
          rows: [{ eventPlayerId: "ep-ana", name: "Ana", amount: 8, status: "pending", isPayer: false }],
        }),
      ],
    });
  }

  it("names each row with its game date and its own amount, with unique keys", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockFetch({ [SETTLEMENT_URL]: twoGameSummary() });
    renderWithTheme(<PaymentsPage eventId="e1" />);

    const buttons = await screen.findAllByRole("button", { name: /report sent/i });
    expect(buttons).toHaveLength(2);
    const rows = buttons.map((b) => b.parentElement?.textContent ?? "");
    expect(rows[0]).toContain(formatShortDate("2026-08-01T20:00:00Z"));
    expect(rows[0]).toContain(formatMoney(toCents(6), "EUR"));
    expect(rows[1]).toContain(formatShortDate("2026-08-08T20:00:00Z"));
    expect(rows[1]).toContain(formatMoney(toCents(8), "EUR"));
    expect(rows[0]).not.toBe(rows[1]);
    expect(errorSpy.mock.calls.flat().join(" ")).not.toMatch(/same key/i);
    errorSpy.mockRestore();
  });

  it("reports the tapped row's game, not the first game holding the player", async () => {
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      const headers = new Headers({ "Content-Type": "application/json" });
      if (u === SETTLEMENT_URL) {
        return Promise.resolve({ ok: true, status: 200, headers, json: async () => twoGameSummary() });
      }
      if (u.endsWith("/payments/settlement/self-report")) {
        posts.push({ url: u, body: JSON.parse(String(init?.body ?? "{}")) });
        return Promise.resolve({ ok: true, status: 200, headers, json: async () => ({ ok: true }) });
      }
      return Promise.resolve({ ok: false, status: 404, headers, json: async () => ({ error: "not found" }) });
    }));

    renderWithTheme(<PaymentsPage eventId="e1" />);
    const buttons = await screen.findAllByRole("button", { name: /report sent/i });
    fireEvent.click(buttons[1]);

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].body).toMatchObject({ gameId: "g2", eventPlayerId: "ep-ana" });
  });
});
