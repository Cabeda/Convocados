import { describe, it, expect, afterEach, vi } from "vitest";
import { screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import AttendanceStatsPage from "~/components/AttendanceStatsPage";

const ATTENDANCE_URL = "/api/events/e1/attendance";

function player(overrides: Record<string, unknown>) {
  return {
    name: "Rookie",
    gamesPlayed: 12,
    totalGames: 20,
    attendanceRate: 0.6,
    currentStreak: 2,
    lastPlayed: "2026-08-01T20:00:00Z",
    ratingGamesPlayed: 1,
    canRerank: true,
    ...overrides,
  };
}

function mockServer(opts: { managerView?: boolean; attendanceStatus?: number } = {}) {
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    calls.push({ method, url: u, body: init?.body as string | undefined });
    const headers = new Headers({ "Content-Type": "application/json" });
    const reply = (status: number, body: unknown) =>
      Promise.resolve({ ok: status < 400, status, headers, json: async () => body });
    if (u === ATTENDANCE_URL) {
      if (opts.attendanceStatus && opts.attendanceStatus >= 400) return reply(opts.attendanceStatus, { error: "down" });
      const manager = opts.managerView ?? true;
      return reply(200, {
        totalGames: 20,
        players: [
          // Attendance count is 12, rating games 1: the trigger follows the rating count.
          player({ name: "Rookie", ratingGamesPlayed: manager ? 1 : null, canRerank: manager }),
          player({ name: "Veteran", ratingGamesPlayed: manager ? 9 : null, canRerank: false }),
          player({ name: "Newbie", gamesPlayed: 0, lastPlayed: null, ratingGamesPlayed: manager ? 0 : null, canRerank: manager }),
        ],
      });
    }
    if (u.includes("/know-player/reset")) return reply(200, { ok: true });
    if (u.includes("/know-player")) return reply(200, { done: true });
    return reply(404, { error: "not found" });
  }));
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AttendanceStatsPage rating re-evaluation (#2316)", () => {
  it("offers the trigger by rating games (not attendance), posts nothing until confirm, then resets", async () => {
    const calls = mockServer();
    renderWithTheme(<AttendanceStatsPage eventId="e1" />);

    expect(await screen.findByRole("button", { name: /rank Rookie again/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /rank Newbie again/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /rank Veteran again/i })).not.toBeInTheDocument();

    // Cancel path: the confirm closes and nothing was posted.
    fireEvent.click(screen.getByRole("button", { name: /rank Rookie again/i }));
    expect(await screen.findByText(/Ask players who played with Rookie to re-rank/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText(/Ask players who played with Rookie/)).not.toBeInTheDocument());
    expect(calls.filter((c) => c.url.includes("/know-player/reset"))).toHaveLength(0);

    // Confirm path: one reset POST for Rookie, then the landed notice (deck unavailable).
    fireEvent.click(screen.getByRole("button", { name: /rank Rookie again/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Request re-rank" }));
    await waitFor(() => {
      const posts = calls.filter((c) => c.method === "POST" && c.url.includes("/know-player/reset"));
      expect(posts).toHaveLength(1);
      expect(JSON.parse(posts[0].body!)).toEqual({ candidateName: "Rookie" });
    });
    expect(await screen.findByText(/Re-rank requested for Rookie/)).toBeInTheDocument();
  });

  it("offers nothing when the payload carries no manager gate (non-manager viewer)", async () => {
    mockServer({ managerView: false });
    renderWithTheme(<AttendanceStatsPage eventId="e1" />);

    expect(await screen.findByText("Rookie")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /rank .* again/i })).not.toBeInTheDocument();
  });

  it("shows the load error and no trigger when attendance fails to load", async () => {
    mockServer({ attendanceStatus: 500 });
    renderWithTheme(<AttendanceStatsPage eventId="e1" />);

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /rank .* again/i })).not.toBeInTheDocument();
  });
});
