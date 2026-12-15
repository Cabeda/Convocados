import { useState, useEffect, useCallback, useRef } from "react";
import { apiRequest, ApiError } from "~/lib/api/client";

export interface SettlementRow {
  eventPlayerId: string;
  name: string;
  amount: number;
  status: string;
  isPayer: boolean;
}

export interface SettlementGame {
  gameId: string;
  dateTime: string;
  mode: "tracked" | "untracked";
  payerName: string | null;
  payerIsPlayer: boolean;
  viewerIsPayer: boolean;
  total: number;
  paidCount: number;
  debtorCount: number;
  debtorNames: string[];
  rows: SettlementRow[];
}

export interface SettlementPerson {
  name: string;
  isPlayer: boolean;
  isPayer: boolean;
  owedToAmount: number;
  owedAmount: number;
  lines: Array<{ gameId: string; dateTime: string; amount: number; status: string; role: "debtor" | "payer" }>;
  /** Rating games (manager-only payload; absent/null for other viewers). */
  ratingGamesPlayed?: number | null;
  /** Server-computed re-rank gate: manager, ratings on, ≤3 rating games, not self. */
  canRerank?: boolean;
}

export interface SettlementSummary {
  games: SettlementGame[];
  people: SettlementPerson[];
  currentGameId: string | null;
  viewerRole: "owner" | "admin" | "player";
  viewerEventPlayerId: string | null;
  activePlayerCount: number;
  maxPlayers: number;
  /** The Event's currency — the amounts below carry no symbol of their own. */
  currency: string;
  totals: { unsettledGames: number; totalOwed: number; totalOwedTo: number };
}

/** Why the page cannot show the summary at all. An action that fails never sets this. */
export type SettlementLoadError = "signin" | "forbidden" | "failed" | null;

const isUnsettled = (status: string) => status === "pending" || status === "sent";

/** The share a click settles, as the screen should read it before the server answers. */
function withShareStatus(data: SettlementSummary, gameId: string, eventPlayerId: string, status: string): SettlementSummary {
  return {
    ...data,
    games: data.games.map((g) => {
      if (g.gameId !== gameId) return g;
      const row = g.rows.find((r) => r.eventPlayerId === eventPlayerId);
      if (!row || row.status === status) return g;
      const wasOwed = isUnsettled(row.status);
      const isOwed = isUnsettled(status);
      const delta = Number(isOwed) - Number(wasOwed);
      return {
        ...g,
        rows: g.rows.map((r) => (r.eventPlayerId === eventPlayerId ? { ...r, status } : r)),
        debtorCount: g.debtorCount + delta,
        paidCount: g.paidCount - delta,
        total: g.total + delta * row.amount,
      };
    }),
  };
}

/**
 * The settlement summary behind the Payments page.
 *
 * `loading` is true only until the first answer. Every later fetch (`refresh`) is
 * silent: the page keeps showing what it has, so settling a share never swaps the
 * whole screen for a spinner. An action that fails keeps the page and reports
 * `actionFailed`; only the first load can fail the page itself (`loadError`).
 */
