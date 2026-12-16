import { useEffect, useState } from "react";
import {
  Alert, Box, Button, Chip, CircularProgress, Container, FormControlLabel, Paper, Stack, Switch, Typography,
} from "@mui/material";
import { ThemeModeProvider } from "./ThemeModeProvider";
import { ResponsiveLayout } from "./ResponsiveLayout";
import { useT } from "~/lib/useT";
import { useSession } from "~/lib/auth.client";
import { apiRequest } from "~/lib/api/client";
import type { FeatureFlag, LabFeatureFlagInfo } from "~/lib/featureFlags";

const FLAG_COPY: Record<FeatureFlag, { label: string; description: string }> = {
  playerHome: {
    label: "adminFlagPlayerHome",
    description: "adminFlagPlayerHomeDesc",
  },
  multiGroupJourney: {
    label: "adminFlagMultiGroupJourney",
    description: "adminFlagMultiGroupJourneyDesc",
  },
};

export default function LabFeaturesPage() {
  const t = useT();
  const { data: session, isPending: sessionLoading } = useSession();
  const [flags, setFlags] = useState<LabFeatureFlagInfo[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<FeatureFlag | null>(null);
  const [error, setError] = useState<"load" | "save" | null>(null);

  useEffect(() => {
    if (!session?.user) return;
    apiRequest("GET /api/me/lab-features")
      .then((data) => {
        const body = data as { flags: LabFeatureFlagInfo[] };
        setFlags(body.flags);
      })
      .catch(() => setError("load"))
      .finally(() => setLoading(false));
  }, [session?.user]);

  const toggle = async (name: FeatureFlag, enabled: boolean) => {
    const previous = flags;
    setFlags((current) => current?.map((flag) => flag.name === name ? { ...flag, enabled, userEnabled: enabled } : flag) ?? current);
    setSaving(name);
    setError(null);
    try {
      const data = (await apiRequest("PUT /api/me/lab-features", {
        body: { name, enabled },
      })) as { flag: LabFeatureFlagInfo };
      setFlags((current) => current?.map((flag) => flag.name === name ? data.flag : flag) ?? current);
    } catch {
      setFlags(previous);
      setError("save");
    } finally {
      setSaving(null);
    }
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

  return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Container maxWidth="md" sx={{ py: 4 }}>
          <Stack spacing={3}>
            <Box>
              <Typography component="h1" variant="h4" fontWeight={700}>{t("labFeaturesTitle")}</Typography>
              <Typography variant="body2" color="text.secondary">{t("labFeaturesDesc")}</Typography>
            </Box>

            {error && (
              <Alert severity="error">
                {error === "load" ? t("labFeatureLoadError") : t("labFeatureSaveError")}
              </Alert>
            )}

            {loading ? (
              <Box sx={{ display: "flex", justifyContent: "center", py: 4 }}><CircularProgress /></Box>
            ) : !flags ? null : (
              <Paper elevation={1} sx={{ p: 3 }}>
                <Stack spacing={2} divider={<Box sx={{ borderBottom: 1, borderColor: "divider" }} />}>
                  {flags.map((flag) => {
                    const copy = FLAG_COPY[flag.name];
                    const label = t(copy.label as Parameters<typeof t>[0]);
                    return (
                      <Box
                        key={flag.name}
                        sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 2 }}
                      >
                        <Box>
                          <Stack direction="row" spacing={1} alignItems="center" useFlexGap sx={{ flexWrap: "wrap" }}>
                            <Typography variant="subtitle1" fontWeight={600}>{label}</Typography>
                            {flag.globalEnabled && (
                              <Chip label={t("labFeatureEnabledForAll")} size="small" color="success" variant="outlined" />
                            )}
                          </Stack>
                          <Typography variant="body2" color="text.secondary">
                            {t(copy.description as Parameters<typeof t>[0])}
                          </Typography>
                        </Box>
                        <FormControlLabel
                          sx={{ m: 0, flexShrink: 0 }}
                          control={(
                            <Switch
                              slotProps={{ input: { "aria-label": label } }}
                              checked={flag.enabled}
                              onChange={(event) => toggle(flag.name, event.target.checked)}
                              disabled={saving === flag.name || flag.globalEnabled}
                            />
                          )}
                          label={flag.enabled ? t("adminFlagOn") : t("adminFlagOff")}
                        />
                      </Box>
                    );
                  })}
                </Stack>
              </Paper>
            )}
          </Stack>
        </Container>
      </ResponsiveLayout>
    </ThemeModeProvider>
  );
}
