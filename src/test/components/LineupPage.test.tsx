import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, cleanup, waitFor, fireEvent, act, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import LineupPage from "~/components/LineupPage";
import { fakeServer, makeEvent, respond, type Row } from "./eventPageHarness";
import { cssFor } from "../emotionCss";

const mockSession = { data: { user: { id: "owner-9", name: "Sam" } } as { user: { id: string; name: string } } | null, isPending: false, refetch: vi.fn() };
vi.mock("~/lib/auth.client", () => ({ useSession: () => mockSession, signOut: vi.fn() }));

const players: Row[] = [
  { id: "a", name: "Ana", userId: null }, { id: "b", name: "Beto", userId: "u-b" },
  { id: "c", name: "Cris", userId: null }, { id: "d", name: "Duda", userId: null },
];
let server: ReturnType<typeof fakeServer>;
function renderPage(over: Record<string, unknown> = {}, setup?: (s: ReturnType<typeof fakeServer>) => void) {
  server = fakeServer(makeEvent({ maxPlayers: 3, players: players.map((p) => ({ ...p })), ...over }));
  setup?.(server);
  server.install();
  return renderWithTheme(<LineupPage eventId="evt-1" />);
}
const applyOrder = (s: ReturnType<typeof fakeServer>, playerIds: string[]) => {
  s.state.event.players = playerIds.map((id) => s.state.event.players.find((p: Row) => p.id === id));
};
/** The server's exact-set contract: a reorder PUT must name exactly the players the server has now. */
const onExactPut = (s: ReturnType<typeof fakeServer>) => s.on("PUT", "/reorder-players", (c) => {
  const ids = c.body?.playerIds as string[];
  const current = s.state.event.players.map((p: Row) => p.id);
  if (ids.length !== current.length || !current.every((id: string) => ids.includes(id))) {
    return respond(400, { error: "playerIds must contain exactly the current players." });
  }
  applyOrder(s, ids);
  return { ok: true };
});
const rosterOrder = () => screen.getAllByRole("listitem").map((li) =>
  within(li).getByRole("button", { name: /^Move .+ up$/ }).getAttribute("aria-label")?.replace(/^Move (.+) up$/, "$1"));

beforeEach(() => { mockSession.data = { user: { id: "owner-9", name: "Sam" } }; });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Manage lineup — who may open it", () => {
  it("tells a signed-out visitor to sign in as the organizer and shows no list", async () => {
    mockSession.data = null;
    renderPage();
    expect(await screen.findByText("Only the organizer can manage the lineup.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in as the organizer to manage the lineup." })).toBeInTheDocument();
    expect(screen.queryByText(/Ana/)).not.toBeInTheDocument();
  });

  it("tells a player it is the organizer's page", async () => {
    mockSession.data = { user: { id: "u-b", name: "Beto" } };
    renderPage();
    expect(await screen.findByText("Only the organizer can manage the lineup.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove/ })).not.toBeInTheDocument();
  });

  it("opens for the owner and for an event admin", async () => {
    renderPage();
    expect(await screen.findByRole("heading", { level: 1, name: "Manage lineup" })).toBeInTheDocument();
    expect(await screen.findByText(/Ana/)).toBeInTheDocument();
    cleanup();
    mockSession.data = { user: { id: "someone", name: "Admin" } };
    renderPage({ isAdmin: true });
    expect(await screen.findByText(/Ana/)).toBeInTheDocument();
  });

  it("links back to the game", async () => {
    renderPage();
    expect(await screen.findByRole("link", { name: "Back to game" })).toHaveAttribute("href", "/events/evt-1");
  });
});