export function useSettlement(eventId: string) {
  const [data, setData] = useState<SettlementSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<SettlementLoadError>(null);
  const [actionFailed, setActionFailed] = useState(false);
  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(new Set());
  const latest = useRef<SettlementSummary | null>(null);
  const inFlight = useRef(0);
  /** What the screen showed before the first change of the batch now in flight, and whether any of them failed. */
  const batch = useRef<{ before: SettlementSummary | null; failed: boolean }>({ before: null, failed: false });

  /** The summary on screen, and the copy `act` edits before React has rendered it. */
  const commit = useCallback((next: SettlementSummary | null) => {
    latest.current = next;
    setData(next);
  }, []);

  const fetchSummary = useCallback(
    async () => (await apiRequest("GET /api/events/{id}/payments/settlement", { params: { id: eventId } })) as SettlementSummary,
    [eventId],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      commit(await fetchSummary());
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof ApiError && error.status === 401
        ? "signin"
        : error instanceof ApiError && error.status === 403 ? "forbidden" : "failed");
      commit(null);
    } finally {
      setLoading(false);
    }
  }, [fetchSummary, commit]);

  useEffect(() => {
    load();
  }, [load]);

  /** Re-read the summary without touching what is on screen; a failed read keeps the last good one. */
  const refresh = useCallback(async (): Promise<boolean> => {
    try {
      commit(await fetchSummary());
      return true;
    } catch {
      /* the screen already shows the last good summary */
      return false;
    }
  }, [fetchSummary, commit]);

  const track = useCallback(async <T,>(key: string, run: () => Promise<T>): Promise<T> => {
    setBusyKeys((keys) => new Set(keys).add(key));
    try {
      return await run();
    } finally {
      setBusyKeys((keys) => {
        const next = new Set(keys);
        next.delete(key);
        return next;
      });
    }
  }, []);

  /**
   * Run one change, showing its result at once. `optimistic` edits the summary the
   * screen shows; `run` is the request. When the last change in flight settles the
   * screen re-reads the server, which also undoes an optimistic edit the server
   * refused. Reading earlier would let a stale answer undo a click made since.
   * If that re-read fails too, a batch with a refused change falls back to what was
   * on screen before it.
   */
  const act = useCallback(async <T,>(
    key: string,
    run: () => Promise<T>,
    optimistic?: (current: SettlementSummary) => SettlementSummary,
  ): Promise<{ ok: true; result: T } | { ok: false }> => {
    setActionFailed(false);
    if (inFlight.current === 0) batch.current = { before: latest.current, failed: false };
    if (latest.current && optimistic) {
      const next = optimistic(latest.current);
      commit(next);
    }
    inFlight.current += 1;
    try {
      const result = await track(key, run);
      return { ok: true, result };
    } catch {
      batch.current.failed = true;
      setActionFailed(true);
      return { ok: false };
    } finally {
      inFlight.current -= 1;
      if (inFlight.current === 0) {
        const read = await refresh();
        // The server refused a change and cannot be asked what it holds: show what was true
        // before the batch rather than a debt marked settled that never was.
        if (!read && batch.current.failed && batch.current.before) commit(batch.current.before);
      }
    }
  }, [track, refresh, commit]);

  const shareKey = (gameId: string, eventPlayerId: string) => `${gameId}:${eventPlayerId}`;

  const settleShare = (gameId: string, eventPlayerId: string) =>
    act(
      shareKey(gameId, eventPlayerId),
      () => apiRequest("PUT /api/events/{id}/payments/settlement", {
        params: { id: eventId },
        body: { gameId, eventPlayerId },
      }),
      (current) => withShareStatus(current, gameId, eventPlayerId, "paid"),
    );

  const revertShare = (gameId: string, eventPlayerId: string) =>
    act(
      shareKey(gameId, eventPlayerId),
      () => apiRequest("DELETE /api/events/{id}/payments/settlement", {
        params: { id: eventId },
        body: { gameId, eventPlayerId },
      }),
    );

  const reportSent = (gameId: string, eventPlayerId: string) =>
    act(
      shareKey(gameId, eventPlayerId),
      () => apiRequest("POST /api/events/{id}/payments/settlement/self-report", {
        params: { id: eventId },
        body: { gameId, eventPlayerId },
      }),
      (current) => withShareStatus(current, gameId, eventPlayerId, "sent"),
    );

  /** The owner/admin route for a manager, the payer check-in route for the payer. Returns who was settled. */
  const settleGame = (gameId: string, asManager: boolean) =>
    act(`game:${gameId}`, async () => {
      const game = latest.current?.games.find((g) => g.gameId === gameId);
      const owed = (game?.rows ?? []).filter((r) => isUnsettled(r.status)).map((r) => r.eventPlayerId);
      if (asManager) {
        await apiRequest("PUT /api/events/{id}/payments/settlement/bulk", { params: { id: eventId }, body: { gameId } });
        return owed;
      }
      const res = (await apiRequest("POST /api/events/{id}/payments/payer-check-in/mark-all-paid", {
        params: { id: eventId },
        body: { gameId },
      })) as { settledEventPlayerIds?: string[] };
      return Array.isArray(res?.settledEventPlayerIds) ? res.settledEventPlayerIds : [];
    });

  const undoGame = (gameId: string, eventPlayerIds: string[]) =>
    act(`game:${gameId}`, () => apiRequest("POST /api/events/{id}/payments/settlement/bulk-undo", {
      params: { id: eventId },
      body: { gameId, eventPlayerIds },
    }));

  return {
    data,
    loading,
    loadError,
    actionFailed,
    dismissActionFailed: () => setActionFailed(false),
    busyKeys,
    shareKey,
    anyBusy: busyKeys.size > 0,
    load,
    refresh,
    settleShare,
    revertShare,
    reportSent,
    settleGame,
    undoGame,
  };
}
