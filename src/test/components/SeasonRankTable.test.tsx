import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { SeasonRankTable } from "~/components/SeasonRankTable";
import type { PlayerGameResult, PlayerStanding, TieBreakKey } from "~/lib/leaderboard";

const JSON_HEADERS = { "Content-Type": "application/json" };

function rankPlayer(name: string, place: number, rp: number, tier: number, games: number, decidedBy: TieBreakKey | null) {
  return { name, hidden: rp, display: rp, tier, tierName: ["Bronze", "Silver", "Gold", "Platinum", "Diamond", "Master"][tier], games, provisional: false, seeded: true, place, decidedBy };
}

function game(gameId: string, day: number, result: "W" | "D" | "L", own: number, opp: number, extra: Partial<PlayerGameResult> = {}): PlayerGameResult {
  return { gameId, dateTime: `2026-03-${String(day).padStart(2, "0")}T19:00:00.000Z`, side: 1, ownScore: own, opponentScore: opp, result, rp: result === "W" ? 3 : result === "D" ? 1 : 0, goals: 0, assists: 0, mvp: false, ...extra };
}

function standing(name: string, rank: number, partial: Partial<PlayerStanding>): PlayerStanding {
  return { rank, name, crewName: null, points: 0, played: 0, wins: 0, draws: 0, losses: 0, goalsFor: 0, goalsAgainst: 0, goalDifference: 0, decidedBy: null, goals: 0, assists: 0, mvp: 0, games: [], ...partial };
}

// Cut-offs for 10 expected games (30 RP): 0 / 3 / 6 / 10 / 14 / 18.
const rankPayload = {
  seasonId: "s1",
  players: [
    rankPlayer("Alice", 1, 9, 2, 3, "rp"),
    rankPlayer("Bob", 2, 4, 1, 2, null),
    rankPlayer("Cara", 2, 4, 1, 2, "goalDifference"),
    rankPlayer("Eve", 4, 4, 1, 2, "rp"),
    rankPlayer("Dan", 5, 0, 0, 0, null),
  ],
  edges: [0, 3, 6, 10, 14, 18],
  expectedGames: 10,
  maxPoints: 30,
  anchor: 0,
  gamesCount: 4,
  enabled: true,
  youName: "Bob",
};

const standings: PlayerStanding[] = [
  standing("Alice", 1, { points: 9, played: 3, wins: 3, goalsFor: 8, goalsAgainst: 2, goalDifference: 6, goals: 4, assists: 1, mvp: 2, decidedBy: "rp", crewName: "Sharks", games: [game("g1", 1, "W", 2, 0), game("g2", 8, "W", 3, 1, { goals: 2, assists: 1, mvp: true }), game("g3", 15, "W", 3, 1)] }),
  standing("Bob", 2, { points: 4, played: 2, wins: 1, draws: 1, goalsFor: 4, goalsAgainst: 2, goalDifference: 2, games: [game("g2", 8, "W", 3, 1), game("g4", 22, "D", 1, 1)] }),
  standing("Cara", 2, { points: 4, played: 2, wins: 1, draws: 1, goalsFor: 4, goalsAgainst: 2, goalDifference: 2, decidedBy: "goalDifference", games: [game("g2", 8, "W", 3, 1), game("g4", 22, "D", 1, 1)] }),
  standing("Eve", 4, { points: 4, played: 2, wins: 1, draws: 1, goalsFor: 3, goalsAgainst: 2, goalDifference: 1, decidedBy: "rp", games: [game("g5", 9, "W", 2, 1), game("g6", 16, "D", 1, 1)] }),
  standing("Dan", 5, {}),
];

