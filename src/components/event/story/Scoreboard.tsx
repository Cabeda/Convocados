import "@fontsource/barlow-condensed/latin-600.css";
import "@fontsource/barlow-condensed/latin-700.css";
import { useState } from "react";
import { Box, Typography } from "@mui/material";
import { BOARD_MAX_WIDTH, EASE } from "./styles";
import { display, scoreDash, scoreSize, SCORE_BIG, SCORE_SMALL, typo } from "./typeScale";

// Kept for the components that import them from here.
export { EASE, NUMERAL_FONT, motion } from "./styles";

/** The big and the small numeral size; the strip is the same element at the small one. */
const SHRINK = SCORE_BIG / SCORE_SMALL;

export interface ScoreboardProps {
  teamOneName: string;
  teamTwoName: string;
  scoreOne: number | null;
  scoreTwo: number | null;
  /** The strip form: one line, the same scoreboard at the small size. */
  compact: boolean;
  /** Roll the digits to a new value (only after the viewer saved a score). */
  rollOnChange?: boolean;
}

const CALM = "@media (prefers-reduced-motion: reduce)";

/**
 * A numeral. Its size changes in one step and a transform animation (never a
 * font-size transition, which re-lays the glyphs every frame) glides it from the
 * old size to the new one, so the strip and the card are the same element.
 */
function Numeral({ testId, value, color, compact, animate, roll, align }: {
  testId: string; value: number | null; color: string; compact: boolean; animate: boolean; roll: boolean; align: "left" | "right";
}) {
  // No score yet: two small dashes in the numeral face. At full size a dash is a fat grey bar.
  const name = compact ? "recapNumeralShrink" : "recapNumeralGrow";
  return (
    <Typography
      component="span"
      data-testid={testId}
      sx={{
        display: "block", color, whiteSpace: "nowrap",
        ...display.md, lineHeight: 0.95, ...scoreSize(compact || value === null),
        transformOrigin: `${align} bottom`,
        ...(animate ? {
          animation: `${name} 280ms ${EASE}`,
          "@keyframes recapNumeralShrink": { from: { transform: `scale(${SHRINK})` }, to: { transform: "scale(1)" } },
          "@keyframes recapNumeralGrow": { from: { transform: `scale(${1 / SHRINK})` }, to: { transform: "scale(1)" } },
          [CALM]: { animation: "none" },
        } : {}),
      }}
    >
      <Box
        component="span"
        key={roll ? String(value) : "static"}
        sx={roll ? {
          display: "inline-block",
          animation: `scoreRoll 250ms ${EASE}`,
          "@keyframes scoreRoll": { from: { transform: "translateY(0.4em)", opacity: 0 }, to: { transform: "none", opacity: 1 } },
          [CALM]: { animation: "none" },
        } : { display: "inline-block" }}
      >
        {value ?? "–"}
      </Box>
    </Typography>
  );
}

/**
 * The one memorable thing on the page: big tabular numerals, winner in the
 * primary colour, loser quieter. It is capped to a narrow column so the two
 * numbers sit together on a wide screen. The strip is this same element at a
 * smaller size on one line, so expanding and collapsing never swaps it out.
 */
export function Scoreboard({ teamOneName, teamTwoName, scoreOne, scoreTwo, compact, rollOnChange = false }: ScoreboardProps) {
  const missing = scoreOne === null || scoreTwo === null;
  const a = scoreOne ?? 0;
  const b = scoreTwo ?? 0;
  const colour = (wins: boolean) => (!missing && wins ? "primary.main" : "text.secondary");
  // Only animate a size change the viewer caused, never the first paint.
  const [seenCompact, setSeenCompact] = useState(compact);
  const [animate, setAnimate] = useState(false);
  if (seenCompact !== compact) { setSeenCompact(compact); setAnimate(true); }

  const nameSx = (winner: boolean, area: string, align: "left" | "right") => ({
    gridArea: area, ...(compact ? typo.body : typo.caption), fontWeight: winner ? 700 : 400, lineHeight: compact ? 1.2 : 1.25,
    overflowWrap: "break-word", textWrap: "balance", color: "text.primary", minWidth: 0,
    textAlign: align, alignSelf: compact ? "center" : "end",
  });

  return (
    <Box
      sx={{
        // The strip is one line, a scoreboard: "Team 1  7 – 6  Team 2". The result sits in the middle and each name
        // leans toward it (team 1 right-aligned, team 2 left-aligned), so the line stays symmetric whatever the names.
        display: "grid", columnGap: compact ? 1.5 : 1.5, rowGap: 0, maxWidth: BOARD_MAX_WIDTH, mx: "auto", width: "100%",
        gridTemplateColumns: compact ? "minmax(0, 1fr) auto auto auto minmax(0, 1fr)" : "1fr auto 1fr",
        gridTemplateAreas: compact ? '"n1 s1 d s2 n2"' : '"n1 . n2" "s1 d s2"',
        alignItems: compact ? "center" : "end",
      }}
    >
      <Typography sx={nameSx(!missing && a >= b, "n1", compact ? "right" : "left")}>{teamOneName}</Typography>
      <Box sx={{ gridArea: "s1", minWidth: 0, textAlign: "left" }}>
        <Numeral testId="score-one" value={scoreOne} color={colour(a >= b)} compact={compact} animate={animate} roll={rollOnChange} align="left" />
      </Box>
      <Typography
        aria-hidden
        sx={{ gridArea: "d", ...display.md, fontWeight: 400, ...scoreDash(compact), lineHeight: 0.95, color: "text.secondary", pb: compact ? 0 : 0.5 }}
      >{missing ? "" : "–"}</Typography>
      <Box sx={{ gridArea: "s2", minWidth: 0, textAlign: compact ? "left" : "right" }}>
        <Numeral testId="score-two" value={scoreTwo} color={colour(b >= a)} compact={compact} animate={animate} roll={rollOnChange} align={compact ? "left" : "right"} />
      </Box>
      <Typography sx={nameSx(!missing && b >= a, "n2", compact ? "left" : "right")}>{teamTwoName}</Typography>
    </Box>
  );
}
