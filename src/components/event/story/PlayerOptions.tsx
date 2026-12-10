import { useEffect, useRef } from "react";
import { Box, Button, IconButton } from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import { useT } from "~/lib/useT";
import type { Player } from "../types";
import { tappable } from "./styles";
import { typo } from "./typeScale";

interface Props {
  player: Player;
  id?: string;
  /** Absent when the viewer may not remove this person. */
  onRemove?: () => void;
  onClose: () => void;
  disabled?: boolean;
  /** The viewer's own row: "Leave" instead of "Remove". */
  self?: boolean;
  onClaim?: () => void;
  /** Organizer: open this (early-career) player for a co-player re-rank. */
  onRerank?: () => void;
}

const action = { minHeight: 44, px: 1.5, textTransform: "none", ...typo.label, borderRadius: 999, ...tappable } as const;

/**
 * What a tap on a name offers: their profile (when they have one), and "Remove" — "Leave" on the viewer's own name,
 * "That's me" on a name an organizer added under theirs. It opens under the name that was tapped, in the width of its
 * column, so its buttons wrap instead of squeezing; focus lands on the first of them, Escape or the × closes it,
 * and the page puts focus back where it was opened from.
 */
export function PlayerOptions({ player, id, onRemove, onClose, disabled, self, onClaim, onRerank }: Props) {
  const t = useT();
  const panelRef = useRef<HTMLDivElement>(null);
  // The first thing in the panel takes focus: Remove when there is one, else the profile link.
  useEffect(() => { panelRef.current?.querySelector<HTMLElement>("a[href], button:not([disabled])")?.focus(); }, []);
  return (
    <Box
      ref={panelRef} id={id} role="group" aria-label={t("ngOptionsFor", { name: player.name })} data-testid="player-options"
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}
      sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: 0.5, mt: 0.5, mb: 0.5, pl: 0.5, borderRadius: 3, bgcolor: "action.hover", flexBasis: "100%" }}
    >
      {onRemove && (
        <Button color="error" disabled={disabled} onClick={onRemove} {...(self ? {} : { "aria-label": t("ngManageRemoveAria", { name: player.name }) })} sx={action}>
          {self ? t("leave") : t("ngRemove")}
        </Button>
      )}
      {onClaim && <Button disabled={disabled} onClick={onClaim} sx={action}>{t("ngClaimMine")}</Button>}
      {onRerank && <Button disabled={disabled} onClick={onRerank} sx={action}>{t("knowPlayerRerankAction", { name: player.name })}</Button>}
      {player.userId && <Button href={`/users/${player.userId}`} sx={action}>{t("ngProfile")}</Button>}
      <Box sx={{ flex: 1 }} />
      <IconButton aria-label={t("ngCloseAria")} onClick={onClose} sx={{ width: 44, height: 44, color: "text.secondary", ...tappable }}><CloseIcon fontSize="small" /></IconButton>
    </Box>
  );
}