function mockRank(payload: unknown = rankPayload) {
  vi.mocked(fetch).mockImplementation(() => Promise.resolve(new Response(JSON.stringify(payload), { status: 200, headers: JSON_HEADERS })));
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const bodyRows = () => within(screen.getByRole("table")).getAllByRole("row").slice(1).filter((r) => r.querySelector("td"));
const nameOrder = () => bodyRows().map((r) => ["Alice", "Bob", "Cara", "Eve", "Dan"].find((n) => within(r).queryByText(n)) ?? "?").filter((n) => n !== "?");

async function renderTable(props: Partial<React.ComponentProps<typeof SeasonRankTable>> = {}) {
  mockRank();
  const view = renderWithTheme(<SeasonRankTable eventId="e1" seasonId="s1" showTransition={false} standings={standings} {...props} />);
  await screen.findByRole("table");
  return view;
}

describe("SeasonRankTable — the one player table", () => {
  it("states how the order is decided, in the caption under the title", async () => {
    await renderTable();
    // The fixture mixes crewed (Alice) and uncrewed rows, so the caption must say so:
    // Places are overall and do not run sequentially across the section boundary.
    expect(screen.getByText(/Crewed players first, then uncrewed players below/)).toBeInTheDocument();
    expect(screen.queryByText("Ranked by RP, then fewer games, goal difference, goals for, wins")).not.toBeInTheDocument();
    expect(screen.getByText(/win 3 RP, draw 1, loss 0/)).toBeInTheDocument();
  });

  it("shows the official Place, with a '=' on rows that share one, and never 'provisional'", async () => {
    await renderTable();
    const rows = bodyRows();
    // 5 player rows + the "Uncrewed players" divider above the crewless ones (Alice is crewed).
    expect(rows).toHaveLength(6);
    expect(screen.getByText("Uncrewed players")).toBeInTheDocument();
    expect(nameOrder()).toEqual(["Alice", "Bob", "Cara", "Eve", "Dan"]);
    const placeOf = (name: string) => within(rows.find((r) => within(r).queryByText(name))!).getAllByRole("cell")[1].textContent;
    expect(placeOf("Alice")).toBe("1");
    // "=" is the visual marker; a screen reader hears "Shared Place 2".
    expect(placeOf("Bob")).toBe("=Shared Place 2");
    expect(placeOf("Cara")).toBe("=Shared Place 2");
    expect(placeOf("Eve")).toBe("4");
    expect(placeOf("Dan")).toBe("5");
    expect(document.body.textContent).not.toMatch(/provisional/i);
  });

  it("keeps the screen-reader-only Place label 1px wide (MUI reads a bare width: 1 as 100%)", async () => {
    await renderTable();
    const label = screen.getAllByText("Shared Place", { exact: false })[0];
    const style = getComputedStyle(label);
    expect(style.width).toBe("1px");
    expect(style.position).toBe("absolute");
  });

  it("shows every stat as its own cell, in grid order, with RP last", async () => {
    await renderTable();
    const alice = bodyRows().find((r) => within(r).queryByText("Alice"))!;
    const cells = within(alice).getAllByRole("cell");
    // chevron | # | Player | P | W | D | L | GF | GA | GD | G | A | MVP | RP
    expect(cells).toHaveLength(14);
    expect(cells.slice(3).map((c) => c.textContent)).toEqual(["3", "3", "0", "0", "8", "2", "+6", "4", "1", "2", "9"]);
    expect(cells.at(-1)).toHaveTextContent("9");
  });

  it("puts the Tier chip and the Crew chip under the name, in the Player cell", async () => {
    await renderTable();
    const alice = bodyRows().find((r) => within(r).queryByText("Alice"))!;
    const player = within(alice).getAllByRole("cell")[2];
    expect(within(player).getByText("Alice")).toBeInTheDocument();
    expect(within(player).getByText("Gold")).toBeInTheDocument();
    expect(within(player).getByText("Sharks")).toBeInTheDocument();
    // A row with no Crew still shows its Tier.
    const bob = bodyRows().find((r) => within(r).queryByText("Bob"))!;
    expect(within(within(bob).getAllByRole("cell")[2]).getByText("Silver")).toBeInTheDocument();
  });

  it("renders W, D and L as separate columns with their own names, and no Tier or Progress column", async () => {
    await renderTable();
    const headers = within(screen.getByRole("table")).getAllByRole("columnheader").map((h) => h.textContent ?? "");
    expect(headers).toHaveLength(14);
    for (const name of [/Wins/, /Draws/, /Losses/, /Games played/]) {
      expect(screen.getByRole("columnheader", { name })).toBeInTheDocument();
    }
    expect(screen.getByRole("columnheader", { name: /Wins/ })).toHaveTextContent(/^W/);
    expect(screen.getByRole("columnheader", { name: /Draws/ })).toHaveTextContent(/^D/);
    expect(screen.getByRole("columnheader", { name: /Losses/ })).toHaveTextContent(/^L/);
    expect(screen.queryByRole("columnheader", { name: /Progress/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /^Tier/ })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\d-\d-\d/);
    // RP is the last header.
    expect(within(screen.getByRole("table")).getAllByRole("columnheader").at(-1)).toHaveTextContent(/RP/);
  });

  it.each([
    ["a desktop matchMedia", false],
    ["a phone matchMedia", true],
  ])("shows every column regardless of %s, so no stat hides by width", async (_label, phone) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: phone, media: query, onchange: null, addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    }));
    await renderTable();
    expect(within(screen.getByRole("table")).getAllByRole("columnheader")).toHaveLength(14);
    expect(within(bodyRows()[0]).getAllByRole("cell")).toHaveLength(14);
  });

  it("pins the chevron, Place and Player columns on the left and RP on the right", async () => {
    await renderTable();
    const alice = bodyRows().find((r) => within(r).queryByText("Alice"))!;
    const cells = within(alice).getAllByRole("cell");
    for (const i of [0, 1, 2, 13]) expect(getComputedStyle(cells[i]).position).toBe("sticky");
    for (const i of [3, 4, 12]) expect(getComputedStyle(cells[i]).position).not.toBe("sticky");
    expect(getComputedStyle(cells[1]).left).not.toBe("");
    expect(getComputedStyle(cells[13]).right).toBe("0px");
    const headers = within(screen.getByRole("table")).getAllByRole("columnheader");
    expect(getComputedStyle(headers[0]).position).toBe("sticky");
    expect(getComputedStyle(headers.at(-1)!).position).toBe("sticky");
  });

  it("labels the goal columns as TEAM goals while on the pitch", async () => {
    await renderTable();
    expect(screen.getByRole("columnheader", { name: /Team goals for \(while on the pitch\)/ })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /Team goals against \(while on the pitch\)/ })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /Team goal difference \(while on the pitch\)/ })).toBeInTheDocument();
  });

  it("hides the goals/assists/MVP columns when nobody has any recorded", async () => {
    await renderTable({ standings: standings.map((s) => ({ ...s, goals: 0, assists: 0, mvp: 0 })) });
    expect(screen.queryByRole("columnheader", { name: /MVP awards/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /Assists/ })).not.toBeInTheDocument();
  });

  it("shows only # | Player | P | RP, with no expander, when the detail is hidden", async () => {
    await renderTable({ standings: undefined });
    expect(bodyRows()).toHaveLength(5);
    expect(screen.queryByRole("button", { name: /Show details/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /Team goals/ })).not.toBeInTheDocument();
    const headers = within(screen.getByRole("table")).getAllByRole("columnheader");
    expect(headers).toHaveLength(4);
    expect(headers[0]).toHaveTextContent(/Place/);
    expect(headers[1]).toHaveTextContent(/Player/);
    expect(headers[2]).toHaveTextContent(/Games played/);
    expect(headers[3]).toHaveTextContent(/RP/);
    const alice = bodyRows().find((r) => within(r).queryByText("Alice"))!;
    const cells = within(alice).getAllByRole("cell");
    expect(cells.map((c) => c.textContent)).toEqual(["1", "AliceGold", "3", "9"]);
    expect(within(cells[1]).getByText("Gold")).toBeInTheDocument();
    expect(getComputedStyle(cells[0]).position).toBe("sticky");
    expect(getComputedStyle(cells[3]).position).toBe("sticky");
  });

  it("renders nothing when the Season rank is off", async () => {
    mockRank({ ...rankPayload, enabled: false });
    const { container } = renderWithTheme(<SeasonRankTable eventId="e1" seasonId="s1" showTransition={false} />);
    await act(async () => {});
    expect(container.querySelector("table")).toBeNull();
  });
});

