import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert, Box, Button, Chip, CircularProgress, Container, Dialog, DialogActions, DialogContent,
  DialogContentText, DialogTitle, IconButton, Paper, Stack, Typography,
} from "@mui/material";
import DoneAllIcon from "@mui/icons-material/DoneAll";
import NotificationsNoneIcon from "@mui/icons-material/NotificationsNone";
import ArchiveIcon from "@mui/icons-material/Archive";
import RestoreFromTrashIcon from "@mui/icons-material/RestoreFromTrash";
import DeleteSweepIcon from "@mui/icons-material/DeleteSweep";
import { ThemeModeProvider } from "./ThemeModeProvider";
import { ResponsiveLayout } from "./ResponsiveLayout";
import { useT } from "~/lib/useT";
import { detectLocale } from "~/lib/i18n";
import { ApiError, apiErrorMessage, apiRequest } from "~/lib/api/client";
import type { ApiResponse } from "~/lib/api/client";
import { formatDateInTz } from "~/lib/timezones";
import { NOTIFICATIONS_CHANGED } from "~/lib/notificationEvents";

/** The feed's transport shape comes from the API description, not a local copy. */
type Feed = ApiResponse<"GET /api/me/notifications">;

/**
 * The in-app feed, on the web (#1560). Rows are the same ones Android shows:
 * `title`/`body` are already localised when the notification was written, and
 * `url` deep-links to the surface that can act on it (a captain nomination
 * opens the season page where Accept lives).
 */
