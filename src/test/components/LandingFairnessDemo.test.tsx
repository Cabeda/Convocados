/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, afterEach } from "vitest";
import { screen, cleanup, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import LandingFairnessDemo from "~/components/LandingFairnessDemo";

afterEach(() => cleanup());

describe("LandingFairnessDemo", () => {
  it("shows the random/balanced deltas and win chance after a single tap", () => {
    renderWithTheme(<LandingFairnessDemo />);
    expect(screen.queryByTestId("fairness-result")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("fairness-cta"));

    const result = screen.getByTestId("fairness-result");
    expect(result).toBeInTheDocument();
    expect(screen.getByTestId("fairness-random").textContent).toMatch(/\d+%/);
    expect(screen.getByTestId("fairness-balanced").textContent).toMatch(/\d+%/);
    expect(screen.getByTestId("fairness-win").textContent).toMatch(/\d+%\s*·\s*\d+%/);
    // Default skills run 1–10: a random draw is visibly less fair than a balanced one.
    const random = parseInt(screen.getByTestId("fairness-random").textContent!.match(/(\d+)%/)[1], 10);
    const balanced = parseInt(screen.getByTestId("fairness-balanced").textContent!.match(/(\d+)%/)[1], 10);
    expect(random).toBeGreaterThan(balanced);
  });

  it("clears the proof when a name is edited, so it can never go stale", () => {
    renderWithTheme(<LandingFairnessDemo />);
    fireEvent.click(screen.getByTestId("fairness-cta"));
    expect(screen.getByTestId("fairness-result")).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("fairness-name-0"), { target: { value: "Ada" } });

    expect(screen.queryByTestId("fairness-result")).not.toBeInTheDocument();
  });

  it("clears the proof when a skill is moved", () => {
    const { container } = renderWithTheme(<LandingFairnessDemo />);
    fireEvent.click(screen.getByTestId("fairness-cta"));
    expect(screen.getByTestId("fairness-result")).toBeInTheDocument();

    // MUI puts role="slider" on the thumb, so drive the underlying range input.
    const slider = container.querySelector('input[type="range"]') as HTMLInputElement;
    fireEvent.change(slider, { target: { value: "10" } });

    expect(screen.queryByTestId("fairness-result")).not.toBeInTheDocument();
  });

  it("blocks the tap and explains why when a name is blank", () => {
    renderWithTheme(<LandingFairnessDemo />);
    fireEvent.change(screen.getByTestId("fairness-name-2"), { target: { value: "   " } });

    expect(screen.getByTestId("fairness-cta")).toBeDisabled();
    expect(screen.getByTestId("fairness-invalid-hint")).toBeInTheDocument();
  });

  it("blocks the tap when two names are the same, ignoring case and whitespace", () => {
    renderWithTheme(<LandingFairnessDemo />);
    fireEvent.change(screen.getByTestId("fairness-name-1"), { target: { value: "  Ada " } });
    fireEvent.change(screen.getByTestId("fairness-name-2"), { target: { value: "ada" } });

    expect(screen.getByTestId("fairness-cta")).toBeDisabled();
    expect(screen.getByTestId("fairness-invalid-hint")).toBeInTheDocument();
  });

  it("accepts distinct names again and recomputes after a blocked state", () => {
    renderWithTheme(<LandingFairnessDemo />);
    fireEvent.change(screen.getByTestId("fairness-name-1"), { target: { value: "Ada" } });
    expect(screen.getByTestId("fairness-cta")).toBeDisabled();

    fireEvent.change(screen.getByTestId("fairness-name-1"), { target: { value: "Bea" } });
    expect(screen.getByTestId("fairness-cta")).toBeEnabled();
    fireEvent.click(screen.getByTestId("fairness-cta"));
    expect(screen.getByTestId("fairness-result")).toBeInTheDocument();
  });
});
