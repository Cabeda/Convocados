/* eslint-disable react-hooks/set-state-in-effect -- Sync-from-server pattern: server data initializes local state, async fetch responses set state. Common in this codebase. */
import { useState, useEffect, useCallback } from "react";
import {
  Box, Typography, Stack, Button, alpha, useTheme, CircularProgress,
} from "@mui/material";
import SportsSoccerIcon from "@mui/icons-material/SportsSoccer";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import { useT } from "~/lib/useT";
import { apiRequest } from "~/lib/api/client";

type Choice = "candidate" | "anchor" | "tie" | "skip";

interface NextPair {
  done: boolean;
  candidateName?: string;
  anchorName?: string;
  informativeVotes?: number;
  votesNeeded?: number;
}

interface Props {
  eventId: string;
  /** Dialog variant: say so when nothing is pending instead of vanishing. */
  showEmptyState?: boolean;
  /** Fired once the last pending newcomer is seeded. */
  onCompleted?: () => void;
}

/**
 * "Know this player?" — the 5-tap pairwise seeding game. Two names, one tap:
 * who's stronger? "About the same" is knowing both and calling them even;
 * "Don't know" is the pair-level escape and never moves the estimate. Renders
 * nothing for signed-out/ineligible viewers and when nothing is pending.
 */
export function KnowPlayerCard({ eventId, showEmptyState, onCompleted }: Props) {
  const t = useT();
  const theme = useTheme();
  const [pair, setPair] = useState<NextPair | null>(null);
  const [loading, setLoading] = useState(true);
  const [answered, setAnswered] = useState(false);
  const [busy, setBusy] = useState(false);

  const fetchNext = useCallback(async () => {
    try {
      const next = (await apiRequest("GET /api/events/{id}/know-player", {
        params: { id: eventId },
      })) as NextPair;
      setPair(
        next && !next.done && next.candidateName && next.anchorName
          ? next
          : { done: true },
      );
    } catch {
      setPair(null); // anonymous / ineligible / ratings off — stay invisible
    }
    setLoading(false);
  }, [eventId]);

  useEffect(() => { fetchNext(); }, [fetchNext]);

  const answer = async (choice: Choice) => {
    if (!pair?.candidateName || !pair.anchorName || busy) return;
    setBusy(true);
    try {
      const res = (await apiRequest("POST /api/events/{id}/know-player", {
        params: { id: eventId },
        body: { candidateName: pair.candidateName, anchorName: pair.anchorName, choice },
      })) as { next?: NextPair };
      const next = res.next ?? { done: true };
      setPair(next);
      if (next.done) {
        onCompleted?.();
        // Skipping out of the last pair is not a finish — stay silent.
        if (choice !== "skip") setAnswered(true);
      }
    } catch {
      await fetchNext();
    }
    setBusy(false);
  };

  if (loading) return showEmptyState ? <CircularProgress size={20} /> : null;

  if (pair?.done || !pair) {
    if (answered) {
      return (
        <Box data-testid="know-player-done" sx={{
          display: "flex", alignItems: "center", gap: 1, p: 1.5, borderRadius: 2,
          bgcolor: alpha(theme.palette.success.main, 0.08),
          border: `1px solid ${alpha(theme.palette.success.main, 0.25)}`,
        }}>
          <CheckCircleIcon sx={{ color: "success.main", fontSize: 20 }} />
          <Typography variant="body2" fontWeight={600}>{t("knowPlayerDone")}</Typography>
        </Box>
      );
    }
    return showEmptyState ? (
      <Typography data-testid="know-player-all-done" variant="body2" color="text.secondary">
        {t("knowPlayerAllDone")}
      </Typography>
    ) : null;
  }

  return (
    <Box data-testid="know-player-card" sx={{
      p: 2, borderRadius: 2,
      bgcolor: alpha(theme.palette.primary.main, 0.06),
      border: `1px solid ${alpha(theme.palette.primary.main, 0.2)}`,
    }}>
      <Stack spacing={1.5}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <SportsSoccerIcon sx={{ color: "primary.main", fontSize: 20 }} />
          <Typography variant="subtitle1" component="h2" fontWeight={700}>
            {t("knowPlayerTitle", { name: pair.candidateName ?? "" })}
          </Typography>
        </Box>
        <Typography variant="body2" color="text.secondary">
          {t("knowPlayerHint")}
        </Typography>
        <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
          <Button
            data-testid="know-player-candidate"
            variant="contained"
            size="large"
            disabled={busy}
            onClick={() => answer("candidate")}
            sx={{ flex: 1, minWidth: 120, fontWeight: 700 }}
          >
            {pair.candidateName}
          </Button>
          <Button
            data-testid="know-player-anchor"
            variant="outlined"
            size="large"
            disabled={busy}
            onClick={() => answer("anchor")}
            sx={{ flex: 1, minWidth: 120, fontWeight: 700 }}
          >
            {pair.anchorName}
          </Button>
        </Box>
        <Box sx={{ display: "flex", gap: 1, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
          <Button
            data-testid="know-player-tie"
            size="small"
            variant="text"
            disabled={busy}
            onClick={() => answer("tie")}
          >
            {t("knowPlayerAboutSame")}
          </Button>
          <Button
            data-testid="know-player-skip"
            size="small"
            variant="text"
            color="inherit"
            disabled={busy}
            onClick={() => answer("skip")}
          >
            {t("knowPlayerDontKnow")}
          </Button>
        </Box>
        <Typography variant="caption" color="text.secondary">
          {t("knowPlayerProgress", {
            name: pair.candidateName ?? "",
            n: pair.informativeVotes ?? 0,
            total: pair.votesNeeded ?? 5,
          })}
        </Typography>
      </Stack>
    </Box>
  );
}
