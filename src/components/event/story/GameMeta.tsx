import type { ReactNode } from "react";
import { Box } from "@mui/material";
import AccountBalanceWalletOutlinedIcon from "@mui/icons-material/AccountBalanceWalletOutlined";
import PaymentsIcon from "@mui/icons-material/Payments";
import RepeatIcon from "@mui/icons-material/Repeat";
import TimerOutlinedIcon from "@mui/icons-material/TimerOutlined";
import { useLocale } from "~/lib/useT";
import { parseRecurrenceRule } from "~/lib/recurrence";
import { formatMoneyCompact } from "~/lib/money";
import { perPlayerShare } from "~/lib/gameCost";
import { repeatLabel } from "~/lib/eventHeader";
import { focusRing } from "./styles";
import { icon, muted, typo } from "./typeScale";
import type { useEventPrice } from "./useEventPrice";

interface Props {
  eventId: string;
  recurrenceRule?: string | null;
  durationMinutes: number;
  maxPlayers: number;
  /** Owner or event admin: sees the total as well, and is offered "Set price" when there is none. */
  canEdit: boolean;
  /** The server will answer a price request from this viewer. */
  canViewPrice: boolean;
  price: ReturnType<typeof useEventPrice>;
}

const item = { display: "inline-flex", alignItems: "center", gap: 0.75, minHeight: 28, color: "text.primary", ...typo.caption, whiteSpace: "nowrap" } as const;

function Item({ glyph, testId, children, hidden }: { glyph: ReactNode; testId?: string; children: ReactNode; hidden?: boolean }) {
  return (
    <Box component="li" data-testid={testId} aria-hidden={hidden || undefined} sx={{ ...item, ...(hidden ? { visibility: "hidden" } : {}) }}>
      <Box aria-hidden component="span" sx={{ display: "inline-flex", ...muted }}>{glyph}</Box>
      {children}
    </Box>
  );
}

/**
 * What stays the same from one game to the next, as the lockup's one meta line: whether it repeats, how long it lasts and
 * what it costs. Three icon-and-text items that wrap, never a dot-joined string. The header says none of it.
 */
export function GameMeta({ eventId, recurrenceRule, durationMinutes, maxPlayers, canEdit, canViewPrice, price }: Props) {
  const { locale, t } = useLocale();
  const { loaded, cost } = price;
  const repeat = repeatLabel(parseRecurrenceRule(recurrenceRule ?? null), t);
  const total = cost && cost.totalAmount > 0 ? cost.totalAmount : null;
  const share = total && maxPlayers > 0 ? perPlayerShare(total, maxPlayers) : null;
  const money = (n: number) => formatMoneyCompact(n, cost?.currency, locale);
  // Until the price is known, hold its room with an invisible item of about its size: the line is there from the first frame.
  const holdPriceRoom = canViewPrice && !loaded;
  const askForPrice = canEdit && loaded && !share;
  // The organizer says who will collect the money while the game is still ahead: when it ends, the reminder to pay goes out with that
  // person's link, with nothing left to do at the end of the night. Only once there is a price to collect.
  const askWhoCollects = canEdit && !!share;
  if (!repeat && durationMinutes <= 0 && !share && !holdPriceRoom && !askForPrice) return null;

  return (
    <Box component="ul" role="list" data-testid="game-meta" sx={{ display: "flex", flexWrap: "wrap", columnGap: 2.5, rowGap: 0.5, m: 0, mt: 1.5, p: 0, listStyle: "none" }}>
      {repeat && <Item testId="repeat-pill" glyph={<RepeatIcon sx={icon.md} />}>{repeat}</Item>}
      {durationMinutes > 0 && <Item testId="next-game-length" glyph={<TimerOutlinedIcon sx={icon.md} />}>{t("headerDuration", { n: durationMinutes })}</Item>}
      {share && (
        <Item testId="price-pill" glyph={<PaymentsIcon sx={icon.md} />}>
          {t("priceEach", { amount: money(share) })}
          {/* The person who runs the game sees the total as well; it is a second fact, not a continuation of the first. */}
          {canEdit && total && <Box component="span" sx={{ ...muted, ml: 0.5 }}>{t("priceTotal", { amount: money(total) })}</Box>}
        </Item>
      )}
      {holdPriceRoom && <Item testId="price-room" hidden glyph={<PaymentsIcon sx={icon.md} />}>{t("priceEach", { amount: money(10) })}</Item>}
      {askWhoCollects && (
        <Box component="li" sx={{ display: "inline-flex" }}>
          <Box
            component="a" href={`/events/${eventId}/payments?collect=1`} data-testid="who-collects"
            sx={{ ...item, minHeight: 44, color: "primary.main", textDecoration: "none", fontWeight: 700, borderRadius: 1, ...focusRing, "&:hover": { textDecoration: "underline" } }}
          >
            <AccountBalanceWalletOutlinedIcon aria-hidden sx={icon.md} />
            {t("ngWhoCollects")}
          </Box>
        </Box>
      )}
      {askForPrice && (
        <Box component="li" sx={{ display: "inline-flex" }}>
          <Box
            component="a" href={`/events/${eventId}/payments`} data-testid="set-price"
            sx={{ ...item, minHeight: 44, color: "primary.main", textDecoration: "none", fontWeight: 700, borderRadius: 1, ...focusRing, "&:hover": { textDecoration: "underline" } }}
          >
            <PaymentsIcon aria-hidden sx={icon.md} />
            {t("setPrice")}
          </Box>
        </Box>
      )}
    </Box>
  );
}