describe("Manage lineup — the order", () => {
  it("numbers the players and the bench separately", async () => {
    renderPage();
    expect(await screen.findByText("1. Ana")).toBeInTheDocument();
    expect(screen.getByText("3. Cris")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Playing (3 of 3)" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Bench (1)" })).toBeInTheDocument();
    expect(screen.getByText("1. Duda")).toBeInTheDocument();
  });

  it("moves a player with the arrows, which is the keyboard and screen-reader way", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Move Beto up" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(1));
    expect(server.sent("PUT", "/reorder-players")[0].body).toEqual({ playerIds: ["b", "a", "c", "d"] });
    expect(screen.getByRole("button", { name: "Move Ana up" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move Duda down" })).toBeDisabled();
  });

  it("moves a player by dragging", async () => {
    renderPage();
    const rows = (await screen.findAllByRole("listitem"));
    fireEvent.dragStart(rows[0]);
    fireEvent.dragOver(rows[2]);
    fireEvent.drop(rows[2]);
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(1));
    expect(server.sent("PUT", "/reorder-players")[0].body).toEqual({ playerIds: ["b", "c", "a", "d"] });
  });

  it("says a failed reorder in plain words and reads the list again", async () => {
    const user = userEvent.setup();
    renderPage({}, (s) => s.on("PUT", "/reorder-players", () => respond(400, { error: "playerIds must contain exactly the current players." })));
    await user.click(await screen.findByRole("button", { name: "Move Beto up" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save the change. Check your connection and try again.");
    expect(screen.queryByText(/playerIds/)).not.toBeInTheDocument();
    await waitFor(() => expect(server.sent("GET", "/api/events/evt-1").length).toBeGreaterThan(1));
  });

  it("goes back to sign-up order only after asking", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Reset order to sign-up order" }));
    expect(await screen.findByRole("dialog", { name: "Back to sign-up order?" })).toBeInTheDocument();
    expect(server.sent("POST", "/reset-player-order")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Keep my order" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(server.sent("POST", "/reset-player-order")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Reset order to sign-up order" }));
    await user.click(await screen.findByRole("button", { name: "Reset order" }));
    await waitFor(() => expect(server.sent("POST", "/reset-player-order")).toHaveLength(1));
  });

  it("offers Undo after a reset, which puts back the order that was there", async () => {
    const user = userEvent.setup();
    renderPage({}, (s) => {
      s.on("POST", "/reset-player-order", () => { s.state.event.players = [...players.map((p) => ({ ...p }))]; return { ok: true }; });
      s.on("PUT", "/reorder-players", (c) => { s.state.event.players = (c.body?.playerIds as string[]).map((id) => s.state.event.players.find((p: Row) => p.id === id)); return { ok: true }; });
    });
    await user.click(await screen.findByRole("button", { name: "Move Beto up" }));
    await waitFor(() => expect(screen.getByText("1. Beto")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Reset order to sign-up order" }));
    await user.click(await screen.findByRole("button", { name: "Reset order" }));
    const toast = await screen.findByTestId("undo-toast");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toast).toHaveTextContent("Order reset");
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players")[1].body).toEqual({ playerIds: ["b", "a", "c", "d"] });
    expect(screen.queryByTestId("undo-toast")).not.toBeInTheDocument();
  });

  it("keeps the reset Undo with no error when the confirmatory read after a successful reset fails", async () => {
    const user = userEvent.setup();
    let failNextRead = false;
    renderPage({}, (s) => {
      s.on("POST", "/reset-player-order", () => { failNextRead = true; s.state.event.players = [...players.map((p) => ({ ...p }))]; return { ok: true }; });
      s.on("PUT", "/reorder-players", (c) => { applyOrder(s, c.body?.playerIds as string[]); return { ok: true }; });
      s.on("GET", "/api/events/evt-1", () => {
        if (failNextRead) { failNextRead = false; return respond(500, { error: "x" }); }
        return s.state.event;
      });
    });
    await user.click(await screen.findByRole("button", { name: "Move Beto up" }));
    await waitFor(() => expect(screen.getByText("1. Beto")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Reset order to sign-up order" }));
    await user.click(await screen.findByRole("button", { name: "Reset order" }));
    const toast = await screen.findByTestId("undo-toast");
    expect(toast).toHaveTextContent("Order reset");
    await waitFor(() => expect(rosterOrder()).toEqual(["Ana", "Beto", "Cris", "Duda"]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players")[1].body).toEqual({ playerIds: ["b", "a", "c", "d"] });
    await waitFor(() => expect(rosterOrder()).toEqual(["Beto", "Ana", "Cris", "Duda"]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the reset Undo with no error when the confirmatory read after a successful reset has no players", async () => {
    const user = userEvent.setup();
    let stripNextRead = false;
    renderPage({}, (s) => {
      s.on("POST", "/reset-player-order", () => { stripNextRead = true; s.state.event.players = [...players.map((p) => ({ ...p }))]; return { ok: true }; });
      s.on("PUT", "/reorder-players", (c) => { applyOrder(s, c.body?.playerIds as string[]); return { ok: true }; });
      s.on("GET", "/api/events/evt-1", () => {
        if (stripNextRead) { stripNextRead = false; return { ...s.state.event, players: undefined }; }
        return s.state.event;
      });
    });
    await user.click(await screen.findByRole("button", { name: "Move Beto up" }));
    await waitFor(() => expect(screen.getByText("1. Beto")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Reset order to sign-up order" }));
    await user.click(await screen.findByRole("button", { name: "Reset order" }));
    const toast = await screen.findByTestId("undo-toast");
    expect(toast).toHaveTextContent("Order reset");
    await waitFor(() => expect(rosterOrder()).toEqual(["Ana", "Beto", "Cris", "Duda"]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players")[1].body).toEqual({ playerIds: ["b", "a", "c", "d"] });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says a failed reset in plain words and offers no Undo", async () => {
    const user = userEvent.setup();
    renderPage({}, (s) => {
      s.on("POST", "/reset-player-order", () => respond(500, { error: "x" }));
      s.on("PUT", "/reorder-players", (c) => { applyOrder(s, c.body?.playerIds as string[]); return { ok: true }; });
    });
    await user.click(await screen.findByRole("button", { name: "Move Beto up" }));
    await waitFor(() => expect(screen.getByText("1. Beto")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Reset order to sign-up order" }));
    await user.click(await screen.findByRole("button", { name: "Reset order" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save the change. Check your connection and try again.");
    expect(rosterOrder()).toEqual(["Beto", "Ana", "Cris", "Duda"]);
    expect(screen.queryByTestId("undo-toast")).not.toBeInTheDocument();
  });

  it("never shows a reset Undo after the order changed while the reset was saving", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    renderPage({}, (s) => {
      s.on("POST", "/reset-player-order", async () => {
        await gate;
        s.state.event.players = [...players.map((p) => ({ ...p }))];
        return { ok: true };
      });
      s.on("PUT", "/reorder-players", (c) => { applyOrder(s, c.body?.playerIds as string[]); return { ok: true }; });
    });
    await user.click(await screen.findByRole("button", { name: "Reset order to sign-up order" }));
    await user.click(await screen.findByRole("button", { name: "Reset order" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Move Beto up" }));
    release();
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(1));
    expect(server.sent("PUT", "/reorder-players")[0].body).toEqual({ playerIds: ["b", "a", "c", "d"] });
    await waitFor(() => expect(rosterOrder()).toEqual(["Beto", "Ana", "Cris", "Duda"]));
    expect(screen.queryByTestId("undo-toast")).not.toBeInTheDocument();
  });
});

describe("Manage lineup — swap, and Undo", () => {
  it("swaps a player across the split and offers Undo", async () => {
    const user = userEvent.setup();
    renderPage({}, (s) => s.on("PUT", "/reorder-players", (c) => { applyOrder(s, c.body?.playerIds as string[]); return { ok: true }; }));
    await user.click(await screen.findByRole("button", { name: "Swap Ana with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Duda" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(1));
    expect(server.sent("PUT", "/reorder-players")[0].body).toEqual({ playerIds: ["d", "b", "c", "a"] });
    expect(rosterOrder()).toEqual(["Duda", "Beto", "Cris", "Ana"]);
    const toast = await screen.findByTestId("undo-toast");
    expect(toast).toHaveTextContent("Players swapped");
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players")[1].body).toEqual({ playerIds: ["a", "b", "c", "d"] });
    await waitFor(() => expect(rosterOrder()).toEqual(["Ana", "Beto", "Cris", "Duda"]));
    expect(screen.queryByTestId("undo-toast")).not.toBeInTheDocument();
  });

  it("does not offer a player as their own swap partner", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Swap Ana with another player" }));
    expect(await screen.findByRole("menuitem", { name: "Swap with Beto" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Swap with Ana" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("menuitem")).toHaveLength(3);
  });

  it("says a failed swap in plain words and offers no Undo", async () => {
    const user = userEvent.setup();
    renderPage({}, (s) => s.on("PUT", "/reorder-players", () => respond(400, { error: "playerIds must contain exactly the current players." })));
    await user.click(await screen.findByRole("button", { name: "Swap Ana with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Duda" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save the change. Check your connection and try again.");
    await waitFor(() => expect(rosterOrder()).toEqual(["Ana", "Beto", "Cris", "Duda"]));
    expect(screen.queryByTestId("undo-toast")).not.toBeInTheDocument();
  });

  it("shows two quick swaps at once, saves them in order, and undoes only the last one", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    renderPage({}, (s) => s.on("PUT", "/reorder-players", async (c) => {
      await gate;
      applyOrder(s, c.body?.playerIds as string[]);
      return { ok: true };
    }));
    await user.click(await screen.findByRole("button", { name: "Swap Ana with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Duda" }));
    expect(rosterOrder()).toEqual(["Duda", "Beto", "Cris", "Ana"]);
    await user.click(screen.getByRole("button", { name: "Swap Beto with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Cris" }));
    expect(rosterOrder()).toEqual(["Duda", "Cris", "Beto", "Ana"]);
    expect(screen.queryByTestId("undo-toast")).not.toBeInTheDocument();
    release();
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players").map((c) => c.body?.playerIds)).toEqual([
      ["d", "b", "c", "a"],
      ["d", "c", "b", "a"],
    ]);
    const toast = await screen.findByTestId("undo-toast");
    expect(toast).toHaveTextContent("Players swapped");
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(3));
    expect(server.sent("PUT", "/reorder-players")[2].body).toEqual({ playerIds: ["d", "b", "c", "a"] });
    await waitFor(() => expect(rosterOrder()).toEqual(["Duda", "Beto", "Cris", "Ana"]));
  });

  it("recomputes a queued swap after the first one fails, clears the error, and undoes to the last confirmed order", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let first = true;
    renderPage({}, (s) => s.on("PUT", "/reorder-players", async (c) => {
      await gate;
      if (first) { first = false; return respond(400, { error: "playerIds must contain exactly the current players." }); }
      applyOrder(s, c.body?.playerIds as string[]);
      return { ok: true };
    }));
    await user.click(await screen.findByRole("button", { name: "Swap Ana with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Duda" }));
    await user.click(screen.getByRole("button", { name: "Swap Beto with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Cris" }));
    release();
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players").map((c) => c.body?.playerIds)).toEqual([
      ["d", "b", "c", "a"],
      ["a", "c", "b", "d"],
    ]);
    await waitFor(() => expect(rosterOrder()).toEqual(["Ana", "Cris", "Beto", "Duda"]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const toast = await screen.findByTestId("undo-toast");
    expect(toast).toHaveTextContent("Players swapped");
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(3));
    expect(server.sent("PUT", "/reorder-players")[2].body).toEqual({ playerIds: ["a", "b", "c", "d"] });
    await waitFor(() => expect(rosterOrder()).toEqual(["Ana", "Beto", "Cris", "Duda"]));
  });

  it("drops the swap Undo once the order changes again", async () => {
    const user = userEvent.setup();
    renderPage({}, (s) => s.on("PUT", "/reorder-players", (c) => { applyOrder(s, c.body?.playerIds as string[]); return { ok: true }; }));
    await user.click(await screen.findByRole("button", { name: "Swap Ana with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Duda" }));
    expect(await screen.findByTestId("undo-toast")).toHaveTextContent("Players swapped");
    await user.click(screen.getByRole("button", { name: "Move Beto up" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players")[1].body).toEqual({ playerIds: ["b", "d", "c", "a"] });
    expect(screen.queryByTestId("undo-toast")).not.toBeInTheDocument();
    expect(rosterOrder()).toEqual(["Beto", "Duda", "Cris", "Ana"]);
  });

  it("drops the swap Undo when a player is removed, so Undo only restores the removal", async () => {
    const user = userEvent.setup();
    const undo = { name: "Ana", order: 3, userId: null, removedAt: Date.now() };
    renderPage({}, (s) => {
      s.on("PUT", "/reorder-players", (c) => { applyOrder(s, c.body?.playerIds as string[]); return { ok: true }; });
      s.on("DELETE", "/players", (c) => {
        s.state.event.players = s.state.event.players.filter((p: Row) => p.id !== c.body?.playerId);
        return { ok: true, undo };
      });
      s.on("POST", "/undo-remove", () => ({ ok: true }));
    });
    await user.click(await screen.findByRole("button", { name: "Swap Ana with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Duda" }));
    expect(await screen.findByTestId("undo-toast")).toHaveTextContent("Players swapped");
    await user.click(screen.getByRole("button", { name: "Remove Ana" }));
    const toast = await screen.findByTestId("undo-toast");
    expect(toast).toHaveTextContent("Ana removed");
    expect(toast).not.toHaveTextContent("Players swapped");
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("POST", "/undo-remove")).toHaveLength(1));
    expect(server.sent("PUT", "/reorder-players")).toHaveLength(1);
    expect(screen.queryByTestId("undo-toast")).not.toBeInTheDocument();
  });

  it("dismisses a removal Undo when a later swap saves, so only one Undo is live", async () => {
    const user = userEvent.setup();
    const undo = { name: "Ana", order: 0, userId: null, removedAt: Date.now() };
    renderPage({}, (s) => {
      onExactPut(s);
      s.on("DELETE", "/players", (c) => {
        s.state.event.players = s.state.event.players.filter((p: Row) => p.id !== c.body?.playerId);
        return { ok: true, undo };
      });
      s.on("POST", "/undo-remove", () => ({ ok: true }));
    });
    await user.click(await screen.findByRole("button", { name: "Remove Ana" }));
    expect(await screen.findByTestId("undo-toast")).toHaveTextContent("Ana removed");
    await user.click(screen.getByRole("button", { name: "Swap Beto with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Duda" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(1));
    expect(server.sent("PUT", "/reorder-players")[0].body).toEqual({ playerIds: ["d", "c", "b"] });
    await waitFor(() => expect(screen.getAllByTestId("undo-toast")).toHaveLength(1));
    const toast = screen.getByTestId("undo-toast");
    expect(toast).toHaveTextContent("Players swapped");
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players")[1].body).toEqual({ playerIds: ["b", "c", "d"] });
    expect(server.sent("POST", "/undo-remove")).toHaveLength(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await waitFor(() => expect(rosterOrder()).toEqual(["Beto", "Cris", "Duda"]));
  });

  it("does not restore a removal Undo when its DELETE settles after a swap", async () => {
    const user = userEvent.setup();
    let releaseDelete!: () => void;
    const deleteGate = new Promise<void>((resolve) => { releaseDelete = resolve; });
    renderPage({}, (s) => {
      onExactPut(s);
      s.on("DELETE", "/players", async (c) => {
        s.state.event.players = s.state.event.players.filter((p: Row) => p.id !== c.body?.playerId);
        await deleteGate;
        return { ok: true, undo: { name: "Ana", order: 0, userId: null, removedAt: Date.now() } };
      });
    });

    await user.click(await screen.findByRole("button", { name: "Remove Ana" }));
    await user.click(screen.getByRole("button", { name: "Swap Beto with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Duda" }));
    expect(await screen.findByTestId("undo-toast")).toHaveTextContent("Players swapped");

    await act(async () => { releaseDelete(); });
    expect(screen.getAllByTestId("undo-toast")).toHaveLength(1);
    const toast = screen.getByTestId("undo-toast");
    expect(toast).toHaveTextContent("Players swapped");
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players")[1].body).toEqual({ playerIds: ["b", "c", "d"] });
    expect(server.sent("POST", "/undo-remove")).toHaveLength(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("dismisses a removal Undo when a later reset saves, so only one Undo is live", async () => {
    const user = userEvent.setup();
    const undo = { name: "Ana", order: 0, userId: null, removedAt: Date.now() };
    renderPage({}, (s) => {
      onExactPut(s);
      s.on("DELETE", "/players", (c) => {
        s.state.event.players = s.state.event.players.filter((p: Row) => p.id !== c.body?.playerId);
        return { ok: true, undo };
      });
      s.on("POST", "/reset-player-order", () => {
        const byId = new Map(s.state.event.players.map((p: Row) => [p.id, p]));
        s.state.event.players = players.map((p) => byId.get(p.id)).filter((p): p is Row => !!p);
        return { ok: true };
      });
      s.on("POST", "/undo-remove", () => ({ ok: true }));
    });
    await user.click(await screen.findByRole("button", { name: "Remove Ana" }));
    expect(await screen.findByTestId("undo-toast")).toHaveTextContent("Ana removed");
    await user.click(screen.getByRole("button", { name: "Move Cris up" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(1));
    expect(server.sent("PUT", "/reorder-players")[0].body).toEqual({ playerIds: ["c", "b", "d"] });
    await user.click(screen.getByRole("button", { name: "Reset order to sign-up order" }));
    await user.click(await screen.findByRole("button", { name: "Reset order" }));
    await waitFor(() => expect(screen.getAllByTestId("undo-toast")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId("undo-toast")).toHaveTextContent("Order reset"));
    await user.click(within(screen.getByTestId("undo-toast")).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players")[1].body).toEqual({ playerIds: ["c", "b", "d"] });
    expect(server.sent("POST", "/undo-remove")).toHaveLength(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the swap Undo usable when a refetch adds a player, and does not drop the new player", async () => {
    const user = userEvent.setup();
    const eva: Row = { id: "e", name: "Eva", userId: null };
    renderPage({ positionsEnabled: true }, (s) => {
      s.on("PUT", "/reorder-players", (c) => {
        const ids = c.body?.playerIds as string[];
        const current = s.state.event.players.map((p: Row) => p.id);
        if (ids.length !== current.length || !current.every((id: string) => ids.includes(id))) {
          return respond(400, { error: "playerIds must contain exactly the current players." });
        }
        applyOrder(s, ids);
        return { ok: true };
      });
      s.on("PATCH", "/players", () => {
        if (!s.state.event.players.some((p: Row) => p.id === eva.id)) s.state.event.players.push({ ...eva });
        return { ok: true };
      });
    });
    await user.click(await screen.findByRole("button", { name: "Swap Ana with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Duda" }));
    expect(await screen.findByTestId("undo-toast")).toHaveTextContent("Players swapped");
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(1));
    await user.click(screen.getByLabelText(/Position: Ana/));
    await user.click(await screen.findByRole("option", { name: "Goalkeeper" }));
    await waitFor(() => expect(rosterOrder()).toEqual(["Duda", "Beto", "Cris", "Ana", "Eva"]));
    await user.click(within(screen.getByTestId("undo-toast")).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players")[1].body).toEqual({ playerIds: ["a", "b", "c", "d", "e"] });
    await waitFor(() => expect(rosterOrder()).toEqual(["Ana", "Beto", "Cris", "Duda", "Eva"]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the swap Undo usable when a refetch removes a player, and leaves the removed player out", async () => {
    const user = userEvent.setup();
    renderPage({ positionsEnabled: true }, (s) => {
      s.on("PUT", "/reorder-players", (c) => {
        const ids = c.body?.playerIds as string[];
        const current = s.state.event.players.map((p: Row) => p.id);
        if (ids.length !== current.length || !current.every((id: string) => ids.includes(id))) {
          return respond(400, { error: "playerIds must contain exactly the current players." });
        }
        applyOrder(s, ids);
        return { ok: true };
      });
      s.on("PATCH", "/players", () => {
        s.state.event.players = s.state.event.players.filter((p: Row) => p.id !== "c");
        return { ok: true };
      });
    });
    await user.click(await screen.findByRole("button", { name: "Swap Ana with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Duda" }));
    expect(await screen.findByTestId("undo-toast")).toHaveTextContent("Players swapped");
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(1));
    await user.click(screen.getByLabelText(/Position: Ana/));
    await user.click(await screen.findByRole("option", { name: "Goalkeeper" }));
    await waitFor(() => expect(rosterOrder()).toEqual(["Duda", "Beto", "Ana"]));
    await user.click(within(screen.getByTestId("undo-toast")).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players")[1].body).toEqual({ playerIds: ["a", "b", "d"] });
    await waitFor(() => expect(rosterOrder()).toEqual(["Ana", "Beto", "Duda"]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the reset Undo usable when a refetch adds a player, and does not drop the new player", async () => {
    const user = userEvent.setup();
    const eva: Row = { id: "e", name: "Eva", userId: null };
    renderPage({ positionsEnabled: true }, (s) => {
      s.on("POST", "/reset-player-order", () => { s.state.event.players = [...players.map((p) => ({ ...p }))]; return { ok: true }; });
      s.on("PUT", "/reorder-players", (c) => {
        const ids = c.body?.playerIds as string[];
        const current = s.state.event.players.map((p: Row) => p.id);
        if (ids.length !== current.length || !current.every((id: string) => ids.includes(id))) {
          return respond(400, { error: "playerIds must contain exactly the current players." });
        }
        applyOrder(s, ids);
        return { ok: true };
      });
      s.on("PATCH", "/players", () => {
        if (!s.state.event.players.some((p: Row) => p.id === eva.id)) s.state.event.players.push({ ...eva });
        return { ok: true };
      });
    });
    await user.click(await screen.findByRole("button", { name: "Move Beto up" }));
    await waitFor(() => expect(screen.getByText("1. Beto")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Reset order to sign-up order" }));
    await user.click(await screen.findByRole("button", { name: "Reset order" }));
    const toast = await screen.findByTestId("undo-toast");
    expect(toast).toHaveTextContent("Order reset");
    await waitFor(() => expect(server.sent("POST", "/reset-player-order")).toHaveLength(1));
    await user.click(screen.getByLabelText(/Position: Ana/));
    await user.click(await screen.findByRole("option", { name: "Goalkeeper" }));
    await waitFor(() => expect(rosterOrder()).toEqual(["Ana", "Beto", "Cris", "Duda", "Eva"]));
    await user.click(within(screen.getByTestId("undo-toast")).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players")[1].body).toEqual({ playerIds: ["b", "a", "c", "d", "e"] });
    await waitFor(() => expect(rosterOrder()).toEqual(["Beto", "Ana", "Cris", "Duda", "Eva"]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("saves the swap Undo with a player added by the refetch of a position save still in flight", async () => {
    const user = userEvent.setup();
    const eva: Row = { id: "e", name: "Eva", userId: null };
    let releasePatch!: () => void;
    const patchGate = new Promise<void>((r) => { releasePatch = r; });
    renderPage({ positionsEnabled: true }, (s) => {
      s.on("PUT", "/reorder-players", (c) => {
        const ids = c.body?.playerIds as string[];
        const current = s.state.event.players.map((p: Row) => p.id);
        if (ids.length !== current.length || !current.every((id: string) => ids.includes(id))) {
          return respond(400, { error: "playerIds must contain exactly the current players." });
        }
        applyOrder(s, ids);
        return { ok: true };
      });
      s.on("PATCH", "/players", async () => {
        await patchGate;
        if (!s.state.event.players.some((p: Row) => p.id === eva.id)) s.state.event.players.push({ ...eva });
        return { ok: true };
      });
    });
    await user.click(await screen.findByRole("button", { name: "Swap Ana with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Duda" }));
    expect(await screen.findByTestId("undo-toast")).toHaveTextContent("Players swapped");
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(1));
    await user.click(screen.getByLabelText(/Position: Ana/));
    await user.click(await screen.findByRole("option", { name: "Goalkeeper" }));
    await waitFor(() => expect(server.sent("PATCH", "/players")).toHaveLength(1));
    await user.click(within(screen.getByTestId("undo-toast")).getByRole("button", { name: "Undo" }));
    releasePatch();
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players")[1].body).toEqual({ playerIds: ["a", "b", "c", "d", "e"] });
    await waitFor(() => expect(rosterOrder()).toEqual(["Ana", "Beto", "Cris", "Duda", "Eva"]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("saves a swap queued behind a position save when the refetch adds a player, and undoes it with the new player in", async () => {
    const user = userEvent.setup();
    const eva: Row = { id: "e", name: "Eva", userId: null };
    let releasePatch!: () => void;
    const patchGate = new Promise<void>((r) => { releasePatch = r; });
    renderPage({ positionsEnabled: true }, (s) => {
      onExactPut(s);
      s.on("PATCH", "/players", async () => {
        await patchGate;
        if (!s.state.event.players.some((p: Row) => p.id === eva.id)) s.state.event.players.push({ ...eva });
        return { ok: true };
      });
    });
    await user.click(await screen.findByLabelText(/Position: Ana/));
    await user.click(await screen.findByRole("option", { name: "Goalkeeper" }));
    await waitFor(() => expect(server.sent("PATCH", "/players")).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Swap Ana with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Duda" }));
    expect(rosterOrder()).toEqual(["Duda", "Beto", "Cris", "Ana"]);
    releasePatch();
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(1));
    expect(server.sent("PUT", "/reorder-players")[0].body).toEqual({ playerIds: ["d", "b", "c", "a", "e"] });
    await waitFor(() => expect(rosterOrder()).toEqual(["Duda", "Beto", "Cris", "Ana", "Eva"]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const toast = await screen.findByTestId("undo-toast");
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players")[1].body).toEqual({ playerIds: ["a", "b", "c", "d", "e"] });
    await waitFor(() => expect(rosterOrder()).toEqual(["Ana", "Beto", "Cris", "Duda", "Eva"]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("saves a move queued behind a position save when the refetch adds a player", async () => {
    const user = userEvent.setup();
    const eva: Row = { id: "e", name: "Eva", userId: null };
    let releasePatch!: () => void;
    const patchGate = new Promise<void>((r) => { releasePatch = r; });
    renderPage({ positionsEnabled: true }, (s) => {
      onExactPut(s);
      s.on("PATCH", "/players", async () => {
        await patchGate;
        if (!s.state.event.players.some((p: Row) => p.id === eva.id)) s.state.event.players.push({ ...eva });
        return { ok: true };
      });
    });
    await user.click(await screen.findByLabelText(/Position: Ana/));
    await user.click(await screen.findByRole("option", { name: "Goalkeeper" }));
    await waitFor(() => expect(server.sent("PATCH", "/players")).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Move Beto up" }));
    expect(rosterOrder()).toEqual(["Beto", "Ana", "Cris", "Duda"]);
    releasePatch();
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(1));
    expect(server.sent("PUT", "/reorder-players")[0].body).toEqual({ playerIds: ["b", "a", "c", "d", "e"] });
    await waitFor(() => expect(rosterOrder()).toEqual(["Beto", "Ana", "Cris", "Duda", "Eva"]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("leaves a player removed server-side during a gated save out of a queued swap's PUT", async () => {
    const user = userEvent.setup();
    let releasePatch!: () => void;
    const patchGate = new Promise<void>((r) => { releasePatch = r; });
    renderPage({ positionsEnabled: true }, (s) => {
      onExactPut(s);
      s.on("PATCH", "/players", async () => {
        await patchGate;
        s.state.event.players = s.state.event.players.filter((p: Row) => p.id !== "c");
        return { ok: true };
      });
    });
    await user.click(await screen.findByLabelText(/Position: Ana/));
    await user.click(await screen.findByRole("option", { name: "Goalkeeper" }));
    await waitFor(() => expect(server.sent("PATCH", "/players")).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Swap Ana with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Duda" }));
    releasePatch();
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(1));
    expect(server.sent("PUT", "/reorder-players")[0].body).toEqual({ playerIds: ["d", "b", "a"] });
    await waitFor(() => expect(rosterOrder()).toEqual(["Duda", "Beto", "Ana"]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const toast = await screen.findByTestId("undo-toast");
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players")[1].body).toEqual({ playerIds: ["a", "b", "d"] });
    await waitFor(() => expect(rosterOrder()).toEqual(["Ana", "Beto", "Duda"]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says so in plain words when a queued swap's partner is removed during a gated save", async () => {
    const user = userEvent.setup();
    let releasePatch!: () => void;
    const patchGate = new Promise<void>((r) => { releasePatch = r; });
    renderPage({ positionsEnabled: true }, (s) => {
      onExactPut(s);
      s.on("PATCH", "/players", async () => {
        await patchGate;
        s.state.event.players = s.state.event.players.filter((p: Row) => p.id !== "c");
        return { ok: true };
      });
    });
    await user.click(await screen.findByLabelText(/Position: Ana/));
    await user.click(await screen.findByRole("option", { name: "Goalkeeper" }));
    await waitFor(() => expect(server.sent("PATCH", "/players")).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Swap Ana with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Cris" }));
    releasePatch();
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save the change. Check your connection and try again.");
    expect(server.sent("PUT", "/reorder-players")).toHaveLength(0);
    await waitFor(() => expect(rosterOrder()).toEqual(["Ana", "Beto", "Duda"]));
    expect(screen.queryByTestId("undo-toast")).not.toBeInTheDocument();
  });

  it("sends no PUT when a queued swap's fresh read has no players", async () => {
    const user = userEvent.setup();
    let releasePatch!: () => void;
    const patchGate = new Promise<void>((r) => { releasePatch = r; });
    let armed = false;
    let reads = 0;
    renderPage({ positionsEnabled: true }, (s) => {
      onExactPut(s);
      s.on("PATCH", "/players", async () => {
        await patchGate;
        s.state.event.players = s.state.event.players.filter((p: Row) => p.id !== "c");
        armed = true;
        return { ok: true };
      });
      // Read 1 after the PATCH is its (discarded) tail refetch; read 2 is the swap's pre-write read.
      s.on("GET", "/api/events/evt-1", () => {
        if (armed) { reads += 1; if (reads === 2) return { ...s.state.event, players: undefined }; }
        return s.state.event;
      });
    });
    await user.click(await screen.findByLabelText(/Position: Ana/));
    await user.click(await screen.findByRole("option", { name: "Goalkeeper" }));
    await waitFor(() => expect(server.sent("PATCH", "/players")).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Swap Ana with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Cris" }));
    releasePatch();
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save the change. Check your connection and try again.");
    expect(server.sent("PUT", "/reorder-players")).toHaveLength(0);
    await waitFor(() => expect(rosterOrder()).toEqual(["Ana", "Beto", "Duda"]));
    expect(screen.queryByTestId("undo-toast")).not.toBeInTheDocument();
  });

  it("sends no PUT when a queued swap's fresh read is locked, so a concurrent reorder stands", async () => {
    const user = userEvent.setup();
    let releasePatch!: () => void;
    const patchGate = new Promise<void>((r) => { releasePatch = r; });
    let armed = false;
    let reads = 0;
    renderPage({ positionsEnabled: true }, (s) => {
      onExactPut(s);
      s.on("PATCH", "/players", async () => {
        await patchGate;
        applyOrder(s, ["d", "c", "b", "a"]);
        armed = true;
        return { ok: true };
      });
      s.on("GET", "/api/events/evt-1", () => {
        if (armed) { reads += 1; if (reads === 2) return { ...s.state.event, locked: true }; }
        return s.state.event;
      });
    });
    await user.click(await screen.findByLabelText(/Position: Ana/));
    await user.click(await screen.findByRole("option", { name: "Goalkeeper" }));
    await waitFor(() => expect(server.sent("PATCH", "/players")).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Swap Ana with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Cris" }));
    releasePatch();
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save the change. Check your connection and try again.");
    expect(server.sent("PUT", "/reorder-players")).toHaveLength(0);
    await waitFor(() => expect(rosterOrder()).toEqual(["Duda", "Cris", "Beto", "Ana"]));
    expect(screen.queryByTestId("undo-toast")).not.toBeInTheDocument();
  });

  it("clamps a drag to the last row when the roster shrinks before its queued PUT runs", async () => {
    const user = userEvent.setup();
    let releasePatch!: () => void;
    const patchGate = new Promise<void>((r) => { releasePatch = r; });
    renderPage({ positionsEnabled: true }, (s) => {
      onExactPut(s);
      s.on("PATCH", "/players", async () => { await patchGate; return { ok: true }; });
      s.on("DELETE", "/players", (c) => {
        s.state.event.players = s.state.event.players.filter((p: Row) => p.id !== c.body?.playerId);
        return { ok: true, undo: { name: "Cris", order: 2, userId: null, removedAt: Date.now() } };
      });
    });
    await user.click(await screen.findByLabelText(/Position: Ana/));
    await user.click(await screen.findByRole("option", { name: "Goalkeeper" }));
    await waitFor(() => expect(server.sent("PATCH", "/players")).toHaveLength(1));
    const rows = screen.getAllByRole("listitem");
    fireEvent.dragStart(rows[0]);
    fireEvent.dragOver(rows[3]);
    fireEvent.drop(rows[3]);
    expect(rosterOrder()).toEqual(["Beto", "Cris", "Duda", "Ana"]);
    await user.click(screen.getByRole("button", { name: "Remove Cris" }));
    await waitFor(() => expect(rosterOrder()).toEqual(["Beto", "Duda", "Ana"]));
    releasePatch();
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(1));
    expect(server.sent("PUT", "/reorder-players")[0].body).toEqual({ playerIds: ["b", "d", "a"] });
    await waitFor(() => expect(rosterOrder()).toEqual(["Beto", "Duda", "Ana"]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("never shows a swap Undo after the order changed while the swap was saving", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    renderPage({}, (s) => s.on("PUT", "/reorder-players", async (c) => {
      await gate;
      applyOrder(s, c.body?.playerIds as string[]);
      return { ok: true };
    }));
    await user.click(await screen.findByRole("button", { name: "Swap Ana with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Duda" }));
    await user.click(screen.getByRole("button", { name: "Move Beto up" }));
    release();
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    await waitFor(() => expect(rosterOrder()).toEqual(["Beto", "Duda", "Cris", "Ana"]));
    expect(screen.queryByTestId("undo-toast")).not.toBeInTheDocument();
  });
});

describe("Manage lineup — the substitution suggestion", () => {
  const positioned: Row[] = [
    { id: "a", name: "Ana", userId: null, position: "GK" },
    { id: "b", name: "Beto", userId: null, position: "DEF" },
    { id: "c", name: "Cris", userId: null, position: "MID" },
    { id: "d", name: "Duda", userId: null, position: "GK" },
  ];

  it("proposes a same-position substitute, applies it as one undo-able swap and does not nag again", async () => {
    const user = userEvent.setup();
    renderPage({ positionsEnabled: true, players: positioned.map((p) => ({ ...p })) }, (s) =>
      s.on("PUT", "/reorder-players", (c) => { applyOrder(s, c.body?.playerIds as string[]); return { ok: true }; }));
    const box = await screen.findByTestId("rotation-suggestion");
    expect(box).toHaveTextContent("Suggested substitution");
    expect(box).toHaveTextContent("Swap Ana with Duda on the bench: both play Goalkeeper, so the positions on the field stay the same.");
    await user.click(within(box).getByRole("button", { name: "Apply swap" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(1));
    expect(server.sent("PUT", "/reorder-players")[0].body).toEqual({ playerIds: ["d", "b", "c", "a"] });
    expect(await screen.findByTestId("undo-toast")).toHaveTextContent("Players swapped");
    expect(screen.queryByTestId("rotation-suggestion")).not.toBeInTheDocument();
    // Undo puts the old order back; the same pair is not offered a second time.
    await user.click(within(screen.getByTestId("undo-toast")).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(screen.queryByTestId("rotation-suggestion")).not.toBeInTheDocument();
  });

  it("proposes nothing when positions are off, but the manual swap still works", async () => {
    const user = userEvent.setup();
    renderPage({ positionsEnabled: false, players: positioned.map((p) => ({ ...p })) }, (s) =>
      s.on("PUT", "/reorder-players", (c) => { applyOrder(s, c.body?.playerIds as string[]); return { ok: true }; }));
    expect(await screen.findByText("1. Ana")).toBeInTheDocument();
    expect(screen.queryByTestId("rotation-suggestion")).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Swap Ana with another player" }));
    await user.click(await screen.findByRole("menuitem", { name: "Swap with Duda" }));
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(1));
    expect(server.sent("PUT", "/reorder-players")[0].body).toEqual({ playerIds: ["d", "b", "c", "a"] });
  });

  it("proposes nothing when no bench player shares an active player's position", async () => {
    renderPage({ positionsEnabled: true, players: [
      { id: "a", name: "Ana", userId: null, position: "GK" },
      { id: "b", name: "Beto", userId: null, position: "DEF" },
      { id: "c", name: "Cris", userId: null, position: "MID" },
      { id: "d", name: "Duda", userId: null, position: "FWD" },
    ] });
    expect(await screen.findByText("1. Ana")).toBeInTheDocument();
    expect(screen.queryByTestId("rotation-suggestion")).not.toBeInTheDocument();
  });

  it("says a failed suggested swap in plain words and offers no Undo", async () => {
    const user = userEvent.setup();
    renderPage({ positionsEnabled: true, players: positioned.map((p) => ({ ...p })) }, (s) =>
      s.on("PUT", "/reorder-players", () => respond(400, { error: "playerIds must contain exactly the current players." })));
    const box = await screen.findByTestId("rotation-suggestion");
    await user.click(within(box).getByRole("button", { name: "Apply swap" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save the change. Check your connection and try again.");
    await waitFor(() => expect(rosterOrder()).toEqual(["Ana", "Beto", "Cris", "Duda"]));
    expect(screen.queryByTestId("undo-toast")).not.toBeInTheDocument();
    // Nothing was saved and the roster did not change, so the one-tap substitute must still be offered.
    expect(screen.getByTestId("rotation-suggestion")).toBeInTheDocument();
  });

  it("keeps the substitution suppressed when the reorder commits but its response is lost", async () => {
    const user = userEvent.setup();
    renderPage({ positionsEnabled: true, players: positioned.map((p) => ({ ...p })) }, (s) =>
      s.on("PUT", "/reorder-players", (c) => {
        // The server commits the swap, but the acknowledgement never reaches the client.
        applyOrder(s, c.body?.playerIds as string[]);
        return respond(500, { error: "upstream lost" });
      }));
    const box = await screen.findByTestId("rotation-suggestion");
    await user.click(within(box).getByRole("button", { name: "Apply swap" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save the change. Check your connection and try again.");
    // The tail refetch installs the server's already-swapped roster.
    await waitFor(() => expect(rosterOrder()).toEqual(["Duda", "Beto", "Cris", "Ana"]));
    // The reverse pair must not be re-offered, or a second tap would undo the substitution that landed.
    expect(screen.queryByTestId("rotation-suggestion")).not.toBeInTheDocument();
    expect(server.sent("PUT", "/reorder-players")).toHaveLength(1);
  });

  it("keeps the substitution suppressed when the reorder lands but its response is lost while another write is queued", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    renderPage({ positionsEnabled: true, players: positioned.map((p) => ({ ...p })) }, (s) =>
      s.on("PUT", "/reorder-players", async (c) => {
        await gate;
        // The server commits the swap, but the acknowledgement never reaches the client.
        applyOrder(s, c.body?.playerIds as string[]);
        return respond(500, { error: "upstream lost" });
      }));
    const box = await screen.findByTestId("rotation-suggestion");
    await user.click(within(box).getByRole("button", { name: "Apply swap" }));
    // A second order write is queued before the gated PUT settles. Its `beginWrite` keeps
    // writesRef.current.active > 0, so the tail refetch of the swap is skipped and
    // confirmedOrderRef still holds the pre-swap order — the reconciliation must not trust it.
    await user.click(await screen.findByRole("button", { name: "Move Beto up" }));
    release();
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    // The swapped roster stands (Duda active, Ana on the bench) and the reverse pair is not
    // re-offered — a second tap there would undo the substitution that actually landed.
    await waitFor(() => expect(rosterOrder()).toEqual(["Beto", "Duda", "Cris", "Ana"]));
    expect(screen.queryByTestId("rotation-suggestion")).not.toBeInTheDocument();
  });
});

describe("Manage lineup — arrows first, and a tap is never lost", () => {
  it("leads with the arrows: the hint says use them, or drag on a desktop", async () => {
    renderPage();
    expect(await screen.findByText("Use the arrows to change the order, drag on a desktop, or swap two players. The first 3 play; the rest wait on the bench.")).toBeInTheDocument();
  });

  it("puts the arrows before the name in every row, and the drag grip only where a mouse can use it", async () => {
    renderPage();
    const first = (await screen.findAllByRole("listitem"))[0];
    const up = within(first).getByRole("button", { name: "Move Ana up" });
    const name = within(first).getByText("1. Ana");
    expect(up.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const grip = first.querySelector("[data-testid=drag-grip]") as HTMLElement;
    // jsdom has no pointer, so the rule is read from the style: gone on touch screens, there for a mouse.
    expect(cssFor(grip)).toMatch(/@media \(pointer:\s*coarse\)\s*\{[^}]*display:\s*none/);
  });

  it("shows the new order at once, and two quick taps both count — each computed from the latest order", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    renderPage({ maxPlayers: 4 }, (s) => s.on("PUT", "/reorder-players", async (c) => { await gate; s.state.event.players = (c.body?.playerIds as string[]).map((id) => s.state.event.players.find((p: Row) => p.id === id)); return { ok: true }; }));
    await user.click(await screen.findByRole("button", { name: "Move Beto up" }));
    await user.click(screen.getByRole("button", { name: "Move Cris up" }));
    expect(screen.getAllByRole("listitem").map((li) => li.textContent?.replace(/^\d+\. /, "").replace(/\s+/g, " ").trim())).toEqual(["Beto", "Cris", "Ana", "Duda"].map((n) => expect.stringContaining(n)));
    release();
    await waitFor(() => expect(server.sent("PUT", "/reorder-players")).toHaveLength(2));
    expect(server.sent("PUT", "/reorder-players").map((c) => c.body?.playerIds)).toEqual([["b", "a", "c", "d"], ["b", "c", "a", "d"]]);
    await waitFor(() => expect(screen.getByText("2. Cris")).toBeInTheDocument());
  });

  it("puts the order back and says so when a move cannot be saved", async () => {
    const user = userEvent.setup();
    renderPage({}, (s) => s.on("PUT", "/reorder-players", () => respond(500, { error: "x" })));
    await user.click(await screen.findByRole("button", { name: "Move Beto up" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save the change.");
    await waitFor(() => expect(screen.getByText("2. Beto")).toBeInTheDocument());
  });
});

describe("Manage lineup — the page in the viewer's language", () => {
  afterEach(() => { localStorage.removeItem("convocados-locale"); document.documentElement.lang = "en"; document.title = ""; });

  it("sets the page language and a title from the locale and the game", async () => {
    localStorage.setItem("convocados-locale", "pt");
    renderPage();
    await screen.findByRole("heading", { level: 1, name: "Gerir a lista" });
    expect(document.documentElement.lang).toBe("pt");
    await waitFor(() => expect(document.title).toBe("Gerir a lista — Monday Football"));
  });
});

describe("Manage lineup — states with a way out", () => {
  it("says a locked game is locked, and links to the game to enter the password", async () => {
    renderPage({}, (s) => { s.state.event = { locked: true, id: "evt-1", title: "Monday Football" }; });
    expect(await screen.findByText("This game is locked with a password. Open the game, enter it, then come back.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to game" })).toHaveAttribute("href", "/events/evt-1");
    expect(screen.queryByText("Something went wrong")).not.toBeInTheDocument();
  });

  it("says a game that does not exist is not found", async () => {
    renderPage({}, (s) => s.on("GET", "/api/events/evt-1", () => respond(404, { error: "Not found." })));
    expect(await screen.findByText("Game not found")).toBeInTheDocument();
    expect(screen.getByText("This link may be invalid or expired.")).toBeInTheDocument();
  });

  it("offers 'Try again' when the game cannot be read, and it reads again", async () => {
    const user = userEvent.setup();
    let fail = true;
    renderPage({}, (s) => s.on("GET", "/api/events/evt-1", () => (fail ? respond(500, { error: "x" }) : s.state.event)));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load the game. Check your connection and try again.");
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("1. Ana")).toBeInTheDocument();
  });

  it("tells a signed-in player who is not the organizer, and links back to the game", async () => {
    mockSession.data = { user: { id: "u-b", name: "Beto" } };
    renderPage();
    expect(await screen.findByText("Only the organizer can manage the lineup.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to game" })).toHaveAttribute("href", "/events/evt-1");
  });
});

describe("Manage lineup — positions", () => {
  it("offers a position per player only when the event uses positions", async () => {
    renderPage({ positionsEnabled: false });
    await screen.findByText(/Ana/);
    expect(screen.queryByLabelText(/Position: Ana/)).not.toBeInTheDocument();
    expect(cssFor(screen.getAllByRole("listitem")[0])).toMatch(/flex-wrap:\s*nowrap/);
    cleanup();
    renderPage({ positionsEnabled: true });
    expect(await screen.findByLabelText(/Position: Ana/)).toBeInTheDocument();
  });

  it("lets a long name wrap when positions are off, so touch can tell players apart", async () => {
    renderPage({
      positionsEnabled: false,
      players: players.map((p) => (p.id === "a" ? { ...p, name: "Christopher Alexander" } : { ...p })),
    });
    const first = (await screen.findAllByRole("listitem"))[0];
    expect(cssFor(first)).toMatch(/flex-wrap:\s*nowrap/);
    const name = within(first).getByText(/Christopher Alexander/);
    const css = cssFor(name);
    expect(css).toMatch(/overflow-wrap:\s*anywhere/);
    expect(css).not.toMatch(/text-overflow:\s*ellipsis/);
    expect(css).not.toMatch(/white-space:\s*nowrap/);
    for (const label of [/Christopher Alexander with another player/, /Remove Christopher Alexander/]) {
      const button = within(first).getByRole("button", { name: label });
      expect(cssFor(button)).toMatch(/width:\s*44px/);
      expect(cssFor(button)).toMatch(/height:\s*44px/);
    }
  });

  it("saves a position by name", async () => {
    const user = userEvent.setup();
    renderPage({ positionsEnabled: true });
    await user.click(await screen.findByLabelText(/Position: Ana/));
    await user.click(await screen.findByRole("option", { name: "Goalkeeper" }));
    await waitFor(() => expect(server.sent("PATCH", "/players")).toHaveLength(1));
    expect(server.sent("PATCH", "/players")[0].body).toEqual({ name: "Ana", position: "GK" });
  });

  it("gives a long player name a readable first line and shows a chosen position as a short tag", async () => {
    renderPage({
      positionsEnabled: true,
      players: players.map((p) => (p.id === "a" ? { ...p, name: "Christopher Alexander", position: "GK" } : { ...p })),
    });
    const first = (await screen.findAllByRole("listitem"))[0];
    expect(cssFor(first)).toMatch(/flex-wrap:\s*wrap/);
    const name = within(first).getByText(/Christopher Alexander/);
    expect(cssFor(name)).toMatch(/flex:\s*1 1 12rem/);
    expect(cssFor(name)).toMatch(/min-width:\s*0/);
    expect(name).toHaveAttribute("title", "Christopher Alexander");
    expect(within(first).getByText("GK")).toBeInTheDocument();
    const field = within(first).getByLabelText(/Position: Christopher Alexander/).closest(".MuiFormControl-root") as HTMLElement;
    expect(field).not.toBeNull();
    expect(cssFor(field)).toMatch(/min-width:\s*64px/);
    const actions = within(first).getByTestId("row-actions");
    expect(cssFor(actions)).toMatch(/flex:\s*none/);
    const arrows = within(first).getByRole("button", { name: /Christopher Alexander up/ }).parentElement as HTMLElement;
    expect(cssFor(arrows)).toMatch(/flex:\s*none/);
  });
});

describe("Manage lineup — remove, and Undo", () => {
  it("removes an anonymous player at once and offers Undo with a shrinking line", async () => {
    const user = userEvent.setup();
    renderPage({}, (s) => s.on("DELETE", "/players", () => ({ ok: true, undo: { name: "Ana", order: 0, userId: null, removedAt: Date.now() } })));
    await user.click(await screen.findByRole("button", { name: "Remove Ana" }));
    expect(await screen.findByTestId("undo-toast")).toHaveTextContent("Ana removed");
    expect(screen.getByTestId("undo-progress")).toBeInTheDocument();
    expect(server.sent("DELETE", "/players")[0].body).toEqual({ playerId: "a" });
    expect(screen.getByTestId("undo-toast")).toHaveAttribute("role", "status");
  });

  it("asks before removing a player who has an account, in the organizer's words", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Remove Beto" }));
    expect(await screen.findByText(/Remove Beto/i)).toBeInTheDocument();
    expect(server.sent("DELETE", "/players")).toHaveLength(0);
    await user.click(screen.getByTestId("leave-dialog-confirm"));
    await waitFor(() => expect(server.sent("DELETE", "/players")).toHaveLength(1));
  });

  it("Undo asks the server to put the player back where they were", async () => {
    const user = userEvent.setup();
    const undo = { name: "Ana", order: 0, userId: null, removedAt: Date.now() };
    renderPage({}, (s) => s.on("DELETE", "/players", () => ({ ok: true, undo })));
    await user.click(await screen.findByRole("button", { name: "Remove Ana" }));
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("POST", "/undo-remove")).toHaveLength(1));
    expect(server.sent("POST", "/undo-remove")[0].body).toMatchObject({ name: "Ana", order: 0, userId: null });
    expect(screen.queryByTestId("undo-toast")).not.toBeInTheDocument();
  });

  it("puts the player back and says so when the removal fails", async () => {
    const user = userEvent.setup();
    renderPage({}, (s) => s.on("DELETE", "/players", () => respond(500, { error: "x" })));
    await user.click(await screen.findByRole("button", { name: "Remove Cris" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't remove Cris.");
    expect(screen.getByText("3. Cris")).toBeInTheDocument();
    expect(screen.queryByTestId("undo-toast")).not.toBeInTheDocument();
  });

  it("closes the Undo after the server's 60 seconds, with one timeout", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage({}, (s) => s.on("DELETE", "/players", () => ({ ok: true, undo: { name: "Ana", order: 0, userId: null, removedAt: Date.now() } })));
    await user.click(await screen.findByRole("button", { name: "Remove Ana" }));
    await screen.findByTestId("undo-toast");
    await act(async () => { await vi.advanceTimersByTimeAsync(59_000); });
    expect(screen.getByTestId("undo-toast")).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(screen.queryByTestId("undo-toast")).not.toBeInTheDocument();
  });
});

describe("Manage lineup — a game that has ended", () => {
  it("closes the list and points at the history editor instead", async () => {
    renderPage({ dateTime: new Date(Date.now() - 3 * 3_600_000).toISOString(), durationMinutes: 60 });

    expect(await screen.findByText("This game has ended, so the list is closed.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "History and results" })).toHaveAttribute("href", "/events/evt-1/history");
    expect(screen.queryByRole("button", { name: /Move .* up/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reset order to sign-up order" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Ana/)).not.toBeInTheDocument();
  });
});