export default function NotificationsPage() {
  const t = useT();
  const locale = detectLocale();
  const [feed, setFeed] = useState<Feed | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The archived view lives at ?archived=true so the inbox header can link to
  // it (and a bookmark survives a reload); this page is client-only.
  const [archivedView] = useState(
    () => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("archived") === "true",
  );

  // Every state-replacing action bumps the generation; a page fetched before
  // it belongs to a feed the user already changed (archived, cleared, read),
  // so appending it would resurrect rows the server no longer offers.
  const generation = useRef(0);
  const bumpGeneration = () => { generation.current += 1; };

  const load = useCallback(async () => {
    bumpGeneration();
    try {
      setFeed(await apiRequest("GET /api/me/notifications", {
        query: archivedView ? { archived: true } : undefined,
      }));
    } catch (loadError) {
      // A failed load must not render an error object as a feed.
      if (loadError instanceof ApiError && loadError.status === 401) { setNeedsSignIn(true); return; }
      setError(apiErrorMessage(loadError, t("somethingWentWrong")));
    }
  }, [archivedView, t]);

  // The first page is fetched once on mount; the spinner lives in `feed`, so
  // the effect writing it is the fetch's own completion, not a render loop.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);

  /** Tell the header bell its count is stale — it is a separate component. */
  const announceRead = () => window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));

  const markRead = async (ids?: string[]) => {
    bumpGeneration();
    setBusy(true);
    try {
      await apiRequest("POST /api/me/notifications", {
        body: ids ? { ids } : {},
      });
      if (ids) {
        // Stamp locally: refetching page 1 would collapse pages Load more
        // appended (the archiveRows hazard, on the sibling action).
        const nowIso = new Date().toISOString();
        setFeed((prev) => {
          if (!prev) return prev;
          let newlyRead = 0;
          const notifications = prev.notifications.map((row) => {
            if (ids.includes(row.id) && !row.readAt) { newlyRead++; return { ...row, readAt: nowIso }; }
            return row;
          });
          return { ...prev, notifications, unreadCount: Math.max(0, prev.unreadCount - newlyRead) };
        });
      } else {
        await load();
      }
      announceRead();
    } catch (writeError) {
      setError(apiErrorMessage(writeError, t("somethingWentWrong")));
    } finally {
      setBusy(false);
    }
  };

  /** Append the next cursor page; the first page is `load`'s job. */
  const loadMore = async () => {
    if (!feed?.nextCursor || loadingMore) return;
    const at = generation.current;
    setLoadingMore(true);
    try {
      const page = await apiRequest("GET /api/me/notifications", {
        query: { ...(archivedView ? { archived: true } : {}), cursor: feed.nextCursor },
      });
      // A page that predates a mutation is stale as a whole: the rows it
      // carries may already be archived/cleared, and `prev` no longer knows
      // them, so dedup alone would append ghosts. Drop it.
      if (at !== generation.current) return;
      // Merge into CURRENT state: append only rows we do not already have.
      // `unreadCount` is the inbox-wide total the GET computes, already
      // including these rows — adding their unread count would double it.
      setFeed((prev) => {
        if (!prev) return page;
        const known = new Set(prev.notifications.map((row) => row.id));
        const appended = page.notifications.filter((row) => !known.has(row.id));
        return {
          ...prev,
          notifications: [...prev.notifications, ...appended],
          nextCursor: page.nextCursor,
          hasMore: page.hasMore,
        };
      });
    } catch (loadError) {
      setError(apiErrorMessage(loadError, t("somethingWentWrong")));
    } finally {
      setLoadingMore(false);
    }
  };

  /** Move rows between inbox and archive; no ids means every row in the inbox. */
  const archiveRows = async (action: "archive" | "unarchive", ids?: string[]) => {
    bumpGeneration();
    setBusy(true);
    setConfirmClear(false);
    try {
      await apiRequest("POST /api/me/notifications", {
        body: ids ? { action, ids } : { action },
      });
      if (ids) {
        // Drop the affected rows locally: refetching page 1 would collapse
        // any pages Load more appended and strand the reader at the top.
        setFeed((prev) => {
          if (!prev) return prev;
          const removed = prev.notifications.filter((row) => ids.includes(row.id));
          const removedUnread = removed.filter((row) => !row.readAt).length;
          return {
            ...prev,
            notifications: prev.notifications.filter((row) => !ids.includes(row.id)),
            unreadCount: Math.max(0, prev.unreadCount + (action === "unarchive" ? removedUnread : -removedUnread)),
            archivedCount: Math.max(0, prev.archivedCount + (action === "archive" ? removed.length : -removed.length)),
          };
        });
      } else {
        await load();
      }
      announceRead();
    } catch (writeError) {
      setError(apiErrorMessage(writeError, t("somethingWentWrong")));
    } finally {
      setBusy(false);
    }
  };

  /**
   * Following a row leaves the page, so the mark-read POST must outlive the
   * navigation: `keepalive` keeps it in flight and the loader would be wasted.
   */
  const markReadAndLeave = (id: string) => {
    void fetch("/api/me/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [id] }),
      keepalive: true,
    });
    announceRead();
  };

  // Rows carry no timezone; the feed is written by the server in its own time,
  // so UTC is the honest zone to render it in.
  const when = (iso: string) =>
    formatDateInTz(new Date(iso), locale, "UTC", { dateStyle: "medium", timeStyle: "short" });

  /**
   * The "don't know him" tap on a know-player ping: retire that candidate for
   * this voter (server marks the ping read too), then refresh the feed.
   */
  const dismissKnowPlayer = async (rowId: string, eventId: string, candidateName: string) => {
    setBusy(true);
    try {
      await apiRequest("POST /api/events/{id}/know-player/dismiss", {
        params: { id: eventId },
        body: { candidateName },
      });
      // Server marks the ping read too; stamp locally instead of refetching
      // page 1 (same collapse hazard as markRead above).
      const nowIso = new Date().toISOString();
      setFeed((prev) => {
        if (!prev) return prev;
        let newlyRead = 0;
        const notifications = prev.notifications.map((row) => {
          if (row.id === rowId && !row.readAt) { newlyRead++; return { ...row, readAt: nowIso }; }
          return row;
        });
        return { ...prev, notifications, unreadCount: Math.max(0, prev.unreadCount - newlyRead) };
      });
      announceRead();
    } catch (writeError) {
      setError(apiErrorMessage(writeError, t("somethingWentWrong")));
    } finally {
      setBusy(false);
    }
  };

  /** The newcomer a know-player ping is about, from its stored params. */
  const knowPlayerName = (row: Feed["notifications"][number]): string | null => {
    if (row.type !== "know_player") return null;
    const idx = row.body.indexOf(":");
    if (idx <= 0) return null;
    try {
      const params = JSON.parse(row.body.slice(idx + 1)) as { name?: unknown };
      return typeof params.name === "string" && params.name ? params.name : null;
    } catch {
      return null;
    }
  };

  // In-app rows are stored as "translationKey:{json params}" so they can be
  // rendered in the viewer's own locale instead of a server-picked one.
  const readableBody = (raw: string): string => {
    const idx = raw.indexOf(":");
    if (idx <= 0) return raw;
    const key = raw.slice(0, idx);
    const rest = raw.slice(idx + 1);
    try {
      const params = JSON.parse(rest) as Record<string, string>;
      return t(key as Parameters<typeof t>[0], params);
    } catch {
      return raw;
    }
  };

  return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Container maxWidth="sm" sx={{ py: 6 }}>
          {needsSignIn && (
            <Paper elevation={1} sx={{ borderRadius: 3, p: 4, textAlign: "center" }}>
              <Typography gutterBottom>{t("signInToSeeNotifications")}</Typography>
              <Button variant="contained" href="/auth/signin">{t("signIn")}</Button>
            </Paper>
          )}
          {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
          {!needsSignIn && !feed && (
            <Box sx={{ display: "flex", justifyContent: "center", py: 8 }}><CircularProgress /></Box>
          )}
          {feed && (
            <Stack spacing={2}>
              <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                <Typography component="h1" variant="h5" fontWeight={700}>
                  {archivedView ? t("archivedNotifications") : t("notifications")}
                </Typography>
                <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
                  {!archivedView && feed.unreadCount > 0 && (
                    <Button size="small" startIcon={<DoneAllIcon />} disabled={busy} onClick={() => void markRead()}>
                      {t("markAllRead")}
                    </Button>
                  )}
                  {!archivedView && feed.notifications.length > 0 && (
                    <Button size="small" startIcon={<DeleteSweepIcon />} disabled={busy} onClick={() => setConfirmClear(true)}>
                      {t("clearInbox")}
                    </Button>
                  )}
                  {archivedView ? (
                    <Button size="small" href="/notifications">{t("backToInbox")}</Button>
                  ) : (
                    <Button size="small" href="/notifications?archived=true">
                      {t("archivedNotifications")}{feed.archivedCount > 0 ? ` (${feed.archivedCount})` : ""}
                    </Button>
                  )}
                </Box>
              </Box>

              <Dialog open={confirmClear} onClose={() => setConfirmClear(false)} aria-labelledby="clear-inbox-title">
                <DialogTitle id="clear-inbox-title">{t("clearInbox")}</DialogTitle>
                <DialogContent>
                  <DialogContentText>{t("clearInboxDesc")}</DialogContentText>
                </DialogContent>
                <DialogActions>
                  {/* Cancel takes the initial focus: the repeat-Enter keystroke
                      must never be the destructive confirm. */}
                  <Button onClick={() => setConfirmClear(false)} disabled={busy} autoFocus>{t("cancel")}</Button>
                  <Button onClick={() => void archiveRows("archive")} disabled={busy}>
                    {t("clearInbox")}
                  </Button>
                </DialogActions>
              </Dialog>

              {feed.notifications.length === 0 && (
                <Paper elevation={1} sx={{ borderRadius: 3, p: 4, textAlign: "center" }}>
                  <NotificationsNoneIcon sx={{ fontSize: 40, color: "text.disabled" }} />
                  <Typography variant="h6" color="text.secondary" gutterBottom>
                    {archivedView ? t("notificationsArchivedEmpty") : t("notificationsEmpty")}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    {archivedView ? t("notificationsArchivedEmptyDesc") : t("notificationsEmptyDesc")}
                  </Typography>
                </Paper>
              )}

              {feed.notifications.map((row) => {
                const unread = !row.readAt;
                return (
                  <Paper key={row.id} elevation={unread ? 2 : 0} sx={{
                    borderRadius: 3, p: 2,
                    ...(unread ? { borderLeft: 4, borderColor: "primary.main" } : {}),
                  }}>
                    <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: 1 }}>
                      <Box sx={{ flex: "1 1 11rem", minWidth: 0, overflowWrap: "anywhere" }}>
                        <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
                          <Typography fontWeight={unread ? 700 : 500}>{row.title}</Typography>
                          {unread && <Chip size="small" color="primary" label={t("unread")} />}
                        </Box>
                        <Typography variant="body2" color="text.secondary">{readableBody(row.body)}</Typography>
                        <Typography variant="caption" color="text.disabled">{when(row.createdAt)}</Typography>
                        {knowPlayerName(row) && row.eventId && (
                          <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
                            <Button
                              size="small"
                              variant="contained"
                              href={row.url ?? `/events/${row.eventId}`}
                              onClick={() => { if (unread) markReadAndLeave(row.id); }}
                            >
                              {t("knowPlayerActionRank", { name: knowPlayerName(row) ?? "" })}
                            </Button>
                            <Button
                              size="small"
                              variant="outlined"
                              color="inherit"
                              disabled={busy}
                              onClick={() => void dismissKnowPlayer(row.id, row.eventId ?? "", knowPlayerName(row) ?? "")}
                            >
                              {t("knowPlayerActionDontKnow", { name: knowPlayerName(row) ?? "" })}
                            </Button>
                          </Stack>
                        )}
                      </Box>
                      {row.url && (
                        <Button
                          size="small"
                          href={row.url}
                          onClick={() => { if (unread) markReadAndLeave(row.id); }}
                        >
                          {t("openNotification")}
                        </Button>
                      )}
                      {unread && (
                        <IconButton size="small" aria-label={t("markRead")} disabled={busy} onClick={() => void markRead([row.id])}>
                          <DoneAllIcon fontSize="small" />
                        </IconButton>
                      )}
                      {archivedView ? (
                        <IconButton size="small" aria-label={t("unarchiveNotification")} disabled={busy} onClick={() => void archiveRows("unarchive", [row.id])}>
                          <RestoreFromTrashIcon fontSize="small" />
                        </IconButton>
                      ) : (
                        <IconButton size="small" aria-label={t("archiveNotification")} disabled={busy} onClick={() => void archiveRows("archive", [row.id])}>
                          <ArchiveIcon fontSize="small" />
                        </IconButton>
                      )}
                    </Box>
                  </Paper>
                );
              })}

              {feed.hasMore && (
                <Box sx={{ display: "flex", justifyContent: "center" }}>
                  <Button variant="outlined" disabled={loadingMore || busy} onClick={() => void loadMore()}>
                    {loadingMore ? <CircularProgress size={18} /> : t("loadMoreNotifications")}
                  </Button>
                </Box>
              )}
            </Stack>
          )}
        </Container>
      </ResponsiveLayout>
    </ThemeModeProvider>
  );
}
