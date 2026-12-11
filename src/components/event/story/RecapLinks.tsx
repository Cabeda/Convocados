import { useEffect, useRef, useState } from "react";
import { Box, Button } from "@mui/material";
import GroupsIcon from "@mui/icons-material/Groups";
import PaymentsIcon from "@mui/icons-material/Payments";
import LeaderboardIcon from "@mui/icons-material/Leaderboard";
import ShareIcon from "@mui/icons-material/Share";
import { useT } from "~/lib/useT";
import { apiRequest } from "~/lib/api/client";
import { summarizePayments } from "~/lib/paymentSummary";
import { buildRankExplainerHref, outcomeFromScore, type RankOutcome } from "~/lib/rankExplainer";
import { TIER_NAMES } from "~/lib/seasonRank";
import { buildResultShareText, shareableUrl, whatsAppShareUrl } from "../shareEvent";
import type { PostGameStatus } from "./postGameStatus";
import { tappable } from "./styles";
import { typo } from "./typeScale";

/**
 * Where the Ranking tile goes when no Season is active. The recap says "+143 points this season" in
 * one plain line; the tile is where the why lives. When this game moved the viewer's points that is
 * the rank explainer filled in with this game's numbers (the page the "your rank changed" push opens,
 * and the one the Season page links to). Otherwise the rankings page, which answers owners and admins
 * alone: null for everyone else so the tile is not a dead end.
 */
export function rankingHref(eventId: string, status: PostGameStatus, canViewRanking: boolean): string | null {
  const move = status.seasonRank;
  if (move?.counted && status.viewerTeam !== null && status.viewerTeam !== undefined) {
    const teamOne = outcomeFromScore(status.scoreOne, status.scoreTwo);
    // `outcomeFromScore` is team one's point of view; the explainer reads the viewer's.
    const outcome: RankOutcome = status.viewerTeam === 0 ? teamOne : teamOne === 1 ? 0 : teamOne === 0 ? 1 : 0.5;
    return buildRankExplainerHref(eventId, { seasonId: move.seasonId, rank: move.after, delta: move.delta, outcome, place: move.place });
  }
  return canViewRanking ? `/events/${eventId}/rankings` : null;
}

export interface RecapLinksProps {
  eventId: string;
  status: PostGameStatus;
  showPayments: boolean;
  /** The Season whose period contains today; the Ranking tile opens it. */
  activeSeason: { id: string; name: string } | null;
  /** Skill ratings are on for this event: the Ranking fallback. */
  rankingOn: boolean;
  /** The viewer is an owner or event admin, the only people the Skill Rating page answers. */
  canViewRanking: boolean;
}

