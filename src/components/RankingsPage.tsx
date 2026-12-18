/* eslint-disable react-hooks/set-state-in-effect -- Sync-from-server pattern: server data initializes local state, async fetch responses set state. Common in this codebase. */
import { useState, useEffect, useCallback } from "react";
import {
  Container, Paper, Typography, Box, Stack, Chip, Button, Avatar,
  CircularProgress, alpha, useTheme, IconButton, Tooltip, Snackbar, Alert,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  Dialog, DialogTitle, DialogContent, DialogContentText, DialogActions, TextField,
  Autocomplete,
} from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import EmojiEventsIcon from "@mui/icons-material/EmojiEvents";
import EditIcon from "@mui/icons-material/Edit";
import DeleteIcon from "@mui/icons-material/Delete";
import HowToRegIcon from "@mui/icons-material/HowToReg";
import MergeIcon from "@mui/icons-material/MergeType";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import SportsSoccerIcon from "@mui/icons-material/SportsSoccer";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import { ThemeModeProvider } from "./ThemeModeProvider";
import { KnowPlayerCard } from "./KnowPlayerCard";
import { RE_RERANK_MAX_GAMES } from "~/lib/playerSeeding";
import { ResponsiveLayout } from "./ResponsiveLayout";
import { useT } from "~/lib/useT";
import { useSession } from "~/lib/auth.client";
import { deriveEventPermissions } from "~/lib/eventView";
import { PasswordPrompt } from "./event/PasswordPrompt";
import { ApiError, apiErrorMessage, apiRequest } from "~/lib/api/client";

interface PlayerRating {
  name: string;
  rating: number;
  initialRating: number | null;
  gamesPlayed: number;
  wins: number;
  draws: number;
  losses: number;
  mvpAwards: number;
}

interface EventPlayer {
  id: string;
  name: string;
  userId: string | null;
}

interface TableRowData {
  name: string;
  rating: number | null;
  initialRating: number | null;
  gamesPlayed: number;
  wins: number;
  draws: number;
  losses: number;
  mvpAwards: number;
  playerId: string | null;
  userId: string | null;
}

const PODIUM_COLORS = ["#FFD700", "#C0C0C0", "#CD7F32"] as const;

