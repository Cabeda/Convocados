import { Box } from "@mui/material";
import { useT } from "~/lib/useT";

const bar = (w: string | number, h: string | number) => ({ width: w, height: h, borderRadius: 1, bgcolor: "action.hover", flex: "none" });

/**
 * The next game before its data is in: the same label, date tile and time, RSVP row and line-up heading at the
 * same heights, so the page does not move when the real block arrives. The names are not guessed at: two columns of
 * a few bars hold the room, and the page grows by the rest.
 */
export function NextGameSkeleton({ headerOnly = false }: { maxPlayers?: number; headerOnly?: boolean }) {
  const t = useT();
  return (
    <Box role="status" aria-busy="true" aria-label={t("ngLoading")} data-testid="next-game-skeleton" sx={{ maxWidth: "32rem" }}>
      <Box sx={{ ...bar("30%", 22), maxWidth: 140 }} />
      <Box sx={{ mt: 1.5, display: "flex", alignItems: "center", gap: 2.5 }}>
        <Box sx={{ ...bar("4.5rem", "6rem"), borderRadius: "1rem" }} />
        <Box sx={{ display: "grid", gap: 1 }}>
          <Box sx={bar(140, 52)} />
          <Box sx={bar(90, 18)} />
        </Box>
      </Box>
      {!headerOnly && <Box sx={{ ...bar("100%", 56), borderRadius: 999, mt: 2 }} />}
      {!headerOnly && (
        <Box sx={{ mt: 4 }}>
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", minHeight: 44 }}>
            <Box sx={bar(90, 22)} />
            <Box sx={bar(56, 32)} />
          </Box>
          <Box sx={{ columns: "9rem 2", columnGap: 3 }}>
            {Array.from({ length: 6 }, (_, i) => (
              <Box key={i} data-testid="skeleton-row" sx={{ breakInside: "avoid", minHeight: 44, display: "flex", alignItems: "center" }}>
                <Box sx={bar(i % 2 ? "70%" : "85%", 18)} />
              </Box>
            ))}
          </Box>
        </Box>
      )}
    </Box>
  );
}
