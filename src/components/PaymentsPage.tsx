import { useState, useEffect } from "react";
import {
  Container, Paper, Typography, Box, Stack, Button, Chip, Alert,
  Divider, List, ListItem, ListItemText, CircularProgress, Snackbar,
  IconButton, Tooltip,
} from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import { useT } from "~/lib/useT";
import type { TranslationKey } from "~/lib/i18n";
import { formatMoney, formatShortDate, toCents } from "~/lib/money";
import { useSettlement, type SettlementGame, type SettlementPerson } from "~/lib/useSettlement";
import { RerankDialogs, type RerankTarget } from "./RerankDialogs";
import { PaymentConfigDialog } from "./PaymentConfigDialog";
import { ThemeModeProvider } from "./ThemeModeProvider";
import { ResponsiveLayout } from "./ResponsiveLayout";
import { CostSection } from "./CostSection";
import { PayerCard } from "./PayerCard";
import { UnsettledGameCard } from "./payments/UnsettledGameCard";

const STATUS_LABEL: Record<string, TranslationKey> = {
  pending: "paymentsStatusPending",
  sent: "paymentsStatusSent",
  paid: "paymentsStatusPaid",
};

/** What the Undo snackbar reverts: one share, or everything a "mark all paid" settled. */
interface Undoable {
  message: string;
  revert: () => Promise<unknown>;
}

