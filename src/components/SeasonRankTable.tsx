/* eslint-disable @eslint-react/set-state-in-effect, react-hooks/set-state-in-effect -- Async server data initializes local state; a new Season starts a fresh table. */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Paper, Typography, Box, Chip, Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  TableSortLabel, Alert, Button, Collapse, IconButton, Link, alpha, useTheme, Skeleton,
} from "@mui/material";
import KeyboardArrowDownIcon from "@mui/icons-material/KeyboardArrowDown";
import { TIER_COLORS, TIER_NAMES } from "~/lib/seasonRank";
import type { PlayerGameResult, PlayerStanding, TieBreakKey } from "~/lib/leaderboard";
import { TIE_BREAK_KEYS } from "~/lib/rankExplainer";
import type { TranslationKey } from "~/lib/i18n";
import { useLocale } from "~/lib/useT";
import { apiRequest } from "~/lib/api/client";
import { TierTransitionDialog } from "./TierTransitionDialog";
import { useLiveRefresh } from "./useLiveRefresh";

/** One row of `GET …/seasons/{seasonId}/rank` (ungated: Place, RP, Tier, games). */
export interface SeasonRankPlayer {
  name: string;
  display: number;
  tier: number;
  tierName?: string | null;
  games: number;
  place: number;
  decidedBy: TieBreakKey | null;
}

export interface SeasonRankPayload {
  seasonId: string;
  /** Already in the official order: Place ascending, then name. */
  players: SeasonRankPlayer[];
  edges: number[];
  expectedGames: number;
  maxPoints: number;
  gamesCount: number;
  enabled: boolean;
  youName?: string | null;
}

type SortKey = "place" | "name" | "rp" | "played" | "wins" | "draws" | "losses" | "goalsFor" | "goalsAgainst" | "goalDifference" | "goals" | "assists" | "mvp";
type SortState = { key: SortKey; dir: "asc" | "desc" } | null;

interface Row {
  name: string;
  crewName: string | null;
  place: number;
  shared: boolean;
  rp: number;
  tier: number;
  tierName: string;
  played: number;
  decidedBy: TieBreakKey | null;
  toNext: number;
  nextTier: string | null;
  wins: number;
  draws: number;
  losses: number;
  goalsFor: number;
  goalsAgainst: number;
  goalDifference: number;
  goals: number;
  assists: number;
  mvp: number;
  games: PlayerGameResult[];
  officialIndex: number;
}

const HIDDEN_TEXT = {
  // Strings, not numbers: MUI's `sx` reads `width: 1` as 100%, which stretched this span across the page.
  position: "absolute", width: "1px", height: "1px", margin: "-1px", padding: 0, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap", border: 0,
} as const;

/** Numbers sort high-to-low on a first click; names, Place, games played, losses and goals against (fewer is better) low-to-high. */
const DEFAULT_DIR: Record<SortKey, "asc" | "desc"> = {
  place: "asc", name: "asc", played: "asc", losses: "asc", goalsAgainst: "asc", rp: "desc", wins: "desc", draws: "desc", goalsFor: "desc",
  goalDifference: "desc", goals: "desc", assists: "desc", mvp: "desc",
};

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

function sortValue(row: Row, key: SortKey): number | string {
  switch (key) {
    case "place": return row.place;
    case "name": return row.name;
    case "rp": return row.rp;
    case "played": return row.played;
    case "wins": return row.wins;
    case "draws": return row.draws;
    case "losses": return row.losses;
    case "goalsFor": return row.goalsFor;
    case "goalsAgainst": return row.goalsAgainst;
    case "goalDifference": return row.goalDifference;
    case "goals": return row.goals;
    case "assists": return row.assists;
    case "mvp": return row.mvp;
  }
}

