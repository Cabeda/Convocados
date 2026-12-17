import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, cleanup, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import EventPage from "~/components/EventPage";
import { formatDateInTz } from "~/lib/timezones";
import { cssFor } from "../emotionCss";
import { HOUR, WEEKLY, fakeServer, makeEvent, respond, type Row } from "./eventPageHarness";

// Stable session identity — a fresh object per render re-triggers load effects.
const mockSession = { data: { user: { id: "u-1", name: "Jose Silva" } } as { user: { id: string; name: string } } | null, isPending: false, refetch: vi.fn() };
vi.mock("~/lib/auth.client", () => ({ useSession: () => mockSession, signOut: vi.fn() }));

const rows = (n: number, from = 0): Row[] => Array.from({ length: n }, (_, i) => ({ id: `p${from + i}`, name: `Player ${from + i}`, userId: null }));
const me: Row = { id: "me", name: "Jose Silva", userId: "u-1" };

let server: ReturnType<typeof fakeServer>;
function renderPage(over: Record<string, unknown> = {}, setup?: (s: ReturnType<typeof fakeServer>) => void) {
  server = fakeServer(makeEvent(over));
  setup?.(server);
  server.install();
  return renderWithTheme(<EventPage eventId="evt-1" />);
}
/** The server adds the caller as a linked row, like POST /players does. */
function serverJoins(row: Row = me) {
  server.on("POST", "/players", () => { server.state.event.players.push(row); return { ok: true, resolvedName: row.name, anonymous: false }; });
}

