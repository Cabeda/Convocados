import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { LIVE_REFRESH_MS, useLiveRefresh } from "~/components/useLiveRefresh";

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}

beforeEach(() => {
  vi.useFakeTimers();
  setVisibility("visible");
});

afterEach(() => {
  vi.useRealTimers();
  setVisibility("visible");
});

describe("useLiveRefresh", () => {
  it("refreshes every 15 seconds while the tab is visible", async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    renderHook(() => useLiveRefresh(refresh));
    expect(refresh).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS); });
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS * 2); });
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("skips ticks while the tab is hidden and catches up when it becomes visible", async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    renderHook(() => useLiveRefresh(refresh));

    setVisibility("hidden");
    await act(async () => { await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS * 3); });
    expect(refresh).not.toHaveBeenCalled();

    setVisibility("visible");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("refreshes on window focus", async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    renderHook(() => useLiveRefresh(refresh));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("never overlaps requests: a tick or focus during a slow refresh is dropped", async () => {
    let finish: () => void = () => {};
    const refresh = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    renderHook(() => useLiveRefresh(refresh));

    await act(async () => { await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS); });
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS);
    });
    expect(refresh).toHaveBeenCalledTimes(1);

    await act(async () => { finish(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS); });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("keeps polling after a failed refresh", async () => {
    const refresh = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    renderHook(() => useLiveRefresh(refresh));
    await act(async () => { await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS * 2); });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("runs the latest refresh function, not the one from the first render", async () => {
    const first = vi.fn().mockResolvedValue(undefined);
    const second = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderHook(({ fn }) => useLiveRefresh(fn), { initialProps: { fn: first } });
    rerender({ fn: second });
    await act(async () => { await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS); });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("stops everything when disabled or unmounted", async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    const { rerender, unmount } = renderHook(({ on }) => useLiveRefresh(refresh, { enabled: on }), { initialProps: { on: false } });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS * 2);
    });
    expect(refresh).not.toHaveBeenCalled();

    rerender({ on: true });
    unmount();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS * 2);
    });
    expect(refresh).not.toHaveBeenCalled();
  });
});
