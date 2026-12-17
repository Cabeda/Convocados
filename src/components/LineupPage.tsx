/* eslint-disable react-hooks/set-state-in-effect -- Sync-from-server pattern: fetch sets state. */
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, CircularProgress, Container, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, Stack, Typography } from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import { ThemeModeProvider } from "./ThemeModeProvider";
import { ResponsiveLayout } from "./ResponsiveLayout";
import { SignInButton } from "./SignInButton";
import { ConfirmLeaveDialog, computeBenchEmptyAfter, computeWithin48h } from "./event/ConfirmLeaveDialog";
import type { EventData, Player } from "./event/types";
import { ManageLineup } from "./event/story/ManageLineup";
import { HeaderToast, useHeaderToasts } from "./event/story/HeaderToast";
import { UndoToast } from "./event/story/UndoToast";
import { UNDO_WINDOW_MS, useRosterRemoval } from "./event/story/useRosterRemoval";
import { useLocale } from "~/lib/useT";
import { useSession } from "~/lib/auth.client";
import { ApiError, apiRequest } from "~/lib/api/client";
import { deriveEventPermissions } from "~/lib/eventView";
import { isGameEnded } from "~/lib/gameStatus";
import { splitRoster } from "~/lib/rosterCapacity";
import { suggestBalancedSwap } from "~/lib/rotationSuggestion";

type OrderTarget = { by: number } | { to: number };
/** The one-shot suppression for a suggestion: the roster shape plus the sorted pair applied. */
type SuggestionKey = { roster: string; pair: string };
type OrderOp =
  | { kind: "move"; playerId: string; target: OrderTarget }
  | { kind: "swap"; playerId: string; otherId: string; version: number; suggestion?: SuggestionKey }
  | { kind: "set"; ids: string[] }
  | { kind: "reset"; version: number };

/** Apply an order intent to a confirmed order without sending anything. */
function applyOrderOp(base: string[], op: OrderOp): string[] | null {
  if (op.kind === "reset") return null;
  const ids = [...base];
  if (op.kind === "move") {
    const from = ids.indexOf(op.playerId);
    if (from < 0) return null;
    // A drag names an absolute place: if the roster shrank since the drop, the same drag now
    // lands at the new last row instead of evaporating. An arrow move stays a one-step move,
    // so at the edge (only reachable here through a shrink) it remains a no-op.
    const to = "by" in op.target
      ? from + op.target.by
      : Math.min(Math.max(op.target.to, 0), ids.length - 1);
    if (to < 0 || to >= ids.length || to === from) return null;
    ids.splice(to, 0, ...ids.splice(from, 1));
    return ids;
  }
  if (op.kind === "swap") {
    const from = ids.indexOf(op.playerId);
    const other = ids.indexOf(op.otherId);
    if (from < 0 || other < 0 || from === other) return null;
    [ids[from], ids[other]] = [ids[other], ids[from]];
    return ids;
  }
  // A restore must name exactly the current players: ids no longer present drop out, and
  // players the roster gained since the snapshot was taken keep their place at the end.
  const wanted = op.ids.filter((id) => base.includes(id));
  return [...wanted, ...base.filter((id) => !wanted.includes(id))];
}

