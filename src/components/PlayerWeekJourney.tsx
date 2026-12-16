/* eslint-disable @eslint-react/set-state-in-effect, react-hooks/set-state-in-effect -- Sync-from-server pattern: server data initializes local state, async fetch responses set state. Common in this codebase. */
import { useEffect, useRef, useState } from "react";
import {
  Box, Button, Chip, CircularProgress, Divider, Paper, Stack, Typography,
} from "@mui/material";
import AddCircleOutlineIcon from "@mui/icons-material/AddCircleOutlined";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import PaymentsIcon from "@mui/icons-material/Payments";
import { apiRequest } from "~/lib/api/client";
import { formatDateInTz } from "~/lib/timezones";
import { getSportPreset } from "~/lib/sports";
import type { Locale, TFunction } from "~/lib/i18n";

export interface JourneyGroup {
  id: string;
  title: string;
  location: string;
  dateTime: string;
  timezone?: string;
  sport: string;
  maxPlayers: number;
  playerCount: number;
  relation: "player" | "organizer" | "admin";
  status?: string;
  playerState?: "in" | "out" | "pending";
}

interface EventStatus {
  teamOneName?: string;
  teamTwoName?: string;
  players?: { active?: { name: string }[] };
  teams?: { name: string; players: string[] }[];
}

interface MoneyOverview {
  charges?: unknown[];
}

function statusLabel(game: JourneyGroup, t: TFunction): string {
  if (game.relation === "organizer") return t("ownedGames");
  if (game.relation === "admin") return t("adminGames");
  if (game.playerState === "out") return t("ngYoureOut");
  if (game.playerState === "pending") return t("groupInvitePending");
  return t("groupYoureIn");
}

