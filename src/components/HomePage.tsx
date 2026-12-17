/* eslint-disable react-hooks/set-state-in-effect -- Sync-from-server pattern: server data initializes local state, async fetch responses set state. Common in this codebase. */
/* eslint-disable @eslint-react/purity -- Date-based display logic. */
import React, { useState, useCallback, useEffect, useRef } from "react";
import {
  Container, Typography, Stack, Box, Button,
  CircularProgress, LinearProgress, Alert, Divider, Accordion, AccordionSummary, AccordionDetails,
  IconButton, Tooltip, Paper, Chip, Dialog, DialogTitle, DialogContent,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import UnfollowIcon from "@mui/icons-material/VisibilityOff";
import PersonAddIcon from "@mui/icons-material/PersonAdd";
import AddCircleOutlineIcon from "@mui/icons-material/AddCircleOutlined";
import LocationOnIcon from "@mui/icons-material/LocationOn";
import AccessTimeIcon from "@mui/icons-material/AccessTime";
import PeopleIcon from "@mui/icons-material/People";
import PublicIcon from "@mui/icons-material/Public";
import GroupAddIcon from "@mui/icons-material/GroupAdd";
import ScoreboardIcon from "@mui/icons-material/Scoreboard";
import PaymentsIcon from "@mui/icons-material/Payments";
import HowToVoteIcon from "@mui/icons-material/HowToVote";
import { ThemeModeProvider } from "./ThemeModeProvider";
import { ResponsiveLayout } from "./ResponsiveLayout";
import { PushPromptBanner } from "./PushPromptBanner";
import { AddGamesPrompt } from "./AddGamesPrompt";
import CreateEventForm, { type CreateEventPrefill } from "./CreateEventForm";
import { InvitationsSection, type HomeInvitation, type HomeRosterAdd } from "./InvitationsSection";
import { useT } from "~/lib/useT";
import { useFeatureFlags } from "~/lib/useFeatureFlags";
import { useSession } from "~/lib/auth.client";
import { apiRequest } from "~/lib/api/client";
import { useCountdown } from "./event/useCountdown";
import { getSportPreset } from "~/lib/sports";
import { formatDateInTz } from "~/lib/timezones";
import { parseRecurrenceRule, describeRecurrenceRule, nextOccurrence } from "~/lib/recurrence";
import { formatMoney, toCents } from "~/lib/money";
import { detectLocale, type Locale, type TFunction } from "~/lib/i18n";
import { GameCard, type GameSummary } from "./GameCard";
import { display } from "./event/story/typeScale";
import { matchDay } from "~/theme/tokens";
import { DiscoverGameCard, discoverGameGrid } from "./DiscoverGameCard";
import PlayerWeekJourney from "./PlayerWeekJourney";

const POLL_INTERVAL = 30_000;
const HIGH_INTENT_HOURS = 48;

/** GET /api/me/home — the signed-in Home feed (ADR 0041). */
interface UpNextGame {
  id: string;
  title: string;
  location: string;
  dateTime: string;
  timezone: string;
  sport: string;
  maxPlayers: number;
  playerCount: number;
  isRecurring: boolean;
  recurrenceRule?: string | null;
  status: string;
  relation?: "organizer" | "admin" | "player";
  playerState?: "in" | "out" | "pending";
}

interface DiscoverGame {
  id: string;
  url: string;
  title: string;
  location: string;
  sport: string;
  dateTime: string;
  timezone?: string;
  maxPlayers: number;
  playerCount: number;
  spotsLeft: number;
  isRecurring: boolean;
  recurrenceRule?: string | null;
  source?: string;
  ownerId?: string | null;
}

/** A "Needs you" item from GET /api/me/home (homeActions.server.ts). */
interface HomeAction {
  type: "fill_spots" | "settle_score" | "pay_share" | "vote_mvp";
  eventId: string;
  eventTitle: string;
  dateTime: string;
  timezone: string;
  deadline: string;
  spotsLeft?: number;
  amount?: number;
  currency?: string;
}

/** The viewer's live Season standing for the next game's Event (Issue #2382). */
interface HomeStake {
  eventId: string;
  eventTitle: string;
  rp: number;
  tierName: string | null;
  nextTierName: string | null;
  toNextRp: number | null;
  pct: number;
  crewPlace: number | null;
}

interface HomeData {
  upNext: UpNextGame[];
  discover: DiscoverGame[];
  actions?: HomeAction[];
  /** Growth prompt: the viewer plays in events they don't own (#1166). */
  suggestAddGames?: boolean;
  /** Pending invitations addressed to the viewer, and direct-add acknowledgements. */
  invitations?: HomeInvitation[];
  rosterAdds?: HomeRosterAdd[];
  /** Optional Season stake — null when there is no active Season standing to show. */
  stake?: HomeStake | null;
}

interface DashboardData {
  owned: GameSummary[];
  admin: GameSummary[];
  followed: GameSummary[];
  archivedOwned: GameSummary[];
  archivedAdmin: GameSummary[];
  ownedNextCursor: string | null;
  ownedHasMore: boolean;
  followedNextCursor: string | null;
  followedHasMore: boolean;
}

/** ADR 0025 co-play suggestion (subset of the /suggestions endpoint shape). */
interface DashboardSuggestion {
  userId: string;
  name: string;
  image?: string | null;
  gamesPlayed?: number;
  coPlayCount?: number;
  score?: number;
  invitedPending?: boolean;
}

interface ManagedGameSuggestions {
  game: GameSummary;
  suggestions: DashboardSuggestion[];
}

/** ADR 0025: panel surfaces at most the 3 nearest upcoming managed games. */
const MANAGED_SUGGESTIONS_GAMES = 3;

function formatKickoff(date: Date, locale: Locale, timezone: string) {
  return formatDateInTz(date, locale, timezone || "UTC", {
    weekday: "short", month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

/** Home links to Match Detail, where RSVP and its permission checks live. */
export function FeaturedGameCard({ game, locale, t }: { game: UpNextGame; locale: Locale; t: TFunction }) {
  const date = new Date(game.dateTime);
  const isLive = game.status === "in_progress";
  const rule = parseRecurrenceRule(game.recurrenceRule ?? null);
  // A live game's featured date is its own kickoff, never next occurrence:
  // the card labels it "Live now" above the date, so advancing would show
  // next week's date as the largest element (the secondary cards keep the
  // advance because they label it "Next game:").
  const displayDate = rule && !isLive && date < new Date() ? nextOccurrence(date, rule, new Date(), game.timezone || "UTC") : date;
  const timezone = game.timezone || "UTC";
  const spots = Math.max(0, game.maxPlayers - game.playerCount);
  return (
    <Paper elevation={0} sx={(theme) => ({
      borderRadius: `${matchDay.radius}px`, p: `${matchDay.inset}px`,
      bgcolor: matchDay.colors[theme.palette.mode].container,
      color: matchDay.colors[theme.palette.mode].onContainer,
    })}>
      <Stack spacing={1.5}>
        <Typography variant="h5" component="h3" sx={{ overflowWrap: "anywhere" }}>{game.title}</Typography>
        {Number.isFinite(displayDate.getTime()) && (
          <Box component="time" dateTime={displayDate.toISOString()}>
            <Typography component="span" variant="body2" sx={{ display: "block" }}>
              {formatDateInTz(displayDate, locale, timezone, { weekday: "long", month: "long", day: "numeric" })}
            </Typography>
            <Typography component="span" sx={{ ...display.xl, display: "block" }}>
              {formatDateInTz(displayDate, locale, timezone, { hour: "2-digit", minute: "2-digit" })}
            </Typography>
          </Box>
        )}
        {game.location && <Typography variant="body2">{game.location}</Typography>}
        <Typography variant="body2" fontWeight={700}>
          {isLive ? t("liveNow") : spots === 0 ? t("full")
            : spots === 1 ? t("ngSpotLeftOne") : t("ngSpotsLeft", { n: spots })}
        </Typography>
        <Button variant="contained" href={`/events/${game.id}`} sx={{ alignSelf: { sm: "flex-start" }, minHeight: 48 }}>
          {t("openGame")}
        </Button>
      </Stack>
    </Paper>
  );
}

/** Issue #2382: the viewer's Season stake, shown above Up next so opening the
 *  app already feels like a competition. Hidden entirely when there is none. */
export function StakeCard({ stake, t }: { stake: HomeStake; t: TFunction }) {
  return (
    <Paper
      component="a"
      href={`/events/${stake.eventId}`}
      data-testid="home-stake-card"
      elevation={0}
      sx={(theme) => ({
        borderRadius: `${matchDay.radius}px`, p: `${matchDay.inset}px`,
        bgcolor: matchDay.colors[theme.palette.mode].container,
        color: matchDay.colors[theme.palette.mode].onContainer,
        textDecoration: "none",
      })}
    >
      <Stack spacing={1}>
        <Typography variant="subtitle2" fontWeight={700}>
          {t("homeStakeTitle")}
        </Typography>
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap", alignItems: "center" }}>
          <Typography variant="h6" fontWeight={800} component="span" data-testid="home-stake-rp">
            {t("homeStakeRp", { rp: stake.rp })}
          </Typography>
          {stake.tierName && (
            <Chip size="small" label={t("homeStakeTier", { tier: stake.tierName })} data-testid="home-stake-tier" />
          )}
          {stake.crewPlace !== null && (
            <Chip size="small" variant="outlined" label={t("homeStakeCrew", { place: stake.crewPlace })} data-testid="home-stake-crew" />
          )}
        </Stack>
        <Box
          role="progressbar"
          aria-label={t("homeStakeTitle")}
          aria-valuenow={stake.pct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <LinearProgress variant="determinate" value={stake.pct} sx={{ height: 8, borderRadius: 4 }} />
        </Box>
        {stake.toNextRp !== null && stake.nextTierName && (
          <Typography variant="body2" fontWeight={700} data-testid="home-stake-to-next">
            {t("homeStakeToNext", { n: stake.toNextRp, tier: stake.nextTierName })}
          </Typography>
        )}
      </Stack>
    </Paper>
  );
}

/** A secondary upcoming game with its live status or countdown. */
function UpNextCard({ game, locale, t }: { game: UpNextGame; locale: Locale; t: TFunction }) {
  const date = new Date(game.dateTime);
  const isLive = game.status === "in_progress";
  const countdown = useCountdown(date, t("gameTime"));
  const sportPreset = getSportPreset(game.sport);
  const rule = parseRecurrenceRule(game.recurrenceRule ?? null);
  const displayDate = rule && date < new Date() ? nextOccurrence(date, rule, new Date(), game.timezone || "UTC") : date;
  const recurrenceDesc = rule ? describeRecurrenceRule(rule, locale) : null;
  return (
    <Paper
      variant="outlined"
      sx={{ borderRadius: 3, p: 2 }}
    >
      <Stack spacing={1}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
          <Typography variant="h6" fontWeight={700} noWrap sx={{ flex: 1 }}>
            <a href={`/events/${game.id}`} style={{ textDecoration: "none", color: "inherit" }}>
              {game.title}
            </a>
          </Typography>
          {isLive ? (
            <Chip label={t("liveNow")} color="error" size="small" />
          ) : (
            <Chip label={countdown} color="primary" size="small" variant="outlined" />
          )}
        </Box>
        <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: "wrap" }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
            <AccessTimeIcon fontSize="small" color="action" />
            <Typography variant="body2" color="text.secondary">
              {rule && date < new Date()
                ? `${t("nextGame")}: ${formatKickoff(displayDate, locale, game.timezone)}`
                : formatKickoff(displayDate, locale, game.timezone)}
              {recurrenceDesc && ` · ${recurrenceDesc}`}
            </Typography>
          </Box>
          {game.location && (
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
              <LocationOnIcon fontSize="small" color="action" />
              <Typography variant="body2" color="text.secondary" noWrap>
                {game.location}
              </Typography>
            </Box>
          )}
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
            <PeopleIcon fontSize="small" color="action" />
            <Typography variant="body2" color="text.secondary">
              {game.playerCount}/{game.maxPlayers}
            </Typography>
          </Box>
          <Chip label={t(sportPreset.labelKey as Parameters<typeof t>[0])} size="small" variant="outlined" color="primary" />
        </Stack>
      </Stack>
    </Paper>
  );
}

/** A single "Needs you" card — one actionable item, deep-linking to the event. */
function ActionCard({ action, locale, t }: { action: HomeAction; locale: Locale; t: TFunction }) {
  const meta: Record<HomeAction["type"], { icon: React.ReactElement; label: string; color: string; href: string }> = {
    fill_spots: { icon: <GroupAddIcon fontSize="small" />, label: t("actionFillSpots", { n: action.spotsLeft ?? 0 }), color: "primary", href: `/events/${action.eventId}` },
    settle_score: { icon: <ScoreboardIcon fontSize="small" />, label: t("actionSettleScore"), color: "warning", href: `/events/${action.eventId}` },
    pay_share: { icon: <PaymentsIcon fontSize="small" />, label: t("actionPayShare", { amount: formatMoney(toCents(action.amount ?? 0), action.currency) }), color: "error", href: `/events/${action.eventId}/payments` },
    vote_mvp: { icon: <HowToVoteIcon fontSize="small" />, label: t("actionVoteMvp"), color: "success", href: `/events/${action.eventId}` },
  };
  const presentation = meta[action.type];
  return (
    <Paper
      elevation={2}
      component="a"
      href={presentation.href}
      sx={{
        display: "flex", alignItems: "center", gap: 1.5, p: 2, borderRadius: 3,
        textDecoration: "none", color: "inherit",
        borderLeft: 4, borderColor: `${presentation.color}.main`,
        transition: "transform 0.15s, box-shadow 0.15s",
        "&:hover": { transform: "translateY(-2px)", boxShadow: 6 },
      }}
    >
      <Box sx={{ color: `${presentation.color}.main`, display: "flex" }}>{presentation.icon}</Box>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="subtitle2" fontWeight={700} noWrap>{action.eventTitle}</Typography>
        <Typography variant="body2" color="text.secondary">{presentation.label}</Typography>
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>
        {formatKickoff(new Date(action.dateTime), locale, action.timezone)}
      </Typography>
    </Paper>
  );
}

function DiscoverCard({ game, locale, t }: { game: DiscoverGame; locale: Locale; t: TFunction }) {
  const date = new Date(game.dateTime);
  const rule = parseRecurrenceRule(game.recurrenceRule ?? null);
  const timezone = game.timezone ?? "UTC";
  const advances = !!rule && date < new Date();
  const displayDate = advances ? nextOccurrence(date, rule, new Date(), timezone) : date;
  const kickoff = formatKickoff(displayDate, locale, timezone);
  return (
    <DiscoverGameCard game={game} dateTime={displayDate.toISOString()}
      kickoff={advances ? `${t("nextGame")}: ${kickoff}` : kickoff}
      recurrence={rule ? describeRecurrenceRule(rule, locale) : game.isRecurring ? t("recurring") : null}
      t={t}
    />
  );
}

export default function HomePage() {
  const t = useT();
  const locale = detectLocale();
  const { data: session, isPending: sessionLoading } = useSession();

  const [home, setHome] = useState<HomeData | null>(null);
  const [homeLoading, setHomeLoading] = useState(true);
  const [games, setGames] = useState<DashboardData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadingOwned, setLoadingOwned] = useState(false);
  const [loadingFollowed, setLoadingFollowed] = useState(false);
  const [managedSuggestions, setManagedSuggestions] = useState<ManagedGameSuggestions[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [createPrefill, setCreatePrefill] = useState<CreateEventPrefill | undefined>(undefined);
  const flags = useFeatureFlags();
  const openCreate = (prefill?: CreateEventPrefill) => {
    setCreatePrefill(prefill);
    setCreateOpen(true);
  };
  const closeCreate = () => {
    setCreateOpen(false);
    setCreatePrefill(undefined);
  };

  const fetchHome = useCallback(async () => {
    return (await apiRequest("GET /api/me/home")) as HomeData;
  }, []);

  const fetchGames = useCallback(async (oc?: string | null, fc?: string | null) => {
    return (await apiRequest("GET /api/me/games", {
      query: { ownedCursor: oc ?? undefined, followedCursor: fc ?? undefined },
    })) as DashboardData;
  }, []);

  /** ADR 0025: fetch co-play invite suggestions for the 3 nearest upcoming
   *  managed (owned/admin) games. Returns games that actually have candidates. */
  const fetchManagedSuggestions = useCallback(async (ownedGames: GameSummary[], adminGames: GameSummary[]) => {
    const nowMs = Date.now();
    const managed = [...ownedGames, ...adminGames]
      .filter((g) => new Date(g.dateTime).getTime() > nowMs)
      .sort((a, b) => new Date(a.dateTime).getTime() - new Date(b.dateTime).getTime())
      .slice(0, MANAGED_SUGGESTIONS_GAMES);
    if (managed.length === 0) return [];
    const results = await Promise.all(managed.map(async (game) => {
      try {
        const json = (await apiRequest("GET /api/events/{id}/suggestions", {
          params: { id: game.id },
        })) as { suggestions?: DashboardSuggestion[] };
        const suggestions = Array.isArray(json?.suggestions) ? json.suggestions : [];
        return { game, suggestions };
      } catch {
        return { game, suggestions: [] as DashboardSuggestion[] };
      }
    }));
    return results.filter((r) => r.suggestions.length > 0);
  }, []);

  const loadData = useCallback(async () => {
    const [homeData, gamesData] = await Promise.all([fetchHome(), fetchGames()]);
    setHome(homeData);
    setGames(gamesData);
    setNow(Date.now());
    setManagedSuggestions(await fetchManagedSuggestions(gamesData.owned, gamesData.admin ?? []));
  }, [fetchHome, fetchGames, fetchManagedSuggestions]);

  useEffect(() => {
    if (!session?.user) return;
    loadData()
      .catch(() => {})
      .finally(() => {
        setHomeLoading(false);
        setIsLoading(false);
      });
  }, [session?.user, loadData]);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => {
    if (!session?.user) return;

    const poll = () => {
      if (document.visibilityState === "hidden") return;
      setNow(Date.now());
      fetchHome().then(setHome).catch(() => {});
      fetchGames().then((data) => {
        setGames(data);
        fetchManagedSuggestions(data.owned, data.admin ?? []).then(setManagedSuggestions).catch(() => {});
      }).catch(() => {});
    };

    pollRef.current = setInterval(poll, POLL_INTERVAL);

    const onVisibility = () => {
      if (document.visibilityState === "visible") poll();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [session?.user, fetchHome, fetchGames, fetchManagedSuggestions]);

  const handleUnfollow = async (eventId: string) => {
    await apiRequest("POST /api/me/follows", { body: { eventId } }).catch(() => undefined);
    setGames((prev) => (prev ? { ...prev, followed: prev.followed.filter((g) => g.id !== eventId) } : prev));
  };

  /** ADR 0025: one-tap invite from the suggestions panel. */
  const handleSuggestionInvite = async (eventId: string, userId: string) => {
    try {
      await apiRequest("POST /api/events/{id}/invites", { params: { id: eventId }, body: { userId } });
      setManagedSuggestions((prev) => prev.map((m) => ({
        ...m,
        suggestions: m.suggestions.filter((s) => s.userId !== userId),
      })));
    } catch { /* network blip — panel stays as-is */ }
  };

  const loadMoreOwned = async () => {
    if (!games?.ownedNextCursor || loadingOwned) return;
    setLoadingOwned(true);
    const data = await fetchGames(games.ownedNextCursor, null);
    setGames((prev) => (prev ? {
      ...prev,
      owned: [...prev.owned, ...data.owned],
      archivedOwned: [...prev.archivedOwned, ...(data.archivedOwned ?? [])],
      ownedNextCursor: data.ownedNextCursor,
      ownedHasMore: data.ownedHasMore,
    } : prev));
    setLoadingOwned(false);
  };

  const loadMoreFollowed = async () => {
    if (!games?.followedNextCursor || loadingFollowed) return;
    setLoadingFollowed(true);
    const data = await fetchGames(null, games.followedNextCursor);
    setGames((prev) => (prev ? {
      ...prev,
      followed: [...prev.followed, ...data.followed],
      followedNextCursor: data.followedNextCursor,
      followedHasMore: data.followedHasMore,
    } : prev));
    setLoadingFollowed(false);
  };

  // #136: high-intent = any non-archived game the user is involved in starts
  // within HIGH_INTENT_HOURS.
  const involved = games ? [...games.owned, ...games.admin, ...games.followed] : [];
  const highIntent = involved.some((g) => {
    const hoursUntil = (new Date(g.dateTime).getTime() - now) / (60 * 60 * 1000);
    return hoursUntil > 0 && hoursUntil <= HIGH_INTENT_HOURS;
  });

  if (sessionLoading) {
    return (
      <ThemeModeProvider>
        <ResponsiveLayout>
          <Box sx={{ display: "flex", justifyContent: "center", py: 8 }}>
            <CircularProgress />
          </Box>
        </ResponsiveLayout>
      </ThemeModeProvider>
    );
  }

  if (!session?.user) {
    return (
      <ThemeModeProvider>
        <ResponsiveLayout>
          <Container maxWidth="sm" sx={{ py: 8, textAlign: "center" }}>
            <Typography variant="h5" fontWeight={700} gutterBottom>
              {t("home")}
            </Typography>
            <Typography color="text.secondary" gutterBottom>
              {t("signIn")}
            </Typography>
            <Button variant="contained" href="/auth/signin" sx={{ mt: 2 }}>
              {t("signIn")}
            </Button>
          </Container>
        </ResponsiveLayout>
      </ThemeModeProvider>
    );
  }

  const upNext = home?.upNext ?? [];
  const discover = home?.discover ?? [];
  const actions = home?.actions ?? [];
  const invitations = home?.invitations ?? [];
  const rosterAdds = home?.rosterAdds ?? [];
  const stake = home?.stake ?? null;
  const allArchived = [...(games?.archivedOwned ?? []), ...(games?.archivedAdmin ?? [])];
  const hasActive = !!games && (games.owned.length > 0 || games.admin.length > 0 || games.followed.length > 0);
  const groupItems = (() => {
    type Relation = "player" | "organizer" | "admin";
    const ownedIds = new Set((games?.owned ?? []).map((game) => game.id));
    const adminIds = new Set((games?.admin ?? []).map((game) => game.id));
    const byId = new Map<string, {
      id: string; title: string; location: string; dateTime: string; timezone?: string;
      sport: string; maxPlayers: number; playerCount: number; relation: Relation; status?: string;
      playerState?: "in" | "out" | "pending";
    }>();
    const add = (game: GameSummary | UpNextGame, relation: Relation) => {
      if (byId.has(game.id)) return;
      byId.set(game.id, {
        id: game.id,
        title: game.title,
        location: game.location,
        dateTime: game.dateTime,
        timezone: game.timezone,
        sport: game.sport,
        maxPlayers: game.maxPlayers,
        playerCount: game.playerCount,
        relation,
        status: "status" in game ? game.status : undefined,
        playerState: "playerState" in game ? game.playerState : undefined,
      });
    };
    for (const game of upNext) {
      if (game.status === "cancelled") continue;
      if (new Date(game.dateTime).getTime() < now && game.status !== "in_progress") continue;
      add(game, game.relation ?? (ownedIds.has(game.id) ? "organizer" : adminIds.has(game.id) ? "admin" : "player"));
    }
    const addUpcoming = (items: GameSummary[], relation: Relation) => {
      for (const game of items) {
        if (new Date(game.dateTime).getTime() < now) continue;
        if (game.currentGameStatus === "cancelled") continue;
        add(game, relation);
      }
    };
    addUpcoming(games?.owned ?? [], "organizer");
    addUpcoming(games?.admin ?? [], "admin");
    return [...byId.values()].sort((a, b) => new Date(a.dateTime).getTime() - new Date(b.dateTime).getTime());
  })();
  const anotherGroupPrefill: CreateEventPrefill | undefined = groupItems[0]
    ? { sport: groupItems[0].sport, maxPlayers: groupItems[0].maxPlayers, location: groupItems[0].location }
    : undefined;
  const playerHomeEnabled = flags.playerHome || flags.multiGroupJourney;
  const nothingToShow = !homeLoading && !playerHomeEnabled && upNext.length === 0 && discover.length === 0
    && actions.length === 0 && invitations.length === 0 && rosterAdds.length === 0 && !stake;

  return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Container maxWidth="md" sx={{ py: 4 }}>
          <Stack spacing={4}>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 2 }}>
              <Typography variant="h4" fontWeight={700}>{t("home")}</Typography>
              <Button
                variant="contained"
                startIcon={<AddCircleOutlineIcon />}
                onClick={() => openCreate()}
                sx={{ borderRadius: 2, flexShrink: 0 }}
              >
                {t("createGame")}
              </Button>
            </Box>

            <PushPromptBanner
              followCount={hasActive ? 1 : 0}
              highIntent={hasActive && highIntent}
            />

            {!playerHomeEnabled && home?.suggestAddGames && <AddGamesPrompt onAdd={() => openCreate()} />}

            {/* Invitations inbox — the most time-sensitive thing on Home. */}
            <InvitationsSection invitations={invitations} rosterAdds={rosterAdds} locale={locale} />

            {flags.multiGroupJourney && home && games && (
              <PlayerWeekJourney
                groups={groupItems}
                locale={locale}
                t={t}
                onStartAnother={() => openCreate(anotherGroupPrefill)}
                autoStartAnother={typeof window !== "undefined" && new URLSearchParams(window.location.search).has("startAnotherGroup")}
              />
            )}

            {!flags.multiGroupJourney && flags.playerHome && home && games && (
              <Box data-testid="groups-shelf">
                <Typography variant="h6" fontWeight={600} gutterBottom>{t("yourGroups")}</Typography>
                <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "repeat(2, minmax(0, 1fr))" }, gap: 1.5 }}>
                  {groupItems.map((game) => (
                    <Paper key={game.id} data-testid={`group-card-${game.id}`} variant="outlined" sx={{ p: 2, borderRadius: 2, display: "flex", flexDirection: "column", gap: 1 }}>
                      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 1 }}>
                        <Typography variant="subtitle2" fontWeight={700} sx={{ overflowWrap: "anywhere" }}>{game.title}</Typography>
                        <Chip
                          label={game.relation === "organizer"
                            ? t("ownedGames")
                            : game.relation === "admin"
                              ? t("adminGames")
                              : game.playerState === "out"
                                ? t("ngYoureOut")
                                : game.playerState === "pending"
                                  ? t("groupInvitePending")
                                  : t("groupYoureIn")}
                          size="small"
                          color="primary"
                          variant="outlined"
                        />
                      </Box>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                        <Typography variant="body2" color="text.secondary">
                          {formatKickoff(new Date(game.dateTime), locale, game.timezone ?? "UTC")}
                        </Typography>
                        {game.status === "in_progress" && <Chip label={t("liveNow")} size="small" color="error" />}
                      </Box>
                      <Typography variant="body2" color="text.secondary">{game.location || t("noLocationSet")}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {t(getSportPreset(game.sport).labelKey as Parameters<typeof t>[0])} · {game.playerCount}/{game.maxPlayers}
                      </Typography>
                      <Button size="small" variant="outlined" href={`/events/${game.id}`} sx={{ alignSelf: "flex-start", minHeight: 48 }}>
                        {t("openGame")}
                      </Button>
                    </Paper>
                  ))}
                  <Paper variant="outlined" sx={{ p: 2, borderRadius: 2, borderStyle: "dashed", display: "flex", flexDirection: "column", gap: 1 }}>
                    <Typography variant="subtitle2" fontWeight={700}>{t("anotherGroup")}</Typography>
                    <Typography variant="body2" color="text.secondary">{t("anotherGroupBody")}</Typography>
                    <Button
                      size="small"
                      variant="contained"
                      startIcon={<AddCircleOutlineIcon />}
                      onClick={() => openCreate(anotherGroupPrefill)}
                      sx={{ alignSelf: "flex-start", minHeight: 48 }}
                    >
                      {t("startTheirSheet")}
                    </Button>
                  </Paper>
                </Box>
              </Box>
            )}

            {(homeLoading || isLoading) && !home ? (
              <Box sx={{ display: "flex", justifyContent: "center", py: 4 }}>
                <CircularProgress />
              </Box>
            ) : nothingToShow ? (
              <Paper elevation={2} sx={{ borderRadius: 3, p: 4, textAlign: "center" }}>
                <Typography variant="h6" color="text.secondary" gutterBottom>
                  {t("noUpcomingGames")}
                </Typography>
                <Typography variant="body2" color="text.secondary" mb={2}>
                  {t("noDiscoverGames")}
                </Typography>
                <Stack direction="row" spacing={2} sx={{ justifyContent: "center" }}>
                  <Button variant="contained" onClick={() => openCreate()}>{t("createGame")}</Button>
                  <Button variant="outlined" href="/public">{t("browseAllPublicGames")}</Button>
                </Stack>
              </Paper>
            ) : (
              <>
                {/* Issue #2382: the viewer's Season stake, above Up next / groups */}
                {stake && <StakeCard stake={stake} t={t} />}

                {/* Up next — replaced by the player groups shelf when playerHome is on */}
                {!playerHomeEnabled && (
                  <Box>
                    <Typography variant="h6" fontWeight={600} gutterBottom>
                      {t("upNext")}
                    </Typography>
                    {upNext.length > 0 ? (
                      <Stack spacing={1.5}>
                        <FeaturedGameCard game={upNext[0]} locale={locale} t={t} />
                        {upNext.slice(1).map((game) => <UpNextCard key={game.id} game={game} locale={locale} t={t} />)}
                      </Stack>
                    ) : (
                      <Alert severity="info">{t("noUpcomingGames")}</Alert>
                    )}
                  </Box>
                )}

                {/* Needs you — the viewer's own actionable items */}
                {actions.length > 0 && (
                  <Box>
                    <Typography variant="h6" fontWeight={600} gutterBottom>
                      {t("needsYou")}
                    </Typography>
                    <Stack spacing={1.5}>
                      {actions.map((a) => (
                        <ActionCard key={`${a.type}-${a.eventId}`} action={a} locale={locale} t={t} />
                      ))}
                    </Stack>
                  </Box>
                )}

                {/* Discover — public games looking for players */}
                <Box>
                  <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1, mb: 1 }}>
                    <Typography variant="h6" fontWeight={600}>{t("discover")}</Typography>
                    <Button size="small" href="/public" startIcon={<PublicIcon fontSize="small" />}>
                      {t("browseAllPublicGames")}
                    </Button>
                  </Box>
                  {discover.length > 0 ? (
                    <Box sx={discoverGameGrid}>
                      {discover.map((g) => <DiscoverCard key={g.id} game={g} locale={locale} t={t} />)}
                    </Box>
                  ) : (
                    <Typography variant="body2" color="text.secondary">
                      {t("noDiscoverGames")}
                    </Typography>
                  )}
                </Box>

                {/* ADR 0025 — recruitment suggestions for managed games */}
                {managedSuggestions.length > 0 && (
                  <Box>
                    <Typography variant="h6" fontWeight={600} gutterBottom>
                      {t("dashboardSuggestedPlayers")}
                    </Typography>
                    <Stack spacing={1.5}>
                      {managedSuggestions.map(({ game, suggestions }) => (
                        <Paper key={game.id} variant="outlined" sx={{ p: 2, borderRadius: 2 }}>
                          <Typography variant="subtitle2" fontWeight={600}>
                            <a href={`/events/${game.id}`} style={{ textDecoration: "none", color: "inherit" }}>
                              {game.title}
                            </a>
                          </Typography>
                          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75, mt: 1 }}>
                            {suggestions.slice(0, 6).map((s) => (
                              <Chip
                                key={s.userId}
                                icon={<PersonAddIcon fontSize="small" />}
                                label={s.name}
                                variant="outlined"
                                size="small"
                                color="primary"
                                title={s.gamesPlayed ? `${s.gamesPlayed} games` : undefined}
                                onClick={() => handleSuggestionInvite(game.id, s.userId)}
                                sx={{ cursor: "pointer" }}
                              />
                            ))}
                          </Box>
                        </Paper>
                      ))}
                    </Stack>
                  </Box>
                )}

                {/* Manage my games — relationship groups, collapsed below the fold */}
                <Accordion variant="outlined" sx={{ borderRadius: 2, "&:before": { display: "none" } }}>
                  <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                    <Typography variant="h6" fontWeight={600}>{t("manageMyGames")}</Typography>
                  </AccordionSummary>
                  <AccordionDetails>
                    <Stack spacing={3}>
                      {games?.owned.length ? (
                        <Box>
                          <Typography variant="subtitle1" fontWeight={600} gutterBottom>{t("ownedGames")}</Typography>
                          <Stack spacing={1.5}>
                            {games.owned.map((g) => <GameCard key={g.id} game={g} />)}
                            {games.ownedHasMore && (
                              <Box sx={{ display: "flex", justifyContent: "center", pt: 1 }}>
                                <Button variant="outlined" size="small" onClick={loadMoreOwned} disabled={loadingOwned}>
                                  {loadingOwned ? t("loading") : t("loadMore")}
                                </Button>
                              </Box>
                            )}
                          </Stack>
                        </Box>
                      ) : null}

                      {games?.admin.length ? (
                        <Box>
                          <Typography variant="subtitle1" fontWeight={600} gutterBottom>{t("adminGames")}</Typography>
                          <Stack spacing={1.5}>
                            {games.admin.map((g) => <GameCard key={g.id} game={g} />)}
                          </Stack>
                        </Box>
                      ) : null}

                      {games?.followed.length ? (
                        <Box>
                          <Typography variant="subtitle1" fontWeight={600} gutterBottom>{t("followedGames")}</Typography>
                          <Stack spacing={1.5}>
                            {games.followed.map((g) => (
                              <Box key={g.id} sx={{ display: "flex", alignItems: "flex-start", gap: 1 }}>
                                <Box sx={{ flex: 1 }}>
                                  <GameCard game={g} />
                                </Box>
                                <Tooltip title={t("unfollow")}>
                                  <IconButton size="small" onClick={() => handleUnfollow(g.id)} sx={{ mt: 1 }}>
                                    <UnfollowIcon fontSize="small" />
                                  </IconButton>
                                </Tooltip>
                              </Box>
                            ))}
                            {games.followedHasMore && (
                              <Box sx={{ display: "flex", justifyContent: "center", pt: 1 }}>
                                <Button variant="outlined" size="small" onClick={loadMoreFollowed} disabled={loadingFollowed}>
                                  {loadingFollowed ? t("loading") : t("loadMore")}
                                </Button>
                              </Box>
                            )}
                          </Stack>
                        </Box>
                      ) : null}

                      {!hasActive && <Alert severity="info">{t("noFollowedGames")}</Alert>}

                      {allArchived.length > 0 && (
                        <>
                          <Divider />
                          <Accordion variant="outlined" sx={{ borderRadius: 2, "&:before": { display: "none" } }}>
                            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                              <Typography variant="subtitle1" fontWeight={600}>
                                {t("archivedGames")} ({allArchived.length})
                              </Typography>
                            </AccordionSummary>
                            <AccordionDetails>
                              <Stack spacing={1.5}>
                                {allArchived.map((g) => <GameCard key={g.id} game={g} />)}
                              </Stack>
                            </AccordionDetails>
                          </Accordion>
                        </>
                      )}
                    </Stack>
                  </AccordionDetails>
                </Accordion>
              </>
            )}
          </Stack>
        </Container>

        <Dialog open={createOpen} onClose={closeCreate} maxWidth="md" fullWidth>
          <DialogTitle>{t("createGame")}</DialogTitle>
          <DialogContent>
            {createPrefill && <Alert severity="info" sx={{ mb: 2 }}>{t("prefilledSheetHint")}</Alert>}
            <CreateEventForm
              key={createPrefill ? `${createPrefill.sport ?? ""}-${createPrefill.maxPlayers ?? ""}-${createPrefill.location ?? ""}` : "blank"}
              bare
              quick
              prefill={createPrefill}
            />
          </DialogContent>
        </Dialog>
      </ResponsiveLayout>
    </ThemeModeProvider>
  );
}
