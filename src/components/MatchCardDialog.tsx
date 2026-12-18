import { useState } from "react";
import {
  Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Divider, Paper, Typography,
} from "@mui/material";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import ShareIcon from "@mui/icons-material/Share";
import { useT } from "~/lib/useT";

export default function MatchCardDialog({
  open, onClose, eventId, eventTitle, eventLocation, dateLabel,
  teamOneName, teamTwoName, scoreOne, scoreTwo,
}: {
  open: boolean;
  onClose: () => void;
  eventId: string;
  eventTitle?: string;
  eventLocation?: string;
  dateLabel: string;
  teamOneName: string;
  teamTwoName: string;
  scoreOne: number | null;
  scoreTwo: number | null;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const summary = `${teamOneName} ${scoreOne ?? "–"}–${scoreTwo ?? "–"} ${teamTwoName}`
    + (eventTitle ? ` · ${eventTitle}` : "")
    + (eventLocation ? ` · ${eventLocation}` : "");
  const url = typeof window !== "undefined" ? `${window.location.origin}/events/${eventId}` : `/events/${eventId}`;

  const close = () => {
    setCopied(false);
    setCopyFailed(false);
    onClose();
  };

  const copySummary = async () => {
    setCopied(false);
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(summary);
      setCopied(true);
    } catch {
      setCopyFailed(true);
    }
  };

  return (
    <Dialog open={open} onClose={close} maxWidth="xs" fullWidth aria-labelledby="match-card-title">
      <DialogTitle id="match-card-title">{t("matchCardTitle")}</DialogTitle>
      <DialogContent sx={{ pb: 1 }}>
        <Paper elevation={0} sx={{ p: 2.5, border: 1, borderColor: "divider", borderRadius: 2.5 }}>
          <Box sx={{ display: "grid", gap: 1.25 }}>
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 1 }}>
              <Typography variant="caption" fontWeight={700} color="primary.main">Convocados</Typography>
              <Typography variant="caption" color="text.secondary">{dateLabel}</Typography>
            </Box>
            {eventTitle && <Typography variant="subtitle2" color="text.secondary">{eventTitle}</Typography>}
            <Box sx={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", gap: 1, py: 1 }}>
              <Box sx={{ textAlign: "center" }}>
                <Typography variant="caption" fontWeight={700} color="error.main">{teamOneName}</Typography>
                <Typography variant="h3" fontWeight={700} lineHeight={1} color="error.main">{scoreOne ?? "–"}</Typography>
              </Box>
              <Typography variant="h5" color="text.secondary">–</Typography>
              <Box sx={{ textAlign: "center" }}>
                <Typography variant="caption" fontWeight={700} color="info.main">{teamTwoName}</Typography>
                <Typography variant="h3" fontWeight={700} lineHeight={1} color="info.main">{scoreTwo ?? "–"}</Typography>
              </Box>
            </Box>
            <Divider />
            <Typography variant="body2" color="text.secondary">{t("matchCardPrompt")}</Typography>
            {copied && <Typography role="status" variant="caption" color="primary.main">{t("matchCardCopied")}</Typography>}
            {copyFailed && <Typography role="status" variant="caption" color="error.main">{t("matchCardCopyFailed")}</Typography>}
          </Box>
        </Paper>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5, flexWrap: "wrap", gap: 1 }}>
        <Button variant="outlined" startIcon={<ContentCopyIcon />} onClick={() => void copySummary()}>
          {t("matchCardCopy")}
        </Button>
        <Button
          variant="outlined"
          component="a"
          target="_blank"
          rel="noopener noreferrer"
          startIcon={<ShareIcon />}
          href={`https://wa.me/?text=${encodeURIComponent(`${summary}\n${url}`)}`}
        >
          {t("matchCardWhatsApp")}
        </Button>
        <Button variant="contained" href="/dashboard?startAnotherGroup=1">{t("matchCardStartAnother")}</Button>
      </DialogActions>
    </Dialog>
  );
}
