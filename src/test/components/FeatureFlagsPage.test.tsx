// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import FeatureFlagsPage from "~/components/FeatureFlagsPage";

const mockSession = { data: { user: { id: "admin-1", name: "Admin", email: "admin@test.com" } }, isPending: false };
vi.mock("~/lib/auth.client", () => ({
  useSession: () => mockSession,
  signOut: vi.fn(),
}));

const headers = new Headers({ "Content-Type": "application/json" });
const initialFlag = { name: "playerHome", enabled: false, updatedAt: null, updatedBy: null };

function jsonResponse(body: unknown, ok = true, status = 200) {
  return Promise.resolve({
    ok,
    status,
    headers,
    json: async () => body,
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FeatureFlagsPage", () => {
  it("loads the flag and saves a toggle through the admin API", async () => {
    const fetchMock = vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/api/admin/check")) return jsonResponse({ isAdmin: true });
      if (u.includes("/api/admin/feature-flags") && init?.method === "PUT") {
        return jsonResponse({ flag: { ...initialFlag, enabled: true, updatedBy: "admin-1" } });
      }
      if (u.includes("/api/admin/feature-flags")) return jsonResponse({ flags: [initialFlag] });
      return jsonResponse({});
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithTheme(<FeatureFlagsPage />);
    const toggle = await screen.findByRole("switch", { name: "Player-first Home" });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    const putCall = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(putCall?.[0]).toBe("/api/admin/feature-flags");
    expect(JSON.parse(String(putCall?.[1]?.body))).toEqual({ name: "playerHome", enabled: true });
  });

  it("shows a load error instead of spinning forever when loading fails", async () => {
    const fetchMock = vi.fn((url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/api/admin/check")) return jsonResponse({ isAdmin: true });
      if (u.includes("/api/admin/feature-flags")) return jsonResponse({ error: "nope" }, false, 500);
      return jsonResponse({});
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithTheme(<FeatureFlagsPage />);
    expect(await screen.findByText("Could not load feature flags.")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("rolls back the toggle and shows an error when saving fails", async () => {
    const fetchMock = vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/api/admin/check")) return jsonResponse({ isAdmin: true });
      if (u.includes("/api/admin/feature-flags") && init?.method === "PUT") {
        return jsonResponse({ error: "nope" }, false, 500);
      }
      if (u.includes("/api/admin/feature-flags")) return jsonResponse({ flags: [initialFlag] });
      return jsonResponse({});
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithTheme(<FeatureFlagsPage />);
    const toggle = await screen.findByRole("switch", { name: "Player-first Home" });
    fireEvent.click(toggle);
    expect(await screen.findByText("Could not update the feature flag.")).toBeInTheDocument();
    expect(toggle).not.toBeChecked();
  });
});
