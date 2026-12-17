/* eslint-disable react-hooks/set-state-in-effect -- Sync-from-server pattern: server data initializes local state, async fetch responses set state. Common in this codebase. */
import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  Box, Typography, Stack, Switch, FormControlLabel, Slider, Button, Chip,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  Paper, Alert, CircularProgress, IconButton, Tooltip, Divider,
  FormControl, Select, MenuItem, Card, CardContent, CardHeader,
  TextField, List, ListItem, ListItemText, ListItemSecondaryAction,
  Autocomplete, Accordion, AccordionSummary, AccordionDetails,
} from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import PublicIcon from "@mui/icons-material/Public";
import StarIcon from "@mui/icons-material/Star";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import PersonRemoveIcon from "@mui/icons-material/PersonRemove";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import CancelIcon from "@mui/icons-material/Cancel";
import HourglassEmptyIcon from "@mui/icons-material/HourglassEmpty";
import IntegrationInstructionsIcon from "@mui/icons-material/IntegrationInstructions";
import LogoutIcon from "@mui/icons-material/Logout";
import LockIcon from "@mui/icons-material/Lock";
import PersonAddIcon from "@mui/icons-material/PersonAdd";
import DeleteIcon from "@mui/icons-material/Delete";
import GroupIcon from "@mui/icons-material/Group";
import ArchiveIcon from "@mui/icons-material/Archive";
import BlockIcon from "@mui/icons-material/Block";
import UnarchiveIcon from "@mui/icons-material/Unarchive";
import EmailIcon from "@mui/icons-material/Email";
import { useT } from "~/lib/useT";
import { PasswordPrompt } from "./event/PasswordPrompt";
import { SPORT_PRESETS } from "~/lib/sports";
import { useSession } from "~/lib/auth.client";
import { deriveEventPermissions } from "~/lib/eventView";
import { ThemeModeProvider } from "./ThemeModeProvider";
import { ResponsiveLayout } from "./ResponsiveLayout";
import { WebhookSettings } from "./event/WebhookSettings";
import { EventReminderTimings } from "./event/EventReminderTimings";
import { BannedUsersSection } from "./event/BannedUsersSection";
import { ApiError, apiErrorMessage, apiRequest } from "~/lib/api/client";
import type { ApiOperation } from "~/lib/api/client";
import type { ApiOperations } from "~/lib/api/generated";

// ── Types ─────────────────────────────────────────────────────────────────────

interface PrioritySettings {
  priorityEnabled: boolean;
  priorityThreshold: number;
  priorityWindow: number;
  priorityMaxPercent: number;
  priorityDeadlineHours: number;
  priorityMinGames: number;
}

interface Enrollment {
  // Null when the priority GET withholds other players' account ids from a
  // non-privileged caller; only the caller's own row (and every row for a
  // privileged caller) carries a real id.
  userId: string | null;
  name: string;
  source: string;
  optedIn: boolean;
  declineStreak: number;
  noShowStreak: number;
}

interface EligiblePlayer {
  userId: string | null;
  name: string;
  attendanceRate: number;
  gamesInWindow: number;
  currentStreak: number;
}

interface PriorityData {
  settings: PrioritySettings;
  enrollments: Enrollment[];
  eligible: EligiblePlayer[];
  ineligible: { userId: string | null; name: string; reason: string }[];
  maxSlots: number;
}

interface Props {
  eventId: string;
}

interface EventSettings {
  title: string;
  ownerId: string | null;
  isPublic: boolean;
  balanced: boolean;
  eloEnabled: boolean;
  hideEloInTeams: boolean;
  showCompetitiveData: boolean;
  allowManualRating: boolean;
  rankEnabled: boolean;
  splitCostsEnabled: boolean;
  positionsEnabled: boolean;
  mvpEnabled: boolean;
  mvpEloEnabled: boolean;
  autoConfirmEnabled: boolean;
  autoConfirmThreshold: number;
  sport: string;
  isRecurring: boolean;
  durationMinutes: number | null;
  archivedAt: string | null;
  isAdmin: boolean;
}

interface AdminCandidate {
  userId: string;
  name: string;
  email: string;
  source: "player" | "email" | "invite";
}

/** The event settings PUT endpoints this screen toggles. */
type SettingOperation = Extract<ApiOperation, `PUT /api/events/{id}/${string}`>;

// ── Section Card ──────────────────────────────────────────────────────────────

function SectionCard({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card variant="outlined" sx={{ borderRadius: 3 }}>
      <CardHeader
        avatar={icon}
        title={<Typography variant="subtitle1" fontWeight={600}>{title}</Typography>}
        sx={{ pb: 0, "& .MuiCardHeader-avatar": { minWidth: 0, mr: 1.5 } }}
      />
      <CardContent>
        {children}
      </CardContent>
    </Card>
  );
}

// ── Main Component ────────────────────────────────────────────────────────────

