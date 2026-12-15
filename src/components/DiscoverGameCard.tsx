import { useId, type ReactNode } from "react";
import { Box, Button, Paper, Typography } from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";
import AccessTimeIcon from "@mui/icons-material/AccessTime";
import LocationOnIcon from "@mui/icons-material/LocationOn";
import PeopleIcon from "@mui/icons-material/People";
import { getSportPreset } from "~/lib/sports";
import type { TFunction } from "~/lib/i18n";
import { matchDay } from "~/theme/tokens";

const dimensions = matchDay.card;

export const discoverGameGrid: SxProps<Theme> = {
  display: "grid",
  gap: `${dimensions.inset}px`,
  gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${dimensions.gridMin / 16}rem), 1fr))`,
};

interface GameSummary {
  id: string;
  title: string;
  location: string;
  sport: string;
  playerCount: number;
  maxPlayers: number;
  spotsLeft: number;
}

function Metadata({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <Box sx={{ display: "flex", alignItems: "flex-start", gap: `${dimensions.gap}px`, "& svg": { flex: "none", fontSize: "1.125rem", mt: "2px" } }}>
      {icon}
      <Typography variant="body2" component="div" color="text.secondary">
        {children}
      </Typography>
    </Box>
  );
}

export function DiscoverGameCard({ game, kickoff, dateTime, recurrence, city, t }: {
  game: GameSummary;
  kickoff: string;
  dateTime: string;
  recurrence?: string | null;
  city?: string | null;
  t: TFunction;
}) {
  const titleId = useId();
  const actionId = useId();
  const hasSpots = game.spotsLeft > 0;
  const availability = hasSpots
    ? t(game.spotsLeft === 1 ? "ngSpotLeftOne" : "ngSpotsLeft", { n: game.spotsLeft })
    : t("full");

  return (
    <Paper
      component="article"
      aria-labelledby={titleId}
      variant="outlined"
      sx={{
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        overflowWrap: "anywhere",
        borderRadius: `${dimensions.radius}px`,
        p: `${dimensions.inset}px`,
        gap: `${dimensions.inset}px`,
      }}
    >
      <Box>
        <Typography variant="caption" color="text.secondary">
          {t(getSportPreset(game.sport).labelKey as Parameters<typeof t>[0])}
        </Typography>
        <Typography id={titleId} component="h3" variant="subtitle1" fontWeight={700} lineHeight={1.3}>
          {game.title}
        </Typography>
      </Box>

      <Box sx={{ display: "grid", gap: `${dimensions.gap}px` }}>
        <Metadata icon={<AccessTimeIcon color="action" />}>
          <time dateTime={dateTime}>{kickoff}</time>
          {recurrence && <Typography component="span" variant="caption" sx={{ display: "block" }}>{recurrence}</Typography>}
        </Metadata>
        {(game.location || city) && (
          <Metadata icon={<LocationOnIcon color="action" />}>
            {game.location}
            {city && city !== game.location && (
              <>{game.location && " · "}<span>{city}</span></>
            )}
          </Metadata>
        )}
      </Box>

      <Box sx={{
        mt: "auto", pt: `${dimensions.gap}px`, borderTop: 1, borderColor: "divider",
        display: "flex", flexWrap: "wrap", alignItems: "center", gap: `${dimensions.gap}px`,
      }}>
        <Metadata icon={<PeopleIcon color="action" />}>
          {game.playerCount}/{game.maxPlayers}
          <Typography component="span" variant="caption" sx={{ display: "block" }} color={hasSpots ? "text.secondary" : "error.main"}>
            {availability}
          </Typography>
        </Metadata>
        <Button
          id={actionId}
          aria-labelledby={`${actionId} ${titleId}`}
          variant="contained"
          href={`/events/${game.id}`}
          sx={{ ml: "auto", minHeight: `${matchDay.touchTarget}px`, maxWidth: "100%" }}
        >
          {t("joinGame")}
        </Button>
      </Box>
    </Paper>
  );
}
