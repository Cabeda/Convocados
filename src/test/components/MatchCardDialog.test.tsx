import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import MatchCardDialog from "~/components/MatchCardDialog";

afterEach(() => cleanup());

describe("MatchCardDialog", () => {
  it("shows the real score and links the peak-moment starter", () => {
    render(
      <MatchCardDialog
        open
        onClose={vi.fn()}
        eventId="evt-1"
        eventTitle="Tuesday 5-a-side"
        eventLocation="Riverside"
        dateLabel="Tue 16 Dec"
        teamOneName="Reds"
        teamTwoName="Blues"
        scoreOne={3}
        scoreTwo={1}
      />,
    );
    expect(screen.getByRole("dialog", { name: "Match card" })).toBeInTheDocument();
    expect(screen.getByText("Reds")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("Blues")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start another group's sheet" }))
      .toHaveAttribute("href", "/dashboard?startAnotherGroup=1");
  });
});
