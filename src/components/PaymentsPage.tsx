import { useState, useEffect, useCallback } from "react";
import {
  Container, Paper, Typography, Box, Stack, Button, Chip, Alert,
  Divider, List, ListItem, ListItemText, CircularProgress, Snackbar,
} from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import { useT } from "~/lib/useT";
import type { TranslationKey } from "~/lib/i18n";
import { formatMoney, formatShortDate, toCents } from "~/lib/money";
import { apiRequest, ApiError } from "~/lib/api/client";
import { PaymentConfigDialog } from "./PaymentConfigDialog";
import { ThemeModeProvider } from "./ThemeModeProvider";
import { ResponsiveLayout } from "./ResponsiveLayout";
import { CostSection } from "./CostSection";
import { PayerCard } from "./PayerCard";

const STATUS_LABEL: Record<string, TranslationKey> = {
  pending: "paymentsStatusPending",
  sent: "paymentsStatusSent",
  paid: "paymentsStatusPaid",
};

interface SettlementRow {
  eventPlayerId: string;
  name: string;
  amount: number;
  status: string;
  isPayer: boolean;
}

interface SettlementGame {
  gameId: string;
  dateTime: string;
  mode: "tracked" | "untracked";
  payerName: string | null;
  payerIsPlayer: boolean;
  viewerIsPayer: boolean;
  total: number;
  paidCount: number;
  debtorCount: number;
  debtorNames: string[];
  rows: SettlementRow[];
}

interface SettlementPerson {
  name: string;
  isPlayer: boolean;
  isPayer: boolean;
  owedToAmount: number;
  owedAmount: number;
  lines: Array<{ gameId: string; dateTime: string; amount: number; status: string; role: "debtor" | "payer" }>;
}

interface SettlementSummary {
  games: SettlementGame[];
  people: SettlementPerson[];
  currentGameId: string | null;
  viewerRole: "owner" | "admin" | "player";
  viewerEventPlayerId: string | null;
  activePlayerCount: number;
  maxPlayers: number;
  /** The Event's currency — the amounts below carry no symbol of their own. */
  currency: string;
  totals: { unsettledGames: number; totalOwed: number; totalOwedTo: number };
}

