// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, afterEach, vi } from "vitest";
import { screen, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { LastGameRecap, type LastGameRecapProps } from "~/components/event/story/LastGameRecap";
import type { PostGameStatus } from "~/components/event/story/postGameStatus";
import type { RecapTask } from "~/lib/eventStory";
import { cssFor } from "../emotionCss";

const headers = new Headers({ "Content-Type": "application/json" });
const calls: Array<{ url: string; method: string; body?: unknown }> = [];

function stubFetch(handler: (url: string, method: string) => unknown = () => ({})) {
  calls.length = 0;
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url: String(url), method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const out = handler(String(url), method);
    if (out instanceof Error) return Promise.resolve({ ok: false, status: 500, headers, json: async () => ({ error: "boom" }) });
    return Promise.resolve({ ok: true, status: 200, headers, json: async () => out });
  }));
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

const status: PostGameStatus = {
  gameEnded: true, hasScore: true, hasCost: true, allPaid: false, allComplete: false, isParticipant: true,
  isPlayer: true, latestHistoryId: "h1", costCurrency: "EUR", costAmount: 50, hasPendingPastPayments: false,
  mvpEnabled: true, mvpComplete: false, bannerMvpComplete: false, myMvpComplete: false,
  scoreOne: 5, scoreTwo: 3, teamOneName: "Shadow Foxes", teamTwoName: "Blue Lions",
  gamePayments: [
    { eventPlayerId: "ep-ana", name: "Ana", amount: 5, status: "pending", isPayer: false },
    { eventPlayerId: "ep-maria", name: "Maria", amount: 5, status: "paid", isPayer: true },
  ],
  gameConfig: { gameId: "g1", mode: "tracked", payerName: "Maria", payerIsPlayer: true },
  viewerTeam: 0, lastGamePlayerCount: 12,
};
const missing = { ...status, hasScore: false, scoreOne: null, scoreTwo: null };

const mvpTask: RecapTask = { kind: "mvp", needsYou: true };
const payTask: RecapTask = { kind: "pay", needsYou: true, amount: 5, payerName: "Maria", eventPlayerId: "ep-ana", hasPaymentDetails: false };

function props(over: Partial<LastGameRecapProps> = {}): LastGameRecapProps {
  return {
    eventId: "e1", status, expanded: true, canCollapse: false, onToggle: vi.fn(), dateLabel: "Wed 4 Mar",
    role: "played", viewerName: "Ana", onChanged: vi.fn(), summary: "You won · +143 points this season",
    activeSeason: null, rankingOn: true, canViewRanking: true,
    tasks: [mvpTask, payTask], ...over,
  };
}
const show = (over?: Partial<LastGameRecapProps>) => renderWithTheme(<LastGameRecap {...props(over)} />);

