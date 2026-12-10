import {
  Paper, Typography, Stack, Box, Chip, alpha, useTheme,
} from "@mui/material";
import EmojiEventsIcon from "@mui/icons-material/EmojiEvents";
import WhatshotIcon from "@mui/icons-material/Whatshot";
import StarIcon from "@mui/icons-material/Star";
import ShieldIcon from "@mui/icons-material/Shield";
import SportsSoccerIcon from "@mui/icons-material/SportsSoccer";
import SportsIcon from "@mui/icons-material/Sports";
import TrendingUpIcon from "@mui/icons-material/TrendingUp";
import GroupIcon from "@mui/icons-material/Group";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import { useT } from "~/lib/useT";
import type { TranslationKey } from "~/lib/i18n";

export interface ProgressBadge { id: string; earned: boolean; value: number; target: number }
export interface ProgressSeason {
  eventId: string; eventTitle: string; rp: number; tierName: string | null;
  nextTierName: string | null; toNextRp: number | null; pct: number;
  chaseName: string | null; chaseGap: number | null;
}
export interface ProgressMilestone {
  kind: "tier" | "games50" | "mvp5" | "goals5"; remaining: number; pct: number;
  toNextRp: number | null; nextTierName: string | null;
}
export interface PlayerProgressData {
  form: string[]; formWins: number; streak: number; longestStreak: number; bestMonthGoals: number;
  badges: ProgressBadge[];
  quest: { play: { value: number; target: number }; score: { value: number; target: number }; vote: { value: number; target: number } };
  milestone: ProgressMilestone | null;
  season: ProgressSeason | null;
}

const BADGE_KEYS: Record<string, TranslationKey> = {
  firstWin: "statsBadgeFirstWin", tenGames: "statsBadgeTenGames", everPresent: "statsBadgeEverPresent",
  firstMvp: "statsBadgeFirstMvp", hatTrick: "statsBadgeHatTrick", fiveMvps: "statsBadgeFiveMvps",
  fiftyGames: "statsBadgeFiftyGames", crew20: "statsBadgeCrew20",
};
const BADGE_ICONS: Record<string, typeof StarIcon> = {
  firstWin: EmojiEventsIcon, tenGames: SportsIcon, everPresent: ShieldIcon, firstMvp: StarIcon,
  hatTrick: SportsSoccerIcon, fiveMvps: EmojiEventsIcon, fiftyGames: TrendingUpIcon, crew20: GroupIcon,
};

/**
 * The engagement block (player card, next milestone, monthly quest, badges)
 * rendered from the `progress` payload of GET /api/me/stats. Shared by the
 * standalone stats page and the own-profile stats tab so both stay identical.
 */
