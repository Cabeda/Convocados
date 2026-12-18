import { useState } from "react";
import {
  Alert, Box, Chip, FormControl, InputLabel, MenuItem, Paper, Select,
  Stack, Tab, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Tabs, Typography,
  useMediaQuery, useTheme,
} from "@mui/material";
import { EmojiEvents } from "@mui/icons-material";
import { useT } from "~/lib/useT";
import { CURRENT_RULE_VERSION, crewScoringWindow } from "~/lib/leaderboard";
import type { CrewStanding, LeaderboardResult, PlayerStanding } from "~/lib/leaderboard";

export interface LeaderboardScope {
  type: "event" | "season";
  seasonId: string | null;
  name: string | null;
  startsAt: string | null;
  endsAt: string | null;
}

export interface LeaderboardPayload extends LeaderboardResult {
  scope: LeaderboardScope;
  /** The Season's scoring rule, so full and half rounds are labelled correctly. */
  ruleVersion?: string;
  /** Expected Games that scale a v3 Season's Crew window. */
  expectedGames?: number | null;
  hidden?: boolean;
}

export interface LeaderboardSeasonOption {
  id: string;
  name: string;
  status: string;
}

interface LeaderboardTablesProps {
  data: LeaderboardPayload | null;
  loading: boolean;
  selectedScopeId: string;
  seasonOptions: LeaderboardSeasonOption[];
  onScopeChange: (scopeId: string) => void;
  eventId?: string;
  /** Hide the Players tab (e.g. when Season Rank replaces it). */
  showPlayers?: boolean;
  /** Hide the Crews tab. */
  showCrews?: boolean;
}

function StatHeader({ label, title }: { label: string; title: string }) {
  return <TableCell align="right" title={title} sx={{ fontWeight: 700, whiteSpace: "nowrap" }}>{label}</TableCell>;
}

