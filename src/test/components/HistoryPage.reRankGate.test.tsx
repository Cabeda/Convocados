/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import HistoryPage from "~/components/HistoryPage";

(globalThis as any).__APP_VERSION__ = "0.0.0-test";

const mockUseSession = vi.fn();
vi.mock("~/lib/auth.client", () => ({
  useSession: () => mockUseSession(),
  signOut: vi.fn(),
}));

// Review round 4: the page used to set `ratingsUnavailable` inside the rejected
// promise, and the enclosing Promise.all().then() reset it to false — so a failed
// /ratings load left an empty list read as "0 games" for every row and the
// destructive reset copy appeared for veterans. This asserts the page-level path.

const veteranTeam = JSON.stringify([
  { team: "Ninjas", players: [{ name: "Veteran", order: 0 }] },
  { team: "Gunas", players: [{ name: "One Game", order: 0 }] },
]);

const eventPayload = {
  id: "evt-1",
  title: "Monday Football",
  location: "Campo do Maia",
  dateTime: new Date(Date.UTC(2026, 6, 13, 19, 0)).toISOString(),
  timezone: "UTC",
  maxPlayers: 10,
  ownerId: "u-owner",
  isAdmin: false,
  isPublic: false,
  eloEnabled: true,
  players: [],
};

const entry = {
  id: "h-1",
  eventId: "evt-1",
  dateTime: new Date(Date.UTC(2026, 6, 13, 19, 0)).toISOString(),
  status: "played",
  scoreOne: 11,
  scoreTwo: 5,
  teamOneName: "Ninjas",
  teamTwoName: "Gunas",
  teamsSnapshot: veteranTeam,
  paymentsSnapshot: null,
  source: "live",
  eloProcessed: true,
  isFriendly: false,
};

/** Fails every /ratings request, answers everything else. */
function pageFetch() {
  return vi.fn(async (url: string) => {
    const u = String(url);
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (u.includes("/ratings")) return new Response("boom", { status: 500 });
    if (u.includes("/known-players")) return json({ players: [] });
    if (u.includes("/history")) return json({ data: [entry], nextCursor: null, hasMore: false });
    if (u.includes("/cost")) return json(null);
    if (u.includes("/api/events/evt-1")) return json(eventPayload);
    return json({});
  });
}

beforeEach(() => {
  mockUseSession.mockReturnValue({ data: { user: { id: "u-owner", name: "Owner" } }, isPending: false });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("HistoryPage — ratings load failure", () => {
  it("renders no re-rank control while the ratings request is still in flight", async () => {
    // The page paints the cards before /ratings settles (loading=false at :393,
    // the fetch at :398). A pending list is unknown, not "0 games".
    globalThis.fetch = vi.fn(async (url: string) => {
      const u = String(url);
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      if (u.includes("/ratings")) return new Promise<Response>(() => {}); // never settles
      if (u.includes("/known-players")) return json({ players: [] });
      if (u.includes("/history")) return json({ data: [entry], nextCursor: null, hasMore: false });
      if (u.includes("/cost")) return json(null);
      if (u.includes("/api/events/evt-1")) return json(eventPayload);
      return json({});
    }) as unknown as typeof fetch;

    renderWithTheme(<HistoryPage eventId="evt-1" />);

    expect(await screen.findByText("Veteran")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /rank Veteran again/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /rank One Game again/i })).not.toBeInTheDocument();
  });

  it("renders no re-rank control when the ratings fetch fails", async () => {
    globalThis.fetch = pageFetch() as unknown as typeof fetch;
    renderWithTheme(<HistoryPage eventId="evt-1" />);

    // The card is up (history loaded), so the page settled.
    expect(await screen.findByText("Veteran")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /rank Veteran again/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /rank One Game again/i })).not.toBeInTheDocument();
  });

  it("still offers the control when the ratings fetch succeeds", async () => {
    globalThis.fetch = vi.fn(async (url: string) => {
      const u = String(url);
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      if (u.includes("/ratings")) {
        return json({ data: [{ name: "One Game", rating: 1000, gamesPlayed: 1 }], nextCursor: null, hasMore: false });
      }
      if (u.includes("/known-players")) return json({ players: [] });
      if (u.includes("/history")) return json({ data: [entry], nextCursor: null, hasMore: false });
      if (u.includes("/cost")) return json(null);
      if (u.includes("/api/events/evt-1")) return json(eventPayload);
      return json({});
    }) as unknown as typeof fetch;
    renderWithTheme(<HistoryPage eventId="evt-1" />);

    expect(await screen.findByText("Veteran")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /rank One Game again/i })).toBeInTheDocument();
  });
});

// Issue #2352: refreshRatings (HistoryPage's settle/unsettle re-read) had no
// regression test. If it silently stopped firing, the gate would fall back to
// mount-time counts and the copy/remedy mismatch would return. Settling the
// score (autosave PATCH with a changed outcome) must re-read /ratings, and
// the gate must follow the fresh count.
describe("HistoryPage — refreshRatings on settle", () => {
  it("re-reads ratings after a settled score change and the gate follows the fresh count", async () => {
    let ratingsCalls = 0;
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      if (method === "PATCH" && u.includes("/history/h-1")) return json({ ...entry, scoreOne: entry.scoreOne! + 1 });
      if (u.includes("/ratings")) {
        ratingsCalls++;
        return json({
          data: [{ name: "Veteran", rating: 1000, gamesPlayed: ratingsCalls === 1 ? 1 : 10 }],
          nextCursor: null,
          hasMore: false,
        });
      }
      if (u.includes("/known-players")) return json({ players: [] });
      if (u.includes("/history")) return json({ data: [entry], nextCursor: null, hasMore: false });
      if (u.includes("/cost")) return json(null);
      if (u.includes("/api/events/evt-1")) return json(eventPayload);
      return json({});
    }) as unknown as typeof fetch;

    renderWithTheme(<HistoryPage eventId="evt-1" />);
    // Mount-time count: 1 game, so the control is offered.
    expect(await screen.findByRole("button", { name: /rank Veteran again/i })).toBeInTheDocument();
    expect(ratingsCalls).toBe(1);

    // Settle a new score: the card autosaves by PATCH, the page must refresh.
    await userEvent.setup().click(screen.getAllByTestId("score-plus")[0]);

    await waitFor(() => {
      expect(ratingsCalls).toBeGreaterThanOrEqual(2);
      expect(screen.queryByRole("button", { name: /rank Veteran again/i })).not.toBeInTheDocument();
    }, { timeout: 4000 });
  });
});
