/* eslint-disable @eslint-react/set-state-in-effect, react-hooks/set-state-in-effect -- Sync-from-server pattern: server data initializes local state, async fetch responses set state. Common in this codebase. */
import React, { useState, useEffect, useCallback } from "react";
import {
  Container, Typography, Stack, Box, Paper, Grid,
  CircularProgress, Alert, TextField, Button,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  InputAdornment, Chip, ToggleButtonGroup, ToggleButton, useTheme,
  IconButton, Dialog, DialogTitle, DialogContent, DialogContentText, DialogActions,
  FormControl, InputLabel, Select, MenuItem, Tooltip, TableSortLabel,
} from "@mui/material";
import PeopleIcon from "@mui/icons-material/People";
import EventIcon from "@mui/icons-material/Event";
import SportsScoreIcon from "@mui/icons-material/SportsScore";
import TrendingUpIcon from "@mui/icons-material/TrendingUp";
import EmojiEventsIcon from "@mui/icons-material/EmojiEvents";
import SearchIcon from "@mui/icons-material/Search";
import DeleteIcon from "@mui/icons-material/Delete";
import PhoneAndroidIcon from "@mui/icons-material/PhoneAndroid";
import IosShareIcon from "@mui/icons-material/IosShare";
import LanguageIcon from "@mui/icons-material/Language";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, Legend, ResponsiveContainer } from "recharts";
import { ThemeModeProvider } from "./ThemeModeProvider";
import { ResponsiveLayout } from "./ResponsiveLayout";
import { useT } from "~/lib/useT";
import { detectLocale } from "~/lib/i18n";
import { dateFormatTag } from "~/lib/timezones";
import { useSession } from "~/lib/auth.client";
import { apiRequest, ApiError } from "~/lib/api/client";

interface AdminStats {
  totalUsers: number;
  totalEvents: number;
  totalGamesPlayed: number;
  activeEvents: number;
  activeGames: number;
  activeUsers: number;
  gamesLast7d: number;
  gamesLast30d: number;
  avgPlayersPerEvent: number;
  recurringEvents: number;
  oneOffEvents: number;
  sportDistribution: Record<string, number>;
  jobFailures: JobFailure[];
  loop: LoopMetrics;
}

/** The growth loop (see getAdminStats): balanced adoption, season uptake, invite outcomes, claims, chain. */
interface LoopMetrics {
  balancedEvents: number;
  balancedSharePct: number;
  activeSeasons: number;
  totalCrews: number;
  seasonMembers: number;
  invitesAccepted: number;
  invitesDeclined: number;
  invitesPending: number;
  inviteAcceptRatePct: number;
  inviteClaimRatePct: number;
  claimedPlayers: number;
  anonymousPlayers: number;
  claimRatePct: number;
  multiGroupUsers: number;
  resultShares: number;
  resultShareRatePct: number;
}

interface JobFailure {
  id: string;
  type: string;
  eventId: string | null;
  runAt: string;
  retryCount: number;
  failedAt: string | null;
  lastError: string | null;
  deadLettered: boolean;
  source: "scheduled" | "notification";
}

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: string;
  createdAt: string;
  pushPlatform: "android" | "ios" | "web" | null;
  appVersion: string | null;
  hasPushToken: boolean;
}

interface GrowthPoint {
  date: string;
  users: number;
  events: number;
}

interface UsageSummary {
  dauToday: number;
  wau: number;
  mau: number;
  platforms: { android: number; ios: number; web: number };
  webDrillDown: { browsers: Record<string, number>; os: Record<string, number> };
}

interface UsagePoint {
  date: string;
  dau: number;
  android: number;
  ios: number;
  web: number;
}

type GrowthRange = "30d" | "1y" | "all";
type UserListSort = "name" | "email" | "createdAt" | "role" | "pushPlatform" | "appVersion";
type UserListOrder = "asc" | "desc";

