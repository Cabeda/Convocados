import { useState } from "react";
import {
  Alert, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, Snackbar,
} from "@mui/material";
import { useT } from "~/lib/useT";
import { ApiError, apiErrorMessage, apiRequest } from "~/lib/api/client";
import { KnowPlayerCard } from "./KnowPlayerCard";

/** Who a re-rank/reset would act on, with the rating-game count captured when the trigger opened. */
export interface RerankTarget {
  name: string;
  gamesPlayed: number;
}

/**
 * The confirm → reset → deck pair behind every "rank this player again" trigger
 * (roster, history, payments, attendance). One copy of the flow so the surfaces
 * cannot drift: the server still owns the ≤3-games gate, and its refusal is the
 * one error relabelled with localized copy — every other refusal keeps the
 * server's own sentence and the confirm open, where the tap happened.
 */
export function RerankDialogs({ eventId, target, onTargetChange }: {
  eventId: string;
  target: RerankTarget | null;
  onTargetChange: (target: RerankTarget | null) => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deckFor, setDeckFor] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const closeConfirm = () => {
    if (busy) return;
    setError(null);
    onTargetChange(null);
  };

  const requestRerank = async () => {
    if (!target || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest("POST /api/events/{id}/know-player/reset", {
        params: { id: eventId },
        body: { candidateName: target.name },
      });
      const name = target.name;
      onTargetChange(null);
      setDeckFor(name);
    } catch (requestError) {
      // The server's sentence is English-only; the refusal the organizer can
      // actually hit (too many games) gets the localized copy. Any other 400
      // (e.g. a player who left the group) keeps the server's own reason.
      const serverMessage = requestError instanceof ApiError ? requestError.serverMessage : undefined;
      setError(
        requestError instanceof ApiError && requestError.status === 400 && serverMessage?.includes("already has games")
          ? t("knowPlayerRerankRefused")
          : apiErrorMessage(requestError, t("somethingWentWrong")),
      );
    }
    setBusy(false);
  };

  const isRerank = (target?.gamesPlayed ?? 0) > 0;

  return (
    <>
      {/* Confirm before any reset POST: a 0-game tap destroys accumulated reads. */}
      <Dialog open={target !== null} onClose={closeConfirm} maxWidth="xs" fullWidth>
        <DialogTitle>{isRerank ? t("knowPlayerRerankSeed") : t("knowPlayerResetSeed")}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {isRerank
              ? t("knowPlayerRerankConfirm", { name: target?.name ?? "" })
              : t("knowPlayerResetConfirm", { name: target?.name ?? "" })}
          </DialogContentText>
          {error && (
            <Alert severity="error" sx={{ mt: 1.5, borderRadius: 2 }}>{error}</Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeConfirm} disabled={busy}>{t("cancel")}</Button>
          <Button color="error" variant="contained" onClick={() => void requestRerank()} disabled={busy}>
            {isRerank ? t("knowPlayerRerankSeed") : t("knowPlayerResetSeed")}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Organizer-requested re-rank: the deck for this player, co-players vote too. */}
      <Dialog open={deckFor !== null} onClose={() => setDeckFor(null)} maxWidth="xs" fullWidth>
        <DialogTitle>{t("knowPlayerRankButton")}</DialogTitle>
        <DialogContent>
          {deckFor && (
            <KnowPlayerCard
              eventId={eventId}
              preferredCandidateName={deckFor}
              onUnavailable={() => {
                // The reset already ran; when no comparison can be asked for
                // (not on the upcoming roster, or the viewer is the candidate)
                // say it landed instead of closing a destructive step silently.
                const name = deckFor;
                setDeckFor(null);
                setNotice(t("knowPlayerRerankRequested", { name }));
              }}
            />
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeckFor(null)}>{t("done")}</Button>
        </DialogActions>
      </Dialog>

      <Snackbar
        open={!!notice}
        autoHideDuration={6000}
        onClose={() => setNotice(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      >
        <Alert severity="success" variant="filled" onClose={() => setNotice(null)}>
          {notice}
        </Alert>
      </Snackbar>
    </>
  );
}
