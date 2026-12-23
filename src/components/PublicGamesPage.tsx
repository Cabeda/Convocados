import { useState, useMemo, useEffect, useCallback } from "react";
import type * as ReactLeaflet from "react-leaflet";
import type * as Leaflet from "leaflet";
import {
  Container, Paper, Typography, Box, Stack, Chip, Button,
  CircularProgress, ToggleButtonGroup, ToggleButton,
  FormControlLabel, Switch, FormControl, Select, MenuItem, InputLabel,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Alert,
} from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";
import SportsIcon from "@mui/icons-material/Sports";
import GridViewIcon from "@mui/icons-material/GridView";
import TableRowsIcon from "@mui/icons-material/TableRows";
import MapIcon from "@mui/icons-material/Map";
import EventRepeatIcon from "@mui/icons-material/EventRepeat";
import { DiscoverGameCard, discoverGameGrid } from "./DiscoverGameCard";
import { ThemeModeProvider } from "./ThemeModeProvider";
import { ResponsiveLayout } from "./ResponsiveLayout";
import { useT } from "~/lib/useT";
import { detectLocale, type Locale, type TFunction } from "~/lib/i18n";
import { getSportPreset } from "~/lib/sports";
import { normalizeCity } from "~/lib/city";
import { formatDateInTz } from "~/lib/timezones";
import { parseRecurrenceRule, describeRecurrenceRule } from "~/lib/recurrence";
import { apiRequest } from "~/lib/api/client";
import { matchDay } from "~/theme/tokens";

function recurrenceLabel(ruleJson: string | null | undefined, locale: Locale) {
  const rule = parseRecurrenceRule(ruleJson ?? null);
  return rule ? describeRecurrenceRule(rule, locale) : null;
}

interface PublicEvent {
  id: string;
  title: string;
  location: string;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  sport: string;
  dateTime: string;
  timezone?: string;
  maxPlayers: number;
  playerCount: number;
  spotsLeft: number;
  isRecurring: boolean;
  recurrenceRule?: string | null;
  ownerId?: string | null;
}

interface PaginatedPublicEvents {
  data: PublicEvent[];
  nextCursor: string | null;
  hasMore: boolean;
}

type ViewMode = "cards" | "table" | "map";

// ── Card view ─────────────────────────────────────────────────────────────────

function CardView({ events, locale, t }: {
  events: PublicEvent[];
  locale: Locale;
  t: TFunction;
}) {
  return (
    <Box sx={discoverGameGrid}>
      {events.map((event) => (
        <DiscoverGameCard
          key={event.id}
          game={event}
          dateTime={event.dateTime}
          kickoff={formatDateInTz(new Date(event.dateTime), locale, event.timezone || "UTC", {
            weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
            timeZoneName: "short",
          })}
          recurrence={recurrenceLabel(event.recurrenceRule, locale) ?? (event.isRecurring ? t("recurring") : null)}
          city={event.city}
          t={t}
        />
      ))}
    </Box>
  );
}

// ── Table view ────────────────────────────────────────────────────────────────

// The page's maxWidth="md" Container caps the table near 840px. Compact cells,
// wrapping kickoff (with its short timezone token) and responsive column
// visibility keep the Join action on screen at 390px and 1440px with no
// horizontal scrolling. CSS display (not conditional rendering) keeps every
// cell in the DOM for table semantics and existing tests.
const wrapChipSx: SxProps<Theme> = {
  height: "auto",
  whiteSpace: "normal",
  "& .MuiChip-label": { whiteSpace: "normal", overflow: "visible", py: 0.25 },
  "& .MuiChip-icon": { ml: 1 },
};

