import { useState, useEffect } from "react";
import {
  Paper, Typography, Stack, Switch, FormControlLabel,
  Divider, Snackbar, CircularProgress, TextField,
} from "@mui/material";
import NotificationsIcon from "@mui/icons-material/Notifications";
import { useT } from "~/lib/useT";
import { detectTimezone } from "~/lib/timezones";
import { DEFAULTS } from "~/lib/notificationPrefsDefaults";
import { DevicePushSection } from "~/components/DevicePushSection";
import { apiRequest } from "~/lib/api/client";

type Prefs = typeof DEFAULTS;

export function NotificationSettingsSection() {
  const t = useT();
  const [prefs, setPrefs] = useState<Prefs>(DEFAULTS);
  const [digestTime, setDigestTime] = useState("09:00");
  // The last value the server acknowledged. The edited value lives in
  // `digestTime`, so comparing against it would always be a no-op.
  const [savedDigestTime, setSavedDigestTime] = useState("09:00");
  // The zone the saved digestTime is expressed in, as the server last
  // acknowledged it. digestTime is this browser's wall clock, so the zone it
  // was picked in has to travel with it or the server reads it as its own time.
  const [savedDigestTimezone, setSavedDigestTimezone] = useState<string | null>(null);
  const [savingDigestTime, setSavingDigestTime] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [snackbar, setSnackbar] = useState<string | null>(null);

  useEffect(() => {
    apiRequest("GET /api/me/notification-preferences")
      .then((body) => {
        const merged: Prefs = { ...DEFAULTS };
        for (const key of Object.keys(DEFAULTS) as (keyof Prefs)[]) {
          const value = body[key];
          if (typeof value === "boolean") merged[key] = value;
        }
        if (typeof body.digestTime === "string") {
          setDigestTime(body.digestTime);
          setSavedDigestTime(body.digestTime);
        }
        if (typeof body.digestTimezone === "string") {
          setSavedDigestTimezone(body.digestTimezone);
        }
        setPrefs(merged);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const toggle = async (field: keyof Prefs) => {
    const newValue = !prefs[field];
    const updated = { ...prefs, [field]: newValue };
    setPrefs(updated);
    setSaving(true);
    try {
      // Switching the digest on captures the zone even if the user never
      // touches the time field — otherwise the default 09:00 is read on the
      // server's clock. Toggling anything else leaves both digest fields be.
      if (field === "digestMode" && newValue) {
        const digestTimezone = detectTimezone();
        await apiRequest("PUT /api/me/notification-preferences", {
          body: { digestMode: true, digestTimezone },
        });
        setSavedDigestTimezone(digestTimezone);
      } else {
        await apiRequest("PUT /api/me/notification-preferences", {
          body: { [field]: newValue },
        });
      }
      setSnackbar(t("notificationsSaved"));
    } catch {
      setPrefs(prefs);
      setSnackbar(t("notificationsSaveError"));
    } finally {
      setSaving(false);
    }
  };

  const saveDigestTime = async (value: string) => {
    // The zone travels with the time: re-saving the same wall clock from a
    // new zone (travel, a second device) must still update where it applies.
    const digestTimezone = detectTimezone();
    if (value === savedDigestTime && digestTimezone === savedDigestTimezone) return;
    const previous = savedDigestTime;
    setSavingDigestTime(true);
    try {
      await apiRequest("PUT /api/me/notification-preferences", { body: { digestTime: value, digestTimezone } });
      setSavedDigestTime(value);
      setSavedDigestTimezone(digestTimezone);
      setSnackbar(t("notificationsSaved"));
    } catch {
      setDigestTime(previous);
      setSnackbar(t("notificationsSaveError"));
    } finally { setSavingDigestTime(false); }
  };

  if (loading) {
    return (
      <Paper elevation={2} sx={{ borderRadius: 3, p: { xs: 2, sm: 3 }, display: "flex", justifyContent: "center" }}>
        <CircularProgress size={24} />
      </Paper>
    );
  }

  return (
    <>
      <Paper elevation={2} sx={{ borderRadius: 3, p: { xs: 2, sm: 3 } }}>
        <Stack spacing={2}>
          <Stack direction="row" alignItems="center" spacing={1}>
            <NotificationsIcon fontSize="small" color="action" />
            <Typography variant="h6" fontWeight={600}>{t("notificationSettings")}</Typography>
          </Stack>
          <Typography variant="body2" color="text.secondary">{t("notificationSettingsDesc")}</Typography>

          <DevicePushSection />

          {/* Global toggles */}
          <Stack spacing={0.5}>
            <FormControlLabel
              control={<Switch checked={prefs.emailEnabled} onChange={() => toggle("emailEnabled")} disabled={saving} />}
              label={t("emailNotifications")}
            />
            <FormControlLabel
              control={<Switch checked={prefs.pushEnabled} onChange={() => toggle("pushEnabled")} disabled={saving} />}
              label={t("pushNotifications")}
            />
          </Stack>

          <Divider />

          {/* Game invites */}
          <Typography variant="subtitle2" fontWeight={600}>{t("gameInvites")}</Typography>
          <Stack spacing={0.5} sx={{ pl: 1 }}>
            <FormControlLabel
              control={<Switch checked={prefs.invitesEnabled} onChange={() => toggle("invitesEnabled")} disabled={saving} size="small" />}
              label={t("receiveGameInvites")}
            />
            <FormControlLabel
              control={<Switch checked={prefs.gameInviteEmail} onChange={() => toggle("gameInviteEmail")} disabled={saving || !prefs.emailEnabled} size="small" />}
              label={t("emailNotifications")}
            />
            <FormControlLabel
              control={<Switch checked={prefs.gameInvitePush} onChange={() => toggle("gameInvitePush")} disabled={saving || !prefs.pushEnabled} size="small" />}
              label={t("pushNotifications")}
            />
          </Stack>

          {/* Player activity */}
          <Typography variant="subtitle2" fontWeight={600}>{t("playerActivity")}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ pl: 1, mt: -1 }}>{t("playerActivityDesc")}</Typography>
          <Stack spacing={0.5} sx={{ pl: 1 }}>
            <FormControlLabel
              control={<Switch checked={prefs.playerActivityPush} onChange={() => toggle("playerActivityPush")} disabled={saving || !prefs.pushEnabled} size="small" />}
              label={t("pushNotifications")}
            />
          </Stack>

          {/* Event detail changes */}
          <Typography variant="subtitle2" fontWeight={600}>{t("eventDetails")}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ pl: 1, mt: -1 }}>{t("eventDetailsDesc")}</Typography>
          <Stack spacing={0.5} sx={{ pl: 1 }}>
            <FormControlLabel
              control={<Switch checked={prefs.eventDetailsPush} onChange={() => toggle("eventDetailsPush")} disabled={saving || !prefs.pushEnabled} size="small" />}
              label={t("pushNotifications")}
            />
          </Stack>

          {/* Game reminders */}
          <Typography variant="subtitle2" fontWeight={600}>{t("gameReminders")}</Typography>
          <Stack spacing={0.5} sx={{ pl: 1 }}>
            <FormControlLabel
              control={<Switch checked={prefs.gameReminderEmail} onChange={() => toggle("gameReminderEmail")} disabled={saving || !prefs.emailEnabled} size="small" />}
              label={t("emailNotifications")}
            />
            <FormControlLabel
              control={<Switch checked={prefs.gameReminderPush} onChange={() => toggle("gameReminderPush")} disabled={saving || !prefs.pushEnabled} size="small" />}
              label={t("pushNotifications")}
            />
          </Stack>

          {/* Weekly summary */}
          <Typography variant="subtitle2" fontWeight={600}>{t("weeklySummary")}</Typography>
          <Stack spacing={0.5} sx={{ pl: 1 }}>
            <FormControlLabel
              control={<Switch checked={prefs.weeklySummaryEmail} onChange={() => toggle("weeklySummaryEmail")} disabled={saving || !prefs.emailEnabled} size="small" />}
              label={t("emailNotifications")}
            />
          </Stack>

          {/* Payment reminders */}
          <Typography variant="subtitle2" fontWeight={600}>{t("paymentReminders")}</Typography>
          <Stack spacing={0.5} sx={{ pl: 1 }}>
            <FormControlLabel
              control={<Switch checked={prefs.paymentReminderEmail} onChange={() => toggle("paymentReminderEmail")} disabled={saving || !prefs.emailEnabled} size="small" />}
              label={t("emailNotifications")}
            />
            <FormControlLabel
              control={<Switch checked={prefs.paymentReminderPush} onChange={() => toggle("paymentReminderPush")} disabled={saving || !prefs.pushEnabled} size="small" />}
              label={t("pushNotifications")}
            />
          </Stack>

          <Divider />

          {/* Reminder timing */}
          <Typography variant="subtitle2" fontWeight={600}>{t("reminderTiming")}</Typography>
          <Stack spacing={0.5} sx={{ pl: 1 }}>
            <FormControlLabel
              control={<Switch checked={prefs.reminder24h} onChange={() => toggle("reminder24h")} disabled={saving} size="small" />}
              label={t("reminder24hLabel")}
            />
            <FormControlLabel
              control={<Switch checked={prefs.reminder2h} onChange={() => toggle("reminder2h")} disabled={saving} size="small" />}
              label={t("reminder2hLabel")}
            />
            <FormControlLabel
              control={<Switch checked={prefs.reminder1h} onChange={() => toggle("reminder1h")} disabled={saving} size="small" />}
              label={t("reminder1hLabel")}
            />
          </Stack>

          <Divider />

          {/* Organizer digest (ADR 0018) */}
          <FormControlLabel
            control={<Switch checked={prefs.digestMode} onChange={() => toggle("digestMode")} disabled={saving || !prefs.pushEnabled} size="small" />}
            label={t("digestMode")}
          />
          <Typography variant="body2" color="text.secondary" sx={{ pl: 1, mt: -1 }}>
            {t("digestModeHint")}
          </Typography>
          {prefs.digestMode && (
            <TextField
              type="time" size="small" label={t("digestTime")} value={digestTime}
              onChange={(e) => setDigestTime(e.target.value)}
              onBlur={(e) => saveDigestTime(e.target.value)}
              disabled={savingDigestTime || !prefs.pushEnabled} sx={{ maxWidth: 180 }} slotProps={{ inputLabel: { shrink: true } }}
            />
          )}
        </Stack>
      </Paper>

      <Snackbar
        open={!!snackbar}
        autoHideDuration={3000}
        onClose={() => setSnackbar(null)}
        message={snackbar}
      />
    </>
  );
}