export default function PaymentsPage({ eventId }: { eventId: string }) {
  const t = useT();
  const settlement = useSettlement(eventId);
  const { data, loading, loadError, actionFailed, busyKeys, shareKey, anyBusy } = settlement;
  const [configGame, setConfigGame] = useState<SettlementGame | null>(null);
  const [rerankTarget, setRerankTarget] = useState<RerankTarget | null>(null);
  const [undo, setUndo] = useState<Undoable | null>(null);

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

  const isManager = data?.viewerRole === "owner" || data?.viewerRole === "admin";
  const owingPlayers = data?.people.filter((p) => p.isPlayer && p.owedAmount > 0) ?? [];
  const ownShares = (data?.games ?? []).flatMap((g) => g.rows
    .filter((r) => r.eventPlayerId === data?.viewerEventPlayerId && (r.status === "pending" || r.status === "sent"))
    .map((r) => ({ game: g, row: r })));

  const settleShare = async (gameId: string, eventPlayerId: string) => {
    const name = data?.games.find((g) => g.gameId === gameId)?.rows.find((r) => r.eventPlayerId === eventPlayerId)?.name ?? "";
    const done = await settlement.settleShare(gameId, eventPlayerId);
    if (done.ok) {
      setUndo({
        message: t("paymentsShareSettled", { name }),
        revert: () => settlement.revertShare(gameId, eventPlayerId),
      });
    }
  };

  const settleAll = async (game: SettlementGame) => {
    const done = await settlement.settleGame(game.gameId, isManager);
    if (done.ok && done.result.length > 0) {
      setUndo({
        message: t("paymentsSettledAll"),
        revert: () => settlement.undoGame(game.gameId, done.result),
      });
    }
  };

  const reportSent = (gameId: string, eventPlayerId: string) => settlement.reportSent(gameId, eventPlayerId);

  // Rating re-evaluation for one person — the server already answered the gate
  // (manager, ratings on, ≤3 rating games, not the viewer's own row), so the
  // row only renders the trigger it was offered.
  const rerankButton = (p: SettlementPerson) => p.canRerank && p.ratingGamesPlayed != null ? (
    <Tooltip title={t("knowPlayerRerankAction", { name: p.name })}>
      <IconButton
        size="small"
        aria-label={t("knowPlayerRerankAction", { name: p.name })}
        data-testid={`rerank-player-${p.name}`}
        onClick={() => setRerankTarget({ name: p.name, gamesPlayed: p.ratingGamesPlayed ?? 0 })}
      >
        <RestartAltIcon fontSize="small" />
      </IconButton>
    </Tooltip>
  ) : null;

  if (loading) {
    return (
      <Container maxWidth="md" sx={{ py: 4, textAlign: "center" }}>
        <CircularProgress />
      </Container>
    );
  }

  if (loadError === "signin") {
    return (
      <Container maxWidth="md" sx={{ py: 4 }}>
        <Alert severity="info">{t("paymentsSignInRequired")}</Alert>
      </Container>
    );
  }

  if (loadError === "forbidden") {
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

  return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Container maxWidth="md" sx={{ py: 4 }}>
          <Button size="small" startIcon={<ArrowBackIcon />} onClick={() => { window.location.href = `/events/${eventId}`; }} sx={{ mb: 1 }}>
            {t("backToGame")}
          </Button>
          <Typography variant="h5" gutterBottom>{t("paymentsPageTitle")}</Typography>
          <Typography variant="body2" color="text.secondary" gutterBottom>{t("paymentsIntro")}</Typography>

          {(loadError === "failed" || actionFailed) && (
            <Alert severity="error" sx={{ my: 2 }} onClose={actionFailed ? settlement.dismissActionFailed : undefined}>
              {t("paymentsFailed")}
            </Alert>
          )}

          {data && data.games.length === 0 && (
            <Alert severity="success" sx={{ my: 2 }}>{t("paymentsNoUnsettled")}</Alert>
          )}

          {/* ── Unsettled games: what the payer or an organizer came here to do ───────────── */}
          {data && data.games.length > 0 && (
            <Paper sx={{ p: 2, mt: 2 }}>
              <Typography variant="h6" component="h2">{t("paymentsUnsettledGames")}</Typography>
              <Stack spacing={2} sx={{ mt: 1 }}>
                {data.games.map((g) => (
                  <UnsettledGameCard
                    key={g.gameId}
                    game={g}
                    currency={data.currency}
                    isManager={isManager}
                    busyKeys={busyKeys}
                    shareKey={shareKey}
                    anyBusy={anyBusy}
                    onSettleShare={settleShare}
                    onSettleAll={settleAll}
                    onConfigure={setConfigGame}
                  />
                ))}
              </Stack>
            </Paper>
          )}

          {/* ── Cost & payment methods (manager of price/methods) ──────── */}
          <CostSection eventId={eventId} isManager={isManager} maxPlayers={data?.maxPlayers ?? 0} />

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
                {rerankButton(p)}
              </ListItem>
            ))}
          </List>
          {data.people.some((p) => !p.isPayer) && (<>
          <Divider sx={{ my: 1 }} />
          <Typography variant="h6">{t("paymentsToPay")}</Typography>
          <List dense>
            {data.people.filter((p) => !p.isPayer).map((p) => (
              <ListItem key={`d-${p.name}`} divider>
                <ListItemText
                  primary={t("paymentsOwes", { name: p.name, amount: formatMoney(toCents(p.owedAmount), data.currency) })}
                />
                {rerankButton(p)}
              </ListItem>
            ))}
          </List>
          </>)}
        </Paper>
      )}

      {/* ── Self-report (player) ──────────────────────────────────── */}
      {data && !isManager && data.viewerEventPlayerId && (ownShares.length > 0 || owingPlayers.length > 0) && (
        <Paper sx={{ p: 2, mt: 2 }}>
          <Typography variant="h6">{t("paymentsToPay")}</Typography>
          <List dense>
            {owingPlayers.map((p) => (
              <ListItem key={p.name} divider>
                <ListItemText primary={t("paymentsOwes", { name: p.name, amount: formatMoney(toCents(p.owedAmount), data.currency) })} />
              </ListItem>
            ))}
          </List>
          {ownShares.map(({ game, row: r }) => (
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
                disabled={busyKeys.has(shareKey(game.gameId, r.eventPlayerId)) || r.status === "sent"}
                onClick={() => reportSent(game.gameId, r.eventPlayerId)}
              >
                {t("paymentsReportSent")}
              </Button>
            </Stack>
          ))}
        </Paper>
      )}

      <Snackbar
        open={!!undo}
        autoHideDuration={10000}
        onClose={(_, reason) => { if (reason !== "clickaway") setUndo(null); }}
        message={undo?.message}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
        action={
          <Button
            color="inherit"
            size="small"
            disabled={anyBusy}
            onClick={async () => {
              if (!undo) return;
              const { revert } = undo;
              setUndo(null);
              await revert();
            }}
          >
            {t("undoRemove")}
          </Button>
        }
      />

      <RerankDialogs eventId={eventId} target={rerankTarget} onTargetChange={setRerankTarget} />

      <PaymentConfigDialog
        open={!!configGame}
        eventId={eventId}
        game={configGame}
        onClose={() => setConfigGame(null)}
        onSaved={async () => {
          setConfigGame(null);
          await settlement.refresh();
        }}
      />
        </Container>
      </ResponsiveLayout>
    </ThemeModeProvider>
  );
}