function TableView({ events, locale, t }: {
  events: PublicEvent[];
  locale: Locale;
  t: TFunction;
}) {
  return (
    <TableContainer component={Paper} variant="outlined" role="region" aria-label={t("viewTable")} tabIndex={0}>
      <Table size="small" sx={{ "& th, & td": { px: 1 } }}>
        <TableHead>
          <TableRow>
            <TableCell sx={{ fontWeight: 700 }}>{t("tableTitle")}</TableCell>
            <TableCell sx={{ fontWeight: 700, display: { xs: "none", sm: "table-cell" } }}>{t("tableSport")}</TableCell>
            <TableCell sx={{ fontWeight: 700, display: { xs: "none", md: "table-cell" } }}>{t("tableLocation")}</TableCell>
            <TableCell sx={{ fontWeight: 700, minWidth: 140 }}>{t("tableDateTime")}</TableCell>
            <TableCell sx={{ fontWeight: 700, display: { xs: "none", sm: "table-cell" } }}>{t("tablePlayers")}</TableCell>
            <TableCell sx={{ fontWeight: 700, display: { xs: "none", sm: "table-cell" } }}>{t("tableStatus")}</TableCell>
            <TableCell sx={{ fontWeight: 700, display: { xs: "none", md: "table-cell" } }}>{t("tableType")}</TableCell>
            <TableCell />
          </TableRow>
        </TableHead>
        <TableBody>
          {events.map((ev) => {
            const date = new Date(ev.dateTime);
            const isFull = ev.spotsLeft === 0;
            const sportPreset = getSportPreset(ev.sport);
            const recurrenceDesc = recurrenceLabel(ev.recurrenceRule, locale);
            return (
              <TableRow key={ev.id} hover>
                <TableCell>
                  <Typography variant="body2" fontWeight={600} sx={{ overflowWrap: "anywhere" }}>
                    {ev.title}
                  </Typography>
                </TableCell>
                <TableCell sx={{ display: { xs: "none", sm: "table-cell" } }}>
                  <Typography variant="body2">
                    {t(sportPreset.labelKey as Parameters<typeof t>[0])}
                  </Typography>
                </TableCell>
                <TableCell sx={{ display: { xs: "none", md: "table-cell" } }}>
                  <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
                    {ev.location || "—"}
                  </Typography>
                </TableCell>
                <TableCell sx={{ minWidth: 140 }}>
                  <Typography variant="body2" color="text.secondary">
                    {formatDateInTz(date, locale, ev.timezone || "UTC", {
                      weekday: "short", month: "short", day: "numeric",
                      hour: "2-digit", minute: "2-digit", timeZoneName: "short",
                    })}
                  </Typography>
                </TableCell>
                <TableCell sx={{ display: { xs: "none", sm: "table-cell" } }}>
                  <Typography variant="body2">
                    {ev.playerCount}/{ev.maxPlayers}
                  </Typography>
                </TableCell>
                <TableCell sx={{ display: { xs: "none", sm: "table-cell" } }}>
                  {isFull ? (
                    <Chip label={t("full")} size="small" color="error" sx={wrapChipSx} />
                  ) : (
                    <Chip label={t("spotsLeft", { n: ev.spotsLeft })} size="small" color="success" sx={wrapChipSx} />
                  )}
                </TableCell>
                <TableCell sx={{ display: { xs: "none", md: "table-cell" } }}>
                  {ev.isRecurring ? (
                    <Chip icon={<EventRepeatIcon />} label={recurrenceDesc ?? t("recurring")} size="small" color="secondary" variant="outlined" sx={wrapChipSx} />
                  ) : (
                    <Typography variant="body2" color="text.secondary">{t("oneOff")}</Typography>
                  )}
                </TableCell>
                <TableCell>
                  <Button size="small" variant="contained" href={`/events/${ev.id}`} sx={{ borderRadius: 2, px: 1.5, minWidth: 0 }}>
                    {t("joinGame")}
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

// ── Map view (bundled Leaflet — no CDN, so it works under the app CSP) ─────────

interface GeoEvent extends PublicEvent {
  lat: number;
  lng: number;
}

interface LeafletBundle {
  MapContainer: typeof ReactLeaflet.MapContainer;
  TileLayer: typeof ReactLeaflet.TileLayer;
  Marker: typeof ReactLeaflet.Marker;
  Popup: typeof ReactLeaflet.Popup;
  divIcon: typeof Leaflet.divIcon;
}

function MapView({ events, t }: {
  events: PublicEvent[];
  t: TFunction;
}) {
  const [bundle, setBundle] = useState<LeafletBundle | null>(null);

  // Lazy-load Leaflet + its CSS through the bundler so scripts/styles are served
  // from 'self'. (The previous srcdoc iframe pulled Leaflet from unpkg, which the
  // app CSP forbids — and a srcdoc document inherits the parent CSP, so the map
  // silently never loaded.)
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      import("react-leaflet"),
      import("leaflet"),
      import("leaflet/dist/leaflet.css"),
    ]).then(([rl, L]) => {
      if (cancelled) return;
      setBundle({
        MapContainer: rl.MapContainer,
        TileLayer: rl.TileLayer,
        Marker: rl.Marker,
        Popup: rl.Popup,
        divIcon: L.divIcon,
      });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Use stored coordinates — no client-side geocoding needed
  const geoEvents: GeoEvent[] = useMemo(() =>
    events
      .filter((ev) => ev.latitude !== null && ev.longitude !== null)
      .map((ev) => ({ ...ev, lat: ev.latitude ?? 0, lng: ev.longitude ?? 0 })),
    [events],
  );

  // Centre on the average of the pins so every game is roughly in frame.
  const center: [number, number] = geoEvents.length > 0
    ? [
        geoEvents.reduce((s, e) => s + e.lat, 0) / geoEvents.length,
        geoEvents.reduce((s, e) => s + e.lng, 0) / geoEvents.length,
      ]
    : [41.15, -8.63];

  // A divIcon pin — no image assets, so nothing can be blocked by img-src.
  const pinIcon = useMemo(() => {
    if (!bundle) return null;
    return bundle.divIcon({
      className: "",
      html: '<div style="width:16px;height:16px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:#1b6b4a;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4)"></div>',
      iconSize: [16, 16],
      iconAnchor: [8, 16],
      popupAnchor: [0, -16],
    });
  }, [bundle]);

  return (
    <Stack spacing={1}>
      <Paper elevation={2} sx={{ borderRadius: 3, overflow: "hidden", height: 450 }}>
        {bundle && pinIcon ? (
          <bundle.MapContainer
            center={center}
            zoom={geoEvents.length > 0 ? 12 : 6}
            style={{ height: "100%", width: "100%" }}
            scrollWheelZoom
          >
            <bundle.TileLayer
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            />
            {geoEvents.map((ev) => {
              const sportPreset = getSportPreset(ev.sport);
              return (
                <bundle.Marker key={ev.id} position={[ev.lat, ev.lng]} icon={pinIcon}>
                  <bundle.Popup>
                    <strong>{ev.title}</strong><br />
                    {t(sportPreset.labelKey as Parameters<typeof t>[0])} — {ev.playerCount}/{ev.maxPlayers}<br />
                    {ev.location ? <>{ev.location}<br /></> : null}
                    <a href={`/events/${ev.id}`}>{t("joinGame")}</a>
                  </bundle.Popup>
                </bundle.Marker>
              );
            })}
          </bundle.MapContainer>
        ) : (
          <Box sx={{ display: "flex", justifyContent: "center", alignItems: "center", height: "100%" }}>
            <CircularProgress />
          </Box>
        )}
      </Paper>
      {geoEvents.length === 0 && (
        <Alert severity="warning" sx={{ borderRadius: 2 }}>
          {t("mapNoLocation")}
        </Alert>
      )}
    </Stack>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export default function PublicGamesPage() {
  const t = useT();
  const locale = detectLocale();

  // Read initial state from URL params
  const getInitialParams = useCallback(() => {
    if (typeof window === "undefined") return { view: "cards" as ViewMode, sport: "", city: "", hasSpots: false };
    const params = new URLSearchParams(window.location.search);
    return {
      view: (params.get("view") as ViewMode) || "cards",
      sport: params.get("sport") || "",
      city: normalizeCity(params.get("city") || ""),
      hasSpots: params.get("hasSpots") === "true",
    };
  }, []);

  const initial = getInitialParams();
  const [viewMode, setViewMode] = useState<ViewMode>(initial.view);
  const [filterSport, setFilterSport] = useState(initial.sport);
  const [filterCity, setFilterCity] = useState(initial.city);
  const [filterHasSpots, setFilterHasSpots] = useState(initial.hasSpots);
  const [filterType, setFilterType] = useState<"" | "recurring" | "oneoff">("");

  // Sync filters to URL
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams();
    if (viewMode !== "cards") params.set("view", viewMode);
    if (filterSport) params.set("sport", filterSport);
    if (filterCity) params.set("city", filterCity);
    if (filterHasSpots) params.set("hasSpots", "true");
    if (filterType) params.set("type", filterType);
    const qs = params.toString();
    const newUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    window.history.replaceState(null, "", newUrl);
  }, [viewMode, filterSport, filterCity, filterHasSpots, filterType]);

  const [events, setEvents] = useState<PublicEvent[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const fetchPage = useCallback(async (cursor?: string | null) => {
    return (await apiRequest("GET /api/events/public", {
      query: { cursor: cursor ?? undefined },
    })) as PaginatedPublicEvents;
  }, []);

  useEffect(() => {
    fetchPage().then((page) => {
      setEvents(page.data);
      setNextCursor(page.nextCursor);
      setHasMore(page.hasMore);
      setIsLoading(false);
    });
  }, [fetchPage]);

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    const page = await fetchPage(nextCursor);
    setEvents((prev) => [...prev, ...page.data]);
    setNextCursor(page.nextCursor);
    setHasMore(page.hasMore);
    setLoadingMore(false);
  };

  // Unique sports from data for the filter dropdown
  const availableSports = useMemo(() => {
    if (events.length === 0) return [];
    const ids = [...new Set(events.map((e) => e.sport))];
    return ids.map((id) => getSportPreset(id));
  }, [events]);

  // Cities the loaded events can be narrowed to; an event without one has no
  // entry here and is only reachable through the unfiltered listing (#1445).
  const availableCities = useMemo(() => {
    const cities = events.map((e) => e.city).filter((c): c is string => Boolean(c));
    return [...new Set(cities)].sort((a, b) => a.localeCompare(b));
  }, [events]);

  // Apply filters
  const filtered = useMemo(() => {
    return events.filter((ev) => {
      if (filterSport && ev.sport !== filterSport) return false;
      if (filterCity && normalizeCity(ev.city ?? "") !== filterCity) return false;
      if (filterHasSpots && ev.spotsLeft === 0) return false;
      if (filterType === "recurring" && !ev.isRecurring) return false;
      if (filterType === "oneoff" && ev.isRecurring) return false;
      return true;
    });
  }, [events, filterSport, filterCity, filterHasSpots, filterType]);

  return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Container maxWidth="md" sx={{ py: 6 }}>
          <Stack spacing={3}>
            <Box textAlign="center">
              <SportsIcon sx={{ fontSize: 56, color: "primary.main", mb: 1 }} />
              <Typography component="h1" variant="h4" fontWeight={700}>{t("publicGames")}</Typography>
              <Typography variant="body1" color="text.secondary" mt={1}>
                {t("publicGamesSubtitle")}
              </Typography>
            </Box>

            {/* Filter bar + view toggle */}
            <Paper elevation={1} sx={{ borderRadius: 3, p: 2 }}>
              <Stack
                direction={{ xs: "column", md: "row" }}
                spacing={2}
                alignItems={{ md: "center" }}
                justifyContent="space-between"
              >
                <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 2, minWidth: 0, flex: 1 }}>
                  <FormControl size="small" sx={{ flex: "1 1 9rem", minWidth: 0 }}>
                    <InputLabel>{t("filterSport")}</InputLabel>
                    <Select
                      value={filterSport}
                      label={t("filterSport")}
                      onChange={(e) => setFilterSport(e.target.value)}
                    >
                      <MenuItem value="">{t("allSports")}</MenuItem>
                      {availableSports.map((s) => (
                        <MenuItem key={s.id} value={s.id}>{t(s.labelKey as Parameters<typeof t>[0])}</MenuItem>
                      ))}
                    </Select>
                  </FormControl>
                  <FormControl size="small" sx={{ flex: "1 1 9rem", minWidth: 0 }}>
                    <InputLabel>{t("filterCity")}</InputLabel>
                    <Select
                      value={filterCity}
                      label={t("filterCity")}
                      onChange={(e) => setFilterCity(e.target.value)}
                    >
                      <MenuItem value="">{t("allCities")}</MenuItem>
                      {availableCities.map((city) => (
                        <MenuItem key={city} value={city}>{city}</MenuItem>
                      ))}
                    </Select>
                  </FormControl>
                  <FormControl size="small" sx={{ flex: "1 1 8rem", minWidth: 0 }}>
                    <InputLabel>{t("filterType")}</InputLabel>
                    <Select
                      value={filterType}
                      label={t("filterType")}
                      onChange={(e) => setFilterType(e.target.value as "" | "recurring" | "oneoff")}
                    >
                      <MenuItem value="">{t("allTypes")}</MenuItem>
                      <MenuItem value="recurring">{t("recurring")}</MenuItem>
                      <MenuItem value="oneoff">{t("oneOff")}</MenuItem>
                    </Select>
                  </FormControl>
                  <FormControlLabel
                    control={
                      <Switch
                        size="small"
                        checked={filterHasSpots}
                        onChange={(e) => setFilterHasSpots(e.target.checked)}
                      />
                    }
                    label={<Typography variant="body2">{t("filterHasSpots")}</Typography>}
                    sx={{ m: 0 }}
                  />
                </Box>
                <ToggleButtonGroup
                  value={viewMode}
                  exclusive
                  sx={{ flexShrink: 0, alignSelf: "flex-start", "& button": { minWidth: matchDay.touchTarget, minHeight: matchDay.touchTarget } }}
                  onChange={(_, v) => v && setViewMode(v)}
                  size="small"
                >
                  <ToggleButton value="cards" aria-label={t("viewCards")}>
                    <GridViewIcon fontSize="small" />
                  </ToggleButton>
                  <ToggleButton value="table" aria-label={t("viewTable")}>
                    <TableRowsIcon fontSize="small" />
                  </ToggleButton>
                  <ToggleButton value="map" aria-label={t("viewMap")}>
                    <MapIcon fontSize="small" />
                  </ToggleButton>
                </ToggleButtonGroup>
              </Stack>
            </Paper>

            {isLoading && (
              <Box sx={{ display: "flex", justifyContent: "center", py: 8 }}>
                <CircularProgress />
              </Box>
            )}

            {!isLoading && events.length === 0 && (
              <Paper elevation={2} sx={{ borderRadius: 3, p: 4, textAlign: "center" }}>
                <Typography variant="h6" color="text.secondary" gutterBottom>
                  {t("noPublicGames")}
                </Typography>
                <Typography variant="body2" color="text.secondary" mb={2}>
                  {t("noPublicGamesDesc")}
                </Typography>
                <Button variant="contained" href="/">{t("createGameBtn")}</Button>
              </Paper>
            )}

            {!isLoading && events.length > 0 && filtered.length === 0 && (
              <Paper elevation={2} sx={{ borderRadius: 3, p: 4, textAlign: "center" }}>
                <Typography variant="body1" color="text.secondary">
                  {filterCity ? t("noMatchingGamesInCity", { city: filterCity }) : t("noMatchingGames")}
                </Typography>
              </Paper>
            )}

            {!isLoading && filtered.length > 0 && viewMode === "cards" && (
              <CardView events={filtered} locale={locale} t={t} />
            )}

            {!isLoading && filtered.length > 0 && viewMode === "table" && (
              <TableView events={filtered} locale={locale} t={t} />
            )}

            {!isLoading && filtered.length > 0 && viewMode === "map" && (
              <MapView events={filtered} t={t} />
            )}

            {!isLoading && hasMore && (
              <Box sx={{ display: "flex", justifyContent: "center", pt: 2 }}>
                <Button
                  variant="outlined"
                  onClick={loadMore}
                  disabled={loadingMore}
                >
                  {loadingMore ? t("loading") : t("loadMore")}
                </Button>
              </Box>
            )}
          </Stack>
        </Container>
      </ResponsiveLayout>
    </ThemeModeProvider>
  );
}