describe("LastGameRecap — full card", () => {
  it("shows the date, both teams, the score and one plain sentence", () => {
    show();
    expect(screen.getByText("Last game · Wed 4 Mar")).toBeInTheDocument();
    expect(screen.getByText("Shadow Foxes")).toBeInTheDocument();
    expect(screen.getByText("Blue Lions")).toBeInTheDocument();
    expect(screen.getByTestId("score-one")).toHaveTextContent("5");
    expect(screen.getByTestId("score-two")).toHaveTextContent("3");
    expect(screen.getByText("You won · +143 points this season")).toBeInTheDocument();
  });

  it("is a named region headed by an h2, like every other section of the page", () => {
    show();
    expect(screen.getByRole("region", { name: "Last game · Wed 4 Mar" })).toContainElement(screen.getByRole("heading", { level: 2, name: "Last game · Wed 4 Mar" }));
  });

  it("uses no ranking jargon anywhere on the card", () => {
    const { container } = show();
    expect(container.textContent).not.toMatch(/\bRP\b|\bTier\b|\bCrew\b|Provisional|Wrap it up/);
  });

  it("lists what is left, in order, with named actions — the collector said once, as an action", () => {
    show();
    const rows = screen.getAllByTestId("recap-task");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("Vote for MVP")).toBeInTheDocument();
    expect(within(rows[1]).getByText("You owe €5")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Tell Maria you've sent it")).toBeInTheDocument();
    expect(within(rows[1]).getByRole("button", { name: "I've paid" })).toBeInTheDocument();
    expect(screen.queryByText("Maria is collecting")).toBeNull();
  });

  it("puts the amber dot only on rows that need the viewer", () => {
    show({ tasks: [payTask, { kind: "collect", needsYou: false, paidCount: 2, totalCount: 5, sentCount: 0 }] });
    const rows = screen.getAllByTestId("recap-task");
    expect(within(rows[0]).getByTestId("needs-you-dot")).toBeInTheDocument();
    expect(within(rows[1]).queryByTestId("needs-you-dot")).toBeNull();
  });

  it("links to the game, payments and ranking, each tile saying what it holds", () => {
    show();
    const game = screen.getByRole("link", { name: /Game details/ });
    expect(game).toHaveAttribute("href", "/events/e1/history");
    expect(game).toHaveTextContent("12 played");
    expect(screen.getByRole("link", { name: /Payments/ })).toHaveAttribute("href", "/events/e1/payments");
    expect(screen.getByRole("link", { name: /Payments/ })).toHaveTextContent("1 of 2 paid");
    expect(screen.getByRole("link", { name: /Ranking/ })).toHaveAttribute("href", "/events/e1/rankings");
    expect(screen.queryByRole("link", { name: /Lineup/ })).toBeNull();
  });

  describe("the Ranking tile follows the live Season", () => {
    it("opens the active Season and names it, instead of the Ranking page", () => {
      show({ activeSeason: { id: "s9", name: "Spring Season" } });
      const season = screen.getByRole("link", { name: /Season/ });
      expect(season).toHaveAttribute("href", "/events/e1/seasons/s9");
      expect(season).toHaveTextContent("Spring Season");
      expect(screen.queryByRole("link", { name: /Ranking/ })).toBeNull();
    });

    it("keeps the Ranking tile when no Season is active and rankings are on", () => {
      show();
      expect(screen.getByRole("link", { name: /Ranking/ })).toHaveAttribute("href", "/events/e1/rankings");
    });

    it("shows no ranking tile when there is no Season and rankings are off", () => {
      show({ rankingOn: false });
      expect(screen.queryByRole("link", { name: /Ranking|Season/ })).toBeNull();
    });

    it("does not send a non-manager to the owner-only Ranking page", () => {
      show({ canViewRanking: false });
      expect(screen.queryByRole("link", { name: /Ranking/ })).toBeNull();
    });
  });

  describe("the Ranking tile is where \"+143 points this season\" is explained", () => {
    const moved = { seasonId: "s1", seasonName: "Spring", counted: true, delta: 3, before: 9, after: 12, tierBefore: 2, tierAfter: 2, provisional: false, place: 2, placeBefore: 3, gamesThisSeason: 5, edges: [0, 3, 6, 10, 14, 18] };

    it("says where the game left the viewer — Place and points — on the tile itself", () => {
      show({ status: { ...status, seasonRank: moved } });
      expect(screen.getByRole("link", { name: /Ranking/ })).toHaveTextContent("Place 2 · 12 points");
    });

    it("opens the rank explainer for this game when the viewer's points moved", () => {
      show({ status: { ...status, seasonRank: moved } });
      const href = screen.getByRole("link", { name: /Ranking/ }).getAttribute("href")!;
      const url = new URL(href, "http://x");
      expect(url.pathname).toBe("/events/e1/rank-explainer");
      expect(Object.fromEntries(url.searchParams)).toEqual({ seasonId: "s1", rank: "12", delta: "3", outcome: "1", place: "2" });
    });

    it("still opens the explainer for a player who cannot open the Ranking page", () => {
      show({ status: { ...status, seasonRank: moved }, canViewRanking: false });
      const href = screen.getByRole("link", { name: /Ranking/ }).getAttribute("href")!;
      expect(new URL(href, "http://x").pathname).toBe("/events/e1/rank-explainer");
    });

    it("reads the outcome from the viewer's side: a loss for team two is a 0, a draw is 0.5", () => {
      const { unmount } = show({ status: { ...status, viewerTeam: 1, seasonRank: { ...moved, delta: -12 } } });
      expect(new URL(screen.getByRole("link", { name: /Ranking/ }).getAttribute("href")!, "http://x").searchParams.get("outcome")).toBe("0");
      unmount();
      cleanup();
      show({ status: { ...status, viewerTeam: 0, scoreOne: 3, scoreTwo: 3, seasonRank: { ...moved, delta: 0 } } });
      expect(new URL(screen.getByRole("link", { name: /Ranking/ }).getAttribute("href")!, "http://x").searchParams.get("outcome")).toBe("0.5");
    });

    it("stays on the rankings page when the game did not count for the viewer", () => {
      show({ status: { ...status, seasonRank: { ...moved, counted: false, delta: 0 } } });
      expect(screen.getByRole("link", { name: /Ranking/ })).toHaveAttribute("href", "/events/e1/rankings");
    });

    it("stays on the rankings page for somebody who did not play", () => {
      show({ status: { ...status, viewerTeam: null, seasonRank: null } });
      expect(screen.getByRole("link", { name: /Ranking/ })).toHaveAttribute("href", "/events/e1/rankings");
    });
  });

  describe("the growth prompt at the delight moment (#2381)", () => {
    const lifted = { seasonId: "s1", seasonName: "Spring", counted: true, delta: 3, before: 9, after: 12, tierBefore: 1, tierAfter: 2, provisional: false as const, place: 2, placeBefore: 2, gamesThisSeason: 5, edges: [0, 3, 6, 10, 14, 18] };
    const eligible = { suggestAddGames: true } as const;

    it("sits in the expanded card right after a Tier up, when Home says the viewer is eligible", () => {
      show({ status: { ...status, ...eligible, seasonRank: lifted } });
      const prompt = screen.getByTestId("recap-growth-prompt");
      expect(prompt).toBeInTheDocument();
      expect(prompt).toHaveTextContent(/Add your other games/i);
      expect(screen.getByRole("button", { name: /Add a game/i })).toBeInTheDocument();
    });

    it("also sits there after a Place overtake without a Tier change", () => {
      show({ status: { ...status, ...eligible, seasonRank: { ...lifted, tierBefore: 1, tierAfter: 1, place: 2, placeBefore: 3 } } });
      expect(screen.getByTestId("recap-growth-prompt")).toBeInTheDocument();
    });

    it("stays away when Home did not flag the viewer, even after a lift", () => {
      show({ status: { ...status, seasonRank: lifted } });
      expect(screen.queryByTestId("recap-growth-prompt")).not.toBeInTheDocument();
    });

    it("stays away when the game counted but did not lift the viewer", () => {
      show({ status: { ...status, ...eligible, seasonRank: { ...lifted, place: 2, placeBefore: 2, tierBefore: 1, tierAfter: 1 } } });
      expect(screen.queryByTestId("recap-growth-prompt")).not.toBeInTheDocument();
    });

    it("stays away while the game is unscored, and in the collapsed strip", () => {
      const { unmount } = show({ status: { ...missing, ...eligible, seasonRank: { ...lifted, counted: false } } });
      expect(screen.queryByTestId("recap-growth-prompt")).not.toBeInTheDocument();
      unmount();
      cleanup();
      show({ status: { ...status, ...eligible, seasonRank: lifted }, expanded: false });
      expect(screen.queryByTestId("recap-growth-prompt")).not.toBeInTheDocument();
    });

    it("shares Home's dismiss cooldown, so hiding it here hides it there too", () => {
      show({ status: { ...status, ...eligible, seasonRank: lifted } });
      fireEvent.click(screen.getByRole("button", { name: /Dismiss/i }));
      expect(screen.queryByTestId("recap-growth-prompt")).not.toBeInTheDocument();
      expect(localStorage.getItem("add_games_prompt_dismissed_at")).toBeTruthy();
    });
  });

  it("never writes paid counts as 9/16", () => {
    const { container } = show();
    expect(container.textContent).not.toMatch(/\d+\/\d+/);
  });

  // The tiles' alignment is layout: e2e/event-recap-layout.spec.ts measures it in five locales at 320 and 390px.
  it("gives every link tile a name and a one-line sub that says what it holds", () => {
    show();
    expect(screen.getByRole("link", { name: "Game details 12 played" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Payments 1 of 2 paid" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ranking this season" })).toBeInTheDocument();
  });

  it("hides the payments link when no cost exists", () => {
    show({ status: { ...status, hasCost: false, gamePayments: null }, tasks: [] });
    expect(screen.queryByRole("link", { name: /Payments/ })).toBeNull();
  });

  it("says all done to a player with nothing left and the score in", () => {
    show({ tasks: [] });
    expect(screen.getByText("All done")).toBeInTheDocument();
  });

  it("does not say all done to an admin who did not play and has nothing assigned", () => {
    show({ tasks: [], role: "absent" });
    expect(screen.queryByText("All done")).toBeNull();
  });

  it("asks a signed-out viewer to sign in instead of listing tasks", () => {
    show({ role: "signedOut", viewerName: null, tasks: [] });
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByText("Sign in to vote and see what you owe")).toBeInTheDocument();
    expect(screen.queryByTestId("recap-task")).toBeNull();
    expect(screen.queryByText("All done")).toBeNull();
  });

  it("says a missing score once: dashes and one sentence for someone who cannot add it", () => {
    show({ status: missing, summary: "No score yet", tasks: [], role: "absent" });
    expect(screen.getByTestId("score-one")).toHaveTextContent("–");
    expect(screen.getAllByText("No score yet")).toHaveLength(1);
    expect(screen.queryByText(/Someone who played/)).toBeNull();
    expect(screen.queryByText(/Add it so everyone sees it/)).toBeNull();
  });

  it("lets the add-score row carry the sentence for someone who can add it", () => {
    show({ status: missing, summary: "No score yet", tasks: [{ kind: "addScore", needsYou: true, inline: true }] });
    expect(screen.getByText("No score yet. Add it so everyone sees it.")).toBeInTheDocument();
    expect(screen.queryByText("No score yet")).toBeNull();
  });
});

