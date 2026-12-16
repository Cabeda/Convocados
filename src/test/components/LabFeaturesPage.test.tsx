// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import LabFeaturesPage from "~/components/LabFeaturesPage";

const mockSession = { data: { user: { id: "u-lab", name: "Lab User", email: "lab@test.com" } }, isPending: false };
vi.mock("~/lib/auth.client", () => ({
  useSession: () => mockSession,
  signOut: vi.fn(),
}));

const headers = new Headers({ "Content-Type": "application/json" });
const initialFlag = { name: "playerHome", enabled: false, userEnabled: false, globalEnabled: false };

function jsonResponse(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, headers, json: async () => body });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("LabFeaturesPage", () => {
  it("loads the user's lab flags and saves a toggle", async () => {
    const fetchMock = vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/api/admin/check")) return jsonResponse({ isAdmin: false });
      if (u.includes("/api/me/lab-features") && init?.method === "PUT") {
        return jsonResponse({ flag: { ...initialFlag, enabled: true, userEnabled: true } });
      }
      if (u.includes("/api/me/lab-features")) return jsonResponse({ flags: [initialFlag] });
      return jsonResponse({});
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithTheme(<LabFeaturesPage />);
    const toggle = await screen.findByRole("switch", { name: "Player-first Home" });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    const putCall = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(putCall?.[0]).toBe("/api/me/lab-features");
    expect(JSON.parse(String(putCall?.[1]?.body))).toEqual({ name: "playerHome", enabled: true });
  });

  it("shows a flag enabled for everyone as locked on", async () => {
    vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/api/admin/check")) return jsonResponse({ isAdmin: false });
      if (u.includes("/api/me/lab-features")) {
        return jsonResponse({ flags: [{ ...initialFlag, enabled: true, globalEnabled: true }] });
      }
      return jsonResponse({});
    }));

    renderWithTheme(<LabFeaturesPage />);
    const toggle = await screen.findByRole("switch", { name: "Player-first Home" });
    expect(toggle).toBeChecked();
    expect(toggle).toBeDisabled();
    expect(screen.getByText("Enabled for everyone")).toBeInTheDocument();
  });

  it("rolls back a failed save and shows an error", async () => {
    vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/api/admin/check")) return jsonResponse({ isAdmin: false });
      if (u.includes("/api/me/lab-features") && init?.method === "PUT") {
        return jsonResponse({ error: "nope" }, false, 500);
      }
      if (u.includes("/api/me/lab-features")) return jsonResponse({ flags: [initialFlag] });
      return jsonResponse({});
    }));

    renderWithTheme(<LabFeaturesPage />);
    const toggle = await screen.findByRole("switch", { name: "Player-first Home" });
    fireEvent.click(toggle);
    expect(await screen.findByText("Could not update the lab feature.")).toBeInTheDocument();
    expect(toggle).not.toBeChecked();
  });
});
