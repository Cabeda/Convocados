// @vitest-environment jsdom
import { it, expect, afterEach, vi } from "vitest";
import { screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { LiveSetsScore } from "~/components/event/story/LiveSetsScore";
import type { SetScore } from "~/lib/scoring";

const headers = new Headers({ "Content-Type": "application/json" });
const stubFetch = (body: unknown) => {
  const mock = vi.fn(() => Promise.resolve({ ok: true, status: 200, headers, json: async () => body }));
  vi.stubGlobal("fetch", mock);
  return mock;
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const initial: SetScore[] = [{ teamOne: 4, teamTwo: 2 }];
const base = {
  eventId: "e1", teamOneName: "Foxes", teamTwoName: "Lions", scoreSets: initial as SetScore[] | null,
  onChange: vi.fn(), beginWrite: vi.fn(() => () => {}),
};
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

it("shows completed sets to a non-scorer without any edit controls", () => {
  renderWithTheme(<LiveSetsScore {...base} canScore={false} />);
  expect(screen.getByTestId("live-sets-score")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Increase teamOne set score" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add set" })).toBeNull();
});

it("writes the whole list on a tap and reports the derived score", async () => {
  const onChange = vi.fn();
  const mock = stubFetch({ scoreOne: 1, scoreTwo: 0, scoreSets: [{ teamOne: 5, teamTwo: 2 }] });
  renderWithTheme(<LiveSetsScore {...base} canScore onChange={onChange} />);
  click("Increase teamOne set score");
  await waitFor(() => expect(onChange).toHaveBeenCalledWith({ scoreOne: 1, scoreTwo: 0, scoreSets: [{ teamOne: 5, teamTwo: 2 }] }));
  expect(base.beginWrite).toHaveBeenCalled();
  const [url, init] = mock.mock.calls[0] as unknown as [string, RequestInit];
  expect(String(url)).toContain("/api/events/e1/live-score");
  expect(JSON.parse(String(init.body))).toEqual({ scoreSets: [{ teamOne: 5, teamTwo: 2 }] });
});

it("decrements a set, toggles a tiebreak and adds up to five sets", async () => {
  vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => {
    const scoreSets = (JSON.parse(String(init.body)) as { scoreSets: SetScore[] }).scoreSets;
    return Promise.resolve({ ok: true, status: 200, headers, json: async () => ({ scoreOne: null, scoreTwo: null, scoreSets }) });
  }));
  renderWithTheme(<LiveSetsScore {...base} canScore />);
  click("Decrease teamOne set score"); // 4 -> 3
  await waitFor(() => expect(screen.getByText("3")).toBeInTheDocument());
  click("Tiebreak");
  await waitFor(() => expect(screen.getByRole("button", { name: "× Tiebreak" })).toBeInTheDocument());
  click("Increase tiebreakTeamOne");
  await waitFor(() => expect(screen.getAllByText("1").length).toBeGreaterThan(0));
  for (let i = 1; i < 5; i++) click("Add set");
  await waitFor(() => expect(screen.getByRole("button", { name: "Add set" })).toBeDisabled());
});

it("serializes two taps in flight and applies the last response", async () => {
  const onChange = vi.fn();
  const bodies: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return Promise.resolve({ ok: true, status: 200, headers, json: async () => ({ scoreOne: null, scoreTwo: null, scoreSets: (bodies[bodies.length - 1] as { scoreSets: unknown }).scoreSets }) });
  }));
  renderWithTheme(<LiveSetsScore {...base} canScore onChange={onChange} />);
  click("Increase teamOne set score");
  click("Increase teamTwo set score");
  await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
  expect(bodies).toEqual([
    { scoreSets: [{ teamOne: 5, teamTwo: 2 }] },
    { scoreSets: [{ teamOne: 4, teamTwo: 3 }] },
  ]);
});

it("shows an error when a write fails", async () => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
  renderWithTheme(<LiveSetsScore {...base} canScore />);
  click("Increase teamOne set score");
  expect(await screen.findByRole("alert")).toBeInTheDocument();
});
