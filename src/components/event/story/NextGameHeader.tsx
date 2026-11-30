import { Box, Typography } from "@mui/material";
import { useLocale } from "~/lib/useT";
import { formatDateInTz } from "~/lib/timezones";
import { countdownOf, isGameDay, type NextGamePhase } from "~/lib/nextGame";
import { foreignTimezoneLabel, sentenceCase } from "~/lib/eventHeader";
import { NUMERAL_FONT, tonal } from "./styles";

interface Props {
  /** `open`, `live`, `signupsSoon` — the phases that show a date — or `cancelled`, which shows the one that was called off. */
  phase: Extract<NextGamePhase, "open" | "live" | "signupsSoon" | "cancelled">;
  /** The date of the NEXT game (for a game that has ended, its next occurrence). */
  date: Date;
  timezone: string;
  now: number;
  startMs: number;
  durationMinutes: number;
}

/** The viewer's own time zone, read here so a test can say where the viewer is. */
const viewerTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * The game's date and time as one lockup: a small calendar tile (weekday, day, month) beside the time, large,
 * with its length and what happens next under it. The tile is a plain tonal shape, not a card. It is the only
 * place on the page that says when the game is, and the only place that says it once: the header above says
 * where and how much, the line-up below says who.
 *
 * Inside the last day the label reads "Game day" and a countdown runs; while it is being played, a "Live now" pill.
 */
export function NextGameHeader({ phase, date, timezone, now, startMs, durationMinutes }: Props) {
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
  const heading = cancelled ? t("headerCancelled") : gameDay ? t("ngGameDay") : t("nextGame");

  return (
    <Box>
      <Typography id="next-game-heading" component="h2" tabIndex={-1} sx={{ fontSize: "1.0625rem", fontWeight: 700, lineHeight: 1.3, outline: "none", textWrap: "balance" }}>
        {heading}
      </Typography>
      <Box sx={{ mt: 1.5, display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: 2.5, rowGap: 1 }}>
        <Box
          data-testid="date-tile" role="img" aria-label={at({ weekday: "long", day: "numeric", month: "long" })}
          sx={{
            flex: "none", width: "4.5rem", py: 1, borderRadius: "1rem", bgcolor: tonal, textAlign: "center",
            fontFamily: NUMERAL_FONT, color: cancelled ? "text.secondary" : "text.primary", userSelect: "none",
          }}
        >
          <Box aria-hidden sx={{ display: "grid", justifyItems: "center" }}>
            <Box component="span" sx={{ fontFamily: "inherit", fontSize: "1rem", fontWeight: 600, lineHeight: 1.15, color: "text.secondary" }}>{weekday}</Box>
            <Box component="span" sx={{ fontFamily: "inherit", fontSize: "2.5rem", fontWeight: 700, lineHeight: 1, fontVariantNumeric: "tabular-nums" }}>{dayNumber}</Box>
            <Box component="span" sx={{ fontFamily: "inherit", fontSize: "1rem", fontWeight: 600, lineHeight: 1.15, color: "text.secondary" }}>{month}</Box>
          </Box>
        </Box>
        <Box sx={{ minWidth: 0 }}>
          <Typography
            data-testid="next-game-time"
            sx={{
              fontFamily: NUMERAL_FONT, fontWeight: 700, fontSize: "min(3.25rem, 14vw)", lineHeight: 1, fontVariantNumeric: "tabular-nums",
              ...(cancelled ? { textDecoration: "line-through", color: "text.secondary" } : {}),
            }}
          >
            {time}
          </Typography>
          {durationMinutes > 0 && (
            <Typography data-testid="next-game-length" sx={{ mt: 0.5, fontSize: "1rem", lineHeight: 1.35, color: "text.secondary" }}>{t("headerDuration", { n: durationMinutes })}</Typography>
          )}
          {zone && <Typography data-testid="tz-label" sx={{ fontSize: "1rem", lineHeight: 1.35, color: "text.secondary", overflowWrap: "anywhere" }}>{zone}</Typography>}
          {phase === "live" && (
            <Box
              data-testid="live-pill"
              sx={{ display: "inline-flex", alignItems: "center", gap: 0.75, mt: 0.5, px: 1.5, minHeight: 28, borderRadius: 999, bgcolor: "primary.main", color: "primary.contrastText", fontSize: "0.875rem", fontWeight: 700 }}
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
            <Typography data-testid="next-game-sub" sx={{ fontSize: "1rem", lineHeight: 1.35, fontWeight: gameDay ? 700 : 400, color: gameDay ? "primary.main" : "text.secondary", fontVariantNumeric: "tabular-nums", textWrap: "balance" }}>
              {status}
            </Typography>
          )}
        </Box>
      </Box>
    </Box>
  );
}
