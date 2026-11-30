import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, cleanup, waitFor, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { cssFor } from "../emotionCss";
import { WhoCollects } from "~/components/event/story/WhoCollects";

const apiRequest = vi.fn();
vi.mock("~/lib/api/client", () => ({ apiRequest: (...args: unknown[]) => apiRequest(...args) }));

type S = Record<string, unknown>;
const base: S = {
  gameId: "g1", mode: "tracked", hasCost: true, payerName: null, isPayer: false, isRosterPlayer: true,
  canClaim: true, payerDetailsUrl: null, payerHasDetails: false, vacant: false,
};
let server: S;
const POST_CLAIM = "POST /api/events/{id}/payments/payer/claim";
const POST_STAND = "POST /api/events/{id}/payments/payer/stand-down";

function setup(state: S, props: Partial<React.ComponentProps<typeof WhoCollects>> = {}) {
  server = { ...base, ...state };
  apiRequest.mockImplementation((op: string) => Promise.resolve(op.startsWith("GET ") ? server : {}));
  return renderWithTheme(
    <WhoCollects eventId="e1" enabled viewerName="Jose Silva" canManage={false} recapVisible={false} {...props} />,
  );
}

beforeEach(() => { apiRequest.mockReset(); });
afterEach(() => cleanup());