export function PlayerProgressCard({ progress, avgRating, totalGoals, userName }: {
  progress: PlayerProgressData;
  avgRating: number;
  totalGoals: number;
  userName: string;
}) {
  const t = useT();
  const theme = useTheme();
  const milestone = progress.milestone;
  const milestoneText = !milestone ? "" :
    milestone.kind === "tier" ? t("statsMilestoneTier", { toNextRp: milestone.toNextRp ?? 0, tier: milestone.nextTierName ?? "" }) :
    milestone.kind === "games50" ? t("statsMilestoneGames50", { remaining: milestone.remaining }) :
    milestone.kind === "mvp5" ? t("statsMilestoneMvp5", { remaining: milestone.remaining }) :
    t("statsMilestoneGoals5", { remaining: milestone.remaining, target: totalGoals + milestone.remaining });

  return (
    <>
      <Paper elevation={2} sx={{
        borderRadius: 3, p: { xs: 2, sm: 3 }, color: "common.white",
        background: `linear-gradient(120deg, ${theme.palette.primary.dark}, ${theme.palette.primary.main})`,
      }}>
        <Stack spacing={1.25}>
          <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 1 }}>
            <Typography variant="h6" fontWeight={700}>{userName}</Typography>
            {progress.season?.tierName && (
              <Chip label={progress.season.tierName} size="small" sx={{ fontWeight: 800, bgcolor: "warning.light", color: "warning.contrastText" }} />
            )}
          </Box>
          {progress.season ? (
            <Box>
              <Typography variant="h4" fontWeight={800}>
                {progress.season.rp.toLocaleString()} <Typography component="span" variant="caption">{t("statsRankPoints")} · {progress.season.eventTitle}</Typography>
              </Typography>
              <Box sx={{ height: 10, borderRadius: 5, bgcolor: alpha("#ffffff", 0.25), mt: 1, overflow: "hidden" }}>
                <Box sx={{ width: `${progress.season.pct}%`, height: "100%", bgcolor: "warning.light", borderRadius: 5, transition: "width 0.5s" }} />
              </Box>
              {progress.season.nextTierName && progress.season.toNextRp !== null && (
                <Typography variant="caption">{t("statsMilestoneTier", { toNextRp: progress.season.toNextRp, tier: progress.season.nextTierName })}</Typography>
              )}
            </Box>
          ) : (
            <Typography variant="h4" fontWeight={800}>
              {avgRating} <Typography component="span" variant="caption">{t("statsAvgRating")}</Typography>
            </Typography>
          )}
          <Stack direction="row" spacing={2} alignItems="center" flexWrap="wrap">
            {progress.streak > 0 && (
              <Chip icon={<WhatshotIcon />} label={t("statsProgressStreak", { streak: progress.streak })} size="small" sx={{ fontWeight: 700, bgcolor: alpha("#ffffff", 0.18), color: "common.white" }} />
            )}
            {progress.form.length > 0 && (
              <Stack direction="row" spacing={0.5} alignItems="center">
                <Typography variant="caption" sx={{ opacity: 0.85 }}>{t("statsForm")}</Typography>
                {progress.form.map((r, i) => (
                  <Box key={i} sx={{
                    width: 22, height: 22, borderRadius: "50%", display: "grid", placeItems: "center",
                    fontSize: "0.65rem", fontWeight: 800, color: "common.white",
                    bgcolor: r === "W" ? "success.main" : r === "D" ? "grey.500" : "error.main",
                  }}>{r}</Box>
                ))}
                <Typography variant="caption" sx={{ opacity: 0.85 }}>{t("statsFormWins", { wins: progress.formWins, total: progress.form.length })}</Typography>
              </Stack>
            )}
          </Stack>
          {progress.season && (
            <Typography variant="body2" sx={{ opacity: 0.9 }}>
              {progress.season.chaseName && progress.season.chaseGap !== null
                ? t("statsChase", { gap: progress.season.chaseGap, name: progress.season.chaseName })
                : t("statsLeadingCrew")}
            </Typography>
          )}
        </Stack>
      </Paper>

      {milestone && (
        <Paper elevation={0} sx={{ borderRadius: 3, p: 2, bgcolor: alpha(theme.palette.warning.main, theme.palette.mode === "dark" ? 0.16 : 0.08), border: `1px solid ${alpha(theme.palette.warning.main, 0.35)}` }}>
          <Typography variant="body2"><b>{t("statsNextUp")}:</b> {milestoneText}</Typography>
        </Paper>
      )}

      <Paper elevation={2} sx={{ borderRadius: 3, p: { xs: 2, sm: 3 } }}>
        <Stack spacing={2.5}>
          <Box>
            <Typography variant="subtitle1" fontWeight={600} gutterBottom>{t("statsQuestTitle")}</Typography>
            {([
              { label: t("statsQuestPlay", { target: progress.quest.play.target }), ...progress.quest.play },
              { label: t("statsQuestScore"), ...progress.quest.score },
              { label: t("statsQuestVote"), ...progress.quest.vote },
            ]).map((q) => (
              <Stack key={q.label} direction="row" justifyContent="space-between" alignItems="center" sx={{ py: 0.75, borderBottom: `1px dashed ${theme.palette.divider}` }}>
                <Typography variant="body2">{q.label}</Typography>
                <Chip
                  size="small" icon={q.value >= q.target ? <CheckCircleIcon /> : undefined}
                  label={`${q.value}/${q.target}`}
                  color={q.value >= q.target ? "success" : "default"} variant={q.value >= q.target ? "filled" : "outlined"}
                />
              </Stack>
            ))}
          </Box>
          <Box>
            <Typography variant="subtitle1" fontWeight={600} gutterBottom>{t("statsBadges")}</Typography>
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
              {progress.badges.map((b) => {
                const Icon = BADGE_ICONS[b.id] ?? StarIcon;
                return (
                  <Paper key={b.id} variant="outlined" sx={{
                    p: 1.25, width: 118, textAlign: "center", borderRadius: 2,
                    borderColor: b.earned ? "warning.main" : "divider",
                    bgcolor: b.earned ? alpha(theme.palette.warning.main, 0.08) : "transparent",
                    opacity: b.earned ? 1 : 0.55,
                  }}>
                    <Icon sx={{ color: b.earned ? "warning.dark" : "text.disabled", fontSize: 26 }} />
                    <Typography variant="caption" fontWeight={700} display="block">{t(BADGE_KEYS[b.id] ?? "statsBadgeFirstWin")}</Typography>
                    <Typography variant="caption" color="text.secondary">{b.earned ? t("statsBadgeEarned") : `${b.value}/${b.target}`}</Typography>
                  </Paper>
                );
              })}
            </Box>
          </Box>
        </Stack>
      </Paper>
    </>
  );
}
