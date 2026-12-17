import { useEffect, useMemo, useState } from "react";
import {
  Alert, Box, Button, Card, CardContent, Chip, CircularProgress, Container, Stack, TextField, ToggleButton,
  ToggleButtonGroup, Typography,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import { ThemeModeProvider } from "./ThemeModeProvider";
import { ResponsiveLayout } from "./ResponsiveLayout";
import { useLocale } from "~/lib/useT";
import type { Locale, TFunction } from "~/lib/i18n";
import { ApiError, apiErrorMessage, apiRequest } from "~/lib/api/client";
import { SEASON_RANKINGS_REQUIRED_CODE } from "~/lib/seasonCadence";
import { formatDateInTz } from "~/lib/timezones";

interface SeasonSummary {
  id: string;
  name: string;
  status: string;
  registrationOpensAt: string;
  registrationClosesAt: string;
  memberCount: number;
}

const TERMINAL_STATUSES = new Set(["completed", "cancelled"]);

/**
 * A Season window is a UTC calendar day (ADR 0059), the same day the detail
 * page shows through `value.slice(0, 10)` and Android prints. Formatting it in
 * the browser's zone moved both boundaries a day earlier west of UTC, so pin
 * UTC and use the app locale instead of the browser's.
 */
function formatSeasonDay(iso: string, locale: Locale): string {
  return formatDateInTz(new Date(iso), locale, "UTC", { dateStyle: "medium" });
}

/** The rankings refusal has a stable code; the visible copy is ours, not the API's. */
function writeErrorMessage(reason: unknown, t: TFunction): string {
  if (reason instanceof ApiError) {
    const payload = reason.payload;
    if (payload && typeof payload === "object" && "code" in payload
      && (payload as { code?: unknown }).code === SEASON_RANKINGS_REQUIRED_CODE) {
      return t("seasonRequiresRankings");
    }
  }
  return apiErrorMessage(reason, t("somethingWentWrong"));
}

/** "manual" is the UI's word for no cadence (the API's `null`). */
const CADENCE_CHOICES = ["manual", "quarterly", "yearly", "portuguese-league"] as const;
type CadenceChoice = (typeof CADENCE_CHOICES)[number];

export default function SeasonListPage({ eventId }: { eventId: string }) {
  const { locale, t } = useLocale();
  const [seasons, setSeasons] = useState<SeasonSummary[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [cadence, setCadence] = useState<CadenceChoice>("manual");
  const [savingCadence, setSavingCadence] = useState(false);
  const [locked, setLocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cadenceError, setCadenceError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [opensAt, setOpensAt] = useState("");
  const [closesAt, setClosesAt] = useState("");
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadSeasons = () => {
    const controller = new AbortController();
    apiRequest("GET /api/events/{id}/seasons", {
      params: { id: eventId },
      init: { signal: controller.signal },
    })
      .then((payload) => {
        const data = payload as {
          locked?: boolean; seasons?: SeasonSummary[]; canManage?: boolean; seasonCadence?: Exclude<CadenceChoice, "manual"> | null;
        };
        if (data.locked) {
          setLocked(true);
          return;
        }
        setSeasons(Array.isArray(data.seasons) ? data.seasons : []);
        setCanManage(!!data.canManage);
        setCadence(data.seasonCadence ?? "manual");
      })
      .catch((fetchError: unknown) => {
        if (controller.signal.aborted) return;
        setError(fetchError instanceof ApiError
          ? apiErrorMessage(fetchError, t("somethingWentWrong"))
          : fetchError instanceof Error ? fetchError.message : t("somethingWentWrong"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return controller;
  };

  useEffect(() => {
    const controller = loadSeasons();
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps, @eslint-react/exhaustive-deps
  }, [eventId]);

  const createSeason = async () => {
    setCreating(true);
    setFormError(null);
    try {
      await apiRequest("POST /api/events/{id}/seasons", {
        params: { id: eventId },
        body: {
          name: name.trim(),
          registrationOpensAt: opensAt ? new Date(opensAt).toISOString() : "",
          registrationClosesAt: closesAt ? new Date(closesAt).toISOString() : "",
        },
      });
      setShowForm(false);
      setName(""); setOpensAt(""); setClosesAt("");
      setLoading(true);
      loadSeasons();
    } catch (requestError) {
      setFormError(writeErrorMessage(requestError, t));
    } finally {
      setCreating(false);
    }
  };

  const chooseCadence = async (choice: CadenceChoice) => {
    setSavingCadence(true);
    setCadenceError(null);
    try {
      await apiRequest("PUT /api/events/{id}/season-cadence", {
        params: { id: eventId },
        body: { cadence: choice === "manual" ? null : choice },
      });
      setCadence(choice);
      setShowForm(false);
      loadSeasons();
    } catch (requestError) {
      // A refused pick is not a failed read: keep the card, the form and the
      // Season lists on screen, and leave the toggle at the server's cadence.
      setCadenceError(writeErrorMessage(requestError, t));
    } finally {
      setSavingCadence(false);
    }
  };

  const cadenceLabel = (choice: CadenceChoice) => ({
    manual: t("seasonCadenceManual"),
    quarterly: t("seasonCadenceQuarterly"),
    yearly: t("seasonCadenceYearly"),
    "portuguese-league": t("seasonCadenceLeague"),
  }[choice]);
  const cadenceHint = (choice: CadenceChoice) => ({
    manual: t("seasonCadenceManualHint"),
    quarterly: t("seasonCadenceQuarterlyHint"),
    yearly: t("seasonCadenceYearlyHint"),
    "portuguese-league": t("seasonCadenceLeagueHint"),
  }[choice]);

  const canSubmit = name.trim().length > 0 && !!opensAt && !!closesAt && closesAt > opensAt;

  const currentSeasons = useMemo(() => seasons.filter((season) => !TERMINAL_STATUSES.has(season.status)), [seasons]);
  const pastSeasons = useMemo(() => seasons.filter((season) => TERMINAL_STATUSES.has(season.status)), [seasons]);
  const statusLabel = (status: string) => ({
    registration: t("seasonStatusRegistration"),
    active: t("seasonStatusActive"),
    review: t("seasonStatusReview"),
    completed: t("seasonStatusCompleted"),
    cancelled: t("seasonStatusCancelled"),
  }[status] ?? status);

  const renderSeason = (season: SeasonSummary) => (
    <Card
      key={season.id}
      component="a"
      href={`/events/${eventId}/seasons/${season.id}`}
      variant="outlined"
      sx={{ textDecoration: "none", color: "inherit", "&:hover": { borderColor: "primary.main" } }}
    >
      <CardContent>
        <Stack direction="row" spacing={2} sx={{ alignItems: "center", justifyContent: "space-between" }}>
          <Typography variant="h6" component="h3">{season.name}</Typography>
          <Stack spacing={0.5} sx={{ alignItems: "flex-end" }}>
            <Chip size="small" label={statusLabel(season.status)} />
            <Typography variant="body2" color="text.secondary">
              {[season.registrationOpensAt
                ? `${formatSeasonDay(season.registrationOpensAt, locale)} – ${formatSeasonDay(season.registrationClosesAt, locale)}`
                : null,
                t("seasonMemberCount", { n: season.memberCount })].filter(Boolean).join(" · ")}
            </Typography>
          </Stack>
        </Stack>
      </CardContent>
    </Card>
  );

  return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Container maxWidth="md" sx={{ py: { xs: 2, sm: 4 } }}>
          <Stack spacing={3}>
            <Box sx={{ display: "flex" }}>
              <Button variant="outlined" size="small" startIcon={<ArrowBackIcon />} href={`/events/${eventId}`}>
                {t("backToGame")}
              </Button>
            </Box>
            <BoxHeader title={t("seasons")} description={t("seasonHistoryDescription")} />
            {!loading && !error && !locked && canManage && (
              <>
                <Card variant="outlined">
                  <CardContent>
                    <Stack spacing={1.5}>
                      <Typography variant="h6" component="h2">{t("seasonCadenceTitle")}</Typography>
                      <Typography variant="body2" color="text.secondary">{t("seasonCadenceDescription")}</Typography>
                      <ToggleButtonGroup
                        exclusive
                        size="small"
                        color="primary"
                        value={cadence}
                        disabled={savingCadence}
                        aria-label={t("seasonCadenceTitle")}
                        onChange={(_, choice: CadenceChoice | null) => { if (choice && choice !== cadence) void chooseCadence(choice); }}
                        sx={{ flexWrap: "wrap" }}
                      >
                        {CADENCE_CHOICES.map((choice) => (
                          <ToggleButton key={choice} value={choice}>{cadenceLabel(choice)}</ToggleButton>
                        ))}
                      </ToggleButtonGroup>
                      {cadenceError && (
                        <Alert severity="error" onClose={() => setCadenceError(null)}>{cadenceError}</Alert>
                      )}
                      <Typography variant="body2" color="text.secondary">{cadenceHint(cadence)}</Typography>
                    </Stack>
                  </CardContent>
                </Card>
                {cadence === "manual" && !showForm && (
                  <Button variant="contained" startIcon={<AddIcon />} onClick={() => { setShowForm(true); setFormError(null); }} sx={{ alignSelf: "flex-start" }}>
                    {t("startNewSeason")}
                  </Button>
                )}
                {cadence === "manual" && showForm && (
                  <Card variant="outlined">
                    <CardContent>
                      <Stack spacing={2}>
                        <Typography variant="h6">{t("startNewSeason")}</Typography>
                        <Typography variant="body2" color="text.secondary">{t("seasonPeriodHint")}</Typography>
                        {formError && <Alert severity="error" onClose={() => setFormError(null)}>{formError}</Alert>}
                        <TextField
                          label={t("seasonNameLabel")} value={name}
                          onChange={(event) => setName(event.target.value)}
                          fullWidth size="small" slotProps={{ htmlInput: { maxLength: 100 } }}
                        />
                        <Stack direction={{ xs: "column", sm: "row" }} spacing={2}>
                          <TextField
                            type="date" label={t("registrationOpensAt")} value={opensAt}
                            onChange={(event) => setOpensAt(event.target.value)}
                            slotProps={{ inputLabel: { shrink: true } }} fullWidth size="small"
                          />
                          <TextField
                            type="date" label={t("registrationClosesAt")} value={closesAt}
                            onChange={(event) => setClosesAt(event.target.value)}
                            slotProps={{ inputLabel: { shrink: true } }} fullWidth size="small"
                          />
                        </Stack>
                        <Stack direction="row" spacing={1} sx={{ justifyContent: "flex-end" }}>
                          <Button onClick={() => { setShowForm(false); setFormError(null); }} disabled={creating}>{t("cancel")}</Button>
                          <Button variant="contained" onClick={() => void createSeason()} disabled={creating || !canSubmit}>
                            {creating ? t("creating") : t("createSeason")}
                          </Button>
                        </Stack>
                      </Stack>
                    </CardContent>
                  </Card>
                )}
              </>
            )}
            {loading && <Container sx={{ textAlign: "center" }}><CircularProgress /></Container>}
            {error && <Alert severity="error">{error}</Alert>}
            {!loading && !error && locked && <Alert severity="info">{t("eventLocked")}</Alert>}
            {!loading && !error && !locked && seasons.length === 0 && <Alert severity="info">{t("noSeasons")}</Alert>}
            {!loading && !error && !locked && currentSeasons.length > 0 && (
              <Stack spacing={1.5}>
                <Typography variant="h5" component="h2">{t("currentSeasons")}</Typography>
                {currentSeasons.map(renderSeason)}
              </Stack>
            )}
            {!loading && !error && !locked && pastSeasons.length > 0 && (
              <Stack spacing={1.5}>
                <Typography variant="h5" component="h2">{t("pastSeasons")}</Typography>
                {pastSeasons.map(renderSeason)}
              </Stack>
            )}
          </Stack>
        </Container>
      </ResponsiveLayout>
    </ThemeModeProvider>
  );
}

function BoxHeader({ title, description }: { title: string; description: string }) {
  return (
    <Stack spacing={0.5}>
      <Typography variant="h4" component="h1" fontWeight={700}>{title}</Typography>
      <Typography color="text.secondary">{description}</Typography>
    </Stack>
  );
}