beforeEach(() => {
  localStorage.clear();
  mockSession.data = { user: { id: "u-1", name: "Jose Silva" } };
  window.history.pushState({}, "", "/events/evt-1");
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/**
 * How many times the page names one person in full: as text, or — in a team's column, where the visible name is the short
 * "Rui C." — as the name of the button that opens their options.
 */
const timesNamed = (name: string) =>
  (document.body.textContent ?? "").split(name).length - 1 +
  [...document.querySelectorAll(`[aria-label^="Options for ${name}"]`)].filter((el) => !(el.textContent ?? "").includes(name)).length;

const NINE = ["Demo Organizer", "Joana Weiss", "Jack Weiss", "Rui Costa", "Beto Santos", "Marta Silva-Nogueira", "Luís Ferreira", "Kátia Lopes", "Nuno Alves"];
const named = (names: string[]): Row[] => names.map((name, i) => ({ id: `n${i}`, name, userId: null }));
const teamsOf = (names: string[]) => {
  const half = Math.ceil(names.length / 2);
  return [
    { id: "t1", name: "Ninjas", members: names.slice(0, half).map((name, order) => ({ name, order })) },
    { id: "t2", name: "Gunas", members: names.slice(half).map((name, order) => ({ name, order })) },
  ];
};

describe("Next game — what the block says", () => {
  it("names the next game with a date tile and a time, says how long it is, and counts who is in", async () => {
    renderPage({ players: rows(3) });
    expect(await screen.findByRole("heading", { level: 2, name: "Next game" })).toBeInTheDocument();
    expect(screen.getByTestId("date-tile")).toHaveAccessibleName(/^\w+day \d{1,2} \w+$/);
    expect(screen.getByTestId("next-game-time")).toHaveTextContent(/^\d{2}:\d{2}$/);
    expect(screen.getByTestId("next-game-length")).toHaveTextContent("90 min");
    const heading = screen.getByRole("heading", { level: 3, name: "Line-up" });
    expect(heading.parentElement!.parentElement).toContainElement(screen.getByTestId("lineup-count"));
    expect(screen.getByText("3 of 10 are in")).toBeInTheDocument();
  });

  it("says the time once: the header, the tile and the line-up never repeat it", async () => {
    renderPage({ players: rows(3), isRecurring: true, recurrenceRule: WEEKLY });
    await screen.findByTestId("next-game-time");
    const time = screen.getByTestId("next-game-time").textContent!;
    expect((document.body.textContent ?? "").split(time).length - 1).toBe(1);
    expect(screen.queryByText(/Weekly ·/)).not.toBeInTheDocument();
  });

  it("shows a banned viewer the banner instead of the RSVP row", async () => {
    renderPage({ viewerBannedFromEvent: true, players: rows(3) });
    expect(await screen.findByText("You're banned from this game")).toBeInTheDocument();
    expect(screen.queryByTestId("rsvp-row")).not.toBeInTheDocument();
  });

  it("says how many are in once, in the line-up's heading row, and never as a sentence", async () => {
    renderPage({ players: rows(3) });
    await screen.findByTestId("lineup-count");
    expect(screen.getAllByTestId("lineup-count")).toHaveLength(1);
    expect(screen.getAllByText(/\b3 of 10\b/)).toHaveLength(1);
    expect(screen.queryByText(/are in ·/)).not.toBeInTheDocument();
    expect(screen.queryByText(/places taken/)).not.toBeInTheDocument();
  });

  it("says the open places in the one dashed capsule that also adds a friend: '7 spots left', '1 spot left', and when it is full", async () => {
    renderPage({ players: rows(3) });
    expect(await screen.findByTestId("add-capsule")).toHaveTextContent("Add a friend7 spots left");
    cleanup();
    renderPage({ players: rows(9) });
    expect(await screen.findByTestId("add-capsule")).toHaveTextContent("Add a friend1 spot left");
    cleanup();
    renderPage({ maxPlayers: 4, players: rows(4) });
    expect(await screen.findByTestId("add-capsule")).toHaveTextContent("Add a friendFull, goes on the bench");
  });

  it("says teams are drawn automatically once, quietly, and only while it is not full and nothing is drawn", async () => {
    renderPage({ players: rows(3) });
    expect(await screen.findAllByText("Teams are drawn automatically once it's full.")).toHaveLength(1);
    cleanup();
    renderPage({ maxPlayers: 3, players: rows(3) });
    await screen.findByTestId("lineup-count");
    expect(screen.queryByTestId("auto-draw-note")).not.toBeInTheDocument();
    cleanup();
    renderPage({ players: named(NINE), teamResults: teamsOf(NINE) });
    await screen.findByTestId("teams");
    expect(screen.queryByTestId("auto-draw-note")).not.toBeInTheDocument();
  });

  it("lists every person once, in full, numbered, with the viewer's own row marked and named for what a tap does", async () => {
    renderPage({ players: [...rows(2), me, { id: "lk", name: "Linked Lia", userId: "u-lia" }] });
    const list = await screen.findByTestId("lineup-list");
    const rowsIn = within(list).getAllByTestId("roster-row");
    expect(rowsIn).toHaveLength(4);
    expect(rowsIn.map((r) => r.textContent)).toEqual(["1Player 0", "2Player 1", "3Jose Silva", "4Linked Lia"]);
    expect(rowsIn[2]).toHaveAttribute("data-me", "true");
    // A name the viewer may open is a button named for what it does; a profile is reachable from every linked name.
    expect(screen.getByRole("button", { name: "Options for Jose Silva (you)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Options for Linked Lia" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Options for Player 1" })).toBeInTheDocument();
    // No initials, no avatars, no empty places drawn as circles.
    expect(screen.queryByTestId("open-slot")).not.toBeInTheDocument();
    expect(screen.queryByTestId("lineup-slots")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Who's in" })).not.toBeInTheDocument();
  });

  it("names nobody twice in any state of the roster: filling, one left, full with teams, early teams, bench", async () => {
    const check = async (over: Record<string, unknown>, names: string[]) => {
      renderPage(over);
      await screen.findByTestId("lineup-count").catch(() => screen.findByTestId("teams"));
      for (const name of names) expect(timesNamed(name), `${name} in ${JSON.stringify(Object.keys(over))}`).toBe(1);
      cleanup();
    };
    const sixteen = [...NINE, "Ana Maria", "Ana Marta", "Pedro Gonçalves", "Inês Carvalho", "Tiago Ramos", "Sofia Mendes", "Diogo Pires"];
    await check({ players: named(NINE) }, NINE);
    await check({ players: named(sixteen.slice(0, 15)) }, sixteen.slice(0, 15));
    await check({ players: named(sixteen), teamResults: teamsOf(sixteen) }, sixteen);
    await check({ players: named(NINE), teamResults: teamsOf(NINE) }, NINE);
    await check({ maxPlayers: 4, players: named(NINE.slice(0, 7)) }, NINE.slice(0, 7));
    await check({ maxPlayers: 4, players: named(NINE.slice(0, 7)), teamResults: teamsOf(NINE.slice(0, 4)) }, NINE.slice(0, 7));
  });

  it("shows a position chip only when the event uses positions", async () => {
    renderPage({ players: [{ id: "a", name: "Ana", userId: null, position: "GK" }], positionsEnabled: true });
    expect(await screen.findByText("Goalkeeper")).toBeInTheDocument();
    cleanup();
    renderPage({ players: [{ id: "a", name: "Ana", userId: null, position: "GK" }], positionsEnabled: false });
    await screen.findByTestId("lineup-list");
    expect(screen.queryByText("Goalkeeper")).not.toBeInTheDocument();
  });

  it("says there is nobody yet, plainly, where the names will be", async () => {
    renderPage({ players: [] });
    expect(await screen.findByTestId("lineup-empty")).toHaveTextContent("Nobody is in yet.");
    expect(screen.queryByTestId("lineup-list")).not.toBeInTheDocument();
  });

  it("falls back to one column where two will not fit, and to two where they do (the browser decides, in rem)", async () => {
    renderPage({ players: rows(4) });
    const list = await screen.findByTestId("lineup-list");
    expect(cssFor(list)).toMatch(/columns:\s*9rem 2/);
  });

  const BENCH = { maxPlayers: 2, players: [{ id: "a", name: "Ana Maria", userId: null }, { id: "b", name: "Bia", userId: null }, { id: "c", name: "Carlos Dias", userId: null }, { id: "d", name: "Duda Lima", userId: null }] };

  it("says the bench once: a numbered list under its own heading, in order", async () => {
    renderPage(BENCH);
    const heading = await screen.findByRole("heading", { level: 3, name: "Bench (2)" });
    const list = within(screen.getByTestId("bench")).getByTestId("bench-list");
    expect(heading).toBeInTheDocument();
    expect(within(list).getAllByTestId("roster-row").map((r) => r.textContent)).toEqual(["1Carlos Dias", "2Duda Lima"]);
    expect(screen.queryByText(/Next up/)).not.toBeInTheDocument();
    expect(timesNamed("Carlos Dias")).toBe(1);
  });

  it("does not put somebody on the bench while the drawn teams already name them", async () => {
    const players = [...named(["Rui Costa", "Joana Weiss", "Kátia Lima", "Luís Faria"])];
    const teamResults = [
      { id: "t1", name: "Ninjas", members: [{ name: "Rui Costa", order: 0 }, { name: "Kátia Lima", order: 1 }] },
      { id: "t2", name: "Gunas", members: [{ name: "Joana Weiss", order: 0 }] },
    ];
    renderPage({ maxPlayers: 2, players, teamResults });
    const bench = await screen.findByTestId("bench");
    expect(within(bench).getAllByTestId("roster-row").map((r) => r.textContent)).toEqual(["1Luís Faria"]);
    expect(timesNamed("Kátia Lima")).toBe(1);
  });

  it("lists somebody who joined after the draw on their own, so they are not lost", async () => {
    const players = named(["Rui Costa", "Joana Weiss", "Late Joiner"]);
    const teamResults = [
      { id: "t1", name: "Ninjas", members: [{ name: "Rui Costa", order: 0 }] },
      { id: "t2", name: "Gunas", members: [{ name: "Joana Weiss", order: 0 }] },
    ];
    renderPage({ players, teamResults });
    const undrawn = await screen.findByTestId("undrawn");
    expect(undrawn).toHaveTextContent("Not in a team yet");
    expect(undrawn).toHaveTextContent("Late Joiner");
    expect(timesNamed("Late Joiner")).toBe(1);
  });

  it("uses the singular for a bench of one", async () => {
    renderPage({ maxPlayers: 1, players: [{ id: "a", name: "Ana", userId: null }, { id: "c", name: "Carlos", userId: null }] });
    expect(await screen.findByRole("heading", { level: 3, name: "Bench (1)" })).toBeInTheDocument();
  });

  it("hands a name's options to a tap: Profile for a linked player, Remove for an organizer, and Escape closes them", async () => {
    const user = userEvent.setup();
    renderPage({ ownerId: "u-1", players: [{ id: "lk", name: "Linked Lia", userId: "u-lia" }, ...rows(1)] });
    await user.click(await screen.findByRole("button", { name: "Options for Linked Lia" }));
    const options = await screen.findByRole("group", { name: "Options for Linked Lia" });
    expect(within(options).getByRole("link", { name: "Profile" })).toHaveAttribute("href", "/users/u-lia");
    expect(within(options).getByRole("button", { name: "Remove Linked Lia" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("group", { name: "Options for Linked Lia" })).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "Options for Linked Lia" })).toHaveFocus());
  });
});

describe("Next game — the time", () => {
  it("counts down inside the last day, in hours and minutes, under the time, in one status line and with no 'Game day' label", async () => {
    // Freeze the clock: "+3h12m" crossed local midnight after 20:48 UTC and
    // made the event tomorrow, so this test failed every evening. Only Date is
    // faked, so waitFor's timers stay real.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T10:00:00Z"));
    try {
      renderPage({ dateTime: new Date(Date.now() + 3 * HOUR + 12 * 60_000 - 5_000).toISOString() });
      await screen.findByTestId("next-game-time");
      expect(screen.queryByText("Game day")).not.toBeInTheDocument();
      expect(screen.getAllByText(/Starts in/)).toHaveLength(1);
      expect(screen.getByTestId("next-game-time")).toHaveTextContent(/^\d{2}:\d{2}$/);
      expect(screen.getByTestId("next-game-sub")).toHaveTextContent("Starts in 3 h 12 min");
    } finally {
      vi.useRealTimers();
    }
  });

  it("names another time zone next to the time, on its own line, and only when the viewer is not in it", async () => {
    renderPage({ timezone: "Asia/Tokyo" });
    expect(await screen.findByTestId("tz-label")).toHaveTextContent(/Tokyo|JST|Japan/);
    cleanup();
    renderPage({ timezone: "UTC" });
    await screen.findByTestId("next-game-time");
    expect(screen.queryByTestId("tz-label")).not.toBeInTheDocument();
  });

  it("shows no countdown more than a day away", async () => {
    renderPage();
    await screen.findByTestId("next-game-time");
    expect(screen.queryByTestId("next-game-sub")).not.toBeInTheDocument();
  });

  it("while the game is on, shows a 'Live now' pill instead of a countdown and the roster stays open", async () => {
    renderPage({ dateTime: new Date(Date.now() - 30 * 60_000).toISOString() });
    expect(await screen.findByTestId("live-pill")).toHaveTextContent("Live now");
    expect(screen.queryByTestId("next-game-sub")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "I'm in" })).toBeInTheDocument();
  });

  it("after a weekly game ends it does not show the finished roster as the next game", async () => {
    renderPage({ isRecurring: true, recurrenceRule: WEEKLY, dateTime: new Date(Date.now() - 3 * HOUR).toISOString(), players: rows(5) });
    expect(await screen.findByText("Sign-ups open in a moment")).toBeInTheDocument();
    expect(screen.queryByTestId("lineup")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rsvp-row")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "I'm in" })).not.toBeInTheDocument();
    // …and the date it names is a future one, not the day that just ended.
    const finished = new Date(Date.now() - 3 * HOUR);
    const finishedDay = formatDateInTz(finished, "en", "UTC", { weekday: "long", day: "numeric", month: "long" });
    expect(screen.getByTestId("date-tile")).not.toHaveAccessibleName(finishedDay);
    expect(screen.getByTestId("date-tile")).toHaveAccessibleName(/^\w+day \d{1,2} \w+$/);
    expect(screen.getByTestId("next-game-time")).toHaveTextContent(/^\d{2}:\d{2}$/);
  });

  it("after a one-off game ends there is no next game, so the block renders nothing", async () => {
    renderPage({ dateTime: new Date(Date.now() - 3 * HOUR).toISOString(), players: rows(5) });
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByTestId("next-game")).not.toBeInTheDocument();
  });

  it("a cancelled game offers no RSVP and no lineup", async () => {
    renderPage({ gameStatus: "cancelled", players: rows(3) });
    await screen.findByRole("heading", { level: 2, name: "This game was cancelled" });
    expect(screen.queryByTestId("next-game")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "I'm in" })).not.toBeInTheDocument();
  });
});

