import { describe, expect, it, afterEach } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { StakesPreview } from "~/components/StakesPreview";
import type { PlayerProjection, StakesScenario } from "~/lib/stakesPreview";

function stake(name: string, crewId: string | null, crewName: string | null, contribution: number): PlayerProjection {
  return {
    name, side: "teamOne", crewId, crewName, contribution, rpDelta: contribution,
    rankBefore: 3, rankAfter: 3 + contribution, tierBefore: 1, tierAfter: 1, provisional: false,
    positionBefore: 1, positionAfter: 1, placeBefore: 1, placeAfter: 1, passed: 0,
  };
}

const scenario: StakesScenario = {
  outcome: "teamOne",
  players: [],
  crews: [
    { crewId: "c1", name: "Sharks", roundScore: 2, membersInLineup: 2, positionBefore: 2, positionAfter: 1, passed: 1 },
    { crewId: "c2", name: "Wolves", roundScore: 0, membersInLineup: 1, positionBefore: 1, positionAfter: 2, passed: -1 },
  ],
};

afterEach(cleanup);

describe("StakesPreview (Crew race strip)", () => {
  it("renders the Crew race sorted by projected position with movement and round scores", () => {
    renderWithTheme(
      <StakesPreview seasonName="Season 1" roundAvailable roundsCounted={3} scenario={scenario} />,
    );
    const strip = screen.getByTestId("stakes-preview");
    expect(strip).toHaveTextContent("Sharks");
    expect(strip).toHaveTextContent("2 pts");
    expect(strip).toHaveTextContent("#1");
    expect(strip).toHaveTextContent("▲1");
    expect(strip).toHaveTextContent("Wolves");
    expect(strip).toHaveTextContent("▼1");
  });

  it("prefers the live round score derived client-side while dragging", () => {
    renderWithTheme(
      <StakesPreview seasonName="Season 1" roundAvailable roundsCounted={3} scenario={scenario} liveRoundScore={{ c1: 3 }} />,
    );
    expect(screen.getByTestId("stakes-preview")).toHaveTextContent("3 pts");
  });

  it("names the live lineup behind a live score, not the last projection's lineup", () => {
    renderWithTheme(
      <StakesPreview
        seasonName="Season 1" roundAvailable roundsCounted={3}
        scenario={{ ...scenario, players: [stake("Ana", "c1", "Sharks", 3)] }}
        liveRoundScore={{ c1: 0 }}
        liveMembers={{ c1: ["Bia"] }}
      />,
    );
    expect(screen.getByTestId("stakes-preview")).toHaveTextContent("0 pts");
    expect(screen.getByTestId("stakes-counted-c1")).toHaveTextContent("Bia");
    expect(screen.getByTestId("stakes-counted-c1")).not.toHaveTextContent("Ana");
  });

  it("names the members whose points count toward each Crew's projected result", () => {
    renderWithTheme(
      <StakesPreview
        seasonName="Season 1" roundAvailable roundsCounted={3}
        scenario={{
          ...scenario,
          players: [
            stake("Ana", "c1", "Sharks", 3),
            stake("Bia", "c1", "Sharks", 1),
            // A free agent: their points never reach a Crew's mean.
            stake("Caio", null, null, 3),
          ],
        }}
      />,
    );
    expect(screen.getByTestId("stakes-counted-c1")).toHaveTextContent("Ana, Bia");
    expect(screen.getByTestId("stakes-counted-c1")).not.toHaveTextContent("Caio");
  });

  it("explains when the Season has no rounds left", () => {
    renderWithTheme(
      <StakesPreview seasonName="Season 1" roundAvailable={false} roundsCounted={8} scenario={null} />,
    );
    expect(screen.getByTestId("stakes-preview-no-round")).toHaveTextContent(/rounds are played/);
  });

  it("renders nothing before the projection arrives", () => {
    renderWithTheme(
      <StakesPreview seasonName="Season 1" roundAvailable roundsCounted={3} scenario={null} />,
    );
    expect(screen.queryByTestId("stakes-preview")).not.toBeInTheDocument();
  });
});
