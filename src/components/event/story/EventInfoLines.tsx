import { Box, Button, Typography } from "@mui/material";
import LocationOnIcon from "@mui/icons-material/LocationOn";
import NorthEastIcon from "@mui/icons-material/NorthEast";
import RepeatIcon from "@mui/icons-material/Repeat";
import { useLocale } from "~/lib/useT";
import { parseRecurrenceRule } from "~/lib/recurrence";
import { formatMoneyCompact } from "~/lib/money";
import { perPlayerShare } from "~/lib/gameCost";
import { mapsHref, repeatLabel, venueParts } from "~/lib/eventHeader";
import type { EventData } from "../types";
import { tappable, tonal } from "./styles";
import type { useEventPrice } from "./useEventPrice";

interface Props {
  event: EventData;
  /** Owner or event admin: may set the price and sees the total. */
  canEdit: boolean;
  /** The server will answer a price request from this viewer (it answers 403 to everyone else). */
  canViewPrice: boolean;
  /** The price as the page has read it (the header reads it once: it also decides whether to offer "Set price"). */
  price: ReturnType<typeof useEventPrice>;
  /** An organizer with no place yet: the row asks for one and opens the edit form. */
  onAddLocation: () => void;
}

/** A fact about the game, not something to press: small, quiet, no hover. */
const fact = {
  display: "inline-flex", alignItems: "center", gap: 0.75, minHeight: 32, px: 1.5, borderRadius: 999,
  bgcolor: tonal, color: "text.primary", fontSize: "0.9375rem", fontWeight: 600, lineHeight: 1.2, whiteSpace: "nowrap",
} as const;

/**
 * Where, what it costs, and whether it repeats — the facts about the game that do not change from one week to the next.
 * When it happens is the Next game block's, and is said there once.
 *
 * The place is ONE link row (a tonal pin, the venue's name, the rest of the address under it); the price and the
 * repeat are two small pills.
 */
export function EventInfoLines({ event, canEdit, canViewPrice, price, onAddLocation }: Props) {
  const { locale, t } = useLocale();
  const { loaded, cost } = price;

  const rule = parseRecurrenceRule(event.recurrenceRule);
  const repeat = repeatLabel(rule, t);

  const total = cost && cost.totalAmount > 0 ? cost.totalAmount : null;
  const share = total && event.maxPlayers > 0 ? perPlayerShare(total, event.maxPlayers) : null;
  const money = (n: number) => formatMoneyCompact(n, cost?.currency, locale);
  // Until the price is known, hold its room with an invisible pill of about its size: the row is there from the
  // first frame, so the page does not move when the price arrives.
  const holdPriceRoom = canViewPrice && !loaded;
  const place = event.location ? venueParts(event.location) : null;
  const showFacts = !!share || holdPriceRoom || !!repeat;

  return (
    <Box sx={{ display: "grid", gap: 1.5, mt: 1 }}>
      {place && event.location ? (
        <Box
          component="a" href={mapsHref(event.location)} target="_blank" rel="noopener noreferrer" data-testid="place-link"
          sx={{
            display: "flex", alignItems: "center", gap: 1.5, minHeight: 56, py: 0.5, mr: -0.5, pr: 0.5, borderRadius: 3, maxWidth: "32rem",
            color: "text.primary", textDecoration: "none", ...tappable,
            "& .place-go": { color: "text.secondary" },
            "&:hover .place-go": { color: "primary.main" },
          }}
        >
          <Pin />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography component="span" sx={{ display: "block", fontSize: "1.0625rem", fontWeight: 700, lineHeight: 1.3, overflowWrap: "anywhere", textWrap: "balance" }}>{place.venue}</Typography>
            {place.address && (
              <Typography component="span" sx={{ display: "block", fontSize: "1rem", lineHeight: 1.35, color: "text.secondary", overflowWrap: "anywhere", textWrap: "pretty" }}>{place.address}</Typography>
            )}
          </Box>
          <NorthEastIcon className="place-go" aria-hidden sx={{ fontSize: 20, flexShrink: 0 }} />
        </Box>
      ) : canEdit && (
        <Button
          onClick={onAddLocation} data-testid="add-location"
          sx={{ justifyContent: "flex-start", gap: 1.5, minHeight: 56, px: 0, textTransform: "none", fontSize: "1.0625rem", fontWeight: 600, color: "text.secondary", borderRadius: 3, ...tappable }}
        >
          <Pin />
          {t("locationOptional")}
        </Button>
      )}

      {showFacts && (
        <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
          {share && (
            <Box component="span" data-testid="price-pill" sx={{ ...fact, gap: 1.25 }}>
              <span>{t("priceEach", { amount: money(share) })}</span>
              {/* The person who runs the game sees the total as well; it is a second fact, not a continuation of the first. */}
              {canEdit && total && <Box component="span" sx={{ color: "text.secondary", fontWeight: 500 }}>{t("priceTotal", { amount: money(total) })}</Box>}
            </Box>
          )}
          {holdPriceRoom && (
            <Box component="span" aria-hidden data-testid="price-room" sx={{ ...fact, visibility: "hidden" }}>
              {t("priceEach", { amount: money(10) })}
            </Box>
          )}
          {repeat && (
            <Box component="span" data-testid="repeat-pill" sx={fact}>
              <RepeatIcon aria-hidden sx={{ fontSize: 18 }} />
              {repeat}
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
}

/** The pin in its tonal disc: 40px, so the row's icon is big enough to be a thing and not a bullet. */
function Pin() {
  return (
    <Box aria-hidden sx={{ width: 40, height: 40, flexShrink: 0, borderRadius: "50%", bgcolor: tonal, color: "primary.main", display: "grid", placeItems: "center" }}>
      <LocationOnIcon sx={{ fontSize: 22 }} />
    </Box>
  );
}
