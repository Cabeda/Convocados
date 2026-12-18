import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { screen, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import SeasonListPage from "~/components/SeasonListPage";
import SeasonPage from "~/components/SeasonPage";
import { translations } from "~/lib/i18n";
import { formatDateInTz } from "~/lib/timezones";

const en = translations.en;

// The refusal must point at the section and switch EventSettingsPage actually renders.
// Binding to the dictionary labels means stale copy naming a non-rendered section fails.
function expectRankingsRefusalPointsAtRealControl(refusal: HTMLElement) {
  expect(refusal).toHaveTextContent(en.competitiveRankings);
  expect(refusal).toHaveTextContent(en.competitionSettings);
  expect(refusal).not.toHaveTextContent(en.eventSettingsTeams);
}

// The same device-zone trick InviteBanner/InvitePage use: a west-of-UTC browser
// is what made a UTC calendar day render one day early.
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

  it("keeps the calendar and Season list visible when a calendar pick is refused", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ seasons: [{
        id: "season-open",
        name: "September Season",
        status: "registration",
        registrationOpensAt: "2026-09-01T00:00:00.000Z",
        registrationClosesAt: "2026-09-30T00:00:00.000Z",
        memberCount: 4,
        currentMembership: null,
      }], canManage: true, seasonCadence: null }), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        error: "Season registration requires ELO and balanced teams.",
        code: "season_requires_rankings",
      }), { status: 409, headers: JSON_HEADERS }));

    renderWithTheme(<SeasonListPage eventId="event-1" />);

    expect(await screen.findByRole("heading", { name: "Season calendar" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /September Season/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Every quarter" }));

    expectRankingsRefusalPointsAtRealControl(await screen.findByText(/Season registration needs/));
    expect(screen.getByRole("heading", { name: "Season calendar" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /September Season/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start a new season" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Manual" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Every quarter" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText("Season registration requires ELO and balanced teams.")).not.toBeInTheDocument();
  });

  it("keeps the calendar and Season list visible on an unexpected calendar write failure", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ seasons: [{
        id: "season-open",
        name: "September Season",
        status: "registration",
        registrationOpensAt: "2026-09-01T00:00:00.000Z",
        registrationClosesAt: "2026-09-30T00:00:00.000Z",
        memberCount: 4,
        currentMembership: null,
      }], canManage: true, seasonCadence: null }), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "Upstream failed" }), { status: 500, headers: JSON_HEADERS }));

    renderWithTheme(<SeasonListPage eventId="event-1" />);

    expect(await screen.findByRole("heading", { name: "Season calendar" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Every quarter" }));

    expect(await screen.findByText("Upstream failed")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Season calendar" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /September Season/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Manual" })).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the create form open with a localized refusal when rankings are off", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ seasons: [], canManage: true, seasonCadence: null }), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        error: "Season registration requires ELO and balanced teams.",
        code: "season_requires_rankings",
      }), { status: 409, headers: JSON_HEADERS }));

    renderWithTheme(<SeasonListPage eventId="event-1" />);

    fireEvent.click(await screen.findByRole("button", { name: "Start a new season" }));
    fireEvent.change(await screen.findByLabelText("Season name"), { target: { value: "Blocked Season" } });
    fireEvent.change(screen.getByLabelText("Registration opens"), { target: { value: "2026-09-01" } });
    fireEvent.change(screen.getByLabelText("Registration closes"), { target: { value: "2026-09-30" } });
    fireEvent.click(screen.getByRole("button", { name: "Create season" }));

    expectRankingsRefusalPointsAtRealControl(await screen.findByText(/Season registration needs/));
    expect(screen.getByLabelText("Season name")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create season" })).toBeInTheDocument();
    expect(screen.queryByText("Season registration requires ELO and balanced teams.")).not.toBeInTheDocument();
  });

  it("shows an uncoded 409's own message instead of the rankings refusal", async () => {
    const openSeasonMessage = 'This event already has an open Season ("Spring Season", registration). Complete or cancel it, or choose a non-overlapping period.';
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ seasons: [], canManage: true, seasonCadence: null }), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: openSeasonMessage }), { status: 409, headers: JSON_HEADERS }));

    renderWithTheme(<SeasonListPage eventId="event-1" />);

    fireEvent.click(await screen.findByRole("button", { name: "Start a new season" }));
    fireEvent.change(await screen.findByLabelText("Season name"), { target: { value: "Blocked Season" } });
    fireEvent.change(screen.getByLabelText("Registration opens"), { target: { value: "2026-09-01" } });
    fireEvent.change(screen.getByLabelText("Registration closes"), { target: { value: "2026-09-30" } });
    fireEvent.click(screen.getByRole("button", { name: "Create season" }));

    expect(await screen.findByText(openSeasonMessage)).toBeInTheDocument();
    expect(screen.queryByText(/Season registration needs/)).not.toBeInTheDocument();
  });

  it("renders the UTC calendar day for current and past Seasons, not the browser's day", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ seasons: [
      {
        id: "season-q1",
        name: "2027 Q1",
        status: "registration",
        registrationOpensAt: "2027-01-01T00:00:00.000Z",
        registrationClosesAt: "2027-03-31T00:00:00.000Z",
        memberCount: 6,
      },
      {
        id: "season-q4",
        name: "2026 Q4",
        status: "completed",
        registrationOpensAt: "2026-10-01T00:00:00.000Z",
        registrationClosesAt: "2026-12-31T00:00:00.000Z",
        memberCount: 8,
      },
    ] }), { status: 200, headers: JSON_HEADERS }));

    await withDeviceZone("America/Sao_Paulo", async () => {
      renderWithTheme(<SeasonListPage eventId="event-1" />);

      const currentCard = await screen.findByRole("link", { name: /2027 Q1/ });
      expect(within(currentCard).getByText(/1 Jan 2027 – 31 Mar 2027/)).toBeInTheDocument();
      expect(within(currentCard).queryByText(/31 Dec 2026/)).not.toBeInTheDocument();
      expect(within(currentCard).queryByText(/30 Mar 2027/)).not.toBeInTheDocument();

      const pastCard = screen.getByRole("link", { name: /2026 Q4/ });
      expect(within(pastCard).getByText(/1 Oct 2026 – 31 Dec 2026/)).toBeInTheDocument();
      expect(within(pastCard).queryByText(/30 Sep 2026/)).not.toBeInTheDocument();
      expect(within(pastCard).queryByText(/30 Dec 2026/)).not.toBeInTheDocument();
    });
  });

  it("formats the window in the app locale, not the browser locale", async () => {
    const originalLocale = localStorage.getItem("convocados-locale");
    localStorage.setItem("convocados-locale", "pt");
    try {
      const fetchMock = vi.mocked(fetch);
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ seasons: [{
        id: "season-q1",
        name: "2027 Q1",
        status: "registration",
        registrationOpensAt: "2027-01-01T00:00:00.000Z",
        registrationClosesAt: "2027-03-31T00:00:00.000Z",
        memberCount: 6,
      }] }), { status: 200, headers: JSON_HEADERS }));

      renderWithTheme(<SeasonListPage eventId="event-1" />);
      const card = await screen.findByRole("link", { name: /2027 Q1/ });
      const opensAt = new Date("2027-01-01T00:00:00.000Z");
      const ptDay = formatDateInTz(opensAt, "pt", "UTC", { dateStyle: "medium" });
      const browserDay = formatDateInTz(opensAt, "en", "UTC", { dateStyle: "medium" });
      const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
      const cardText = normalize(card.textContent ?? "");
      expect(normalize(ptDay)).not.toBe(normalize(browserDay));
      expect(cardText).toContain(normalize(ptDay));
      expect(cardText).not.toContain(normalize(browserDay));
    } finally {
      if (originalLocale === null) localStorage.removeItem("convocados-locale");
      else localStorage.setItem("convocados-locale", originalLocale);
    }
  });

  it("agrees with the Season page on both boundaries of the same Season", async () => {
    const season = {
      id: "season-q1",
      name: "2027 Q1",
      status: "registration",
      registrationOpensAt: "2027-01-01T00:00:00.000Z",
      registrationClosesAt: "2027-03-31T00:00:00.000Z",
      memberCount: 6,
    };
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ seasons: [season] }), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<SeasonListPage eventId="event-1" />);
    const card = await screen.findByRole("link", { name: /2027 Q1/ });
    expect(card).toHaveTextContent("1 Jan 2027");
    expect(card).toHaveTextContent("31 Mar 2027");

    cleanup();
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ season: {
        ...season,
        viewerEventPlayerId: null,
        viewerMembership: null,
        registrationOpen: true,
        hasOtherLiveSeason: false,
        crews: [],
        activeMembers: [],
      } }), { status: 200, headers: JSON_HEADERS }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ canPropose: false, canReview: true, candidates: [], proposals: [] }), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<SeasonPage eventId="event-1" seasonId="season-q1" />);
    await screen.findByRole("heading", { name: "2027 Q1" });
    expect(screen.getByLabelText("Registration opens")).toHaveValue("2027-01-01");
    expect(screen.getByLabelText("Registration closes")).toHaveValue("2027-03-31");
  });

  it("omits the window for an undated Season instead of printing Invalid Date", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ seasons: [{
      id: "season-undated",
      name: "Undated Season",
      status: "registration",
      registrationOpensAt: "",
      registrationClosesAt: "",
      memberCount: 0,
    }] }), { status: 200, headers: JSON_HEADERS }));

    renderWithTheme(<SeasonListPage eventId="event-1" />);
    const card = await screen.findByRole("link", { name: /Undated Season/ });
    expect(card).not.toHaveTextContent("Invalid Date");
    expect(card).not.toHaveTextContent("–");
  });
});
