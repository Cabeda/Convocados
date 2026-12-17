import { useEffect, useState, type ReactNode } from "react";
import { Box, Chip, Typography } from "@mui/material";
import { useT } from "~/lib/useT";
import type { TranslationKey } from "~/lib/i18n";
import type { Player } from "../types";
import { EASE, focusRing, srOnly, tonal } from "./styles";
import { display, typo } from "./typeScale";

const CALM = "@media (prefers-reduced-motion: reduce)";
const POSITION_KEYS: Record<string, TranslationKey> = { GK: "positionGk", DEF: "positionDef", MID: "positionMid", FWD: "positionFwd" };

/** The one heading style of the page's sections: "Line-up", "Teams", "Bench". */
export const sectionHeading = { ...typo.section, m: 0, textWrap: "balance" } as const;

/**
 * Names that appeared after the first paint, and only those: they slide in. Nothing animates on first load,
 * and a name that was there from the start never does.
 */
function useFreshNames(names: readonly string[]): ReadonlySet<string> {
  const [known, setKnown] = useState(() => new Set(names));
  const fresh = names.filter((n) => !known.has(n));
  const freshKey = JSON.stringify(fresh);
  const allKey = JSON.stringify(names);
  // A new name keeps its entrance for a little longer than the 180ms it takes, then counts as known.
  useEffect(() => {
    if (freshKey === "[]") return;
    const id = setTimeout(() => setKnown((k) => new Set([...k, ...(JSON.parse(allKey) as string[])])), 400);
    return () => clearTimeout(id);
  }, [freshKey, allKey]);
  return new Set(fresh);
}

interface RowsProps {
  players: readonly Player[];
  viewerId: string | null;
  positionsEnabled: boolean;
  /** Number the rows from 1 (the bench is a queue: its order is the news). */
  numbered?: boolean;
  /** A tap opens options for this person (their profile, Remove, Leave). */
  canPress?: (player: Player) => boolean;
  selectedId?: string | null;
  onPress?: (player: Player) => void;
  /** Id of the options a pressed row controls. */
  controlsId?: string;
  /** The options of the selected row: they open right under it, in its column. */
  options?: (player: Player) => ReactNode;
  /** `data-testid` of the list. */
  testId?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
}

/**
 * Full names in two columns (one when two will not fit: the browser decides, in rem, so large text gets one column
 * too). The numbers run down the first column and on down the second. Nothing else: no avatars, no initials.
 * The viewer's own row is in the primary colour and bold.
 */
