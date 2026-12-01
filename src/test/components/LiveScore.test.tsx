// @vitest-environment jsdom
import { it, expect, afterEach, vi } from "vitest";
import { screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { LiveScore } from "~/components/event/story/LiveScore";
const headers = new Headers({ "Content-Type": "application/json" });
const stubFetch = (body: unknown) => {
  const mock = vi.fn(() => Promise.resolve({ ok: true, status: 200, headers, json: async () => body }));
  vi.stubGlobal("fetch", mock);
  return mock;
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const base = { eventId: "e1", teamOneName: "Foxes", teamTwoName: "Lions", scoreOne: 1 as number | null, scoreTwo: null as number | null, onChange: vi.fn() };
  it("shows the score to a non-scorer, then taps a side for one, and fails visibly when it cannot", async () => {
    renderWithTheme(<LiveScore {...base} canScore={false} />);
    expect(screen.getByTestId("score-one")).toHaveTextContent("1");
    expect(screen.queryByRole("button", { name: "Foxes +1" })).toBeNull();
    cleanup();
    const mock = stubFetch({ scoreOne: 2, scoreTwo: 0 });
    renderWithTheme(<LiveScore {...base} canScore />);
    fireEvent.click(screen.getByRole("button", { name: "Foxes +1" }));
    await waitFor(() => expect(base.onChange).toHaveBeenCalledWith({ scoreOne: 2, scoreTwo: 0 }));
    const [url, init] = mock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toContain("/api/events/e1/live-score");
    expect(JSON.parse(String(init.body))).toEqual({ side: "one", delta: 1 });
    cleanup();
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
    renderWithTheme(<LiveScore {...base} canScore />);
    fireEvent.click(screen.getByRole("button", { name: "Foxes +1" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });
  it("saves a typed correction", async () => {
    const onChange = vi.fn();
    const mock = stubFetch({ scoreOne: 1, scoreTwo: 4 });
    renderWithTheme(<LiveScore {...base} canScore onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Score Lions" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Lions score" }), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Save score" }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ scoreOne: 1, scoreTwo: 4 }));
    expect(JSON.parse(String((mock.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ side: "two", score: 4 });
  });
  it("refuses an emptied correction instead of saving zero", async () => {
    const mock = stubFetch({ scoreOne: 1, scoreTwo: 4 });
    renderWithTheme(<LiveScore {...base} canScore />);
    fireEvent.click(screen.getByRole("button", { name: "Score Lions" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Lions score" }), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save score" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(mock).not.toHaveBeenCalled();
  });