export default function RankingsPage({ eventId }: { eventId: string }) {
  const t = useT();
  const theme = useTheme();
  const { data: session } = useSession();
  const [title, setTitle] = useState("");
  const [ratings, setRatings] = useState<PlayerRating[]>([]);
  const [players, setPlayers] = useState<EventPlayer[]>([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [lockedEvent, setLockedEvent] = useState<{ id: string; title: string } | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [canManage, setCanManage] = useState(false);
  const [recalculating, setRecalculating] = useState(false);
  const [snack, setSnack] = useState<{ msg: string; severity: "success" | "error" } | null>(null);

  // Edit dialog state
  const [editPlayer, setEditPlayer] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [saving, setSaving] = useState(false);

  // Purge player state
  const [purgeTarget, setPurgeTarget] = useState<string | null>(null);
  const [purging, setPurging] = useState(false);

  // Claim player state
  const [claimTarget, setClaimTarget] = useState<{ id: string; name: string } | null>(null);
  const [claiming, setClaiming] = useState(false);

  // Know-this-player seeding dialog state
  const [knowOpen, setKnowOpen] = useState(false);
  const [resetTarget, setResetTarget] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);

  // Merge player state
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeSource, setMergeSource] = useState<string | null>(null);
  const [mergeTarget, setMergeTarget] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);

  const load = useCallback(async () => {
    const [evResult, ratResult] = await Promise.all([
      apiRequest("GET /api/events/{id}", { params: { id: eventId } }).catch((error: unknown) => error),
      apiRequest("GET /api/events/{id}/ratings", { params: { id: eventId } }).catch((error: unknown) => error),
    ]);
    if (evResult instanceof ApiError && evResult.status === 404) { setNotFound(true); setLoading(false); return; }
    const ev = evResult as {
      id: string; title: string; locked?: boolean; ownerId?: string | null; isPublic?: boolean;
      isAdmin?: boolean; allowManualRating?: boolean;
      players?: Array<{ id: string; name: string; userId?: string | null }>;
    };
    if (ev.locked) { setTitle(ev.title); setLockedEvent({ id: ev.id, title: ev.title }); setLoading(false); return; }
    if (ratResult instanceof ApiError && ratResult.status === 403) { setTitle(ev.title); setHidden(true); setLoading(false); return; }
    const rat = (ratResult instanceof ApiError ? { data: [], nextCursor: null, hasMore: false } : ratResult) as {
      data: PlayerRating[]; nextCursor: string | null; hasMore: boolean;
    };
    setTitle(ev.title);
    setRatings(rat.data);
    setNextCursor(rat.nextCursor);
    setHasMore(rat.hasMore);
    setPlayers((ev.players ?? []).map((p) => ({ id: p.id, name: p.name, userId: p.userId ?? null })));
    const perms = deriveEventPermissions(session?.user?.id ?? null, {
      ownerId: ev.ownerId ?? null,
      isPublic: !!ev.isPublic,
      isAdmin: !!ev.isAdmin,
    });
    const hasEditPermission = perms.isOwner || perms.isAdmin || perms.isOwnerless;
    setCanEdit(hasEditPermission && !!ev.allowManualRating);
    setCanManage(hasEditPermission);
    setLoading(false);
  }, [eventId, session]);

  useEffect(() => { load(); }, [load]);

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    const page = (await apiRequest("GET /api/events/{id}/ratings", {
      params: { id: eventId },
      query: { cursor: nextCursor },
    })) as { data: PlayerRating[]; nextCursor: string | null; hasMore: boolean };
    setRatings((prev) => [...prev, ...page.data]);
    setNextCursor(page.nextCursor);
    setHasMore(page.hasMore);
    setLoadingMore(false);
  };

  const handleRecalculate = async () => {
    setRecalculating(true);
    try {
      const data = (await apiRequest("POST /api/events/{id}/ratings/recalculate", {
        params: { id: eventId },
      })) as { gamesProcessed: number };
      setSnack({ msg: t("ratingsRecalculated", { n: data.gamesProcessed }), severity: "success" });
      const rat = (await apiRequest("GET /api/events/{id}/ratings", {
        params: { id: eventId },
      }).catch(() => ({ data: [], nextCursor: null, hasMore: false }))) as {
        data: PlayerRating[]; nextCursor: string | null; hasMore: boolean;
      };
      setRatings(rat.data);
      setNextCursor(rat.nextCursor);
      setHasMore(rat.hasMore);
    } catch (requestError) {
      setSnack({ msg: apiErrorMessage(requestError, "Error"), severity: "error" });
    }
    setRecalculating(false);
  };

  const openEditDialog = (player: PlayerRating) => {
    setEditPlayer(player.name);
    setEditValue(String(player.initialRating ?? Math.round(player.rating)));
  };

  const handlePurgePlayer = async () => {
    if (!purgeTarget) return;
    setPurging(true);
    try {
      await apiRequest("DELETE /api/events/{id}/purge-player", {
        params: { id: eventId },
        body: { name: purgeTarget },
      });
      setSnack({ msg: t("purgePlayerSuccess"), severity: "success" });
      setRatings((prev) => prev.filter((r) => r.name !== purgeTarget));
      setPurgeTarget(null);
    } catch {
      setSnack({ msg: t("purgePlayerError"), severity: "error" });
    }
    setPurging(false);
  };

  const handleResetSeed = async () => {
    if (!resetTarget) return;
    setResetting(true);
    try {
      await apiRequest("POST /api/events/{id}/know-player/reset", {
        params: { id: eventId },
        body: { candidateName: resetTarget },
      });
      setSnack({ msg: t("knowPlayerResetDone"), severity: "success" });
      setResetTarget(null);
      load();
    } catch (requestError) {
      setSnack({ msg: apiErrorMessage(requestError, "Error"), severity: "error" });
    }
    setResetting(false);
  };

  const handleSaveInitialRating = async () => {
    if (!editPlayer) return;
    const val = parseInt(editValue, 10);
    if (isNaN(val) || val < 500 || val > 1500) return;
    setSaving(true);
    try {
      const data = (await apiRequest("PATCH /api/events/{id}/ratings", {
        params: { id: eventId },
        body: { name: editPlayer, initialRating: val },
      })) as { needsRecalculate?: boolean; rating: number; initialRating: number | null };
      const msg = data.needsRecalculate ? t("initialRatingNeedsRecalculate") : t("initialRatingSaved");
      setSnack({ msg, severity: "success" });
      setRatings((prev) => prev.map((r) =>
        r.name === editPlayer
          ? { ...r, rating: data.rating, initialRating: data.initialRating }
          : r
      ));
      setEditPlayer(null);
    } catch (requestError) {
      setSnack({ msg: apiErrorMessage(requestError, "Error"), severity: "error" });
    }
    setSaving(false);
  };

  const handleClaimPlayer = async () => {
    if (!claimTarget) return;
    setClaiming(true);
    try {
      await apiRequest("POST /api/events/{id}/claim-player", {
        params: { id: eventId },
        body: { playerId: claimTarget.id },
      });
      setSnack({ msg: t("claimPlayerSuccess"), severity: "success" });
      setClaimTarget(null);
      load();
    } catch (requestError) {
      setSnack({ msg: apiErrorMessage(requestError, "Error"), severity: "error" });
      setClaimTarget(null);
    }
    setClaiming(false);
  };

  const isAuthenticated = !!session?.user;
  const userHasLinkedPlayer = isAuthenticated && players.some((p) => p.userId === session?.user?.id);
  const canClaimPlayer = isAuthenticated && !userHasLinkedPlayer;

  const handleMergePlayer = async () => {
    if (!mergeSource || !mergeTarget) return;
    setMerging(true);
    try {
      await apiRequest("POST /api/events/{id}/merge-player", {
        params: { id: eventId },
        body: { sourceName: mergeSource, targetName: mergeTarget },
      });
      setSnack({ msg: t("mergePlayerSuccess"), severity: "success" });
      setMergeOpen(false);
      setMergeSource(null);
      setMergeTarget(null);
      load();
    } catch (requestError) {
      setSnack({ msg: apiErrorMessage(requestError, "Error"), severity: "error" });
    }
    setMerging(false);
  };

  const playerByName = new Map(players.map((p) => [p.name, p]));

  const tableRows: TableRowData[] = (() => {
    const rows: TableRowData[] = [];
    const seen = new Set<string>();

    for (const r of ratings) {
      const p = playerByName.get(r.name);
      rows.push({
        name: r.name,
        rating: r.rating,
        initialRating: r.initialRating,
        gamesPlayed: r.gamesPlayed,
        wins: r.wins,
        draws: r.draws,
        losses: r.losses,
        mvpAwards: r.mvpAwards ?? 0,
        playerId: p?.id ?? null,
        userId: p?.userId ?? null,
      });
      seen.add(r.name.toLowerCase());
    }

    // ponytail: Only append unrated players once all rating pages are loaded,
    // otherwise players whose ratings are on a later page appear as 0.
    if (!hasMore) {
      for (const p of players) {
        if (!seen.has(p.name.toLowerCase())) {
          rows.push({
            name: p.name,
            rating: null,
            initialRating: null,
            gamesPlayed: 0,
            wins: 0,
            draws: 0,
            losses: 0,
            mvpAwards: 0,
            playerId: p.id,
            userId: p.userId,
          });
        }
      }
    }

    return rows;
  })();

  if (loading) return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Box sx={{ display: "flex", justifyContent: "center", alignItems: "center", height: "60vh" }}>
          <CircularProgress />
        </Box>
      </ResponsiveLayout>
    </ThemeModeProvider>
  );

  if (notFound) return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Container maxWidth="sm" sx={{ py: 8, textAlign: "center" }}>
          <Typography variant="h4" fontWeight={700} gutterBottom>{t("gameNotFound")}</Typography>
          <Button variant="contained" href="/">{t("createNewGame")}</Button>
        </Container>
      </ResponsiveLayout>
    </ThemeModeProvider>
  );

  if (hidden) return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Container maxWidth="sm" sx={{ py: 8, textAlign: "center" }}>
          <EmojiEventsIcon sx={{ fontSize: 48, color: "text.disabled", mb: 1 }} />
          <Typography variant="h6" color="text.secondary" gutterBottom>{t("ratingsHidden")}</Typography>
          <Button variant="outlined" href={`/events/${eventId}`} startIcon={<ArrowBackIcon />}>{t("backToGame")}</Button>
        </Container>
      </ResponsiveLayout>
    </ThemeModeProvider>
  );

  if (lockedEvent) return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Container maxWidth="sm" sx={{ py: 8, textAlign: "center" }}>
          <PasswordPrompt eventId={lockedEvent.id} title={lockedEvent.title} onUnlocked={() => { setLockedEvent(null); void load(); }} />
        </Container>
      </ResponsiveLayout>
    </ThemeModeProvider>
  );

  const editError = editValue !== "" && (isNaN(parseInt(editValue, 10)) || parseInt(editValue, 10) < 500 || parseInt(editValue, 10) > 1500);
  const showActionsCol = canEdit || canManage || canClaimPlayer;

  return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Container maxWidth="md" sx={{ py: 4 }}>
          <Stack spacing={3}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
              <Button variant="outlined" startIcon={<ArrowBackIcon />} href={`/events/${eventId}`} size="small">
                {t("backToGame")}
              </Button>
              <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0, flex: { xs: "1 0 100%", sm: "1 1 16rem" } }}>
                <EmojiEventsIcon color="primary" />
                <Typography component="h1" variant="h5" fontWeight={700} sx={{ overflowWrap: "anywhere" }}>
                  {title} — {t("ratings")}
                </Typography>
              </Box>
              {canEdit && (
                <Button
                  variant="outlined"
                  size="small"
                  onClick={handleRecalculate}
                  disabled={recalculating}
                >
                  {recalculating ? t("recalculating") : t("recalculateRatings")}
                </Button>
              )}
              {canManage && (
                <Button
                  variant="outlined"
                  size="small"
                  startIcon={<SportsSoccerIcon />}
                  onClick={() => setKnowOpen(true)}
                >
                  {t("knowPlayerRankButton")}
                </Button>
              )}
              {canManage && (
                <Button
                  variant="outlined"
                  size="small"
                  startIcon={<MergeIcon />}
                  onClick={() => setMergeOpen(true)}
                >
                  {t("mergePlayers")}
                </Button>
              )}
            </Box>

            <Alert icon={<InfoOutlinedIcon fontSize="small" />} severity="info" variant="outlined" sx={{ borderRadius: 2 }}>
              <Typography variant="body2">{t("eloExplainer")}</Typography>
            </Alert>

            {tableRows.length === 0 ? (
              <Paper elevation={2} sx={{ borderRadius: 3, p: 4, textAlign: "center" }}>
                <EmojiEventsIcon sx={{ fontSize: 48, color: "text.disabled", mb: 1 }} />
                <Typography variant="h6" color="text.secondary">{t("noRatings")}</Typography>
              </Paper>
            ) : (
              <Paper elevation={2} sx={{ borderRadius: 3, overflow: "hidden" }}>
                <TableContainer>
                  <Table size="small">
                    <TableHead>
                      <TableRow sx={{ bgcolor: alpha(theme.palette.primary.main, theme.palette.mode === "dark" ? 0.15 : 0.06) }}>
                        <TableCell sx={{ fontWeight: 700, width: 48 }}>#</TableCell>
                        <TableCell sx={{ fontWeight: 700 }}></TableCell>
                        <TableCell align="center" sx={{ fontWeight: 700 }}>{t("rating")}</TableCell>
                        <TableCell align="center" sx={{ fontWeight: 700 }}>{t("gamesPlayed")}</TableCell>
                        <TableCell align="center" sx={{ fontWeight: 700, color: "success.main" }}>{t("wins")}</TableCell>
                        <TableCell align="center" sx={{ fontWeight: 700, color: "text.secondary" }}>{t("draws")}</TableCell>
                        <TableCell align="center" sx={{ fontWeight: 700, color: "error.main" }}>{t("losses")}</TableCell>
                        <TableCell align="center" sx={{ fontWeight: 700, color: "warning.main" }}>🏆</TableCell>
                        {showActionsCol && <TableCell sx={{ width: 110 }} />}
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {tableRows.map((r, i) => {
                        const podiumColor = i < 3 && r.rating !== null ? PODIUM_COLORS[i] : undefined;
                        const isUnclaimed = canClaimPlayer && r.playerId && !r.userId;
                        return (
                          <TableRow
                            key={r.name}
                            sx={{
                              "&:last-child td": { borderBottom: 0 },
                              bgcolor: podiumColor ? alpha(podiumColor, 0.06) : undefined,
                            }}
                          >
                            <TableCell>
                              {podiumColor ? (
                                <Avatar sx={{
                                  width: 28, height: 28, fontSize: "0.8rem", fontWeight: 700,
                                  bgcolor: alpha(podiumColor, 0.25),
                                  color: theme.palette.text.primary,
                                }}>
                                  {i + 1}
                                </Avatar>
                              ) : (
                                <Typography variant="body2" color="text.secondary" sx={{ pl: 0.5 }}>
                                  {i + 1}
                                </Typography>
                              )}
                            </TableCell>
                            <TableCell>
                              <Typography variant="body2" fontWeight={podiumColor ? 700 : 500}>
                                {r.name}
                              </Typography>
                            </TableCell>
                            <TableCell align="center">
                              <Box sx={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 0.5 }}>
                                {r.rating !== null ? (
                                  <Chip
                                    label={Math.round(r.rating)}
                                    size="small"
                                    variant="outlined"
                                    sx={{
                                      fontWeight: 700, fontSize: "0.8rem", minWidth: 52,
                                      bgcolor: alpha(theme.palette.primary.main, 0.1),
                                      borderColor: alpha(theme.palette.primary.main, 0.2),
                                    }}
                                  />
                                ) : (
                                  <Typography variant="body2" color="text.secondary">—</Typography>
                                )}
                                {r.initialRating !== null && (
                                  <Tooltip title={`${t("initialRating")}: ${r.initialRating}`}>
                                    <Typography variant="caption" color="text.secondary" sx={{ fontSize: "0.65rem" }}>
                                      ({r.initialRating})
                                    </Typography>
                                  </Tooltip>
                                )}
                              </Box>
                            </TableCell>
                            <TableCell align="center">
                              <Typography variant="body2">{r.gamesPlayed}</Typography>
                            </TableCell>
                            <TableCell align="center">
                              <Typography variant="body2" color="success.main" fontWeight={600}>{r.wins}</Typography>
                            </TableCell>
                            <TableCell align="center">
                              <Typography variant="body2" color="text.secondary">{r.draws}</Typography>
                            </TableCell>
                            <TableCell align="center">
                              <Typography variant="body2" color="error.main" fontWeight={600}>{r.losses}</Typography>
                            </TableCell>
                            <TableCell align="center">
                              {r.mvpAwards > 0 && (
                                <Typography variant="body2" color="warning.main" fontWeight={700}>{r.mvpAwards}</Typography>
                              )}
                            </TableCell>
                            {showActionsCol && (
                              <TableCell align="right" sx={{ px: 0.5 }}>
                                <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.25 }}>
                                  {isUnclaimed && r.playerId && (
                                    <Tooltip title={t("claimPlayer")}>
                                      <IconButton size="small" color="primary" onClick={() => setClaimTarget({ id: r.playerId ?? "", name: r.name })}>
                                        <HowToRegIcon sx={{ fontSize: 20 }} />
                                      </IconButton>
                                    </Tooltip>
                                  )}
                                  {canEdit && r.rating !== null && (
                                    <Tooltip title={t("setInitialRating")}>
                                      <IconButton size="small" onClick={() => openEditDialog(r as PlayerRating)}>
                                        <EditIcon sx={{ fontSize: 20 }} />
                                      </IconButton>
                                    </Tooltip>
                                  )}
                                  {canManage && ((r.gamesPlayed === 0 && r.initialRating !== null) || (r.gamesPlayed > 0 && r.gamesPlayed <= RE_RERANK_MAX_GAMES)) && (
                                    <Tooltip title={r.gamesPlayed > 0 ? t("knowPlayerRerankSeed") : t("knowPlayerResetSeed")}>
                                      <IconButton size="small" onClick={() => setResetTarget(r.name)}>
                                        <RestartAltIcon sx={{ fontSize: 20 }} />
                                      </IconButton>
                                    </Tooltip>
                                  )}
                                  {canManage && (
                                    <Tooltip title={t("purgePlayer")}>
                                      <IconButton size="small" color="error" sx={{ ml: 0.5 }} onClick={() => setPurgeTarget(r.name)}>
                                        <DeleteIcon sx={{ fontSize: 20 }} />
                                      </IconButton>
                                    </Tooltip>
                                  )}
                                </Box>
                              </TableCell>
                            )}
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </TableContainer>
              </Paper>
            )}

            {hasMore && (
              <Box sx={{ display: "flex", justifyContent: "center", pt: 2 }}>
                <Button variant="outlined" onClick={loadMore} disabled={loadingMore}>
                  {loadingMore ? t("loading") : t("loadMore")}
                </Button>
              </Box>
            )}
          </Stack>
        </Container>

        {/* Claim player confirmation dialog */}
        <Dialog open={!!claimTarget} onClose={() => !claiming && setClaimTarget(null)} maxWidth="xs" fullWidth>
          <DialogTitle>{t("claimPlayerTitle")}</DialogTitle>
          <DialogContent>
            <DialogContentText>
              {t("claimPlayerConfirmDesc", { name: claimTarget?.name ?? "" })}
            </DialogContentText>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setClaimTarget(null)} disabled={claiming}>{t("cancel")}</Button>
            <Button variant="contained" onClick={handleClaimPlayer} disabled={claiming}>
              {t("claimPlayer")}
            </Button>
          </DialogActions>
        </Dialog>

        {/* Purge player confirmation dialog */}
        <Dialog open={!!purgeTarget} onClose={() => !purging && setPurgeTarget(null)} maxWidth="xs" fullWidth>
          <DialogTitle>{t("purgePlayer")}</DialogTitle>
          <DialogContent>
            <Typography variant="body2">
              {t("purgePlayerConfirm", { name: purgeTarget ?? "" })}
            </Typography>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setPurgeTarget(null)} disabled={purging}>{t("cancel")}</Button>
            <Button color="error" variant="contained" onClick={handlePurgePlayer} disabled={purging}>
              {purging ? t("deleting") : t("purgePlayer")}
            </Button>
          </DialogActions>
        </Dialog>

        {/* Edit initial rating dialog */}
        <Dialog open={!!editPlayer} onClose={() => setEditPlayer(null)} maxWidth="xs" fullWidth>
          <DialogTitle>{t("setInitialRating")}</DialogTitle>
          <DialogContent>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              {editPlayer} — {t("initialRatingHelper")}
            </Typography>
            <TextField
              autoFocus
              fullWidth
              type="number"
              label={t("initialRating")}
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              error={!!editError}
              helperText={editError ? "500–1500" : undefined}
              slotProps={{
                htmlInput: { min: 500, max: 1500, step: 50 }
              }}
            />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setEditPlayer(null)}>{t("cancel")}</Button>
            <Button
              variant="contained"
              onClick={handleSaveInitialRating}
              disabled={saving || !!editError || editValue === ""}
            >
              {saving ? t("loading") : t("saveProfile")}
            </Button>
          </DialogActions>
        </Dialog>

        {/* Reset a pre-debut seed so the group ranks the player again */}
        <Dialog open={!!resetTarget} onClose={() => !resetting && setResetTarget(null)} maxWidth="xs" fullWidth>
          <DialogTitle>{(ratings.find((r) => r.name === resetTarget)?.gamesPlayed ?? 0) > 0 ? t("knowPlayerRerankSeed") : t("knowPlayerResetSeed")}</DialogTitle>
          <DialogContent>
            <DialogContentText>
              {(ratings.find((r) => r.name === resetTarget)?.gamesPlayed ?? 0) > 0
                ? t("knowPlayerRerankConfirm", { name: resetTarget ?? "" })
                : t("knowPlayerResetConfirm", { name: resetTarget ?? "" })}
            </DialogContentText>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setResetTarget(null)} disabled={resetting}>{t("cancel")}</Button>
            <Button color="error" variant="contained" onClick={handleResetSeed} disabled={resetting}>
              {resetting ? t("loading") : (ratings.find((r) => r.name === resetTarget)?.gamesPlayed ?? 0) > 0 ? t("knowPlayerRerankSeed") : t("knowPlayerResetSeed")}
            </Button>
          </DialogActions>
        </Dialog>

        {/* Know this player — rapid pairwise seeding for admins */}
        <Dialog open={knowOpen} onClose={() => setKnowOpen(false)} maxWidth="xs" fullWidth>
          <DialogTitle>{t("knowPlayerRankButton")}</DialogTitle>
          <DialogContent>
            <KnowPlayerCard eventId={eventId} showEmptyState onCompleted={() => load()} />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setKnowOpen(false)}>{t("done")}</Button>
          </DialogActions>
        </Dialog>

        {/* Merge player dialog */}
        <Dialog open={mergeOpen} onClose={() => !merging && setMergeOpen(false)} maxWidth="xs" fullWidth>
          <DialogTitle>{t("mergePlayers")}</DialogTitle>
          <DialogContent>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              {t("mergePlayerDesc")}
            </Typography>
            <Stack spacing={2} sx={{ mt: 1 }}>
              <Autocomplete
                options={ratings.map((r) => r.name).filter((n) => n !== mergeTarget)}
                value={mergeSource}
                onChange={(_, v) => setMergeSource(v)}
                renderInput={(params) => <TextField {...params} label={t("mergeSource")} size="small" />}
              />
              <Autocomplete
                options={ratings.map((r) => r.name).filter((n) => n !== mergeSource)}
                value={mergeTarget}
                onChange={(_, v) => setMergeTarget(v)}
                renderInput={(params) => <TextField {...params} label={t("mergeTarget")} size="small" />}
              />
            </Stack>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setMergeOpen(false)} disabled={merging}>{t("cancel")}</Button>
            <Button
              variant="contained"
              onClick={handleMergePlayer}
              disabled={merging || !mergeSource || !mergeTarget}
            >
              {merging ? t("loading") : t("mergePlayers")}
            </Button>
          </DialogActions>
        </Dialog>

        {/* Snackbar */}
        <Snackbar open={!!snack} autoHideDuration={4000} onClose={() => setSnack(null)}>
          <Alert severity={snack?.severity} onClose={() => setSnack(null)} variant="filled">
            {snack?.msg}
          </Alert>
        </Snackbar>
      </ResponsiveLayout>
    </ThemeModeProvider>
  );
}