export function RosterRows({ players, viewerId, positionsEnabled, numbered = true, canPress, selectedId, onPress, controlsId, options, testId, ariaLabel, ariaLabelledBy }: RowsProps) {
  const t = useT();
  const fresh = useFreshNames(players.map((p) => p.name));
  return (
    <Box
      component="ol" role="list" data-testid={testId} aria-label={ariaLabel} aria-labelledby={ariaLabelledBy}
      sx={{ m: 0, p: 0, columns: "9rem 2", columnGap: 3, listStyle: "none" }}
    >
      {players.map((player, i) => {
        const me = !!viewerId && player.userId === viewerId;
        const pressable = !!onPress && !!canPress?.(player);
        const selected = selectedId === player.id;
        // ADR 0018: an auto-confirmed row is assumed attendance, not an answer.
        // It carries a visible marker and says so in a pressable row's name too,
        // so it never reads as an explicit "yes" to a screen reader.
        const autoTag = player.autoConfirmed ? t("ngConfirmedAuto") : null;
        const label = (me ? `${player.name} (${t("ngYouTag")})` : player.name) + (autoTag ? ` ${autoTag}` : "");
        const body = (
          <>
            {numbered && (
              <Box component="span" aria-hidden sx={{ flex: "none", width: "1.75rem", ...display.sm, color: me ? "primary.main" : "text.secondary" }}>
                {i + 1}
              </Box>
            )}
            <Box component="span" sx={{ flex: 1, minWidth: 0, ...typo.body, overflowWrap: "anywhere", fontWeight: me ? 700 : 400, color: me ? "primary.main" : "text.primary" }}>
              {player.name}
              {me && !pressable && <Box component="span" sx={srOnly}> ({t("ngYouTag")})</Box>}
            </Box>
            {positionsEnabled && player.position && POSITION_KEYS[player.position] && (
              <Chip size="small" label={t(POSITION_KEYS[player.position])} sx={{ flex: "none", bgcolor: tonal, fontWeight: 700 }} />
            )}
            {autoTag && <Chip size="small" label={autoTag} data-testid="confirmed-auto" sx={{ flex: "none", bgcolor: tonal, fontWeight: 700 }} />}
          </>
        );
        const rowSx = {
          display: "flex", alignItems: "center", gap: 0, width: "100%", minHeight: 44, py: 0.5, boxSizing: "border-box",
        } as const;
        return (
          <Box
            component="li" key={player.id} data-testid="roster-row" data-me={me ? "true" : undefined}
            sx={{
              breakInside: "avoid", display: "block",
              ...(fresh.has(player.name) ? {
                animation: `lineupIn 180ms ${EASE}`,
                "@keyframes lineupIn": { from: { transform: "translateY(6px)", opacity: 0 }, to: { transform: "none", opacity: 1 } },
                [CALM]: { animation: "none" },
              } : {}),
            }}
          >
            {pressable ? (
              <Box
                component="button" type="button" onClick={() => onPress?.(player)} aria-expanded={selected} {...(controlsId ? { "aria-controls": controlsId } : {})}
                aria-label={t("ngOptionsFor", { name: label })} data-trigger={`row:${player.id}`} title={player.name}
                sx={{
                  ...rowSx, appearance: "none", border: 0, m: 0, px: 0, font: "inherit", textAlign: "left", color: "inherit", bgcolor: selected ? "action.hover" : "transparent",
                  borderRadius: 2, cursor: "pointer", WebkitTapHighlightColor: "transparent", touchAction: "manipulation", ...focusRing,
                  "&:active": { opacity: 0.7 }, [CALM]: { "&:active": { opacity: 1 } },
                }}
              >
                {body}
              </Box>
            ) : (
              <Box sx={rowSx}>{body}</Box>
            )}
            {selected && options?.(player)}
          </Box>
        );
      })}
    </Box>
  );
}

interface HeadProps {
  id: string;
  title: string;
  /** Said once, quietly, after the title ("Drawn early"). */
  note?: string;
  /** The right-hand end: the count, or the pitch/list toggle. */
  end?: ReactNode;
}

/** A section's heading row: the title at the left (the page's one heading style), something small at the right. */
export function SectionHead({ id, title, note, end }: HeadProps) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", columnGap: 1.5, minHeight: 44 }}>
      <Box sx={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", columnGap: 1.25, minWidth: 0 }}>
        <Typography id={id} component="h3" sx={sectionHeading}>{title}</Typography>
        {note && <Typography component="span" data-testid="section-note" sx={{ ...typo.caption, color: "text.secondary" }}>{note}</Typography>}
      </Box>
      {end}
    </Box>
  );
}

/**
 * "9/16": how many are in, the only place on the page that says so. The number is big, the capacity small.
 * It ticks (a short fade) when someone joins while the page is open, never on first load.
 */
export function LineupCount({ n, max }: { n: number; max: number }) {
  const t = useT();
  // The number the page opened with does not tick; any other number, reached while the page is open, does.
  const [opened] = useState(n);
  const ticks = n !== opened;
  return (
    <Box data-testid="lineup-count" sx={{ display: "inline-flex", alignItems: "baseline", ...display.sm, lineHeight: 1 }}>
      <Box
        component="span" key={n} aria-hidden
        sx={{ ...display.md, ...(ticks ? { animation: `lineupTick 180ms ${EASE}`, "@keyframes lineupTick": { from: { opacity: 0, transform: "translateY(4px)" }, to: { opacity: 1, transform: "none" } }, [CALM]: { animation: "none" } } : {}) }}
      >
        {n}
      </Box>
      <Box component="span" aria-hidden sx={{ ...display.sm, color: "text.secondary" }}>/{max}</Box>
      <Box component="span" sx={srOnly}>{t("ngLineupAria", { n, max })}</Box>
    </Box>
  );
}