function buildRows(data: SeasonRankPayload | null, standings: PlayerStanding[] | undefined): Row[] {
  if (!data || !Array.isArray(data.players) || !Array.isArray(data.edges)) return [];
  const edges = data.edges;
  const byName = new Map((standings ?? []).map((s) => [s.name, s]));
  const placeCount = new Map<number, number>();
  for (const p of data.players) placeCount.set(p.place, (placeCount.get(p.place) ?? 0) + 1);
  return data.players.map((p, officialIndex) => {
    const hi = edges[p.tier + 1];
    const s = byName.get(p.name);
    return {
      name: p.name,
      crewName: s?.crewName ?? null,
      place: p.place,
      shared: (placeCount.get(p.place) ?? 0) > 1,
      rp: p.display,
      tier: p.tier,
      tierName: p.tierName ?? TIER_NAMES[p.tier] ?? TIER_NAMES[0],
      played: p.games,
      decidedBy: p.decidedBy ?? null,
      toNext: hi === undefined ? 0 : Math.max(0, hi - p.display),
      nextTier: hi === undefined ? null : TIER_NAMES[p.tier + 1] ?? null,
      wins: s?.wins ?? 0,
      draws: s?.draws ?? 0,
      losses: s?.losses ?? 0,
      goalsFor: s?.goalsFor ?? 0,
      goalsAgainst: s?.goalsAgainst ?? 0,
      goalDifference: s?.goalDifference ?? 0,
      goals: s?.goals ?? 0,
      assists: s?.assists ?? 0,
      mvp: s?.mvp ?? 0,
      games: s?.games ?? [],
      officialIndex,
    };
  });
}

/**
 * The Season's player table (ADR 0058): Place, Tier, RP and — when the standings are visible —
 * every number that decides the order, with a row you can open to see each game and why the
 * row sits where it does. Live: it asks the server again every 15 s while the tab is visible.
 *
 * `standings` is the gated leaderboard (W-D-L, team goals, goals/assists/MVP, per-game results).
 * Without it the table is the ungated RP table: no detail columns and no expander.
 */
