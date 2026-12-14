// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, afterEach, vi } from "vitest";
import { screen, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import AdminDashboardPage from "~/components/AdminDashboardPage";

vi.mock("~/lib/auth.client", () => ({
  useSession: () => ({ data: { user: { id: "admin-1", name: "Admin", email: "admin@t.com" } }, isPending: false }),
}));

const headers = new Headers({ "Content-Type": "application/json" });
const loop = {
  balancedEvents: 3, balancedSharePct: 60, activeSeasons: 1, totalCrews: 4, seasonMembers: 18,
  invitesAccepted: 9, invitesDeclined: 1, invitesPending: 2, inviteAcceptRatePct: 90, inviteClaimRatePct: 67,
  claimedPlayers: 40, anonymousPlayers: 10, claimRatePct: 80, multiGroupUsers: 7,
  resultShares: 12, resultShareRatePct: 24,
};
const stats = {
  totalUsers: 50, totalEvents: 5, totalGamesPlayed: 50, activeEvents: 3, activeGames: 3, activeUsers: 20,
  gamesLast7d: 4, gamesLast30d: 9, avgPlayersPerEvent: 10, recurringEvents: 2, oneOffEvents: 3,
  sportDistribution: { "football-5v5": 5 }, jobFailures: [], loop,
};

function stubFetch() {
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => {
    const u = String(url);
    const body = u.includes("/api/admin/stats") ? stats
      : u.includes("/api/admin/growth") ? []
      : u.includes("/api/admin/usage") ? { summary: { dauToday: 0, wau: 0, mau: 0, platforms: { android: 0, ios: 0, web: 0 }, webDrillDown: { browsers: {}, os: {} } }, timeline: [] }
      : u.includes("/api/admin/users") ? { users: [], total: 0 }
      : {};
    return Promise.resolve({ ok: true, status: 200, headers, json: async () => body });
  }));
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("AdminDashboardPage — growth loop", () => {
  it("renders the loop panel with the funnel numbers", async () => {
    stubFetch();
    renderWithTheme(<AdminDashboardPage />);
    expect(await screen.findByText("Growth loop")).toBeInTheDocument();
    expect(screen.getByText("60%")).toBeInTheDocument();
    expect(screen.getByText("24%")).toBeInTheDocument();
    expect(screen.getByText("90% → 67%")).toBeInTheDocument();
    expect(screen.getByText("7")).toBeInTheDocument();
  });
});
