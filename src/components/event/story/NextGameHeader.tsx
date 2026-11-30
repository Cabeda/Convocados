import type { ReactNode } from "react";
import { Box, Typography } from "@mui/material";
import { useLocale } from "~/lib/useT";
import { formatDateInTz } from "~/lib/timezones";
import { countdownOf, isGameDay, type NextGamePhase } from "~/lib/nextGame";
import { foreignTimezoneLabel, sentenceCase } from "~/lib/eventHeader";
import { srOnly, tonal } from "./styles";
import { display, muted, typo } from "./typeScale";

interface Props {
  /** `open`, `live`, `signupsSoon` — the phases that show a date — or `cancelled`, which shows the one that was called off. */
  phase: Extract<NextGamePhase, "open" | "live" | "signupsSoon" | "cancelled">;
  /** The date of the NEXT game (for a game that has ended, its next occurrence). */
  date: Date;
  timezone: string;
  now: number;
  startMs: number;
  /** Say "Next game" above the lockup. Only when something above it needs telling apart (a recap of the last game). */
  showLabel: boolean;
  /** The line under the lockup: whether it repeats, how long it lasts and what it costs. */
  meta?: ReactNode;
}

/** The viewer's own time zone, read here so a test can say where the viewer is. */
const viewerTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * The game's date and time as one lockup: a small calendar tile (weekday, day, month) beside the time, large,
 * with its length and what happens next under it. The tile is a plain tonal shape, not a card. It is the only
 * place on the page that says when the game is, and the only place that says it once: the header above says
 * where and how much, the line-up below says who.
 *
 * One status line says what is happening: the countdown (in the primary colour inside the last day), "Live now" while
 * it is played, "Sign-ups open in a moment" between weeks. No "Game day" label: the tile, the time and that line say it.
 */
export function NextGameHeader({ phase, date, timezone, now, startMs, showLabel, meta }: Props) {
  const { locale, t } = useLocale();
  const cancelled = phase === "cancelled";
  const gameDay = phase !== "signupsSoon" && !cancelled && isGameDay(now, startMs, timezone);
  const at = (o: Intl.DateTimeFormatOptions) => formatDateInTz(date, locale, timezone, o);
  const weekday = sentenceCase(at({ weekday: "short" }), locale);
  const month = sentenceCase(at({ month: "short" }), locale);
  const dayNumber = at({ day: "numeric" });
  const time = at({ hour: "2-digit", minute: "2-digit" });
  const left = phase === "open" ? countdownOf(startMs - now) : null;
  const zone = foreignTimezoneLabel(timezone, viewerTimezone());

  let status: string | null = null;
  if (phase === "signupsSoon") status = t("ngSignupsSoon");
  else if (left) {
    status = left.hours === 0 ? t("ngStartsInM", { m: left.minutes })
      : left.minutes === 0 ? t("ngStartsInH", { h: left.hours })
        : t("ngStartsInHM", { h: left.hours, m: left.minutes });
  }
  const heading = t("nextGame");

  return (
    <Box>
      {/* The name of the region and the place focus lands on; seen only when it tells this block from the recap above it. */}
      <Typography id="next-game-heading" component="h2" tabIndex={-1} sx={{ ...typo.section, outline: "none", textWrap: "balance", ...(showLabel ? { mb: 1.5 } : srOnly) }}>
        {heading}
      </Typography>
      <Box sx={{ display: "flex", alignItems: "center", columnGap: 2.5, rowGap: 1 }}>
        <Box
          data-testid="date-tile" role="img" aria-label={at({ weekday: "long", day: "numeric", month: "long" })}
          sx={{
            flex: "none", width: "4.5rem", py: 1, borderRadius: "1rem", bgcolor: tonal, textAlign: "center",
            fontFamily: "inherit", color: cancelled ? "text.secondary" : "text.primary", userSelect: "none",
          }}
        >
          <Box aria-hidden sx={{ display: "grid", justifyItems: "center", ...display.sm, fontWeight: 600 }}>
            <Box component="span" sx={{ font: "inherit", ...muted }}>{weekday}</Box>
            <Box component="span" sx={{ ...display.md, lineHeight: 1 }}>{dayNumber}</Box>
            <Box component="span" sx={{ font: "inherit", ...muted }}>{month}</Box>
          </Box>
        </Box>
        <Box sx={{ minWidth: 0 }}>
          <Typography
            data-testid="next-game-time"
            sx={{ ...display.xl, ...(cancelled ? { textDecoration: "line-through", color: "text.secondary" } : {}) }}
          >
            {time}
          </Typography>
          {zone && <Typography data-testid="tz-label" sx={{ ...typo.caption, ...muted, overflowWrap: "anywhere" }}>{zone}</Typography>}
          {phase === "live" && (
            <Box
              data-testid="live-pill"
              sx={{ display: "inline-flex", alignItems: "center", gap: 0.75, mt: 0.5, px: 1.5, minHeight: 28, borderRadius: 999, bgcolor: "primary.main", color: "primary.contrastText", ...typo.fine, fontWeight: 700 }}
            >
              <Box
                aria-hidden
                sx={{
                  width: 8, height: 8, borderRadius: "50%", bgcolor: "currentColor",
                  animation: "ngPulse 1600ms ease-in-out infinite",
                  "@keyframes ngPulse": { "0%,100%": { opacity: 1 }, "50%": { opacity: 0.35 } },
                  "@media (prefers-reduced-motion: reduce)": { animation: "none" },
                }}
              />
              {t("ngLiveNow")}
            </Box>
          )}
          {status && (
            <Typography
              data-testid="next-game-sub"
              sx={{ mt: 0.5, ...typo.label, ...(gameDay ? { color: "primary.main" } : { ...muted, fontWeight: 400 }), fontVariantNumeric: "tabular-nums", textWrap: "balance" }}
            >
              {status}
            </Typography>
          )}
        </Box>
      </Box>
      {meta}
    </Box>
  );
}
