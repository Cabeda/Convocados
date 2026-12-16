import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const apiRequest = vi.fn();
vi.mock("~/lib/api/client", () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
  apiFetch: vi.fn(),
  ApiError: class ApiError extends Error {},
}));

vi.mock("~/lib/auth.client", () => ({
  authClient: { signOut: vi.fn(), changePassword: vi.fn() },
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

beforeEach(() => {
  apiRequest.mockReset();
  apiRequest.mockImplementation((operation: string) => {
    if (operation === "GET /api/users/{id}") {
      return Promise.resolve({
        user: { id: "u1", name: "Ana", image: null, createdAt: "2025-01-01T00:00:00.000Z" },
        isOwnProfile: true,
        owned: [],
        joined: [],
        stats: { totalGames: 0, ownedGames: 0, joinedGames: 0 },
        profileVisibility: "public",
      });
    }
    if (operation === "GET /api/users/{id}/stats") {
      return Promise.resolve({ summary: { totalGames: 0 }, events: [] });
    }
    return Promise.resolve({});
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("UserProfilePage lab features entry", () => {
  it("links lab features from the signed-in user's settings sections", async () => {
    render(<UserProfilePage userId="u1" />);
    await waitFor(() => {
      const link = screen.getAllByRole("link", { name: "Lab features" })
        .find((candidate) => candidate.getAttribute("href") === "/settings/labs");
      expect(link).toBeTruthy();
    });
  });
});
