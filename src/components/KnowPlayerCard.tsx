/* eslint-disable react-hooks/set-state-in-effect -- Sync-from-server pattern: server data initializes local state, async fetch responses set state. Common in this codebase. */
import { useState, useEffect, useCallback, useRef } from "react";
import {
  Box, Typography, Stack, Button, Avatar, alpha, useTheme, CircularProgress,
} from "@mui/material";
import SportsSoccerIcon from "@mui/icons-material/SportsSoccer";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import { useT } from "~/lib/useT";
import { apiRequest } from "~/lib/api/client";

type Choice = "candidate" | "anchor" | "tie" | "skip";

interface NextPair {
  done: boolean;
  candidateName?: string;
  anchorName?: string;
  candidateImageUrl?: string | null;
  anchorImageUrl?: string | null;
  informativeVotes?: number;
  votesNeeded?: number;
}

interface Props {
  eventId: string;
  /** Dialog variant: say so when nothing is pending instead of vanishing. */
  showEmptyState?: boolean;
  /** Fired once the last pending newcomer is seeded. */
  onCompleted?: () => void;
  /** Post-add deck: serve this player first; `done` when they are not rankable by this voter. */
  preferredCandidateName?: string;
  /** Fired once when the preferred candidate cannot be served (caller closes its dialog). */
  onUnavailable?: () => void;
}

/** px of drag before a swipe commits; below it the card springs back. */
const SWIPE_THRESHOLD = 90;