function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: Array<{ name: string; value: number; color: string }>; label?: string }) {
  const theme = useTheme();
  if (!active || !payload?.length) return null;
  const isDark = theme.palette.mode === "dark";
  return (
    <div style={{
      backgroundColor: isDark ? "#1a1d1b" : "#fff",
      border: `1px solid ${isDark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.12)"}`,
      borderRadius: 8,
      padding: 10,
      color: isDark ? "#fff" : "rgba(0,0,0,0.87)",
    }}>
      <p style={{ margin: 0, marginBottom: 4 }}>{label}</p>
      {payload.map((entry) => (
        <p key={entry.name ?? entry.value} style={{ margin: 0, color: entry.color }}>
          {entry.name} : {entry.value}
        </p>
      ))}
    </div>
  );
}

function GrowthChart({ growthData, growthRange, setGrowthRange, loadingGrowth }: {
  growthData: GrowthPoint[];
  growthRange: GrowthRange;
  setGrowthRange: (v: GrowthRange) => void;
  loadingGrowth: boolean;
}) {
  const t = useT();
  const theme = useTheme();
  const isDark = theme.palette.mode === "dark";
  return (
    <Paper elevation={1} sx={{ p: 3 }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 2 }}>
        <Typography variant="h6" fontWeight={600}>{t("adminGrowthChart")}</Typography>
        <ToggleButtonGroup
          size="small"
          value={growthRange}
          exclusive
          onChange={(_, v) => { if (v) setGrowthRange(v); }}
        >
          <ToggleButton value="30d">{t("adminRange30d")}</ToggleButton>
          <ToggleButton value="1y">{t("adminRange1y")}</ToggleButton>
          <ToggleButton value="all">{t("adminRangeAll")}</ToggleButton>
        </ToggleButtonGroup>
      </Stack>
      {loadingGrowth ? (
        <Box sx={{ display: "flex", justifyContent: "center", py: 4 }}><CircularProgress size={24} /></Box>
      ) : growthData.length === 0 ? (
        <Alert severity="info">{t("adminNoGrowthData")}</Alert>
      ) : (
        <ResponsiveContainer width="100%" height={320}>
          <LineChart data={growthData} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={isDark ? "rgba(255,255,255,0.12)" : theme.palette.divider} />
            <XAxis
              dataKey="date"
              tick={{ fontSize: 11, fill: isDark ? "#fff" : "rgba(0,0,0,0.87)" }}
              stroke={isDark ? "rgba(255,255,255,0.5)" : theme.palette.text.secondary}
              tickLine={{ stroke: isDark ? "rgba(255,255,255,0.3)" : theme.palette.text.secondary }}
              axisLine={{ stroke: isDark ? "rgba(255,255,255,0.3)" : theme.palette.text.secondary }}
              tickFormatter={(v: string) => {
                const d = new Date(v);
                return `${d.getMonth() + 1}/${d.getDate()}`;
              }}
            />
            <YAxis
              tick={{ fontSize: 11, fill: isDark ? "#fff" : "rgba(0,0,0,0.87)" }}
              stroke={isDark ? "rgba(255,255,255,0.5)" : theme.palette.text.secondary}
              tickLine={{ stroke: isDark ? "rgba(255,255,255,0.3)" : theme.palette.text.secondary }}
              axisLine={{ stroke: isDark ? "rgba(255,255,255,0.3)" : theme.palette.text.secondary }}
            />
            <RechartsTooltip content={<ChartTooltip />} />
            <Legend wrapperStyle={{ color: isDark ? "#fff" : "rgba(0,0,0,0.87)" }} />
            <Line
              type="monotone"
              dataKey="users"
              name={t("adminTotalUsers")}
              stroke={isDark ? "#64b5f6" : theme.palette.primary.main}
              strokeWidth={2}
              dot={{ r: 3 }}
              activeDot={{ r: 5 }}
            />
          </LineChart>
        </ResponsiveContainer>
      )}
    </Paper>
  );
}

function StatCard({ label, value, icon }: { label: string; value: number | string; icon: React.ReactNode }) {
  return (
    <Paper elevation={1} sx={{ p: 2.5, display: "flex", alignItems: "center", gap: 2 }}>
      <Box sx={{ color: "primary.main", display: "flex" }}>{icon}</Box>
      <Box>
        <Typography variant="h5" fontWeight={700}>{value}</Typography>
        <Typography variant="body2" color="text.secondary">{label}</Typography>
      </Box>
    </Paper>
  );
}

