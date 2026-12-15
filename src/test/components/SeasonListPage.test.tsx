import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import SeasonListPage from "~/components/SeasonListPage";
import SeasonPage from "~/components/SeasonPage";

// The typed client parses JSON by content type; a bare `new Response(body)` is text/plain.
const JSON_HEADERS = { "Content-Type": "application/json" };

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Run with the device zone west of UTC, where UTC-midnight days shift back a day. */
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

const Q1_2027 = {
  id: "season-2027-q1",
  name: "2027 Q1",
  status: "registration",
  registrationOpensAt: "2027-01-01T00:00:00.000Z",
  registrationClosesAt: "2027-03-31T00:00:00.000Z",
  memberCount: 12,
  currentMembership: null,
};

describe("SeasonListPage", () => {
  it("lists current and past Seasons with links to their details", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ seasons: [
      {
        id: "season-current",
        name: "September Season",
        status: "registration",
        registrationOpensAt: "2026-09-01T00:00:00.000Z",
        registrationClosesAt: "2026-09-30T00:00:00.000Z",
        memberCount: 6,
        currentMembership: null,
      },
      {
        id: "season-past",
        name: "Summer Season",
        status: "completed",
        registrationOpensAt: "2026-06-01T00:00:00.000Z",
        registrationClosesAt: "2026-06-30T00:00:00.000Z",
        memberCount: 8,
        currentMembership: null,
      },
    ] }), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<SeasonListPage eventId="event-1" />);

    expect(await screen.findByRole("heading", { name: "Seasons" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to game" })).toHaveAttribute("href", "/events/event-1");
    expect(screen.getByText("Current seasons")).toBeInTheDocument();
    expect(screen.getByText("Past seasons")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /September Season/ })).toHaveAttribute(
      "href", "/events/event-1/seasons/season-current",
    );
    expect(screen.getByRole("link", { name: /Summer Season/ })).toHaveAttribute(
      "href", "/events/event-1/seasons/season-past",
    );
    expect(screen.getByText("Completed")).toBeInTheDocument();
  });

  it("does not reveal Season data when the Event is locked", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ locked: true, hasPassword: true }), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<SeasonListPage eventId="event-1" />);

    expect(await screen.findByText("This event is password-protected.")).toBeInTheDocument();
    expect(screen.queryByText("Past seasons")).not.toBeInTheDocument();
  });

  it("shows the start-new-season control only to managers", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ seasons: [], canManage: false }), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<SeasonListPage eventId="event-1" />);

    expect(await screen.findByText("No Seasons yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start a new season" })).not.toBeInTheDocument();
  });

  it("lets a manager open the create-season form", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ seasons: [], canManage: true }), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<SeasonListPage eventId="event-1" />);

    const startButton = await screen.findByRole("button", { name: "Start a new season" });
    startButton.click();

    expect(await screen.findByLabelText("Season name")).toBeInTheDocument();
    expect(screen.getByLabelText("Registration opens")).toBeInTheDocument();
    expect(screen.getByLabelText("Registration closes")).toBeInTheDocument();
  });

  it("lets a manager pick a calendar, then hides the manual create button", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ seasons: [], canManage: true, seasonCadence: null }), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ seasonCadence: "quarterly", created: 2 }), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ seasons: [], canManage: true, seasonCadence: "quarterly" }), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<SeasonListPage eventId="event-1" />);

    expect(await screen.findByRole("heading", { name: "Season calendar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start a new season" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Every quarter" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/events/event-1/season-cadence",
        expect.objectContaining({ method: "PUT", body: JSON.stringify({ cadence: "quarterly" }) }),
      );
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Start a new season" })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Every quarter" })).toHaveAttribute("aria-pressed", "true");
  });

  it("does not offer the calendar picker to non-managers", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ seasons: [], canManage: false, seasonCadence: "yearly" }), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<SeasonListPage eventId="event-1" />);

    expect(await screen.findByText("No Seasons yet.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Season calendar" })).not.toBeInTheDocument();
  });

  // GH #2279: the stored window is a UTC calendar day (ADR 0059), so the card
  // must not shift it to the browser's local day west of UTC.
  it("renders the UTC calendar day west of UTC, for current and past Seasons", async () => {
    localStorage.removeItem("convocados-locale");
    await withDeviceZone("America/Sao_Paulo", async () => {
      const fetchMock = vi.mocked(fetch);
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ seasons: [
        Q1_2027,
        {
          id: "season-2025-q1",
          name: "2025 Q1",
          status: "completed",
          registrationOpensAt: "2025-01-01T00:00:00.000Z",
          registrationClosesAt: "2025-03-31T00:00:00.000Z",
          memberCount: 9,
          currentMembership: null,
        },
        {
          id: "season-open-ended",
          name: "Open-ended Season",
          status: "registration",
          registrationOpensAt: "2027-01-01T00:00:00.000Z",
          registrationClosesAt: "",
          memberCount: 3,
          currentMembership: null,
        },
      ] }), { status: 200, headers: JSON_HEADERS }));

      renderWithTheme(<SeasonListPage eventId="event-1" />);

      expect(await screen.findByText(/1 Jan 2027/)).toBeInTheDocument();
      expect(screen.getByText(/31 Mar 2027/)).toBeInTheDocument();
      expect(screen.queryByText(/31 Dec 2026/)).not.toBeInTheDocument();
      expect(screen.queryByText(/30 Mar 2027/)).not.toBeInTheDocument();
      // The past-Seasons branch shares renderSeason and must agree too.
      expect(screen.getByText(/1 Jan 2025/)).toBeInTheDocument();
      expect(screen.getByText(/31 Mar 2025/)).toBeInTheDocument();
      expect(screen.queryByText(/31 Dec 2024/)).not.toBeInTheDocument();
      expect(screen.queryByText(/30 Mar 2025/)).not.toBeInTheDocument();
      // A boundary the API did not send renders no window, never "Invalid Date".
      expect(screen.getByText(/Open-ended Season/)).toBeInTheDocument();
      expect(screen.queryByText(/Invalid Date/)).not.toBeInTheDocument();
    });
  });

  it("agrees with the Season detail page on both boundary dates west of UTC", async () => {
    localStorage.removeItem("convocados-locale");
    await withDeviceZone("America/Sao_Paulo", async () => {
      vi.mocked(fetch).mockImplementation((input) => {
        const url = String(input);
        if (url.includes("crew-proposals")) {
          return Promise.resolve(new Response(JSON.stringify({ canPropose: false, canReview: true, candidates: [], proposals: [] }), { status: 200, headers: JSON_HEADERS }));
        }
        if (url.includes("/seasons/season-2027-q1")) {
          return Promise.resolve(new Response(JSON.stringify({ season: {
            id: "season-2027-q1",
            name: "2027 Q1",
            status: "registration",
            registrationOpensAt: Q1_2027.registrationOpensAt,
            registrationClosesAt: Q1_2027.registrationClosesAt,
            crews: [],
            activeMembers: [],
            viewerEventPlayerId: null,
            viewerMembership: null,
            registrationOpen: true,
            hasOtherLiveSeason: false,
          } }), { status: 200, headers: JSON_HEADERS }));
        }
        return Promise.resolve(new Response(JSON.stringify({ seasons: [Q1_2027] }), { status: 200, headers: JSON_HEADERS }));
      });

      renderWithTheme(<SeasonListPage eventId="event-1" />);
      expect(await screen.findByText(/1 Jan 2027 – 31 Mar 2027/)).toBeInTheDocument();

      cleanup();
      renderWithTheme(<SeasonPage eventId="event-1" seasonId="season-2027-q1" />);
      await screen.findByRole("heading", { name: "2027 Q1" });

      // The detail page's slice(0, 10) days are the days the list printed.
      expect(screen.getByLabelText("Registration opens")).toHaveValue("2027-01-01");
      expect(screen.getByLabelText("Registration closes")).toHaveValue("2027-03-31");
    });
  });

  it("formats the Season window in the app locale, not the browser's", async () => {
    const ptDay = (iso: string) =>
      new Intl.DateTimeFormat("pt-PT", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(iso));
    const enDay = (iso: string) =>
      new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(iso));
    expect(ptDay(Q1_2027.registrationOpensAt)).not.toBe(enDay(Q1_2027.registrationOpensAt));

    localStorage.setItem("convocados-locale", "pt");
    try {
      await withDeviceZone("America/Sao_Paulo", async () => {
        vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ seasons: [Q1_2027] }), { status: 200, headers: JSON_HEADERS }));

        renderWithTheme(<SeasonListPage eventId="event-1" />);

        await screen.findByText("2027 Q1");
        expect(document.body.textContent).toContain(
          `${ptDay(Q1_2027.registrationOpensAt)} – ${ptDay(Q1_2027.registrationClosesAt)}`,
        );
        expect(document.body.textContent).not.toContain(
          `${enDay(Q1_2027.registrationOpensAt)} – ${enDay(Q1_2027.registrationClosesAt)}`,
        );
      });
    } finally {
      localStorage.removeItem("convocados-locale");
    }
  });
});
