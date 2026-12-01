/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { screen, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { InviteBanner } from "~/components/event/InviteBanner";

const EVENT_ID = "evt-1";
const GAME = {
  id: EVENT_ID,
  title: "Ninjas da Areosa",
  location: "Pitch 2",
  dateTime: "2025-01-15T20:00:00.000Z",
  timezone: "Europe/Lisbon", // venue: 20:00 for the instant above
  maxPlayers: 10,
};

function lookup(overrides: Record<string, unknown> = {}) {
  return {
    valid: true,
    status: "pending",
    token: "tok-1",
    isInvitee: false,
    authenticated: false,
    inviteeName: "Manecas",
    invitedByName: "Cabeda",
    gameId: GAME.id,
    game: GAME,
    ...overrides,
  };
}

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mockLookup(data: Record<string, unknown>) {
  fetchMock.mockImplementation(() =>
    Promise.resolve(
      new Response(JSON.stringify(data), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );
}

async function withDeviceZone(zone: string, run: () => Promise<void>) {
  const originalTz = process.env.TZ;
  process.env.TZ = zone;
  try {
    await run();
  } finally {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  }
}

describe("InviteBanner — kick-off timezone", () => {
  it("anonymous viewer reads the venue hour, not the device hour", async () => {
    await withDeviceZone("Europe/Berlin", async () => {
      mockLookup(lookup());
      renderWithTheme(<InviteBanner token="tok-1" eventId={EVENT_ID} />);
      const chip = await waitFor(() => screen.getByText(/20:00/));
      expect(chip.textContent).toContain("20:00");
      expect(screen.queryByText(/21:00/)).toBeNull();
    });
  });

  it("authenticated invitee reads the venue hour, not the device hour", async () => {
    await withDeviceZone("Europe/Berlin", async () => {
      mockLookup(lookup({ authenticated: true, isInvitee: true }));
      renderWithTheme(<InviteBanner token="tok-1" eventId={EVENT_ID} />);
      const chip = await waitFor(() => screen.getByText(/20:00/));
      expect(chip.textContent).toContain("20:00");
      expect(screen.queryByText(/21:00/)).toBeNull();
    });
  });
});