export default function PaymentsPage({ eventId }: { eventId: string }) {
  const t = useT();
  const [data, setData] = useState<SettlementSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [configGame, setConfigGame] = useState<SettlementGame | null>(null);
  const [undoBulk, setUndoBulk] = useState<{ gameId: string; eventPlayerIds: string[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData((await apiRequest("GET /api/events/{id}/payments/settlement", {
        params: { id: eventId },
      })) as SettlementSummary);
      setError(null);
    } catch (error) {
      setError(error instanceof ApiError && error.status === 401
        ? "signin"
        : error instanceof ApiError && error.status === 403 ? "forbidden" : "failed");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    load();
  }, [load]);

  // "Who collects?" on the event page lands here with ?collect=1: the question for the coming game opens once. The
  // settlement summary above never lists the coming game (it is for expenses already incurred), so the question is
  // answered by the payer card, which knows the coming game and whether the viewer may name its collector.
  const [askCollect, setAskCollect] = useState(
    () => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("collect") === "1",
  );
  useEffect(() => {
    if (!askCollect) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("collect");
    window.history.replaceState(null, "", url);
  }, [askCollect]);

  const runAction = async (run: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await run();
      await load();
      return true;
    } catch {
      setError("failed");
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <Container maxWidth="md" sx={{ py: 4, textAlign: "center" }}>
        <CircularProgress />
      </Container>
    );
  }

  if (error === "signin") {
    return (
      <Container maxWidth="md" sx={{ py: 4 }}>
        <Alert severity="info">{t("paymentsSignInRequired")}</Alert>
      </Container>
    );
  }

  if (error === "forbidden") {
    return (
      <ThemeModeProvider>
        <ResponsiveLayout>
          <Container maxWidth="md" sx={{ py: 4 }}>
            <Button size="small" startIcon={<ArrowBackIcon />} onClick={() => { window.location.href = `/events/${eventId}`; }} sx={{ mb: 1 }}>
              {t("backToGame")}
            </Button>
            <Alert severity="info">{t("paymentsPlayersOnly")}</Alert>
          </Container>
        </ResponsiveLayout>
      </ThemeModeProvider>
    );
  }

  const isManager = data?.viewerRole === "owner" || data?.viewerRole === "admin";

  return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Container maxWidth="md" sx={{ py: 4 }}>
          <Button size="small" startIcon={<ArrowBackIcon />} onClick={() => { window.location.href = `/events/${eventId}`; }} sx={{ mb: 1 }}>
            {t("backToGame")}
          </Button>
          <Typography variant="h5" gutterBottom>{t("paymentsPageTitle")}</Typography>
          <Typography variant="body2" color="text.secondary" gutterBottom>{t("paymentsIntro")}</Typography>

      {error === "failed" && (
        <Alert severity="error" sx={{ my: 2 }}>{t("paymentsFailed")}</Alert>
      )}

      {data && data.games.length === 0 && (
        <Alert severity="success" sx={{ my: 2 }}>{t("paymentsNoUnsettled")}</Alert>
      )}

      {/* ── Cost & payment methods (manager of price/methods) ──────── */}
      <CostSection eventId={eventId} isManager={data?.viewerRole === "owner" || data?.viewerRole === "admin"} maxPlayers={data?.maxPlayers ?? 0} />

      {/* ── Who is collecting: claim, take over, stand down (moved here from the event header) ── */}
      <Box sx={{ mt: 2 }}><PayerCard eventId={eventId} openChooser={askCollect} onChooserOpened={() => setAskCollect(false)} /></Box>

      {/* ── People rollup ─────────────────────────────────────────── */}
      {data && data.people.length > 0 && (
        <Paper sx={{ p: 2, mt: 2 }}>
          <Typography variant="h6">{t("paymentsToReceive")}</Typography>
          <List dense>
            {data.people.filter((p) => p.isPayer).map((p) => (
              <ListItem key={`r-${p.name}`} divider>
                <ListItemText
                  primary={t("paymentsIsOwed", { name: p.name, amount: formatMoney(toCents(p.owedToAmount), data.currency) })}
                  secondary={p.lines.length > 0 ? `${t("paymentsUnsettledGames")} · ${p.lines.length}` : ""}
                />
              </ListItem>
            ))}
          </List>
          <Divider sx={{ my: 1 }} />
          <Typography variant="h6">{t("paymentsToPay")}</Typography>
          <List dense>
            {data.people.filter((p) => !p.isPayer).map((p) => (
              <ListItem key={`d-${p.name}`} divider>
                <ListItemText
                  primary={t("paymentsOwes", { name: p.name, amount: formatMoney(toCents(p.owedAmount), data.currency) })}
                />
              </ListItem>
            ))}
          </List>
        </Paper>
      )}

      {/* ── Unsettled games ───────────────────────────────────────── */}
      {data && data.games.length > 0 && (
        <Paper sx={{ p: 2, mt: 2 }}>
          <Typography variant="h6">{t("paymentsUnsettledGames")}</Typography>
          <Stack spacing={2} sx={{ mt: 1 }}>
            {data.games.map((g) => (
              <Box key={g.gameId}>
                <Box display="flex" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1}>
                  <Typography variant="subtitle1">
                    {t("paymentsGameDate", { date: formatShortDate(g.dateTime) })}
                  </Typography>
                  <Box>
                    {isManager && (
                      <Button size="small" onClick={() => setConfigGame(g)}>
                        {t("paymentsConfigTitle")}
                      </Button>
                    )}
                    {(isManager || g.viewerIsPayer) && g.debtorCount > 0 && (
                      <Button
                        size="small"
                        variant="contained"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            if (isManager) {
                              const ids = g.rows
                                .filter((r) => r.status === "pending" || r.status === "sent")
                                .map((r) => r.eventPlayerId);
                              await apiRequest("PUT /api/events/{id}/payments/settlement/bulk", {
                                params: { id: eventId },
                                body: { gameId: g.gameId },
                              });
                              await load();
                              if (ids.length > 0) setUndoBulk({ gameId: g.gameId, eventPlayerIds: ids });
                            } else {
                              const res = (await apiRequest("POST /api/events/{id}/payments/payer-check-in/mark-all-paid", {
                                params: { id: eventId },
                                body: { gameId: g.gameId },
                              })) as { settledEventPlayerIds?: string[] };
                              await load();
                              const ids = Array.isArray(res?.settledEventPlayerIds) ? res.settledEventPlayerIds : [];
                              if (ids.length > 0) setUndoBulk({ gameId: g.gameId, eventPlayerIds: ids });
                            }
                          } catch {
                            setError("failed");
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        {t("paymentsSettleAll")}
                      </Button>
                    )}
                  </Box>
                </Box>
                <Box ml={1}>
                  <Typography variant="body2" color="text.secondary">
                    {g.payerName
                      ? t("paymentsIsOwed", { name: g.payerName, amount: formatMoney(toCents(g.total), data.currency) })
                      : t("paymentsUnassignedPayer")}
                    {g.payerIsPlayer ? ` · ${t("paymentsPayer")}` : ""}
                  </Typography>
                  {g.mode === "untracked" && (
                    <Typography variant="body2" color="text.secondary">{t("paymentsUntrackedNote")}</Typography>
                  )}
                </Box>
                {(isManager || g.viewerIsPayer) && (
                  <List dense sx={{ ml: 2 }}>
                    {g.rows.filter((r) => r.status === "pending" || r.status === "sent").map((r) => (
                      <ListItem key={r.eventPlayerId} secondaryAction={
                        <Button
                          size="small"
                          disabled={busy}
                          onClick={() => runAction(() => apiRequest("PUT /api/events/{id}/payments/settlement", {
                            params: { id: eventId },
                            body: { gameId: g.gameId, eventPlayerId: r.eventPlayerId },
                          }))}
                        >
                          {t("paymentsMarkPaid")}
                        </Button>
                      }>
                        <ListItemText
                          primary={r.name}
                          secondary={t(STATUS_LABEL[r.status] ?? "paymentsStatusPending")}
                        />
                      </ListItem>
                    ))}
                  </List>
                )}
              </Box>
            ))}
          </Stack>
        </Paper>
      )}

      {/* ── Self-report (player) ──────────────────────────────────── */}
      {data && !isManager && data.viewerEventPlayerId && (
        <Paper sx={{ p: 2, mt: 2 }}>
          <Typography variant="h6">{t("paymentsToPay")}</Typography>
          <List dense>
            {data.people.filter((p) => p.isPlayer && p.owedAmount > 0).map((p) => (
              <ListItem key={p.name} divider>
                <ListItemText primary={t("paymentsOwes", { name: p.name, amount: formatMoney(toCents(p.owedAmount), data.currency) })} />
              </ListItem>
            ))}
          </List>
          {data.games.flatMap((g) => g.rows
            .filter((r) => r.eventPlayerId === data.viewerEventPlayerId && (r.status === "pending" || r.status === "sent"))
            .map((r) => ({ game: g, row: r }))).map(({ game, row: r }) => (
            <Stack key={`${game.gameId}-${r.eventPlayerId}`} direction="row" spacing={1} alignItems="center" flexWrap="wrap" sx={{ mt: 1 }}>
              <Chip
                label={t(STATUS_LABEL[r.status] ?? "paymentsStatusPending")}
                color={r.status === "sent" ? "warning" : "default"}
              />
              <Typography variant="body2" sx={{ flexGrow: 1 }}>
                {t("paymentsGameDate", { date: formatShortDate(game.dateTime) })} · {formatMoney(toCents(r.amount), data.currency)}
              </Typography>
              <Button
                size="small"
                variant="outlined"
                disabled={busy || r.status === "sent"}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await apiRequest("POST /api/events/{id}/payments/settlement/self-report", {
                      params: { id: eventId },
                      body: { gameId: game.gameId, eventPlayerId: r.eventPlayerId },
                    });
                    await load();
                  } catch {
                    setError("failed");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {t("paymentsReportSent")}
              </Button>
            </Stack>
          ))}
        </Paper>
      )}

      <Snackbar
        open={!!undoBulk}
        autoHideDuration={10000}
        onClose={() => setUndoBulk(null)}
        message={t("paymentsSettledAll")}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
        action={
          <Button
            color="inherit"
            size="small"
            disabled={busy}
            onClick={async () => {
              if (!undoBulk) return;
              setBusy(true);
              try {
                await apiRequest("POST /api/events/{id}/payments/settlement/bulk-undo", {
                  params: { id: eventId },
                  body: { gameId: undoBulk.gameId, eventPlayerIds: undoBulk.eventPlayerIds },
                });
                setUndoBulk(null);
                await load();
              } catch {
                setError("failed");
              } finally {
                setBusy(false);
              }
            }}
          >
            {t("undoRemove")}
          </Button>
        }
      />

      <PaymentConfigDialog
        open={!!configGame}
        eventId={eventId}
        game={configGame}
        onClose={() => setConfigGame(null)}
        onSaved={async () => {
          setConfigGame(null);
          await load();
        }}
      />
        </Container>
      </ResponsiveLayout>
    </ThemeModeProvider>
  );
}
