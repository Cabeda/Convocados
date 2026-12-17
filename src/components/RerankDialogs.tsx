import { useState } from "react";
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Snackbar } from "@mui/material";
import { KnowPlayerCard } from "./KnowPlayerCard";
import { useT } from "~/lib/useT";
import { ApiError, apiErrorMessage, apiRequest } from "~/lib/api/client";

/**
 * The shared confirm → reset → deck flow for a manager's rating re-evaluation.
 *
 * One component backs every surface that offers the trigger (payments people
 * rows, attendance rows, …) so the copy, the localized "too many games"
 * refusal and the post-reset deck cannot drift between them. The caller owns
 * the target/gate decision (the server's own `canRerank` answer); this component
 * owns only the dialog pair and the request.
 */
export interface RerankTarget {
  name: string;
  gamesPlayed: number;
}

interface RerankDialogsProps {
  eventId: string;
  /** null means no confirm is open. Set by the surface when a trigger is tapped. */
  target: RerankTarget | null;
  /** Called when the confirm is dismissed or after a successful reset. */
  onClose: () => void;
}

export function RerankDialogs({ eventId, target, onClose }: RerankDialogsProps) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [deckFor, setDeckFor] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const confirm = async () => {
    if (!target) return;
    setError(null);
    try {
      await apiRequest("POST /api/events/{id}/know-player/reset", {
        params: { id: eventId },
        body: { candidateName: target.name },
      });
      const name = target.name;
      onClose();
      setDeckFor(name);
    } catch (requestError) {
      // The server sentence is English-only; the refusal a manager can actually
      // hit (past the ≤3-game window) gets the localized copy. Any other refusal
      // is shown verbatim, inside the confirm where the action happened.
      setError(requestError instanceof ApiError && requestError.status === 400
        ? t("knowPlayerRerankRefused")
        : apiErrorMessage(requestError, t("somethingWentWrong")));
    }
  };

  const seed = (target?.gamesPlayed ?? 0) > 0;
  const close = () => { setError(null); onClose(); };

  return (
    <>
      <Dialog open={target !== null} onClose={close} maxWidth="xs" fullWidth>
        <DialogTitle>{seed ? t("knowPlayerRerankSeed") : t("knowPlayerResetSeed")}</DialogTitle>
        <DialogContent>
          {seed
            ? t("knowPlayerRerankConfirm", { name: target?.name ?? "" })
            : t("knowPlayerResetConfirm", { name: target?.name ?? "" })}
          {error && <Alert severity="error" sx={{ mt: 1.5, borderRadius: 2 }}>{error}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={close}>{t("cancel")}</Button>
          <Button color="error" variant="contained" onClick={() => void confirm()}>
            {seed ? t("knowPlayerRerankSeed") : t("knowPlayerResetSeed")}
          </Button>
        </DialogActions>
      </Dialog>

      {/* The reset already ran; co-players vote on the deck. When no comparison
          can be served, report that it landed instead of closing silently. */}
      <Dialog open={deckFor !== null} onClose={() => setDeckFor(null)} maxWidth="xs" fullWidth>
        <DialogTitle>{t("knowPlayerRankButton")}</DialogTitle>
        <DialogContent>
          {deckFor && (
            <KnowPlayerCard
              eventId={eventId}
              preferredCandidateName={deckFor}
              onUnavailable={() => {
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
