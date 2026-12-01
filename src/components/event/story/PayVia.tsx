import { useState } from "react";
import { Box, Button, Link, Typography } from "@mui/material";
import { useT } from "~/lib/useT";
import type { TranslationKey } from "~/lib/i18n";
import { getDeepLink, getDisplayValue, type PaymentMethod, type PaymentMethodType } from "~/lib/paymentMethods";
import { focusRing, srOnly, tappable } from "./styles";
import { muted, typo } from "./typeScale";

const LABEL: Record<PaymentMethodType, TranslationKey> = {
  phone: "paymentMethodPhone", mbway: "paymentMethodMbway", revolut_tag: "paymentMethodRevolutTag",
  revolut_link: "paymentMethodRevolutLink", iban: "paymentMethodIban", cash: "paymentMethodCash",
  other: "paymentMethodOther",
};

const action = { display: "inline-flex", alignItems: "center", minHeight: 44, minWidth: 44, ...typo.label, borderRadius: 1, ...focusRing } as const;

interface Props {
  methods: readonly PaymentMethod[];
  amount: number;
  currency: string | null;
  /** Line up under a task row's text (past its marker). Off where the list sits in a flat strip. */
  inset?: boolean;
}

/**
 * How to pay the collector, as things to do: open Revolut with the amount filled in, call, or copy an MB Way number.
 * Only what the collector chose to share arrives here. Cash and free text are read, not clicked.
 */
export function PayVia({ methods, amount, currency, inset = true }: Props) {
  const t = useT();
  const [copied, setCopied] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<string | null>(null);
  if (methods.length === 0) return null;

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setRevealed((r) => (r === key ? null : r));
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 2500);
    } catch {
      // A phone number or MB Way ID is readable on screen; a masked IBAN is
      // not, so reveal the full value for a manual copy when the clipboard fails.
      setRevealed(key);
    }
  };

  return (
    <Box component="ul" role="list" data-testid="pay-via" sx={{ listStyle: "none", m: 0, ...(inset ? { px: 2, pl: 6, pb: 1 } : { p: 0 }), display: "grid", gap: 0 }}>
      <Box role="status" aria-live="polite" sx={srOnly}>
        {copied ? t("paymentMethodCopied") : revealed ? t("paymentMethodCopyFailed") : ""}
      </Box>
      {methods.map((m, i) => {
        const key = `${m.type}-${i}`;
        const method = t(LABEL[m.type]);
        const href = getDeepLink(m, amount, currency ?? undefined);
        const shown = getDisplayValue(m);
        const isRevealed = revealed === key && m.type === "iban";
        const shownValue = isRevealed ? m.value : shown;
        const note = m.label ? ` — ${m.label}` : "";
        const isRevolut = m.type === "revolut_tag" || m.type === "revolut_link";
        return (
          <Box component="li" key={key} sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: 1.5 }}>
            {isRevolut && href && (
              <Link href={href} target="_blank" rel="noopener noreferrer" underline="always" sx={action}>
                {t("payViaOpen", { method })}{note}
              </Link>
            )}
            {m.type === "phone" && href && (
              <Link href={href} underline="always" sx={action}>{t("payViaCall", { value: shown })}{note}</Link>
            )}
            {(m.type === "mbway" || m.type === "iban") && (
              <>
                <Typography sx={{ ...typo.caption, color: "text.primary", whiteSpace: isRevealed ? "normal" : undefined, wordBreak: isRevealed ? "break-all" : undefined }}>
                  {method} {shownValue}{note}
                </Typography>
                <Button
                  onClick={() => void copy(key, m.value)} aria-label={t("payViaCopyAria", { method, value: shownValue })}
                  sx={{ minHeight: 44, minWidth: 44, px: 0, textTransform: "none", borderRadius: 999, ...typo.label, color: "primary.main", ...tappable }}
                >
                  {copied === key ? t("paymentMethodCopied") : t("paymentMethodCopy")}
                </Button>
              </>
            )}
            {(m.type === "cash" || m.type === "other") && (
              <Typography sx={{ ...typo.caption, ...muted, py: 0.75 }}>{method}: {shown}{note}</Typography>
            )}
          </Box>
        );
      })}
    </Box>
  );
}
