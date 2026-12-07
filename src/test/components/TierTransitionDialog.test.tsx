import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { TierTransitionDialog } from "~/components/TierTransitionDialog";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const you = (tier: number) => [{ name: "Ana", tier }, { name: "Rui", tier: 0 }];

describe("TierTransitionDialog", () => {
  it("stays quiet the first time it sees a player — everyone has a Tier from game one", () => {
    renderWithTheme(<TierTransitionDialog players={you(0)} seasonId="s1" youName="Ana" />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(localStorage.getItem("rank:tier:s1:Ana")).toBe("0");
  });

  it("celebrates a promotion, naming the new Tier", () => {
    localStorage.setItem("rank:tier:s1:Ana", "1");
    renderWithTheme(<TierTransitionDialog players={you(2)} seasonId="s1" youName="Ana" />);
    expect(screen.getByRole("dialog")).toHaveTextContent("You reached Gold!");
  });

  it("explains a drop as the Season's cut-offs moving, never as a provisional state", () => {
    localStorage.setItem("rank:tier:s1:Ana", "3");
    renderWithTheme(<TierTransitionDialog players={you(2)} seasonId="s1" youName="Ana" />);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(/cut-offs/);
    expect(dialog).toHaveTextContent("Gold");
    expect(document.body.textContent).not.toMatch(/provisional|soft-reset|fresh start/i);
  });

  it("fires once: the same Tier on the next poll shows nothing new", () => {
    localStorage.setItem("rank:tier:s1:Ana", "2");
    renderWithTheme(<TierTransitionDialog players={you(2)} seasonId="s1" youName="Ana" />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does nothing when the viewer is not in the table", () => {
    renderWithTheme(<TierTransitionDialog players={you(2)} seasonId="s1" youName="Zed" />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