function initials(name: string): string {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function PlayerFace({ name, imageUrl }: { name: string; imageUrl?: string | null }) {
  return (
    <Stack spacing={1} sx={{ alignItems: "center" }}>
      <Avatar
        src={imageUrl ?? undefined}
        alt={name}
        sx={{ width: 76, height: 76, fontSize: "1.6rem", fontWeight: 700, bgcolor: "primary.main", color: "common.white" }}
      >
        {initials(name)}
      </Avatar>
      <Typography variant="h6" fontWeight={700} sx={{ textAlign: "center", lineHeight: 1.2 }}>
        {name}
      </Typography>
    </Stack>
  );
}

function SwipeBadge({
  label, sx, opacity,
}: {
  label: string;
  sx: Record<string, unknown>;
  opacity: number;
}) {
  return (
    <Box
      sx={{
        position: "absolute", px: 1, py: 0.25, borderRadius: 1, pointerEvents: "none",
        border: "2px solid", borderColor: "primary.main", color: "primary.main",
        bgcolor: alpha("#ffffff", 0.85), fontWeight: 800, fontSize: "0.8rem",
        textTransform: "uppercase", letterSpacing: 0.5,
        opacity: Math.min(1, Math.max(0, opacity)),
        ...sx,
      }}
    >
      {label}
    </Box>
  );
}

/**
 * "Know this player?" — the swipe-deck pairwise seeding game. The newcomer's
 * card sits on top of the anchor's; drag it right/left to call the winner,
 * up for "don't know", down for "about the same" — or tap the name buttons,
 * which always stay as the non-gesture path. "Don't know" never moves the
 * estimate. Renders nothing for signed-out/ineligible viewers and when
 * nothing is pending.
 */
export function KnowPlayerCard({ eventId, showEmptyState, onCompleted, preferredCandidateName, onUnavailable }: Props) {
  const theme = useTheme();
  const tt = useT();
  const [pair, setPair] = useState<NextPair | null>(null);
  const [loading, setLoading] = useState(true);
  const [answered, setAnswered] = useState(false);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [hintPlayed, setHintPlayed] = useState(false);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const unavailableFiredRef = useRef(false);

  const onUnavailableRef = useRef(onUnavailable);
  useEffect(() => {
    onUnavailableRef.current = onUnavailable;
  });

  const fireUnavailable = useCallback(() => {
    if (!preferredCandidateName || unavailableFiredRef.current) return;
    unavailableFiredRef.current = true;
    onUnavailableRef.current?.();
  }, [preferredCandidateName]);

  const fetchNext = useCallback(async () => {
    try {
      const next = (await apiRequest("GET /api/events/{id}/know-player", {
        params: { id: eventId },
        ...(preferredCandidateName ? { query: { candidate: preferredCandidateName } } : {}),
      })) as NextPair;
      const usable = next && !next.done && next.candidateName && next.anchorName ? next : { done: true };
      setPair(usable);
      if (usable.done) fireUnavailable();
    } catch {
      setPair(null); // anonymous / ineligible / ratings off — stay invisible
      fireUnavailable();
    }
    setLoading(false);
  }, [eventId, preferredCandidateName, fireUnavailable]);

  useEffect(() => { void fetchNext(); }, [fetchNext]);

  const answer = async (choice: Choice) => {
    if (!pair?.candidateName || !pair.anchorName || busy) return;
    setBusy(true);
    setDrag(null);
    dragStartRef.current = null;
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

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (busy) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    setDrag({ x: 0, y: 0 });
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    setDrag({
      x: e.clientX - dragStartRef.current.x,
      y: e.clientY - dragStartRef.current.y,
    });
  };

  const onPointerEnd = () => {
    const offset = drag;
    dragStartRef.current = null;
    setDrag(null);
    if (!offset || busy) return;
    if (offset.x > SWIPE_THRESHOLD) void answer("candidate");
    else if (offset.x < -SWIPE_THRESHOLD) void answer("anchor");
    else if (offset.y < -SWIPE_THRESHOLD) void answer("skip");
    else if (offset.y > SWIPE_THRESHOLD) void answer("tie");
  };

  // A cancelled drag (system gesture, scroll takeover) never commits a vote.
  const onPointerCancel = () => {
    dragStartRef.current = null;
    setDrag(null);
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
          <Typography variant="body2" fontWeight={600}>{tt("knowPlayerDone")}</Typography>
        </Box>
      );
    }
    return showEmptyState ? (
      <Typography data-testid="know-player-all-done" variant="body2" color="text.secondary">
        {tt("knowPlayerAllDone")}
      </Typography>
    ) : null;
  }

  const dx = drag?.x ?? 0;
  const dy = drag?.y ?? 0;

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
            {tt("knowPlayerTitle", { name: pair.candidateName ?? "" })}
          </Typography>
        </Box>
        <Typography variant="body2" color="text.secondary">
          {tt("knowPlayerHint")}
        </Typography>

        {/* The deck: anchor peeking behind (name visible in the strip), newcomer on top. */}
        <Box sx={{ position: "relative", height: 216, mx: 1 }}>
          <Box
            sx={{
              position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center",
              borderRadius: 3, bgcolor: "background.paper", border: "1px solid", borderColor: "divider",
              transform: "translateY(20px) scale(0.94)", opacity: 0.8,
            }}
          >
            <PlayerFace name={pair.anchorName ?? ""} imageUrl={pair.anchorImageUrl} />
            <Typography
              variant="caption" fontWeight={700} color="text.secondary"
              sx={{ position: "absolute", bottom: 5, left: 0, right: 0, textAlign: "center" }}
            >
              {pair.anchorName}
            </Typography>
          </Box>
          <Box
            data-testid="know-player-swipe-card"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerEnd}
            onPointerCancel={onPointerCancel}
            onDragStart={(e) => e.preventDefault()}
            onAnimationEnd={() => setHintPlayed(true)}
            sx={{
              position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center",
              borderRadius: 3, bgcolor: "background.paper",
              border: "2px solid", borderColor: alpha(theme.palette.primary.main, 0.35),
              boxShadow: 3, cursor: busy ? "default" : "grab", touchAction: "none", userSelect: "none",
              transform: `translate(${dx}px, ${dy}px) rotate(${dx / 14}deg)`,
              transition: drag ? "none" : "transform 180ms ease-out",
              // One self-teaching nudge on first appear: the card wiggles sideways once.
              animation: hintPlayed ? undefined : "knowPlayerNudge 0.7s ease",
              "@keyframes knowPlayerNudge": {
                "0%": { transform: "translate(0px, 0px) rotate(0deg)" },
                "35%": { transform: "translate(16px, 0px) rotate(1.5deg)" },
                "70%": { transform: "translate(-16px, 0px) rotate(-1.5deg)" },
                "100%": { transform: "translate(0px, 0px) rotate(0deg)" },
              },
            }}
          >
            <PlayerFace name={pair.candidateName ?? ""} imageUrl={pair.candidateImageUrl} />
            <ChevronLeftIcon sx={{ position: "absolute", left: 6, top: "50%", transform: "translateY(-50%)", color: "text.secondary", opacity: drag ? 0 : 0.35, pointerEvents: "none" }} />
            <ChevronRightIcon sx={{ position: "absolute", right: 6, top: "50%", transform: "translateY(-50%)", color: "text.secondary", opacity: drag ? 0 : 0.35, pointerEvents: "none" }} />
            <SwipeBadge label={pair.candidateName ?? ""} sx={{ top: 12, left: 12 }} opacity={dx / SWIPE_THRESHOLD} />
            <SwipeBadge label={pair.anchorName ?? ""} sx={{ top: 12, right: 12 }} opacity={-dx / SWIPE_THRESHOLD} />
            <SwipeBadge label={tt("knowPlayerDontKnow")} sx={{ top: 12, left: "50%", transform: "translateX(-50%)" }} opacity={-dy / SWIPE_THRESHOLD} />
            <SwipeBadge label={tt("knowPlayerAboutSame")} sx={{ bottom: 12, left: "50%", transform: "translateX(-50%)" }} opacity={dy / SWIPE_THRESHOLD} />
          </Box>
        </Box>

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
            {tt("knowPlayerAboutSame")}
          </Button>
          <Button
            data-testid="know-player-skip"
            size="small"
            variant="text"
            color="inherit"
            disabled={busy}
            onClick={() => answer("skip")}
          >
            {tt("knowPlayerDontKnow")}
          </Button>
        </Box>
        <Box data-testid="know-player-progress" sx={{ display: "flex", gap: 0.75 }}>
          {Array.from({ length: pair.votesNeeded ?? 5 }, (_, i) => (
            <Box
              key={i}
              sx={{
                flex: 1, height: 6, borderRadius: 3,
                bgcolor: i < (pair.informativeVotes ?? 0) ? "primary.main" : alpha(theme.palette.text.primary, 0.12),
              }}
            />
          ))}
        </Box>
        <Typography variant="caption" color="text.secondary">
          {tt("knowPlayerProgress", {
            name: pair.candidateName ?? "",
            n: pair.informativeVotes ?? 0,
            total: pair.votesNeeded ?? 5,
          })}
        </Typography>
      </Stack>
    </Box>
  );
}
