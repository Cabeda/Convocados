import { useState } from "react";
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";
import { useT } from "~/lib/useT";
import { focusRing, hitArea, srOnly, tappable } from "./styles";
import { muted, typo } from "./typeScale";
import { useWhoCollects } from "./useWhoCollects";

interface Props {
  eventId: string;
  /** The game has a price, the viewer is signed in and may see it, and the game is still ahead. */
  enabled: boolean;
  viewerName: string | null;
  /** Owner or event admin: may name anyone, from the payments page. */
  canManage: boolean;
  /** A recap of the last game is on the page and may say who collected for IT: this line says it is about the next one. */
  recapVisible: boolean;
}

const action = {
  minHeight: 44, minWidth: 44, px: 0, borderRadius: 999, textTransform: "none", ...typo.label, color: "primary.main", ...tappable,
} as const;

const link = { display: "inline-flex", alignItems: "center", textDecoration: "none", "&:hover": { textDecoration: "underline" }, ...focusRing } as const;

/**
 * The coming game's collector, as one quiet line under its meta: who is collecting, and the one thing the viewer can do
 * about it. When the game ends, the reminder to pay goes out naming that person and carrying their link, so this is the
 * only place to arrange it in advance. It says nothing for a game with no price or no tracked payments.
 *
 * Anyone on the roster may take the role (and give it back); the organiser may name someone else, on the payments page.
 * A payer with nothing to be paid through is told so here, because the reminder is only as good as the link it carries.
 */
export function WhoCollects({ eventId, enabled, viewerName, canManage, recapVisible }: Props) {
  const t = useT();
  const { state, announcement, failed, busy, claim, standDown } = useWhoCollects(eventId, enabled, viewerName, {
    claimed: t("ngCollectDoneClaim"), stoodDown: t("ngCollectDoneStandDown"),
  });
  const [takeOver, setTakeOver] = useState(false);

  if (!enabled || !state || state.mode === "untracked" || !state.hasCost) return null;

  const collector = !state.vacant && state.payerName ? state.payerName : null;
  const mine = collector !== null && state.isPayer;
  const prefix = (text: string) => (recapVisible ? t("ngCollectNextGame", { text }) : text);
  const sentence = mine ? prefix(t("ngCollectMe")) : collector ? prefix(t("payerCardCollecting", { name: collector })) : prefix(t("payerCardVacant"));
  const choose = `/events/${eventId}/payments?collect=1`;
  // The payer is asked to say how they are paid; everyone else is told, plainly, that they have not.
  const needsDetails = mine && !state.payerHasDetails && !!state.payerDetailsUrl;
  const noDetails = collector !== null && !mine && state.payerHasDetails === false;

  return (
    <Box data-testid="who-collects" role="group" aria-label={t("ngCollectLabel")} sx={{ mt: 0.5 }}>
      <Box role="status" aria-live="polite" aria-atomic sx={srOnly}>{announcement}</Box>
      <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: 2, rowGap: 0 }}>
        <Typography data-testid="collector-line" sx={{ ...typo.caption, color: "text.primary", py: 0.75 }}>{sentence}</Typography>

        {mine && (
          <Button data-testid="collect-stand-down" disabled={busy} onClick={() => void standDown()} sx={action}>
            {t("payerCardStandDown")}
          </Button>
        )}
        {!mine && state.isRosterPlayer && !collector && (
          <Button data-testid="collect-claim" disabled={busy} onClick={() => void claim()} sx={action}>
            {t("payerCardClaim")}
          </Button>
        )}
        {!mine && state.isRosterPlayer && collector && (
          <Button
            data-testid="collect-take-over" disabled={busy} onClick={() => setTakeOver(true)} sx={action}
            aria-label={t("payerCardTakeOver", { name: collector })}
          >
            {t("payerCardTakeOverConfirm")}
          </Button>
        )}
        {canManage && (
          <Box component="a" href={choose} data-testid="collect-choose" sx={{ ...action, ...link, fontWeight: 700 }}>
            {collector ? t("ngCollectChange") : t("ngCollectChoose")}
          </Box>
        )}
      </Box>

      {needsDetails && (
        <Typography data-testid="collect-needs-details" sx={{ ...typo.caption, color: "text.primary", mt: 0.25 }}>
          {t("ngCollectNeedsDetails")}{" "}
          <Box component="a" href={state.payerDetailsUrl ?? undefined} sx={{ color: "primary.main", fontWeight: 700, borderRadius: 0.5, ...hitArea, ...focusRing }}>
            {t("payerCardAddDetails")}
          </Box>
        </Typography>
      )}
      {noDetails && collector && (
        <Typography data-testid="collect-no-details" sx={{ ...typo.fine, ...muted }}>{t("ngCollectNoDetails", { name: collector })}</Typography>
      )}
      {failed && <Typography role="alert" sx={{ ...typo.caption, color: "error.main" }}>{t("payerCardError")}</Typography>}

      <Dialog open={takeOver} onClose={() => setTakeOver(false)} maxWidth="xs" fullWidth aria-labelledby="collect-take-over-title">
        <DialogTitle id="collect-take-over-title">{t("payerCardTakeOverTitle")}</DialogTitle>
        <DialogContent>
          <Typography>{t("payerCardTakeOverBody", { name: collector ?? "" })}</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setTakeOver(false)} sx={{ minHeight: 44 }}>{t("payerCardCancel")}</Button>
          <Button variant="contained" disableElevation sx={{ minHeight: 44 }} onClick={() => { setTakeOver(false); void claim(); }}>
            {t("payerCardTakeOverConfirm")}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
