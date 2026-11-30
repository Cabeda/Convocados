import { Box, Button, Typography } from "@mui/material";
import LocationOnIcon from "@mui/icons-material/LocationOn";
import NorthEastIcon from "@mui/icons-material/NorthEast";
import { useT } from "~/lib/useT";
import { mapsHref, venueParts } from "~/lib/eventHeader";
import type { EventData } from "../types";
import { tappable, tonal } from "./styles";
import { icon, muted, typo } from "./typeScale";

interface Props {
  event: EventData;
  /** Owner or event admin. */
  canEdit: boolean;
  /** An organizer with no place yet: the row asks for one and opens the edit form. */
  onAddLocation: () => void;
}

/**
 * Where the game is: ONE link row (a tonal pin, the venue's name, the rest of the address under it). Nothing else is said
 * under the title. When it happens, how long it lasts, whether it repeats and what it costs are the Next game lockup's:
 * each fact is said once on the page.
 */
export function EventInfoLines({ event, canEdit, onAddLocation }: Props) {
  const t = useT();
  const place = event.location ? venueParts(event.location) : null;

  if (place && event.location) {
    return (
      <Box
        component="a" href={mapsHref(event.location)} target="_blank" rel="noopener noreferrer" data-testid="place-link"
        sx={{
          display: "flex", alignItems: "center", gap: 1.5, minHeight: 56, mt: 1, py: 0.5, mr: -0.5, pr: 0.5, borderRadius: 3,
          color: "text.primary", textDecoration: "none", ...tappable,
          "& .place-go": { color: "text.secondary" },
          "&:hover .place-go": { color: "primary.main" },
        }}
      >
        <Pin />
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography component="span" sx={{ display: "block", ...typo.section, overflowWrap: "anywhere", textWrap: "balance" }}>{place.venue}</Typography>
          {place.address && (
            <Typography component="span" sx={{ display: "block", ...typo.caption, ...muted, overflowWrap: "anywhere", textWrap: "pretty" }}>{place.address}</Typography>
          )}
        </Box>
        <NorthEastIcon className="place-go" aria-hidden sx={{ ...icon.md, flexShrink: 0 }} />
      </Box>
    );
  }
  if (!canEdit) return null;
  return (
    <Button
      onClick={onAddLocation} data-testid="add-location"
      sx={{ justifyContent: "flex-start", gap: 1.5, minHeight: 56, mt: 1, px: 0, textTransform: "none", ...typo.label, ...muted, borderRadius: 3, ...tappable }}
    >
      <Pin />
      {t("locationOptional")}
    </Button>
  );
}

/** The pin in its tonal disc: 40px, so the row's icon is big enough to be a thing and not a bullet. */
function Pin() {
  return (
    <Box aria-hidden sx={{ width: 40, height: 40, flexShrink: 0, borderRadius: "50%", bgcolor: tonal, color: "primary.main", display: "grid", placeItems: "center" }}>
      <LocationOnIcon sx={icon.lg} />
    </Box>
  );
}
