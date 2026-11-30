import { Box } from "@mui/material";
import { useT } from "~/lib/useT";

const bar = (w: string | number, h: number) => ({ width: w, height: h, borderRadius: 1, bgcolor: "action.hover", flex: "none" });

/** The header before its data is in: the same rows at the same heights, so the page below does not move. */
export function HeaderSkeleton() {
  const t = useT();
  return (
    <Box role="status" aria-busy="true" aria-label={t("headerLoading")} data-testid="header-skeleton">
      <Box sx={{ minHeight: 44, display: "flex", alignItems: "center", gap: 0.5 }}>
        <Box sx={bar("55%", 32)} />
        <Box sx={{ flex: 1 }} />
        {[0, 1].map((i) => <Box key={i} sx={{ ...bar(28, 28), borderRadius: "50%", mx: "8px" }} />)}
      </Box>
      {/* The place row (a pin and two lines), the fact pills, the action pills: the heights the real header has. */}
      <Box sx={{ mt: 1, display: "grid", gap: 1.5 }}>
        <Box sx={{ minHeight: 56, display: "flex", alignItems: "center", gap: 1.5 }}>
          <Box sx={{ ...bar(40, 40), borderRadius: "50%" }} />
          <Box sx={{ display: "grid", gap: "4px", flex: 1 }}>
            <Box sx={{ ...bar("45%", 20), maxWidth: 200 }} />
            <Box sx={{ ...bar("30%", 18), maxWidth: 140 }} />
          </Box>
        </Box>
        <Box sx={{ display: "flex", gap: 1 }}>
          <Box sx={{ ...bar(88, 32), borderRadius: 999 }} />
          <Box sx={{ ...bar(88, 32), borderRadius: 999 }} />
        </Box>
      </Box>
      <Box sx={{ mt: 1.5, minHeight: 44, display: "flex", alignItems: "center" }}>
        <Box sx={{ ...bar(140, 44), borderRadius: 999 }} />
      </Box>
    </Box>
  );
}
