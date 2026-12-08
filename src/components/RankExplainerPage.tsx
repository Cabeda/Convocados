/* eslint-disable @eslint-react/set-state-in-effect, react-hooks/set-state-in-effect -- Async server data initializes local state. */
import { useEffect, useMemo, useState } from "react";
import {
  Alert, Box, Button, Card, CardContent, Chip, CircularProgress, Container, IconButton, Stack, Typography, alpha,
} from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import { ThemeModeProvider } from "./ThemeModeProvider";
import { ResponsiveLayout } from "./ResponsiveLayout";
import { useT } from "~/lib/useT";
import { apiRequest } from "~/lib/api/client";
import { TIER_COLORS, TIER_NAMES, TIER_SHARES } from "~/lib/seasonRank";
import { TIE_BREAK_KEYS, TIE_BREAK_ORDER, type RankOutcome } from "~/lib/rankExplainer";
import type { TranslationKey } from "~/lib/i18n";
import type { SeasonRankPayload, SeasonRankPlayer } from "./SeasonRankTable";

function readNumber(value: string | null): number | null {
  if (value === null || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function readOutcome(value: string | null): RankOutcome | null {
  if (value === "1") return 1;
  if (value === "0.5") return 0.5;
  if (value === "0") return 0;
  return null;
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <Box sx={{ display: "flex", justifyContent: "space-between", gap: 2 }}>
      <Typography variant="body2" color="text.secondary">{label}</Typography>
      <Typography variant="body2" fontWeight={700} sx={{ fontVariantNumeric: "tabular-nums" }}>{value}</Typography>
    </Box>
  );
}

const rowDivider = <Box sx={{ borderTop: "1px dashed", borderColor: "divider" }} />;

/**
 * Per-event, in-app explainer for Season Rank (ADR 0058). Pre-filled from the query string (the
 * recap's "Ranking" link) so a shared URL reproduces what one game paid, and read from the
 * Season's own /rank payload so the cut-offs shown are the ones this Season actually uses.
 */
export default function RankExplainerPage({ eventId }: { eventId: string }) {
  const t = useT();
  const params = useMemo(
    () => (typeof window === "undefined" ? new URLSearchParams() : new URLSearchParams(window.location.search)),
    [],
  );

  const seasonId = params.get("seasonId");
  const rankParam = readNumber(params.get("rank")) ?? readNumber(params.get("after"));
  const deltaParam = readNumber(params.get("delta"));
  const outcomeParam = readOutcome(params.get("outcome"));

  const [rank, setRank] = useState<SeasonRankPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  // The Season's own numbers: cut-offs, expected games and the viewer's Place and Tier.
  useEffect(() => {
    if (!seasonId) return;
    const controller = new AbortController();
    setLoading(true);
    apiRequest("GET /api/events/{id}/seasons/{seasonId}/rank", {
      params: { id: eventId, seasonId },
      init: { signal: controller.signal },
    })
      .then((payload) => setRank(payload as unknown as SeasonRankPayload))
      .catch(() => { /* non-fatal: the rules still read without the Season's numbers */ })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [eventId, seasonId]);

  const viewer: SeasonRankPlayer | null = rank?.players?.find((p) => p.name === rank.youName) ?? null;
  const edges = Array.isArray(rank?.edges) && rank.edges.length > 0 ? rank.edges : null;
  const rpAfter = rankParam ?? viewer?.display ?? null;
  const backHref = seasonId ? `/events/${eventId}/seasons/${seasonId}` : `/events/${eventId}`;
  const sharedPlace = viewer ? (rank?.players ?? []).filter((p) => p.place === viewer.place).length > 1 : false;
  const sharesText = TIER_SHARES.map((share) => `${Math.round(share * 100)} %`).join(", ");

  const thisGame = [
    outcomeParam !== null
      ? { label: t("rankExplainerOutcome"), value: outcomeParam === 1 ? t("rankExplainerOutcomeWin") : outcomeParam === 0 ? t("rankExplainerOutcomeLoss") : t("rankExplainerOutcomeDraw") }
      : null,
    deltaParam !== null ? { label: t("rankExplainerDelta"), value: `${deltaParam > 0 ? "+" : ""}${deltaParam} RP` } : null,
    rpAfter !== null && (deltaParam !== null || outcomeParam !== null) ? { label: t("rankExplainerRankAfter"), value: `${rpAfter} RP` } : null,
  ].filter((row): row is { label: string; value: string } => row !== null);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard unavailable */ }
  };

  const order = TIE_BREAK_ORDER.map((key) => t(TIE_BREAK_KEYS[key].rule as TranslationKey));

  return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Container maxWidth="sm" sx={{ py: { xs: 2, sm: 4 } }}>
          <Stack spacing={3}>
            <Box>
              <Button variant="outlined" size="small" startIcon={<ArrowBackIcon />} href={backHref}>
                {seasonId ? t("backToSeasons") : t("backToGame")}
              </Button>
            </Box>

            <Box>
              <Typography variant="h4" component="h1" fontWeight={700}>{t("rankExplainerTitle")}</Typography>
              <Typography color="text.secondary" sx={{ mt: 0.5 }}>{t("rankExplainerIntro")}</Typography>
            </Box>

            {loading && <Box sx={{ textAlign: "center" }}><CircularProgress size={24} /></Box>}

            {thisGame.length > 0 && (
              <Card variant="outlined">
                <CardContent>
                  <Typography variant="subtitle1" component="h2" fontWeight={700} gutterBottom>{t("rankExplainerThisGameTitle")}</Typography>
                  <Stack divider={rowDivider} spacing={1}>
                    {thisGame.map((row) => <Row key={row.label} label={row.label} value={row.value} />)}
                  </Stack>
                </CardContent>
              </Card>
            )}

            {rank && viewer && (
              <Card variant="outlined">
                <CardContent>
                  <Typography variant="subtitle1" component="h2" fontWeight={700} gutterBottom>{t("rankExplainerStandingTitle")}</Typography>
                  <Stack divider={rowDivider} spacing={1}>
                    <Row label={t("seasonRankColPlace")} value={`${sharedPlace ? "=" : ""}${viewer.place}`} />
                    <Row label={t("seasonRankColRp")} value={String(viewer.display)} />
                    <Row label={t("seasonRankTier")} value={viewer.tierName ?? TIER_NAMES[viewer.tier] ?? ""} />
                    <Row label={t("seasonRankColPlayed")} value={String(viewer.games)} />
                  </Stack>
                  {edges && (
                    <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1.5 }}>
                      {edges[viewer.tier + 1] === undefined
                        ? t("seasonRankTopTier")
                        : t("seasonRankToNext", { n: Math.max(0, edges[viewer.tier + 1] - viewer.display), tier: TIER_NAMES[viewer.tier + 1] })}
                    </Typography>
                  )}
                </CardContent>
              </Card>
            )}

            {rank && edges && (
              <Card variant="outlined">
                <CardContent>
                  <Typography variant="subtitle1" component="h2" fontWeight={700} gutterBottom>{t("rankExplainerCutoffsTitle")}</Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                    {t("rankExplainerCutoffsIntro", { games: rank.expectedGames, max: rank.maxPoints })}
                  </Typography>
                  <Box component="ul" sx={{ listStyle: "none", m: 0, p: 0 }}>
                    {edges.map((from, tier) => {
                      const next = edges[tier + 1];
                      const mine = viewer?.tier === tier;
                      return (
                        <Box
                          component="li"
                          key={TIER_NAMES[tier] ?? `tier-${from}`}
                          sx={{ display: "flex", alignItems: "center", gap: 1, py: 0.5, px: 1, borderRadius: 1, bgcolor: mine ? alpha(TIER_COLORS[tier], 0.14) : undefined }}
                        >
                          <Chip size="small" label={TIER_NAMES[tier]} sx={{ fontWeight: 700, color: TIER_COLORS[tier], bgcolor: alpha(TIER_COLORS[tier], 0.14), border: `1px solid ${alpha(TIER_COLORS[tier], 0.45)}` }} />
                          <Typography variant="body2" sx={{ flex: 1, fontVariantNumeric: "tabular-nums" }}>
                            {next === undefined ? t("rankExplainerCutoffOpen", { from }) : t("rankExplainerCutoffRange", { from, to: next - 1 })}
                          </Typography>
                          {mine && <Typography variant="caption" fontWeight={700}>{t("rankExplainerYouAreHere")}</Typography>}
                        </Box>
                      );
                    })}
                  </Box>
                </CardContent>
              </Card>
            )}

            <Card variant="outlined">
              <CardContent>
                <Typography id="rank-order-title" variant="subtitle1" component="h2" fontWeight={700} gutterBottom>{t("rankExplainerOrderTitle")}</Typography>
                <Typography variant="body2" color="text.secondary">{t("rankExplainerOrderIntro")}</Typography>
                <Box component="ol" aria-labelledby="rank-order-title" sx={{ mt: 1, mb: 0, pl: 2.5, typography: "body2" }}>
                  {order.map((line) => <li key={line}>{line}</li>)}
                </Box>
              </CardContent>
            </Card>

            <Card variant="outlined">
              <CardContent>
                <Typography variant="subtitle1" component="h2" fontWeight={700} gutterBottom>{t("rankExplainerScaleTitle")}</Typography>
                <Typography variant="body2">{t("rankExplainerScaleBody", { shares: sharesText })}</Typography>
              </CardContent>
            </Card>

            <Card variant="outlined">
              <CardContent>
                <Typography variant="body2">{t("rankExplainerShareNote")}</Typography>
                <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 1 }}>
                  <Typography variant="caption" sx={{ fontFamily: "ui-monospace, monospace", flex: 1, wordBreak: "break-all" }}>
                    {typeof window !== "undefined" ? window.location.href : ""}
                  </Typography>
                  <IconButton size="small" onClick={copyLink} aria-label={t("copyLink")}>
                    <ContentCopyIcon fontSize="small" />
                  </IconButton>
                </Box>
                {copied && <Alert severity="success" sx={{ mt: 1 }}>{t("linkCopied")}</Alert>}
              </CardContent>
            </Card>
          </Stack>
        </Container>
      </ResponsiveLayout>
    </ThemeModeProvider>
  );
}
