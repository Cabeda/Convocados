/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, afterEach } from "vitest";
import { screen, fireEvent, within, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import PrototypePage from "~/components/prototype/PrototypePage";

afterEach(() => cleanup());

describe("multi-group interactive prototype", () => {
  it("moves from invite acceptance into Sofia's week", () => {
    renderWithTheme(<PrototypePage />);
    expect(screen.getByRole("heading", { name: /A link from Miguel/ })).toBeVisible();
    expect(screen.getByText("Tuesday 5-a-side")).toBeVisible();
    expect(screen.getByText(/Marta, João, Sam and 4 more are already in/i)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "I'm in" }));
    expect(screen.getByText("You're in")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Continue to your week/ }));

    expect(screen.getByRole("heading", { name: "Your groups" })).toBeVisible();
    expect(screen.getByText("1 sheet on your shelf")).toBeVisible();
  });

  it("starts Thursday Padel from the pre-filled ghost card and adds it to the week", () => {
    renderWithTheme(<PrototypePage />);
    fireEvent.click(screen.getByRole("tab", { name: "2 · Your week" }));
    expect(screen.getByText("1 sheet on your shelf")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /Another group/i }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: /Start Thursday Padel's sheet$/ })).toBeVisible();
    expect(within(dialog).getByLabelText("Group name")).toHaveValue("Thursday Padel");
    expect(within(dialog).getByLabelText("Venue")).toHaveValue("Clube Norte");

    fireEvent.click(within(dialog).getByRole("button", { name: "Start the sheet" }));
    expect(within(dialog).getByText("Sheet started.")).toBeVisible();
    expect(within(dialog).getByText("https://convocados.app/invite/thursday-padel")).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "Copy invite link" }));
    expect(within(dialog).getByRole("status")).toHaveTextContent("Invite link copied.");

    fireEvent.click(within(dialog).getByRole("button", { name: "See it on your week" }));
    expect(screen.getByText("2 sheets on your shelf")).toBeVisible();
    expect(screen.getAllByText("Thursday Padel").length).toBeGreaterThan(0);
  });

  it("shares a match card and starts the next group at the peak moment", async () => {
    renderWithTheme(<PrototypePage />);
    fireEvent.click(screen.getByRole("tab", { name: "3 · After the match" }));

    fireEvent.click(screen.getByRole("button", { name: "Share match card" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Match card")).toBeVisible();
    expect(within(dialog).getByText("Reds")).toBeVisible();
    expect(within(dialog).getByText("Blues")).toBeVisible();
    expect(within(dialog).getByRole("link", { name: /Share to WhatsApp/ })).toHaveAttribute("href", expect.stringContaining("https://wa.me/?text="));
    fireEvent.click(within(dialog).getByRole("button", { name: "Copy summary" }));
    expect(within(dialog).getByRole("status")).toHaveTextContent("Card summary copied.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close match card" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Start Thursday padel's sheet" })).toBeVisible());
    fireEvent.click(screen.getByRole("button", { name: "Start Thursday padel's sheet" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(/Start Thursday Padel's sheet/);
  });

  it("settles money in plain language and can undo it", () => {
    renderWithTheme(<PrototypePage />);
    fireEvent.click(screen.getByRole("tab", { name: "4 · Settle up" }));

    expect(screen.getByText(/€5 in · €5 out/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Mark as paid" }));
    expect(screen.getByText("€5 to receive")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Mark as received" }));
    expect(screen.getByRole("heading", { name: "All square." })).toBeVisible();
    expect(screen.getAllByText("Settled")).toHaveLength(2);

    fireEvent.click(screen.getAllByRole("button", { name: "Undo" })[0]);
    expect(screen.getByText("€5 to pay")).toBeVisible();
  });

  it("copies an invite link and resets the demo", () => {
    renderWithTheme(<PrototypePage />);
    fireEvent.click(screen.getByRole("tab", { name: "2 · Your week" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(screen.getByRole("status")).toHaveTextContent("Invite link for Tuesday 5-a-side copied");

    fireEvent.click(screen.getByRole("button", { name: "Reset demo" }));
    expect(screen.getByRole("heading", { name: /A link from Miguel/ })).toBeVisible();
    expect(screen.getByRole("button", { name: "I'm in" })).toBeVisible();
  });

  it("toggles the prototype theme", () => {
    renderWithTheme(<PrototypePage />);
    fireEvent.click(screen.getByRole("button", { name: "Switch to dark theme" }));
    expect(screen.getByRole("button", { name: "Switch to light theme" })).toBeVisible();
  });
});
