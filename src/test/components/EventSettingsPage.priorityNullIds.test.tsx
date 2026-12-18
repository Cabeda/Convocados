// The priority GET withholds account ids (`userId: null`) for every player
// except the caller herself on a non-privileged (ownerless) event. The settings
// page must not join, key, or address Remove by that null: Bob's row used to
// match the first null eligible row (Dave) and show Dave's attendance rate, and
// Remove fired DELETE …/priority/null.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";

// Stable session: the caller is Alice, an eligible enrolled player.
const mockSession = {
  data: { user: { id: "alice-id", name: "Alice" } },
  isPending: false,
  refetch: vi.fn(),
};
vi.mock("~/lib/auth.client", () => ({
  useSession: () => mockSession,
  signOut: vi.fn(),
}));

import EventSettingsPage from "~/components/EventSettingsPage";

const baseEvent = {
  title: "Monday Football",
  ownerId: null as string | null,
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
  isRecurring: true,
  durationMinutes: 90,
  archivedAt: null,
  isAdmin: false,
};

// As Alice (ownerless, non-privileged): her own id is present, Dave's and
// Bob's are null. Dave is eligible (90%), Bob is ineligible, Alice is 80%.
// Dave precedes Alice in `eligible`, so a null===null join shows Dave's rate
// on every null-id row.
const priorityPayload = {
  settings: {
    priorityEnabled: true,
    priorityThreshold: 2,
    priorityWindow: 4,
    priorityMaxPercent: 70,
    priorityDeadlineHours: 48,
    priorityMinGames: 2,
  },
  enrollments: [
    { userId: null, name: "Dave", source: "auto", optedIn: true, declineStreak: 0, noShowStreak: 0 },
    { userId: null, name: "Bob", source: "auto", optedIn: true, declineStreak: 0, noShowStreak: 0 },
    { userId: "alice-id", name: "Alice", source: "auto", optedIn: true, declineStreak: 0, noShowStreak: 0 },
  ],
  eligible: [
    { userId: null, name: "Dave", attendanceRate: 0.9, gamesInWindow: 4, currentStreak: 4 },
    { userId: "alice-id", name: "Alice", attendanceRate: 0.8, gamesInWindow: 3, currentStreak: 3 },
  ],
  ineligible: [{ userId: null, name: "Bob", reason: "attended 1/4 in window (need 2)" }],
  maxSlots: 2,
};

type FetchCall = { url: string; method: string };

function routeFetch(calls: FetchCall[]) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const href = String(url);
    const method = init?.method ?? "GET";
    calls.push({ url: href, method });
    if (href.includes("/priority/") && method === "DELETE") return Response.json({ ok: true });
    if (href.includes("/priority")) return Response.json(priorityPayload);
    if (href.endsWith("/api/events/evt-1")) return Response.json(baseEvent);
    if (href.includes("/access/invites")) return Response.json([]);
    if (href.includes("/access/bans")) return Response.json([]);
    if (href.includes("/admins")) return Response.json([]);
    if (href.includes("/access")) return Response.json({ hasPassword: false });
    return Response.json([]);
  });
}

async function renderSettings(calls: FetchCall[]) {
  vi.stubGlobal("fetch", routeFetch(calls));
  renderWithTheme(<EventSettingsPage eventId="evt-1" />);
  await screen.findByText("Bob");
}

/** The enrollment table row for a player (first match is the table, not the preview). */
function enrollmentRow(name: string): HTMLElement {
  const el = screen.getAllByText(name)[0];
  const row = el.closest("tr");
  if (!row) throw new Error(`no table row for ${name}`);
  return row as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("EventSettingsPage — priority rows when other players' userIds are withheld", () => {
  it("shows each player only their own attendance rate (Bob shows none)", async () => {
    await renderSettings([]);

    // Dave joined by name (his id is withheld) shows his own 90%.
    expect(enrollmentRow("Dave").textContent).toContain("90%");
    // Bob is ineligible: no rate, and never Dave's 90% via a null===null join.
    expect(enrollmentRow("Bob").textContent).not.toContain("90%");
    expect(enrollmentRow("Bob").textContent).toContain("—");
    // The caller joined by her own id shows her own 80%.
    expect(enrollmentRow("Alice").textContent).toContain("80%");
  });

  it("never fires Remove with a null id, but the caller's own row still removes", async () => {
    const calls: FetchCall[] = [];
    await renderSettings(calls);

    // Bob's id is withheld, so there is no enabled Remove control on his row.
    const bobButtons = within(enrollmentRow("Bob")).queryAllByRole("button");
    expect(bobButtons.filter((b) => !(b as HTMLButtonElement).disabled)).toHaveLength(0);

    // Alice's own row keeps an enabled Remove that addresses her real id.
    const aliceButton = within(enrollmentRow("Alice")).getByRole("button");
    expect(aliceButton).not.toBeDisabled();
    fireEvent.click(aliceButton);

    await waitFor(() =>
      expect(calls.some((c) => c.method === "DELETE" && c.url.includes("/priority/alice-id"))).toBe(true),
    );
    expect(calls.some((c) => c.url.includes("/priority/null"))).toBe(false);
  });
});