/** /events/[id]/lineup — the organizer's page for the list: order, positions, remove. Not part of the game page. */
export default function LineupPage({ eventId }: { eventId: string }) {
  const { t, locale } = useLocale();
  const { data: session, refetch: refetchSession } = useSession();
  const [event, setEvent] = useState<EventData | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [locked, setLocked] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const { queue: toastQueue, push: setToast, next: nextToast } = useHeaderToasts();
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ player: Player; benchEmptyAfter: boolean; within48h: boolean } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [askingReset, setAskingReset] = useState(false);
  /** An earlier order offered back for a minute after a reset or a swap. */
  const [orderUndo, setOrderUndo] = useState<{ ids: string[]; message: string } | null>(null);
  // A same-position pair is still a same-position pair after it is swapped, so remember the last
  // applied pair (per roster shape) to avoid offering the same substitution back immediately.
  const [appliedSuggestion, setAppliedSuggestion] = useState<SuggestionKey | null>(null);
  // Bumped on every order or roster change so a swap/reset that resolves late cannot install a stale Undo.
  const orderUndoVersionRef = useRef(0);
  // The last order the server confirmed; queued intents apply to it so a failed write cannot leak into the next.
  const confirmedOrderRef = useRef<string[]>([]);
  const invalidateOrderUndo = () => {
    orderUndoVersionRef.current += 1;
    setOrderUndo(null);
  };
  // A suggestion is suppressed only once its swap is actually saved. If that write is proven not
  // to have landed, drop the suppression — but only if a newer suggestion has not replaced it.
  const clearAppliedSuggestion = (suggestion: SuggestionKey) => {
    setAppliedSuggestion((current) =>
      current && current.roster === suggestion.roster && current.pair === suggestion.pair ? null : current,
    );
  };

  // A poll that lands while the organizer's own change is in flight must not undo it.
  const writesRef = useRef({ active: 0, lastEnd: 0 });
  const beginWrite = useCallback(() => {
    writesRef.current.active += 1;
    return () => { writesRef.current.active -= 1; writesRef.current.lastEnd = Date.now(); };
  }, []);

  // The order as the viewer sees it now, kept in step with every tap — so a second tap before the first has
  // been saved is worked out from the first, not from the order the server last sent. `refetch` resyncs it in
  // the same step that replaces the roster, so a queued write never reads the pre-refetch order.
  const orderRef = useRef<string[]>([]);
  useEffect(() => { orderRef.current = (event?.players ?? []).map((p) => p.id); }, [event]);

  const refetch = useCallback(async () => {
    const started = Date.now();
    try {
      const data = (await apiRequest("GET /api/events/{id}", { params: { id: eventId } })) as EventData & { locked?: boolean };
      if (writesRef.current.active > 0 || started < writesRef.current.lastEnd) return;
      setFailed(false);
      setNotFound(false);
      setLocked(!!data.locked);
      if (!data.locked && data.players) {
        confirmedOrderRef.current = data.players.map((p) => p.id);
        orderRef.current = data.players.map((p) => p.id);
        setEvent(data);
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) { setNotFound(true); setEvent(null); } else setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => { void refetch(); }, [refetch]);

  // The page speaks the viewer's language to the browser too: the document language and the tab title.
  useEffect(() => {
    const before = document.documentElement.lang;
    document.documentElement.lang = locale;
    document.title = event ? `${t("ngManageTitle")} — ${event.title}` : t("ngManageTitle");
    return () => { document.documentElement.lang = before; };
  }, [locale, t, event]);

  const perms = deriveEventPermissions(
    session?.user?.id ?? null,
    { ownerId: event?.ownerId ?? null, isPublic: !!event?.isPublic, isAdmin: !!event?.isAdmin },
  );
  const removal = useRosterRemoval({
    eventId, players: event?.players ?? [], setEvent, refetch, beginWrite, perms, notify: setToast,
  });
  // Exactly one Undo survives: installing an order Undo (swap or reset) dismisses a live
  // removal Undo, mirroring how a removal dismisses the order Undo.
  const offerOrderUndo = (ids: string[], message: string) => {
    removal.dismissUndo();
    setOrderUndo({ ids, message });
  };

  // Requests go out one after the other, in the order they were tapped, so the last tap is the one that stands.
  const chainRef = useRef<Promise<unknown>>(Promise.resolve());
  const pendingOpsRef = useRef<OrderOp[]>([]);
  const send = (request: () => Promise<unknown>) => {
    const end = beginWrite();
    chainRef.current = chainRef.current.then(async () => {
      setError(null);
      try {
        await request();
      } catch {
        setError(t("ngManageError"));
      }
    }).then(async () => { end(); await refetch(); });
  };

  const applyOrder = (ids: string[]) => {
    orderRef.current = ids;
    setEvent((e) => {
      if (!e) return e;
      const byId = new Map(e.players.map((p) => [p.id, p]));
      return { ...e, players: ids.flatMap((id) => byId.get(id) ?? []) };
    });
  };
  const recomputeOrder = () => {
    const roster = new Set(orderRef.current);
    let ids = confirmedOrderRef.current.filter((id) => roster.has(id));
    for (const pending of pendingOpsRef.current) {
      const next = applyOrderOp(ids, pending);
      if (next) ids = next;
    }
    applyOrder(ids);
  };
  const enqueueOrder = (op: OrderOp) => {
    pendingOpsRef.current.push(op);
    const end = beginWrite();
    // A suggested swap's suppression is settled only after the write ends: a reorder can commit on
    // the server while its response is lost, and re-offering the reverse pair would undo a
    // substitution the organizer believes failed to save.
    let saved = false;
    let attemptedIds: string[] | null = null;
    const run = async () => {
      setError(null);
      try {
        if (op.kind === "reset") {
          const previous = [...confirmedOrderRef.current.filter((id) => orderRef.current.includes(id))];
          await apiRequest("POST /api/events/{id}/reset-player-order", { params: { id: eventId } });
          // The reset has landed: offer its Undo from the snapshot already captured, before any
          // confirmatory read. A failed or players-less read after this point must not turn the
          // successful reset into a save error and discard the Undo the dialog promised.
          if (orderUndoVersionRef.current === op.version) offerOrderUndo(previous, t("ngOrderReset"));
          try {
            const data = (await apiRequest("GET /api/events/{id}", { params: { id: eventId } })) as EventData & { locked?: boolean };
            if (!data.locked && data.players) confirmedOrderRef.current = data.players.map((p) => p.id);
          } catch {
            // Confirmatory read only — the tail refetch resyncs the confirmed order.
          }
          return;
        }
        // Every queued order write must name the roster the server has now: the refetch of an
        // earlier save is skipped while this write is queued, so a player who joined or left
        // during that save is invisible here until this read. Reading it at run time covers a
        // restore, a swap and a move alike — never the pre-refetch order.
        const data = (await apiRequest("GET /api/events/{id}", { params: { id: eventId } })) as EventData & { locked?: boolean };
        // A read that gives no usable roster is a failed save like a GET error: never build a
        // PUT on the stale confirmed order. The catch alerts in plain words and the tail
        // refetch settles the list on the server's roster.
        if (data.locked || !data.players) throw new Error("No current roster to order against");
        confirmedOrderRef.current = data.players.map((p) => p.id);
        const base = [...confirmedOrderRef.current];
        const previous = [...base];
        const ids = applyOrderOp(base, op);
        if (!ids) {
          // Nothing was sent. Say so when the player who was tapped is still here but the
          // swap's partner is gone; an actor who left, an arrow move already at the edge and
          // a drag clamped onto its own place need no word — their intent is moot or met.
          if (op.kind === "swap" && base.includes(op.playerId)) setError(t("ngManageError"));
          return;
        }
        attemptedIds = ids;
        await apiRequest("PUT /api/events/{id}/reorder-players", { params: { id: eventId }, body: { playerIds: ids } });
        saved = true;
        confirmedOrderRef.current = ids;
        if (op.kind === "swap" && orderUndoVersionRef.current === op.version) {
          offerOrderUndo(previous, t("ngOrderSwapped"));
        }
      } catch {
        setError(t("ngManageError"));
      } finally {
        pendingOpsRef.current = pendingOpsRef.current.filter((pending) => pending !== op);
        recomputeOrder();
      }
    };
    chainRef.current = chainRef.current.then(run).then(async () => {
      end();
      await refetch();
      // Reconcile only a suggested swap whose save was not confirmed. `refetch` returns early
      // while another write is in flight, so confirmedOrderRef can still hold the pre-swap order —
      // trusting it would mistake a committed swap for a rejected one and re-offer the reverse
      // pair. Read the server directly for this one ambiguous case instead.
      if (op.kind === "swap" && op.suggestion && !saved) {
        const attempted = attemptedIds;
        let serverIds: string[] | null = null;
        try {
          const data = (await apiRequest("GET /api/events/{id}", { params: { id: eventId } })) as EventData & { locked?: boolean };
          if (!data.locked && data.players) serverIds = data.players.map((p) => p.id);
        } catch {
          // An unreadable server cannot prove the swap failed: keep the suppression rather than
          // risk re-offering a substitution that may have landed.
        }
        // Clear only when a real server read proves the swap never applied. A definite 4xx leaves
        // the roster unchanged and re-offers the callout; a committed-but-lost write (server order
        // equals what we attempted) keeps it suppressed. `attemptedIds === null` means no PUT was
        // sent, so a usable read also re-offers the callout as before.
        const landed = attempted !== null && serverIds !== null
          && serverIds.length === attempted.length
          && serverIds.every((id, i) => id === attempted[i]);
        if (serverIds !== null && !landed) clearAppliedSuggestion(op.suggestion);
      }
    });
  };

  const move = (playerId: string, target: OrderTarget) => {
    const op: OrderOp = { kind: "move", playerId, target };
    const ids = applyOrderOp(orderRef.current, op);
    if (!ids) return;
    invalidateOrderUndo();
    applyOrder(ids);
    enqueueOrder(op);
  };

  const swap = (playerId: string, otherId: string, suggestion?: SuggestionKey) => {
    const probe: OrderOp = { kind: "swap", playerId, otherId, version: 0 };
    const ids = applyOrderOp(orderRef.current, probe);
    if (!ids) return;
    invalidateOrderUndo();
    const op: OrderOp = { kind: "swap", playerId, otherId, version: orderUndoVersionRef.current, suggestion };
    applyOrder(ids);
    enqueueOrder(op);
  };

  const reset = () => {
    setAskingReset(false);
    invalidateOrderUndo();
    enqueueOrder({ kind: "reset", version: orderUndoVersionRef.current });
  };
  const undoOrder = () => {
    if (!orderUndo) return;
    const current = orderRef.current;
    const kept = orderUndo.ids.filter((id) => current.includes(id));
    const added = current.filter((id) => !kept.includes(id));
    const ids = [...kept, ...added];
    invalidateOrderUndo();
    applyOrder(ids);
    enqueueOrder({ kind: "set", ids });
  };
  useEffect(() => {
    if (!orderUndo) return;
    const id = setTimeout(() => setOrderUndo(null), UNDO_WINDOW_MS);
    return () => clearTimeout(id);
  }, [orderUndo]);

  // The roster signature is order-independent: applying a substitution swaps two rows but does
  // not change who is on the list or which position each person plays. Adding/removing a player
  // or editing a position changes it, which makes a fresh suggestion available again.
  const suggestionRosterKey = (event?.players ?? [])
    .map((p) => `${p.id}:${p.position ?? ""}`)
    .sort()
    .join("|");
  const rawSuggestion = event
    ? suggestBalancedSwap(event.players, event.maxPlayers, !!event.positionsEnabled)
    : null;
  const suggestionKey = rawSuggestion ? [rawSuggestion.outId, rawSuggestion.inId].sort().join(":") : "";
  const suggestion = appliedSuggestion
    && appliedSuggestion.roster === suggestionRosterKey
    && appliedSuggestion.pair === suggestionKey
    ? null
    : rawSuggestion;
  const applySuggestion = (outId: string, inId: string) => {
    const suggestion: SuggestionKey = { roster: suggestionRosterKey, pair: [outId, inId].sort().join(":") };
    setAppliedSuggestion(suggestion);
    swap(outId, inId, suggestion);
  };

  const setPosition = (name: string, position: string | null) =>
    send(() => apiRequest("PATCH /api/events/{id}/players", { params: { id: eventId }, body: { name, position } }));

  const removePlayer = (player: Player) => {
    invalidateOrderUndo();
    return removal.remove(player);
  };
  const undoRemoval = () => {
    invalidateOrderUndo();
    return removal.runUndo();
  };

  const ask = (player: Player) => {
    if (!event) return;
    // An anonymous row has nobody to warn: remove at once (Undo is there). A linked player gets the dialog.
    if (!player.userId) { void removePlayer(player); return; }
    setConfirm({
      player,
      benchEmptyAfter: computeBenchEmptyAfter(player.id, event.players, splitRoster(event.players, event.maxPlayers).active, event.maxPlayers),
      within48h: computeWithin48h(event.dateTime),
    });
  };

  const backToGame = (
    <Button href={`/events/${eventId}`} startIcon={<ArrowBackIcon />} sx={{ alignSelf: "flex-start", minHeight: 44, textTransform: "none", fontWeight: 700 }}>{t("backToGame")}</Button>
  );

  let body;
  if (loading) body = <CircularProgress aria-label={t("ngLoading")} />;
  else if (locked) body = <Alert severity="info">{t("ngManageLocked")}</Alert>;
  else if (notFound) {
    body = (
      <Stack spacing={0.5}>
        <Typography component="h2" sx={{ fontSize: "1.25rem", fontWeight: 700 }}>{t("gameNotFound")}</Typography>
        <Typography sx={{ color: "text.secondary" }}>{t("gameNotFoundDesc")}</Typography>
      </Stack>
    );
  } else if (failed || !event) {
    body = (
      <Stack spacing={1.5} sx={{ alignItems: "flex-start" }}>
        <Alert severity="error" sx={{ width: "100%" }}>{t("ngLoadFailed")}</Alert>
        <Button variant="outlined" onClick={() => { setLoading(true); void refetch(); }} sx={{ minHeight: 44, textTransform: "none", fontWeight: 700 }}>{t("ngTryAgain")}</Button>
      </Stack>
    );
  } else if (isGameEnded(event.dateTime, event.durationMinutes)) {
    body = (
      <Stack spacing={2} sx={{ alignItems: "flex-start" }}>
        <Alert severity="info" sx={{ width: "100%" }}>{t("ngGameEnded")}</Alert>
        <Button href={`/events/${eventId}/history`} variant="outlined" sx={{ minHeight: 44, textTransform: "none", fontWeight: 700 }}>{t("menuHistory")}</Button>
      </Stack>
    );
  } else if (!perms.canEditSettings) {
    body = (
      <Stack spacing={2} sx={{ alignItems: "flex-start" }}>
        <Alert severity="info" sx={{ width: "100%" }}>{t("ngManageOnlyOrganizer")}</Alert>
        {!session?.user && (
          <SignInButton variant="contained" callbackURL={`/events/${eventId}/lineup`} onSuccess={() => { void refetchSession?.(); void refetch(); }}>
            {t("ngManageSignIn")}
          </SignInButton>
        )}
      </Stack>
    );
  } else {
    body = (
      <>
        <ManageLineup
          players={event.players} maxPlayers={event.maxPlayers} positionsEnabled={!!event.positionsEnabled}
          onMove={move} onSwap={swap} suggestion={suggestion} onApplySuggestion={applySuggestion}
          onResetOrder={() => setAskingReset(true)} onSetPosition={setPosition}
          onRemove={ask} error={error ?? removal.error} onDismissError={() => { setError(null); removal.clearError(); }}
        />
        {removal.undo && <UndoToast message={t("undoRemoveDesc", { name: removal.undo.name })} onUndo={() => void undoRemoval()} onDismiss={removal.dismissUndo} />}
        {orderUndo && <UndoToast message={orderUndo.message} onUndo={undoOrder} onDismiss={() => setOrderUndo(null)} />}
      </>
    );
  }

  return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Container maxWidth="sm" sx={{ py: 4 }}>
          <Stack spacing={2}>
            {backToGame}
            <Typography component="h1" sx={{ fontSize: "1.75rem", fontWeight: 700, lineHeight: 1.15 }}>{t("ngManageTitle")}</Typography>
            {event && <Typography sx={{ color: "text.secondary", mt: -1 }}>{event.title}</Typography>}
            {body}
          </Stack>
        </Container>
        <Dialog open={askingReset} onClose={() => setAskingReset(false)} maxWidth="xs" fullWidth aria-labelledby="reset-order-title">
          <DialogTitle id="reset-order-title">{t("ngResetTitle")}</DialogTitle>
          <DialogContent><DialogContentText>{t("ngResetBody")}</DialogContentText></DialogContent>
          <DialogActions>
            <Button onClick={() => setAskingReset(false)}>{t("ngResetKeep")}</Button>
            <Button onClick={reset} variant="contained" color="primary">{t("ngResetConfirm")}</Button>
          </DialogActions>
        </Dialog>
        <ConfirmLeaveDialog
          open={!!confirm} onClose={() => setConfirm(null)} context="organizer" playerName={confirm?.player.name ?? ""}
          benchEmptyAfter={confirm?.benchEmptyAfter ?? false} within48h={confirm?.within48h ?? false} busy={confirmBusy}
          onConfirm={async () => {
            if (!confirm) return;
            setConfirmBusy(true);
            try { await removePlayer(confirm.player); } finally { setConfirmBusy(false); setConfirm(null); }
          }}
        />
        <HeaderToast queue={toastQueue} onDone={nextToast} />
      </ResponsiveLayout>
    </ThemeModeProvider>
  );
}