export default function EventSettingsPage({ eventId }: Props) {
  const t = useT();
  const { data: session } = useSession();

  // Event data
  const [event, setEvent] = useState<EventSettings | null>(null);
  const [lockedEvent, setLockedEvent] = useState<{ id: string; title: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ type: "success" | "error" | "info"; text: string } | null>(null);

  // Priority data
  const [priorityData, setPriorityData] = useState<PriorityData | null>(null);
  const [localPriority, setLocalPriority] = useState<PrioritySettings | null>(null);
  const [savingPriority, setSavingPriority] = useState(false);

  // Access control
  const [hasPassword, setHasPassword] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [invites, setInvites] = useState<{ id: string; userId: string; name: string; email: string }[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteError, setInviteError] = useState<string | null>(null);

  // Event admins
  const [admins, setAdmins] = useState<{ id: string; userId: string; name: string; email: string }[]>([]);
  const [adminCandidates, setAdminCandidates] = useState<AdminCandidate[]>([]);
  const [adminSearchInput, setAdminSearchInput] = useState("");
  const [adminError, setAdminError] = useState<string | null>(null);
  const adminSearchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchEvent = useCallback(async () => {
    try {
      const data = (await apiRequest("GET /api/events/{id}", {
        params: { id: eventId },
      })) as (EventSettings & { id: string; locked?: boolean }) | null;
      if (data) {
        if (data.locked) {
          setLockedEvent({ id: data.id, title: data.title });
          setEvent(null);
          setLoading(false);
          return;
        }
        setEvent(data);
      }
    } catch { /* ignore */ }
    setLoading(false);
  }, [eventId]);

  const fetchPriority = useCallback(async () => {
    try {
      const json = (await apiRequest("GET /api/events/{id}/priority", {
        params: { id: eventId },
      })) as PriorityData;
      setPriorityData(json);
      setLocalPriority(json.settings);
    } catch { /* ignore */ }
  }, [eventId]);

  const fetchAccessInfo = useCallback(async () => {
    try {
      const [access, invites, admins] = await Promise.all([
        apiRequest("GET /api/events/{id}/access", { params: { id: eventId } }).catch(() => null),
        apiRequest("GET /api/events/{id}/access/invites", { params: { id: eventId } }).catch(() => null),
        apiRequest("GET /api/events/{id}/admins", { params: { id: eventId } }).catch(() => null),
      ]);
      if (access) setHasPassword((access as { hasPassword: boolean }).hasPassword);
      if (invites) setInvites(invites as { id: string; userId: string; name: string; email: string }[]);
      if (admins) setAdmins(admins as { id: string; userId: string; name: string; email: string }[]);
    } catch { /* ignore */ }
  }, [eventId]);

  const fetchAdminCandidates = useCallback(async () => {
    try {
      const data = (await apiRequest("GET /api/events/{id}/admins/candidates", {
        params: { id: eventId },
      })) as AdminCandidate[];
      setAdminCandidates(data);
    } catch { /* ignore */ }
  }, [eventId]);

  // Derived state (must be before effects that depend on them)
  const isAuthenticated = !!session?.user;
  // The shared derivation, so the screen and the server cannot disagree (ADR 0035):
  // an ownerless UNLISTED event is editable by anyone (the share link is the
  // capability), while an ownerless PUBLIC one (an Open Pickup) is read-only until
  // adopted. Re-deriving this here is what made every control look editable and then
  // fail on save (#1393).
  const { isOwner, canEditSettings: canEdit } = deriveEventPermissions(
    session?.user?.id ?? null,
    { ownerId: event?.ownerId ?? null, isPublic: event?.isPublic ?? false, isAdmin: event?.isAdmin },
  );
  const userId = session?.user?.id;

  useEffect(() => {
    fetchEvent();
    fetchPriority();
    fetchAccessInfo();
  }, [fetchEvent, fetchPriority, fetchAccessInfo]);

  // Fetch admin candidates only when the user is the owner
  useEffect(() => {
    if (isOwner) fetchAdminCandidates();
  }, [isOwner, fetchAdminCandidates]);

  // Debounced search for admin candidates when input contains "@";
  // re-fetch base candidates when "@" is removed from input.
  useEffect(() => {
    if (!isOwner) return;
    if (adminSearchTimerRef.current) clearTimeout(adminSearchTimerRef.current);
    if (!adminSearchInput.includes("@")) {
      // Input no longer has "@" — restore base candidate list
      fetchAdminCandidates();
      return;
    }
    adminSearchTimerRef.current = setTimeout(async () => {
      try {
        const data = (await apiRequest("GET /api/events/{id}/admins/candidates", {
          params: { id: eventId },
          query: { q: adminSearchInput.trim() },
        })) as AdminCandidate[];
        setAdminCandidates(data);
      } catch { /* ignore */ }
    }, 300);
    return () => { if (adminSearchTimerRef.current) clearTimeout(adminSearchTimerRef.current); };
  }, [adminSearchInput, eventId, isOwner, fetchAdminCandidates]);

  // ── Handlers ──────────────────────────────────────────────────────────────

  const updateSetting = async <Op extends SettingOperation>(
    operation: Op,
    body: ApiOperations[Op] extends { body: infer B } ? B : never,
  ) => {
    setMessage(null);
    try {
      // The call sites type-check `body` against the operation they name; only the
      // generic plumbing needs the cast, because TS cannot resolve the conditional here.
      await apiRequest(operation, { params: { id: eventId }, body } as never);
      await fetchEvent();
      setMessage({ type: "success", text: t("saved") });
    } catch (err) {
      // A rejected save (e.g. the Season lock's 409 on competition settings) must not
      // leave the optimistic toggle looking saved, and the server's reason is the only
      // useful message — "priority settings" was wrong for every other section here.
      await fetchEvent();
      setMessage({ type: "error", text: apiErrorMessage(err, t("somethingWentWrong")) });
    }
  };

  const handleTogglePublic = (v: boolean) => {
    setEvent((e) => e ? { ...e, isPublic: v } : e);
    updateSetting("PUT /api/events/{id}/visibility", { isPublic: v });
  };

  const handleToggleShowCompetitiveData = (v: boolean) => {
    setEvent((e) => e ? { ...e, showCompetitiveData: v } : e);
    updateSetting("PUT /api/events/{id}/show-competitive-data", { showCompetitiveData: v });
  };

  const handleToggleManualRating = (v: boolean) => {
    setEvent((e) => e ? { ...e, allowManualRating: v } : e);
    updateSetting("PUT /api/events/{id}/manual-rating", { allowManualRating: v });
  };

  const handleToggleHideEloInTeams = (v: boolean) => {
    setEvent((e) => e ? { ...e, hideEloInTeams: v } : e);
    updateSetting("PUT /api/events/{id}/hide-elo-in-teams", { hideEloInTeams: v });
  };

  const handleToggleCompetition = (v: boolean) => {
    setEvent((e) => e ? { ...e, eloEnabled: v, rankEnabled: v, balanced: v, ...(v ? {} : { hideEloInTeams: true, mvpEloEnabled: false }) } : e);
    updateSetting("PUT /api/events/{id}/competition", { enabled: v });
  };

  const handleToggleSplitCosts = (v: boolean) => {
    setEvent((e) => e ? { ...e, splitCostsEnabled: v } : e);
    updateSetting("PUT /api/events/{id}/split-costs", { splitCostsEnabled: v });
  };

  const handleTogglePositions = (v: boolean) => {
    setEvent((e) => e ? { ...e, positionsEnabled: v } : e);
    updateSetting("PUT /api/events/{id}/positions-enabled", { positionsEnabled: v });
  };

  const handleToggleMvpEnabled = (v: boolean) => {
    setEvent((e) => e ? { ...e, mvpEnabled: v } : e);
    updateSetting("PUT /api/events/{id}/mvp-enabled", { mvpEnabled: v });
  };

  const handleToggleMvpEloEnabled = (v: boolean) => {
    setEvent((e) => e ? { ...e, mvpEloEnabled: v } : e);
    updateSetting("PUT /api/events/{id}/mvp-elo-enabled", { mvpEloEnabled: v });
  };

  const handleToggleAutoConfirm = (v: boolean) => {
    setEvent((e) => e ? { ...e, autoConfirmEnabled: v } : e);
    updateSetting("PUT /api/events/{id}/auto-confirm", { autoConfirmEnabled: v });
  };

  const handleAutoConfirmThreshold = (v: number, commit = false) => {
    setEvent((e) => e ? { ...e, autoConfirmThreshold: v } : e);
    if (commit) updateSetting("PUT /api/events/{id}/auto-confirm", { autoConfirmThreshold: v });
  };

  const handleSportChange = (v: string) => {
    setEvent((e) => e ? { ...e, sport: v } : e);
    updateSetting("PUT /api/events/{id}/sport", { sport: v });
  };

  const handleRelinquish = async () => {
    try {
      await apiRequest("DELETE /api/events/{id}/claim", { params: { id: eventId } });
      await fetchEvent();
    } catch { /* a rejected relinquish leaves the current owner in place */ }
  };

  // Priority handlers
  const savePrioritySetting = async (updates: Partial<PrioritySettings>) => {
    setSavingPriority(true);
    setMessage(null);
    try {
      await apiRequest("PUT /api/events/{id}/priority", { params: { id: eventId }, body: updates });
      setMessage({ type: "success", text: t("prioritySettingsSaved") });
      await fetchPriority();
    } catch {
      setMessage({ type: "error", text: t("prioritySettingsError") });
    }
    setSavingPriority(false);
  };

  const handleTogglePriority = async (enabled: boolean) => {
    setLocalPriority((s) => s ? { ...s, priorityEnabled: enabled } : s);
    await savePrioritySetting({ priorityEnabled: enabled });
  };

  const handleRemovePlayer = async (targetUserId: string | null) => {
    // A withheld id cannot address a DELETE; the row hides its Remove control,
    // and this guard keeps a null from ever reaching the URL.
    if (!targetUserId) return;
    await apiRequest("DELETE /api/events/{id}/priority/{userId}", {
      params: { id: eventId, userId: targetUserId },
    }).catch(() => undefined);
    await fetchPriority();
  };

  const handleConfirm = async () => {
    try {
      await apiRequest("POST /api/events/{id}/priority/confirm", { params: { id: eventId } });
      setMessage({ type: "success", text: t("priorityConfirmed") });
      await fetchPriority();
    } catch { /* a rejected confirm leaves the message and list unchanged */ }
  };

  const handleDecline = async () => {
    try {
      await apiRequest("POST /api/events/{id}/priority/decline", { params: { id: eventId } });
      setMessage({ type: "success", text: t("priorityDeclinedMsg") });
      await fetchPriority();
    } catch { /* a rejected decline leaves the message and list unchanged */ }
  };

  const handleOptOut = async () => {
    try {
      await apiRequest("PUT /api/events/{id}/priority/opt-out", {
        params: { id: eventId }, body: {},
      });
      setMessage({ type: "success", text: t("priorityOptedOutMsg") });
      await fetchPriority();
    } catch { /* a rejected opt-out leaves the message and list unchanged */ }
  };

  const handleOptIn = async () => {
    try {
      await apiRequest("PUT /api/events/{id}/priority/opt-in", {
        params: { id: eventId }, body: {},
      });
      setMessage({ type: "success", text: t("priorityOptedInMsg") });
      await fetchPriority();
    } catch { /* a rejected opt-in leaves the message and list unchanged */ }
  };

  // ── Access control handlers ───────────────────────────────────────────────

  const handleSetPassword = async () => {
    if (newPassword.length < 4) {
      setMessage({ type: "error", text: t("passwordMinLength") });
      return;
    }
    try {
      await apiRequest("PUT /api/events/{id}/access", {
        params: { id: eventId },
        body: { password: newPassword },
      });
      setHasPassword(true);
      setNewPassword("");
      setMessage({ type: "success", text: t("passwordSet") });
    } catch {
      setMessage({ type: "error", text: t("prioritySettingsError") });
    }
  };

  const handleRemovePassword = async () => {
    try {
      await apiRequest("PUT /api/events/{id}/access", {
        params: { id: eventId },
        body: { password: null },
      });
      setHasPassword(false);
      setMessage({ type: "success", text: t("passwordRemoved") });
    } catch { /* a rejected removal leaves the password in place */ }
  };

  const handleAddInvite = async () => {
    setInviteError(null);
    if (!inviteEmail.trim()) return;
    try {
      const invite = (await apiRequest("POST /api/events/{id}/access/invites", {
        params: { id: eventId },
        body: { email: inviteEmail.trim() },
      })) as { id: string; userId: string; name: string; email: string };
      setInvites((prev) => [...prev, invite]);
      setInviteEmail("");
      setMessage({ type: "success", text: t("inviteAdded") });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setInviteError(t("userNotFound"));
      else if (err instanceof ApiError && err.status === 400) setInviteError(t("cannotInviteOwner"));
      else setInviteError(err instanceof Error ? err.message : t("prioritySettingsError"));
    }
  };

  const handleRemoveInvite = async (userId: string) => {
    try {
      await apiRequest("DELETE /api/events/{id}/access/invites", {
        params: { id: eventId },
        body: { userId },
      });
      setInvites((prev) => prev.filter((i) => i.userId !== userId));
      setMessage({ type: "success", text: t("inviteRemoved") });
    } catch { /* a rejected removal leaves the invite in place */ }
  };

  // ── Admin handlers ────────────────────────────────────────────────────

  const handleAddAdmin = async (candidate: AdminCandidate) => {
    setAdminError(null);
    if (candidate.source === "invite") {
      // User doesn't exist yet — show info message, not error
      setMessage({ type: "info", text: t("adminInviteEmail").replace("{email}", candidate.email) });
      setAdminSearchInput("");
      return;
    }
    const body = candidate.userId
      ? { userId: candidate.userId }
      : { email: candidate.email };
    try {
      const admin = (await apiRequest("POST /api/events/{id}/admins", {
        params: { id: eventId },
        body,
      })) as { id: string; userId: string; name: string; email: string };
      setAdmins((prev) => [...prev, admin]);
      setAdminCandidates((prev) => prev.filter((c) => c.userId !== candidate.userId));
      setAdminSearchInput("");
      setMessage({ type: "success", text: t("adminAdded") });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setAdminError(t("userNotFound"));
      else if (err instanceof ApiError && err.status === 400) setAdminError(t("cannotAddOwnerAsAdmin"));
      else setAdminError(err instanceof Error ? err.message : t("prioritySettingsError"));
    }
  };

  const handleRemoveAdmin = async (userId: string) => {
    try {
      await apiRequest("DELETE /api/events/{id}/admins", {
        params: { id: eventId },
        body: { userId },
      });
      setAdmins((prev) => prev.filter((a) => a.userId !== userId));
      // Re-fetch candidates so the removed admin appears with the correct source
      await fetchAdminCandidates();
      setMessage({ type: "success", text: t("adminRemoved") });
    } catch { /* a rejected removal leaves the admin in place */ }
  };

  // ── Archive handler ───────────────────────────────────────────────────

  const handleArchiveToggle = async () => {
    const archive = !event?.archivedAt;
    try {
      await apiRequest("PUT /api/events/{id}/archive", {
        params: { id: eventId },
        body: { archive },
      });
      await fetchEvent();
      setMessage({ type: "success", text: archive ? t("eventArchived") : t("eventUnarchived") });
    } catch {
      setMessage({ type: "error", text: t("somethingWentWrong") });
    }
  };

  // ── Render ────────────────────────────────────────────────────────────────

  if (lockedEvent) {
    return (
      <ThemeModeProvider>
        <ResponsiveLayout>
          <Stack spacing={2} sx={{ maxWidth: 640, mx: "auto", p: 2, alignItems: "center", pt: 8 }}>
            <PasswordPrompt eventId={lockedEvent.id} title={lockedEvent.title} onUnlocked={fetchEvent} />
          </Stack>
        </ResponsiveLayout>
      </ThemeModeProvider>
    );
  }

  if (loading) {
    return (
      <Box sx={{ display: "flex", justifyContent: "center", py: 6 }}>
        <CircularProgress />
      </Box>
    );
  }

  if (!event) return null;

  // Only the owner or admins can access settings; ownerless events are open to everyone
  if (event.ownerId && (!session?.user || (session.user.id !== event.ownerId && !event.isAdmin))) {
    return (
      <ThemeModeProvider>
        <ResponsiveLayout>
          <Stack spacing={2} sx={{ maxWidth: 640, mx: "auto", p: 2, alignItems: "center", pt: 8 }}>
            <Alert severity="warning">{t("settingsOwnerOnly")}</Alert>
            <Button href={`/events/${eventId}`} variant="outlined" size="small" startIcon={<ArrowBackIcon />}>
              {t("backToGame")}
            </Button>
          </Stack>
        </ResponsiveLayout>
      </ThemeModeProvider>
    );
  }

  const myEnrollment = userId
    ? priorityData?.enrollments.find((e) => e.userId === userId)
    : undefined;

  return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Stack spacing={3} sx={{ maxWidth: 640, mx: "auto", p: 2 }}>
      {/* Header */}
      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <IconButton href={`/events/${eventId}`} size="small" aria-label={t("backToGame")}>
          <ArrowBackIcon />
        </IconButton>
        <Stack spacing={0}>
          <Typography variant="h5" fontWeight={700}>{t("eventSettings")}</Typography>
          <Typography variant="body2" color="text.secondary">{event.title}</Typography>
        </Stack>
      </Box>

      {message && (
        <Alert severity={message.type} onClose={() => setMessage(null)} sx={{ borderRadius: 2 }}>
          {message.text}
        </Alert>
      )}

      {/* ── General Settings ── */}
      <SectionCard title={t("eventSettingsGeneral")} icon={<PublicIcon color="action" />}>
        <Stack spacing={2}>
          <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap", alignItems: "center" }}>
            <Tooltip describeChild title={t("makePublicTooltip")}>
              <FormControlLabel
                control={<Switch size="small" checked={event.isPublic} onChange={(e) => handleTogglePublic(e.target.checked)} disabled={!canEdit} />}
                label={<Typography variant="body2">{t("makePublic")}</Typography>}
              />
            </Tooltip>
          </Box>
          <Box>
            <Typography variant="body2" color="text.secondary" gutterBottom>{t("sport")}</Typography>
            <FormControl size="small" sx={{ minWidth: 180 }} disabled={!canEdit}>
              <Select value={event.sport} onChange={(e) => handleSportChange(e.target.value)} sx={{ fontSize: "0.85rem" }}>
                {SPORT_PRESETS.map((s) => (
                  <MenuItem key={s.id} value={s.id} sx={{ fontSize: "0.85rem" }}>
                    {t(s.labelKey as Parameters<typeof t>[0])}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Box>

          {/* Duration */}
          <Box>
            <Typography variant="body2" color="text.secondary" gutterBottom>{t("gameDuration")}</Typography>
            <Typography variant="caption" color="text.secondary">{t("gameDurationHelper")}</Typography>
            <TextField
              size="small"
              type="number"
              value={event.durationMinutes ?? 60}
              onChange={(e) => {
                const val = parseInt(e.target.value, 10);
                if (!isNaN(val)) setEvent((ev) => ev ? { ...ev, durationMinutes: val } : ev);
              }}
              onBlur={async () => {
                const val = event.durationMinutes ?? 60;
                if (val < 0 || val > 600) {
                  setMessage({ type: "error", text: t("gameDurationError") });
                  return;
                }
                try {
                  await apiRequest("PUT /api/events/{id}/duration", {
                    params: { id: eventId },
                    body: { durationMinutes: val },
                  });
                  setMessage({ type: "success", text: t("gameDurationSaved") });
                } catch {
                  setMessage({ type: "error", text: t("gameDurationError") });
                }
              }}
              disabled={!canEdit}
              sx={{ width: 120 }}
              slotProps={{
                htmlInput: { min: 0, max: 600, step: 5 }
              }}
            />
          </Box>

        </Stack>
      </SectionCard>

      {/* ── Competition (ADR 0031) ── */}
      <SectionCard title={t("competitionSettings")} icon={<StarIcon color="action" />}>
        <Stack spacing={1}>
          <Tooltip describeChild title={t("competitiveRankingsTooltip")}>
            <FormControlLabel
              control={<Switch size="small" checked={(event.eloEnabled ?? true) && (event.rankEnabled ?? true)} onChange={(e) => handleToggleCompetition(e.target.checked)} disabled={!canEdit} />}
              label={<Typography variant="body2" fontWeight={600}>{t("competitiveRankings")}</Typography>}
            />
          </Tooltip>
          <Typography variant="caption" color="text.secondary">{t("competitiveRankingsDesc")}</Typography>
          <Divider sx={{ my: 0.5 }} />
          <Tooltip describeChild title={t("showCompetitiveDataTooltip")}>
            <FormControlLabel
              control={<Switch size="small" checked={event.showCompetitiveData ?? true} onChange={(e) => handleToggleShowCompetitiveData(e.target.checked)} disabled={!canEdit} />}
              label={<Typography variant="body2">{t("showCompetitiveData")}</Typography>}
            />
          </Tooltip>
          <Accordion disableGutters elevation={0} sx={{ bgcolor: "transparent", "&:before": { display: "none" } }}>
            <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ px: 0, minHeight: 36 }}>
              <Typography variant="body2" color="text.secondary">{t("advancedSettings")}</Typography>
            </AccordionSummary>
            <AccordionDetails sx={{ px: 0 }}>
              <Stack spacing={1}>
                <Tooltip describeChild title={t("hideEloInTeamsTooltip")}>
                  <FormControlLabel
                    control={<Switch size="small" checked={event.hideEloInTeams ?? false} onChange={(e) => handleToggleHideEloInTeams(e.target.checked)} disabled={!canEdit || !(event.eloEnabled ?? true)} />}
                    label={<Typography variant="body2" color={!(event.eloEnabled ?? true) ? "text.disabled" : undefined}>{t("hideEloInTeams")}</Typography>}
                  />
                </Tooltip>
                <Tooltip describeChild title={t("allowManualRatingTooltip")}>
                  <FormControlLabel
                    control={<Switch size="small" checked={event.allowManualRating ?? false} onChange={(e) => handleToggleManualRating(e.target.checked)} disabled={!canEdit || !(event.eloEnabled ?? true)} />}
                    label={<Typography variant="body2" color={!(event.eloEnabled ?? true) ? "text.disabled" : undefined}>{t("allowManualRating")}</Typography>}
                  />
                </Tooltip>
              </Stack>
            </AccordionDetails>
          </Accordion>
        </Stack>
      </SectionCard>

      {/* ── Features ── */}
      <SectionCard title={t("eventSettingsFeatures")} icon={<IntegrationInstructionsIcon color="action" />}>
        <Stack spacing={1}>
          <Tooltip describeChild title={t("splitCostsEnabledTooltip")}>
            <FormControlLabel
              control={<Switch size="small" checked={event.splitCostsEnabled ?? true} onChange={(e) => handleToggleSplitCosts(e.target.checked)} disabled={!canEdit} />}
              label={<Typography variant="body2">{t("splitCostsEnabled")}</Typography>}
            />
          </Tooltip>
          <Tooltip describeChild title={t("mvpEnabledTooltip")}>
            <FormControlLabel
              control={<Switch size="small" checked={event.mvpEnabled ?? true} onChange={(e) => handleToggleMvpEnabled(e.target.checked)} disabled={!canEdit} />}
              label={<Typography variant="body2">{t("mvpEnabled")}</Typography>}
            />
          </Tooltip>
          <Tooltip describeChild title={!(event.mvpEnabled ?? true) ? t("mvpEloDisabledBecauseMvpOff") : t("mvpEloEnabledTooltip")}>
            <FormControlLabel
              control={
                <Switch
                  size="small"
                  checked={event.mvpEloEnabled ?? false}
                  onChange={(e) => handleToggleMvpEloEnabled(e.target.checked)}
                  disabled={!canEdit || !(event.mvpEnabled ?? true)}
                />
              }
              label={
                <Typography variant="body2" color={!(event.mvpEnabled ?? true) ? "text.disabled" : undefined}>
                  {t("mvpEloEnabled")}
                </Typography>
              }
            />
          </Tooltip>
          <Tooltip describeChild title={t("positionsEnabledTooltip")}>
            <FormControlLabel
              control={<Switch size="small" checked={event.positionsEnabled ?? false} onChange={(e) => handleTogglePositions(e.target.checked)} disabled={!canEdit} />}
              label={<Typography variant="body2">{t("positionsEnabled")}</Typography>}
            />
          </Tooltip>
          {event.isRecurring && (
            <>
              <Tooltip describeChild title={t("autoConfirmTooltip")}>
                <FormControlLabel
                  control={<Switch size="small" checked={event.autoConfirmEnabled ?? false} onChange={(e) => handleToggleAutoConfirm(e.target.checked)} disabled={!canEdit} />}
                  label={<Typography variant="body2">{t("autoConfirmEnabled")}</Typography>}
                />
              </Tooltip>
              {event.autoConfirmEnabled && (
                <Box sx={{ pl: 6, pr: 2 }}>
                  <Typography variant="body2" fontWeight={500}>
                    {t("autoConfirmThreshold")}: {event.autoConfirmThreshold ?? 3}
                  </Typography>
                  <Slider
                    value={event.autoConfirmThreshold ?? 3} min={2} max={5} step={1}
                    onChange={(_, v) => handleAutoConfirmThreshold(v as number)}
                    onChangeCommitted={(_, v) => handleAutoConfirmThreshold(v as number, true)}
                    disabled={!canEdit} valueLabelDisplay="auto" size="small"
                  />
                </Box>
              )}
            </>
          )}
        </Stack>
      </SectionCard>

      {/* ── Notifications ── */}
      <SectionCard title={t("gameReminders")} icon={<EmailIcon color="action" />}>
        <EventReminderTimings eventId={eventId} canEdit={canEdit} />
      </SectionCard>

      {/* ── Priority Enrollment ── */}
      {event.isRecurring && (
        <SectionCard title={t("priorityEnrollment")} icon={<StarIcon color="action" />}>
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary">
              {t("priorityEnrollmentDesc")}
            </Typography>

            {canEdit && (
              <FormControlLabel
                control={<Switch checked={localPriority?.priorityEnabled ?? false} onChange={(e) => handleTogglePriority(e.target.checked)} disabled={savingPriority} />}
                label={<Typography variant="body2" fontWeight={500}>{t("priorityEnabled")}</Typography>}
              />
            )}

            {/* Player status */}
            {isAuthenticated && userId && localPriority?.priorityEnabled && (
              <Paper variant="outlined" sx={{ p: 2, borderRadius: 2 }}>
                {myEnrollment ? (
                  <Stack spacing={1}>
                    {myEnrollment.optedIn ? (
                      <>
                        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                          <StarIcon color="success" fontSize="small" />
                          <Typography variant="body2">{t("priorityYouQualify")}</Typography>
                        </Box>
                        <Box sx={{ display: "flex", gap: 1 }}>
                          <Button size="small" variant="contained" color="success" startIcon={<CheckCircleIcon />} onClick={handleConfirm}>
                            {t("priorityConfirmSpot")}
                          </Button>
                          <Button size="small" variant="outlined" color="error" startIcon={<CancelIcon />} onClick={handleDecline}>
                            {t("priorityDeclineSpot")}
                          </Button>
                        </Box>
                        <Button size="small" variant="text" color="inherit" onClick={handleOptOut} sx={{ alignSelf: "flex-start" }}>
                          {t("priorityOptOut")}
                        </Button>
                      </>
                    ) : (
                      <>
                        <Typography variant="body2" color="text.secondary">{t("priorityYouOptedOut")}</Typography>
                        <Button size="small" variant="outlined" onClick={handleOptIn} sx={{ alignSelf: "flex-start", mt: 1 }}>
                          {t("priorityOptIn")}
                        </Button>
                      </>
                    )}
                    {myEnrollment.declineStreak >= 3 && (
                      <Alert severity="warning" sx={{ py: 0 }}>
                        {t("priorityDeclineStreak").replace("{n}", String(myEnrollment.declineStreak))}
                      </Alert>
                    )}
                    {myEnrollment.noShowStreak >= 2 && (
                      <Alert severity="error" sx={{ py: 0 }}>
                        {t("priorityNoShowStreak").replace("{n}", String(myEnrollment.noShowStreak))}
                      </Alert>
                    )}
                  </Stack>
                ) : (
                  <Typography variant="body2" color="text.secondary">
                    {t("priorityYouNeedMore").replace("{n}", String(localPriority?.priorityMinGames ?? 3))}
                  </Typography>
                )}
              </Paper>
            )}

            {/* Owner: sliders */}
            {canEdit && localPriority?.priorityEnabled && (
              <Stack spacing={2} sx={{ mt: 1 }}>
                {([
                  { key: "priorityThreshold" as const, min: 1, max: 20, step: 1, label: t("priorityThreshold"), helper: t("priorityThresholdHelper"), suffix: "" },
                  { key: "priorityWindow" as const, min: 1, max: 20, step: 1, label: t("priorityWindow"), helper: t("priorityWindowHelper"), suffix: "" },
                  { key: "priorityMaxPercent" as const, min: 10, max: 100, step: 5, label: t("priorityMaxPercent"), helper: t("priorityMaxPercentHelper"), suffix: "%" },
                  { key: "priorityDeadlineHours" as const, min: 0, max: 168, step: 1, label: t("priorityDeadlineHours"), helper: t("priorityDeadlineHoursHelper"), suffix: "h" },
                  { key: "priorityMinGames" as const, min: 1, max: 20, step: 1, label: t("priorityMinGames"), helper: t("priorityMinGamesHelper"), suffix: "" },
                ]).map(({ key, min, max, step, label, helper, suffix }) => (
                  <Box key={key}>
                    <Typography variant="body2" fontWeight={500}>
                      {label}: {localPriority[key]}{suffix ?? ""}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">{helper}</Typography>
                    <Slider
                      value={localPriority[key]}
                      min={min} max={max} step={step ?? 1}
                      onChange={(_, v) => setLocalPriority((s) => s ? { ...s, [key]: v as number } : s)}
                      onChangeCommitted={(_, v) => savePrioritySetting({ [key]: v as number })}
                      disabled={savingPriority}
                      valueLabelDisplay="auto"
                      size="small"
                    />
                  </Box>
                ))}

                {/* Eligibility preview */}
                {priorityData && (
                  <Alert severity="info" icon={false} sx={{ borderRadius: 2 }}>
                    {priorityData.eligible.length > 0
                      ? t("priorityPreview").replace("{n}", String(priorityData.eligible.length))
                      : t("priorityNoEligible")}
                    {" — "}{t("prioritySpotsReserved").replace("{n}", String(priorityData.maxSlots))}
                  </Alert>
                )}
              </Stack>
            )}

            {/* Enrolled players table */}
            {localPriority?.priorityEnabled && priorityData && priorityData.enrollments.length > 0 && (
              <>
                <Divider sx={{ my: 1 }} />
                <Typography variant="subtitle2" fontWeight={600}>{t("priorityPlayerList")}</Typography>
                <TableContainer component={Paper} variant="outlined" sx={{ borderRadius: 2 }}>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>{t("name")}</TableCell>
                        <TableCell>Status</TableCell>
                        <TableCell>{t("attendanceRate")}</TableCell>
                        {canEdit && <TableCell />}
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {priorityData.enrollments.map((enrollment, enrollmentIndex) => {
                        // Join by id when one is present; when the server withheld
                        // it (null), match by name — but only when the name is unique
                        // on both sides, so two same-named players never borrow each
                        // other's rate. A null===null id join would show every such
                        // row the first eligible player's rate.
                        const nameIsUnique = priorityData.enrollments.filter((e) => e.name === enrollment.name).length === 1;
                        const eligibleMatches = enrollment.userId
                          ? priorityData.eligible.filter((e) => e.userId === enrollment.userId)
                          : nameIsUnique
                            ? priorityData.eligible.filter((e) => e.name === enrollment.name)
                            : [];
                        const eligible = eligibleMatches.length === 1 ? eligibleMatches[0] : undefined;
                        return (
                          <TableRow key={`${enrollment.userId ?? enrollment.name}-${enrollmentIndex}`}>
                            <TableCell>
                              <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
                                {enrollment.name}
                                <Chip
                                  label={enrollment.source === "auto" ? t("prioritySourceAuto") : t("prioritySourceManual")}
                                  size="small"
                                  color={enrollment.source === "auto" ? "success" : "info"}
                                  variant="outlined"
                                  sx={{ ml: 0.5 }}
                                />
                              </Box>
                            </TableCell>
                            <TableCell>
                              {!enrollment.optedIn ? (
                                <Chip label={t("priorityOptedOut")} size="small" />
                              ) : enrollment.declineStreak >= 3 ? (
                                <Chip icon={<HourglassEmptyIcon />} label={t("priorityDeclineStreak").replace("{n}", String(enrollment.declineStreak))} size="small" color="warning" />
                              ) : enrollment.noShowStreak >= 2 ? (
                                <Chip icon={<CancelIcon />} label={t("priorityNoShowStreak").replace("{n}", String(enrollment.noShowStreak))} size="small" color="error" />
                              ) : (
                                <Chip icon={<CheckCircleIcon />} label={t("priorityStatusConfirmed")} size="small" color="success" />
                              )}
                            </TableCell>
                            <TableCell>
                              {eligible ? `${Math.round(eligible.attendanceRate * 100)}%` : "—"}
                            </TableCell>
                            {canEdit && enrollment.userId && (
                              <TableCell>
                                <Tooltip title={t("priorityRemovePlayer")}>
                                  <IconButton size="small" onClick={() => handleRemovePlayer(enrollment.userId)}>
                                    <PersonRemoveIcon fontSize="small" />
                                  </IconButton>
                                </Tooltip>
                              </TableCell>
                            )}
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </TableContainer>
              </>
            )}

            {/* Eligible players preview */}
            {localPriority?.priorityEnabled && priorityData && priorityData.eligible.length > 0 && (
              <>
                <Typography variant="caption" color="text.secondary">
                  {t("priorityPreview").replace("{n}", String(priorityData.eligible.length))}
                </Typography>
                {priorityData.eligible.map((p, eligibleIndex) => (
                  <Box key={`${p.userId ?? p.name}-${eligibleIndex}`} sx={{ display: "flex", alignItems: "center", gap: 1, pl: 1 }}>
                    <Typography variant="body2">{p.name}</Typography>
                    <Chip label={`${Math.round(p.attendanceRate * 100)}%`} size="small" color="success" variant="outlined" />
                    <Chip label={`${p.currentStreak} streak`} size="small" variant="outlined" />
                  </Box>
                ))}
              </>
            )}
          </Stack>
        </SectionCard>
      )}

      {/* ── Access Control ── */}
      {isOwner && (
        <SectionCard title={t("accessControl")} icon={<LockIcon color="action" />}>
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary">
              {t("accessControlDesc")}
            </Typography>

            {/* Password */}
            <Divider />
            <Typography variant="subtitle2" fontWeight={600}>{t("eventPassword")}</Typography>
            <Typography variant="caption" color="text.secondary">
              {t("eventPasswordHint")}
            </Typography>
            {hasPassword ? (
              <Stack direction="row" spacing={1} alignItems="center">
                <Chip label={t("eventPassword")} icon={<LockIcon />} color="warning" size="small" />
                <Button size="small" color="error" variant="outlined" onClick={handleRemovePassword}>
                  {t("removePassword")}
                </Button>
              </Stack>
            ) : (
              <Stack direction="row" spacing={1} alignItems="center">
                <TextField
                  size="small"
                  type="password"
                  placeholder={t("eventPassword")}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  sx={{ flexGrow: 1 }}
                />
                <Button
                  size="small"
                  variant="contained"
                  onClick={handleSetPassword}
                  disabled={newPassword.length < 4}
                >
                  {t("setPassword")}
                </Button>
              </Stack>
            )}

            {/* Invite list */}
            <Divider />
            <Typography variant="subtitle2" fontWeight={600}>{t("inviteList")}</Typography>
            <Typography variant="caption" color="text.secondary">
              {t("inviteListDesc")}
            </Typography>
            <Stack direction="row" spacing={1} alignItems="center">
              <TextField
                size="small"
                type="email"
                placeholder={t("inviteByEmail")}
                value={inviteEmail}
                onChange={(e) => { setInviteEmail(e.target.value); setInviteError(null); }}
                error={!!inviteError}
                helperText={inviteError}
                sx={{ flexGrow: 1 }}
              />
              <Button
                size="small"
                variant="outlined"
                startIcon={<PersonAddIcon />}
                onClick={handleAddInvite}
                disabled={!inviteEmail.trim()}
              >
                {t("addInvite")}
              </Button>
            </Stack>
            {invites.length === 0 ? (
              <Typography variant="body2" color="text.secondary" sx={{ fontStyle: "italic" }}>
                {t("noInvites")}
              </Typography>
            ) : (
              <List dense disablePadding>
                {invites.map((inv) => (
                  <ListItem key={inv.id} disableGutters>
                    <ListItemText
                      primary={inv.name}
                      secondary={inv.email}
                    />
                    <ListItemSecondaryAction>
                      <IconButton edge="end" size="small" onClick={() => handleRemoveInvite(inv.userId)}>
                        <DeleteIcon fontSize="small" />
                      </IconButton>
                    </ListItemSecondaryAction>
                  </ListItem>
                ))}
              </List>
            )}
          </Stack>
        </SectionCard>
      )}

      {/* ── Banned users (owner only) ── */}
      {isOwner && (
        <SectionCard title={t("bannedUsers")} icon={<BlockIcon color="action" />}>
          <BannedUsersSection eventId={eventId} />
        </SectionCard>
      )}

      {/* ── Event Admins ── */}
      {isOwner && (
        <SectionCard title={t("eventAdmins")} icon={<GroupIcon color="action" />}>
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary">
              {t("eventAdminsDesc")}
            </Typography>
            <Stack direction="row" spacing={1} alignItems="center">
              <Autocomplete<AdminCandidate, false, false, true>
                freeSolo
                size="small"
                options={adminCandidates}
                getOptionLabel={(option) =>
                  typeof option === "string" ? option : option.name
                }
                filterOptions={(options) => options}
                isOptionEqualToValue={(a, b) => typeof a !== "string" && typeof b !== "string" && a.userId === b.userId && a.source === b.source}
                value={null}
                inputValue={adminSearchInput}
                onInputChange={(_, value, reason) => {
                  if (reason === "reset") return;
                  setAdminSearchInput(value);
                  setAdminError(null);
                }}
                onChange={(_, value) => {
                  if (!value || typeof value === "string") return;
                  handleAddAdmin(value);
                }}
                renderOption={(props, option) => {
                  const { key, ...otherProps } = props as React.HTMLAttributes<HTMLLIElement> & { key: string };
                  if (option.source === "invite") {
                    return (
                      <li key={key} {...otherProps} style={{ minHeight: 40, fontStyle: "italic", display: "flex", alignItems: "center", gap: 8 }}>
                        <EmailIcon fontSize="small" color="action" />
                        {t("adminInviteEmail").replace("{email}", option.email)}
                      </li>
                    );
                  }
                  return (
                    <li key={key} {...otherProps} style={{ minHeight: 40, display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" }}>
                      <span>{option.name}</span>
                      <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                        {option.source === "email" && (
                          <Chip label={t("adminEmailBadge")} size="small" color="info" variant="outlined" sx={{ fontSize: "0.65rem", height: 20 }} />
                        )}
                        {option.source === "player" && (
                          <Chip label={t("adminPlayerBadge")} size="small" color="success" variant="outlined" sx={{ fontSize: "0.65rem", height: 20 }} />
                        )}
                        <span style={{ color: "gray", fontSize: "0.75rem", marginLeft: 4 }}>{option.email}</span>
                      </span>
                    </li>
                  );
                }}
                renderInput={(params) => (
                  <TextField
                    {...params}
                    placeholder={t("adminSearchPlaceholder")}
                    error={!!adminError}
                    helperText={adminError}
                  />
                )}
                noOptionsText={t("noSuggestions")}
                sx={{ flexGrow: 1 }}
              />
            </Stack>
            {admins.length === 0 ? (
              <Typography variant="body2" color="text.secondary" sx={{ fontStyle: "italic" }}>
                {t("noAdmins")}
              </Typography>
            ) : (
              <List dense disablePadding>
                {admins.map((adm) => (
                  <ListItem key={adm.id} disableGutters>
                    <ListItemText
                      primary={adm.name}
                      secondary={adm.email}
                    />
                    <ListItemSecondaryAction>
                      <IconButton edge="end" size="small" onClick={() => handleRemoveAdmin(adm.userId)}>
                        <DeleteIcon fontSize="small" />
                      </IconButton>
                    </ListItemSecondaryAction>
                  </ListItem>
                ))}
              </List>
            )}
          </Stack>
        </SectionCard>
      )}

      {/* ── Integrations ── */}
      <SectionCard title={t("integrations")} icon={<IntegrationInstructionsIcon color="action" />}>
        <WebhookSettings eventId={eventId} disabled={!canEdit} canEdit={canEdit} />
      </SectionCard>

      {/* ── Archive ── */}
      {isOwner && (
        <SectionCard title={t("archiveEvent")} icon={<ArchiveIcon color="action" />}>
          <Stack spacing={1}>
            <Typography variant="body2" color="text.secondary">
              {t("archiveEventDesc")}
            </Typography>
            {event.archivedAt && (
              <Chip label={t("archivedBadge")} color="warning" size="small" sx={{ alignSelf: "flex-start" }} />
            )}
            <Button
              variant="outlined"
              color={event.archivedAt ? "primary" : "warning"}
              size="small"
              startIcon={event.archivedAt ? <UnarchiveIcon /> : <ArchiveIcon />}
              onClick={handleArchiveToggle}
              sx={{ alignSelf: "flex-start" }}
            >
              {event.archivedAt ? t("unarchiveEventBtn") : t("archiveEventBtn")}
            </Button>
          </Stack>
        </SectionCard>
      )}

      {/* ── Ownership ── */}
      {isOwner && (
        <SectionCard title={t("ownerBadge")} icon={<StarIcon color="action" />}>
          <Stack spacing={1}>
            <Typography variant="body2" color="text.secondary">
              {t("relinquishOwnershipDesc")}
            </Typography>
            <Button
              variant="outlined"
              color="warning"
              size="small"
              startIcon={<LogoutIcon />}
              onClick={handleRelinquish}
              sx={{ alignSelf: "flex-start" }}
            >
              {t("relinquishOwnership")}
            </Button>
          </Stack>
        </SectionCard>
      )}
    </Stack>
      </ResponsiveLayout>
    </ThemeModeProvider>
  );
}
