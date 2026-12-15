// @vitest-environment jsdom
import { it, expect, afterEach, vi } from "vitest";
import { screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { LiveScore, LiveSetsScore } from "~/components/event/story/LiveScore";
const headers = new Headers({ "Content-Type": "application/json" });
const stubFetch = (body: unknown) => {
  const mock = vi.fn(() => Promise.resolve({ ok: true, status: 200, headers, json: async () => body }));
  vi.stubGlobal("fetch", mock);
  return mock;
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const base = { eventId: "e1", teamOneName: "Foxes", teamTwoName: "Lions", scoreOne: 1 as number | null, scoreTwo: null as number | null, onChange: vi.fn(), beginWrite: vi.fn(() => () => {}) };
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
it("shows the score to a non-scorer, then taps a side for one, and fails visibly when it cannot", async () => {
  renderWithTheme(<LiveScore {...base} canScore={false} />);
  expect(screen.getByTestId("score-one")).toHaveTextContent("1");
  expect(screen.queryByRole("button", { name: "Foxes +1" })).toBeNull();
  cleanup(); const mock = stubFetch({ scoreOne: 2, scoreTwo: 0 });
  renderWithTheme(<LiveScore {...base} canScore />);
  click("Foxes +1");
  await waitFor(() => expect(base.onChange).toHaveBeenCalledWith({ scoreOne: 2, scoreTwo: 0 }));
  expect(base.beginWrite).toHaveBeenCalled();
  const [url, init] = mock.mock.calls[0] as unknown as [string, RequestInit];
  expect(String(url)).toContain("/api/events/e1/live-score");
  expect(JSON.parse(String(init.body))).toEqual({ side: "one", delta: 1 });
  cleanup(); vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
  renderWithTheme(<LiveScore {...base} canScore />);
  click("Foxes +1");
  expect(await screen.findByRole("alert")).toBeInTheDocument();
});
it("saves a typed correction", async () => {
  const onChange = vi.fn(), mock = stubFetch({ scoreOne: 1, scoreTwo: 4 });
  renderWithTheme(<LiveScore {...base} canScore onChange={onChange} />);
  click("Score Lions");
  fireEvent.change(screen.getByRole("spinbutton", { name: "Lions Score" }), { target: { value: "4" } });
  click("Save score");
  await waitFor(() => expect(onChange).toHaveBeenCalledWith({ scoreOne: 1, scoreTwo: 4 }));
  expect(JSON.parse(String((mock.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ side: "two", score: 4 });
});
const setsBase = { eventId: "e1", teamOneName: "Foxes", teamTwoName: "Lions", onChange: vi.fn(), beginWrite: vi.fn(() => () => {}) };
it("shows the sets to a non-scorer with no tap targets", async () => {
  renderWithTheme(<LiveSetsScore {...setsBase} scoreSets={[{ teamOne: 6, teamTwo: 6, tiebreakTeamOne: 7, tiebreakTeamTwo: 5 }, { teamOne: 2, teamTwo: 3 }]} canScore={false} />);
  expect(screen.getByTestId("live-score")).toHaveTextContent("6-6 (7-5) · 2-3");
  expect(screen.queryByRole("button", { name: /Increase/ })).toBeNull();
});
it("saves a whole next set list on a game tap, a tiebreak tap, and a tiebreak toggle", async () => {
  const onChange = vi.fn(), mock = stubFetch({ scoreOne: null, scoreTwo: null, scoreSets: [{ teamOne: 6, teamTwo: 4 }] });
  renderWithTheme(<LiveSetsScore {...setsBase} scoreSets={[{ teamOne: 5, teamTwo: 4 }]} canScore onChange={onChange} />);
  click("Increase teamOne set score");
  await waitFor(() => expect(onChange).toHaveBeenCalledWith({ scoreOne: null, scoreTwo: null, scoreSets: [{ teamOne: 6, teamTwo: 4 }] }));
  expect(JSON.parse(String((mock.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ scoreSets: [{ teamOne: 6, teamTwo: 4 }] });
  expect(setsBase.beginWrite).toHaveBeenCalled();
  cleanup(); const mock2 = stubFetch({ scoreOne: null, scoreTwo: null, scoreSets: [{ teamOne: 6, teamTwo: 6, tiebreakTeamOne: 7, tiebreakTeamTwo: 5 }] });
  const onChange2 = vi.fn();
  renderWithTheme(<LiveSetsScore {...setsBase} scoreSets={[{ teamOne: 6, teamTwo: 6, tiebreakTeamOne: 6, tiebreakTeamTwo: 5 }]} canScore onChange={onChange2} />);
  click("Increase tiebreakTeamOne");
  await waitFor(() => expect(JSON.parse(String((mock2.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ scoreSets: [{ teamOne: 6, teamTwo: 6, tiebreakTeamOne: 7, tiebreakTeamTwo: 5 }] }));
  cleanup(); const mock3 = stubFetch({ scoreOne: null, scoreTwo: null, scoreSets: [{ teamOne: 6, teamTwo: 6, tiebreakTeamOne: 0, tiebreakTeamTwo: 0 }] });
  renderWithTheme(<LiveSetsScore {...setsBase} scoreSets={[{ teamOne: 6, teamTwo: 6 }]} canScore onChange={onChange2} />);
  click("Tiebreak");
  await waitFor(() => expect(JSON.parse(String((mock3.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ scoreSets: [{ teamOne: 6, teamTwo: 6, tiebreakTeamOne: 0, tiebreakTeamTwo: 0 }] }));
});
it("adds up two taps that land while the first save is still in flight", async () => {
  const releases: Array<() => void> = [];
  const mock = vi.fn((_url: string, init: RequestInit) => new Promise((resolve) => {
    const sets = (JSON.parse(String(init.body)) as { scoreSets: unknown }).scoreSets;
    releases.push(() => resolve({ ok: true, status: 200, headers, json: async () => ({ scoreOne: null, scoreTwo: null, scoreSets: sets }) }));
  }));
  vi.stubGlobal("fetch", mock);
  renderWithTheme(<LiveSetsScore {...setsBase} scoreSets={[{ teamOne: 5, teamTwo: 4 }]} canScore />);
  click("Increase teamOne set score");
  click("Increase teamOne set score");
  expect(JSON.parse(String((mock.mock.calls[1] as unknown as [string, RequestInit])[1].body))).toEqual({ scoreSets: [{ teamOne: 7, teamTwo: 4 }] });
  releases.forEach((release) => release());
});
it("fails visibly when a sets save cannot land", async () => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
  renderWithTheme(<LiveSetsScore {...setsBase} scoreSets={[{ teamOne: 5, teamTwo: 4 }]} canScore />);
  click("Increase teamOne set score");
  expect(await screen.findByRole("alert")).toBeInTheDocument();
});
it("refuses an emptied correction instead of saving zero", async () => {
  const mock = stubFetch({ scoreOne: 1, scoreTwo: 4 });
  renderWithTheme(<LiveScore {...base} canScore />);
  click("Score Lions");
  fireEvent.change(screen.getByRole("spinbutton", { name: "Lions Score" }), { target: { value: "" } });
  click("Save score");
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(mock).not.toHaveBeenCalled();
});
