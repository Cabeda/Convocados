import { useCallback, useEffect, useState } from "react";
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, InputLabel, MenuItem,
  Select, Stack, Typography,
} from "@mui/material";
import PaymentsIcon from "@mui/icons-material/Payments";
import { useT } from "~/lib/useT";
import { apiRequest } from "~/lib/api/client";

interface PayerState {
  gameId: string | null;
  mode: "tracked" | "untracked";
  hasCost: boolean;
  payerName: string | null;
  isPayer: boolean;
  isRosterPlayer: boolean;
  canClaim?: boolean;
  payerDetailsUrl?: string | null;
  vacant: boolean;
  /** Owner/admin: may put any roster player in the role. */
  canManage?: boolean;
  candidates?: Array<{ eventPlayerId: string; name: string }>;
}

/**
 * Who is collecting for this Game, before it is played (ADR 0055).
 *
 * The role is a chore, not a privilege: a roster player can take it, and whoever
 * holds it can withdraw for one Game, which leaves it Vacant for anyone else.
 * An owner or admin can also name the collector, so the role never depends on
 * the right player finding the button themselves.
 */
export function PayerCard({
  eventId, openChooser = false, onChooserOpened,
}: {
  eventId: string;
  /** Open the "choose who collects" dialog as soon as the viewer is known to be allowed to (a link from the event page). */
  openChooser?: boolean;
  onChooserOpened?: () => void;
}) {
  const t = useT();
  const [state, setState] = useState<PayerState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [takeoverOpen, setTakeoverOpen] = useState(false);
  const [chooseOpen, setChooseOpen] = useState(false);
  const [chosenId, setChosenId] = useState("");

  const load = useCallback(
    () =>
      apiRequest("GET /api/events/{id}/payments/payer", { params: { id: eventId } })
        .then((body) => setState(body as unknown as PayerState))
        .catch(() => setState(null)),
    [eventId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!openChooser || !state) return;
    if (state.canManage && (state.candidates?.length ?? 0) > 0) setChooseOpen(true);
    onChooserOpened?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openChooser, state]);

  const act = async (action: "claim" | "stand-down") => {
    setBusy(true);
    setError(null);
    try {
      if (action === "claim") {
        await apiRequest("POST /api/events/{id}/payments/payer/claim", { params: { id: eventId }, body: {} });
      } else {
        await apiRequest("POST /api/events/{id}/payments/payer/stand-down", { params: { id: eventId }, body: {} });
      }
      await load();
    } catch {
      setError(t("payerCardError"));
    } finally {
      setBusy(false);
    }
  };

  const closeChoose = () => {
    setChooseOpen(false);
    setChosenId("");
    setError(null);
  };

  const assign = async () => {
    if (!state?.gameId || !chosenId) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest("PATCH /api/events/{id}/payments/config", {
        params: { id: eventId },
        body: { gameId: state.gameId, mode: "tracked", payerEventPlayerId: chosenId },
      });
      closeChoose();
      await load();
    } catch {
      setError(t("payerCardError"));
    } finally {
      setBusy(false);
    }
  };

  if (!state || state.mode === "untracked" || !state.hasCost) return null;

  return (
    <Box sx={{ pt: 1, borderTop: "1px dashed rgba(0,0,0,0.12)" }}>
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
        <PaymentsIcon fontSize="small" color="action" />
        {state.vacant || !state.payerName ? (
          <>
            <Typography variant="body2" color="text.secondary">{t("payerCardVacant")}</Typography>
            {state.isRosterPlayer && (
              <Button
                size="small"
                variant="outlined"
                onClick={() => !busy && act("claim")}
                disabled={busy}
                sx={{ minHeight: 44 }}
              >
                {t("payerCardClaim")}
              </Button>
            )}
            {!state.isRosterPlayer && (
              <Typography variant="caption" color="text.secondary">
                {t("payerCardJoinToCollect")}
              </Typography>
            )}
          </>
        ) : (
          <>
            <Typography variant="body2" fontWeight={600}>
              {t("payerCardCollecting", { name: state.payerName })}
            </Typography>
            {state.isPayer && (
              <Button size="small" onClick={() => act("stand-down")} disabled={busy}>
                {t("payerCardStandDown")}
              </Button>
            )}
            {state.isPayer && state.payerDetailsUrl && (
              <Button size="small" component="a" href={state.payerDetailsUrl}>
                {t("payerCardAddDetails")}
              </Button>
            )}
            {!state.isPayer && state.isRosterPlayer && (
              <Button
                size="small"
                onClick={() => setTakeoverOpen(true)}
                disabled={busy}
                sx={{ minHeight: 44 }}
              >
                {t("payerCardTakeOver", { name: state.payerName })}
              </Button>
            )}
          </>
        )}
        {state.canManage && (state.candidates?.length ?? 0) > 0 && (
          <Button size="small" onClick={() => setChooseOpen(true)} disabled={busy} sx={{ minHeight: 44 }}>
            {t("payerCardChoose")}
          </Button>
        )}
      </Stack>
      {error && !chooseOpen && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}

      <Dialog open={chooseOpen} onClose={closeChoose} maxWidth="xs" fullWidth>
        <DialogTitle>{t("payerCardChoose")}</DialogTitle>
        <DialogContent>
          <FormControl fullWidth sx={{ mt: 1 }}>
            <InputLabel id="payer-choose-label">{t("payerCardChooseLabel")}</InputLabel>
            <Select
              labelId="payer-choose-label"
              value={chosenId}
              label={t("payerCardChooseLabel")}
              onChange={(e) => setChosenId(e.target.value as string)}
            >
              {(state.candidates ?? []).map((c) => (
                <MenuItem key={c.eventPlayerId} value={c.eventPlayerId}>{c.name}</MenuItem>
              ))}
            </Select>
          </FormControl>
          {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeChoose} disabled={busy}>{t("payerCardCancel")}</Button>
          <Button variant="contained" disabled={busy || !chosenId} onClick={() => void assign()}>
            {t("paymentsSave")}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={takeoverOpen} onClose={() => setTakeoverOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>{t("payerCardTakeOverTitle")}</DialogTitle>
        <DialogContent>
          <Typography>{t("payerCardTakeOverBody", { name: state.payerName ?? "" })}</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setTakeoverOpen(false)} disabled={busy}>
            {t("payerCardCancel")}
          </Button>
          <Button
            variant="contained"
            color="warning"
            disabled={busy}
            onClick={() => {
              setTakeoverOpen(false);
              void act("claim");
            }}
          >
            {t("payerCardTakeOverConfirm")}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
