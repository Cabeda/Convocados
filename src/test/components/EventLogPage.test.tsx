import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import EventLogPage from "~/components/EventLogPage";
import { EventMenuSheet } from "~/components/event/story/EventMenuSheet";
import { menuGroups } from "~/lib/eventHeader";

vi.mock("~/lib/auth.client", () => ({
  useSession: () => ({ data: null, isPending: false }),
  signOut: vi.fn(),
}));

const jsonResponse = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

beforeEach(() => {
  window.history.pushState({}, "", "/events/evt-1/log?inviteToken=invite-abc");
});

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("EventLogPage — invite token", () => {
  it("forwards the invite token from the Log URL to the log API", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes("/log")) {
        return jsonResponse({ entries: [], hasMore: false, nextCursor: null });
      }
      return jsonResponse({});
    });
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    renderWithTheme(<EventLogPage eventId="evt-1" />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/events/evt-1/log?inviteToken=invite-abc", {
        method: "GET",
      });
    });
  });

  it("keeps the invite token on the Back to game link", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ entries: [], hasMore: false, nextCursor: null })),
    );

    renderWithTheme(<EventLogPage eventId="evt-1" />);

    expect(await screen.findByRole("link", { name: "Back to game" })).toHaveAttribute(
      "href",
      "/events/evt-1?inviteToken=invite-abc",
    );
  });
});

describe("EventMenuSheet — invite token", () => {
  it("carries the invite token onto the Activity link", async () => {
    const groups = menuGroups({
      canEdit: false,
      isOwner: false,
      isOwnerless: false,
      isAuthenticated: false,
      ratingsOn: true,
      calendarOpen: true,
      showAttendance: true,
      canWatch: false,
      isCancelled: false,
      paymentsReachable: true,
    });

    renderWithTheme(
      <EventMenuSheet
        open
        onClose={() => {}}
        groups={groups}
        eventId="evt-1"
        menuId="event-menu"
        owner={null}
        googleCalendarHref="/"
        inviteToken="invite-abc"
        onCancelGame={() => {}}
        onOpenNotifications={() => {}}
        following={false}
        onFollow={() => {}}
        onEdit={() => {}}
        onTransfer={() => {}}
      />,
    );

    expect(await screen.findByRole("link", { name: "Activity" })).toHaveAttribute(
      "href",
      "/events/evt-1/log?inviteToken=invite-abc",
    );
  });
});