describe("SeasonRankTable — sorting", () => {
  it("marks no global sort on any header while sectioned, and the Place column still ignores other sorts", async () => {
    await renderTable();
    // Sectioned display is not globally monotonic, so no header may claim aria-sort.
    expect(screen.getByRole("columnheader", { name: /Place/ })).not.toHaveAttribute("aria-sort");

    fireEvent.click(within(screen.getByRole("columnheader", { name: /Wins/ })).getByRole("button"));
    expect(screen.getByRole("columnheader", { name: /Wins/ })).not.toHaveAttribute("aria-sort");
    expect(screen.getByRole("columnheader", { name: /Place/ })).not.toHaveAttribute("aria-sort");
    expect(screen.getByText(/Sorted by Wins within each section/)).toBeInTheDocument();

    // Alice first (3 wins), Dan (0 wins) last — and each row still carries its OFFICIAL place.
    expect(nameOrder()[0]).toBe("Alice");
    expect(nameOrder().at(-1)).toBe("Dan");
    const dan = bodyRows().find((r) => within(r).queryByText("Dan"))!;
    expect(within(dan).getAllByRole("cell")[1]).toHaveTextContent("5");
    const eve = bodyRows().find((r) => within(r).queryByText("Eve"))!;
    expect(within(eve).getAllByRole("cell")[1]).toHaveTextContent("4");
  });

  it("flips the caption while sorted by something else, and Reset returns to the official order", async () => {
    await renderTable();
    fireEvent.click(within(screen.getByRole("columnheader", { name: /Player/ })).getByRole("button"));
    expect(screen.getByText(/Sorted by Player within each section \(crewed first\); Places are overall/)).toBeInTheDocument();
    expect(screen.queryByText(/Ranked by RP, then/)).not.toBeInTheDocument();
    expect(nameOrder()).toEqual(["Alice", "Bob", "Cara", "Dan", "Eve"]);

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(screen.getByText(/Crewed players first, then uncrewed players below/)).toBeInTheDocument();
    expect(nameOrder()).toEqual(["Alice", "Bob", "Cara", "Eve", "Dan"]);
  });

  it("sorts by Draws (most first) and Losses (fewest first) within sections, claiming no global aria-sort", async () => {
    await renderTable({ standings: standings.map((x) => (x.name === "Alice" ? { ...x, losses: 1 } : x)) });
    const header = (name: RegExp) => screen.getByRole("columnheader", { name });

    // Sorting only re-orders within each section: crewed Alice stays above the uncrewed rows.
    fireEvent.click(within(header(/Draws/)).getByRole("button"));
    expect(header(/Draws/)).not.toHaveAttribute("aria-sort");
    expect(nameOrder()).toEqual(["Alice", "Bob", "Cara", "Eve", "Dan"]);

    fireEvent.click(within(header(/Losses/)).getByRole("button"));
    expect(header(/Losses/)).not.toHaveAttribute("aria-sort");
    expect(header(/Draws/)).not.toHaveAttribute("aria-sort");
    expect(nameOrder()).toEqual(["Alice", "Bob", "Cara", "Eve", "Dan"]);

    fireEvent.click(within(header(/Losses/)).getByRole("button"));
    expect(header(/Losses/)).not.toHaveAttribute("aria-sort");
    expect(nameOrder()[0]).toBe("Alice");
    expect(screen.getByText(/Sorted by Losses within each section/)).toBeInTheDocument();
  });

  it("starts Team goals against fewest-first, matching :app", async () => {
    await renderTable();
    const header = screen.getByRole("columnheader", { name: /Team goals against/ });

    fireEvent.click(within(header).getByRole("button"));
    expect(header).not.toHaveAttribute("aria-sort");
    // Dan has conceded 0; within the uncrewed section fewest-first puts him first there,
    // below crewed Alice, who heads her own section whatever the sort.
    expect(nameOrder()).toEqual(["Alice", "Dan", "Bob", "Cara", "Eve"]);

    fireEvent.click(within(header).getByRole("button"));
    expect(header).not.toHaveAttribute("aria-sort");
    expect(nameOrder().at(-1)).toBe("Dan");
  });

  it("toggles direction on a second click (within sections, with no global aria-sort claim)", async () => {
    await renderTable();
    const header = () => screen.getByRole("columnheader", { name: /Team goal difference/ });
    fireEvent.click(within(header()).getByRole("button"));
    expect(header()).not.toHaveAttribute("aria-sort");
    expect(nameOrder()).toEqual(["Alice", "Bob", "Cara", "Eve", "Dan"]);
    fireEvent.click(within(header()).getByRole("button"));
    expect(header()).not.toHaveAttribute("aria-sort");
    expect(nameOrder()).toEqual(["Alice", "Dan", "Eve", "Bob", "Cara"]);
  });
});

