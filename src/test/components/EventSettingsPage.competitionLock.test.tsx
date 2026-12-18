// A Season being active/review locks every competition setting on the server
// (ADR 0031 §12, `PUT /api/events/:id/competition` → 409). The web switch used to
// show a generic "Could not save priority settings." and keep the optimistic
// value, so the failure read as a priority-settings bug and the toggle stayed on.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";

const mockSession = {
  data: { user: { id: "u-1", name: "Sam" } },
  isPending: false,
  refetch: vi.fn(),
};
vi.mock("~/lib/auth.client", () => ({
  useSession: () => mockSession,
  signOut: vi.fn(),
}));

import EventSettingsPage from "~/components/EventSettingsPage";

const LOCK_MESSAGE = "Competitive settings are locked while a Season is active.";

const event = {
  title: "Monday Football",
  ownerId: "u-1",
  isPublic: false,
  balanced: true,
  eloEnabled: true,
  rankEnabled: true,
  hideEloInTeams: false,
  showCompetitiveData: true,
  allowManualRating: true,
  splitCostsEnabled: true,
  mvpEnabled: true,
  mvpEloEnabled: false,
  sport: "football-5v5",
  isRecurring: false,
  durationMinutes: 90,
  archivedAt: null,
  isAdmin: false,
};

/** Mount fetches plus the Season-locked competition PUT. */
function routeFetch() {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const path = String(url);
    if (path.includes("/competition") && init?.method === "PUT") {
      return Response.json({ error: LOCK_MESSAGE }, { status: 409 });
    }
    if (path.includes("/priority")) return Response.json({ settings: null, enrollments: [], eligible: [], ineligible: [], maxSlots: 0 });
    if (path.includes("/access/invites")) return Response.json([]);
    if (path.includes("/access/bans")) return Response.json([]);
    if (path.includes("/admins")) return Response.json([]);
    if (path.includes("/access")) return Response.json({ hasPassword: false });
    return Response.json(event);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("EventSettingsPage — the Season lock on competition settings", () => {
  it("shows the server's lock reason and reverts the switch instead of a priority error", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", routeFetch());
    renderWithTheme(<EventSettingsPage eventId="evt-1" />);

    await screen.findByText(event.title);
    const competitive = screen.getByRole("switch", { name: /Competitive rankings/i });
    expect(competitive).toBeChecked();

    await user.click(competitive);

    await waitFor(() => expect(screen.getByText(LOCK_MESSAGE)).toBeInTheDocument());
    expect(screen.queryByText("Could not save priority settings.")).not.toBeInTheDocument();
    expect(competitive).toBeChecked();
  });

  it("offers no rank decay or inactive-player rank behaviour (old Season rank system)", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", routeFetch());
    renderWithTheme(<EventSettingsPage eventId="evt-1" />);

    await screen.findByText(event.title);
    await user.click(screen.getByText("Advanced"));

    expect(screen.queryByRole("switch", { name: /Decay Rank/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/inactive or withdrawn/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(Freeze|Reset)$/ })).not.toBeInTheDocument();
  });
});
