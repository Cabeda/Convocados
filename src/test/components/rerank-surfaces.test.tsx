import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import PaymentsPage from "~/components/PaymentsPage";
import AttendanceStatsPage from "~/components/AttendanceStatsPage";

const RESET = "/api/events/e1/know-player/reset";
const NEXT = "/api/events/e1/know-player";
const SETTLEMENT = "/api/events/e1/payments/settlement";
const ATTENDANCE = "/api/events/e1/attendance";

interface Sent { url: string; method?: string; body?: string }

/** fetch stub keyed by path (query ignored); every call is recorded for assertions. */
function mockFetch(routes: Record<string, unknown>, sent: Sent[] = []) {
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
    const full = String(url);
    const u = full.split("?")[0];
    sent.push({ url: full, method: init?.method, body: typeof init?.body === "string" ? init.body : undefined });
    const route = routes[u];
    const value = route !== undefined ? route : (
      u === NEXT ? { done: true } :
      u === RESET ? { ok: true } :
      { ok: true }
    );
    const shaped = value as { status?: number; body?: unknown };
    const status = shaped?.status ?? 200;
    const body = shaped && typeof shaped === "object" && "body" in shaped ? shaped.body : value;
    const headers = new Headers({ "Content-Type": "application/json" });
    return Promise.resolve({ ok: status < 400, status, headers, json: async () => body });
  }));
}

function person(name: string, overrides: Record<string, unknown> = {}) {
  return {
    name, isPlayer: true, isPayer: false, owedToAmount: 0, owedAmount: 5, lines: [],
    ratingGamesPlayed: 1, canRerank: true, ...overrides,
  };
}

function settlement(people: ReturnType<typeof person>[]) {
  return {
    games: [], people, currentGameId: null, viewerRole: "owner", viewerEventPlayerId: "ep-me",
    activePlayerCount: 2, maxPlayers: 10, currency: "EUR",
    totals: { unsettledGames: 0, totalOwed: 0, totalOwedTo: 0 },
  };
}

function attendanceRow(name: string, overrides: Record<string, unknown> = {}) {
  return {
    name, gamesPlayed: 1, totalGames: 4, attendanceRate: 0.25, currentStreak: 0,
    lastPlayed: "2026-01-01T00:00:00Z", ratingGamesPlayed: 1, canRerank: true, ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Payments people re-rank trigger", () => {
  beforeEach(() => { mockFetch({ [SETTLEMENT]: settlement([person("Rookie")]) }); });

  it("renders the trigger only where the server's canRerank says so", async () => {
    mockFetch({
      [SETTLEMENT]: settlement([
        person("Rookie"),
        person("Veteran", { canRerank: false, ratingGamesPlayed: 9 }),
        person("Me", { canRerank: false }),
      ]),
    });
    renderWithTheme(<PaymentsPage eventId="e1" />);
    expect(await screen.findByRole("button", { name: "Rank Rookie again" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rank Veteran again" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rank Me again" })).not.toBeInTheDocument();
  });

  it("cancel posts nothing", async () => {
    const sent: Sent[] = [];
    mockFetch({ [SETTLEMENT]: settlement([person("Rookie")]) }, sent);
    renderWithTheme(<PaymentsPage eventId="e1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Rank Rookie again" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(sent.filter((s) => s.url === RESET)).toHaveLength(0);
  });

  it("confirm posts the reset then opens the candidate deck", async () => {
    const sent: Sent[] = [];
    mockFetch({ [SETTLEMENT]: settlement([person("Rookie")]) }, sent);
    renderWithTheme(<PaymentsPage eventId="e1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Rank Rookie again" }));
    fireEvent.click(screen.getByRole("button", { name: "Request re-rank" }));
    await waitFor(() => expect(sent.some((s) => s.url === RESET && s.method === "POST" && s.body === JSON.stringify({ candidateName: "Rookie" }))).toBe(true));
    expect(await screen.findByRole("dialog", { name: "Rank new players" })).toBeInTheDocument();
  });

  it("shows the localized refusal for a 400 and leaves the confirm open", async () => {
    mockFetch({
      [SETTLEMENT]: settlement([person("Rookie")]),
      [RESET]: { status: 400, body: { error: "This player already has games — edit their initial rating instead of re-ranking by opinion." } },
    });
    renderWithTheme(<PaymentsPage eventId="e1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Rank Rookie again" }));
    fireEvent.click(screen.getByRole("button", { name: "Request re-rank" }));
    expect(await screen.findByText("Too many games played to re-rank — edit their initial rating instead.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Request re-rank" })).toBeInTheDocument();
  });

  it("shows a non-400 refusal verbatim", async () => {
    mockFetch({
      [SETTLEMENT]: settlement([person("Rookie")]),
      [RESET]: { status: 403, body: { error: "Only the event owner or admin can reset a ranking." } },
    });
    renderWithTheme(<PaymentsPage eventId="e1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Rank Rookie again" }));
    fireEvent.click(screen.getByRole("button", { name: "Request re-rank" }));
    expect(await screen.findByText("Only the event owner or admin can reset a ranking.")).toBeInTheDocument();
  });
});

describe("Attendance re-rank trigger", () => {
  it("renders only for canRerank rows and gates on the PlayerRating count, not attendance", async () => {
    mockFetch({
      [ATTENDANCE]: {
        totalGames: 4,
        players: [
          attendanceRow("Rookie"),
          attendanceRow("Veteran", { canRerank: false, ratingGamesPlayed: 12 }),
        ],
      },
    });
    renderWithTheme(<AttendanceStatsPage eventId="e1" />);
    expect(await screen.findByRole("button", { name: "Rank Rookie again" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rank Veteran again" })).not.toBeInTheDocument();
  });

  it("confirm posts the candidate and reports a deck that has nothing to ask", async () => {
    const sent: Sent[] = [];
    mockFetch({
      [ATTENDANCE]: { totalGames: 4, players: [attendanceRow("Rookie", { gamesPlayed: 0, ratingGamesPlayed: 0 })] },
    }, sent);
    renderWithTheme(<AttendanceStatsPage eventId="e1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Rank Rookie again" }));
    // 0 games → reset copy, not the re-rank copy.
    fireEvent.click(screen.getByRole("button", { name: "Reset ranking reads" }));
    await waitFor(() => expect(sent.some((s) => s.url === RESET && s.method === "POST" && s.body === JSON.stringify({ candidateName: "Rookie" }))).toBe(true));
    expect(await screen.findByText("Re-rank requested for Rookie. Co-players will be asked to vote.")).toBeInTheDocument();
  });
});
