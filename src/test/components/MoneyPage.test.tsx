import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const mockSession = { data: { user: { id: "u-money", name: "Me" } }, isPending: false };
vi.mock("~/lib/auth.client", () => ({
  useSession: () => mockSession,
  signOut: vi.fn(),
}));

import MoneyPage from "~/components/MoneyPage";

const headers = new Headers({ "Content-Type": "application/json" });
const charges = [
  {
    id: "owe:1", kind: "owe", name: "Maria", amount: 5, currency: "EUR",
    eventId: "evt-1", eventTitle: "Tuesday Football", eventTimezone: "UTC",
    gameId: "game-1", eventPlayerId: "ep-me", status: "pending",
    dateTime: new Date(Date.now() - 86_400_000).toISOString(), methods: [],
  },
  {
    id: "owed:2", kind: "owed", name: "João", amount: 7, currency: "EUR",
    eventId: "evt-2", eventTitle: "Thursday Padel", eventTimezone: "UTC",
    gameId: "game-2", eventPlayerId: "ep-other", status: "sent",
    dateTime: new Date(Date.now() - 86_400_000).toISOString(), methods: [],
  },
];

function jsonResponse(body: unknown) {
  return Promise.resolve({ ok: true, status: 200, headers, json: async () => body });
}

beforeEach(() => {
  const fetchMock = vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
    const u = String(url);
    if (u === "/api/feature-flags") return jsonResponse({ flags: { multiGroupJourney: true } });
    if (u === "/api/me/money") return jsonResponse({ charges });
    if (init?.method === "POST" || init?.method === "PUT") return jsonResponse({ ok: true });
    return jsonResponse({});
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MoneyPage", () => {
  it("lists cross-group charges and settles each with the existing settlement API", async () => {
    render(<MoneyPage />);
    expect(await screen.findByText("You owe Maria €5")).toBeInTheDocument();
    expect(screen.getByText("João owes you €7")).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: "Mark paid" })[0]);
    await waitFor(() => {
      const call = vi.mocked(globalThis.fetch).mock.calls.find(([, init]) => init?.method === "POST");
      expect(call?.[0]).toBe("/api/events/evt-1/payments/settlement/self-report");
    });

    fireEvent.click(screen.getAllByRole("button", { name: "Mark paid" })[1]);
    await waitFor(() => {
      const call = vi.mocked(globalThis.fetch).mock.calls.find(([, init]) => init?.method === "PUT");
      expect(call?.[0]).toBe("/api/events/evt-2/payments/settlement");
    });
  });
});
