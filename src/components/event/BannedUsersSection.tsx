import { useEffect, useState } from "react";
import {
  Stack, Typography, TextField, Button, List, ListItem, ListItemText,
  ListItemSecondaryAction, Snackbar,
} from "@mui/material";
import BlockIcon from "@mui/icons-material/Block";
import { useT } from "~/lib/useT";
import { ApiError, apiRequest } from "~/lib/api/client";

interface BanRow {
  id: string;
  userId: string;
  name: string;
  email: string;
}

/**
 * Owner-managed event ban list: ban by email, list current bans, unban.
 * Server enforcement lives in eventAuthz.isBannedFromEvent.
 */
export function BannedUsersSection({ eventId }: { eventId: string }) {
  const t = useT();
  const [bans, setBans] = useState<BanRow[]>([]);
  const [banEmail, setBanEmail] = useState("");
  const [banError, setBanError] = useState<string | null>(null);
  const [snackbar, setSnackbar] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiRequest("GET /api/events/{id}/access/bans", { params: { id: eventId } })
      .then((data) => {
        if (!cancelled && Array.isArray(data)) setBans(data as BanRow[]);
      })
      .catch(() => { /* list simply stays empty */ });
    return () => { cancelled = true; };
  }, [eventId]);

  const handleAddBan = async () => {
    setBanError(null);
    if (!banEmail.trim()) return;
    try {
      const ban = (await apiRequest("POST /api/events/{id}/access/bans", {
        params: { id: eventId },
        body: { email: banEmail.trim() },
      })) as BanRow;
      setBans((prev) => [...prev.filter((b) => b.userId !== ban.userId), ban]);
      setBanEmail("");
      setSnackbar(t("userBanned"));
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setBanError(t("userNotFound"));
      else if (err instanceof ApiError && err.status === 400) setBanError(t("cannotBanOwner"));
      else setBanError(err instanceof Error ? err.message : t("prioritySettingsError"));
    }
  };

  const handleRemoveBan = async (userId: string) => {
    try {
      await apiRequest("DELETE /api/events/{id}/access/bans", {
        params: { id: eventId },
        body: { userId },
      });
      setBans((prev) => prev.filter((b) => b.userId !== userId));
      setSnackbar(t("userUnbanned"));
    } catch { /* a rejected unban leaves the ban in place */ }
  };

  return (
    <>
      <Stack spacing={2}>
        <Typography variant="body2" color="text.secondary">
          {t("bannedUsersDesc")}
        </Typography>
        <Stack direction="row" spacing={1} alignItems="center">
          <TextField
            size="small"
            type="email"
            placeholder={t("banByEmail")}
            value={banEmail}
            onChange={(e) => { setBanEmail(e.target.value); setBanError(null); }}
            error={!!banError}
            helperText={banError}
            sx={{ flexGrow: 1 }}
          />
          <Button
            size="small"
            variant="outlined"
            color="error"
            startIcon={<BlockIcon />}
            onClick={handleAddBan}
            disabled={!banEmail.trim()}
          >
            {t("banUser")}
          </Button>
        </Stack>
        {bans.length === 0 ? (
          <Typography variant="body2" color="text.secondary" sx={{ fontStyle: "italic" }}>
            {t("noBannedUsers")}
          </Typography>
        ) : (
          <List dense disablePadding>
            {bans.map((ban) => (
              <ListItem key={ban.id} disableGutters>
                <ListItemText primary={ban.name} secondary={ban.email} />
                <ListItemSecondaryAction>
                  <Button size="small" color="inherit" onClick={() => handleRemoveBan(ban.userId)}>
                    {t("unbanUser")}
                  </Button>
                </ListItemSecondaryAction>
              </ListItem>
            ))}
          </List>
        )}
      </Stack>
      <Snackbar
        open={!!snackbar}
        message={snackbar}
        autoHideDuration={2500}
        onClose={() => setSnackbar(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      />
    </>
  );
}