export default function AdminDashboardPage() {
  const t = useT();
  const { data: session, isPending: sessionLoading } = useSession();
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [userTotal, setUserTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [growthRange, setGrowthRange] = useState<GrowthRange>("30d");
  const [growthData, setGrowthData] = useState<GrowthPoint[]>([]);
  const [loadingGrowth, setLoadingGrowth] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<UserRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [usageSummary, setUsageSummary] = useState<UsageSummary | null>(null);
  const [usageTimeline, setUsageTimeline] = useState<UsagePoint[]>([]);
  const [loadingUsage, setLoadingUsage] = useState(false);
  // Sort & filter state
  const [sort, setSort] = useState<UserListSort>("createdAt");
  const [order, setOrder] = useState<UserListOrder>("desc");
  const [filterHasPushToken, setFilterHasPushToken] = useState<"true" | "false" | "all">("all");
  const [filterPushPlatform, setFilterPushPlatform] = useState<"android" | "ios" | "web" | "all">("all");

  const PAGE_SIZE = 20;

  useEffect(() => {
    if (!session?.user) return;
    apiRequest("GET /api/admin/stats")
      .then((data) => {
        setStats(data as AdminStats);
        setLoading(false);
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 403) {
          setForbidden(true);
          setLoading(false);
        }
      });
  }, [session?.user]);

  // Fetch growth timeline
  useEffect(() => {
    if (!session?.user || forbidden) return;
    setLoadingGrowth(true);
    apiRequest("GET /api/admin/growth", { query: { range: growthRange } })
      .then((data) => { setGrowthData(data as GrowthPoint[]); setLoadingGrowth(false); })
      .catch(() => { setGrowthData([]); setLoadingGrowth(false); });
  }, [session?.user, forbidden, growthRange]);

  // Fetch usage metrics
  useEffect(() => {
    if (!session?.user || forbidden) return;
    setLoadingUsage(true);
    apiRequest("GET /api/admin/usage", { query: { days: 30 } })
      .then((data) => {
        const usage = data as { summary: UsageSummary; timeline: UsagePoint[] };
        setUsageSummary(usage.summary);
        setUsageTimeline(usage.timeline);
        setLoadingUsage(false);
      })
      .catch(() => setLoadingUsage(false));
  }, [session?.user, forbidden]);

  const fetchUsers = useCallback(async (p: number, q: string) => {
    setLoadingUsers(true);
    try {
      const data = (await apiRequest("GET /api/admin/users", {
        query: {
          page: p,
          pageSize: PAGE_SIZE,
          search: q || undefined,
          sort: sort !== "createdAt" ? sort : undefined,
          order: order !== "desc" ? order : undefined,
          hasPushToken: filterHasPushToken !== "all" ? filterHasPushToken : undefined,
          pushPlatform: filterPushPlatform !== "all" ? filterPushPlatform : undefined,
        },
      })) as { users: UserRow[]; total: number };
      setUsers(data.users);
      setUserTotal(data.total);
    } catch { /* keep the current page on a failed load */ }
    setLoadingUsers(false);
  }, [sort, order, filterHasPushToken, filterPushPlatform]);

  useEffect(() => {
    if (!session?.user || forbidden) return;
    fetchUsers(page, search);
  }, [session?.user, page, search, forbidden, fetchUsers]);

  const handleSort = (field: UserListSort) => {
    if (sort === field) {
      setOrder((o) => (o === "asc" ? "desc" : "asc"));
    } else {
      setSort(field);
      setOrder("asc");
    }
    setPage(1);
  };

  const handleFilterChange = () => {
    setPage(1);
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await apiRequest("DELETE /api/admin/users/{id}", { params: { id: deleteTarget.id } });
      setDeleteTarget(null);
      fetchUsers(page, search);
      // Refresh stats so totalUsers count is up to date
      apiRequest("GET /api/admin/stats")
        .then((data) => setStats(data as AdminStats))
        .catch(() => undefined);
    } catch {
      setDeleteError(t("adminDeleteUserError"));
    }
    setDeleting(false);
  };

  if (sessionLoading) {
    return (
      <ThemeModeProvider><ResponsiveLayout>
        <Box sx={{ display: "flex", justifyContent: "center", py: 8 }}><CircularProgress /></Box>
      </ResponsiveLayout></ThemeModeProvider>
    );
  }

  if (!session?.user) {
    return (
      <ThemeModeProvider><ResponsiveLayout>
        <Container maxWidth="sm" sx={{ py: 8, textAlign: "center" }}>
          <Typography variant="h5" fontWeight={700} gutterBottom>{t("signIn")}</Typography>
          <Button variant="contained" href="/auth/signin">{t("signIn")}</Button>
        </Container>
      </ResponsiveLayout></ThemeModeProvider>
    );
  }

  if (forbidden) {
    return (
      <ThemeModeProvider><ResponsiveLayout>
        <Container maxWidth="sm" sx={{ py: 8, textAlign: "center" }}>
          <Alert severity="error">{t("adminForbidden")}</Alert>
        </Container>
      </ResponsiveLayout></ThemeModeProvider>
    );
  }

  return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Container maxWidth="lg" sx={{ py: 4 }}>
          <Stack spacing={4}>
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 2, flexWrap: "wrap" }}>
              <Box>
                <Typography component="h1" variant="h4" fontWeight={700}>{t("adminDashboard")}</Typography>
                <Typography variant="body2" color="text.secondary">{t("adminDashboardDesc")}</Typography>
              </Box>
              <Button variant="outlined" href="/admin/features">{t("adminFeatureFlags")}</Button>
            </Box>

            {loading || !stats ? (
              <Box sx={{ display: "flex", justifyContent: "center", py: 4 }}><CircularProgress /></Box>
            ) : (
              <>
                {/* Top-level stat cards */}
                <Grid container spacing={2}>
                  <Grid size={{ xs: 6, md: 3 }}>
                    <StatCard label={t("adminTotalUsers")} value={stats.totalUsers} icon={<PeopleIcon />} />
                  </Grid>
                  <Grid size={{ xs: 6, md: 3 }}>
                    <StatCard label={t("adminTotalEvents")} value={stats.totalEvents} icon={<EventIcon />} />
                  </Grid>
                  <Grid size={{ xs: 6, md: 3 }}>
                    <StatCard label={t("adminGamesPlayed")} value={stats.totalGamesPlayed} icon={<SportsScoreIcon />} />
                  </Grid>
                  <Grid size={{ xs: 6, md: 3 }}>
                    <StatCard label={t("adminActiveUsers")} value={stats.activeUsers} icon={<TrendingUpIcon />} />
                  </Grid>
                </Grid>

                {/* Secondary metrics */}
                <Grid container spacing={2}>
                  <Grid size={{ xs: 6, sm: 4, md: 2 }}>
                    <StatCard label={t("adminActiveGames")} value={stats.activeGames} icon={<SportsScoreIcon fontSize="small" />} />
                  </Grid>
                  <Grid size={{ xs: 6, sm: 4, md: 2 }}>
                    <StatCard label={t("adminActiveEvents")} value={stats.activeEvents} icon={<EventIcon fontSize="small" />} />
                  </Grid>
                  <Grid size={{ xs: 6, sm: 4, md: 2 }}>
                    <StatCard label={t("adminGamesLast7d")} value={stats.gamesLast7d} icon={<SportsScoreIcon fontSize="small" />} />
                  </Grid>
                  <Grid size={{ xs: 6, sm: 4, md: 2 }}>
                    <StatCard label={t("adminGamesLast30d")} value={stats.gamesLast30d} icon={<SportsScoreIcon fontSize="small" />} />
                  </Grid>
                  <Grid size={{ xs: 6, sm: 4, md: 2 }}>
                    <StatCard label={t("adminAvgPlayers")} value={stats.avgPlayersPerEvent} icon={<PeopleIcon fontSize="small" />} />
                  </Grid>
                  <Grid size={{ xs: 6, sm: 4, md: 2 }}>
                    <StatCard label={t("adminRecurringEvents")} value={stats.recurringEvents} icon={<EventIcon fontSize="small" />} />
                  </Grid>
                  <Grid size={{ xs: 6, sm: 4, md: 2 }}>
                    <StatCard label={t("adminOneOffEvents")} value={stats.oneOffEvents} icon={<EventIcon fontSize="small" />} />
                  </Grid>
                </Grid>

                {/* Growth loop: balanced teams -> season competition -> invites/claims -> second groups */}
                {stats.loop && (
                  <Paper elevation={1} sx={{ p: 3 }}>
                    <Typography variant="h6" fontWeight={600} gutterBottom>{t("adminLoopTitle")}</Typography>
                    <Grid container spacing={2}>
                      {([
                        { label: `${t("adminLoopBalanced")} (${stats.loop.balancedEvents})`, value: `${stats.loop.balancedSharePct}%`, icon: <SportsScoreIcon fontSize="small" /> },
                        { label: t("adminLoopSeasons"), value: stats.loop.activeSeasons, icon: <EmojiEventsIcon fontSize="small" /> },
                        { label: `${t("adminLoopCrews")} · ${stats.loop.seasonMembers}`, value: stats.loop.totalCrews, icon: <PeopleIcon fontSize="small" /> },
                        { label: `${t("adminLoopShares")} (${stats.loop.resultShares})`, value: `${stats.loop.resultShareRatePct}%`, icon: <TrendingUpIcon fontSize="small" /> },
                        { label: `${t("adminLoopInviteAccept")} (${stats.loop.invitesAccepted}/${stats.loop.invitesAccepted + stats.loop.invitesDeclined} · ${stats.loop.invitesPending})`, value: `${stats.loop.inviteAcceptRatePct}% → ${stats.loop.inviteClaimRatePct}%`, icon: <TrendingUpIcon fontSize="small" /> },
                        { label: `${t("adminLoopClaimRate")} (${stats.loop.claimedPlayers}/${stats.loop.claimedPlayers + stats.loop.anonymousPlayers})`, value: `${stats.loop.claimRatePct}%`, icon: <PeopleIcon fontSize="small" /> },
                        { label: t("adminLoopMultiGroup"), value: stats.loop.multiGroupUsers, icon: <TrendingUpIcon fontSize="small" /> },
                      ] as const).map((card) => (
                        <Grid key={card.label} size={{ xs: 6, sm: 4, md: 2 }}>
                          <StatCard label={card.label} value={card.value} icon={card.icon} />
                        </Grid>
                      ))}
                    </Grid>
                    <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1.5 }}>{t("adminLoopHint")}</Typography>
                  </Paper>
                )}

                {/* Sport distribution */}
                {Object.keys(stats.sportDistribution).length > 0 && (
                  <Paper elevation={1} sx={{ p: 3 }}>
                    <Typography variant="h6" fontWeight={600} gutterBottom>{t("adminSportDistribution")}</Typography>
                    <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
                      {Object.entries(stats.sportDistribution)
                        .sort(([, a], [, b]) => b - a)
                        .map(([sport, count]) => (
                          <Chip key={sport} label={`${sport} (${count})`} variant="outlined" />
                        ))}
                    </Box>
                  </Paper>
                )}

                <GrowthChart growthData={growthData} growthRange={growthRange} setGrowthRange={setGrowthRange} loadingGrowth={loadingGrowth} />

                {/* Scheduler job failures — retrying (recoverable) and dead-lettered,
                    with the recorded reason — and notification dead-letters, which
                    record no reason but still mean the app stopped telling people.
                    Both are visible here without production DB access. */}
                {stats.jobFailures.length > 0 && (
                  <Paper elevation={1} sx={{ p: 3 }}>
                    <Typography variant="h6" fontWeight={600} gutterBottom>{t("adminJobFailures")}</Typography>
                    <TableContainer>
                      <Table size="small">
                        <TableHead>
                          <TableRow>
                            <TableCell>{t("adminJobType")}</TableCell>
                            <TableCell>{t("adminJobEvent")}</TableCell>
                            <TableCell>{t("adminJobFailedAt")}</TableCell>
                            <TableCell>{t("adminJobStatus")}</TableCell>
                            <TableCell>{t("adminJobLastError")}</TableCell>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {stats.jobFailures.map((f) => (
                            <TableRow key={`${f.source}-${f.id}`}>
                              <TableCell>{f.type}</TableCell>
                              <TableCell sx={{ fontFamily: "monospace", fontSize: 12 }}>{f.eventId ?? "—"}</TableCell>
                              <TableCell sx={{ whiteSpace: "nowrap", fontSize: 12 }}>
                                {f.failedAt ? new Date(f.failedAt).toLocaleString(dateFormatTag(detectLocale())) : "—"}
                              </TableCell>
                              <TableCell>
                                <Chip
                                  size="small"
                                  color={f.deadLettered ? "error" : "warning"}
                                  label={
                                    f.deadLettered
                                      ? t("adminJobDeadLettered")
                                      : `${t("adminJobRetrying")} (${f.retryCount})`
                                  }
                                />
                              </TableCell>
                              <TableCell sx={{ fontFamily: "monospace", fontSize: 12, maxWidth: 480, overflowWrap: "anywhere" }}>
                                {f.lastError ?? "—"}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </TableContainer>
                  </Paper>
                )}

                {/* Usage Metrics — DAU, platform breakdown */}
                <Paper elevation={1} sx={{ p: 3 }}>
                  <Typography variant="h6" fontWeight={600} gutterBottom>{t("adminUsageMetrics")}</Typography>
                  {loadingUsage ? (
                    <Box sx={{ display: "flex", justifyContent: "center", py: 4 }}><CircularProgress size={24} /></Box>
                  ) : usageSummary ? (
                    <Stack spacing={3}>
                      {/* Summary cards */}
                      <Grid container spacing={2}>
                        <Grid size={{ xs: 4 }}>
                          <StatCard label={t("adminDauToday")} value={usageSummary.dauToday} icon={<PeopleIcon fontSize="small" />} />
                        </Grid>
                        <Grid size={{ xs: 4 }}>
                          <StatCard label={t("adminWau")} value={usageSummary.wau} icon={<PeopleIcon fontSize="small" />} />
                        </Grid>
                        <Grid size={{ xs: 4 }}>
                          <StatCard label={t("adminMau")} value={usageSummary.mau} icon={<PeopleIcon fontSize="small" />} />
                        </Grid>
                      </Grid>

                      {/* Platform breakdown */}
                      <Box>
                        <Typography variant="subtitle2" fontWeight={600} gutterBottom>{t("adminPlatformBreakdown")}</Typography>
                        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap", mb: 2 }}>
                          <Chip label={`Android: ${usageSummary.platforms.android}`} color="success" variant="outlined" />
                          <Chip label={`iOS: ${usageSummary.platforms.ios}`} color="secondary" variant="outlined" />
                          <Chip label={`Web: ${usageSummary.platforms.web}`} color="primary" variant="outlined" />
                        </Stack>

                        {/* Web drill-down */}
                        {usageSummary.platforms.web > 0 && usageSummary.webDrillDown && (
                          <Stack spacing={1} sx={{ pl: 2, borderLeft: 3, borderColor: "primary.main" }}>
                            <Typography variant="caption" fontWeight={600} color="text.secondary">{t("adminWebBrowsers")}</Typography>
                            <Stack direction="row" spacing={0.5} sx={{ flexWrap: "wrap" }} useFlexGap>
                              {Object.entries(usageSummary.webDrillDown.browsers)
                                .sort(([, a], [, b]) => b - a)
                                .map(([name, count]) => (
                                  <Chip key={name} label={`${name}: ${count}`} size="small" variant="outlined" />
                                ))}
                            </Stack>
                            <Typography variant="caption" fontWeight={600} color="text.secondary">{t("adminWebOS")}</Typography>
                            <Stack direction="row" spacing={0.5} sx={{ flexWrap: "wrap" }} useFlexGap>
                              {Object.entries(usageSummary.webDrillDown.os)
                                .sort(([, a], [, b]) => b - a)
                                .map(([name, count]) => (
                                  <Chip key={name} label={`${name}: ${count}`} size="small" variant="outlined" />
                                ))}
                            </Stack>
                          </Stack>
                        )}
                      </Box>

                      {/* DAU timeline chart */}
                      {usageTimeline.length > 0 && (
                        <Box sx={{ height: 250 }}>
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={usageTimeline} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
                              <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
                              <XAxis dataKey="date" tick={{ fontSize: 11 }} tickFormatter={(v: string) => v.slice(5)} />
                              <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                              <RechartsTooltip content={<ChartTooltip />} />
                              <Legend />
                              <Line type="monotone" dataKey="dau" name="DAU" stroke="#4caf50" strokeWidth={2} dot={false} />
                              <Line type="monotone" dataKey="android" name="Android" stroke="#66bb6a" strokeWidth={1.5} dot={false} strokeDasharray="4 2" />
                              <Line type="monotone" dataKey="ios" name="iOS" stroke="#ab47bc" strokeWidth={1.5} dot={false} strokeDasharray="4 2" />
                              <Line type="monotone" dataKey="web" name="Web" stroke="#42a5f5" strokeWidth={1.5} dot={false} strokeDasharray="4 2" />
                            </LineChart>
                          </ResponsiveContainer>
                        </Box>
                      )}
                    </Stack>
                  ) : (
                    <Alert severity="info">{t("adminNoUsageData")}</Alert>
                  )}
                </Paper>

                {/* User list */}
                <Paper elevation={1} sx={{ p: 3 }}>
                  <Typography variant="h6" fontWeight={600} gutterBottom>{t("adminUserList")}</Typography>
                  
                  {/* Filter controls */}
                  <Stack direction="row" spacing={2} sx={{ mb: 2, flexWrap: "wrap", alignItems: "center" }}>
                    <TextField
                      size="small"
                      placeholder={t("adminSearchUsers")}
                      value={search}
                      onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                      slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> } }}
                      sx={{ maxWidth: 300 }}
                    />
                    <FormControl size="small" sx={{ minWidth: 160 }}>
                      <InputLabel id="push-token-filter-label">{t("adminFilterPushToken")}</InputLabel>
                      <Select
                        labelId="push-token-filter-label"
                        value={filterHasPushToken}
                        label={t("adminFilterPushToken")}
                        onChange={(e) => { setFilterHasPushToken(e.target.value as "true" | "false" | "all"); handleFilterChange(); }}
                      >
                        <MenuItem value="all">{t("adminFilterAll")}</MenuItem>
                        <MenuItem value="true">{t("adminFilterHasToken")}</MenuItem>
                        <MenuItem value="false">{t("adminFilterNoToken")}</MenuItem>
                      </Select>
                    </FormControl>
                    <FormControl size="small" sx={{ minWidth: 160 }}>
                      <InputLabel id="push-platform-filter-label">{t("adminFilterPlatform")}</InputLabel>
                      <Select
                        labelId="push-platform-filter-label"
                        value={filterPushPlatform}
                        label={t("adminFilterPlatform")}
                        onChange={(e) => { setFilterPushPlatform(e.target.value as "android" | "ios" | "web" | "all"); handleFilterChange(); }}
                      >
                        <MenuItem value="all">{t("adminFilterAll")}</MenuItem>
                        <MenuItem value="android"><PhoneAndroidIcon fontSize="small" sx={{ mr: 1 }} /> Android</MenuItem>
                        <MenuItem value="ios"><IosShareIcon fontSize="small" sx={{ mr: 1 }} /> iOS</MenuItem>
                        <MenuItem value="web"><LanguageIcon fontSize="small" sx={{ mr: 1 }} /> Web</MenuItem>
                      </Select>
                    </FormControl>
                  </Stack>

                  {loadingUsers ? (
                    <Box sx={{ display: "flex", justifyContent: "center", py: 2 }}><CircularProgress size={24} /></Box>
                  ) : users.length === 0 ? (
                    <Alert severity="info">{t("adminNoUsers")}</Alert>
                  ) : (
                    <>
                      <TableContainer>
                        <Table size="small">
                          <TableHead>
                            <TableRow>
                              <TableCell>
                                <TableSortLabel
                                  active={sort === "name"}
                                  direction={sort === "name" ? order : "asc"}
                                  onClick={() => handleSort("name")}
                                >
                                  {t("name")}
                                </TableSortLabel>
                              </TableCell>
                              <TableCell>
                                <TableSortLabel
                                  active={sort === "email"}
                                  direction={sort === "email" ? order : "asc"}
                                  onClick={() => handleSort("email")}
                                >
                                  {t("email")}
                                </TableSortLabel>
                              </TableCell>
                              <TableCell>
                                <TableSortLabel
                                  active={sort === "createdAt"}
                                  direction={sort === "createdAt" ? order : "asc"}
                                  onClick={() => handleSort("createdAt")}
                                >
                                  Joined
                                </TableSortLabel>
                              </TableCell>
                              <TableCell>
                                <TableSortLabel
                                  active={sort === "pushPlatform"}
                                  direction={sort === "pushPlatform" ? order : "asc"}
                                  onClick={() => handleSort("pushPlatform")}
                                >
                                  {t("adminPushPlatform")}
                                </TableSortLabel>
                              </TableCell>
                              <TableCell>
                                <TableSortLabel
                                  active={sort === "appVersion"}
                                  direction={sort === "appVersion" ? order : "asc"}
                                  onClick={() => handleSort("appVersion")}
                                >
                                  {t("adminAppVersion")}
                                </TableSortLabel>
                              </TableCell>
                              <TableCell align="right" />
                            </TableRow>
                          </TableHead>
                          <TableBody>
                            {users.map((u) => (
                              <TableRow key={u.id} hover>
                                <TableCell>
                                  <Typography
                                    component="a"
                                    href={`/users/${u.id}`}
                                    variant="body2"
                                    sx={{ textDecoration: "none", color: "primary.main", "&:hover": { textDecoration: "underline" } }}
                                  >
                                    {u.name}
                                  </Typography>
                                </TableCell>
                                <TableCell>{u.email}</TableCell>
                                <TableCell>{new Date(u.createdAt).toLocaleDateString(dateFormatTag(detectLocale()))}</TableCell>
                                <TableCell>
                                  {u.pushPlatform && (
                                    <Chip
                                      size="small"
                                      variant="outlined"
                                      label={
                                        <>
                                          {u.pushPlatform === "android" && <PhoneAndroidIcon fontSize="small" sx={{ mr: 0.5 }} />}
                                          {u.pushPlatform === "ios" && <IosShareIcon fontSize="small" sx={{ mr: 0.5 }} />}
                                          {u.pushPlatform === "web" && <LanguageIcon fontSize="small" sx={{ mr: 0.5 }} />}
                                          {u.pushPlatform}
                                        </>
                                      }
                                    />
                                  )}
                                </TableCell>
                                <TableCell>
                                  {u.appVersion ? (
                                    <Tooltip title={t("adminAppVersionTooltip")}>
                                      <Chip size="small" variant="outlined" label={`v${u.appVersion}`} color="primary" />
                                    </Tooltip>
                                  ) : (
                                    <Typography variant="body2" color="text.disabled">—</Typography>
                                  )}
                                </TableCell>
                                <TableCell align="right">
                                  {u.id !== session?.user?.id && (
                                    <IconButton
                                      size="small"
                                      color="error"
                                      aria-label={t("adminDeleteUser")}
                                      onClick={() => { setDeleteError(null); setDeleteTarget(u); }}
                                    >
                                      <DeleteIcon fontSize="small" />
                                    </IconButton>
                                  )}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </TableContainer>
                      <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mt: 2 }}>
                        <Typography variant="caption" color="text.secondary">
                          {users.length} / {userTotal}
                        </Typography>
                        <Stack direction="row" spacing={1}>
                          <Button size="small" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Prev</Button>
                          <Button size="small" disabled={page * PAGE_SIZE >= userTotal} onClick={() => setPage((p) => p + 1)}>Next</Button>
                        </Stack>
                      </Stack>
                    </>
                  )}
                </Paper>
              </>
            )}
          </Stack>
        </Container>
      </ResponsiveLayout>
      <Dialog open={!!deleteTarget} onClose={() => !deleting && setDeleteTarget(null)}>
        <DialogTitle>{t("adminDeleteUser")}</DialogTitle>
        <DialogContent>
          <DialogContentText>{t("adminDeleteUserConfirm")}</DialogContentText>
          {deleteTarget && (
            <Typography variant="body2" sx={{ mt: 1 }}>
              {deleteTarget.name} ({deleteTarget.email})
            </Typography>
          )}
          {deleteError && <Alert severity="error" sx={{ mt: 1 }}>{deleteError}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)} disabled={deleting}>{t("cancel")}</Button>
          <Button color="error" variant="contained" onClick={handleDeleteConfirm} disabled={deleting}>
            {deleting ? t("deleting") : t("adminDeleteUser")}
          </Button>
        </DialogActions>
      </Dialog>
    </ThemeModeProvider>
  );
}
