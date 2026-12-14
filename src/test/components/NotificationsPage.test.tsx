import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { screen, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import NotificationsPage from "~/components/NotificationsPage";
import NotificationsBell from "~/components/NotificationsBell";

const JSON_HEADERS = { "Content-Type": "application/json" };

const feed = (overrides: Partial<{ unreadCount: number; rows: unknown[]; archivedCount: number; nextCursor: string | null; hasMore: boolean }> = {}) => ({
  notifications: overrides.rows ?? [
    {
      id: "n1", type: "crew_captain_nominated", title: "Old Bones",
      body: "You were nominated as captain of Old Bones", url: "/events/e1/seasons/s1",
      readAt: null, createdAt: "2026-10-27T10:00:00.000Z", eventId: "e1",
    },
    {
      id: "n2", type: "player_joined", title: "Friday Futsal",
      body: "Ana joined", url: "/events/e1", readAt: "2026-10-26T10:00:00.000Z",
      createdAt: "2026-10-26T10:00:00.000Z", eventId: "e1",
    },
  ],
  unreadCount: overrides.unreadCount ?? 1,
  archivedCount: overrides.archivedCount ?? 0,
  nextCursor: overrides.nextCursor ?? null,
  hasMore: overrides.hasMore ?? false,
});

beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
afterEach(() => { cleanup(); window.history.pushState({}, "", "/"); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("NotificationsPage", () => {
  it("lists the feed and deep-links a row to the surface that can act on it", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(feed()), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<NotificationsPage />);

    expect(await screen.findByText("You were nominated as captain of Old Bones")).toBeInTheDocument();
    const open = screen.getAllByRole("link", { name: "Open" })[0];
    expect(open).toHaveAttribute("href", "/events/e1/seasons/s1");
  });

  it("marks one notification read", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(feed()), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({ unreadCount: 0 })), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<NotificationsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Mark read" }));

    await waitFor(() => {
      const post = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "POST");
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({ ids: ["n1"] });
    });
  });

  it("marks everything read", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(feed()), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({ unreadCount: 0 })), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<NotificationsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Mark all read" }));

    await waitFor(() => {
      const post = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "POST");
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({});
    });
  });

  it("offers rank / don't-know actions on a know-player ping, one tap each", async () => {
    const knowRow = {
      id: "n9", type: "know_player", title: "Friday Futsal",
      body: 'notifyKnowPlayer:{"name":"Jay"}', url: "/events/e1?knowPlayer=1",
      readAt: null, createdAt: "2026-10-27T11:00:00.000Z", eventId: "e1",
    };
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({ rows: [knowRow] })), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({ rows: [], unreadCount: 0 })), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<NotificationsPage />);

    const rank = await screen.findByRole("link", { name: "Rank Jay" });
    expect(rank).toHaveAttribute("href", "/events/e1?knowPlayer=1");

    fireEvent.click(screen.getByRole("button", { name: "Don't know Jay" }));

    await waitFor(() => {
      const call = vi.mocked(fetch).mock.calls.find(([url]) => String(url).includes("/know-player/dismiss"));
      expect(call).toBeTruthy();
      expect(String(call?.[0])).toContain("/api/events/e1/know-player/dismiss");
      expect(JSON.parse(String(vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.body))).toEqual({ candidateName: "Jay" });
    });
  });

  it("says there is nothing to do rather than showing a blank page", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify(feed({ rows: [], unreadCount: 0 })), { status: 200, headers: JSON_HEADERS }),
    );

    renderWithTheme(<NotificationsPage />);

    expect(await screen.findByText("You are all caught up")).toBeInTheDocument();
  });

  it("announces the change the header bell listens for (#1560 review)", async () => {
    vi.mocked(fetch).mockImplementation((_input, init) => Promise.resolve(
      init?.method === "POST"
        ? new Response(JSON.stringify({ ok: true }), { status: 200, headers: JSON_HEADERS })
        : new Response(JSON.stringify(feed()), { status: 200, headers: JSON_HEADERS }),
    ));
    const dispatched: string[] = [];
    const realDispatch = window.dispatchEvent.bind(window);
    vi.spyOn(window, "dispatchEvent").mockImplementation((event: Event) => {
      dispatched.push(event.type);
      return realDispatch(event);
    });

    renderWithTheme(<NotificationsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Mark all read" }));

    // The bell and the page share no store; the page owes it this event.
    await waitFor(() => expect(dispatched).toContain("notifications:changed"));
  });

  it("links to the archived notifications", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(feed({ archivedCount: 2 })), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<NotificationsPage />);

    const link = await screen.findByRole("link", { name: /Archived notifications/ });
    expect(link).toHaveAttribute("href", "/notifications?archived=true");
  });

  it("loads the next page when asked for more", async () => {
    const page2Row = {
      id: "n3", type: "player_left", title: "Sunday League", body: "Kim left",
      url: "/events/e2", readAt: null, createdAt: "2026-10-25T10:00:00.000Z", eventId: "e2",
    };
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({ nextCursor: "n2", hasMore: true })), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({ rows: [page2Row] })), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<NotificationsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));

    expect(await screen.findByText("Kim left")).toBeInTheDocument();
    // Page 1 survives the append, and page 2 lands exactly once.
    expect(screen.getByText("You were nominated as captain of Old Bones")).toBeInTheDocument();
    expect(screen.getAllByText("Kim left")).toHaveLength(1);
    const urls = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(urls.some((u) => u.includes("cursor=n2"))).toBe(true);
  });

  it("archives one row with the row's own id and leaves the rest", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(feed()), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<NotificationsPage />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Archive" }))[0]);

    await waitFor(() => {
      const post = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "POST");
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({ action: "archive", ids: ["n1"] });
    });
    await waitFor(() => expect(screen.queryByText("You were nominated as captain of Old Bones")).not.toBeInTheDocument());
    expect(screen.getByText("Ana joined")).toBeInTheDocument();
  });

  it("restores one archived row only, leaving the other archived", async () => {
    window.history.pushState({}, "", "/notifications?archived=true");
    const archivedRows = [
      { id: "a1", type: "player_joined", title: "Friday Futsal", body: "first archived", url: null, readAt: "2026-10-26T10:00:00.000Z", createdAt: "2026-10-26T10:00:00.000Z", eventId: null },
      { id: "a2", type: "player_left", title: "Sunday League", body: "second archived", url: null, readAt: "2026-10-25T10:00:00.000Z", createdAt: "2026-10-25T10:00:00.000Z", eventId: null },
    ];
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({ rows: archivedRows, unreadCount: 0, archivedCount: 2 })), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<NotificationsPage />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Restore" }))[0]);

    await waitFor(() => {
      const post = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "POST");
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({ action: "unarchive", ids: ["a1"] });
    });
    await waitFor(() => expect(screen.queryByText("first archived")).not.toBeInTheDocument());
    expect(screen.getByText("second archived")).toBeInTheDocument();
  });

  it("keeps loaded pages when a page-2 row is archived", async () => {
    const page2Rows = [
      { id: "n3", type: "player_left", title: "Sunday League", body: "page two first", url: null, readAt: null, createdAt: "2026-10-25T10:00:00.000Z", eventId: null },
      { id: "n4", type: "player_left", title: "Sunday League", body: "page two second", url: null, readAt: null, createdAt: "2026-10-24T10:00:00.000Z", eventId: null },
    ];
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({ nextCursor: "n2", hasMore: true })), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({ rows: page2Rows })), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<NotificationsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByText("page two second")).toBeInTheDocument();

    // Archive the first page-2 row (third Archive button overall).
    fireEvent.click(screen.getAllByRole("button", { name: "Archive" })[2]);

    await waitFor(() => expect(screen.queryByText("page two first")).not.toBeInTheDocument());
    expect(screen.getByText("page two second")).toBeInTheDocument();
    expect(screen.getByText("You were nominated as captain of Old Bones")).toBeInTheDocument();
  });

  it("keeps loaded pages when a page-2 row is marked read", async () => {
    const page2Rows = [
      { id: "n3", type: "player_left", title: "Sunday League", body: "page two first", url: null, readAt: null, createdAt: "2026-10-25T10:00:00.000Z", eventId: null },
      { id: "n4", type: "player_left", title: "Sunday League", body: "page two second", url: null, readAt: null, createdAt: "2026-10-24T10:00:00.000Z", eventId: null },
    ];
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({ nextCursor: "n2", hasMore: true })), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({ rows: page2Rows })), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<NotificationsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByText("page two second")).toBeInTheDocument();

    // Mark the first page-2 row read (second Mark-read button overall:
    // page-1 unread n1 is first, then n3).
    fireEvent.click(screen.getAllByRole("button", { name: "Mark read" })[1]);

    await waitFor(() => expect(screen.getAllByRole("button", { name: "Mark read" })).toHaveLength(2));
    // Both pages survive, and the acted-on row landed once, now read.
    expect(screen.getByText("page two first")).toBeInTheDocument();
    expect(screen.getByText("page two second")).toBeInTheDocument();
    expect(screen.getByText("You were nominated as captain of Old Bones")).toBeInTheDocument();
    const post = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ ids: ["n3"] });
  });

  it("discards the page when an action lands while Load more is in flight", async () => {
    let releasePage2: ((value: Response) => void) | undefined;
    const page2 = new Promise<Response>((resolve) => {
      releasePage2 = resolve;
    });
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({ nextCursor: "n2", hasMore: true })), { status: 200, headers: JSON_HEADERS }))
      .mockReturnValueOnce(page2)
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<NotificationsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    // The row action resolves BEFORE the held page: it must survive it.
    fireEvent.click((await screen.findAllByRole("button", { name: "Archive" }))[0]);
    await waitFor(() => expect(screen.queryByText("You were nominated as captain of Old Bones")).not.toBeInTheDocument());

    releasePage2!(new Response(JSON.stringify(feed({ rows: [
      { id: "n3", type: "player_left", title: "Sunday League", body: "page two late", url: null, readAt: null, createdAt: "2026-10-25T10:00:00.000Z", eventId: null },
    ] })), { status: 200, headers: JSON_HEADERS }));
    // The page predates the archive, so it is dropped whole rather than
    // merged: its rows may already be gone server-side. The user can Load
    // more again; the archived row never comes back.
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("cursor="))).toHaveLength(1));
    expect(screen.queryByText("page two late")).not.toBeInTheDocument();
    expect(screen.queryByText("You were nominated as captain of Old Bones")).not.toBeInTheDocument();
    expect(screen.getByText("Ana joined")).toBeInTheDocument();
  });

  it("drops a page that was in flight when the inbox was cleared", async () => {
    let releasePage: ((value: Response) => void) | undefined;
    const held = new Promise<Response>((resolve) => { releasePage = resolve; });
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({ nextCursor: "n2", hasMore: true })), { status: 200, headers: JSON_HEADERS }))
      .mockReturnValueOnce(held)
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({ rows: [], unreadCount: 0, archivedCount: 2 })), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<NotificationsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    fireEvent.click(await screen.findByRole("button", { name: "Clear inbox" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Clear inbox" }));
    expect(await screen.findByText("You are all caught up")).toBeInTheDocument();

    // The pre-clear page still carries rows the server has since archived.
    releasePage!(new Response(JSON.stringify(feed({
      rows: [
        { id: "n9", type: "player_left", title: "Friday Futsal", body: "cleared row", url: null, readAt: null, createdAt: "2026-10-25T10:00:00.000Z", eventId: "e1" },
      ],
      unreadCount: 1, nextCursor: null,
    })), { status: 200, headers: JSON_HEADERS }));

    // Nothing resurrects: the stale page is dropped whole.
    await waitFor(() => expect(screen.queryByText("cleared row")).not.toBeInTheDocument());
    expect(screen.getByText("You are all caught up")).toBeInTheDocument();
  });

  it("does not inflate the header's unread total when a page is appended", async () => {
    // The GET's unreadCount is the inbox-wide total, so page 2's unread rows
    // are already in it. Adding them would leave a phantom "Mark all read"
    // with every visible row read.
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({
        rows: [{ id: "n2", type: "player_joined", title: "Friday Futsal", body: "Ana joined", url: null, readAt: "2026-10-26T10:00:00.000Z", createdAt: "2026-10-26T10:00:00.000Z", eventId: "e1" }],
        unreadCount: 0, nextCursor: "n2", hasMore: true,
      })), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({
        rows: [{ id: "n3", type: "player_left", title: "Sunday League", body: "page two row", url: null, readAt: null, createdAt: "2026-10-25T10:00:00.000Z", eventId: "e1" }],
        unreadCount: 0, nextCursor: null,
      })), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<NotificationsPage />);
    expect(await screen.findByText("Ana joined")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark all read" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("page two row")).toBeInTheDocument();
    // Still no phantom header action.
    expect(screen.queryByRole("button", { name: "Mark all read" })).not.toBeInTheDocument();
  });

  it("clears the inbox into the archive after confirming", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(feed()), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify(feed({ rows: [], unreadCount: 0, archivedCount: 2 })), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<NotificationsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Clear inbox" }));
    // The dialog repeats the label; confirm inside the dialog itself.
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Clear inbox" }));

    await waitFor(() => {
      const post = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "POST");
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({ action: "archive" });
    });
    expect(await screen.findByText("You are all caught up")).toBeInTheDocument();
  });

  it("shows the archived view with a way back and a restore action", async () => {
    window.history.pushState({}, "", "/notifications?archived=true");
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(feed({ archivedCount: 1 })), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<NotificationsPage />);

    expect(await screen.findByText("Archived notifications")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to inbox" })).toHaveAttribute("href", "/notifications");
    expect(screen.getAllByRole("button", { name: "Restore" }).length).toBeGreaterThan(0);
    const urls = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(urls.some((u) => u.includes("archived=true"))).toBe(true);
  });

  it("asks a signed-out visitor to sign in", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: JSON_HEADERS }));

    renderWithTheme(<NotificationsPage />);

    expect(await screen.findByText("Sign in to see your notifications.")).toBeInTheDocument();
  });
});

describe("NotificationsBell", () => {
  it("shows the unread count and never renders for a signed-out visitor", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(feed({ unreadCount: 3 })), { status: 200, headers: JSON_HEADERS }));

    const { unmount } = renderWithTheme(<NotificationsBell signedIn />);
    expect(await screen.findByText("3")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Notifications" })).toHaveAttribute("href", "/notifications");

    unmount();
    renderWithTheme(<NotificationsBell signedIn={false} />);
    expect(screen.queryByRole("link", { name: "Notifications" })).not.toBeInTheDocument();
  });
});
