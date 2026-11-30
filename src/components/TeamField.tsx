import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box, Button, Chip, FormControl, MenuItem, Select, Snackbar, Typography, alpha } from "@mui/material";
import type { Theme } from "@mui/material/styles";
import GroupsIcon from "@mui/icons-material/Groups";
import type { Imatch, Player } from "~/lib/random";
import { useT } from "~/lib/useT";
import { crewColor } from "~/lib/crewColors";
import { shortNames } from "~/lib/nextGame";
import { teamTitle } from "~/lib/teamsView";
import type { TranslationKey } from "~/lib/i18n";
import type { CrewHeaderChip, CrewRef } from "./team/types";
import { applyFormationLayout, firstFreeSlot, movePlayer, placePlayer, setFormation } from "~/lib/teams";
import { getDefaultFormation, getFormation, getFormationsForSport, type FormationSlot } from "~/lib/formations";
import { TeamDragGhost, useTeamDrag } from "./team/useTeamDrag";
import { NUMERAL_FONT, srOnly, tappable } from "./event/story/styles";

interface Props {
  matches: Imatch[];
  onResultChange: (matches: Imatch[]) => void;
  /** Number under a name: only passed when the game is balanced and the organizer has not hidden it. */
  ratingsMap?: Record<string, number>;
  /** Increment when a server-side randomization starts to animate the reshuffle. */
  shuffleKey?: number;
  /** Event sport id — drives which formations are offered. */
  sport?: string | null;
  /** When false, the field is read-only (no moves, no formation change). */
  canEdit?: boolean;
  /** Drag as well as tap: only for a mouse or trackpad, never a thumb. */
  drag?: boolean;
  /** The viewer's team (0 or 1) and the name on their row: highlighted. */
  viewerTeam?: number | null;
  viewerName?: string | null;
  /** The person's preferred position, only passed when positions are on. */
  positions?: Record<string, string | null | undefined>;
  /** Crew per lineup player (omitted = not a Season participant). */
  crewMap?: Record<string, CrewRef | null>;
  /** Per team half, the Crew(s) represented on that side with their projection. */
  crewChipsByTeamIndex?: CrewHeaderChip[][];
}

const CALM = "@media (prefers-reduced-motion: reduce)";
const POSITION_KEYS: Record<string, TranslationKey> = { GK: "positionGk", DEF: "positionDef", MID: "positionMid", FWD: "positionFwd" };

/** A marker is never narrower than this or wider than that; the gap between neighbours is fixed. */
const MARKER_MIN = 72;
const MARKER_MAX = 128;
const GAP = 6;
/** Pitch border (2) + pitch padding (6) + half padding (8), on each side. */
const SIDE_INSET = 32;
const PITCH_MAX_WIDTH = 600;

/** The slots of a formation grouped into lines (goal-keeper line first), by the depth they share. */
export function linesOfSlots(slots: readonly FormationSlot[]): number[][] {
  const lines: number[][] = [];
  let depth: number | null = null;
  slots.forEach((slot, index) => {
    if (depth === null || Math.abs(slot.x - depth) > 1e-6) {
      lines.push([]);
      depth = slot.x;
    }
    lines[lines.length - 1].push(index);
  });
  return lines;
}

/**
 * How many markers share a line's row. They fill the width in equal columns and, when they do not fit,
 * wrap into balanced rows (five become 3 + 2, never 4 + 1), so no marker is ever squeezed over its neighbour.
 */
export function columnsFor(count: number, width: number): number {
  const fits = Math.max(1, Math.floor((width + GAP) / (MARKER_MIN + GAP)));
  const perRow = Math.min(count, fits);
  return Math.ceil(count / Math.ceil(count / perRow));
}

