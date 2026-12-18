/* eslint-disable react-hooks/set-state-in-effect -- Sync-from-server pattern: server data initializes local state, async fetch responses set state. Common in this codebase. */
/**
 * Typography scale (minimum sizes enforced by HistoryCardFull.test.tsx):
 * - Score:          2.75rem (44px) mobile / 3.5rem (56px) desktop
 * - Team names:     1rem (16px) mobile / 1.15rem (18.4px) desktop
 * - ELO / paid chip: 0.8rem (12.8px) — floor for metadata chips
 * - Status / date:  body2 (14px) / caption (12px)
 * - Anything below 0.75rem (12px) is a regression.
 */
import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  Box, Stack, Chip, Button, Paper,
  Alert, TextField, Autocomplete, InputAdornment,
  alpha, useTheme, useMediaQuery, IconButton, Tooltip, Dialog, DialogTitle,
  DialogContent, DialogActions, Menu, MenuItem, ListItemIcon, ListItemText, Typography,
  Popover, Snackbar,
} from "@mui/material";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import CancelIcon from "@mui/icons-material/Cancel";
import SportsIcon from "@mui/icons-material/Sports";
import PersonAddIcon from "@mui/icons-material/PersonAdd";
import EmojiEventsIcon from "@mui/icons-material/EmojiEvents";
import AssessmentIcon from "@mui/icons-material/Assessment";

import LocationOnIcon from "@mui/icons-material/LocationOn";
import AttachMoneyIcon from "@mui/icons-material/AttachMoney";
import PaymentsIcon from "@mui/icons-material/Payments";
import DeleteIcon from "@mui/icons-material/Delete";
import SentimentSatisfiedAltIcon from "@mui/icons-material/SentimentSatisfiedAlt";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import RemoveIcon from "@mui/icons-material/Remove";
import type { MatchEventSummary } from "./MatchEventsTimeline";
import AddIcon from "@mui/icons-material/Add";
import SwapHorizIcon from "@mui/icons-material/SwapHoriz";
import EventIcon from "@mui/icons-material/Event";
import LoginIcon from "@mui/icons-material/Login";
import HistoryIcon from "@mui/icons-material/History";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import { useLocale } from "~/lib/useT";
import { type TFunction } from "~/lib/i18n";
import { matchesWithName, normalizeForMatch } from "~/lib/stringMatch";
import { expectedScore } from "~/lib/elo";
import { computeSkillUpdates, type SkillUpdate } from "~/lib/skill";
import { formatDateInTz } from "~/lib/timezones";
import { formatSetScore, hasCompletedMatch, matchScoreFromSets, type SetScore } from "~/lib/scoring";
import { formatMoney, toCents } from "~/lib/money";
import { apiRequest, ApiError, apiErrorMessage, type ApiInput } from "~/lib/api/client";
import { PaymentConfigDialog, type PaymentConfigGame } from "./PaymentConfigDialog";
import { playerInputPasswordManagerProps } from "./event/PlayerAutocomplete";
import { KnowPlayerCard } from "./KnowPlayerCard";
import { RE_RERANK_MAX_GAMES } from "~/lib/playerSeeding";

type PlayerOption =
  | { type: "existing"; name: string; gamesPlayed: number; userId: string | null }
  | { type: "create"; name: string };

type HistoryPatch = NonNullable<ApiInput<"PATCH /api/events/{id}/history/{historyId}">["body"]>;

export interface HistoryCardFullEntry {
  id: string;
  eventId: string;
  dateTime: string;
  status: "played" | "cancelled";
  scoreOne: number | null;
  scoreTwo: number | null;
  scoreSets?: SetScore[] | null;
  scoringType?: "standard" | "tennis";
  teamOneName: string;
  teamTwoName: string;
  teamsSnapshot: string | null;
  paymentsSnapshot: string | null;
  /** Structured lineups from the GET read contract. When present the card reads
   *  these instead of parsing `teamsSnapshot` (kept for released clients). */
  teams?: Array<{ name: string; players: string[] }> | null;
  /** Structured payment roll from the GET read contract; `null` when the viewer
   *  is finance-gated. When absent the card parses `paymentsSnapshot`. */
  payments?: Array<{ playerName: string; amount: number; status: string; method?: string | null }> | null;
  source: string;
  eloProcessed: boolean;
  isFriendly: boolean;
  eloUpdates?: { name: string; delta: number }[] | null;
  participants?: string[];
  /** Server's answer to "may this viewer edit this settled game?" — the same seam the PATCH uses. */
  viewerCanEdit?: boolean;
  paymentConfig?: PaymentConfigGame | null;
  mvp?: MvpSummary | null;
  matchEvents?: MatchEventSummary[] | null;
}

interface EventLite {
  id: string;
  title: string;
  location: string;
  latitude: number | null;
  longitude: number | null;
  timezone: string;
  ownerId: string | null;
  /** Ratings off means the server refuses a reset (403) — don't offer it. */
  eloEnabled: boolean;
}

interface CostSummary {
  totalAmount: number;
  currency: string;
  payments: Array<{ playerName: string; amount: number; status: "paid" | "pending" }>;
  summary?: { paidCount: number; totalCount: number; paidAmount: number };
}

interface MvpCandidate {
  playerId: string;
  playerName: string;
  voteCount: number;
}

interface MvpSummary {
  mvp: MvpCandidate[] | null;
  isVotingOpen: boolean;
  hasVoted: boolean | null;
  totalVotes: number;
  eligibleVoters: number;
  participants: Array<{ id: string; name: string; voteCount: number }>;
}

interface TeamSnapshot {
  team: string;
  players: { name: string; order: number }[];
}

interface PaymentSnapshotEntry {
  playerName: string;
  amount: number;
  /** The stored status: "paid" | "pending" | "sent" (legacy snapshots can carry any string). */
  status: string;
  method?: string | null;
}

/**
 * The card's editable team shape from the structured `teams` array when the
 * server sent one, else from the legacy snapshot string. The fallback keeps
 * responses that still carry only snapshots (PATCH/POST) rendering identically
 * — it is never a second source of truth for a GET.
 */
function teamsFromEntry(
  teams: HistoryCardFullEntry["teams"],
  snapshot: string | null,
): TeamSnapshot[] {
  let source = teams;
  if (source === undefined || source === null) {
    try {
      const parsed = snapshot ? JSON.parse(snapshot) as Array<{ team: string; players: Array<{ name: string }> }> : null;
      source = Array.isArray(parsed)
        ? parsed.map((team) => ({ name: team.team, players: (team.players ?? []).map((p) => p.name) }))
        : [];
    } catch {
      source = [];
    }
  }
  return (source ?? []).map((team) => ({
    team: team.name,
    players: team.players.map((name, order) => ({ name, order })),
  }));
}

/** Structured `payments` array when sent, else the legacy snapshot string. */
function paymentsFromEntry(
  payments: HistoryCardFullEntry["payments"],
  snapshot: string | null,
): PaymentSnapshotEntry[] {
  let source = payments;
  if (source === undefined || source === null) {
    try {
      const parsed = snapshot ? JSON.parse(snapshot) : null;
      source = Array.isArray(parsed) ? parsed as PaymentSnapshotEntry[] : [];
    } catch {
      source = [];
    }
  }
  return source ?? [];
}

const SCORE_AUTOSAVE_DEBOUNCE_MS = 400;