function PlayerStandingsTable({ rows, label }: { rows: PlayerStanding[]; label: string }) {
  const t = useT();
  return (
    <TableContainer sx={{ overflowX: "auto" }}>
      <Table size="small" aria-label={label}>
        <TableHead>
          <TableRow>
            <TableCell sx={{ fontWeight: 700 }} title={t("seasonRankColPlace")}>#</TableCell>
            <TableCell sx={{ fontWeight: 700, minWidth: 140 }}>{label}</TableCell>
            <StatHeader label={t("leaderboardPoints")} title={t("leaderboardPoints")} />
            <StatHeader label={t("leaderboardPlayed")} title={t("leaderboardPlayed")} />
            <StatHeader label={t("leaderboardWins")} title={t("leaderboardWins")} />
            <StatHeader label={t("leaderboardDraws")} title={t("leaderboardDraws")} />
            <StatHeader label={t("leaderboardLosses")} title={t("leaderboardLosses")} />
            <StatHeader label={t("leaderboardGoalsFor")} title={t("seasonRankTeamGoalsTitle", { name: t("seasonRankColGoalsFor") })} />
            <StatHeader label={t("leaderboardGoalsAgainst")} title={t("seasonRankTeamGoalsTitle", { name: t("seasonRankColGoalsAgainst") })} />
            <StatHeader label={t("leaderboardGoalDifference")} title={t("seasonRankTeamGoalsTitle", { name: t("seasonRankColGoalDifference") })} />
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.name}>
              <TableCell sx={{ color: "text.secondary", fontWeight: 700 }}>{row.rank}</TableCell>
              <TableCell sx={{ fontWeight: row.rank === 1 ? 700 : 500 }}>
                <Stack direction="row" spacing={0.75} sx={{ alignItems: "center", flexWrap: "wrap", gap: 0.5 }}>
                  <Box component="span" sx={{ whiteSpace: "nowrap" }}>{row.name}</Box>
                  {row.crewName && (
                    <Chip
                      size="small"
                      variant="outlined"
                      label={row.crewName}
                      sx={{ height: 18, fontSize: "0.65rem", "& .MuiChip-label": { px: 0.75 } }}
                    />
                  )}
                </Stack>
              </TableCell>
              <TableCell align="right" sx={{ fontWeight: 700 }}>{row.points}</TableCell>
              <TableCell align="right">{row.played}</TableCell>
              <TableCell align="right">{row.wins}</TableCell>
              <TableCell align="right">{row.draws}</TableCell>
              <TableCell align="right">{row.losses}</TableCell>
              <TableCell align="right">{row.goalsFor}</TableCell>
              <TableCell align="right">{row.goalsAgainst}</TableCell>
              <TableCell align="right" sx={{ color: row.goalDifference > 0 ? "success.main" : row.goalDifference < 0 ? "error.main" : "text.secondary" }}>
                {row.goalDifference > 0 ? "+" : ""}{row.goalDifference}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function CrewScoreChips({ row, eventId, ruleVersion, expectedGames }: {
  row: CrewStanding;
  eventId?: string;
  ruleVersion?: string;
  expectedGames?: number | null;
}) {
  const t = useT();
  // The per-game chips name the full-weight count, so v3 has to say that
  // Season's count rather than the pilot's "six".
  const isV3 = ruleVersion === CURRENT_RULE_VERSION;
  const { full } = crewScoringWindow(ruleVersion, expectedGames);
  const countedTitle = isV3 ? t("crewScoreCountedV3", { full }) : t("crewScoreCounted");
  const droppedTitle = isV3 ? t("crewScoreDroppedV3", { full }) : t("crewScoreDropped");
  return (
    <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5 }}>
      {row.gameScores.map((entry, index) => {
        const href = eventId ? `/events/${eventId}/games/${entry.gameId}` : undefined;
        return (
          <Box
            key={entry.gameId}
            {...(href ? { component: "a" as const, href } : {})}
            title={entry.credit === 1 ? countedTitle : entry.credit > 0 ? t("crewScoreHalf") : droppedTitle}
            aria-label={`${t("crewGameScores")} ${index + 1}: ${Math.round(entry.score)}`}
            sx={{
              width: 44,
              textAlign: "center",
              py: 0.25,
              borderRadius: 1,
              fontVariantNumeric: "tabular-nums",
              fontSize: "0.72rem",
              fontWeight: entry.counted ? 700 : 400,
              color: entry.counted ? "primary.contrastText" : "text.secondary",
              bgcolor: entry.counted ? "primary.main" : "action.hover",
              border: "1px solid",
              borderColor: entry.counted ? "primary.main" : "divider",
              ...(href ? { textDecoration: "none", "&:hover": { opacity: 0.85 } } : {}),
            }}
          >
            {Math.round(entry.score)}
          </Box>
        );
      })}
    </Box>
  );
}

/** Explain a Crew's full- and half-weight window with the Season's own numbers. */
function crewTitles(t: ReturnType<typeof useT>, ruleVersion?: string, expectedGames?: number | null) {
  if (ruleVersion === CURRENT_RULE_VERSION) {
    const { full, half } = crewScoringWindow(ruleVersion, expectedGames);
    return {
      points: t("crewPointsTitleV3", { full, total: full + half }),
      rounds: t("crewRoundsTitleV3", { full, half }),
    };
  }
  if (ruleVersion === "season-v2") {
    return { points: t("crewPointsTitleV2"), rounds: t("crewRoundsTitleV2") };
  }
  return { points: t("crewBestSixTitle"), rounds: t("crewRoundsTitle") };
}

/** Rounds that reached the Season total: a fraction for v1, one number for half-credit rules. */
function roundsLabel(row: CrewStanding, ruleVersion?: string, expectedGames?: number | null): string {
  if (crewScoringWindow(ruleVersion, expectedGames).half === 0) return `${row.roundsCounted}/${row.roundsRepresented}`;
  return String(row.gameScores.filter((entry) => entry.credit > 0).length);
}