function useInlineSize(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(340);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setWidth(el.clientWidth || 340);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** Which names are on which team, whatever order or slot they sit in. */
const whoPlaysWhere = (matches: Imatch[]) =>
  matches.map((m) => `${m.team}:${m.players.map((p) => p.name).sort().join("|")}`).join("/");

interface Spot {
  key: string;
  /** The formation slot this spot is, or null for someone the formation has no room for. */
  slot: number | null;
  player?: Player;
}

/** The pitch is green with the page's own primary: a wash in light, a deeper one in dark, so names keep their contrast. */
const surface = (theme: Theme) => alpha(theme.palette.primary.main, theme.palette.mode === "dark" ? 0.16 : 0.11);
const chalk = (theme: Theme) => alpha(theme.palette.primary.main, theme.palette.mode === "dark" ? 0.5 : 0.4);

/**
 * Pitch view of the drawn teams. One half per team, stacked: the first team defends the top goal and attacks
 * down, the second the bottom goal and attacks up, so the two meet at the halfway line. Each half is its
 * formation's lines (goalkeeper, defence, midfield, attack), and each line is a row of equal-width markers that wraps
 * on a narrow screen. Nothing is positioned by percentage, so markers cannot collide; the pitch grows with its content.
 * A tap moves a person to the other team; with a mouse a marker can also be dragged onto a spot or the other half.
 */
export function TeamField({
  matches, onResultChange, ratingsMap, shuffleKey = 0, sport = null, canEdit = true, drag: dragEnabled = true,
  viewerTeam = null, viewerName = null, positions, crewMap, crewChipsByTeamIndex,
}: Props) {
  const t = useT();
  const formations = getFormationsForSport(sport);
  const slotsRef = useRef<Record<string, HTMLElement | null>>({});
  const [pitchRef, pitchWidth] = useInlineSize();
  const lineWidth = Math.max(MARKER_MIN, pitchWidth - SIDE_INSET);

  // Legacy teams may predate formations/slots. Lay them out on the sport's default formation so the pitch
  // renders correctly before any interaction; the first move persists the resolved layout.
  const layout = useMemo(() => applyFormationLayout(matches, sport), [matches, sport]);
  const formationFor = (team: Imatch) => getFormation(sport, team.formation) ?? getDefaultFormation(sport);

  const shorts = useMemo(() => {
    const all = layout.flatMap((m) => m.players.map((p) => p.name));
    const map = new Map<string, string>();
    shortNames(all).forEach((s, i) => map.set(all[i], s));
    return map;
  }, [layout]);

  const labelOf = (name: string, index: number) => {
    const title = teamTitle(name, index);
    return title.custom ? title.name : t(index === 0 ? "tbTeam1" : "tbTeam2");
  };

  const [undoMove, setUndoMove] = useState<{ message: string; previous: Imatch[]; expected: Imatch[] } | null>(null);

  // Into the other half's first free slot; when it has none the person joins it unplaced, as in the list.
  // Never into an occupied slot: that would swap them with someone and leave both teams the size they were.
  const sendToHalf = (name: string, from: string, target: Imatch) => {
    const slot = firstFreeSlot(target.players, formationFor(target).slots.length);
    return slot === null ? movePlayer(layout, name, from, target.team) : placePlayer(layout, name, from, target.team, slot);
  };

  // A tap drops the person into the other half's first free slot, the same one-tap move the list offers.
  const moveToOtherHalf = (playerName: string, fromTeam: string) => {
    const targetIndex = layout.findIndex((m) => m.team !== fromTeam);
    const target = layout[targetIndex];
    if (!target) return;
    const updated = sendToHalf(playerName, fromTeam, target);
    if (updated === layout) return;
    setUndoMove({
      message: t("playerMovedToTeam", { name: shorts.get(playerName) ?? playerName, team: labelOf(target.team, targetIndex) }),
      previous: layout,
      expected: updated,
    });
    onResultChange(updated);
  };

  const slotAtPoint = (x: number, y: number): { team: string; slot: number } | null => {
    for (const [key, el] of Object.entries(slotsRef.current)) {
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        const [team, slot] = key.split(":");
        return { team, slot: Number(slot) };
      }
    }
    return null;
  };

  const {
    drag, activeDropZone, playerMotion, isShuffling, zonesRef, cancelDrag, zoneAtPoint,
    handlePointerDown, handlePointerMove, handlePointerUp,
  } = useTeamDrag({
    matches: layout,
    onResultChange,
    shuffleKey,
    resolveMove: (activeDrag, x, y) => {
      const slotHit = slotAtPoint(x, y);
      if (slotHit) {
        const updated = placePlayer(layout, activeDrag.name, activeDrag.team, slotHit.team, slotHit.slot);
        return updated === layout ? null : { updated, destinationTeam: slotHit.team };
      }
      const teamHit = zoneAtPoint(x, y);
      if (!teamHit || teamHit === activeDrag.team) return null;
      const target = layout.find((m) => m.team === teamHit);
      if (!target) return null;
      const updated = sendToHalf(activeDrag.name, activeDrag.team, target);
      return updated === layout ? null : { updated, destinationTeam: teamHit };
    },
    onTap: (activeDrag) => moveToOtherHalf(activeDrag.name, activeDrag.team),
  });

  const interactive = canEdit && layout.length === 2;

  const renderMarker = (spot: Spot, team: Imatch, teamIdx: number, columns: number) => {
    const basis = {
      flex: `0 0 calc((100% - ${(columns - 1) * GAP}px) / ${columns})`,
      maxWidth: MARKER_MAX,
      minWidth: 0,
      boxSizing: "border-box",
    } as const;
    const slotRef = spot.slot !== null
      ? (el: HTMLElement | null) => { slotsRef.current[`${team.team}:${spot.slot}`] = el; }
      : undefined;

    if (!spot.player) {
      return (
        <Box
          key={spot.key} aria-hidden data-testid={`field-slot-${team.team}-${spot.slot}`} ref={slotRef}
          sx={{
            ...basis, minHeight: 44, borderRadius: "12px",
            border: "1.5px dashed", borderColor: chalk, bgcolor: (theme: Theme) => alpha(theme.palette.background.paper, 0.35),
          }}
        />
      );
    }

    const { player } = spot;
    const full = player.name;
    const short = shorts.get(full) ?? full;
    const me = !!viewerName && viewerTeam === teamIdx && full === viewerName;
    const other = layout.find((m) => m.team !== team.team);
    const otherLabel = other ? labelOf(other.team, teamIdx === 0 ? 1 : 0) : "";
    const rating = ratingsMap?.[full];
    const position = positions?.[full];
    const positionKey = position ? POSITION_KEYS[position] : undefined;
    const crew = crewMap?.[full];
    const arriving = playerMotion?.name === full && playerMotion.destinationTeam === team.team;
    const dragged = drag?.name === full && drag.team === team.team;
    const youTag = me ? ` (${t("ngYouTag")})` : "";

    const body = (
      <>
        <Typography
          component="span" aria-hidden
          sx={{ display: "block", fontSize: "1.0625rem", fontWeight: me ? 700 : 400, lineHeight: 1.2, overflowWrap: "anywhere", textWrap: "balance" }}
        >
          {short}
        </Typography>
        {(rating !== undefined || (positions && positionKey)) && (
          <Typography
            component="span" aria-hidden
            sx={{ display: "block", mt: 0.25, fontFamily: NUMERAL_FONT, fontWeight: 700, fontSize: "1rem", lineHeight: 1.1, letterSpacing: "0.02em", fontVariantNumeric: "tabular-nums" }}
          >
            {[positions && position && positionKey ? position : null, rating !== undefined ? Math.round(rating) : null].filter((v) => v !== null).join(" ")}
          </Typography>
        )}
      </>
    );

    const common = {
      ...basis,
      position: "relative",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      textAlign: "center",
      minHeight: 44,
      px: 0.75,
      py: 0.5,
      borderRadius: "12px",
      font: "inherit",
      m: 0,
      border: "1px solid",
      borderColor: me ? "primary.main" : (theme: Theme) => alpha(theme.palette.text.primary, 0.2),
      borderLeft: crew ? `4px solid ${crewColor(crew.crewId)}` : undefined,
      bgcolor: me ? "primary.main" : "background.paper",
      color: me ? "primary.contrastText" : "text.primary",
      boxShadow: (theme: Theme) => `0 1px 2px ${alpha(theme.palette.common.black, theme.palette.mode === "dark" ? 0.5 : 0.14)}`,
      opacity: dragged ? 0.3 : 1,
      userSelect: "none",
      animation: arriving ? "pf-arrive 400ms ease-out both" : undefined,
      [CALM]: { animation: "none" },
    } as const;

    return (
      <Box
        key={spot.key} ref={slotRef} data-testid={`field-player-${full}`} data-you={me ? "true" : undefined}
        data-motion={arriving ? "arriving" : undefined} title={crew?.crewName ? `${full} · ${crew.crewName}` : full}
        {...(interactive
          ? {
              component: "button" as const,
              type: "button" as const,
              "aria-label": `${t("movePlayerToTeam", { name: full, team: otherLabel })}${youTag}`,
              // A press that ends where it began is a tap, handled by the drag hook for a mouse; a thumb and a key use click.
              onClick: (e: React.MouseEvent) => {
                if (dragEnabled && e.detail > 0) return;
                moveToOtherHalf(full, team.team);
              },
              onPointerDown: dragEnabled ? (e: React.PointerEvent) => handlePointerDown(e, full, team.team) : undefined,
            }
          : {})}
        sx={{
          ...common,
          ...(interactive
            ? { ...tappable, cursor: dragEnabled ? (drag ? "grabbing" : "grab") : "pointer", touchAction: dragEnabled ? "none" : "manipulation", appearance: "none" }
            : {}),
        }}
      >
        {body}
        {!interactive && <Box component="span" sx={srOnly}>{full}{youTag}</Box>}
        {rating !== undefined && <Box component="span" sx={srOnly}>{t("tbRating", { n: Math.round(rating) })}</Box>}
        {positions && position && positionKey && <Box component="span" sx={srOnly}>{t(positionKey)}</Box>}
      </Box>
    );
  };

  return (
    <>
      <TeamDragGhost drag={drag} />
      <Box
        ref={pitchRef}
        data-testid="team-field"
        data-shuffling={isShuffling ? "true" : "false"}
        data-dragging={drag ? "true" : "false"}
        data-can-edit={canEdit ? "true" : "false"}
        data-shuffle-key={shuffleKey}
        onPointerMove={drag ? handlePointerMove : undefined}
        onPointerUp={drag ? handlePointerUp : undefined}
        onPointerCancel={cancelDrag}
        sx={{
          maxWidth: PITCH_MAX_WIDTH,
          mx: "auto",
          display: "flex",
          flexDirection: "column",
          p: "6px",
          borderRadius: 3,
          border: "2px solid",
          borderColor: chalk,
          bgcolor: surface,
          "@keyframes pf-arrive": { from: { opacity: 0.2 }, to: { opacity: 1 } },
          "@keyframes pf-shuffle": { "0%": { opacity: 1 }, "40%": { opacity: 0.25 }, "100%": { opacity: 1 } },
        }}
      >
        {layout.map((team, teamIdx) => {
          const attacksUp = teamIdx === 1;
          const formation = formationFor(team);
          const slotCount = formation.slots.length;
          const placed = new Map<number, Player>();
          const unplaced: Player[] = [];
          for (const p of team.players) {
            if (typeof p.slot === "number" && p.slot < slotCount && !placed.has(p.slot)) placed.set(p.slot, p);
            else unplaced.push(p);
          }
          const lines: Spot[][] = linesOfSlots(formation.slots).map((group) =>
            group
              .map((slot): Spot => ({ key: `slot-${slot}`, slot, player: placed.get(slot) }))
              // An open spot is only worth drawing for someone who can fill it.
              .filter((spot) => spot.player || canEdit),
          );
          // Someone the formation has no room for joins the front line rather than a label of their own.
          const front = lines.filter((l) => l.length > 0).at(-1) ?? lines[lines.length - 1];
          for (const p of unplaced) front.push({ key: `extra-${p.name}`, slot: null, player: p });

          const label = labelOf(team.team, teamIdx);
          const mine = viewerTeam === teamIdx;
          const n = team.players.length;
          const avg = ratingsMap && n > 0 ? Math.round(team.players.reduce((sum, p) => sum + (ratingsMap[p.name] ?? 1000), 0) / n) : null;
          const active = activeDropZone === team.team;

          return (
            <Box key={team.team} sx={{ display: "flex", flexDirection: "column" }}>
              <Box
                role="group" aria-label={label} data-testid="field-half" data-team={team.team} data-viewer-team={mine ? "true" : undefined}
                ref={(el: HTMLElement | null) => { zonesRef.current[team.team] = el; }}
                sx={{
                  display: "flex",
                  flexDirection: attacksUp ? "column-reverse" : "column",
                  gap: 1,
                  p: 1,
                  borderRadius: 2,
                  bgcolor: active ? (theme: Theme) => alpha(theme.palette.primary.main, 0.2) : "transparent",
                  outline: drag ? "2px dashed" : "none",
                  outlineColor: active ? "primary.main" : chalk,
                  outlineOffset: "-2px",
                  transition: "background-color 120ms ease",
                  [CALM]: { transition: "none" },
                }}
              >
                <Box
                  sx={{
                    display: "flex", alignItems: "center", flexWrap: "wrap", columnGap: 1, rowGap: 0.5, minHeight: 44, pb: 0.25,
                    borderBottom: attacksUp ? 0 : "2px solid", borderTop: attacksUp ? "2px solid" : 0, borderColor: mine ? "primary.main" : chalk,
                  }}
                >
                  <Typography
                    component="span" title={label}
                    sx={{ flex: "1 1 auto", minWidth: 0, fontFamily: NUMERAL_FONT, fontWeight: 700, fontSize: "1.25rem", lineHeight: 1.2, overflowWrap: "anywhere", color: mine ? "primary.main" : "text.primary" }}
                  >
                    {label}
                  </Typography>
                  {mine && <Box component="span" sx={srOnly}> ({t("ngYouTag")})</Box>}
                  <Typography component="span" sx={{ fontSize: "0.875rem", color: "text.secondary", whiteSpace: "nowrap" }}>
                    {n === 1 ? t("playerCount", { n }) : t("playerCountPlural", { n })}
                  </Typography>
                  {avg !== null && (
                    <Typography
                      component="span" data-testid={`field-half-elo-${team.team}`}
                      sx={{ fontSize: "0.875rem", color: "text.secondary", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}
                    >
                      {t("tbRating", { n: avg })}
                    </Typography>
                  )}
                  {(crewChipsByTeamIndex?.[teamIdx] ?? []).map((c) => {
                    const up = c.passed > 0;
                    const down = c.passed < 0;
                    return (
                      <Chip
                        key={c.crewId} data-testid={`field-crew-chip-${c.crewId}`} icon={<GroupsIcon />} size="small"
                        label={`${c.name} ${t("stakesPreviewPts", { n: Math.round(c.roundScore) })}${up ? ` ▲${c.passed}` : down ? ` ▼${Math.abs(c.passed)}` : ""} · #${c.positionAfter}`}
                        sx={{
                          display: { xs: "none", sm: "inline-flex" }, bgcolor: alpha(crewColor(c.crewId), 0.25), color: "text.primary", fontWeight: 700, fontSize: "0.75rem", height: 24,
                          "& .MuiChip-icon": { color: "inherit", fontSize: 14 },
                        }}
                      />
                    );
                  })}
                  {formations.length > 1 && (
                    canEdit ? (
                      <FormControl size="small" variant="standard" sx={{ minWidth: 84, flex: "none" }}>
                        <Select
                          data-testid={`field-formation-${team.team}`}
                          value={formation.id}
                          onChange={(e) => {
                            const next = getFormation(sport, e.target.value);
                            if (!next) return;
                            onResultChange(setFormation(layout, team.team, next.id, next.slots.length));
                          }}
                          disableUnderline
                          inputProps={{ "aria-label": `${t("formation")} ${label}` }}
                          MenuProps={{ disableScrollLock: true }}
                          sx={{
                            minHeight: 44, fontFamily: NUMERAL_FONT, fontWeight: 700, fontSize: "1.125rem", color: "text.primary",
                            bgcolor: (theme: Theme) => alpha(theme.palette.background.paper, 0.7), borderRadius: 2, px: 1.25,
                            "& .MuiSelect-select": { py: 0, minHeight: "44px !important", boxSizing: "border-box", display: "flex", alignItems: "center" },
                            ...tappable,
                          }}
                        >
                          {formations.map((f) => (
                            <MenuItem key={f.id} value={f.id} sx={{ minHeight: 44, fontFamily: NUMERAL_FONT, fontWeight: 700, fontSize: "1.125rem" }}>
                              {f.id}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                    ) : (
                      <Typography component="span" data-testid={`field-formation-${team.team}`} sx={{ fontFamily: NUMERAL_FONT, fontWeight: 700, fontSize: "1.125rem", color: "text.secondary" }}>
                        {formation.id}
                      </Typography>
                    )
                  )}
                </Box>

                <Box
                  data-testid="field-lines"
                  sx={{
                    position: "relative",
                    display: "flex",
                    flexDirection: attacksUp ? "column-reverse" : "column",
                    gap: `${GAP + 2}px`,
                    animation: isShuffling ? `pf-shuffle 600ms ease-in-out ${teamIdx * 50}ms both` : undefined,
                    [CALM]: { animation: "none" }
                  }}
                >
                  {lines.filter((l) => l.length > 0).map((line, lineIdx) => {
                    const columns = columnsFor(line.length, lineWidth);
                    return (
                      <Box
                        key={line[0].key} data-testid="field-line"
                        sx={{
                          position: "relative", display: "flex", flexWrap: "wrap", justifyContent: "center", alignItems: "stretch", gap: `${GAP}px`,
                          // The goal area: chalk round the goalkeeper's own line, under the marker and never over a name.
                          ...(lineIdx === 0 && line.length === 1 ? {
                            "&::before": {
                              content: '""', position: "absolute", top: -4, bottom: -4, left: "50%", width: "min(62%, 220px)", transform: "translateX(-50%)",
                              border: "2px solid", borderColor: chalk, borderRadius: attacksUp ? "10px 10px 0 0" : "0 0 10px 10px",
                              [attacksUp ? "borderBottom" : "borderTop"]: 0, pointerEvents: "none",
                            },
                          } : {}),
                        }}
                      >
                        {line.map((spot) => renderMarker(spot, team, teamIdx, columns))}
                      </Box>
                    );
                  })}
                </Box>
              </Box>

              {teamIdx < layout.length - 1 && (
                <Box aria-hidden data-testid="field-halfway" sx={{ display: "flex", alignItems: "center", gap: 0, height: 52, px: 0.5 }}>
                  <Box sx={{ flex: 1, borderTop: "2px solid", borderColor: chalk }} />
                  <Box sx={{ width: 44, height: 44, borderRadius: "50%", border: "2px solid", borderColor: chalk, flex: "none" }} />
                  <Box sx={{ flex: 1, borderTop: "2px solid", borderColor: chalk }} />
                </Box>
              )}
            </Box>
          );
        })}
      </Box>
      <Snackbar
        open={!!undoMove}
        autoHideDuration={6000}
        onClose={() => setUndoMove(null)}
        message={undoMove?.message ?? ""}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
        // Sit above the page's 60s removal undo rather than behind it.
        sx={{ bottom: { xs: 88, sm: 24 } }}
        action={
          <Button
            color="inherit" size="small" sx={{ minHeight: 44, ...tappable }}
            onClick={() => {
              const undo = undoMove;
              setUndoMove(null);
              if (!undo) return;
              // Only undo if the teams are still the ones the move produced: a randomize or another edit in between
              // survives. Who is on which team decides it; the server may have refilled the slots since.
              if (whoPlaysWhere(layout) !== whoPlaysWhere(undo.expected)) return;
              onResultChange(undo.previous);
            }}
          >
            {t("undoRemove")}
          </Button>
        }
      />
    </>
  );
}