/** Where the rest of the last game lives: its details, its money, the ranking. Every tile says what it holds. */
export function RecapLinks({ eventId, status, showPayments, activeSeason, rankingOn, canViewRanking }: RecapLinksProps) {
  const t = useT();
  // Visible outcome for the blocked-popup path: the tile's sub-label flips to
  // "copied" for a couple of seconds instead of the tap doing nothing.
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current); }, []);
  const paid = summarizePayments(status.gamePayments ?? []);
  const played = status.lastGamePlayerCount;
  // The active Season first; the Skill Rating page only when there is none and the viewer
  // can actually use it (its API answers owners and admins alone); otherwise no tile.
  const fallbackHref = rankingHref(eventId, status, canViewRanking);
  // When this game counted for the viewer the fallback tile says where it left them: "Place 2 · 12 points".
  const move = status.seasonRank;
  const rankingSub = move?.counted && move.place ? t("recapLinkRankingSubPlace", { place: move.place, points: move.after }) : t("recapLinkRankingSub");
  const ranking = activeSeason
    ? { key: "ranking", label: t("season"), icon: <LeaderboardIcon fontSize="small" />, href: `/events/${eventId}/seasons/${activeSeason.id}`, sub: activeSeason.name }
    : rankingOn && fallbackHref
      ? { key: "ranking", label: t("recapLinkRanking"), icon: <LeaderboardIcon fontSize="small" />, href: fallbackHref, sub: rankingSub }
      : null;
  const tiles = [
    {
      key: "game", label: t("recapLinkGame"), icon: <GroupsIcon fontSize="small" />, href: `/events/${eventId}/history`,
      sub: played ? t("recapLinkGameSub", { n: played }) : t("recapLinkGameSubNone"),
    },
    ...(showPayments ? [{
      key: "payments", label: t("recapLinkPayments"), icon: <PaymentsIcon fontSize="small" />, href: `/events/${eventId}/payments`,
      sub: status.gamePayments?.length ? t("recapLinkPaymentsSub", { paid: paid.paidCount, total: paid.totalCount }) : "\u00a0",
    }] : []),
    ...(ranking ? [ranking] : []),
  ];
  // The bragging-rights tile: only once there is a score to send. The phone
  // share sheet when there is one, WhatsApp Web otherwise — the group lives
  // there either way.
  const canShare = status.hasScore && status.scoreOne !== null && status.scoreTwo !== null;
  const shareResult = async () => {
    const url = shareableUrl(window.location);
    const movement = status.seasonRank?.counted ? status.seasonRank : null;
    const text = buildResultShareText({
      teamOneName: status.teamOneName, teamTwoName: status.teamTwoName,
      scoreOne: status.scoreOne, scoreTwo: status.scoreTwo,
      seasonName: movement?.seasonName ?? null, delta: movement?.delta ?? null,
      place: movement?.place ?? null, tierName: movement ? TIER_NAMES[movement.tierAfter] ?? null : null,
    });
    // Counting semantics (stated deliberately, mirrored on Android): count only
    // where a completion signal exists — a resolved native share, or a WhatsApp
    // tab that actually opened. A cancelled sheet or blocked popup is never
    // counted. Counting is fire-and-forget after that signal (signed-in only;
    // failures silent), so it can never delay the share UI itself.
    const countShare = () => { void apiRequest("POST /api/events/{id}/share", { params: { id: eventId } }).catch(() => {}); };
    if (typeof navigator !== "undefined" && navigator.share) {
      try { await navigator.share({ title: text.split("\n")[0], text, url }); countShare(); return; }
      catch (e) { if ((e as { name?: string })?.name === "AbortError") return; }
    }
    if (window.open(whatsAppShareUrl(text, url), "_blank", "noopener,noreferrer")) {
      countShare();
      return;
    }
    // Blocked popup: never a dead tap — copy the same text+link so the user can
    // paste it into the group by hand. Still not counted (no share happened).
    // The confirmation claims success only after the write resolves; a rejected
    // clipboard shows the existing copy-failed feedback instead (ShareButton's
    // honest pattern), never a false "copied".
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    try {
      await navigator.clipboard.writeText(`${text}\n${url}`);
      setCopyFailed(false);
      setCopied(true);
    } catch {
      setCopied(false);
      setCopyFailed(true);
    }
    copiedTimer.current = setTimeout(() => { setCopied(false); setCopyFailed(false); }, 2500);
  };
  const tileCount = tiles.length + (canShare ? 1 : 0);
  // Four tiles at phone width leave ~77px per tile — pt "Pagamentos" /
  // "Classificação" split mid-word. Wrap to two rows below sm (Android's
  // FlowRow does the same); ≤3 tiles keep their single row everywhere.
  const columns = tileCount > 3 ? { xs: "repeat(2, minmax(0, 1fr))", sm: `repeat(${tileCount}, minmax(0, 1fr))` } : `repeat(${tileCount}, minmax(0, 1fr))`;
  return (
    <Box data-testid="recap-links" sx={{ display: "grid", gridTemplateColumns: columns, gap: "1px", bgcolor: "divider", borderTop: 1, borderColor: "divider" }}>
      {tiles.map((l) => (
        <Button
          key={l.key} component="a" href={l.href}
          sx={{
            minWidth: 0, minHeight: 84, flexDirection: "column", justifyContent: "flex-start", alignItems: "center", gap: 0.25, px: 0.75, pt: 1.25, pb: 1, borderRadius: 0,
            textTransform: "none", color: "text.primary", bgcolor: "background.paper", hyphens: "manual", ...tappable,
          }}
        >
          <Box aria-hidden sx={{ display: "flex", height: 20, color: "text.secondary" }}>{l.icon}</Box>
          <Box sx={{ ...typo.label, textAlign: "center", overflowWrap: "break-word", maxWidth: "100%" }}>{l.label}</Box>
          <Box sx={{ ...typo.fine, color: "text.secondary", textAlign: "center", maxWidth: "100%" }}>{l.sub}</Box>
        </Button>
      ))}
      {canShare && (
        <Button
          data-testid="recap-share-result" onClick={() => void shareResult()}
          sx={{
            minWidth: 0, minHeight: 84, flexDirection: "column", justifyContent: "flex-start", alignItems: "center", gap: 0.25, px: 0.75, pt: 1.25, pb: 1, borderRadius: 0,
            textTransform: "none", color: "text.primary", bgcolor: "background.paper", hyphens: "manual", ...tappable,
          }}
        >
          <Box aria-hidden sx={{ display: "flex", height: 20, color: "text.secondary" }}><ShareIcon fontSize="small" /></Box>
          <Box sx={{ ...typo.label, textAlign: "center", overflowWrap: "break-word", maxWidth: "100%" }}>{t("recapLinkShare")}</Box>
          <Box sx={{ ...typo.fine, color: "text.secondary", textAlign: "center", maxWidth: "100%" }}>{copied ? t("linkCopiedFull") : copyFailed ? t("shareCopyFailed") : t("recapLinkShareSub")}</Box>
        </Button>
      )}
    </Box>
  );
}