function mapsUrl(location: string, lat: number | null, lng: number | null): string {
  if (lat !== null && lng !== null) {
    return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
  }
  return /^https?:\/\//i.test(location)
    ? location
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}`;
}

/** Build a multiline ELO breakdown tooltip string for a player's delta. */
function eloTooltipText(
  t: TFunction,
  playerName: string,
  delta: number,
  teams: TeamSnapshot[],
  playerRatings: { name: string; rating: number; gamesPlayed: number }[],
  scoreOne: number | null,
  scoreTwo: number | null,
): string {
  if (teams.length !== 2 || scoreOne === null || scoreTwo === null) {
    return `${delta >= 0 ? "+" : ""}${delta}`;
  }

  const ratingMap = new Map(playerRatings.map((p) => [p.name, p]));
  const getInfo = (name: string) => ratingMap.get(name) ?? { rating: 1000, gamesPlayed: 0 };

  const isTeamOne = teams[0].players.some((p) => p.name === playerName);
  const oppTeamNames = isTeamOne ? teams[1].players.map((p) => p.name) : teams[0].players.map((p) => p.name);

  const playerInfo = getInfo(playerName);
  const oppAvg = oppTeamNames.reduce((sum, n) => sum + getInfo(n).rating, 0) / (oppTeamNames.length || 1);
  // Elo's expectedScore is the calibration target for the OpenSkill projection,
  // so it remains a faithful win-probability estimate.
  const expected = expectedScore(playerInfo.rating, oppAvg);

  const ownScore = isTeamOne ? scoreOne : scoreTwo;
  const oppScore = isTeamOne ? scoreTwo : scoreOne;
  const outcome = ownScore > oppScore ? 1 : ownScore < oppScore ? 0 : 0.5;
  const outcomeLabel = outcome === 1 ? t("eloOutcomeWin") : outcome === 0 ? t("eloOutcomeLoss") : t("eloOutcomeDraw");

  return [
    t("eloTooltipRating", { rating: Math.round(playerInfo.rating) }),
    t("eloTooltipOpponent", { rating: Math.round(oppAvg) }),
    t("eloTooltipExpected", { pct: Math.round(expected * 100) }),
    t("eloTooltipOutcome", { outcome: outcomeLabel }),
  ].join("\n");
}

// ponytail: tap-to-popover for ELO chip — works on touch screens where hover tooltips don't fire
function EloChipWithPopover({ label, color, variant, tooltipText }: {
  label: string;
  color: "success" | "error" | "default";
  variant: "filled" | "outlined";
  tooltipText: string;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <Chip size="small" label={label} color={color} variant={variant}
        onClick={(e) => setAnchor(e.currentTarget)}
        sx={{ height: 22, fontSize: "0.8rem", fontWeight: 700, cursor: "pointer" }} />
      <Popover open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "top", horizontal: "center" }}
        transformOrigin={{ vertical: "bottom", horizontal: "center" }}
        slotProps={{ paper: { sx: { p: 1.5, maxWidth: 260, whiteSpace: "pre-line", fontSize: "0.8rem" } } }}>
        <Typography variant="caption" component="div" sx={{ whiteSpace: "pre-line" }}>
          {tooltipText}
        </Typography>
      </Popover>
    </>
  );
}

export function TennisScoreBand({
  teamOneName,
  teamTwoName,
  scoreSets,
  fallbackScoreOne,
  fallbackScoreTwo,
  fallbackScoreOneText,
  fallbackScoreTwoText,
  canEdit,
  onChange,
  onFallbackChange,
  setLabel,
  addSetLabel,
  tiebreakLabel,
}: {
  teamOneName: string;
  teamTwoName: string;
  scoreSets: SetScore[];
  fallbackScoreOne: number | null;
  fallbackScoreTwo: number | null;
  fallbackScoreOneText?: string;
  fallbackScoreTwoText?: string;
  canEdit: boolean;
  onChange: React.Dispatch<React.SetStateAction<SetScore[]>>;
  onFallbackChange?: (teamOne: string, teamTwo: string) => void;
  setLabel: string;
  addSetLabel: string;
  tiebreakLabel: string;
}) {
  const updateScore = (index: number, side: "teamOne" | "teamTwo", delta: number) => {
    onChange((current) => current.map((set, i) => i === index ? { ...set, [side]: Math.max(0, set[side] + delta) } : set));
  };
  const updateTiebreak = (index: number, side: "tiebreakTeamOne" | "tiebreakTeamTwo", delta: number) => {
    onChange((current) => current.map((set, i) => i === index ? { ...set, [side]: Math.max(0, (set[side] ?? 0) + delta) } : set));
  };
  const toggleTiebreak = (index: number) => {
    onChange((current) => current.map((set, i) => {
      if (i !== index) return set;
      return set.tiebreakTeamOne === undefined || set.tiebreakTeamOne === null
        ? { ...set, tiebreakTeamOne: 0, tiebreakTeamTwo: 0 }
        : { teamOne: set.teamOne, teamTwo: set.teamTwo };
    }));
  };

  if (!canEdit) {
    return (
      <Stack alignItems="center" spacing={1}>
        <Typography variant="h3" fontWeight={800} sx={{ fontVariantNumeric: "tabular-nums" }}>
          {scoreSets.length > 0
            ? scoreSets.map(formatSetScore).join(" · ")
            : fallbackScoreOne !== null && fallbackScoreTwo !== null
              ? `${fallbackScoreOne}-${fallbackScoreTwo}`
              : "—"}
        </Typography>
        <Typography variant="caption" color="text.secondary">{teamOneName} · {teamTwoName}</Typography>
      </Stack>
    );
  }

  return (
    <Stack spacing={1.25} alignItems="stretch">
      {scoreSets.length === 0 && fallbackScoreOneText !== undefined && fallbackScoreTwoText !== undefined && onFallbackChange && (
        <Stack direction="row" spacing={1} justifyContent="center">
          <TextField
            type="number"
            size="small"
            label={teamOneName}
            value={fallbackScoreOneText}
            onChange={(event) => onFallbackChange(event.target.value, fallbackScoreTwoText)}
            slotProps={{ htmlInput: { min: 0, step: 1 } }}
          />
          <TextField
            type="number"
            size="small"
            label={teamTwoName}
            value={fallbackScoreTwoText}
            onChange={(event) => onFallbackChange(fallbackScoreOneText, event.target.value)}
            slotProps={{ htmlInput: { min: 0, step: 1 } }}
          />
        </Stack>
      )}
      {scoreSets.map((set, index) => (
        <Paper key={index} variant="outlined" sx={{ p: 1, borderRadius: 2 }}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1}>
            <Typography variant="caption" fontWeight={700} sx={{ minWidth: 42 }}>{setLabel} {index + 1}</Typography>
            {(["teamOne", "teamTwo"] as const).map((side) => (
              <Stack key={side} direction="row" alignItems="center" spacing={0.25}>
                <IconButton size="small" onClick={() => updateScore(index, side, -1)} aria-label={`Decrease ${side} set score`}><RemoveIcon fontSize="small" /></IconButton>
                <Typography sx={{ minWidth: "2ch", textAlign: "center", fontWeight: 800 }}>{set[side]}</Typography>
                <IconButton size="small" color="primary" onClick={() => updateScore(index, side, 1)} aria-label={`Increase ${side} set score`}><AddIcon fontSize="small" /></IconButton>
              </Stack>
            ))}
            <Button size="small" onClick={() => toggleTiebreak(index)} sx={{ minWidth: 0, textTransform: "none" }}>
              {(set.tiebreakTeamOne === undefined || set.tiebreakTeamOne === null) ? tiebreakLabel : `× ${tiebreakLabel}`}
            </Button>
          </Stack>
          {(set.tiebreakTeamOne !== undefined && set.tiebreakTeamOne !== null && set.tiebreakTeamTwo !== undefined && set.tiebreakTeamTwo !== null) && (
            <Stack direction="row" justifyContent="center" spacing={1} sx={{ pt: 0.5 }}>
              <Typography variant="caption" color="text.secondary" sx={{ alignSelf: "center" }}>{tiebreakLabel}</Typography>
              {(["tiebreakTeamOne", "tiebreakTeamTwo"] as const).map((side) => (
                <Stack key={side} direction="row" alignItems="center" spacing={0.25}>
                  <IconButton size="small" onClick={() => updateTiebreak(index, side, -1)} aria-label={`Decrease ${side}`}><RemoveIcon fontSize="small" /></IconButton>
                  <Typography variant="body2" sx={{ minWidth: "2ch", textAlign: "center" }}>{set[side]}</Typography>
                  <IconButton size="small" color="primary" onClick={() => updateTiebreak(index, side, 1)} aria-label={`Increase ${side}`}><AddIcon fontSize="small" /></IconButton>
                </Stack>
              ))}
            </Stack>
          )}
        </Paper>
      ))}
      <Button variant="outlined" size="small" disabled={scoreSets.length >= 5} onClick={() => onChange((current) => [...current, { teamOne: 0, teamTwo: 0 }])} sx={{ textTransform: "none" }}>
        {addSetLabel}
      </Button>
    </Stack>
  );
}

function MobileScoreColumn({
  teamName,
  value,
  onChange,
  minusTestId,
  plusTestId,
  decreaseLabel,
  increaseLabel,
}: {
  teamName: string;
  value: string;
  onChange: (value: string) => void;
  minusTestId: string;
  plusTestId: string;
  decreaseLabel: string;
  increaseLabel: string;
}) {
  const theme = useTheme();
  const numValue = Math.max(0, parseInt(value || "0", 10) || 0);
  return (
    <Stack alignItems="center" spacing={0.5} sx={{ flex: 1, minWidth: 0 }}>
      <Typography variant="subtitle2" fontWeight={700} noWrap sx={{ maxWidth: "100%" }}>
        {teamName}
      </Typography>
      <Stack direction="row" alignItems="center" spacing={0.5}>
        <IconButton
          data-testid={minusTestId}
          aria-label={decreaseLabel}
          onClick={() => onChange(String(Math.max(0, numValue - 1)))}
          disabled={numValue <= 0}
          sx={{ width: 44, height: 44, border: `1px solid ${theme.palette.divider}` }}
        >
          <RemoveIcon />
        </IconButton>
        <Typography
          sx={{
            fontSize: "2.25rem",
            fontWeight: 800,
            fontVariantNumeric: "tabular-nums",
            lineHeight: 1,
            minWidth: "2ch",
            textAlign: "center",
          }}
        >
          {numValue}
        </Typography>
        <IconButton
          data-testid={plusTestId}
          aria-label={increaseLabel}
          color="primary"
          onClick={() => onChange(String(numValue + 1))}
          sx={{ width: 44, height: 44, backgroundColor: alpha(theme.palette.primary.main, 0.12) }}
        >
          <AddIcon />
        </IconButton>
      </Stack>
    </Stack>
  );
}

export function HistoryCardFull({
  entry,
  eventId,
  event,
  cost,
  mvp,
  onUpdate,
  onDelete,
  isAuthenticated,
  knownPlayers,
  playerRatings,
  ratingsUnavailable = false,
  isOwner,
  isAdmin,
  userName,
  eventPlayers,
  viewerId = null,
  onPaymentsConfigSaved,
  gameHref,
}: {
  entry: HistoryCardFullEntry;
  eventId: string;
  event: EventLite;
  cost: CostSummary | null;
  mvp?: MvpSummary | null;
  onUpdate: (updated: HistoryCardFullEntry) => void;
  onDelete: (id: string) => void;
  isAuthenticated: boolean;
  knownPlayers: { name: string; gamesPlayed: number; userId?: string | null }[];
  playerRatings: { name: string; rating: number; gamesPlayed: number }[];
  /** True when the ratings fetch failed: no count is known, so offer nothing. */
  ratingsUnavailable?: boolean;
  isOwner: boolean;
  isAdmin: boolean;
  userName: string | null;
  eventPlayers?: { id: string; name: string; userId?: string | null }[];
  /** The viewer's account id, so a linked row is recognised even when its ledger name differs. */
  viewerId?: string | null;
  onPaymentsConfigSaved?: () => void;
  gameHref?: string;
}) {
  const { locale, t } = useLocale();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"), { noSsr: true });
  const isPlayAdmin = isOwner || isAdmin;

  const [scoreOne, setScoreOne] = useState(entry.scoreOne !== null ? String(entry.scoreOne) : "");
  const [scoreTwo, setScoreTwo] = useState(entry.scoreTwo !== null ? String(entry.scoreTwo) : "");
  const isTennisScoring = entry.scoringType === "tennis";
  const [scoreSets, setScoreSets] = useState<SetScore[]>(entry.scoreSets ?? []);
  const [savingTeams, setSavingTeams] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const teams: TeamSnapshot[] = teamsFromEntry(entry.teams, entry.teamsSnapshot);
  const [editableTeams, setEditableTeams] = useState<TeamSnapshot[]>(teams);
  const [newPlayerInputs, setNewPlayerInputs] = useState<Record<number, string>>({});
  const [teamsDirty, setTeamsDirty] = useState(false);

  const payments: PaymentSnapshotEntry[] = paymentsFromEntry(entry.payments, entry.paymentsSnapshot);
  const [editablePayments, setEditablePayments] = useState<PaymentSnapshotEntry[]>(payments);
  const date = new Date(entry.dateTime);
  const isCancelled = entry.status === "cancelled";

  // Drag state
  const [dragPlayer, setDragPlayer] = useState<{ name: string; fromTeam: number } | null>(null);

  // Status menu
  const [statusMenuAnchor, setStatusMenuAnchor] = useState<HTMLElement | null>(null);
  // Admin actions (kebab) menu
  const [moreMenuAnchor, setMoreMenuAnchor] = useState<HTMLElement | null>(null);
  // "Who paid this game?" config — lets the manager switch the mode back on a past game
  const [paymentConfigOpen, setPaymentConfigOpen] = useState(false);

  // Mvp vote state
  const providedMvp = mvp !== undefined ? mvp : entry.mvp;
  const [votingFor, setVotingFor] = useState<string | null>(null);
  const [mvpState, setMvpState] = useState<MvpSummary | null>(providedMvp ?? null);

  // The list response ships entry.mvp so cards don't each hit the network.
  // Only fall back to the per-game endpoint when no summary was provided.
  useEffect(() => {
    if (providedMvp !== undefined) { setMvpState(providedMvp ?? null); return; }
    let cancelled = false;
    (async () => {
      try {
        const body = (await apiRequest("GET /api/events/{id}/history/{historyId}/mvp", {
          params: { id: eventId, historyId: entry.id },
        }).catch(() => null)) as MvpSummary | null;
        if (body && !cancelled) setMvpState(body);
      } catch { /* ignore */ }
    })();
    return () => { cancelled = true; };
  }, [eventId, entry.id, providedMvp]);

  // Permissions come from the server, which answers with the same seam the
  // PATCH uses: a linked Player/EventPlayer row counts even when its ledger name
  // differs from the account name ("Ana B" vs "anab99"). The client no longer
  // re-derives participation from display names, so it cannot dead-end a player
  // the server would accept.
  const isParticipantInGame = isPlayAdmin || !!entry.viewerCanEdit;
  // Edits are governed only by role: owner/admin or a participant of this game.
  // There is no edit window — past results stay editable for the people who
  // played them (issue #691).
  const canEditScore = isAuthenticated && isParticipantInGame;
  const canEditTeams = isAuthenticated && isParticipantInGame;
  const canEditPayments = isAuthenticated && isParticipantInGame;

  const [togglingFriendly, setTogglingFriendly] = useState(false);
  const [approvingElo, setApprovingElo] = useState(false);
  // Re-ranking moved out of the player row into one card-level sheet (#2351):
  // a per-row 44px control cost a grid track and squeezed the name on a phone.
  const [manageRatingsOpen, setManageRatingsOpen] = useState(false);
  // Rating re-evaluation for one player (mirrors the roster's PlayerOptions flow).
  // The game count is captured when the control is opened, from the same
  // authoritative list that decided it may render — the dialog's copy must never
  // fall back to "0 games" for a player whose row is missing.
  const [rerankTarget, setRerankTarget] = useState<{ name: string; gamesPlayed: number } | null>(null);
  const [rerankFor, setRerankFor] = useState<string | null>(null);
  const [rerankNotice, setRerankNotice] = useState<string | null>(null);
  // Shown inside the confirm, where the action happened: a failure keeps the
  // dialog open and reports the server's own reason. A 400 here is not only the
  // "too many games" refusal — a player who left the group keeps a rating row
  // and their snapshot rows, and the server answers "not in this game".
  const [rerankError, setRerankError] = useState<string | null>(null);
  const requestRerank = async (target: { name: string; gamesPlayed: number }) => {
    setRerankError(null);
    setError(null);
    try {
      await apiRequest("POST /api/events/{id}/know-player/reset", {
        params: { id: eventId },
        body: { candidateName: target.name },
      });
      setRerankTarget(null);
      setRerankFor(target.name);
    } catch (requestError) {
      setRerankError(apiErrorMessage(requestError, t("somethingWentWrong")));
    }
  };
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const patch = useCallback(async (data: HistoryPatch) => {
    try {
      const updated = (await apiRequest("PATCH /api/events/{id}/history/{historyId}", {
        params: { id: eventId, historyId: entry.id },
        body: data,
      })) as HistoryCardFullEntry;
      onUpdate(updated);
      return updated;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      setError(error.message);
      return null;
    }
  }, [eventId, entry.id, onUpdate]);

  // ── Auto-save score ────────────────────────────────────────────────────────
  const scoreSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedScore = useRef<{ one: number | null; two: number | null }>({
    one: entry.scoreOne,
    two: entry.scoreTwo,
  });

  useEffect(() => {
    const s1 = scoreOne === "" ? null : parseInt(scoreOne, 10);
    const s2 = scoreTwo === "" ? null : parseInt(scoreTwo, 10);
    const s1Norm = s1 !== null && isNaN(s1) ? null : s1;
    const s2Norm = s2 !== null && isNaN(s2) ? null : s2;
    if (s1Norm === lastSavedScore.current.one && s2Norm === lastSavedScore.current.two) return;
    if (!canEditScore) return;

    if (scoreSaveTimer.current) clearTimeout(scoreSaveTimer.current);
    scoreSaveTimer.current = setTimeout(async () => {
      const result = await patch({ scoreOne: s1Norm, scoreTwo: s2Norm });
      if (result) {
        lastSavedScore.current = { one: s1Norm, two: s2Norm };
      }
    }, SCORE_AUTOSAVE_DEBOUNCE_MS);

    return () => {
      if (scoreSaveTimer.current) clearTimeout(scoreSaveTimer.current);
    };
  }, [scoreOne, scoreTwo, canEditScore, patch]);

  const scoreSetsSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedScoreSets = useRef(JSON.stringify(entry.scoreSets ?? []));

  // Keep local editors aligned with server responses, including explicit nulls
  // when a scalar update replaces structured scoring.
  useEffect(() => {
    setScoreOne(entry.scoreOne !== null ? String(entry.scoreOne) : "");
    setScoreTwo(entry.scoreTwo !== null ? String(entry.scoreTwo) : "");
    setScoreSets(entry.scoreSets ?? []);
    lastSavedScore.current = { one: entry.scoreOne, two: entry.scoreTwo };
    lastSavedScoreSets.current = JSON.stringify(entry.scoreSets ?? []);
  }, [entry.id, entry.scoreOne, entry.scoreTwo, entry.scoreSets]);

  useEffect(() => {
    if (!isTennisScoring || !canEditScore) return;
    const serialized = JSON.stringify(scoreSets);
    if (serialized === lastSavedScoreSets.current) return;
    if (scoreSetsSaveTimer.current) clearTimeout(scoreSetsSaveTimer.current);
    scoreSetsSaveTimer.current = setTimeout(async () => {
      const result = await patch({ scoreSets });
      if (result) lastSavedScoreSets.current = serialized;
    }, SCORE_AUTOSAVE_DEBOUNCE_MS);
    return () => {
      if (scoreSetsSaveTimer.current) clearTimeout(scoreSetsSaveTimer.current);
    };
  }, [scoreSets, isTennisScoring, canEditScore, patch]);

  // ── Status change ──────────────────────────────────────────────────────────
  const handleStatusChange = async (newStatus: "played" | "cancelled" | "upcoming") => {
    setStatusMenuAnchor(null);
    await patch({ status: newStatus });
  };

  // ── Friendly / approve-elo / delete ────────────────────────────────────────
  const handleToggleFriendly = async () => {
    setTogglingFriendly(true);
    setError(null);
    try {
      onUpdate((await apiRequest("PATCH /api/events/{id}/history/{historyId}", {
        params: { id: eventId, historyId: entry.id },
        body: { isFriendly: !entry.isFriendly },
      })) as HistoryCardFullEntry);
    } catch (error) {
      if (error instanceof ApiError) setError(error.message);
      else throw error;
    } finally {
      setTogglingFriendly(false);
    }
  };

  const handleApproveElo = async () => {
    setApprovingElo(true);
    setError(null);
    try {
      onUpdate((await apiRequest("POST /api/events/{id}/history/{historyId}/approve-elo", {
        params: { id: eventId, historyId: entry.id },
      })) as HistoryCardFullEntry);
    } catch (error) {
      if (error instanceof ApiError) setError(error.message);
      else throw error;
    } finally {
      setApprovingElo(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await apiRequest("DELETE /api/events/{id}/history/{historyId}", {
        params: { id: eventId, historyId: entry.id },
      });
      onDelete(entry.id);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      setError(error.message);
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  // ── ELO preview ────────────────────────────────────────────────────────────
  const liveEloUpdates: SkillUpdate[] = useMemo(() => {
    if (isCancelled || editableTeams.length !== 2 || (isTennisScoring && !hasCompletedMatch(scoreSets))) return [];
    const matchScore = matchScoreFromSets(scoreSets);
    const s1 = isTennisScoring ? matchScore.teamOne : scoreOne === "" ? null : parseInt(scoreOne, 10);
    const s2 = isTennisScoring ? matchScore.teamTwo : scoreTwo === "" ? null : parseInt(scoreTwo, 10);
    if (s1 === null || s2 === null || isNaN(s1) || isNaN(s2)) return [];
    return computeSkillUpdates(playerRatings, editableTeams, s1, s2);
  }, [editableTeams, scoreOne, scoreTwo, scoreSets, isTennisScoring, playerRatings, isCancelled]);

  const duplicateNames = useMemo(() => {
    if (editableTeams.length < 2) return [];
    const seen = new Map<string, number>();
    const dupes: string[] = [];
    for (const team of editableTeams) {
      for (const p of team.players) {
        const lower = p.name.toLowerCase();
        if (seen.has(lower)) dupes.push(p.name);
        else seen.set(lower, 1);
      }
    }
    return [...new Set(dupes)];
  }, [editableTeams]);

  // ── Teams edit ─────────────────────────────────────────────────────────────
  const removePlayerFromTeam = (teamIdx: number, playerName: string) => {
    setEditableTeams((prev) => prev.map((t, i) => {
      if (i !== teamIdx) return t;
      const filtered = t.players.filter((p) => p.name !== playerName);
      return { ...t, players: filtered.map((p, j) => ({ ...p, order: j })) };
    }));
    setTeamsDirty(true);
  };

  const addPlayerToTeam = (teamIdx: number, playerName?: string) => {
    const name = (playerName ?? newPlayerInputs[teamIdx] ?? "").trim();
    if (!name) return;
    setEditableTeams((prev) => prev.map((t, i) => {
      if (i !== teamIdx) return t;
      if (t.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) return t;
      return { ...t, players: [...t.players, { name, order: t.players.length }] };
    }));
    if (!playerName) setNewPlayerInputs((prev) => ({ ...prev, [teamIdx]: "" }));
    setTeamsDirty(true);
  };

  const swapPlayerTeam = (fromTeamIdx: number, playerName: string) => {
    setEditableTeams((prev) => {
      if (prev.length !== 2) return prev;
      const toTeamIdx = fromTeamIdx === 0 ? 1 : 0;
      const player = prev[fromTeamIdx]?.players.find((p) => p.name === playerName);
      if (!player) return prev;
      return prev.map((team, i) => {
        if (i === fromTeamIdx) {
          const filtered = team.players.filter((p) => p.name !== playerName);
          return { ...team, players: filtered.map((p, j) => ({ ...p, order: j })) };
        }
        if (i === toTeamIdx) {
          return { ...team, players: [...team.players, { name: player.name, order: team.players.length }] };
        }
        return team;
      });
    });
    setTeamsDirty(true);
  };

  const handleSaveTeams = async () => {
    if (duplicateNames.length > 0) {
      setError(t("duplicatePlayerWarning", { names: duplicateNames.join(", ") }));
      return;
    }
    setSavingTeams(true);
    await patch({ teamsSnapshot: editableTeams });
    setSavingTeams(false);
    setTeamsDirty(false);
  };

  const handleDragStart = (playerName: string, fromTeam: number) => setDragPlayer({ name: playerName, fromTeam });
  const handleDragOver = (e: React.DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; };
  const handleDrop = (targetTeam: number) => {
    if (!dragPlayer || dragPlayer.fromTeam === targetTeam) { setDragPlayer(null); return; }
    setEditableTeams((prev) => prev.map((t, i) => {
      if (i === dragPlayer.fromTeam) {
        const filtered = t.players.filter((p) => p.name !== dragPlayer.name);
        return { ...t, players: filtered.map((p, j) => ({ ...p, order: j })) };
      }
      if (i === targetTeam) {
        return { ...t, players: [...t.players, { name: dragPlayer.name, order: t.players.length }] };
      }
      return t;
    }));
    setTeamsDirty(true);
    setDragPlayer(null);
  };

  // ── Payments edit (auto-save on click, no manual save) ─────────────────────
  const paymentSaveInFlight = useRef<Set<string>>(new Set());
  const cyclePaymentStatus = async (playerName: string) => {
    // Game-backed entries settle through the durable per-game model; legacy
    // (historical) entries keep the snapshot cycle. The payer's row auto-settles
    // and is never editable.
    const config = entry.paymentConfig;
    if (config && config.mode === "tracked" && config.gameId) {
      const row = config.rows.find((r) => r.name.toLowerCase() === playerName.toLowerCase());
      if (!row || row.isPayer) return;
      if (paymentSaveInFlight.current.has(playerName)) return;
      paymentSaveInFlight.current.add(playerName);
      try {
        await apiRequest(
          row.status === "paid"
            ? "DELETE /api/events/{id}/payments/settlement"
            : "PUT /api/events/{id}/payments/settlement",
          {
            params: { id: eventId },
            body: { gameId: config.gameId, eventPlayerId: row.eventPlayerId },
          },
        );
        await onPaymentsConfigSaved?.();
      } catch {
        setError(t("somethingWentWrong"));
      } finally {
        paymentSaveInFlight.current.delete(playerName);
      }
      return;
    }

    const list = canEditPayments ? editablePayments : payments;
    const idx = list.findIndex((p) => p.playerName.toLowerCase() === playerName.toLowerCase());
    if (idx < 0) return;
    // Prevent double-fire on the same chip while a PATCH is in flight
    if (paymentSaveInFlight.current.has(playerName)) return;

    let nextSnapshot: PaymentSnapshotEntry[] = [];
    setEditablePayments((prev) => {
      nextSnapshot = prev.map((p, i) => {
        if (i !== idx) return p;
        // "sent" and any legacy value toggle to paid, like "pending" does.
        const next = p.status === "paid" ? "pending" : "paid";
        return { ...p, status: next };
      });
      return nextSnapshot;
    });

    paymentSaveInFlight.current.add(playerName);
    await patch({ paymentsSnapshot: nextSnapshot });
    paymentSaveInFlight.current.delete(playerName);
  };

  // ── MVP vote ───────────────────────────────────────────────────────────────
  const handleVote = async (targetParticipant: { id: string; name: string }, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!isAuthenticated || !mvpState?.isVotingOpen || votingFor) return;
    setVotingFor(targetParticipant.id);
    try {
      await apiRequest("POST /api/events/{id}/history/{historyId}/mvp-vote", {
        params: { id: eventId, historyId: entry.id },
        body: { votedForPlayerId: targetParticipant.id, votedForName: targetParticipant.name },
      });
      // Refresh mvp state
      const mvp = (await apiRequest("GET /api/events/{id}/history/{historyId}/mvp", {
        params: { id: eventId, historyId: entry.id },
      }).catch(() => null)) as MvpSummary | null;
      if (mvp) setMvpState(mvp);
    } catch (error) {
      if (error instanceof ApiError) setError(error.message);
    }
    setVotingFor(null);
  };

  // ── Cost display ───────────────────────────────────────────────────────────
  const costTotal = cost?.totalAmount ?? null;
  const costCurrency = cost?.currency ?? "EUR";
  const costPerPlayer = (() => {
    if (!cost || !cost.payments.length) return null;
    const sum = cost.payments.reduce((acc, p) => acc + p.amount, 0);
    return sum / cost.payments.length;
  })();
  const formatAmount = (n: number) => formatMoney(toCents(n), costCurrency);

  // Build per-player row data
  type PlayerRow = {
    name: string;
    teamIdx: number;
    elo: number | null;
    paid: string | null;
    amount: number | null;
    participant: { id: string; name: string; voteCount: number } | null;
    isMvp: boolean;
  };
  const playerRowsByTeam = useMemo(() => {
    const mvpIdSet = new Set((mvpState?.mvp ?? []).map((m) => m.playerId));
    const participantsByName = new Map(
      (mvpState?.participants ?? []).map((p) => [p.name.toLowerCase(), p]),
    );
    // Game-backed entries render the durable settlement rows; legacy/historical
    // entries fall back to the snapshot list.
    const paymentsByName = new Map<string, { status: string; amount: number }>();
    if (entry.paymentConfig?.mode === "tracked") {
      for (const r of entry.paymentConfig.rows) {
        paymentsByName.set(r.name.toLowerCase(), { status: r.status, amount: r.amount });
      }
    } else {
      for (const p of (canEditPayments ? editablePayments : payments)) {
        paymentsByName.set(p.playerName.toLowerCase(), { status: p.status, amount: p.amount });
      }
    }
    const eloByName = new Map<string, number>();
    // Saved ELO is the source of truth for past games. Only fall back to live
    // preview when the user is mid-edit and saved data isn't present.
    for (const e of entry.eloUpdates ?? []) eloByName.set(e.name, e.delta);
    if (eloByName.size === 0) {
      for (const e of liveEloUpdates) eloByName.set(e.name, e.delta);
    }
    return (canEditTeams ? editableTeams : teams).map((team, teamIdx) => ({
      teamName: team.team,
      rows: team.players.map<PlayerRow>((p) => {
        const participant = participantsByName.get(p.name.toLowerCase()) ?? null;
        const payment = paymentsByName.get(p.name.toLowerCase()) ?? null;
        return {
          name: p.name,
          teamIdx,
          elo: eloByName.get(p.name) ?? null,
          paid: payment?.status ?? null,
          amount: payment?.amount ?? null,
          participant,
          isMvp: participant ? mvpIdSet.has(participant.id) : false,
        };
      }),
    }));
  }, [
    canEditTeams, canEditPayments,
    editableTeams, teams,
    editablePayments, payments,
    liveEloUpdates, entry.eloUpdates,
    entry.paymentConfig,
    mvpState,
  ]);

  // The one answer to "who may be re-ranked from this card?" — the exact gate
  // the removed per-row control used, now shared by the sheet's trigger and list.
  // No control at all when ratings are off, in flight, or failed to load: an
  // unknown game count must never read as "0 games" and promise a reset.
  const rerankEligiblePlayers = useMemo(() => {
    if (!isPlayAdmin || !event.eloEnabled || ratingsUnavailable) return [];
    const rows = playerRowsByTeam.flatMap((team) => team.rows);
    return rows.flatMap((row) => {
      const rating = playerRatings.find((p) => p.name === row.name);
      if ((rating?.gamesPlayed ?? 0) > RE_RERANK_MAX_GAMES) return [];
      // A LINKED row is claimed by account id; an UNLINKED row (organizer-added
      // or imported) falls back to the name, as in the roster's findSelfRosterRow.
      const rowKey = normalizeForMatch(row.name);
      const linkedUserId = eventPlayers?.find((p) => normalizeForMatch(p.name) === rowKey)?.userId ?? null;
      const isSelfRow = linkedUserId
        ? linkedUserId === viewerId
        : rowKey === normalizeForMatch(userName ?? "");
      if (isSelfRow) return [];
      return [{ name: row.name, gamesPlayed: rating?.gamesPlayed ?? 0 }];
    });
  }, [
    isPlayAdmin, event.eloEnabled, ratingsUnavailable,
    playerRowsByTeam, playerRatings, eventPlayers, viewerId, userName,
  ]);

  return (
    <Paper elevation={0}
      data-testid="history-card"
      sx={{
        borderRadius: 4,
        overflow: "hidden",
        opacity: isCancelled ? 0.7 : 1,
        border: `1px solid ${alpha(theme.palette.divider, 0.12)}`,
        transition: "box-shadow 0.2s",
        "&:hover": { boxShadow: theme.shadows[4] },
      }}>
      {/* ── Hero + Score zone (continuous, no divider) ── */}
      <Box sx={{
        background: `linear-gradient(135deg, ${alpha(
          isCancelled ? theme.palette.error.main : theme.palette.success.main, 0.08,
        )}, ${alpha(theme.palette.background.paper, 0)})`,
        pt: 2.5, pb: isCancelled ? 2.5 : 0, px: 3,
      }}>
        {/* Top context: event title + admin */}
        <Stack direction="row" alignItems="center" gap={1.5}>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 0, flex: 1, overflow: "hidden" }}>
            <SportsIcon fontSize="small" sx={{ color: "text.secondary", flexShrink: 0 }} />
            <Typography variant="subtitle1" fontWeight={700} sx={{ lineHeight: 1.2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {event.title}
            </Typography>
          </Stack>

          <Stack direction="row" spacing={0.25} alignItems="center">
            {gameHref && (
              <Tooltip title={t("openGame")}>
                <IconButton
                  size="small"
                  component="a"
                  href={gameHref}
                  data-testid="open-game-link"
                  aria-label={t("openGame")}
                >
                  <OpenInNewIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
            {isPlayAdmin && (
              <>
                <Tooltip title={entry.isFriendly ? t("markCompetitive") : t("markFriendly")}>
                  <span>
                    <IconButton
                      data-testid="friendly-toggle"
                      size="small"
                      color={entry.isFriendly ? "success" : "default"}
                      onClick={handleToggleFriendly}
                      disabled={togglingFriendly}
                    >
                      <SentimentSatisfiedAltIcon fontSize="small" />
                    </IconButton>
                  </span>
                </Tooltip>
                <Tooltip title={t("moreActions")}>
                  <IconButton
                    data-testid="more-actions"
                    size="small"
                    onClick={(e) => setMoreMenuAnchor(e.currentTarget)}
                  >
                    <MoreVertIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
                <Menu
                  anchorEl={moreMenuAnchor}
                  open={!!moreMenuAnchor}
                  onClose={() => setMoreMenuAnchor(null)}
                >
                  <MenuItem
                    data-testid="delete-action"
                    onClick={() => { setMoreMenuAnchor(null); setConfirmDelete(true); }}
                    disabled={deleting}
                    sx={{ color: "error.main" }}
                  >
                    <ListItemIcon>
                      <DeleteIcon fontSize="small" color="error" />
                    </ListItemIcon>
                    <ListItemText>{t("deleteGame")}</ListItemText>
                  </MenuItem>
                </Menu>
              </>
            )}
          </Stack>
        </Stack>

        {/* Date row */}
        <Stack direction="row" spacing={0.5} alignItems="center" sx={{ mt: 0.5 }}>
          <EventIcon fontSize="small" sx={{ color: "text.disabled" }} />
          <Typography variant="body2" color="text.secondary">
            {formatDateInTz(date, locale, event.timezone, {
              weekday: "short", day: "numeric", month: "short", year: "numeric",
            })}
            {" · "}
            {formatDateInTz(date, locale, event.timezone, { hour: "2-digit", minute: "2-digit" })}
          </Typography>
        </Stack>

        {/* Meta row: location + cost + share + source. Stacked and left-aligned
            on mobile so each piece of game info gets its own line. */}
        <Stack
          direction={{ xs: "column", sm: "row" }}
          flexWrap="wrap"
          sx={{ mt: 0.5, alignItems: { xs: "flex-start", sm: "center" }, gap: { xs: 0.5, sm: 2 }, rowGap: 0.5 }}
        >
          {entry.source === "historical" && (
            <Tooltip title={t("historicalGame")}>
              <Chip icon={<HistoryIcon color="primary" />} label={t("historicalGame")}
                color="warning" size="small" variant="outlined" sx={{ fontWeight: 600, height: 22 }} />
            </Tooltip>
          )}
          {event.location ? (
            <Tooltip title={t("getDirections")}>
              <a href={mapsUrl(event.location, event.latitude, event.longitude)}
                target="_blank" rel="noopener noreferrer"
                style={{ color: "inherit", textDecoration: "none", display: "inline-flex", alignItems: "center", gap: 4, minWidth: 0, maxWidth: "100%" }}>
                <LocationOnIcon fontSize="small" sx={{ color: "primary.main", flexShrink: 0 }} />
                <Typography variant="body2" color="text.secondary" noWrap sx={{ textDecoration: "underline", textDecorationStyle: "dotted" }}>
                  {event.location}
                </Typography>
              </a>
            </Tooltip>
          ) : isPlayAdmin ? (
            <Button size="small" variant="text" startIcon={<LocationOnIcon />}
              href={`/events/${eventId}`}
              sx={{ textTransform: "none", minWidth: 0, p: 0.5, color: "text.secondary" }}>
              {t("addLocationInline")}
            </Button>
          ) : (
            <Typography variant="body2" color="text.disabled">{t("noLocationSet")}</Typography>
          )}

          {cost && costTotal !== null ? (
            <Tooltip title={t("totalCost")}>
              <Stack direction="row" spacing={0.5} alignItems="center">
                <AttachMoneyIcon fontSize="small" sx={{ color: "success.main" }} />
                <Typography variant="body2" color="text.secondary">
                  {formatMoney(toCents(costTotal), costCurrency)}
                  {costPerPlayer !== null && costPerPlayer > 0 && (
                    <> · <strong>{formatMoney(toCents(costPerPlayer), costCurrency)}</strong>/player</>
                  )}
                </Typography>
              </Stack>
            </Tooltip>
          ) : isPlayAdmin ? (
            <Button size="small" variant="text" startIcon={<AttachMoneyIcon />}
              href={`/events/${eventId}`}
              sx={{ textTransform: "none", minWidth: 0, p: 0.5, color: "text.secondary" }}>
              {t("addCostInline")}
            </Button>
          ) : null}

          {isPlayAdmin && entry.paymentConfig?.hasCost && (
            <Button size="small" variant="text" startIcon={<PaymentsIcon />}
              onClick={() => setPaymentConfigOpen(true)}
              sx={{ textTransform: "none", minWidth: 0, p: 0.5, color: "text.secondary" }}>
              {/* Name the settled answer instead of re-asking a settled question. */}
              {entry.paymentConfig.mode === "untracked"
                ? t("paymentsModeUntracked")
                : entry.paymentConfig.payerName
                  ? t("paymentsPaidBy", { name: entry.paymentConfig.payerName })
                  : t("paymentsConfigTitle")}
            </Button>
          )}
        </Stack>

        {/* Score band — same hero zone, no divider */}
        {!isCancelled ? (
          <Box sx={{ pt: 2.5, pb: 1 }}>
            {isTennisScoring && (
              <TennisScoreBand
                teamOneName={entry.teamOneName}
                teamTwoName={entry.teamTwoName}
                scoreSets={scoreSets}
                fallbackScoreOne={entry.scoreOne}
                fallbackScoreTwo={entry.scoreTwo}
                canEdit={canEditScore}
                onChange={setScoreSets}
                onFallbackChange={(one, two) => { setScoreOne(one); setScoreTwo(two); }}
                fallbackScoreOneText={scoreOne}
                fallbackScoreTwoText={scoreTwo}
                setLabel={t("scoreSetLabel")}
                addSetLabel={t("addScoreSet")}
                tiebreakLabel={t("tiebreakLabel")}
              />
            )}
            {!isTennisScoring && (isMobile && canEditScore ? (
              <Stack
                data-testid="mobile-score-editor"
                direction="row"
                alignItems="center"
                justifyContent="center"
                spacing={1}
                sx={{ width: "100%" }}
              >
                <MobileScoreColumn
                  teamName={entry.teamOneName}
                  value={scoreOne}
                  onChange={setScoreOne}
                  minusTestId="score-minus"
                  plusTestId="score-plus"
                  decreaseLabel={t("decreaseScore", { team: entry.teamOneName })}
                  increaseLabel={t("increaseScore", { team: entry.teamOneName })}
                />
                <Typography variant="h6" color="text.disabled" fontWeight={300}>–</Typography>
                <MobileScoreColumn
                  teamName={entry.teamTwoName}
                  value={scoreTwo}
                  onChange={setScoreTwo}
                  minusTestId="score-minus-two"
                  plusTestId="score-plus-two"
                  decreaseLabel={t("decreaseScore", { team: entry.teamTwoName })}
                  increaseLabel={t("increaseScore", { team: entry.teamTwoName })}
                />
              </Stack>
            ) : (
            <Box sx={{
              display: "grid",
              gridTemplateColumns: "1fr auto 1fr",
              alignItems: "center",
              gap: { xs: 1.5, sm: 3 },
            }}>
              {/* Team 1 */}
              <Stack alignItems={{ xs: "center", sm: "flex-end" }} spacing={0} sx={{ minWidth: 0 }}>
                <Typography
                  variant="h6"
                  fontWeight={700}
                  sx={{ lineHeight: 1.1, fontSize: { xs: "1rem", sm: "1.15rem" }, textAlign: { xs: "center", sm: "right" } }}
                >
                  {entry.teamOneName}
                </Typography>
                {canEditScore && (
                  <Typography variant="caption" color="text.disabled" sx={{ textAlign: { xs: "center", sm: "right" } }}>
                    {scoreOne !== "" ? scoreOne : "0"}
                  </Typography>
                )}
              </Stack>

              {/* Score */}
              {canEditScore ? (
                <Box
                  sx={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 0.5,
                    borderRadius: 999,
                    border: `1px solid ${theme.palette.divider}`,
                    bgcolor: theme.palette.action.hover,
                    px: 0.5, py: 0.25,
                  }}
                >
                  <IconButton data-testid="score-minus" size="small" onClick={() => setScoreOne(String(Math.max(0, (parseInt(scoreOne, 10) || 0) - 1)))} sx={{ p: 0.5 }}>
                    <RemoveIcon fontSize="small" />
                  </IconButton>
                  <Typography sx={{ fontSize: { xs: "1.75rem", sm: "2rem" }, fontWeight: 800, fontVariantNumeric: "tabular-nums", lineHeight: 1, minWidth: "2ch", textAlign: "center", px: 1 }}>
                    {(scoreOne || "0").padStart(2, "0")}
                  </Typography>
                  <IconButton data-testid="score-plus" size="small" color="primary" onClick={() => setScoreOne(String((parseInt(scoreOne, 10) || 0) + 1))} sx={{ p: 0.5 }}>
                    <AddIcon fontSize="small" />
                  </IconButton>
                  <Typography variant="h4" color="text.disabled" fontWeight={300} sx={{ mx: -1 }}>-</Typography>
                  <IconButton size="small" onClick={() => setScoreTwo(String(Math.max(0, (parseInt(scoreTwo, 10) || 0) - 1)))} sx={{ p: 0.5 }}>
                    <RemoveIcon fontSize="small" />
                  </IconButton>
                  <Typography sx={{ fontSize: { xs: "1.75rem", sm: "2rem" }, fontWeight: 800, fontVariantNumeric: "tabular-nums", lineHeight: 1, minWidth: "2ch", textAlign: "center", px: 1 }}>
                    {(scoreTwo || "0").padStart(2, "0")}
                  </Typography>
                  <IconButton size="small" color="primary" onClick={() => setScoreTwo(String((parseInt(scoreTwo, 10) || 0) + 1))} sx={{ p: 0.5 }}>
                    <AddIcon fontSize="small" />
                  </IconButton>
                </Box>
              ) : (
                <Typography
                  variant="h2"
                  fontWeight={800}
                  sx={{
                    fontSize: { xs: "2.75rem", sm: "3.5rem" },
                    fontVariantNumeric: "tabular-nums",
                    lineHeight: 1,
                    color: "text.primary",
                    whiteSpace: "nowrap",
                  }}
                >
                  {entry.scoreOne ?? 0}-{entry.scoreTwo ?? 0}
                </Typography>
              )}

              {/* Team 2 */}
              <Stack alignItems={{ xs: "center", sm: "flex-start" }} spacing={0} sx={{ minWidth: 0 }}>
                <Typography
                  variant="h6"
                  fontWeight={700}
                  sx={{ lineHeight: 1.1, fontSize: { xs: "1rem", sm: "1.15rem" }, textAlign: { xs: "center", sm: "left" } }}
                >
                  {entry.teamTwoName}
                </Typography>
                {canEditScore && (
                  <Typography variant="caption" color="text.disabled" sx={{ textAlign: { xs: "center", sm: "left" } }}>
                    {scoreTwo !== "" ? scoreTwo : "0"}
                  </Typography>
                )}
              </Stack>
            </Box>
            ))}
          </Box>
        ) : null}

        {/* Status row — always shown (Played / Cancelled / Upcoming) */}
        <Box sx={{ display: "flex", justifyContent: "center", pb: 2 }}>
          <Typography
            data-testid="status-chip"
            variant="caption"
            component="span"
            onClick={canEditScore ? (e) => setStatusMenuAnchor(e.currentTarget) : undefined}
            sx={{
              color: isCancelled ? "error.main" : "success.main",
              fontWeight: 600,
              textTransform: "uppercase",
              letterSpacing: 0.5,
              cursor: canEditScore ? "pointer" : "default",
              userSelect: "none",
            }}
          >
            {isCancelled ? t("statusCancelled") : t("statusPlayed")}
          </Typography>
        </Box>
        <Menu
          anchorEl={statusMenuAnchor}
          open={!!statusMenuAnchor}
          onClose={() => setStatusMenuAnchor(null)}
        >
          {(["played", "cancelled", "upcoming"] as const).map((s) => (
            <MenuItem key={s} data-testid={`status-option-${s}`} onClick={() => handleStatusChange(s)}
              selected={entry.status === s}>
              <ListItemIcon>
                {s === "played" && <CheckCircleIcon fontSize="small" color="success" />}
                {s === "cancelled" && <CancelIcon fontSize="small" color="error" />}
                {s === "upcoming" && <SportsIcon fontSize="small" color="action" />}
              </ListItemIcon>
              <ListItemText>{s === "played" ? t("statusPlayed") : s === "cancelled" ? t("statusCancelled") : t("statusUpcoming")}</ListItemText>
            </MenuItem>
          ))}
        </Menu>
      </Box>

      {/* Delete confirmation dialog */}
      <Dialog open={confirmDelete} onClose={() => setConfirmDelete(false)} maxWidth="xs" fullWidth>
        <DialogTitle>{t("deleteGame")}</DialogTitle>
        <DialogContent>
          <Typography>{t("deleteHistoryConfirm")}</Typography>
          {entry.eloProcessed && (
            <Alert severity="warning" sx={{ mt: 2, borderRadius: 2 }}>
              {t("deleteHistoryEloWarning")}
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmDelete(false)} disabled={deleting}>{t("cancel")}</Button>
          <Button color="error" variant="contained" onClick={handleDelete} disabled={deleting}>
            {deleting ? t("deleting") : t("deleteGame")}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Rating re-evaluation confirm — same copy/gate as the roster flow. */}
      <Dialog open={rerankTarget !== null} onClose={() => setRerankTarget(null)} maxWidth="xs" fullWidth>
        <DialogTitle>
          {(rerankTarget?.gamesPlayed ?? 0) > 0 ? t("knowPlayerRerankSeed") : t("knowPlayerResetSeed")}
        </DialogTitle>
        <DialogContent>
          {(rerankTarget?.gamesPlayed ?? 0) > 0
            ? t("knowPlayerRerankConfirm", { name: rerankTarget?.name ?? "" })
            : t("knowPlayerResetConfirm", { name: rerankTarget?.name ?? "" })}
          {rerankError && (
            <Alert severity="error" sx={{ mt: 1.5, borderRadius: 2 }}>{rerankError}</Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRerankTarget(null)}>{t("cancel")}</Button>
          <Button
            color="error" variant="contained"
            onClick={() => { if (rerankTarget) void requestRerank(rerankTarget); }}
          >
            {(rerankTarget?.gamesPlayed ?? 0) > 0 ? t("knowPlayerRerankSeed") : t("knowPlayerResetSeed")}
          </Button>
        </DialogActions>
      </Dialog>

      {/* One card-level entry point for re-ranking. Keeping it here instead of in
          every player row leaves the name readable at phone width (#2351). */}
      <Dialog
        open={manageRatingsOpen}
        onClose={() => setManageRatingsOpen(false)}
        maxWidth="xs"
        fullWidth
        data-testid="manage-ratings-dialog"
      >
        <DialogTitle>{t("manageRatings")}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={1}>
            {rerankEligiblePlayers.map((player) => (
              <Button
                key={player.name}
                fullWidth
                variant="outlined"
                aria-label={t("knowPlayerRerankAction", { name: player.name })}
                data-testid={`rerank-player-${player.name}`}
                onClick={() => {
                  setManageRatingsOpen(false);
                  setRerankError(null);
                  setRerankTarget({ name: player.name, gamesPlayed: player.gamesPlayed });
                }}
                sx={{ justifyContent: "flex-start", minHeight: 44, textTransform: "none" }}
              >
                {t("knowPlayerRerankAction", { name: player.name })}
              </Button>
            ))}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setManageRatingsOpen(false)}>{t("done")}</Button>
        </DialogActions>
      </Dialog>

      {/* Organizer-requested re-rank: the deck for this player, co-players vote too. */}
      <Dialog open={rerankFor !== null} onClose={() => setRerankFor(null)} maxWidth="xs" fullWidth>
        <DialogTitle>{t("knowPlayerRankButton")}</DialogTitle>
        <DialogContent>
          {rerankFor && (
            <KnowPlayerCard
              eventId={eventId}
              preferredCandidateName={rerankFor}
              onUnavailable={() => {
                // The reset already ran; when no comparison can be asked for
                // (not on the upcoming roster, or the viewer is the candidate)
                // say it landed instead of closing a destructive step silently.
                const name = rerankFor;
                setRerankFor(null);
                setRerankNotice(t("knowPlayerRerankRequested", { name }));
              }}
            />
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRerankFor(null)}>{t("done")}</Button>
        </DialogActions>
      </Dialog>

      <Snackbar
        open={!!rerankNotice}
        autoHideDuration={6000}
        onClose={() => setRerankNotice(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      >
        <Alert severity="success" variant="filled" onClose={() => setRerankNotice(null)}>
          {rerankNotice}
        </Alert>
      </Snackbar>

      {/* "Who paid this game?" config — switch the mode back on a past game */}
      <PaymentConfigDialog
        open={paymentConfigOpen && !!entry.paymentConfig}
        eventId={eventId}
        game={entry.paymentConfig ?? null}
        onClose={() => setPaymentConfigOpen(false)}
        onSaved={async () => {
          setPaymentConfigOpen(false);
          onPaymentsConfigSaved?.();
        }}
      />

      <Stack spacing={0}>
        {error && (
          <Box sx={{ px: 3, pt: 2 }}>
            <Alert severity="error" onClose={() => setError(null)} sx={{ borderRadius: 2 }}>{error}</Alert>
          </Box>
        )}

        {/* ── ELO Approval for Historical Games ── */}
        {entry.source === "historical" && !isCancelled && (
          <Box sx={{ px: 3, py: 2.5 }}>
            <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1.5 }}>
              <EmojiEventsIcon fontSize="small" sx={{ color: entry.eloProcessed ? "success.main" : "warning.main" }} />
              <Typography variant="subtitle2" fontWeight={700} textTransform="uppercase" letterSpacing={0.5} color="text.secondary">
                {entry.eloProcessed ? t("eloApproved") : t("eloPending")}
              </Typography>
              {!entry.eloProcessed && isPlayAdmin && (
                <Button size="small" variant="contained" disableElevation startIcon={<EmojiEventsIcon />}
                  onClick={handleApproveElo} disabled={approvingElo} sx={{ ml: "auto", borderRadius: 2, textTransform: "none", fontWeight: 600 }}>
                  {approvingElo ? t("approvingElo") : t("approveElo")}
                </Button>
              )}
            </Stack>
            <Alert severity={entry.eloProcessed ? "success" : "warning"} sx={{ borderRadius: 2 }}>
              {entry.eloProcessed ? t("eloApprovedSuccess") : t("eloPending")}
            </Alert>
          </Box>
        )}

        {/* ── Players stream (teams + payments + mvp) ── */}
        {playerRowsByTeam.length > 0 && !isCancelled && (
          <Box sx={{ px: 3, py: 2 }}>
            <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
              <SportsIcon fontSize="small" sx={{ color: "text.secondary" }} />
              <Typography variant="subtitle2" fontWeight={700} textTransform="uppercase" letterSpacing={0.5} color="text.secondary">
                {t("players")}
              </Typography>
              {(rerankEligiblePlayers.length > 0 || (canEditTeams && teamsDirty)) && (
                <Stack direction="row" spacing={1} sx={{ ml: "auto" }}>
                  {rerankEligiblePlayers.length > 0 && (
                    <Button
                      size="small"
                      variant="text"
                      startIcon={<AssessmentIcon />}
                      data-testid="manage-ratings"
                      aria-label={t("manageRatings")}
                      onClick={() => setManageRatingsOpen(true)}
                      sx={{ borderRadius: 2, textTransform: "none", minWidth: 44, minHeight: 44 }}
                    >
                      {t("manageRatings")}
                    </Button>
                  )}
                  {canEditTeams && teamsDirty && (
                    <Button size="small" variant="contained" disableElevation
                      onClick={handleSaveTeams} disabled={savingTeams || duplicateNames.length > 0}
                      sx={{ borderRadius: 2, textTransform: "none", fontWeight: 600 }}>
                      {savingTeams ? t("savingDateTime") : t("saveTeams")}
                    </Button>
                  )}
                </Stack>
              )}
            </Stack>

            {duplicateNames.length > 0 && (
              <Alert severity="warning" sx={{ mb: 1.5, borderRadius: 2 }}>
                {t("duplicatePlayerWarning", { names: duplicateNames.join(", ") })}
              </Alert>
            )}

            <Box sx={{
              display: "grid",
              gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" },
              gap: 1.5,
            }}>
              {playerRowsByTeam.map((team, teamIdx) => {
                // Win/loss tint: green for winners, red for losers, none for draw
                const isWinner = entry.scoreOne !== null && entry.scoreTwo !== null && (
                  (teamIdx === 0 && entry.scoreOne > entry.scoreTwo) ||
                  (teamIdx === 1 && entry.scoreTwo > entry.scoreOne)
                );
                const isLoser = entry.scoreOne !== null && entry.scoreTwo !== null && (
                  (teamIdx === 0 && entry.scoreOne < entry.scoreTwo) ||
                  (teamIdx === 1 && entry.scoreTwo < entry.scoreOne)
                );
                const tintColor = isWinner
                  ? alpha(theme.palette.success.main, 0.06)
                  : isLoser
                    ? alpha(theme.palette.error.main, 0.04)
                    : "transparent";
                const borderColor = isWinner
                  ? theme.palette.success.main
                  : isLoser
                    ? theme.palette.error.main
                    : "transparent";
                return (
                <Stack
                  key={team.teamName}
                  spacing={0.25}
                  onDragOver={canEditTeams ? handleDragOver : undefined}
                  onDrop={canEditTeams ? () => handleDrop(teamIdx) : undefined}
                  sx={{
                    borderRadius: 2,
                    px: 1,
                    py: 0.5,
                    backgroundColor: (canEditTeams && dragPlayer && dragPlayer.fromTeam !== teamIdx)
                      ? alpha(theme.palette.primary.main, 0.04)
                      : tintColor,
                    borderTop: { sm: `3px solid ${borderColor}` },
                    transition: "background-color 0.2s",
                  }}
                >
                    {team.rows.map((row) => {
                      const liveElo = liveEloUpdates.find((e) => e.name === row.name);
                      const elo = row.elo ?? liveElo?.delta ?? null;
                      const eloColor = elo === null ? "default" : elo > 0 ? "success" : elo < 0 ? "error" : "default";
                      // Game-backed rows settle via the new model; the payer's
                      // auto-settled row is never toggleable.
                      const configRow = entry.paymentConfig?.mode === "tracked"
                        ? entry.paymentConfig.rows.find((r) => r.name.toLowerCase() === row.name.toLowerCase())
                        : undefined;
                      const chipInteractive = canEditPayments
                        && (!entry.paymentConfig || (!!configRow && !configRow.isPayer));
                      return (
                        <Box key={row.name} data-player-row={row.name}
                          draggable={canEditTeams}
                          onDragStart={canEditTeams ? () => handleDragStart(row.name, teamIdx) : undefined}
                          sx={{
                            display: "grid",
                            gridTemplateColumns: "1fr auto auto auto auto auto",
                            alignItems: "center",
                            // Six tracks: the 44px re-rank button and its gap now
                            // belong to the name at phone width (#2351). Chip/crown
                            // alignment is otherwise unchanged.
                            columnGap: { xs: 0.5, sm: 1 },
                            rowGap: 0,
                            py: 0.25, px: 1, borderRadius: 1.5,
                            ...(canEditTeams ? { cursor: "grab", "&:active": { cursor: "grabbing" } } : {}),
                          }}>
                          <Typography variant="body2" title={row.name} sx={{ fontWeight: 500, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {row.name}
                            {canEditTeams && (
                              <IconButton size="small" onClick={() => removePlayerFromTeam(teamIdx, row.name)}
                                sx={{ ml: 0.25, p: 0, verticalAlign: "middle" }}>
                                <CancelIcon sx={{ fontSize: 12 }} color="error" />
                              </IconButton>
                            )}
                          </Typography>

                          {/* Swap to other team — touch-friendly alternative to drag & drop */}
                          {canEditTeams && editableTeams.length === 2 ? (
                            <Tooltip title={t("movePlayerToTeam", { team: editableTeams[teamIdx === 0 ? 1 : 0]?.team ?? "" })}>
                              <IconButton
                                size="small"
                                data-testid="swap-player"
                                aria-label={t("movePlayerToTeam", { team: editableTeams[teamIdx === 0 ? 1 : 0]?.team ?? "" })}
                                onClick={() => swapPlayerTeam(teamIdx, row.name)}
                                sx={{ p: 0.5 }}
                              >
                                <SwapHorizIcon fontSize="small" />
                              </IconButton>
                            </Tooltip>
                          ) : (
                            <Box />
                          )}

                          {/* ELO chip — hidden on friendly games, no rating change */}
                          {entry.isFriendly ? (
                            <Tooltip title={t("friendlyNoElo")}>
                              <Chip size="small" label={t("noElo")}
                                variant="outlined"
                                sx={{ height: 22, fontSize: "0.8rem", color: "text.disabled", borderColor: "divider" }} />
                            </Tooltip>
                          ) : elo !== null ? (
                            <EloChipWithPopover
                              label={elo >= 0 ? `+${elo}` : `${elo}`}
                              color={eloColor as "success" | "error" | "default"}
                              variant={elo === 0 ? "outlined" : "filled"}
                              tooltipText={eloTooltipText(t, row.name, elo, teams, playerRatings, entry.scoreOne, entry.scoreTwo)}
                            />
                          ) : (
                            <Box /> /* keep grid alignment */
                          )}

                          {/* Payment chip */}
                          {row.paid && row.amount !== null ? (
                            <Chip size="small"
                              label={`${formatAmount(row.amount)}`}
                              color={row.paid === "paid" ? "success" : "warning"}
                              variant={row.paid === "paid" ? "filled" : "outlined"}
                              onClick={chipInteractive ? () => cyclePaymentStatus(row.name) : undefined}
                              icon={row.paid === "paid" ? <CheckCircleIcon sx={{ fontSize: 12 }} /> : undefined}
                              sx={{ height: 22, fontSize: "0.8rem", fontWeight: 600,
                                ...(chipInteractive ? { cursor: "pointer" } : {}) }} />
                          ) : (
                            <Box /> /* keep grid alignment */
                          )}

                          {/* MVP vote crown */}
                          {mvpState && isParticipantInGame && mvpState.isVotingOpen && row.participant && row.participant.id !== `name:${userName ?? ""}` ? (
                            <Tooltip title={mvpState.hasVoted ? t("mvpChangeVote") : t("voteMvp")}>
                              <IconButton size="small"
                                onClick={(e) => { if (row.participant) void handleVote(row.participant, e); }}
                                disabled={votingFor !== null}
                                sx={{ p: 0, minWidth: 0 }}>
                                {row.isMvp ? (
                                  <EmojiEventsIcon sx={{ fontSize: 14, color: "warning.main" }} />
                                ) : (
                                  <EmojiEventsIcon sx={{ fontSize: 14, color: "action.active" }} />
                                )}
                              </IconButton>
                            </Tooltip>
                          ) : mvpState && isParticipantInGame && mvpState.isVotingOpen && row.participant && row.participant.id === `name:${userName ?? ""}` ? (
                            <Tooltip title={t("mvpSelfVoteError")}>
                              <span>
                                <IconButton size="small" disabled sx={{ p: 0, minWidth: 0 }}>
                                  <EmojiEventsIcon sx={{ fontSize: 14, color: "action.disabled" }} />
                                </IconButton>
                              </span>
                            </Tooltip>
                          ) : (
                            <Box /> /* keep grid alignment */
                          )}

                          {/* MVP count badge (always visible if voting happened) */}
                          {row.participant && row.participant.voteCount > 0 ? (
                            <Typography variant="caption" color="warning.main" fontWeight={700} sx={{ minWidth: 16, textAlign: "right" }}>
                              {row.participant.voteCount}
                            </Typography>
                          ) : (
                            <Box /> /* keep grid alignment */
                          )}
                        </Box>
                      );
                    })}

                  {/* Add player (only when editing) */}
                  {canEditTeams && (
                    <Box sx={{ mt: 1 }}>
                      <Autocomplete<PlayerOption, false, false, true>
                        freeSolo size="small"
                        options={(() => {
                          const trimmed = (newPlayerInputs[teamIdx] ?? "").trim();
                          const currentNames = new Set(team.rows.map((r) => r.name.toLowerCase()));
                          const available = knownPlayers.filter((kp) => !currentNames.has(kp.name.toLowerCase()));
                          const filtered: PlayerOption[] = available
                            .filter((s) => matchesWithName(s.name, trimmed))
                            .map((s) => ({ type: "existing" as const, name: s.name, gamesPlayed: s.gamesPlayed, userId: s.userId ?? null }));
                          if (trimmed && !filtered.some((o) => o.name.toLowerCase() === trimmed.toLowerCase())) {
                            filtered.push({ type: "create" as const, name: trimmed });
                          }
                          return filtered;
                        })()}
                        filterOptions={(options) => options}
                        getOptionLabel={(option) => typeof option === "string" ? option : option.name}
                        isOptionEqualToValue={(option, value) =>
                          typeof option !== "string" && typeof value !== "string" && option.type === value.type && option.name === value.name}
                        value={null}
                        inputValue={newPlayerInputs[teamIdx] ?? ""}
                        onInputChange={(_, newInputValue, reason) => {
                          if (reason === "reset") return;
                          setNewPlayerInputs((prev) => ({ ...prev, [teamIdx]: newInputValue }));
                        }}
                        onChange={(_, newValue) => {
                          if (!newValue) return;
                          const name = typeof newValue === "string" ? newValue.trim() : newValue.name;
                          if (name) {
                            addPlayerToTeam(teamIdx, name);
                            setNewPlayerInputs((prev) => ({ ...prev, [teamIdx]: "" }));
                          }
                        }}
                        renderInput={(params) => (
                          <TextField {...params} placeholder={t("addPlayerToTeam")}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && (newPlayerInputs[teamIdx] ?? "").trim()) {
                                e.preventDefault();
                                e.stopPropagation();
                                addPlayerToTeam(teamIdx, (newPlayerInputs[teamIdx] ?? "").trim());
                                setNewPlayerInputs((prev) => ({ ...prev, [teamIdx]: "" }));
                              }
                            }}
                            sx={{ "& .MuiOutlinedInput-root": { borderRadius: 2 } }}
                            slotProps={{
                              input: {
                                ...params.slotProps.input,
                                endAdornment: (
                                  <InputAdornment position="end">
                                    <IconButton size="small" color="primary" edge="end"
                                      disabled={!(newPlayerInputs[teamIdx] ?? "").trim()}
                                      onClick={() => {
                                        addPlayerToTeam(teamIdx, (newPlayerInputs[teamIdx] ?? "").trim());
                                        setNewPlayerInputs((prev) => ({ ...prev, [teamIdx]: "" }));
                                      }}>
                                      <PersonAddIcon fontSize="small" />
                                    </IconButton>
                                  </InputAdornment>
                                ),
                              },
                              htmlInput: { ...params.slotProps.htmlInput, maxLength: 50, ...playerInputPasswordManagerProps },
                            }} />
                        )}
                          noOptionsText={t("noSuggestions")}
                        />
                      </Box>
                    )}
                </Stack>
                );
              })}
            </Box>
          </Box>
        )}

        {!isAuthenticated && (
          <Box sx={{ px: 3, py: 2 }}>
            <Alert severity="info" icon={<LoginIcon />} sx={{ borderRadius: 2 }}>
              {t("loginRequiredToEdit")}
            </Alert>
          </Box>
        )}
      </Stack>
    </Paper>
  );
}