describe("SeasonRankTable — expandable row", () => {
  it("opens a real button's panel with every stat and the per-game list linking to each game", async () => {
    await renderTable();
    const button = screen.getByRole("button", { name: "Show details for Alice" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "Hide details for Alice" })).toHaveAttribute("aria-expanded", "true");

    const panel = screen.getByRole("region", { name: /Alice/ });
    const games = within(panel).getAllByRole("listitem").filter((li) => li.querySelector("a"));
    expect(games).toHaveLength(3);
    // Newest first; every game links to its page.
    expect(within(games[0]).getByRole("link")).toHaveAttribute("href", "/events/e1/games/g3");
    expect(within(games[1]).getByRole("link")).toHaveAttribute("href", "/events/e1/games/g2");
    expect(within(games[1]).getByText("3–1")).toBeInTheDocument();
    // The grid already says what each game paid; the list carries no per-game RP.
    expect(within(games[1]).queryByText(/RP/)).not.toBeInTheDocument();
    expect(within(games[1]).getByText("W")).toBeInTheDocument();
    expect(within(games[1]).getByText(/2 G/)).toBeInTheDocument();
    expect(within(games[1]).getByText("MVP")).toBeInTheDocument();
    expect(within(panel).getAllByText("Team 1")).toHaveLength(3);
  });

  it("does not repeat the stats in the panel, and shows the progress to the next Tier at every size", async () => {
    await renderTable();
    const alice = bodyRows().find((r) => within(r).queryByText("Alice"))!;
    expect(within(alice).queryByText(/RP to Platinum/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show details for Alice" }));
    const panel = screen.getByRole("region", { name: /Alice/ });
    expect(within(panel).getByText("1 RP to Platinum")).toBeInTheDocument();
    expect(within(panel).getByText(/Why Place 1\?/)).toBeInTheDocument();
    expect(panel.querySelector("dl")).toBeNull();
    expect(within(panel).queryByText("Games played")).not.toBeInTheDocument();
    expect(within(panel).queryByText("Wins")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hide details for Alice" })).toHaveAttribute("aria-controls", panel.id);
  });

  it("explains why a row is above the one below it, with both rows' numbers", async () => {
    await renderTable();
    fireEvent.click(screen.getByRole("button", { name: "Show details for Alice" }));
    expect(screen.getByText("Ahead of Bob on RP (9 vs 4)")).toBeInTheDocument();
  });

  it("explains a goal-difference decision and the row's own deficit", async () => {
    await renderTable();
    fireEvent.click(screen.getByRole("button", { name: "Show details for Cara" }));
    // Cara (+2) is level with Bob and ahead of Eve (+1) on team goal difference.
    expect(screen.getByText("Level with Bob on every criterion — shared Place")).toBeInTheDocument();
    expect(screen.getByText("Ahead of Eve on team goal difference (+2 vs +1)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show details for Eve" }));
    expect(screen.getByText("Behind Cara on team goal difference (+1 vs +2)")).toBeInTheDocument();
  });

  it("explains fewer games and shared last Place for a member with no games", async () => {
    await renderTable();
    fireEvent.click(screen.getByRole("button", { name: "Show details for Dan" }));
    expect(screen.getByText("No games yet — shares the last Place.")).toBeInTheDocument();
    expect(screen.getByText("Behind Eve on RP (0 vs 4)")).toBeInTheDocument();
  });

  it("keeps only one row open at a time and can be operated from the keyboard", async () => {
    await renderTable();
    const alice = screen.getByRole("button", { name: "Show details for Alice" });
    alice.focus();
    fireEvent.click(alice); // a real <button>: Enter/Space fire click
    fireEvent.click(screen.getByRole("button", { name: "Show details for Bob" }));
    expect(screen.getByRole("button", { name: "Show details for Alice" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Hide details for Bob" })).toHaveAttribute("aria-expanded", "true");
  });
});

describe("SeasonRankTable — live", () => {
  it("refetches /rank every 15 seconds while the tab is visible, keeping the rows on screen", async () => {
    vi.useFakeTimers();
    mockRank();
    renderWithTheme(<SeasonRankTable eventId="e1" seasonId="s1" showTransition={false} standings={standings} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);

    mockRank({ ...rankPayload, players: rankPayload.players.map((p) => (p.name === "Dan" ? { ...p, display: 3, hidden: 3, games: 1 } : p)) });
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("table")).toBeInTheDocument();
    const dan = bodyRows().find((r) => within(r).queryByText("Dan"))!;
    expect(within(dan).getByText("3")).toBeInTheDocument();
  });

  it("stops polling when unmounted", async () => {
    vi.useFakeTimers();
    mockRank();
    const { unmount } = renderWithTheme(<SeasonRankTable eventId="e1" seasonId="s1" showTransition={false} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not poll when told the Season is no longer moving", async () => {
    vi.useFakeTimers();
    mockRank();
    renderWithTheme(<SeasonRankTable eventId="e1" seasonId="s1" showTransition={false} live={false} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
