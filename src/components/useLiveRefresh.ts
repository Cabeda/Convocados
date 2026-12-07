import { useEffect, useRef } from "react";

/** How often a live table asks the server again while the tab is on screen. */
export const LIVE_REFRESH_MS = 15_000;

/**
 * Keep a table "live" (ADR 0058): run `refresh` every 15 s while the tab is visible, and once more
 * when the window regains focus or the tab becomes visible again.
 *
 * - A hidden tab never polls; the tick that lands while hidden is simply skipped.
 * - Requests never overlap: a tick, a focus and a visibility change that arrive while a refresh is
 *   still running are dropped, not queued.
 * - `refresh` may change identity on every render; the latest one is always the one that runs.
 * - A rejected refresh is swallowed — the table keeps the rows it has and the next tick tries again.
 */
export function useLiveRefresh(
  refresh: () => Promise<unknown>,
  { enabled = true, intervalMs = LIVE_REFRESH_MS }: { enabled?: boolean; intervalMs?: number } = {},
): void {
  const refreshRef = useRef(refresh);
  useEffect(() => { refreshRef.current = refresh; });

  useEffect(() => {
    if (!enabled) return;
    let running = false;
    const run = async () => {
      if (running || document.visibilityState !== "visible") return;
      running = true;
      try {
        await refreshRef.current();
      } catch {
        // keep the last rows; the next tick retries
      } finally {
        running = false;
      }
    };
    const id = setInterval(() => void run(), intervalMs);
    const onFocus = () => void run();
    const onVisibility = () => void run();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, intervalMs]);
}
