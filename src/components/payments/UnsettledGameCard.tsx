import { Box, Button, LinearProgress, Paper, Typography } from "@mui/material";
import { useT } from "~/lib/useT";
import { formatMoney, formatShortDate, toCents } from "~/lib/money";
import type { SettlementGame } from "~/lib/useSettlement";
import { ShareRow } from "./ShareRow";

const isUnsettled = (status: string) => status === "pending" || status === "sent";

/**
 * One played game with money still owed. A manager or the game's payer sees every
 * unpaid share and settles them one by one or all at once; anyone else sees the game
 * and who is owed, never other people's shares.
 */
export function UnsettledGameCard({ game, currency, isManager, busyKeys, shareKey, anyBusy, onSettleShare, onSettleAll, onConfigure }: {
  game: SettlementGame;
  currency: string;
  isManager: boolean;
  busyKeys: ReadonlySet<string>;
  shareKey: (gameId: string, eventPlayerId: string) => string;
  anyBusy: boolean;
  onSettleShare: (gameId: string, eventPlayerId: string) => void;
  onSettleAll: (game: SettlementGame) => void;
  onConfigure: (game: SettlementGame) => void;
}) {
  const t = useT();
  const canSettle = isManager || game.viewerIsPayer;
  const owedRows = game.rows.filter((r) => isUnsettled(r.status));
  const shares = game.paidCount + game.debtorCount;

  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
        <Typography variant="subtitle1">{t("paymentsGameDate", { date: formatShortDate(game.dateTime) })}</Typography>
        <Box sx={{ display: "flex", gap: 1 }}>
          {isManager && (
            <Button size="small" onClick={() => onConfigure(game)}>{t("paymentsConfigTitle")}</Button>
          )}
          {canSettle && game.debtorCount > 0 && (
            <Button size="small" variant="contained" disabled={anyBusy} onClick={() => onSettleAll(game)}>
              {t("paymentsSettleAll")}
            </Button>
          )}
        </Box>
      </Box>

      <Typography variant="body2" color="text.secondary">
        {game.payerName
          ? t("paymentsIsOwed", { name: game.payerName, amount: formatMoney(toCents(game.total), currency) })
          : t("paymentsUnassignedPayer")}
        {game.payerIsPlayer ? ` · ${t("paymentsPayer")}` : ""}
      </Typography>
      {game.mode === "untracked" && (
        <Typography variant="body2" color="text.secondary">{t("paymentsUntrackedNote")}</Typography>
      )}

      {canSettle && shares > 0 && (
        <Box sx={{ mt: 1.5 }}>
          <LinearProgress
            variant="determinate"
            value={(game.paidCount / shares) * 100}
            aria-label={t("paymentsProgress", { paid: String(game.paidCount), total: String(shares) })}
          />
          <Typography variant="caption" color="text.secondary">
            {t("paymentsProgress", { paid: String(game.paidCount), total: String(shares) })}
          </Typography>
        </Box>
      )}

      {canSettle && owedRows.length > 0 && (
        <Box component="ul" sx={{ listStyle: "none", m: 0, mt: 1, p: 0 }}>
          {owedRows.map((r) => (
            <ShareRow
              key={r.eventPlayerId}
              row={r}
              currency={currency}
              canSettle
              busy={busyKeys.has(shareKey(game.gameId, r.eventPlayerId))}
              onSettle={() => onSettleShare(game.gameId, r.eventPlayerId)}
            />
          ))}
        </Box>
      )}
    </Paper>
  );
}