function CrewStandingsList({ rows, label, eventId, ruleVersion, expectedGames }: {
  rows: CrewStanding[];
  label: string;
  eventId?: string;
  ruleVersion?: string;
  expectedGames?: number | null;
}) {
  const t = useT();
  const titles = crewTitles(t, ruleVersion, expectedGames);
  return (
    <Stack spacing={1} sx={{ p: 1.5 }} data-testid="crew-standings-mobile" aria-label={label}>
      {rows.map((row) => (
        <Box
          key={row.crewId}
          sx={{
            p: 1.25,
            borderRadius: 2,
            border: "1px solid",
            borderColor: "divider",
            bgcolor: "action.hover",
          }}
        >
          <Stack direction="row" alignItems="center" spacing={1}>
            <Typography variant="body2" fontWeight={700} color="text.secondary" sx={{ minWidth: 18 }}>
              {row.rank}
            </Typography>
            <Typography variant="subtitle1" fontWeight={row.rank === 1 ? 700 : 600} noWrap sx={{ flex: 1, minWidth: 0 }}>
              {row.name}
            </Typography>
            <Typography
              variant="h6"
              fontWeight={700}
              title={titles.points}
              sx={{ fontVariantNumeric: "tabular-nums" }}
            >
              {Math.round(row.points)}
            </Typography>
          </Stack>
          <Typography variant="caption" color="text.secondary" title={titles.rounds}>
            {roundsLabel(row, ruleVersion, expectedGames)} {t("leaderboardRounds")}
          </Typography>
          <Box sx={{ mt: 1 }}>
            <CrewScoreChips row={row} eventId={eventId} ruleVersion={ruleVersion} expectedGames={expectedGames} />
          </Box>
        </Box>
      ))}
    </Stack>
  );
}