describe("WhoCollects — nobody is collecting yet", () => {
  it("offers a roster player the one thing to do: I'll collect", async () => {
    setup({});
    expect(await screen.findByText("Nobody's collecting yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "I'll collect" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Choose who" })).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Who's collecting?" })).toBeInTheDocument();
  });

  it("offers an organiser who is not on the list a way to choose someone, not a claim", async () => {
    setup({ isRosterPlayer: false }, { canManage: true });
    expect(await screen.findByText("Nobody's collecting yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Choose who" })).toHaveAttribute("href", "/events/e1/payments?collect=1");
    expect(screen.queryByRole("button", { name: "I'll collect" })).not.toBeInTheDocument();
  });

  it("offers an organiser who plays both", async () => {
    setup({}, { canManage: true });
    await screen.findByText("Nobody's collecting yet");
    expect(screen.getByRole("button", { name: "I'll collect" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Choose who" })).toBeInTheDocument();
  });

  it("only informs someone who is neither on the list nor an organiser", async () => {
    setup({ isRosterPlayer: false });
    expect(await screen.findByText("Nobody's collecting yet")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("treats a stood-down payer as nobody", async () => {
    setup({ payerName: "Josie", vacant: true });
    expect(await screen.findByText("Nobody's collecting yet")).toBeInTheDocument();
    expect(screen.queryByText(/Josie/)).not.toBeInTheDocument();
  });
});

describe("WhoCollects — claiming", () => {
  it("believes the claim at once, says so politely, and reads the real state afterwards", async () => {
    const user = userEvent.setup();
    setup({});
    apiRequest.mockImplementation((op: string) => {
      if (op.startsWith("GET ")) return Promise.resolve(server);
      server = { ...server, payerName: "Jose Silva", isPayer: true, vacant: false, payerDetailsUrl: "/users/u1#payment-details", payerHasDetails: false };
      return new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 20));
    });
    await user.click(await screen.findByRole("button", { name: "I'll collect" }));

    // Before the server has answered.
    expect(screen.getByText("You're collecting")).toBeInTheDocument();
    expect(apiRequest).toHaveBeenCalledWith(POST_CLAIM, expect.objectContaining({ params: { id: "e1" } }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("You're collecting for the next game"));
    // The payer has nothing to be paid through: told here, with where to fix it.
    expect(await screen.findByTestId("collect-needs-details")).toHaveTextContent("Add how people should pay you — otherwise the reminder has no link");
    expect(screen.getByRole("link", { name: "Add payment details" })).toHaveAttribute("href", "/users/u1#payment-details");
  });

  it("puts everything back and says what happened, in words, when the server refuses", async () => {
    const user = userEvent.setup();
    setup({});
    apiRequest.mockImplementation((op: string) => (op.startsWith("GET ") ? Promise.resolve(server) : Promise.reject(new Error("403"))));
    await user.click(await screen.findByRole("button", { name: "I'll collect" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("That didn't work. Try again.");
    expect(screen.getByText("Nobody's collecting yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "I'll collect" })).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("posts once for a double tap", async () => {
    setup({});
    let release: () => void = () => {};
    apiRequest.mockImplementation((op: string) =>
      op.startsWith("GET ") ? Promise.resolve(server) : new Promise((resolve) => { release = () => resolve({}); }));
    const button = await screen.findByRole("button", { name: "I'll collect" });
    fireEvent.click(button);
    fireEvent.click(button);
    release();
    await waitFor(() => expect(apiRequest.mock.calls.filter(([op]) => op === POST_CLAIM)).toHaveLength(1));
  });
});

describe("WhoCollects — someone else is collecting", () => {
  it("names them, and asks before taking over", async () => {
    const user = userEvent.setup();
    setup({ payerName: "Josie", payerHasDetails: true });
    expect(await screen.findByText("Josie is collecting")).toBeInTheDocument();
    const takeOver = screen.getByRole("button", { name: "Take over from Josie" });
    expect(takeOver).toHaveTextContent("Take over");

    await user.click(takeOver);
    const dialog = await screen.findByRole("dialog", { name: "Take over collecting?" });
    expect(within(dialog).getByText("Josie is collecting. Take over?")).toBeInTheDocument();
    expect(apiRequest).not.toHaveBeenCalledWith(POST_CLAIM, expect.anything());
    await user.click(within(dialog).getByRole("button", { name: "Take over" }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(POST_CLAIM, expect.anything()));
  });

  it("changes nothing when the dialog is cancelled", async () => {
    const user = userEvent.setup();
    setup({ payerName: "Josie", payerHasDetails: true });
    await user.click(await screen.findByRole("button", { name: "Take over from Josie" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(apiRequest).not.toHaveBeenCalledWith(POST_CLAIM, expect.anything());
    expect(screen.getByText("Josie is collecting")).toBeInTheDocument();
  });

  it("offers an organiser Change, to the payments page", async () => {
    setup({ payerName: "Josie", payerHasDetails: true, isRosterPlayer: false }, { canManage: true });
    await screen.findByText("Josie is collecting");
    expect(screen.getByRole("link", { name: "Change" })).toHaveAttribute("href", "/events/e1/payments?collect=1");
    expect(screen.queryByRole("button", { name: /Take over/ })).not.toBeInTheDocument();
  });

  it("says plainly that the payer has not said how to pay, to people who cannot fix it", async () => {
    setup({ payerName: "Josie", payerHasDetails: false });
    expect(await screen.findByTestId("collect-no-details")).toHaveTextContent("Josie hasn't said how to pay yet");
    expect(screen.queryByTestId("collect-needs-details")).not.toBeInTheDocument();
  });

  it("says nothing about details once there are some", async () => {
    setup({ payerName: "Josie", payerHasDetails: true });
    await screen.findByText("Josie is collecting");
    expect(screen.queryByTestId("collect-no-details")).not.toBeInTheDocument();
  });
});

describe("WhoCollects — you are collecting", () => {
  it("lets you stand down, and tells you it happened", async () => {
    const user = userEvent.setup();
    setup({ payerName: "Jose Silva", isPayer: true, payerHasDetails: true });
    apiRequest.mockImplementation((op: string) => {
      if (op.startsWith("GET ")) return Promise.resolve(server);
      server = { ...server, vacant: true, isPayer: false };
      return Promise.resolve({ ok: true });
    });
    expect(await screen.findByText("You're collecting")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "I can't this week" }));

    expect(apiRequest).toHaveBeenCalledWith(POST_STAND, expect.objectContaining({ params: { id: "e1" } }));
    expect(screen.getByText("Nobody's collecting yet")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("You stood down. Nobody is collecting"));
  });

  it("restores the role when standing down fails", async () => {
    const user = userEvent.setup();
    setup({ payerName: "Jose Silva", isPayer: true, payerHasDetails: true });
    apiRequest.mockImplementation((op: string) => (op.startsWith("GET ") ? Promise.resolve(server) : Promise.reject(new Error("500"))));
    await user.click(await screen.findByRole("button", { name: "I can't this week" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("You're collecting")).toBeInTheDocument();
  });

  it("asks only the payer to say how they are paid, and only while nothing is shared", async () => {
    setup({ payerName: "Jose Silva", isPayer: true, payerHasDetails: false, payerDetailsUrl: "/users/u1#payment-details" });
    expect(await screen.findByTestId("collect-needs-details")).toBeInTheDocument();
    cleanup();
    setup({ payerName: "Jose Silva", isPayer: true, payerHasDetails: true, payerDetailsUrl: null });
    await screen.findByText("You're collecting");
    expect(screen.queryByTestId("collect-needs-details")).not.toBeInTheDocument();
  });

  it("does not ask when the event itself supplies the details", async () => {
    // Profile shares nothing, but the organiser typed an account for the event: the reminder has a link already.
    setup({ payerName: "Jose Silva", isPayer: true, payerHasDetails: true, payerDetailsUrl: "/users/u1#payment-details" });
    await screen.findByText("You're collecting");
    expect(screen.queryByTestId("collect-needs-details")).not.toBeInTheDocument();
  });
});

describe("WhoCollects — when it is not asked", () => {
  it.each([
    ["an untracked game", { mode: "untracked" }, true],
    ["a game with no cost", { hasCost: false }, true],
  ])("is not there for %s", async (_name, state, enabled) => {
    setup(state as S, { enabled });
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(screen.queryByTestId("who-collects")).not.toBeInTheDocument();
  });

  it("does not even ask the server while the game is not one to collect for", () => {
    setup({}, { enabled: false });
    expect(apiRequest).not.toHaveBeenCalled();
    expect(screen.queryByTestId("who-collects")).not.toBeInTheDocument();
  });

  it("is not there when the server will not say (signed out, locked)", async () => {
    server = base;
    apiRequest.mockRejectedValue(new Error("401"));
    renderWithTheme(<WhoCollects eventId="e1" enabled viewerName={null} canManage={false} recapVisible={false} />);
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(screen.queryByTestId("who-collects")).not.toBeInTheDocument();
  });
});

describe("WhoCollects — which game it is about", () => {
  it("says it is the next game when a recap of the last one is on the page", async () => {
    setup({ payerName: "Josie", payerHasDetails: true }, { recapVisible: true });
    expect(await screen.findByText("Next game: Josie is collecting")).toBeInTheDocument();
    cleanup();
    setup({}, { recapVisible: true });
    expect(await screen.findByText("Next game: Nobody's collecting yet")).toBeInTheDocument();
    cleanup();
    setup({ payerName: "Jose Silva", isPayer: true, payerHasDetails: true }, { recapVisible: true });
    expect(await screen.findByText("Next game: You're collecting")).toBeInTheDocument();
  });

  it("does not repeat itself when there is no recap", async () => {
    setup({ payerName: "Josie", payerHasDetails: true });
    expect(await screen.findByText("Josie is collecting")).toBeInTheDocument();
    expect(screen.queryByText(/Next game/)).not.toBeInTheDocument();
  });
});

describe("WhoCollects — reaching it", () => {
  it("makes every action a 44px target with a visible keyboard ring", async () => {
    setup({}, { canManage: true });
    await screen.findByText("Nobody's collecting yet");
    for (const el of [screen.getByRole("button", { name: "I'll collect" }), screen.getByRole("link", { name: "Choose who" })]) {
      expect(cssFor(el)).toMatch(/min-height:\s*44px/);
      expect(cssFor(el)).toMatch(/focus-visible/);
    }
  });

  it("is a labelled group, so a screen reader says what the line is about", async () => {
    setup({ payerName: "Josie", payerHasDetails: true });
    const group = await screen.findByRole("group", { name: "Who's collecting?" });
    expect(within(group).getByText("Josie is collecting")).toBeInTheDocument();
  });
});
