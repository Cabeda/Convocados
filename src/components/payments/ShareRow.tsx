import { Box, Button, CircularProgress, Typography } from "@mui/material";
import type { TranslationKey } from "~/lib/i18n";
import { useT } from "~/lib/useT";
import { formatMoney, toCents } from "~/lib/money";
import type { SettlementRow } from "~/lib/useSettlement";

const STATUS_LABEL: Record<string, TranslationKey> = {
  pending: "paymentsStatusPending",
  sent: "paymentsStatusSent",
  paid: "paymentsStatusPaid",
};

/**
 * One person's unpaid share. `canSettle` is the manager's or the payer's view: they get the
 * "Mark paid" action. A share its owner reported as sent is the one to confirm first, so its
 * action is the filled one.
 */
export function ShareRow({ row, currency, canSettle, busy, onSettle }: {
  row: SettlementRow;
  currency: string;
  canSettle: boolean;
  busy: boolean;
  onSettle: () => void;
}) {
  const t = useT();
  const reportedSent = row.status === "sent";
  return (
    <Box
      component="li"
      sx={{
        display: "flex", alignItems: "center", gap: 1.5, py: 1,
        borderBottom: 1, borderColor: "divider", "&:last-of-type": { borderBottom: 0 },
      }}
    >
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography noWrap>{row.name}</Typography>
        <Typography variant="caption" color={reportedSent ? "warning.main" : "text.secondary"}>
          {t(STATUS_LABEL[row.status] ?? "paymentsStatusPending")}
        </Typography>
      </Box>
      <Typography variant="body2" color="text.secondary">{formatMoney(toCents(row.amount), currency)}</Typography>
      {canSettle && (
        <Button
          size="small"
          variant={reportedSent ? "contained" : "outlined"}
          disabled={busy}
          onClick={onSettle}
          startIcon={busy ? <CircularProgress size={14} color="inherit" /> : undefined}
        >
          {t("paymentsMarkPaid")}
        </Button>
      )}
    </Box>
  );
}
