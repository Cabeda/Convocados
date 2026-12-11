import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";

const apiRequest = vi.fn();
const changePassword = vi.fn().mockResolvedValue({ error: null });
const revokeOtherSessions = vi.fn().mockResolvedValue({ error: null });
let profileHasPassword = true;
vi.mock("~/lib/api/client", () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
  apiFetch: vi.fn(),
  ApiError: class ApiError extends Error {},
}));

vi.mock("~/lib/auth.client", () => ({
  authClient: {
    signOut: vi.fn(),
    changePassword: (...args: unknown[]) => changePassword(...args),
    revokeOtherSessions: (...args: unknown[]) => revokeOtherSessions(...args),
  },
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
  profileHasPassword = true;
  apiRequest.mockReset();
  changePassword.mockClear();
  revokeOtherSessions.mockClear();
  apiRequest.mockImplementation((operation: string) => {
    if (operation === "GET /api/users/{id}") {
      return Promise.resolve({
        user: { id: "u1", name: "Ana", image: null, createdAt: "2025-01-01T00:00:00.000Z" },
        isOwnProfile: true,
        hasPassword: profileHasPassword,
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
    // Reviewer finding 2 (ux): the sign-out-other-devices side effect must be
    // disclosed where the action lives, not only in a transient snackbar.
    expect(screen.getByText("Changing your password also signs out other browsers.")).toBeInTheDocument();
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

  // Reviewer finding 1 (security): passwordless accounts have no password to
  // change, so the sign-out-other-devices control must reach them too.
  it("offers sign-out-other-devices to a passwordless account", async () => {
    profileHasPassword = false;
    const user = userEvent.setup();
    render(<UserProfilePage userId="u1" />);

    const button = await screen.findByRole("button", { name: "Sign out of other browsers" });
    await user.click(button);

    await waitFor(() => expect(revokeOtherSessions).toHaveBeenCalled());
  });
});
