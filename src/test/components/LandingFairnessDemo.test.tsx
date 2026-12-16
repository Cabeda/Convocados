/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, afterEach } from "vitest";
import { screen, cleanup, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { renderWithTheme } from "../render";
import LandingFairnessDemo from "~/components/LandingFairnessDemo";

afterEach(() => cleanup());

const tapButton = () => screen.getByRole("button", { name: /Show the fair teams/i });

describe("LandingFairnessDemo", () => {
  it("shows the random and balanced deltas and the win chance on one tap", async () => {
    const user = userEvent.setup();
    renderWithTheme(<LandingFairnessDemo />);

    expect(screen.queryByTestId("fairness-demo-result")).not.toBeInTheDocument();
    await user.click(tapButton());

    expect(screen.getByTestId("fairness-demo-random-delta")).toHaveTextContent(/Random split Δ [\d.]+ pts/);
    expect(screen.getByTestId("fairness-demo-balanced-delta")).toHaveTextContent(/Balanced split Δ [\d.]+ pts/);
    expect(screen.getByTestId("fairness-demo-win-chance")).toHaveTextContent(/Team 1 52% · 48% Team 2 · Balanced/);
    // The balanced split the numbers describe is shown, all ten names once.
    const result = screen.getByTestId("fairness-demo-result");
    for (const name of ["Ana", "Ben", "Cleo", "Dan", "Eve", "Finn", "Gia", "Hugo", "Ivy", "Jay"]) {
      expect(result).toHaveTextContent(name);
    }
  });

  it("answers the same numbers on a second tap", async () => {
    const user = userEvent.setup();
    renderWithTheme(<LandingFairnessDemo />);

    await user.click(tapButton());
    const firstWin = screen.getByTestId("fairness-demo-win-chance").textContent;
    const firstRandom = screen.getByTestId("fairness-demo-random-delta").textContent;
    await user.click(tapButton());

    expect(screen.getByTestId("fairness-demo-win-chance").textContent).toBe(firstWin);
    expect(screen.getByTestId("fairness-demo-random-delta").textContent).toBe(firstRandom);
  });

  it("clears a shown result as soon as a name is edited, so a proof never goes stale", async () => {
    const user = userEvent.setup();
    renderWithTheme(<LandingFairnessDemo />);

    await user.click(tapButton());
    expect(screen.getByTestId("fairness-demo-result")).toBeInTheDocument();

    const nameField = screen.getByLabelText(/Name of player 1/i);
    await user.clear(nameField);
    await user.type(nameField, "Ana Maria");

    expect(screen.queryByTestId("fairness-demo-result")).not.toBeInTheDocument();
  });

  it("clears a shown result as soon as a skill slider moves", async () => {
    const user = userEvent.setup();
    renderWithTheme(<LandingFairnessDemo />);

    await user.click(tapButton());
    expect(screen.getByTestId("fairness-demo-result")).toBeInTheDocument();

    // Ana starts at skill 10; ArrowLeft on her slider's hidden input drops her to 9.
    const slider = screen.getAllByRole("slider")[0];
    const input = slider.tagName === "INPUT" ? slider : slider.querySelector("input");
    fireEvent.keyDown(input, { key: "ArrowLeft" });

    expect(screen.queryByTestId("fairness-demo-result")).not.toBeInTheDocument();
  });

  it("disables the tap and explains itself while a name is blank", async () => {
    const user = userEvent.setup();
    renderWithTheme(<LandingFairnessDemo />);

    await user.clear(screen.getByLabelText(/Name of player 3/i));

    expect(tapButton()).toBeDisabled();
    expect(screen.getByTestId("fairness-demo-hint")).toHaveTextContent(/10 different names/i);
  });

  it("disables the tap while two names collide", async () => {
    const user = userEvent.setup();
    renderWithTheme(<LandingFairnessDemo />);

    const second = screen.getByLabelText(/Name of player 2/i);
    await user.clear(second);
    await user.type(second, "ana");

    expect(tapButton()).toBeDisabled();
    expect(screen.getByTestId("fairness-demo-hint")).toBeInTheDocument();
  });
});