export default function PlayerWeekJourney({
  groups, locale, t, onStartAnother, autoStartAnother = false,
}: {
  groups: JourneyGroup[];
  locale: Locale;
  t: TFunction;
  onStartAnother: () => void;
  autoStartAnother?: boolean;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(groups[0]?.id ?? null);
  const [status, setStatus] = useState<EventStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyFailedId, setCopyFailedId] = useState<string | null>(null);
  const [openSplits, setOpenSplits] = useState<number | null>(null);
  const autoStartedRef = useRef(false);

  useEffect(() => {
    if (!autoStartAnother || autoStartedRef.current) return;
    autoStartedRef.current = true;
    const url = new URL(window.location.href);
    url.searchParams.delete("startAnotherGroup");
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
    onStartAnother();
  }, [autoStartAnother, onStartAnother]);

  const selected = groups.find((group) => group.id === selectedId) ?? groups[0] ?? null;
  const selectedGroupId = selected?.id ?? null;

  useEffect(() => {
    if (!selectedGroupId) { setStatus(null); return; }
    let cancelled = false;
    setLoadingStatus(true);
    apiRequest("GET /api/events/{id}/status", { params: { id: selectedGroupId } })
      .then((data) => { if (!cancelled) setStatus(data as EventStatus); })
      .catch(() => { if (!cancelled) setStatus(null); })
      .finally(() => { if (!cancelled) setLoadingStatus(false); });
    return () => { cancelled = true; };
  }, [selectedGroupId]);

  useEffect(() => {
    let cancelled = false;
    apiRequest("GET /api/me/money")
      .then((data) => {
        if (!cancelled) setOpenSplits((data as MoneyOverview).charges?.length ?? 0);
      })
      .catch(() => { if (!cancelled) setOpenSplits(null); });
    return () => { cancelled = true; };
  }, []);

  const copyLink = async (game: JourneyGroup) => {
    const url = `${window.location.origin}/events/${game.id}`;
    setCopiedId(null);
    setCopyFailedId(null);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(game.id);
    } catch {
      setCopyFailedId(game.id);
    }
  };

  const selectedActive = status?.players?.active?.map((player) => player.name) ?? [];
  const selectedTeams = status?.teams?.filter((team) => team.players.length > 0) ?? [];

  return (
    <Stack spacing={3} data-testid="journey-home">
      <Box data-testid="groups-shelf">
        <Typography variant="h6" fontWeight={600} gutterBottom>{t("yourGroups")}</Typography>
        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "repeat(2, minmax(0, 1fr))" }, gap: 1.5 }}>
          {groups.map((game) => {
            const active = selected?.id === game.id;
            return (
              <Paper
                key={game.id}
                data-testid={`group-card-${game.id}`}
                variant="outlined"
                sx={{ p: 2, borderRadius: 2, display: "flex", flexDirection: "column", gap: 1, borderColor: active ? "primary.main" : "divider", borderWidth: active ? 2 : 1 }}
              >
                <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 1 }}>
                  <Typography variant="subtitle2" fontWeight={700} sx={{ overflowWrap: "anywhere" }}>{game.title}</Typography>
                  <Chip label={statusLabel(game, t)} size="small" color="primary" variant="outlined" />
                </Box>
                <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                  <Typography variant="body2" color="text.secondary">
                    {formatDateInTz(new Date(game.dateTime), locale, game.timezone ?? "UTC", {
                      weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
                    })}
                  </Typography>
                  {game.status === "in_progress" && <Chip label={t("liveNow")} size="small" color="error" />}
                </Box>
                <Typography variant="body2" color="text.secondary">{game.location || t("noLocationSet")}</Typography>
                <Typography variant="caption" color="text.secondary">
                  {t(getSportPreset(game.sport).labelKey as Parameters<TFunction>[0])} · {game.playerCount}/{game.maxPlayers}
                </Typography>
                <Button
                  size="small"
                  variant={active ? "contained" : "outlined"}
                  onClick={() => setSelectedId(game.id)}
                  sx={{ alignSelf: "flex-start", minHeight: 44 }}
                >
                  {t("openGame")}
                </Button>
              </Paper>
            );
          })}
          <Paper variant="outlined" sx={{ p: 2, borderRadius: 2, borderStyle: "dashed", display: "flex", flexDirection: "column", gap: 1 }}>
            <Typography variant="subtitle2" fontWeight={700}>{t("anotherGroup")}</Typography>
            <Typography variant="body2" color="text.secondary">{t("anotherGroupBody")}</Typography>
            <Button
              size="small"
              variant="contained"
              startIcon={<AddCircleOutlineIcon />}
              onClick={onStartAnother}
              sx={{ alignSelf: "flex-start", minHeight: 44 }}
            >
              {t("startTheirSheet")}
            </Button>
          </Paper>
        </Box>
      </Box>

      {selected && (
        <Paper variant="outlined" data-testid="journey-selected-sheet" sx={{ p: { xs: 2, sm: 2.5 }, borderRadius: 2 }}>
          <Stack spacing={2}>
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 2, flexWrap: "wrap" }}>
              <Box>
                <Typography variant="caption" color="text.secondary">
                  {t(getSportPreset(selected.sport).labelKey as Parameters<TFunction>[0])}
                </Typography>
                <Typography variant="h6" fontWeight={700}>{selected.title}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {selected.location || t("noLocationSet")}
                </Typography>
              </Box>
              <Button
                size="small"
                variant="outlined"
                startIcon={<ContentCopyIcon />}
                onClick={() => void copyLink(selected)}
                sx={{ minHeight: 44 }}
              >
                {t("copyLink")}
              </Button>
            </Box>
            {copiedId === selected.id && <Typography role="status" variant="caption" color="primary.main">{t("inviteLinkCopied")}</Typography>}
            {copyFailedId === selected.id && (
              <Typography role="status" variant="caption" color="error.main">
                {typeof window !== "undefined" ? `${window.location.origin}/events/${selected.id}` : `/events/${selected.id}`}
              </Typography>
            )}
            <Divider />
            {loadingStatus ? (
              <Box sx={{ display: "flex", justifyContent: "center", py: 1 }}><CircularProgress size={20} /></Box>
            ) : selectedTeams.length > 0 ? (
              <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 2 }}>
                {selectedTeams.map((team) => (
                  <Box key={team.name}>
                    <Typography variant="subtitle2" fontWeight={700} gutterBottom>{team.name}</Typography>
                    <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: "wrap" }}>
                      {team.players.map((name) => <Chip key={name} size="small" label={name} variant="outlined" />)}
                    </Stack>
                  </Box>
                ))}
              </Box>
            ) : selectedActive.length > 0 ? (
              <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: "wrap" }}>
                {selectedActive.map((name) => <Chip key={name} size="small" label={name} variant="outlined" />)}
              </Stack>
            ) : (
              <Typography variant="body2" color="text.secondary">{selected.playerCount}/{selected.maxPlayers}</Typography>
            )}
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
              <Button size="small" variant="outlined" href={`/events/${selected.id}`} sx={{ minHeight: 44 }}>
                {t("openGame")}
              </Button>
              <Button size="small" variant="outlined" href={`/events/${selected.id}/payments`} sx={{ minHeight: 44 }}>
                {t("settleUpTitle")}
              </Button>
            </Stack>
          </Stack>
        </Paper>
      )}

      <Box>
        <Typography variant="h6" fontWeight={600} gutterBottom>{t("journeyThisWeek")}</Typography>
        <Paper variant="outlined" sx={{ borderRadius: 2 }}>
          {groups.length === 0 ? (
            <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>{t("noUpcomingGames")}</Typography>
          ) : (
            groups.map((game, index) => (
              <Box key={game.id}>
                {index > 0 && <Divider />}
                <Box sx={{ p: 2, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1.5, flexWrap: "wrap" }}>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="subtitle2" fontWeight={700}>{game.title}</Typography>
                    <Typography variant="body2" color="text.secondary">
                      {formatDateInTz(new Date(game.dateTime), locale, game.timezone ?? "UTC", {
                        weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
                      })} · {game.location || t("noLocationSet")}
                    </Typography>
                  </Box>
                  <Button size="small" href={`/events/${game.id}`} sx={{ minHeight: 44 }}>{t("openGame")}</Button>
                </Box>
              </Box>
            ))
          )}
          <Divider />
          <Box sx={{ p: 2, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1.5, flexWrap: "wrap" }}>
            <Stack direction="row" spacing={1} alignItems="center">
              <PaymentsIcon color="action" />
              <Box>
                <Typography variant="subtitle2" fontWeight={600}>{t("settleUpTitle")}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {openSplits === null ? " " : openSplits > 0 ? t("journeyOpenSplits").replace("{n}", String(openSplits)) : t("journeyAllSquare")}
                </Typography>
              </Box>
            </Stack>
            <Button size="small" href="/money" sx={{ minHeight: 44 }}>{t("settleUpTitle")}</Button>
          </Box>
        </Paper>
      </Box>
    </Stack>
  );
}
