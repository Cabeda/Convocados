import type { Ref } from "react";
import { Box, ButtonBase, Typography } from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import { useT } from "~/lib/useT";
import { controlBorder, tappable } from "./styles";

interface Props {
  ref?: Ref<HTMLButtonElement>;
  /** How many places are left; 0 when the game is full and a new name goes on the bench. */
  spotsLeft: number;
  onOpen: () => void;
}

/**
 * The open places AND the way to fill one, in one dashed capsule: "＋ Add a friend" at the left, what is left at the right.
 * The dashes say "room for someone"; they are the only dashes on the page. It opens the Add panel, and is gone while that is open.
 */
export function AddCapsule({ ref, spotsLeft, onOpen }: Props) {
  const t = useT();
  return (
    <ButtonBase
      ref={ref} onClick={onOpen} aria-controls="add-friend" aria-expanded={false} data-testid="add-capsule"
      sx={{
        display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1.5, width: "100%", minHeight: 56, px: 2, py: 0.5, boxSizing: "border-box",
        borderRadius: 999, border: "1.5px dashed", borderColor: controlBorder, color: "text.primary", textAlign: "left", ...tappable,
      }}
    >
      <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 1, minWidth: 0 }}>
        <AddIcon aria-hidden sx={{ fontSize: 22, flex: "none" }} />
        <Typography component="span" sx={{ fontSize: "1rem", fontWeight: 700, lineHeight: 1.25 }}>{t("ngAddFriend")}</Typography>
      </Box>
      <Typography component="span" data-testid="spots-left" sx={{ fontSize: "1rem", lineHeight: 1.25, color: "text.secondary", textAlign: "right", textWrap: "balance" }}>
        {spotsLeft === 0 ? t("ngSpotsFullBench") : t(spotsLeft === 1 ? "ngSpotLeftOne" : "ngSpotsLeft", { n: spotsLeft })}
      </Typography>
    </ButtonBase>
  );
}