export function SeasonRankTable({ eventId, seasonId, showTransition = true, standings, live = true }: {
  eventId: string;
  seasonId: string;
  showTransition?: boolean;
  standings?: PlayerStanding[];
  /** Keep the table fresh. Off for a Season that can no longer change. */
  live?: boolean;
}) {
  const theme = useTheme();
  const { locale, t } = useLocale();
  const [data, setData] = useState<SeasonRankPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<SortState>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const aliveRef = useRef(true);

  const fetchRank = useCallback(async () => {
    const json = await apiRequest("GET /api/events/{id}/seasons/{seasonId}/rank", { params: { id: eventId, seasonId } });
    // The contract is SeasonRankPayload (SPEC-season-rp); the generated map may lag behind it.
    if (aliveRef.current) setData(json as unknown as SeasonRankPayload);
  }, [eventId, seasonId]);

  useEffect(() => {
    aliveRef.current = true;
    setData(null);
    setError(null);
    setSort(null);
    setExpanded(null);
    fetchRank().catch(() => { if (aliveRef.current) setError("Season Rank is unavailable."); });
    return () => { aliveRef.current = false; };
  }, [fetchRank]);

  useLiveRefresh(fetchRank, { enabled: live && !!data });

  const detail = Array.isArray(standings) && standings.length > 0;
  const official = useMemo(() => buildRows(data, detail ? standings : undefined), [data, standings, detail]);
  const rows = useMemo(() => {
    if (!sort) return official;
    const factor = sort.dir === "asc" ? 1 : -1;
    return [...official].sort((a, b) => {
      const av = sortValue(a, sort.key);
      const bv = sortValue(b, sort.key);
      const byKey = typeof av === "string" ? av.localeCompare(String(bv), locale) : (av as number) - (bv as number);
      return factor * byKey || a.officialIndex - b.officialIndex;
    });
  }, [official, sort, locale]);

  // Players with no Crew sit in their own section below the crewed rows, keeping
  // their overall Place. Without standings the crew is unknown, so no section.
  const crewedRows = rows.filter((r) => r.crewName);
  const uncrewedRows = rows.filter((r) => !r.crewName);
  const sectioned = crewedRows.length > 0 && uncrewedRows.length > 0;
  const displayedRows = sectioned ? [...crewedRows, ...uncrewedRows] : rows;

  if (error) return <Alert severity="info">{error}</Alert>;
  if (!data) return <Skeleton variant="rounded" height={180} />;
  if (!data.enabled) return null;

  const showGoals = detail && official.some((r) => r.goals > 0);
  const showAssists = detail && official.some((r) => r.assists > 0);
  const showMvp = detail && official.some((r) => r.mvp > 0);
  const teamGoals = (name: string) => t("seasonRankTeamGoalsTitle", { name });

  const columnName: Record<SortKey, string> = {
    place: t("seasonRankColPlace"), name: t("leaderboardPlayer"), rp: t("seasonRankColRp"), played: t("seasonRankColPlayed"),
    wins: t("seasonRankColWins"), draws: t("seasonRankColDraws"), losses: t("seasonRankColLosses"), goalsFor: t("seasonRankColGoalsFor"), goalsAgainst: t("seasonRankColGoalsAgainst"),
    goalDifference: t("seasonRankColGoalDifference"), goals: t("seasonRankColGoals"), assists: t("seasonRankColAssists"), mvp: t("seasonRankColMvp"),
  };

  const onSort = (key: SortKey) => setSort((current) => {
    if (!current || current.key !== key) return key === "place" ? null : { key, dir: DEFAULT_DIR[key] };
    const dir = current.dir === "asc" ? "desc" : "asc";
    return key === "place" && dir === "asc" ? null : { key, dir };
  });

  // The grid (FotMob-style): every column at every width, scrolling sideways inside the container.
  // Chevron, Place and Player pin to the left, RP to the right; their cells need an opaque background
  // (the row's own tint painted over the paper colour) so scrolling cells never show through.
  const tint = (a: number) => `linear-gradient(${alpha(theme.palette.primary.main, a)}, ${alpha(theme.palette.primary.main, a)})`;
  const headTint = tint(theme.palette.mode === "dark" ? 0.15 : 0.06);
  const youTint = tint(0.08);
  const edgeShadow = alpha(theme.palette.common.black, 0.22);
  const CHEVRON_W = 32;
  const PLACE_W = 36;
  const placeLeft = detail ? CHEVRON_W : 0;
  const nameLeft = placeLeft + PLACE_W;
  const pinLeft = (left: number, opts: { last?: boolean; head?: boolean; you?: boolean } = {}) => ({
    position: "sticky", left, zIndex: opts.head ? 3 : 2, bgcolor: "background.paper",
    backgroundImage: opts.head ? headTint : opts.you ? youTint : "none",
    ...(opts.last ? { boxShadow: `inset -1px 0 0 ${theme.palette.divider}, 3px 0 4px -3px ${edgeShadow}` } : {}),
  } as const);
  const pinRight = (opts: { head?: boolean; you?: boolean } = {}) => ({
    position: "sticky", right: 0, zIndex: opts.head ? 3 : 2, bgcolor: "background.paper",
    backgroundImage: opts.head ? headTint : opts.you ? youTint : "none",
    boxShadow: `inset 1px 0 0 ${theme.palette.divider}, -3px 0 4px -3px ${edgeShadow}`,
  } as const);
  const NUM = { px: 0.5, minWidth: 30, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" } as const;

  const headerCell = (key: SortKey, short: string, opts: { align?: "left" | "center" | "right"; title?: string; sx?: object } = {}) => {
    // Sectioned, the displayed order is not globally monotonic, so no header may
    // claim a global sort (aria-sort or arrow); the caption says "within each section".
    const active = !sectioned && (sort ? sort.key === key : key === "place");
    const dir = sort ? sort.dir : "asc";
    const name = opts.title ?? columnName[key];
    return (
      <TableCell
        align={opts.align ?? "center"}
        sortDirection={active ? dir : false}
        sx={{ fontWeight: 700, ...NUM, ...opts.sx }}
      >
        <TableSortLabel active={active} direction={dir} onClick={() => onSort(key)} title={name}>
          <span aria-hidden="true">{short}</span>
          <Box component="span" sx={HIDDEN_TEXT}>{name}</Box>
        </TableSortLabel>
      </TableCell>
    );
  };

  const dateLabel = (iso: string) => new Date(iso).toLocaleDateString(locale, { day: "numeric", month: "short" });
  const criterionName = (key: TieBreakKey) => t(TIE_BREAK_KEYS[key].label as TranslationKey);
  const criterionValue = (row: Row, key: TieBreakKey): string => ({
    rp: String(row.rp), games: String(row.played), goalDifference: signed(row.goalDifference), goalsFor: String(row.goalsFor), wins: String(row.wins),
  })[key];

  /** Why this row sits where it does: the row above it, the row below it, and any rows level with it. */
  const placeLines = (row: Row): string[] => {
    const lines: string[] = [];
    const prev = official[row.officialIndex - 1];
    const next = official[row.officialIndex + 1];
    const peers = official.filter((r) => r.place === row.place && r.name !== row.name);
    if (prev && prev.place !== row.place && prev.decidedBy) {
      lines.push(t("seasonRankDecidedBehind", { name: prev.name, criterion: criterionName(prev.decidedBy), a: criterionValue(row, prev.decidedBy), b: criterionValue(prev, prev.decidedBy) }));
    }
    if (peers.length > 0) lines.push(t("seasonRankDecidedLevel", { names: peers.map((r) => r.name).join(", ") }));
    if (row.decidedBy && next) {
      lines.push(t(TIE_BREAK_KEYS[row.decidedBy].decidedBy as TranslationKey, { name: next.name, a: criterionValue(row, row.decidedBy), b: criterionValue(next, row.decidedBy) }));
    }
    return lines;
  };

  // chevron? + Place + Player + P + RP, then W D L GF GA GD with the standings, then the optional G / A / MVP.
  const columnCount = 4 + (detail ? 7 : 0) + [showGoals, showAssists, showMvp].filter(Boolean).length;
  const sortedByOther = sort !== null;
  const rankCell = (r: Row, you: boolean) => (
    <TableCell align="center" sx={{ ...NUM, ...pinRight({ you }) }}>
      <Chip label={r.rp} size="small" variant="outlined"
        sx={{ fontWeight: 700, minWidth: 44, fontVariantNumeric: "tabular-nums", color: TIER_COLORS[r.tier], borderColor: alpha(TIER_COLORS[r.tier], 0.4), bgcolor: alpha(TIER_COLORS[r.tier], 0.08) }} />
    </TableCell>
  );

  return (
    <Box>
      {showTransition && <TierTransitionDialog players={data.players} seasonId={seasonId} youName={data.youName} />}
      <Paper elevation={2} sx={{ borderRadius: 3, overflow: "hidden" }}>
        <Box sx={{ px: 2, pt: 2, pb: 1 }}>
          <Typography variant="h6" fontWeight={700}>{t("seasonRankTitle")}</Typography>
          <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0 }}>
            {t("seasonRankSubtitle", { n: data.gamesCount })}
          </Typography>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap", minHeight: 30 }} aria-live="polite">
            <Typography variant="caption" color="text.secondary">
              {sectioned
                ? sortedByOther ? t("seasonRankSectionedSorted", { column: columnName[sort.key] }) : t("seasonRankSectionedCaption")
                : sortedByOther ? t("seasonRankSortedBy", { column: columnName[sort.key] }) : t("seasonRankOrderCaption")}
            </Typography>
            {sortedByOther && (
              <Button size="small" variant="text" onClick={() => setSort(null)} sx={{ minWidth: 0, py: 0 }}>{t("seasonRankResetSort")}</Button>
            )}
          </Box>
        </Box>
        <TableContainer sx={{ overflowX: "auto" }}>
          <Table size="small" aria-label={t("seasonRankTitle")} sx={{ width: "max-content", minWidth: "100%" }}>
            <TableHead>
              <TableRow sx={{ bgcolor: alpha(theme.palette.primary.main, theme.palette.mode === "dark" ? 0.15 : 0.06) }}>
                {detail && (
                  <TableCell sx={{ width: CHEVRON_W, minWidth: CHEVRON_W, maxWidth: CHEVRON_W, p: 0.5, ...pinLeft(0, { head: true }) }}>
                    <Box component="span" sx={HIDDEN_TEXT}>{t("seasonRankDetails")}</Box>
                  </TableCell>
                )}
                {headerCell("place", "#", { align: "left", sx: { width: PLACE_W, minWidth: PLACE_W, maxWidth: PLACE_W, ...pinLeft(placeLeft, { head: true }) } })}
                {headerCell("name", t("leaderboardPlayer"), { align: "left", sx: { ...pinLeft(nameLeft, { head: true, last: true }) } })}
                {headerCell("played", t("leaderboardPlayed"), { title: t("seasonRankColPlayed") })}
                {detail && headerCell("wins", t("leaderboardWins"), { title: t("seasonRankColWins") })}
                {detail && headerCell("draws", t("leaderboardDraws"), { title: t("seasonRankColDraws") })}
                {detail && headerCell("losses", t("leaderboardLosses"), { title: t("seasonRankColLosses") })}
                {detail && headerCell("goalsFor", t("leaderboardGoalsFor"), { title: teamGoals(t("seasonRankColGoalsFor")) })}
                {detail && headerCell("goalsAgainst", t("leaderboardGoalsAgainst"), { title: teamGoals(t("seasonRankColGoalsAgainst")) })}
                {detail && headerCell("goalDifference", t("leaderboardGoalDifference"), { title: teamGoals(t("seasonRankColGoalDifference")) })}
                {showGoals && headerCell("goals", t("seasonRankShortGoals"))}
                {showAssists && headerCell("assists", t("seasonRankShortAssists"))}
                {showMvp && headerCell("mvp", t("seasonRankShortMvp"))}
                {headerCell("rp", t("seasonRankColRp"), { sx: { minWidth: 64, ...pinRight({ head: true }) } })}
              </TableRow>
            </TableHead>
            <TableBody>
              {displayedRows.map((r, rowIndex) => {
                const open = expanded === r.name;
                const you = r.name === data.youName;
                const panelId = `season-rank-panel-${r.officialIndex}`;
                const nameId = `season-rank-name-${r.officialIndex}`;
                const lines = open ? placeLines(r) : [];
                const num = (value: string | number, extra: object = {}) => <TableCell align="center" sx={{ ...NUM, ...extra }}>{value}</TableCell>;
                return (
                  <Fragment key={r.name}>
                    {sectioned && rowIndex === crewedRows.length && (
                      <TableRow sx={{ bgcolor: alpha(theme.palette.primary.main, theme.palette.mode === "dark" ? 0.15 : 0.06) }}>
                        <TableCell colSpan={columnCount}>
                          <Typography variant="subtitle2" component="h3" sx={{ m: 0 }}>{t("seasonRankUncrewed")}</Typography>
                        </TableCell>
                      </TableRow>
                    )}
                    <TableRow sx={{ bgcolor: you ? alpha(theme.palette.primary.main, 0.08) : undefined, "& > td": open ? { borderBottom: 0 } : undefined }}>
                      {detail && (
                        <TableCell sx={{ width: CHEVRON_W, minWidth: CHEVRON_W, maxWidth: CHEVRON_W, p: 0.5, ...pinLeft(0, { you }) }}>
                          <IconButton
                            size="small"
                            aria-expanded={open}
                            aria-controls={open ? panelId : undefined}
                            aria-label={open ? t("seasonRankHideDetails", { name: r.name }) : t("seasonRankShowDetails", { name: r.name })}
                            onClick={() => setExpanded(open ? null : r.name)}
                          >
                            <KeyboardArrowDownIcon fontSize="small" sx={{ transition: "transform 0.2s", transform: open ? "rotate(180deg)" : "none" }} />
                          </IconButton>
                        </TableCell>
                      )}
                      <TableCell sx={{ width: PLACE_W, minWidth: PLACE_W, maxWidth: PLACE_W, px: 0.75, ...pinLeft(placeLeft, { you }) }}>
                        <Typography variant="body2" color="text.secondary" component="span" sx={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                          {r.shared && (
                            <>
                              <Box component="span" aria-hidden="true">=</Box>
                              <Box component="span" sx={HIDDEN_TEXT}>{t("seasonRankSharedPlace")} </Box>
                            </>
                          )}
                          {r.place}
                        </Typography>
                      </TableCell>
                      <TableCell id={nameId} sx={{ px: 0.75, minWidth: 88, maxWidth: { xs: 108, sm: 220 }, ...pinLeft(nameLeft, { you, last: true }) }}>
                        <Typography variant="body2" fontWeight={500} component="div" noWrap title={r.name}>{r.name}</Typography>
                        <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, mt: 0.25, minWidth: 0 }}>
                          <Chip
                            label={r.tierName}
                            size="small"
                            sx={{ height: 16, fontSize: "0.65rem", fontWeight: 700, color: TIER_COLORS[r.tier], bgcolor: alpha(TIER_COLORS[r.tier], 0.14), border: `1px solid ${alpha(TIER_COLORS[r.tier], 0.45)}`, "& .MuiChip-label": { px: 0.75 } }}
                          />
                          {r.crewName && (
                            <Chip size="small" variant="outlined" label={r.crewName} sx={{ height: 16, fontSize: "0.65rem", minWidth: 0, maxWidth: 60, "& .MuiChip-label": { px: 0.75, overflow: "hidden", textOverflow: "ellipsis" } }} />
                          )}
                        </Box>
                      </TableCell>
                      {num(r.played)}
                      {detail && num(r.wins)}
                      {detail && num(r.draws)}
                      {detail && num(r.losses)}
                      {detail && num(r.goalsFor)}
                      {detail && num(r.goalsAgainst)}
                      {detail && num(signed(r.goalDifference), { color: r.goalDifference > 0 ? "success.main" : r.goalDifference < 0 ? "error.main" : "text.secondary" })}
                      {showGoals && num(r.goals)}
                      {showAssists && num(r.assists)}
                      {showMvp && num(r.mvp)}
                      {rankCell(r, you)}
                    </TableRow>
                    {detail && open && (
                      <TableRow>
                        <TableCell colSpan={columnCount} sx={{ p: 0 }}>
                          <Collapse in timeout="auto">
                            <Box id={panelId} role="region" aria-labelledby={nameId} sx={{ position: "sticky", left: 0, boxSizing: "border-box", width: "min(100%, calc(100vw - 32px))", px: 2, py: 1.5, bgcolor: alpha(theme.palette.text.primary, 0.03) }}>
                              <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0 }}>
                                {r.nextTier ? t("seasonRankToNext", { n: r.toNext, tier: r.nextTier }) : t("seasonRankTopTier")}
                              </Typography>
                              <Typography variant="subtitle2" component="h4" sx={{ mt: 1.5 }}>{t("seasonRankWhyPlace", { place: r.place })}</Typography>
                              <Box component="ul" sx={{ m: 0, pl: 2.5, typography: "body2" }}>
                                {r.played === 0 && <li>{t("seasonRankNoGamesYet")}</li>}
                                {lines.map((line) => <li key={line}>{line}</li>)}
                              </Box>
                              {r.games.length > 0 && (
                                <>
                                  <Typography variant="subtitle2" component="h4" sx={{ mt: 1.5 }}>{t("seasonRankGamesHeading")}</Typography>
                                  <Box component="ul" sx={{ listStyle: "none", m: 0, p: 0 }}>
                                    {[...r.games].reverse().map((g) => (
                                      <Box component="li" key={g.gameId} sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 1, py: 0.5, typography: "body2", fontVariantNumeric: "tabular-nums" }}>
                                        <Link href={`/events/${eventId}/games/${g.gameId}`} underline="hover">{dateLabel(g.dateTime)}</Link>
                                        <Typography variant="caption" color="text.secondary" component="span">{t("seasonRankSide", { n: g.side })}</Typography>
                                        <span>{g.ownScore}–{g.opponentScore}</span>
                                        <Chip size="small" label={g.result} color={g.result === "W" ? "success" : g.result === "L" ? "error" : "default"} variant="outlined" sx={{ height: 20, fontWeight: 700 }} />
                                        {g.goals > 0 && <span>{g.goals} {t("seasonRankShortGoals")}</span>}
                                        {g.assists > 0 && <span>{g.assists} {t("seasonRankShortAssists")}</span>}
                                        {g.mvp && <Chip size="small" label={t("seasonRankShortMvp")} sx={{ height: 20, fontWeight: 700 }} />}
                                      </Box>
                                    ))}
                                  </Box>
                                </>
                              )}
                            </Box>
                          </Collapse>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      </Paper>
    </Box>
  );
}
