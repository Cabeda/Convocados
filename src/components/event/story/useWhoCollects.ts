/* eslint-disable react-hooks/set-state-in-effect -- the collector is read once the game is known to have a price, and again when the tab comes back. */
import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "~/lib/api/client";
import { useOptimisticAction } from "./useOptimisticAction";

/** What `GET /payments/payer` says about the coming game's collector, and what the viewer may do about it. */
export interface CollectState {
  gameId: string | null;
  mode: "tracked" | "untracked";
  hasCost: boolean;
  payerName: string | null;
  isPayer: boolean;
  isRosterPlayer: boolean;
  /** Set only for the payer, and only while their profile shares nothing: where to add how they are paid. */
  payerDetailsUrl?: string | null;
  /** The reminder has somewhere to send people. Whether, never where. */
  payerHasDetails?: boolean;
  /** The payer stood down: the role is open for anyone on the roster. */
  vacant: boolean;
}

export interface WhoCollects {
  state: CollectState | null;
  /** What to read out after the viewer changed it (a polite live region). */
  announcement: string;
  /** The server refused the last change. */
  failed: boolean;
  busy: boolean;
  claim: () => Promise<boolean>;
  standDown: () => Promise<boolean>;
}

/**
 * Who is collecting for the coming game. The viewer's own claim and stand-down are believed at once and put back if the
 * server refuses; a second tap while one is in flight does nothing. Read again when the tab comes back, so details added
 * on the profile in another tab are not asked for twice.
 */
export function useWhoCollects(
  eventId: string,
  enabled: boolean,
  viewerName: string | null,
  words: { claimed: string; stoodDown: string },
): WhoCollects {
  const [state, setState] = useState<CollectState | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [busy, setBusy] = useState(false);
  const { run, failed } = useOptimisticAction();
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const body = (await apiRequest("GET /api/events/{id}/payments/payer", { params: { id: eventId } })) as unknown as CollectState;
      if (alive.current) setState(body);
    } catch {
      // Not allowed to see it, or offline: whatever was on the page stays, and a first read leaves the line out.
    }
  }, [eventId]);

  useEffect(() => {
    alive.current = true;
    if (!enabled) return () => { alive.current = false; };
    void load();
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { alive.current = false; document.removeEventListener("visibilitychange", onVisible); };
  }, [enabled, load]);

  const change = useCallback(async (action: "claim" | "stand-down"): Promise<boolean> => {
    const before = state;
    if (!before) return false;
    setBusy(true);
    const ok = await run({
      apply: () => setState({
        ...before,
        vacant: action === "stand-down",
        isPayer: action === "claim",
        payerName: action === "claim" ? (viewerName ?? before.payerName) : before.payerName,
        payerDetailsUrl: undefined,
      }),
      request: () => apiRequest(
        action === "claim" ? "POST /api/events/{id}/payments/payer/claim" : "POST /api/events/{id}/payments/payer/stand-down",
        { params: { id: eventId }, body: {} },
      ),
      revert: () => setState(before),
    });
    if (ok) {
      setAnnouncement(action === "claim" ? words.claimed : words.stoodDown);
      await load();
    }
    setBusy(false);
    return ok;
  }, [state, run, viewerName, eventId, load, words.claimed, words.stoodDown]);

  const claim = useCallback(() => change("claim"), [change]);
  const standDown = useCallback(() => change("stand-down"), [change]);

  return { state, announcement, failed, busy, claim, standDown };
}
