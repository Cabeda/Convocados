import { useState, type DragEvent } from "react";
import { Alert, Box, Button, IconButton, Menu, MenuItem, Stack, TextField, Typography } from "@mui/material";
import ArrowDownwardIcon from "@mui/icons-material/ArrowDownward";
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpward";
import CloseIcon from "@mui/icons-material/Close";
import DragIndicatorIcon from "@mui/icons-material/DragIndicator";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import SwapHorizIcon from "@mui/icons-material/SwapHoriz";
import { useT } from "~/lib/useT";
import { splitRoster } from "~/lib/rosterCapacity";
import type { RotationSuggestion } from "~/lib/rotationSuggestion";
import type { Player } from "../types";
import { AnonymousPlayerIcon, PlayerAvatar } from "../PlayerIdentity";
import { tappable } from "./styles";
import { typo } from "./typeScale";

const POSITIONS = [
  ["", "positionNone", "positionNone"],
  ["GK", "positionGk", "positionGkShort"],
  ["DEF", "positionDef", "positionDefShort"],
  ["MID", "positionMid", "positionMidShort"],
  ["FWD", "positionFwd", "positionFwdShort"],
] as const;

interface Props {
  players: readonly Player[];
  maxPlayers: number;
  positionsEnabled: boolean;
  /** Move one person: by a step (the arrows) or to a place (a drag). The page works out the new order from the latest one. */
  onMove: (playerId: string, target: { by: number } | { to: number }) => void;
  /** Exchange the places of two people in one action. */
  onSwap: (playerId: string, otherId: string) => void;
  /** A balance-preserving substitution the organizer may apply in one tap. Null when no pair exists. */
  suggestion: RotationSuggestion | null;
  onApplySuggestion: (outId: string, inId: string) => void;
  onResetOrder: () => void;
  onSetPosition: (name: string, position: string | null) => void;
  onRemove: (player: Player) => void;
  error: string | null;
  onDismissError: () => void;
}

/**
 * The organizer's tools for the list, on their own page: reorder (drag, or the arrows for keyboards
 * and screen readers), back to sign-up order, one position per player, and remove. The first
 * `maxPlayers` play; the rest wait on the bench.
 */
