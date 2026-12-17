// @vitest-environment jsdom
import { it, expect, afterEach, vi } from "vitest";
import { screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { LiveSetsScore } from "~/components/event/story/LiveSetsScore";
import type { SetScore } from "~/lib/scoring";

const headers = new Headers({ "Content-Type": "application/json" });
const base = {
  eventId: "e1", teamOneName: "Foxes", teamTwoName: "Lions",
  scoreSets: [] as SetScore[], onChange: vi.fn(), beginWrite: vi.fn(() => () => {}),
};
const posted = (mock: ReturnType<typeof vi.fn>, call: number) =>
  JSON.parse(String((mock.mock.calls[call] as unknown as [string, RequestInit])[1].body)) as { scoreSets: SetScore[] };
const stubFetch = () => {
  const mock = vi.fn((_url: string, init: RequestInit) => {
    const scoreSets = (JSON.parse(String(init.body)) as { scoreSets: SetScore[] }).scoreSets;
    return Promise.resolve({ ok: true, status: 200, headers, json: async () => ({ scoreOne: null, scoreTwo: null, scoreSets }) });
  });
  vi.stubGlobal("fetch", mock);
  return mock;
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("shows the sets to a non-scorer without edit controls", () => {
  renderWithTheme(<LiveSetsScore {...base} scoreSets={[{ teamOne: 6, teamTwo: 4 }]} canScore={false} />);
  expect(screen.getByTestId("live-sets-score")).toHaveTextContent("6-4");
  expect(screen.queryByRole("button", { name: "Increase teamOne set score" })).toBeNull();
});

it("saves the whole list on a set tap and on a tiebreak toggle", async () => {
  const onChange = vi.fn(), mock = stubFetch();
  renderWithTheme(<LiveSetsScore {...base} scoreSets={[{ teamOne: 6, teamTwo: 4 }]} canScore onChange={onChange} />);
  fireEvent.click(screen.getByRole("button", { name: "Increase teamOne set score" }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith({ scoreOne: null, scoreTwo: null, scoreSets: [{ teamOne: 7, teamTwo: 4 }] }));
  expect(posted(mock, 0)).toEqual({ scoreSets: [{ teamOne: 7, teamTwo: 4 }] });
  expect(base.beginWrite).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Tiebreak" }));
  await waitFor(() => expect(mock).toHaveBeenCalledTimes(2));
  expect(posted(mock, 1)).toEqual({ scoreSets: [{ teamOne: 7, teamTwo: 4, tiebreakTeamOne: 0, tiebreakTeamTwo: 0 }] });
});

it("serializes two quick taps so neither is lost", async () => {
  const bodies: SetScore[][] = [];
  const releases: Array<() => void> = [];
  vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => {
    const scoreSets = (JSON.parse(String(init.body)) as { scoreSets: SetScore[] }).scoreSets;
    bodies.push(scoreSets);
    return new Promise((resolve) => {
      releases.push(() => resolve({ ok: true, status: 200, headers, json: async () => ({ scoreOne: null, scoreTwo: null, scoreSets }) }));
    });
  }));
  const onChange = vi.fn();
  renderWithTheme(<LiveSetsScore {...base} scoreSets={[{ teamOne: 0, teamTwo: 0 }]} canScore onChange={onChange} />);
  const plus = screen.getByRole("button", { name: "Increase teamOne set score" });
  fireEvent.click(plus);
  fireEvent.click(plus);
  await waitFor(() => expect(bodies).toEqual([[{ teamOne: 1, teamTwo: 0 }]]));
  releases[0]();
  await waitFor(() => expect(bodies).toEqual([[{ teamOne: 1, teamTwo: 0 }], [{ teamOne: 2, teamTwo: 0 }]]));
  releases[1]();
  await waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ scoreOne: null, scoreTwo: null, scoreSets: [{ teamOne: 2, teamTwo: 0 }] }));
});

it("clamps a decrement, caps sets at five, and shows a failed save", async () => {
  const mock = stubFetch();
  renderWithTheme(<LiveSetsScore {...base} scoreSets={[{ teamOne: 0, teamTwo: 0 }]} canScore />);
  fireEvent.click(screen.getByRole("button", { name: "Decrease teamOne set score" }));
  await waitFor(() => expect(mock).toHaveBeenCalled());
  expect(posted(mock, 0)).toEqual({ scoreSets: [{ teamOne: 0, teamTwo: 0 }] });
  fireEvent.click(screen.getByRole("button", { name: "Add set" }));
  await waitFor(() => expect(mock).toHaveBeenCalledTimes(2));
  expect(posted(mock, 1)).toEqual({ scoreSets: [{ teamOne: 0, teamTwo: 0 }, { teamOne: 0, teamTwo: 0 }] });
  cleanup();
  renderWithTheme(<LiveSetsScore {...base} scoreSets={Array.from({ length: 5 }, () => ({ teamOne: 0, teamTwo: 0 }))} canScore />);
  expect(screen.getByRole("button", { name: "Add set" })).toBeDisabled();
  cleanup();
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
  renderWithTheme(<LiveSetsScore {...base} scoreSets={[{ teamOne: 0, teamTwo: 0 }]} canScore />);
  fireEvent.click(screen.getByRole("button", { name: "Increase teamOne set score" }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  // A failed tap restores the last confirmed list: the next tap posts 1, not 2.
  const retry = stubFetch();
  fireEvent.click(screen.getByRole("button", { name: "Increase teamOne set score" }));
  await waitFor(() => expect(retry).toHaveBeenCalled());
  expect(posted(retry, 0)).toEqual({ scoreSets: [{ teamOne: 1, teamTwo: 0 }] });
});
