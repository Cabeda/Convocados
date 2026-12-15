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

describe("PaymentsPage settling one share", () => {
  const owed = (id: string, name: string, status = "pending") => ({ eventPlayerId: id, name, amount: 6, status, isPayer: false });

  /** A server that remembers settlements, with the PUT held open until the test lets it answer. */
  function serverWithHeldPut(opts: { putStatus?: number; getFailsAfterPut?: boolean } = {}) {
    const paid = new Set<string>();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const calls: Array<{ method: string; url: string; body?: string }> = [];
    let putSeen = false;
    const view = () => {
      const rows = [owed("ep-b", "Bob"), owed("ep-c", "Cara"), owed("ep-d", "Dani", "sent")]
        .map((r) => (paid.has(r.eventPlayerId) ? { ...r, status: "paid" } : r));
      const open = rows.filter((r) => r.status !== "paid");
      return summary({
        games: open.length === 0 ? [] : [unsettledGame({
          viewerIsPayer: true, rows, debtorCount: open.length, paidCount: 3 - open.length + 1, debtorNames: open.map((r) => r.name),
        })],
      });
    };
    vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      calls.push({ method, url: u, body: init?.body as string | undefined });
      const headers = new Headers({ "Content-Type": "application/json" });
      if (u === SETTLEMENT_URL && method === "GET" && opts.getFailsAfterPut && putSeen) {
        return { ok: false, status: 500, headers, json: async () => ({ error: "down" }) };
      }
      if (u === SETTLEMENT_URL && method === "GET") {
        // A real network answer takes a moment; an instant one would hide a spinner React never gets to paint.
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { ok: true, status: 200, headers, json: async () => view() };
      }
      if (u === SETTLEMENT_URL && method === "PUT") {
        putSeen = true;
        await held;
        if (opts.putStatus && opts.putStatus >= 400) return { ok: false, status: opts.putStatus, headers, json: async () => ({ error: "nope" }) };
        paid.add(JSON.parse(String(init?.body)).eventPlayerId);
        return { ok: true, status: 200, headers, json: async () => ({ ok: true }) };
      }
      if (u === SETTLEMENT_URL && method === "DELETE") {
        paid.delete(JSON.parse(String(init?.body)).eventPlayerId);
        return { ok: true, status: 200, headers, json: async () => ({ ok: true }) };
      }
      return { ok: false, status: 404, headers, json: async () => ({ error: "not found" }) };
    }));
    return { calls, release: () => release() };
  }

  const rowOf = (name: string) => screen.getByText(name).closest("li") as HTMLElement;

  it("keeps the page and the other rows on screen, and shows the share as paid at once", async () => {
    const server = serverWithHeldPut();
    renderWithTheme(<PaymentsPage eventId="e1" />);
    await screen.findByText("Bob");

    fireEvent.click(within(rowOf("Bob")).getByRole("button", { name: /mark paid/i }));

    // The request has not answered yet: Bob is already settled on screen, nothing else moved.
    await waitFor(() => expect(screen.queryByText("Bob")).not.toBeInTheDocument());
    expect(screen.getByRole("heading", { name: /unsettled games/i })).toBeInTheDocument();
    expect(screen.getByText("Cara")).toBeInTheDocument();
    expect(screen.getByText("Dani")).toBeInTheDocument();

    server.release();
    expect(await screen.findByText("Bob marked as paid.")).toBeInTheDocument();
    expect(screen.getByText("Cara")).toBeInTheDocument();
    expect(screen.queryByText("Bob")).not.toBeInTheDocument();
  });

  it("never swaps the page for a spinner while it re-reads the summary", async () => {
    const server = serverWithHeldPut();
    renderWithTheme(<PaymentsPage eventId="e1" />);
    await screen.findByText("Bob");
    const heading = screen.getByRole("heading", { name: /unsettled games/i });

    fireEvent.click(within(rowOf("Bob")).getByRole("button", { name: /mark paid/i }));
    server.release();
    await screen.findByText("Bob marked as paid.");

    // The same heading node: the page was never unmounted and rebuilt.
    expect(screen.getByRole("heading", { name: /unsettled games/i })).toBe(heading);
    expect(server.calls.filter((c) => c.method === "GET" && c.url === SETTLEMENT_URL).length).toBeGreaterThanOrEqual(2);
  });

  it("puts the share back and says so when the server refuses", async () => {
    const server = serverWithHeldPut({ putStatus: 403 });
    renderWithTheme(<PaymentsPage eventId="e1" />);
    await screen.findByText("Bob");

    fireEvent.click(within(rowOf("Bob")).getByRole("button", { name: /mark paid/i }));
    server.release();

    expect(await screen.findByText("Bob")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /unsettled games/i })).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText("Bob marked as paid.")).not.toBeInTheDocument();
  });

  it("never leaves a refused share looking paid when the re-read fails too", async () => {
    const server = serverWithHeldPut({ putStatus: 403, getFailsAfterPut: true });
    renderWithTheme(<PaymentsPage eventId="e1" />);
    await screen.findByText("Bob");

    fireEvent.click(within(rowOf("Bob")).getByRole("button", { name: /mark paid/i }));
    await waitFor(() => expect(screen.queryByText("Bob")).not.toBeInTheDocument());
    server.release();

    // The write failed and the server cannot be asked: the screen goes back to what it knew.
    expect(await screen.findByText("Bob")).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  it("reverts just that share from the Undo on the snackbar", async () => {
    const server = serverWithHeldPut();
    renderWithTheme(<PaymentsPage eventId="e1" />);
    await screen.findByText("Cara");

    fireEvent.click(within(rowOf("Cara")).getByRole("button", { name: /mark paid/i }));
    server.release();
    await screen.findByText("Cara marked as paid.");
    fireEvent.click(screen.getByRole("button", { name: /undo/i }));

    await waitFor(() => {
      const del = server.calls.filter((c) => c.method === "DELETE");
      expect(del).toHaveLength(1);
      expect(JSON.parse(del[0].body!)).toEqual({ gameId: "g1", eventPlayerId: "ep-c" });
    });
    expect(await screen.findByText("Cara")).toBeInTheDocument();
  });

  it("shows how many shares are paid and lists the one reported as sent first to confirm", async () => {
    serverWithHeldPut();
    renderWithTheme(<PaymentsPage eventId="e1" />);
    await screen.findByText("Bob");

    expect(screen.getByText("1 of 4 paid")).toBeInTheDocument();
    const confirm = within(rowOf("Dani")).getByRole("button", { name: /mark paid/i });
    expect(confirm.className).toMatch(/contained/);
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

describe("PaymentsPage rating re-evaluation on people rows (#2316)", () => {
  const person = (overrides: Record<string, unknown>) => ({
    name: "Cara",
    isPlayer: true,
    isPayer: false,
    owedToAmount: 0,
    owedAmount: 6,
    lines: [{ gameId: "g1", dateTime: "2026-08-01T20:00:00Z", amount: 6, status: "pending", role: "debtor" }],
    ratingGamesPlayed: 0,
    canRerank: true,
    ...overrides,
  });

  function mockRerankServer(reset: { status: number; body: unknown }) {
    const calls: Array<{ method: string; url: string; body?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      calls.push({ method, url: u, body: init?.body as string | undefined });
      const headers = new Headers({ "Content-Type": "application/json" });
      const reply = (status: number, body: unknown) => Promise.resolve({ ok: status < 400, status, headers, json: async () => body });
      if (u === SETTLEMENT_URL) {
        return reply(200, summary({
          viewerRole: "owner",
          games: [],
          people: [
            person({ name: "Ana", isPayer: true, owedToAmount: 12, owedAmount: 0, ratingGamesPlayed: 1 }),
            person({ name: "Bruno", ratingGamesPlayed: 9, canRerank: false }),
            person({ name: "Cara", ratingGamesPlayed: 0 }),
            person({ name: "Venue", isPlayer: false, isPayer: true, owedToAmount: 12, owedAmount: 0, ratingGamesPlayed: null, canRerank: false }),
          ],
        }));
      }
      if (u.includes("/know-player/reset")) return reply(reset.status, reset.body);
      if (u.includes("/know-player")) return reply(200, { done: true });
      return reply(404, { error: "not found" });
    }));
    return calls;
  }

  it("offers the trigger only where the server gated it in, posts nothing until confirm, then resets", async () => {
    const calls = mockRerankServer({ status: 200, body: { ok: true } });
    renderWithTheme(<PaymentsPage eventId="e1" />);

    // Ana (payer, 1 rating game) and Cara (debtor, 0 rating games) are offered;
    // Bruno (veteran) and Venue (external payer) are not.
    await screen.findByRole("button", { name: /rank Ana again/i });
    expect(screen.getByRole("button", { name: /rank Cara again/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /rank Bruno again/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /rank Venue again/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /rank Cara again/i }));
    expect(await screen.findByText(/Clear Cara's ranking reads/)).toBeInTheDocument();
    expect(calls.filter((c) => c.url.includes("/know-player/reset"))).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Reset ranking reads" }));
    await waitFor(() => {
      const posts = calls.filter((c) => c.method === "POST" && c.url.includes("/know-player/reset"));
      expect(posts).toHaveLength(1);
      expect(JSON.parse(posts[0].body!)).toEqual({ candidateName: "Cara" });
    });
    // The deck has nothing to ask for Cara, so the landed reset is announced.
    expect(await screen.findByText(/Re-rank requested for Cara/)).toBeInTheDocument();
  });

  it("shows the localized too-many-games refusal and keeps the confirm open", async () => {
    mockRerankServer({
      status: 400,
      body: { error: "This player already has games — edit their initial rating instead of re-ranking by opinion." },
    });
    renderWithTheme(<PaymentsPage eventId="e1" />);

    fireEvent.click(await screen.findByRole("button", { name: /rank Ana again/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Request re-rank" }));

    expect(await screen.findByText(/Too many games played to re-rank/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Request re-rank" })).toBeInTheDocument();
  });

  it("shows the server's own reason for any other refusal", async () => {
    mockRerankServer({ status: 400, body: { error: "That player is not in this game." } });
    renderWithTheme(<PaymentsPage eventId="e1" />);

    fireEvent.click(await screen.findByRole("button", { name: /rank Cara again/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Reset ranking reads" }));

    expect(await screen.findByText("That player is not in this game.")).toBeInTheDocument();
    expect(screen.queryByText(/Too many games played to re-rank/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset ranking reads" })).toBeInTheDocument();
  });
});
