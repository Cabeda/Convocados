import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";

const apiRequest = vi.fn();
const changePassword = vi.fn().mockResolvedValue({ error: null });
vi.mock("~/lib/api/client", () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
  apiFetch: vi.fn(),
  ApiError: class ApiError extends Error {},
}));

vi.mock("~/lib/auth.client", () => ({
  authClient: { signOut: vi.fn(), changePassword: (...args: unknown[]) => changePassword(...args) },
  useSession: () => ({ data: null, isPending: false, refetch: vi.fn() }),
  signOut: vi.fn(),
}));

vi.mock("~/components/NotificationSettingsSection", () => ({
  NotificationSettingsSection: () => null,
}));
vi.mock("~/components/LinkedCredentialsSection", () => ({
  LinkedCredentialsSection: () => null,
}));

import UserProfilePage from "~/components/UserProfilePage";

const stats = {
  summary: {
    totalGames: 0,
    totalWins: 0,
    totalDraws: 0,
    totalLosses: 0,
    winRate: 0,
    avgRating: 1000,
    bestRating: 1000,
    eventsPlayed: 0,
    totalMvpAwards: 0,
    totalGoals: 0,
    totalAssists: 0,
  },
  events: [],
};

beforeEach(() => {
  apiRequest.mockReset();
  changePassword.mockClear();
  apiRequest.mockImplementation((operation: string) => {
    if (operation === "GET /api/users/{id}") {
      return Promise.resolve({
        user: { id: "u1", name: "Ana", image: null, createdAt: "2025-01-01T00:00:00.000Z" },
        isOwnProfile: true,
        hasPassword: true,
        owned: [],
        joined: [],
        stats: { totalGames: 0, ownedGames: 0, joinedGames: 0 },
        profileVisibility: "public",
      });
    }
    if (operation === "GET /api/users/{id}/stats") return Promise.resolve(stats);
    return Promise.resolve({});
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Reviewer finding (a) on PR #2313: with 30-day sliding sessions, changing the
// password must revoke the user's other sessions, or a copied session cookie
// outlives the remedy. Our call site must pass revokeOtherSessions: true.
describe("UserProfilePage password change", () => {
  it("revokes other sessions on password change", async () => {
    const user = userEvent.setup();
    render(<UserProfilePage userId="u1" />);

    const current = await screen.findByLabelText("Current password");
    await user.type(current, "old-password-1");
    await user.type(screen.getByLabelText("New password"), "new-password-2");
    await user.type(screen.getByLabelText("Confirm new password"), "new-password-2");

    await user.click(screen.getByRole("button", { name: "Update password" }));

    await waitFor(() =>
      expect(changePassword).toHaveBeenCalledWith(
        expect.objectContaining({ revokeOtherSessions: true }),
      ),
    );
  });
});