describe("LastGameRecap — MVP result", () => {
  it("shows who won MVP, with a trophy and a spoken label, once voting has closed", async () => {
    stubFetch(() => ({ isVotingOpen: false, mvp: [{ playerId: "p1", playerName: "Rui", voteCount: 4 }] }));
    show({ tasks: [] });
    const line = await screen.findByTestId("recap-mvp-result");
    expect(line).toHaveTextContent("MVP: Rui");
    expect(line).toHaveAttribute("aria-label", "Most valuable player: Rui");
    expect(line.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("names everybody on a tie", async () => {
    stubFetch(() => ({ isVotingOpen: false, mvp: [{ playerName: "Rui" }, { playerName: "Bia" }] }));
    show({ tasks: [] });
    expect(await screen.findByTestId("recap-mvp-result")).toHaveTextContent("MVP: Rui, Bia");
  });

  it("says nothing while voting is still open, or when nobody voted", async () => {
    stubFetch(() => ({ isVotingOpen: true, mvp: [{ playerName: "Rui" }] }));
    show({ tasks: [] });
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(screen.queryByTestId("recap-mvp-result")).toBeNull();
    cleanup();
    stubFetch(() => ({ isVotingOpen: false, mvp: null }));
    show({ tasks: [] });
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(screen.queryByTestId("recap-mvp-result")).toBeNull();
  });

  it("asks nothing of the server while the card is a strip, or when MVP is off", async () => {
    stubFetch(() => ({ isVotingOpen: false, mvp: [{ playerName: "Rui" }] }));
    show({ expanded: false, tasks: [] });
    cleanup();
    show({ status: { ...status, mvpEnabled: false }, tasks: [] });
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toHaveLength(0);
  });
});

describe("LastGameRecap — strip and toggle", () => {
  it("collapses to a one-line strip: the result, the date and the sentence, with the details hidden from assistive tech", () => {
    show({ expanded: false, outcome: "You won" });
    const toggle = screen.getByRole("button", { name: "Show details of the last game" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "I've paid" })).toBeNull(); // inert + aria-hidden, still in the DOM so it can animate open
    expect(screen.getByTestId("score-one")).toHaveTextContent("5"); // the same element, resized
    expect(screen.getByTestId("recap-header-label")).toHaveTextContent(/^Last game · Wed 4 Mar$/); // a quiet caption …
    expect(screen.getByTestId("recap-strip-outcome")).toHaveTextContent(/^You won$/); // … and the outcome in its own line, not dot-joined onto it
  });

  it("opens from the strip with the toggle, and by tapping the scoreboard", () => {
    const onToggle = vi.fn();
    show({ expanded: false, onToggle });
    fireEvent.click(screen.getByRole("button", { name: "Show details of the last game" }));
    fireEvent.click(screen.getByTestId("recap-scoreboard"));
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it("offers Hide only when the viewer has nothing left to do", () => {
    show({ canCollapse: false });
    expect(screen.queryByRole("button", { name: "Hide details of the last game" })).toBeNull();
    cleanup();
    show({ canCollapse: true, tasks: [] });
    expect(screen.getByRole("button", { name: "Hide details of the last game" })).toHaveAttribute("aria-expanded", "true");
  });

  it("does not collapse by tapping the scoreboard while expanded", () => {
    const onToggle = vi.fn();
    show({ expanded: true, canCollapse: true, onToggle });
    fireEvent.click(screen.getByTestId("recap-scoreboard"));
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("switches its motion off for people who ask for less", () => {
    show({ expanded: false });
    const details = document.getElementById("recap-details-e1")!;
    expect(cssFor(details)).toMatch(/prefers-reduced-motion: reduce[\s\S]*transition:\s*none/);
  });
});

describe("LastGameRecap — actions", () => {
  it("I've paid hides the row at once, says what happened and refreshes", async () => {
    stubFetch();
    const onChanged = vi.fn();
    show({ onChanged });
    fireEvent.click(screen.getByRole("button", { name: "I've paid" }));
    expect(screen.getByText("You said you paid €5 · waiting for Maria")).toBeInTheDocument();
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(calls.find((c) => c.method === "POST")).toMatchObject({
      url: "/api/events/e1/payments/settlement/self-report",
      body: { gameId: "g1", eventPlayerId: "ep-ana" },
    });
  });

  it("I've paid failing puts the row back and says what happened", async () => {
    stubFetch(() => new Error("x"));
    const onRollback = vi.fn();
    show({ onRollback, onOptimistic: vi.fn() });
    fireEvent.click(screen.getByRole("button", { name: "I've paid" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Couldn't send that. Try again."));
    expect(onRollback).toHaveBeenCalledWith("paidIds");
    expect(screen.queryByText("You said you paid €5 · waiting for Maria")).toBeNull();
  });

  it("offers How to pay only when the collector has details to show", () => {
    show();
    expect(screen.queryByRole("link", { name: "How to pay" })).toBeNull();
    cleanup();
    show({ tasks: [{ ...payTask, hasPaymentDetails: true }] });
    expect(screen.getByRole("link", { name: "How to pay" })).toHaveAttribute("href", "/events/e1/payments");
  });

  it("the collector's row says how many paid, with no money sum, and links to who owes", () => {
    show({ role: "played", tasks: [{ kind: "collect", needsYou: false, paidCount: 2, totalCount: 5, sentCount: 0 }] });
    expect(screen.getByText("You're collecting")).toBeInTheDocument();
    expect(screen.getByText("2 of 5 paid")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See who owes" })).toHaveAttribute("href", "/events/e1/payments");
  });

  it("tells the collector how many are waiting for their OK", () => {
    show({ tasks: [{ kind: "collect", needsYou: true, paidCount: 2, totalCount: 5, sentCount: 1 }] });
    expect(screen.getByText("2 of 5 paid · 1 waiting for you")).toBeInTheDocument();
    expect(screen.getByTestId("needs-you-dot")).toBeInTheDocument();
  });

  it("opens the MVP picker inline from the Vote toggle", async () => {
    stubFetch(() => ({ isVotingOpen: true, hasVoted: false, participants: [{ id: "p1", name: "Rui", voteCount: 0 }, { id: "p2", name: "Ana", voteCount: 0 }] }));
    show();
    fireEvent.click(screen.getByRole("button", { name: "Vote" }));
    expect(await screen.findByRole("radio", { name: "Rui" })).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Ana" })).toBeNull(); // cannot vote for yourself
  });

  it("does not offer the viewer's linked roster name either", async () => {
    stubFetch(() => ({ participants: [{ id: "p1", name: "Rui", voteCount: 0 }, { id: "p2", name: "Ana B", voteCount: 0 }] }));
    show({ viewerName: "anab99", viewerNames: ["anab99", "Ana B"] });
    fireEvent.click(screen.getByRole("button", { name: "Vote" }));
    expect(await screen.findByRole("radio", { name: "Rui" })).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Ana B" })).toBeNull();
  });

  it("a vote hides the row at once and a refused vote brings the picker back with the pick and an error", async () => {
    let fail = true;
    stubFetch((_u, method) => (method === "POST" && fail ? new Error("x") : { participants: [{ id: "p1", name: "Rui", voteCount: 0 }, { id: "p2", name: "Bia", voteCount: 0 }] }));
    const onRollback = vi.fn();
    show({ tasks: [mvpTask], onRollback, onOptimistic: vi.fn() });
    fireEvent.click(screen.getByRole("button", { name: "Vote" }));
    fireEvent.click(await screen.findByRole("radio", { name: "Bia" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm vote" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save your vote. Try again.");
    expect(onRollback).toHaveBeenCalledWith("voted");
    expect(await screen.findByRole("radio", { name: "Bia" })).toBeChecked();
    fail = false;
  });

  it("add-score opens the steppers in place of the scoreboard when a history row exists", () => {
    show({ status: missing, tasks: [{ kind: "addScore", needsYou: true, inline: true }], summary: "No score yet" });
    fireEvent.click(screen.getByRole("button", { name: "Add score" }));
    expect(screen.getByRole("button", { name: "One more for Shadow Foxes" })).toBeInTheDocument();
    // team names and numbers are said once: the steppers ARE the scoreboard now
    expect(screen.getAllByText("Shadow Foxes")).toHaveLength(1);
    expect(screen.queryByTestId("score-one")).toBeNull();
    expect(screen.getByRole("button", { name: "Add score" })).toHaveAttribute("aria-expanded", "true");
  });

  it("saving the score shows it at once, without asking for it again, and rolls back on error", async () => {
    stubFetch(() => new Error("x"));
    const onOptimistic = vi.fn();
    const onRollback = vi.fn();
    show({ status: missing, tasks: [{ kind: "addScore", needsYou: true, inline: true }], autoOpenScore: true, onOptimistic, onRollback });
    fireEvent.click(screen.getByRole("button", { name: "One more for Blue Lions" }));
    fireEvent.click(screen.getByRole("button", { name: "Save score" }));
    expect(onOptimistic).toHaveBeenCalledWith({ score: [0, 1] });
    expect(screen.getByText("Score saved")).toBeInTheDocument();
    await waitFor(() => expect(onRollback).toHaveBeenCalledWith("score"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save the score. Check your connection and try again.");
    expect(screen.queryByText("Score saved")).toBeNull();
    // the numbers the viewer typed are still there
    expect(screen.getAllByText("1")).toHaveLength(1);
  });

  it("an ended one-off with no history row saves its first score on the live game", async () => {
    stubFetch();
    const onChanged = vi.fn();
    show({
      status: { ...missing, latestHistoryId: null, pendingGameId: "game-9" }, onChanged,
      tasks: [{ kind: "addScore", needsYou: true, inline: true }], autoOpenScore: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "One more for Shadow Foxes" }));
    fireEvent.click(screen.getByRole("button", { name: "Save score" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(calls.find((c) => c.method === "PATCH")).toMatchObject({ url: "/api/events/e1/history/game-9", body: { scoreOne: 1, scoreTwo: 0 } });
  });

  it("add-score falls back to History when the score cannot be saved in place", () => {
    show({ status: missing, tasks: [{ kind: "addScore", needsYou: true, inline: false }], summary: "No score yet" });
    expect(screen.getByRole("link", { name: "Open history" })).toHaveAttribute("href", "/events/e1/history");
  });

  it("opens the steppers straight away for the add-score deep link, with focus on the first one", () => {
    show({ status: missing, tasks: [{ kind: "addScore", needsYou: true, inline: true }], autoOpenScore: true });
    expect(screen.getByRole("button", { name: "One less for Shadow Foxes" })).toHaveFocus();
  });

  it("buzzes once for a finished task, and does not break where vibration is missing", async () => {
    const setVibrate = (value: unknown) => Object.defineProperty(navigator, "vibrate", { configurable: true, writable: true, value });
    stubFetch();
    const vibrate = vi.fn();
    setVibrate(vibrate);
    show();
    fireEvent.click(screen.getByRole("button", { name: "I've paid" }));
    await waitFor(() => expect(vibrate).toHaveBeenCalledTimes(1));
    expect(vibrate).toHaveBeenCalledWith(10);
    cleanup();
    setVibrate(undefined);
    show();
    expect(() => fireEvent.click(screen.getByRole("button", { name: "I've paid" }))).not.toThrow();
    cleanup();
    setVibrate(() => { throw new Error("blocked"); });
    show();
    expect(() => fireEvent.click(screen.getByRole("button", { name: "I've paid" }))).not.toThrow();
    delete navigator.vibrate;
  });
});

describe("LastGameRecap — one press and focus style for every tappable", () => {
  it("gives every button and link on the card the focus ring and the press feedback", () => {
    show({ role: "played", tasks: [mvpTask, { ...payTask, hasPaymentDetails: true }, { kind: "collect", needsYou: false, paidCount: 1, totalCount: 2, sentCount: 0 }] });
    const tappables = [...document.querySelectorAll<HTMLElement>("a[href], button")].filter((el) => !el.closest("[inert]"));
    expect(tappables.length).toBeGreaterThanOrEqual(6);
    for (const el of tappables) {
      const css = cssFor(el);
      expect(css, el.textContent ?? el.getAttribute("aria-label") ?? "").toMatch(/:focus-visible/);
    }
    for (const el of document.querySelectorAll<HTMLElement>("button, a[href].MuiButton-root")) {
      if (el.closest("[inert]")) continue;
      expect(cssFor(el)).toMatch(/scale\(0?\.98\)/);
    }
  });

  it("makes the main actions 48px or taller", () => {
    show();
    for (const name of ["I've paid", "Vote"]) {
      expect(cssFor(screen.getByRole("button", { name }))).toMatch(/min-height:\s*48px/);
    }
  });
});

describe("LastGameRecap — share the result", () => {
  it("offers a share tile once there is a score, and sends the result to WhatsApp", async () => {
    const open = vi.fn();
    vi.stubGlobal("open", open);
    show();
    const tile = screen.getByTestId("recap-share-result");
    expect(tile).toBeInTheDocument();
    fireEvent.click(tile);
    await waitFor(() => expect(open).toHaveBeenCalled());
    const [url] = open.mock.calls[0] as unknown as [string];
    expect(url.startsWith("https://wa.me/?text=")).toBe(true);
    expect(decodeURIComponent(url)).toContain("Shadow Foxes 5–3 Blue Lions");
  });

  it("opens the share target even when the counting POST never resolves", async () => {
    const open = vi.fn();
    vi.stubGlobal("open", open);
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    show();
    fireEvent.click(screen.getByTestId("recap-share-result"));
    await waitFor(() => expect(open).toHaveBeenCalled());
  });

  it("does not count a share whose WhatsApp popup was blocked, but copies the result with visible feedback", async () => {
    const fetchFn = vi.fn(() => Promise.resolve({ ok: true, status: 204, headers, json: async () => ({}) }));
    vi.stubGlobal("fetch", fetchFn);
    vi.stubGlobal("open", vi.fn(() => null));
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    show();
    fireEvent.click(screen.getByTestId("recap-share-result"));
    // The tap is never dead: the result text lands on the clipboard…
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(String(writeText.mock.calls[0][0])).toContain("Shadow Foxes 5–3 Blue Lions");
    // …the tile says so…
    expect(await screen.findByText("Link copied to clipboard!")).toBeInTheDocument();
    // …and nothing was counted.
    await new Promise((r) => setTimeout(r, 50));
    expect(fetchFn.mock.calls.some(([u]) => String(u).includes("/share"))).toBe(false);
  });

  it("shows copy-failed feedback, never a false copied claim, when the clipboard write rejects", async () => {
    const fetchFn = vi.fn(() => Promise.resolve({ ok: true, status: 204, headers, json: async () => ({}) }));
    vi.stubGlobal("fetch", fetchFn);
    vi.stubGlobal("open", vi.fn(() => null));
    Object.assign(navigator, { clipboard: { writeText: vi.fn(() => Promise.reject(new Error("denied"))) } });
    show();
    fireEvent.click(screen.getByTestId("recap-share-result"));
    expect(await screen.findByText(/Couldn't copy the link/)).toBeInTheDocument();
    expect(screen.queryByText("Link copied to clipboard!")).not.toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    expect(fetchFn.mock.calls.some(([u]) => String(u).includes("/share"))).toBe(false);
  });

  it("wraps the links row to two rows at phone width when the share tile makes four", () => {
    show();
    const css = cssFor(screen.getByTestId("recap-links"));
    expect(css).toMatch(/repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  });

  it("hides the share tile while the game has no score", () => {
    show({ status: missing, tasks: [] });
    expect(screen.queryByTestId("recap-share-result")).not.toBeInTheDocument();
  });
});