function CrewStandingsTable({ rows, label, eventId, ruleVersion, expectedGames }: {
  rows: CrewStanding[];
  label: string;
  eventId?: string;
  ruleVersion?: string;
  expectedGames?: number | null;
}) {
  const t = useT();
  const titles = crewTitles(t, ruleVersion, expectedGames);
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"), { noSsr: true });
  if (isMobile) return <CrewStandingsList rows={rows} label={label} eventId={eventId} ruleVersion={ruleVersion} expectedGames={expectedGames} />;
  return (
    <TableContainer sx={{ overflowX: "auto" }}>
      <Table size="small" aria-label={label}>
        <TableHead>
          <TableRow>
            <TableCell sx={{ fontWeight: 700 }}>#</TableCell>
            <TableCell sx={{ fontWeight: 700, minWidth: 140 }}>{label}</TableCell>
            <StatHeader label={t("leaderboardPoints")} title={titles.points} />
            <StatHeader label={t("leaderboardRounds")} title={titles.rounds} />
            <TableCell sx={{ fontWeight: 700, whiteSpace: "nowrap" }}>{t("crewGameScores")}</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.crewId}>
              <TableCell sx={{ color: "text.secondary", fontWeight: 700 }}>{row.rank}</TableCell>
              <TableCell sx={{ fontWeight: row.rank === 1 ? 700 : 500, whiteSpace: "nowrap" }}>{row.name}</TableCell>
              <TableCell align="right" sx={{ fontWeight: 700 }} title={t("crewTieBreakTotal", { total: Math.round(row.tieBreakTotal) })}>
                {Math.round(row.points)}
              </TableCell>
              <TableCell align="right">{roundsLabel(row, ruleVersion, expectedGames)}</TableCell>
              <TableCell sx={{ minWidth: 160 }}>
                <Box sx={{ maxWidth: 220 }}>
                  <CrewScoreChips row={row} eventId={eventId} ruleVersion={ruleVersion} expectedGames={expectedGames} />
                </Box>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function PlayerStandingsPanel({ rows, label, emptyMessage }: {
  rows: PlayerStanding[];
  label: string;
  emptyMessage?: string;
}) {
  return rows.length > 0
    ? <PlayerStandingsTable rows={rows} label={label} />
    : <Alert severity="info" sx={{ m: 2 }}>{emptyMessage}</Alert>;
}

function CrewStandingsPanel({ rows, label, emptyMessage, eventId, ruleVersion, expectedGames }: {
  rows: CrewStanding[];
  label: string;
  emptyMessage?: string;
  eventId?: string;
  ruleVersion?: string;
  expectedGames?: number | null;
}) {
  return rows.length > 0
    ? <CrewStandingsTable rows={rows} label={label} eventId={eventId} ruleVersion={ruleVersion} expectedGames={expectedGames} />
    : <Alert severity="info" sx={{ m: 2 }}>{emptyMessage}</Alert>;
}

export function LeaderboardTables({ data, loading, selectedScopeId, seasonOptions, onScopeChange, eventId, showPlayers = true, showCrews = true }: LeaderboardTablesProps) {
  const t = useT();
  const [tab, setTab] = useState(0);
  if (loading && !data) return <Paper variant="outlined" sx={{ p: 3, borderRadius: 3 }}><Typography color="text.secondary">{t("loading")}</Typography></Paper>;
  if (!data) return null;
  // An opted-in Season keeps its Crew table when the Event hides competitive
  // detail; only an Event-wide scope is fully hidden.
  const hiddenSeason = data.hidden === true && data.scope.type === "season";
  if (data.hidden && !hiddenSeason) return <Paper variant="outlined" sx={{ p: 2, borderRadius: 3 }}><Alert severity="info">{t("leaderboardHidden")}</Alert></Paper>;

  const scopeLabel = data.scope.type === "season" ? data.scope.name ?? t("season") : t("allGames");
  const availableSeasonOptions = seasonOptions.filter((season) => season.status !== "cancelled");
  const bothTabs = showPlayers && showCrews && !hiddenSeason;
  const playerTabActive = showPlayers && !hiddenSeason && (!bothTabs || tab === 0);
  const crewTabActive = showCrews && (!bothTabs || tab === 1);
  return (
    <Stack spacing={2}>
      <Paper variant="outlined" sx={{ p: { xs: 2, sm: 2.5 }, borderRadius: 3 }}>
        <Stack direction={{ xs: "column", sm: "row" }} spacing={2} sx={{ alignItems: { xs: "stretch", sm: "center" }, justifyContent: "space-between" }}>
          <Box>
            <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
              <EmojiEvents color="primary" />
              <Typography variant="h6" fontWeight={700}>{t("leaderboard")}</Typography>
            </Stack>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{t("leaderboardDescription")}</Typography>
            <Typography variant="caption" color="text.secondary">{scopeLabel} · {t("leaderboardGames", { n: data.gamesCount })}</Typography>
          </Box>
          {availableSeasonOptions.length > 0 && (
            <FormControl size="small" sx={{ minWidth: 220 }}>
              <InputLabel>{t("leaderboardScope")}</InputLabel>
              <Select label={t("leaderboardScope")} value={selectedScopeId} onChange={(event) => onScopeChange(event.target.value)}>
                <MenuItem value="all">{t("allGames")}</MenuItem>
                {availableSeasonOptions.map((season) => <MenuItem key={season.id} value={season.id}>{season.name}</MenuItem>)}
              </Select>
            </FormControl>
          )}
        </Stack>
      </Paper>

      {hiddenSeason && <Alert severity="info">{t("leaderboardDetailsHidden")}</Alert>}

      {data.gamesCount === 0 ? (
        <Alert severity="info">{t("leaderboardNoGames")}</Alert>
      ) : (
        <Paper variant="outlined" sx={{ borderRadius: 3, overflow: "hidden" }}>
          <Box sx={{ px: 2, py: 1.5, borderBottom: "1px solid", borderColor: "divider" }}>
            <Typography variant="h6" fontWeight={700}>{t("seasonStandings")}</Typography>
          </Box>
          {bothTabs && (
            <Tabs value={tab} onChange={(_, value) => setTab(value)} variant="fullWidth" aria-label={t("seasonStandings")}>
              <Tab label={t("seasonStandingsPlayers")} />
              <Tab label={t("seasonStandingsCrews")} />
            </Tabs>
          )}
          {playerTabActive && (
            <PlayerStandingsPanel rows={data.players} label={t("leaderboardPlayer")} emptyMessage={t("leaderboardNoGames")} />
          )}
          {crewTabActive && (
            <CrewStandingsPanel rows={data.crews} label={t("leaderboardCrew")} emptyMessage={t("leaderboardNoCrews")} eventId={eventId} ruleVersion={data.ruleVersion} expectedGames={data.expectedGames} />
          )}
        </Paper>
      )}
    </Stack>
  );
}