describe("Next game — the RSVP row", () => {
  it("asks a signed-out visitor to sign in", async () => {
    mockSession.data = null;
    renderPage();
    expect(await screen.findByRole("button", { name: "Sign in to join" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "I'm in" })).not.toBeInTheDocument();
  });

  it("offers 'I'm in' and 'Can't make it' to a signed-in viewer who is not on the list", async () => {
    renderPage({ players: rows(3) });
    expect(await screen.findByRole("button", { name: "I'm in" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Can't make it" })).toBeInTheDocument();
  });

  it("offers the bench when the list is full", async () => {
    renderPage({ maxPlayers: 3, players: rows(3) });
    expect(await screen.findByRole("button", { name: "Join the bench" })).toBeInTheDocument();
  });

  it("says once, in one plain sentence, what the bench means when the game is full — and not when it is not", async () => {
    renderPage({ maxPlayers: 3, players: rows(3) });
    await screen.findByRole("button", { name: "Join the bench" });
    expect(screen.getAllByText("The game is full. You'll be on the bench and move up if someone drops out.")).toHaveLength(1);
    cleanup();
    renderPage({ maxPlayers: 5, players: rows(3) });
    await screen.findByRole("button", { name: "I'm in" });
    expect(screen.queryByText(/You'll be on the bench/)).not.toBeInTheDocument();
  });

  it("joins: the slot fills at once, and the request carries the name, an idempotency key and the client id", async () => {
    const user = userEvent.setup();
    renderPage({ players: rows(2) });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.on("POST", "/players", async () => { await gate; server.state.event.players.push(me); return { ok: true, resolvedName: "Jose Silva", anonymous: false }; });
    await user.click(await screen.findByRole("button", { name: "I'm in" }));
    // Optimistic: believed before the server answers.
    expect(await screen.findByText("You're in")).toBeInTheDocument();
    expect(screen.getByTestId("lineup-list")).toHaveTextContent("Jose Silva");
    release();
    await waitFor(() => expect(server.sent("POST", "/players")).toHaveLength(1));
    const call = server.sent("POST", "/players")[0];
    expect(call.body).toEqual({ name: "Jose Silva", linkToAccount: true });
    expect(call.headers["Idempotency-Key"]).toEqual(expect.any(String));
    expect(call.headers["X-Client-Id"]).toEqual(expect.any(String));
    await waitFor(() => expect(screen.getByText("3 of 10 are in")).toBeInTheDocument());
    expect(screen.getByText("You're in")).toBeInTheDocument();
  });

  it("a second tap while the first request is running sends nothing more", async () => {
    const user = userEvent.setup();
    renderPage();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    serverJoins();
    server.on("POST", "/players", async () => { await gate; server.state.event.players.push(me); return { ok: true, resolvedName: "Jose Silva" }; });
    const button = await screen.findByRole("button", { name: "I'm in" });
    await user.dblClick(button);
    release();
    await waitFor(() => expect(screen.getByText("You're in")).toBeInTheDocument());
    expect(server.sent("POST", "/players")).toHaveLength(1);
  });

  it("puts the row back and says what happened in plain words when the server refuses", async () => {
    const user = userEvent.setup();
    renderPage({ players: rows(2) });
    server.on("POST", "/players", () => respond(500, { error: "boom" }));
    await user.click(await screen.findByRole("button", { name: "I'm in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't add you to the game. Check your connection and try again.");
    expect(screen.queryByText("boom")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Options for Jose Silva/ })).not.toBeInTheDocument();
    expect(screen.getAllByTestId("roster-row")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "I'm in" })).toBeEnabled();
  });

  it("tells a viewer the bench is full in plain words, not the server's sentence", async () => {
    const user = userEvent.setup();
    renderPage({ maxPlayers: 2, players: rows(4) });
    server.on("POST", "/players", () => respond(400, { error: "The bench is full (maximum 2 bench players)." }));
    await user.click(await screen.findByRole("button", { name: "Join the bench" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The bench is full (maximum 2 bench players).");
  });

  it("opens the payment dialog, not an error, when the server answers 402 PAYMENT_GATE", async () => {
    const user = userEvent.setup();
    renderPage();
    server.on("POST", "/players", () => respond(402, { error: "You must settle your outstanding balance before joining.", code: "PAYMENT_GATE" }));
    await user.click(await screen.findByRole("button", { name: "I'm in" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Options for Jose Silva/ })).not.toBeInTheDocument();
  });

  it("opens the payment dialog before sending anything when the viewer's balance says so", async () => {
    const user = userEvent.setup();
    renderPage();
    server.on("GET", "/balance", () => ({ enforcement: "hard_gate", threshold: 0, gateAmount: 5, callerBalance: { amount: 5 } }));
    await user.click(await screen.findByRole("button", { name: "I'm in" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(server.sent("POST", "/players")).toHaveLength(0);
  });

  it("says 'You're in' with the team once teams are drawn: a chosen name as it is, a stock one as 'Team 1' / 'Team 2'", async () => {
    renderPage({ players: [me, ...rows(1)], teamResults: [{ id: "t1", name: "Gunas", members: [{ name: "Jose Silva", order: 0 }] }, { id: "t2", name: "Ninjas", members: [{ name: "Player 0", order: 0 }] }] });
    expect(await screen.findByTestId("rsvp-status")).toHaveTextContent("You're in · Gunas");
    cleanup();
    renderPage({ players: [me, ...rows(1)], teamResults: [{ id: "t1", name: "Ninjas", members: [{ name: "Player 0", order: 0 }] }, { id: "t2", name: "Gunas", members: [{ name: "Jose Silva", order: 0 }] }] });
    expect(await screen.findByTestId("rsvp-status")).toHaveTextContent("You're in · Team 2");
  });

  it("says where on the bench the viewer is", async () => {
    renderPage({ maxPlayers: 2, players: [...rows(2), me] });
    expect(await screen.findByTestId("rsvp-status")).toHaveTextContent("You're on the bench (#1)");
  });

  it("does not treat an unlinked row that merely shares the viewer's name as the viewer", async () => {
    renderPage({ players: [{ id: "p-1", name: "José Silva", userId: null }] });
    expect(await screen.findByRole("button", { name: "I'm in" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Options for Jose Silva/ })).not.toBeInTheDocument();
  });

  it("does not treat a linked row owned by another account as the viewer", async () => {
    renderPage({ players: [{ id: "p-1", name: "Jose Silva", userId: "u-someone-else" }] });
    expect(await screen.findByRole("button", { name: "I'm in" })).toBeInTheDocument();
  });

  it("starts as 'You're out' when the viewer already said they can't make it", async () => {
    renderPage({}, (s) => s.on("GET", "/rsvp", () => ({ status: "no" })));
    expect(await screen.findByTestId("rsvp-status")).toHaveTextContent("You're out");
  });
});

describe("Next game — changing your answer", () => {
  it("'Can't make it' from the choose row records the answer without touching the list, then 'Change' brings 'I'm in' back", async () => {
    const user = userEvent.setup();
    renderPage({ players: rows(2) });
    await user.click(await screen.findByRole("button", { name: "Can't make it" }));
    expect(await screen.findByText("You're out")).toBeInTheDocument();
    const call = server.sent("POST", "/rsvp")[0];
    expect(call.body).toEqual({ status: "no" });
    expect(server.sent("POST", "/leave")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Change my answer" }));
    serverJoins();
    await user.click(screen.getByRole("button", { name: "I'm in" }));
    expect(await screen.findByText("You're in")).toBeInTheDocument();
  });

  it("rolls the answer back when it cannot be saved", async () => {
    const user = userEvent.setup();
    renderPage();
    server.on("POST", "/rsvp", () => respond(500, { error: "x" }));
    await user.click(await screen.findByRole("button", { name: "Can't make it" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save your answer. Check your connection and try again.");
    expect(screen.getByRole("button", { name: "I'm in" })).toBeInTheDocument();
  });

  it("leaving asks first, then goes through /leave, and focus lands on the row so a keyboard user is not lost", async () => {
    const user = userEvent.setup();
    renderPage({ players: [me, ...rows(3)] });
    server.on("POST", "/leave", () => { server.state.event.players = server.state.event.players.filter((p: Row) => p.id !== "me"); return { ok: true }; });
    await user.click(await screen.findByRole("button", { name: "Change my answer" }));
    // Focus moves into the panel.
    const cant = screen.getByRole("button", { name: "Can't make it" });
    expect(cant).toHaveFocus();
    await user.click(cant);
    expect(await screen.findByText("Leave this game?")).toBeInTheDocument();
    expect(server.sent("POST", "/leave")).toHaveLength(0);
    await user.click(screen.getByTestId("leave-dialog-confirm"));
    expect(await screen.findByText("You're out")).toBeInTheDocument();
    expect(server.sent("POST", "/leave")).toHaveLength(1);
    await waitFor(() => expect(screen.getByTestId("rsvp-row")).toHaveFocus());
  });

  it("offers Undo after leaving by mistake, and takes the place back with the token the server gave", async () => {
    const user = userEvent.setup();
    renderPage({ players: [me, ...rows(3)] });
    const token = { name: me.name, order: 0, userId: me.userId, removedAt: Date.now() };
    server.on("POST", "/leave", () => { server.state.event.players = server.state.event.players.filter((p: Row) => p.id !== "me"); return { ok: true, undo: token }; });
    await user.click(await screen.findByRole("button", { name: "Change my answer" }));
    await user.click(screen.getByRole("button", { name: "Can't make it" }));
    await user.click(await screen.findByTestId("leave-dialog-confirm"));
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sent("POST", "/undo-remove")).toHaveLength(1));
    expect(server.sent("POST", "/undo-remove")[0].body).toMatchObject({ name: me.name, userId: me.userId });
  });

  it("offers no Undo after leaving when the server gave no token", async () => {
    const user = userEvent.setup();
    renderPage({ players: [me, ...rows(3)] });
    server.on("POST", "/leave", () => { server.state.event.players = server.state.event.players.filter((p: Row) => p.id !== "me"); return { ok: true }; });
    await user.click(await screen.findByRole("button", { name: "Change my answer" }));
    await user.click(screen.getByRole("button", { name: "Can't make it" }));
    await user.click(await screen.findByTestId("leave-dialog-confirm"));
    await screen.findByText("You're out");
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  it("'Keep my spot' closes the panel and puts focus back on 'Change'", async () => {
    const user = userEvent.setup();
    renderPage({ players: [me] });
    await user.click(await screen.findByRole("button", { name: "Change my answer" }));
    await user.click(screen.getByRole("button", { name: "Keep my spot" }));
    expect(screen.queryByRole("button", { name: "Keep my spot" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change my answer" })).toHaveFocus();
    expect(server.sent("POST", "/leave")).toHaveLength(0);
  });

  it("puts the player back in their place when leaving fails", async () => {
    const user = userEvent.setup();
    renderPage({ players: [...rows(2), me, ...rows(1, 5)] });
    server.on("POST", "/leave", () => respond(500, { error: "x" }));
    await user.click(await screen.findByRole("button", { name: "Change my answer" }));
    await user.click(screen.getByRole("button", { name: "Can't make it" }));
    await user.click(await screen.findByTestId("leave-dialog-confirm"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save your answer");
    expect(screen.getByTestId("rsvp-status")).toHaveTextContent("You're in");
    expect(screen.getAllByTestId("roster-row")).toHaveLength(4);
    expect(screen.getByRole("button", { name: "Options for Player 0" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Options for Player 5" })).toBeInTheDocument();
  });

  it("warns about no replacement when it is within 48 hours and nobody is on the bench", async () => {
    const user = userEvent.setup();
    renderPage({ dateTime: new Date(Date.now() + 20 * HOUR).toISOString(), players: [me, ...rows(3)] });
    await user.click(await screen.findByRole("button", { name: "Change my answer" }));
    await user.click(screen.getByRole("button", { name: "Can't make it" }));
    expect(await screen.findByTestId("leave-dialog-no-replacement")).toBeInTheDocument();
  });
});

describe("Next game — deep links", () => {
  it("?action=join joins once the page is ready, and only once", async () => {
    window.history.pushState({}, "", "/events/evt-1?action=join");
    renderPage();
    serverJoins();
    await waitFor(() => expect(server.sent("POST", "/players")).toHaveLength(1), { timeout: 3000 });
    expect(await screen.findByText("You're in")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 700));
    expect(server.sent("POST", "/players")).toHaveLength(1);
  });

  it("?action=join does nothing on a game that is full of others' rows only because the viewer is already in", async () => {
    window.history.pushState({}, "", "/events/evt-1?action=join");
    renderPage({ players: [me] });
    await screen.findByText("You're in");
    await new Promise((r) => setTimeout(r, 700));
    expect(server.sent("POST", "/players")).toHaveLength(0);
  });

  it("?action=join does not recreate a row an organizer already added under the viewer's name", async () => {
    window.history.pushState({}, "", "/events/evt-1?action=join");
    renderPage({ players: [{ id: "j", name: "Jose Silva", userId: null }] });
    serverJoins();
    await new Promise((r) => setTimeout(r, 700));
    expect(server.sent("POST", "/players")).toHaveLength(0);
    expect(screen.getAllByTestId("roster-row")).toHaveLength(1);
  });

  it("?action=join finds an existing name row through the same normalisation the self-check uses", async () => {
    window.history.pushState({}, "", "/events/evt-1?action=join");
    renderPage({ players: [{ id: "j", name: "JOSÉ SILVA", userId: null }] });
    serverJoins();
    await new Promise((r) => setTimeout(r, 700));
    expect(server.sent("POST", "/players")).toHaveLength(0);
    expect(screen.getAllByTestId("roster-row")).toHaveLength(1);
  });

  it("?action=pay opens the payment dialog for the next game", async () => {
    window.history.pushState({}, "", "/events/evt-1?action=pay");
    renderPage();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("?action=rsvp scrolls to the RSVP row", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    window.history.pushState({}, "", "/events/evt-1?action=rsvp");
    renderPage();
    await screen.findByTestId("rsvp-row");
    await waitFor(() => expect(scroll).toHaveBeenCalled());
  });
});

describe("Next game — who we are still waiting for", () => {
  const invited = [
    { id: "i1", inviteId: "inv-1", name: "Joe T", userId: "u-j", image: null, channels: { email: true, webPush: false, appPush: false }, notifiedAt: new Date(Date.now() - 30 * HOUR).toISOString() },
    { id: "i2", inviteId: "inv-2", name: "Mia R", userId: null, image: null, channels: { email: false, webPush: false, appPush: false }, notifiedAt: new Date(Date.now() - 2 * HOUR).toISOString() },
  ];
  const declined = [{ id: "d1", name: "Leo K", userId: null, image: null }];

  it("is one collapsed line: '2 invited · 1 can't make it'", async () => {
    renderPage({ invited, declined });
    const toggle = await screen.findByRole("button", { name: "2 invited · 1 can't make it" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Joe T")).not.toBeInTheDocument();
  });

  it("is absent when nobody is waited for", async () => {
    renderPage();
    await screen.findByTestId("lineup-count");
    expect(screen.queryByRole("button", { name: /invited|can't make it/ })).not.toBeInTheDocument();
  });

  it("opens to show how each invite went out, with resend for an organizer once the 24 hour wait is over", async () => {
    const user = userEvent.setup();
    mockSession.data = { user: { id: "owner-9", name: "Sam" } };
    renderPage({ invited, declined });
    await user.click(await screen.findByRole("button", { name: /invited/ }));
    expect(screen.getByTestId("invite-channel-email-inv-1")).toHaveTextContent("email");
    expect(screen.getByTestId("invite-how-inv-2")).toHaveTextContent("Invited by link");
    expect(screen.getByTestId("resend-invite-inv-1")).toBeEnabled();
    // Mia was invited two hours ago: the wait is shown, not hidden behind a dead button.
    expect(screen.getByTestId("resend-invite-inv-2")).toBeDisabled();
    expect(screen.getByTestId("resend-invite-inv-2")).toHaveTextContent(/Resend in 2[12]h/);
    expect(screen.getByText("Leo K")).toBeInTheDocument();
  });

  it("resends with the invite id", async () => {
    const user = userEvent.setup();
    mockSession.data = { user: { id: "owner-9", name: "Sam" } };
    renderPage({ invited, declined: [] });
    server.on("PATCH", "/invites", () => ({ ok: true, channels: { email: true } }));
    await user.click(await screen.findByRole("button", { name: /invited/ }));
    await user.click(screen.getByTestId("resend-invite-inv-1"));
    await waitFor(() => expect(server.sent("PATCH", "/invites")).toHaveLength(1));
    expect(server.sent("PATCH", "/invites")[0].body).toEqual({ inviteId: "inv-1" });
  });

  it("lets only an organizer resend or cancel", async () => {
    const user = userEvent.setup();
    renderPage({ invited, declined: [] });
    await user.click(await screen.findByRole("button", { name: /invited/ }));
    expect(screen.queryByTestId("resend-invite-inv-1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("retract-invite-inv-1")).not.toBeInTheDocument();
  });

  it("cancels an invite after asking, with the invite id", async () => {
    const user = userEvent.setup();
    mockSession.data = { user: { id: "owner-9", name: "Sam" } };
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPage({ invited, declined: [] });
    await user.click(await screen.findByRole("button", { name: /invited/ }));
    await user.click(screen.getByTestId("retract-invite-inv-1"));
    await waitFor(() => expect(server.sent("DELETE", "/invites")).toHaveLength(1));
    expect(server.sent("DELETE", "/invites")[0].body).toEqual({ inviteId: "inv-1" });
  });

  it("does not cancel when the organizer says no", async () => {
    const user = userEvent.setup();
    mockSession.data = { user: { id: "owner-9", name: "Sam" } };
    vi.spyOn(window, "confirm").mockReturnValue(false);
    renderPage({ invited, declined: [] });
    await user.click(await screen.findByRole("button", { name: /invited/ }));
    await user.click(screen.getByTestId("retract-invite-inv-1"));
    expect(server.sent("DELETE", "/invites")).toHaveLength(0);
  });
});

describe("Next game — the page around it", () => {
  it("keeps a polled list from undoing what the viewer just did", async () => {
    const user = userEvent.setup();
    renderPage({ players: rows(1) });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.on("POST", "/players", async () => { await gate; server.state.event.players.push(me); return { ok: true, resolvedName: "Jose Silva" }; });
    await user.click(await screen.findByRole("button", { name: "I'm in" }));
    expect(await screen.findByText("You're in")).toBeInTheDocument();
    // A focus refetch lands while the write is still running, with the OLD list.
    window.dispatchEvent(new Event("focus"));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText("You're in")).toBeInTheDocument();
    expect(screen.getByTestId("lineup-list")).toHaveTextContent("Jose Silva");
    release();
    await waitFor(() => expect(within(screen.getByTestId("lineup-list")).getAllByTestId("roster-row")).toHaveLength(2));
  });

  it("keeps a polled score from undoing a goal", async () => {
    const user = userEvent.setup();
    mockSession.data = { user: { id: "owner-9", name: "Sam" } };
    renderPage({ dateTime: new Date(Date.now() - 5 * 60_000).toISOString(), gameScoreOne: 0, gameScoreTwo: 0, players: rows(1) });
    await screen.findByTestId("live-score");
    const stale = JSON.parse(JSON.stringify(server.state.event));
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.on("GET", "/api/events/evt-1", async () => { await gate; return stale; });
    server.on("POST", "/live-score", () => { server.state.event.gameScoreOne = 1; return { scoreOne: 1, scoreTwo: 0 }; });
    window.dispatchEvent(new Event("focus")); await user.click(screen.getByRole("button", { name: "Ninjas +1" }));
    await waitFor(() => expect(screen.getByTestId("score-one")).toHaveTextContent("1"));
    release(); await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByTestId("score-one")).toHaveTextContent("1");
  });

  it("uses the set band for tennis and writes the whole list when a set is tapped", async () => {
    const user = userEvent.setup();
    mockSession.data = { user: { id: "owner-9", name: "Sam" } };
    renderPage({
      sport: "tennis", dateTime: new Date(Date.now() - 5 * 60_000).toISOString(),
      gameScoreSets: [{ teamOne: 6, teamTwo: 4 }], players: rows(1),
    });
    expect(await screen.findByTestId("live-sets-score")).toBeInTheDocument();
    expect(screen.queryByTestId("live-score")).not.toBeInTheDocument();
    server.on("POST", "/live-score", (call) => { server.state.event.gameScoreSets = call.body.scoreSets; return {}; });
    await user.click(screen.getByRole("button", { name: "Increase teamOne set score" }));
    await waitFor(() => expect(JSON.stringify(server.sent("POST", "/live-score").at(-1)?.body)).toBe(JSON.stringify({ scoreSets: [{ teamOne: 7, teamTwo: 4 }] })));
    expect(screen.getByRole("button", { name: "Decrease teamOne set score" })).toBeInTheDocument();
  });
});

describe("Next game — the line-up needs no key to read it", () => {
  it("tells two people with the same initials apart by their whole names, with nothing to open first", async () => {
    renderPage({ players: [{ id: "a", name: "Joana Weiss", userId: null }, { id: "b", name: "Jack Weiss", userId: null }, { id: "c", name: "Rui Costa", userId: null }] });
    const list = await screen.findByTestId("lineup-list");
    expect(within(list).getByText("Joana Weiss")).toBeInTheDocument();
    expect(within(list).getByText("Jack Weiss")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Who's in" })).not.toBeInTheDocument();
    expect(localStorage.getItem("whos-in:evt-1")).toBeNull();
  });

  it("marks the viewer's own name by weight and colour, not with a '(you)' anyone can see", async () => {
    mockSession.data = { user: { id: "u-1", name: "Jose Silva" } };
    renderPage({ players: [{ id: "a", name: "Jose Silva", userId: "u-1" }, { id: "b", name: "Joana Weiss", userId: null }, { id: "c", name: "Jack Weiss", userId: null }] });
    const list = await screen.findByTestId("lineup-list");
    expect(list).not.toHaveTextContent("(you)");
    const mine = within(list).getAllByTestId("roster-row")[0];
    expect(mine).toHaveAttribute("data-me", "true");
    expect(within(mine).getByRole("button", { name: "Options for Jose Silva (you)" })).toBeInTheDocument();
  });
});

describe("Next game — the finished game's teams are never the next game's", () => {
  const teamResults = [
    { id: "t1", name: "Ninjas", members: [{ name: "Player 0", order: 0 }, { name: "Player 1", order: 1 }] },
    { id: "t2", name: "Gunas", members: [{ name: "Player 2", order: 0 }, { name: "Player 3", order: 1 }] },
  ];
  const ended = { isRecurring: true, recurrenceRule: WEEKLY, dateTime: new Date(Date.now() - 3 * HOUR).toISOString(), players: rows(4), teamResults };

  it("shows the teams for an open game", async () => {
    renderPage({ players: rows(4), teamResults });
    expect(await screen.findByRole("heading", { level: 3, name: "Teams" })).toBeInTheDocument();
    // They ARE the roster, grouped: the line-up is not drawn beside them.
    expect(screen.queryByTestId("lineup")).not.toBeInTheDocument();
    expect(screen.queryByTestId("lineup-count")).not.toBeInTheDocument();
  });

  it("shows the teams while the game is being played", async () => {
    renderPage({ players: rows(4), teamResults, dateTime: new Date(Date.now() - HOUR / 2).toISOString() });
    expect(await screen.findByRole("heading", { level: 3, name: "Teams" })).toBeInTheDocument();
  });

  it("hides them between the end of a weekly game and its reset (signups soon), with the frozen roster", async () => {
    renderPage(ended);
    await screen.findByText("Sign-ups open in a moment");
    expect(screen.queryByRole("heading", { name: /^Teams/ })).not.toBeInTheDocument();
    expect(screen.queryByText("Ninjas")).not.toBeInTheDocument();
    expect(screen.queryByText("Player 0")).not.toBeInTheDocument();
  });

  it("hides them after a one-off game ends: its result lives in the recap", async () => {
    renderPage({ ...ended, isRecurring: false, recurrenceRule: null });
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("heading", { name: /^Teams/ })).not.toBeInTheDocument();
  });

  it("hides them on a cancelled game", async () => {
    renderPage({ players: rows(4), teamResults, gameStatus: "cancelled" });
    await screen.findByRole("heading", { level: 2, name: "This game was cancelled" });
    expect(screen.queryByRole("heading", { name: /^Teams/ })).not.toBeInTheDocument();
  });
});

describe("Next game — a cancelled game keeps a read-only roster", () => {
  it("lists who was in, with no way to join, add or remove", async () => {
    renderPage({ gameStatus: "cancelled", players: [{ id: "a", name: "Ana Maria", userId: null }, { id: "b", name: "Beto", userId: null }], ownerId: "u-1" });
    const list = await screen.findByTestId("lineup-list");
    expect(within(list).getByText("Ana Maria")).toBeInTheDocument();
    expect(within(list).getByText("Beto")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "I'm in" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add a friend" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Options for/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId("add-capsule")).not.toBeInTheDocument();
    // The date it was to be played on is still said, struck through, since the header no longer says it.
    expect(screen.getByTestId("next-game-time")).toBeInTheDocument();
  });

  it("opens a linked name to its profile and to nothing else: no Remove on a game that is off", async () => {
    const user = userEvent.setup();
    renderPage({ gameStatus: "cancelled", players: [{ id: "a", name: "Ana Maria", userId: "u-a" }], ownerId: "u-1" });
    await user.click(await screen.findByRole("button", { name: "Options for Ana Maria" }));
    expect(screen.getByRole("link", { name: "Profile" })).toHaveAttribute("href", "/users/u-a");
    expect(screen.queryByRole("button", { name: /Remove/ })).not.toBeInTheDocument();
  });

  it("keeps the repeat and the length of a cancelled game, which the header no longer says", async () => {
    renderPage({ gameStatus: "cancelled", isRecurring: true, recurrenceRule: WEEKLY, players: rows(2) });
    await screen.findByRole("heading", { level: 2, name: "This game was cancelled" });
    expect(screen.getByTestId("repeat-pill")).toBeInTheDocument();
    expect(screen.getByTestId("next-game-length")).toHaveTextContent("90 min");
  });

  it("says nothing extra when nobody was in", async () => {
    renderPage({ gameStatus: "cancelled", players: [] });
    await screen.findByRole("heading", { level: 2, name: "This game was cancelled" });
    expect(screen.queryByTestId("lineup-list")).not.toBeInTheDocument();
  });
});