export function ManageLineup({ players, maxPlayers, positionsEnabled, onMove, onSwap, suggestion, onApplySuggestion, onResetOrder, onSetPosition, onRemove, error, onDismissError }: Props) {
  const t = useT();
  const { active, bench } = splitRoster(players, maxPlayers);
  const [drag, setDrag] = useState<{ from: number; over: number | null } | null>(null);
  const [swapFor, setSwapFor] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  // The roster can change between the suggestion being worked out and this render; a pair whose
  // people are gone simply produces no callout (the swap path would reject it anyway).
  const byId = new Map(players.map((p) => [p.id, p]));
  const suggestedOut = suggestion ? byId.get(suggestion.outId) : undefined;
  const suggestedIn = suggestion ? byId.get(suggestion.inId) : undefined;

  const row = (player: Player, index: number) => (
    <Box
      component="li" key={player.id} draggable
      onDragStart={() => setDrag({ from: index, over: null })}
      onDragOver={(e: DragEvent) => { e.preventDefault(); setDrag((d) => (d ? { ...d, over: index } : d)); }}
      onDrop={() => { if (drag && drag.over !== null && drag.over !== drag.from) onMove(players[drag.from].id, { to: drag.over }); setDrag(null); }}
      onDragEnd={() => setDrag(null)}
      sx={{
        display: "flex", alignItems: "center", flexWrap: positionsEnabled ? "wrap" : "nowrap", columnGap: 0.5, minHeight: 52, py: 0.5, listStyle: "none", borderTop: 1, borderColor: "divider",
        opacity: drag?.from === index ? 0.4 : 1, boxShadow: drag && drag.over === index && drag.from !== index ? (th) => `inset 0 2px 0 ${th.palette.primary.main}` : "none",
      }}
    >
      <Box sx={{ display: "flex", flex: "none" }}>
        <IconButton aria-label={t("ngManageMoveUp", { name: player.name })} disabled={index === 0} onClick={() => onMove(player.id, { by: -1 })} sx={{ width: 44, height: 44, ...tappable }}><ArrowUpwardIcon fontSize="small" /></IconButton>
        <IconButton aria-label={t("ngManageMoveDown", { name: player.name })} disabled={index === players.length - 1} onClick={() => onMove(player.id, { by: 1 })} sx={{ width: 44, height: 44, ...tappable }}><ArrowDownwardIcon fontSize="small" /></IconButton>
      </Box>
      {player.userId
        ? <PlayerAvatar userId={player.userId} name={player.name} image={player.image} size={24} clickable={false} />
        : <span title={t("anonymousPlayer")}><AnonymousPlayerIcon /></span>}
      <Typography title={player.name} sx={positionsEnabled
        ? { flex: "1 1 12rem", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", ...typo.caption }
        : { flex: "1 1 4rem", minWidth: 0, overflowWrap: "anywhere", ...typo.caption }}>
        {index < maxPlayers ? `${index + 1}. ` : `${index - maxPlayers + 1}. `}{player.name}
      </Typography>
      {positionsEnabled && (
        <TextField
          select size="small" variant="standard" value={player.position ?? ""}
          onChange={(e) => onSetPosition(player.name, e.target.value || null)}
          sx={{ minWidth: 64 }}
          slotProps={{
            select: {
              renderValue: (value) => {
                const option = POSITIONS.find(([v]) => v === value);
                return option ? t(option[2]) : "";
              },
            },
            htmlInput: { "aria-label": `${t("positionLabel")}: ${player.name}` },
          }}
        >
          {POSITIONS.map(([value, key]) => <MenuItem key={value} value={value}>{t(key)}</MenuItem>)}
        </TextField>
      )}
      <Box data-testid="row-actions" sx={{ display: "flex", marginLeft: "auto", flex: "none" }}>
        <IconButton
          aria-label={t("ngManageSwapAria", { name: player.name })}
          title={t("ngManageSwapAria", { name: player.name })}
          aria-haspopup="menu" aria-expanded={swapFor?.id === player.id}
          disabled={players.length < 2}
          onClick={(e) => setSwapFor({ id: player.id, anchor: e.currentTarget })}
          sx={{ width: 44, height: 44, ...tappable }}
        >
          <SwapHorizIcon fontSize="small" />
        </IconButton>
        <DragIndicatorIcon
          aria-hidden data-testid="drag-grip" fontSize="small"
          sx={{ alignSelf: "center", mx: 0.5, color: "text.secondary", cursor: "grab", "@media (pointer: coarse)": { display: "none" } }}
        />
        <IconButton aria-label={t("ngManageRemoveAria", { name: player.name })} onClick={() => onRemove(player)} sx={{ width: 44, height: 44, color: "error.main", ...tappable }}><CloseIcon fontSize="small" /></IconButton>
      </Box>
    </Box>
  );

  return (
    <Stack spacing={2}>
      <Typography sx={{ ...typo.caption, color: "text.secondary", textWrap: "pretty" }}>{t("ngManageHint", { n: maxPlayers })}</Typography>
      {suggestion && suggestedOut && suggestedIn && (
        <Box data-testid="rotation-suggestion" sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", columnGap: 1, rowGap: 0.5, border: 1, borderColor: "divider", borderRadius: 1, p: 1 }}>
          <Typography sx={{ ...typo.caption, flex: "1 1 14rem" }}>
            <strong>{t("ngRotationTitle")}:</strong>{" "}
            {t("ngRotationSuggestion", {
              out: suggestedOut.name,
              in: suggestedIn.name,
              position: t(POSITIONS.find(([value]) => value === suggestion.position)?.[1] ?? "positionNone"),
            })}
          </Typography>
          <Button onClick={() => onApplySuggestion(suggestion.outId, suggestion.inId)} sx={{ minHeight: 44, textTransform: "none", fontWeight: 700, ...tappable }}>{t("ngRotationApply")}</Button>
        </Box>
      )}
      {error && <Alert severity="error" onClose={onDismissError}>{error}</Alert>}
      {players.length === 0 ? (
        <Typography>{t("ngManageEmpty")}</Typography>
      ) : (
        <Box>
          <Typography component="h2" sx={{ ...typo.label }}>{t("ngManagePlaying", { n: active.length, max: maxPlayers })}</Typography>
          <Box component="ul" sx={{ m: 0, p: 0 }}>{active.map((p, i) => row(p, i))}</Box>
          {bench.length > 0 && (
            <>
              <Typography component="h2" sx={{ mt: 2, ...typo.label }}>{t("ngBenchHeading", { n: bench.length })}</Typography>
              <Box component="ul" sx={{ m: 0, p: 0 }}>{bench.map((p, i) => row(p, maxPlayers + i))}</Box>
            </>
          )}
        </Box>
      )}
      <Box>
        <Button startIcon={<RestartAltIcon />} onClick={onResetOrder} sx={{ minHeight: 44, textTransform: "none", fontWeight: 700, ...tappable }}>{t("resetPlayerOrder")}</Button>
      </Box>
      <Menu
        anchorEl={swapFor?.anchor ?? null} open={!!swapFor} onClose={() => setSwapFor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }} transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        {players.filter((p) => p.id !== swapFor?.id).map((p) => (
          <MenuItem
            key={p.id}
            onClick={() => {
              const fromId = swapFor?.id;
              setSwapFor(null);
              if (fromId) onSwap(fromId, p.id);
            }}
          >
            {t("ngManageSwapWith", { name: p.name })}
          </MenuItem>
        ))}
      </Menu>
    </Stack>
  );
}
