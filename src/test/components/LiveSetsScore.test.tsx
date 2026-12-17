// @vitest-environment jsdom
import { it, expect, afterEach, vi } from "vitest";
import { screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { LiveSetsScore } from "~/components/event/story/LiveSetsScore";
const headers = new Headers({ "Content-Type": "application/json" });
const stubFetch = (body: unknown = {}) => {
  const mock = vi.fn(() => Promise.resolve({ ok: true, status: 200, headers, json: async () => body }));
  vi.stubGlobal("fetch", mock);
  return mock;
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const base = { eventId: "e1", teamOneName: "Foxes", teamTwoName: "Lions", scoreSets: null as null | { teamOne: number; teamTwo: number }[], onChange: vi.fn(), beginWrite: vi.fn(() => () => {}) };
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

it("shows the sets to a non-scorer without any controls", () => {
  renderWithTheme(<LiveSetsScore {...base} canScore={false} scoreSets={[{ teamOne: 6, teamTwo: 4 }]} />);
  expect(screen.getByTestId("live-sets-score")).toHaveTextContent("6-4");
  expect(screen.queryByRole("button", { name: "Add set" })).toBeNull();
});

it("writes the whole list on a tap, and only claims a result once the set is won", async () => {
  const onChange = vi.fn(), mock = stubFetch();
  renderWithTheme(<LiveSetsScore {...base} canScore onChange={onChange} />);
  click("Add set");
  await waitFor(() => expect(mock).toHaveBeenCalled());
  expect(JSON.parse(String((mock.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ scoreSets: [{ teamOne: 0, teamTwo: 0 }] });
  expect(onChange).toHaveBeenCalledWith({ gameScoreSets: [{ teamOne: 0, teamTwo: 0 }], gameScoreOne: null, gameScoreTwo: null });
  cleanup();
  const winning = vi.fn(), mock2 = stubFetch();
  renderWithTheme(<LiveSetsScore {...base} canScore scoreSets={[{ teamOne: 6, teamTwo: 4 }]} onChange={winning} />);
  click("Increase teamOne set score");
  await waitFor(() => expect(mock2).toHaveBeenCalled());
  expect(JSON.parse(String((mock2.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ scoreSets: [{ teamOne: 7, teamTwo: 4 }] });
  expect(winning).toHaveBeenCalledWith({ gameScoreSets: [{ teamOne: 7, teamTwo: 4 }], gameScoreOne: 1, gameScoreTwo: 0 });
  expect(base.beginWrite).toHaveBeenCalled();
});

it("toggles and steps a tiebreak, following the watch's set-completion rule", async () => {
  const mock = stubFetch();
  renderWithTheme(<LiveSetsScore {...base} canScore scoreSets={[{ teamOne: 6, teamTwo: 6 }]} />);
  click("Tiebreak");
  await waitFor(() => expect(mock).toHaveBeenCalled());
  expect(JSON.parse(String((mock.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ scoreSets: [{ teamOne: 6, teamTwo: 6, tiebreakTeamOne: 0, tiebreakTeamTwo: 0 }] });
  click("Increase tiebreakTeamOne");
  await waitFor(() => expect(mock.mock.calls.length).toBeGreaterThan(1));
  const last = JSON.parse(String((mock.mock.calls[mock.mock.calls.length - 1] as unknown as [string, RequestInit])[1].body));
  expect(last.scoreSets[0].tiebreakTeamOne).toBe(1);
  click("× Tiebreak");
  await waitFor(() => expect(mock.mock.calls.length).toBeGreaterThan(2));
  expect(JSON.parse(String((mock.mock.calls[mock.mock.calls.length - 1] as unknown as [string, RequestInit])[1].body))).toEqual({ scoreSets: [{ teamOne: 6, teamTwo: 6 }] });
  click("Decrease teamTwo set score");
  await waitFor(() => expect(mock.mock.calls.length).toBeGreaterThan(3));
  expect(JSON.parse(String((mock.mock.calls[mock.mock.calls.length - 1] as unknown as [string, RequestInit])[1].body))).toEqual({ scoreSets: [{ teamOne: 6, teamTwo: 5 }] });
});

it("keeps the newest of two taps that are in flight together", async () => {
  const resolvers: Array<(value: unknown) => void> = [];
  const mock = vi.fn(() => new Promise((resolve) => { resolvers.push(resolve); }));
  vi.stubGlobal("fetch", mock);
  renderWithTheme(<LiveSetsScore {...base} canScore scoreSets={[{ teamOne: 0, teamTwo: 0 }]} />);
  click("Increase teamOne set score");
  click("Increase teamOne set score");
  await waitFor(() => expect(mock).toHaveBeenCalledTimes(2));
  expect(JSON.parse(String((mock.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ scoreSets: [{ teamOne: 1, teamTwo: 0 }] });
  expect(JSON.parse(String((mock.mock.calls[1] as unknown as [string, RequestInit])[1].body))).toEqual({ scoreSets: [{ teamOne: 2, teamTwo: 0 }] });
  resolvers.forEach((resolve) => resolve({ ok: true }));
  expect(screen.getByTestId("live-sets-score")).toHaveTextContent("2");
});

it("says so visibly when the write fails", async () => {
  stubFetch();
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
  renderWithTheme(<LiveSetsScore {...base} canScore />);
  click("Add set");
  expect(await screen.findByRole("alert")).toBeInTheDocument();
});
