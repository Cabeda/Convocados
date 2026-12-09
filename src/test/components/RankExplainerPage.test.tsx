import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import RankExplainerPage from "~/components/RankExplainerPage";

const JSON_HEADERS = { "Content-Type": "application/json" };

const rank = {
  seasonId: "s1",
  players: [
    { name: "Ana", hidden: 12, display: 12, tier: 3, tierName: "Platinum", games: 6, provisional: false, seeded: true, place: 2, decidedBy: null },
    { name: "Rui", hidden: 12, display: 12, tier: 3, tierName: "Platinum", games: 6, provisional: false, seeded: true, place: 2, decidedBy: "goalsFor" },
  ],
  edges: [0, 3, 6, 10, 14, 18],
  expectedGames: 10,
  maxPoints: 30,
  anchor: 0,
  gamesCount: 6,
  enabled: true,
  youName: "Ana",
};

function open(search: string, payload: unknown = rank) {
  window.history.replaceState({}, "", `/events/e1/rank-explainer${search}`);
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify(payload), { status: 200, headers: JSON_HEADERS }))));
  renderWithTheme(<RankExplainerPage eventId="e1" />);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

beforeEach(() => localStorage.clear());

describe("RankExplainerPage (RP are Season points)", () => {
  it("explains 3 / 1 / 0 from zero, with no Elo, payout or provisional wording", async () => {
    open("?seasonId=s1");
    await screen.findByText("Where you stand");
    const body = document.body.textContent ?? "";
    expect(body).toMatch(/win is 3, a draw 1, a loss 0/);
    expect(body).toMatch(/from zero in every Season/);
    expect(body).not.toMatch(/provisional|payout|\bElo\b|opponent average|expected score/i);
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
  });

  it("shows this game's result, the RP it paid and the RP after it, from the link", async () => {
    open("?seasonId=s1&rank=12&delta=3&outcome=1");
    const card = (await screen.findByText("This game")).closest(".MuiCard-root") as HTMLElement;
    expect(within(card).getByText("Win")).toBeInTheDocument();
    expect(within(card).getByText("+3 RP")).toBeInTheDocument();
    expect(within(card).getByText("12 RP")).toBeInTheDocument();
  });

  it("shows the viewer's Place (shared), Tier and the RP to the next Tier", async () => {
    open("?seasonId=s1");
    const card = (await screen.findByText("Where you stand")).closest(".MuiCard-root") as HTMLElement;
    expect(within(card).getByText("=2")).toBeInTheDocument();
    expect(within(card).getByText("Platinum")).toBeInTheDocument();
    expect(within(card).getByText("2 RP to Diamond")).toBeInTheDocument();
  });

  it("lists this Season's own Tier cut-offs from the server's scaled edges", async () => {
    open("?seasonId=s1");
    const card = (await screen.findByText("Tier cut-offs this Season")).closest(".MuiCard-root") as HTMLElement;
    expect(card).toHaveTextContent("10 games");
    expect(card).toHaveTextContent("30");
    expect(within(card).getByText("0–2 RP")).toBeInTheDocument();
    expect(within(card).getByText("10–13 RP")).toBeInTheDocument();
    expect(within(card).getByText("18+ RP")).toBeInTheDocument();
    expect(within(card).getByText("You are here").closest("li")).toHaveTextContent("Platinum");
  });

  it("lists the tie-break chain in order and says how the cut-offs scale with the Season", async () => {
    open("?seasonId=s1");
    await screen.findByText("How Places are decided");
    const items = within(screen.getByRole("list", { name: "How Places are decided" })).getAllByRole("listitem");
    expect(items).toHaveLength(5);
    expect(items[0]).toHaveTextContent("Most RP");
    expect(items[1]).toHaveTextContent("Fewer games played");
    expect(items[2]).toHaveTextContent("team goal difference");
    expect(items[3]).toHaveTextContent("team goals for");
    expect(items[4]).toHaveTextContent("More wins");
    expect(screen.getByText("How the cut-offs scale with the Season length")).toBeInTheDocument();
    expect(document.body.textContent).toMatch(/0 %, 10 %, 20 %, 32 %, 45 %, 60 %/);
  });

  it("still explains the rules when opened without a Season", async () => {
    open("");
    await act(async () => {});
    expect(screen.getByText("How Places are decided")).toBeInTheDocument();
    expect(screen.queryByText("Tier cut-offs this Season")).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
});
