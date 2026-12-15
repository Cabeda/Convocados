/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, vi, afterEach } from "vitest";
import { screen, fireEvent, within, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import PrototypePage from "~/components/prototype/PrototypePage";

const MATCH_SUMMARY = "Reds 3–1 Blues · Tuesday 5-a-side · Player of the match: Marta Silva · https://convocados.app/events/tuesday-5s";

function stubClipboard(write: (text: string) => Promise<void> = () => Promise.resolve()) {
  const writeText = vi.fn(write);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  return writeText;
}

afterEach(() => {
  cleanup();
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
});

describe("multi-group interactive prototype", () => {
  it("moves from invite acceptance into Sofia's week and supports declining", () => {
    renderWithTheme(<PrototypePage />);
    expect(screen.getByRole("heading", { name: /A link from Miguel/ })).toBeVisible();
    expect(screen.getByText("Tuesday 5-a-side")).toBeVisible();
    expect(screen.getByText(/Marta, João, Sam and 4 more are already in/i)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Can't make it" }));
    expect(screen.getByText("Not this week")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Actually, count me in" }));

    fireEvent.click(screen.getByRole("button", { name: "I'm in" }));
    expect(screen.getByText("You're in")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Continue to your week/ }));

    expect(screen.getByRole("heading", { name: "Your groups" })).toBeVisible();
    expect(screen.getByText("1 sheet on your shelf")).toBeVisible();
    expect(screen.getByText("8 of 10 in")).toBeVisible();
    expect(screen.getAllByText("Tomás").length).toBeGreaterThan(0);
  });

  it("starts Thursday Padel from the pre-filled ghost card, shares the same invite link as the sheet, and adds it to the week", async () => {
    const writeText = stubClipboard();
    renderWithTheme(<PrototypePage />);
    fireEvent.click(screen.getByRole("tab", { name: "2 · Your week" }));
    expect(screen.getByText("1 sheet on your shelf")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /Another group/i }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: /Start Thursday Padel's sheet$/ })).toBeVisible();
    expect(within(dialog).getByLabelText("Group name")).toHaveValue("Thursday Padel");
    expect(within(dialog).getByLabelText("Venue")).toHaveValue("Clube Norte");

    fireEvent.change(within(dialog).getByLabelText("Group name"), { target: { value: "Thursday Padel Club" } });
    fireEvent.change(within(dialog).getByLabelText("Venue"), { target: { value: "Clube Atlântico" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Start the sheet" }));
    expect(within(dialog).getByText("Sheet started.")).toBeVisible();
    expect(within(dialog).getByText("https://convocados.app/invite/thursday-padel-club")).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "Copy invite link" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://convocados.app/invite/thursday-padel-club"));
    expect(within(dialog).getByRole("status")).toHaveTextContent("Invite link copied.");

    fireEvent.click(within(dialog).getByRole("button", { name: "See it on your week" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByText("2 sheets on your shelf")).toBeVisible();
    expect(screen.getAllByText("Thursday Padel Club").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Clube Atlântico · 20:00/).length).toBeGreaterThan(0);

    const selectedSheet = screen.getByTestId("selected-sheet");
    writeText.mockClear();
    fireEvent.click(within(selectedSheet).getByRole("button", { name: "Copy invite link" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://convocados.app/invite/thursday-padel-club"));

    const openSheet = screen.getByRole("button", { name: "Open sheet" });
    fireEvent.click(openSheet);
    await waitFor(() => expect(within(selectedSheet).getAllByText("Tuesday 5-a-side").length).toBeGreaterThan(0));
    expect(within(selectedSheet).getByText("Reds · You're here")).toBeVisible();
    writeText.mockClear();
    fireEvent.click(within(selectedSheet).getByRole("button", { name: "Copy invite link" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://convocados.app/invite/tuesday-5-a-side"));

    expect(screen.getByText(/Sunday Football with other friends/i)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Another group/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toHaveTextContent(/Start Sunday Football's sheet/));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("tab", { name: "3 · After the match" }));
    expect(screen.getByRole("heading", { name: "Thursday Padel is already on your week." })).toBeVisible();
    expect(screen.getByRole("button", { name: "Back to your week" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Start Thursday padel's sheet" })).not.toBeInTheDocument();
  });

  it("shares a match card and starts the next group at the peak moment", async () => {
    const writeText = stubClipboard();
    renderWithTheme(<PrototypePage />);
    fireEvent.click(screen.getByRole("tab", { name: "3 · After the match" }));

    fireEvent.click(screen.getByRole("button", { name: "Share match card" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Match card")).toBeVisible();
    expect(within(dialog).getByText("Reds")).toBeVisible();
    expect(within(dialog).getByText("Blues")).toBeVisible();
    const shareHref = within(dialog).getByRole("link", { name: /Share to WhatsApp/ }).getAttribute("href");
    expect(shareHref).toContain("https://wa.me/?text=");
    expect(decodeURIComponent(shareHref)).toContain("Reds 3–1 Blues");
    expect(decodeURIComponent(shareHref)).toContain("https://convocados.app/events/tuesday-5s");

    fireEvent.click(within(dialog).getByRole("button", { name: "Copy summary" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(MATCH_SUMMARY));
    expect(within(dialog).getByRole("status")).toHaveTextContent("Card summary copied.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close match card" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Start Thursday padel's sheet" })).toBeVisible());
    fireEvent.click(screen.getByRole("button", { name: "Start Thursday padel's sheet" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(/Start Thursday Padel's sheet/);
  });

  it("settles money in plain language, copies only the payable handle, and can undo it", async () => {
    const writeText = stubClipboard();
    renderWithTheme(<PrototypePage />);
    fireEvent.click(screen.getByRole("tab", { name: "4 · Settle up" }));

    const marta = screen.getByTestId("charge-marta-tuesday");
    const joao = screen.getByTestId("charge-joao-tuesday");
    expect(screen.getByText(/€5 in · €5 out/)).toBeVisible();

    fireEvent.click(within(marta).getByRole("button", { name: "Copy MB WAY" }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("912 345 678"));
    writeText.mockClear();
    fireEvent.click(within(joao).getByRole("button", { name: "Copy my MB WAY" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("911 111 111"));
    expect(writeText).not.toHaveBeenCalledWith(expect.stringContaining("MB WAY"));

    fireEvent.click(within(marta).getByRole("button", { name: "Mark as paid" }));
    expect(screen.getByText("€5 to receive")).toBeVisible();
    fireEvent.click(within(joao).getByRole("button", { name: "Mark as received" }));
    expect(screen.getByRole("heading", { name: "All square." })).toBeVisible();
    expect(screen.getAllByText("Settled")).toHaveLength(2);

    fireEvent.click(within(marta).getByRole("button", { name: "Undo" }));
    expect(within(marta).getByText("To pay")).toBeVisible();
    expect(within(joao).getByText("Settled")).toBeVisible();
    expect(screen.getByText("€5 to pay")).toBeVisible();

    fireEvent.click(within(joao).getByRole("button", { name: "Undo" }));
    expect(within(joao).getByText("To receive")).toBeVisible();
    expect(screen.getByText(/€5 in · €5 out/)).toBeVisible();
  });

  it("does not claim a copy succeeded when the clipboard rejects, and shows the value manually", async () => {
    const writeText = stubClipboard(() => Promise.reject(new Error("blocked")));
    renderWithTheme(<PrototypePage />);
    fireEvent.click(screen.getByRole("tab", { name: "2 · Your week" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy invite link" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Clipboard blocked — copy this link manually: https://convocados.app/invite/tuesday-5-a-side"));
    expect(screen.queryByText(/Invite link for Tuesday 5-a-side copied/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Another group/i }));
    let dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Start the sheet" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Copy invite link" }));
    await waitFor(() => expect(within(dialog).getByRole("status")).toHaveTextContent("Clipboard blocked — select the link above and copy it manually."));
    expect(within(dialog).queryByText("Invite link copied.")).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "See it on your week" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("tab", { name: "3 · After the match" }));
    fireEvent.click(screen.getByRole("button", { name: "Share match card" }));
    dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Copy summary" }));
    await waitFor(() => expect(within(dialog).getByRole("status")).toHaveTextContent(`Clipboard blocked — copy this summary manually: ${MATCH_SUMMARY}`));
    expect(within(dialog).queryByText("Card summary copied.")).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close match card" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("tab", { name: "4 · Settle up" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Copy MB WAY" })[0]);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Clipboard blocked — copy this MB WAY number manually: 912 345 678"));
    expect(screen.queryByText(/MB WAY details copied/)).not.toBeInTheDocument();
    expect(writeText).toHaveBeenCalled();
  });

  it("resets invite, groups, selected sheet, charges and notices", async () => {
    stubClipboard();
    renderWithTheme(<PrototypePage />);
    fireEvent.click(screen.getByRole("button", { name: "I'm in" }));
    fireEvent.click(screen.getByRole("button", { name: /Continue to your week/ }));

    fireEvent.click(screen.getByRole("button", { name: /Another group/i }));
    fireEvent.click(screen.getByRole("button", { name: "Start the sheet" }));
    fireEvent.click(screen.getByRole("button", { name: "See it on your week" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByText("2 sheets on your shelf")).toBeVisible();

    fireEvent.click(screen.getByRole("tab", { name: "4 · Settle up" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark as paid" }));
    expect(screen.getByText("Settled")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Copy my MB WAY" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("MB WAY details copied"));

    fireEvent.click(screen.getByRole("button", { name: "Reset demo" }));
    expect(screen.getByRole("heading", { name: /A link from Miguel/ })).toBeVisible();
    expect(screen.getByRole("button", { name: "I'm in" })).toBeVisible();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "2 · Your week" }));
    expect(screen.getByText("1 sheet on your shelf")).toBeVisible();
    expect(screen.queryByText("Thursday Padel")).not.toBeInTheDocument();
    expect(screen.getByText("Reds · You're here")).toBeVisible();

    fireEvent.click(screen.getByRole("tab", { name: "4 · Settle up" }));
    expect(screen.getByText(/€5 in · €5 out/)).toBeVisible();
    expect(screen.queryByText("Settled")).not.toBeInTheDocument();
  });

  it("toggles the prototype theme", () => {
    renderWithTheme(<PrototypePage />);
    fireEvent.click(screen.getByRole("button", { name: "Switch to dark theme" }));
    expect(screen.getByRole("button", { name: "Switch to light theme" })).toBeVisible();
  });
});
