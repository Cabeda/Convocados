import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Stack } from "@mui/material";
import { useLocale } from "~/lib/useT";
import { useFeatureFlags } from "~/lib/useFeatureFlags";
import { formatDateInTz } from "~/lib/timezones";
import { formatMoneyCompact } from "~/lib/money";
import {
  addScoreDeepLinkTarget, isSetsScoringSport, nextRecapBoundary, pendingTaskCount, recapPhase, recapTasks, scoreSummary, type RecapRole,
} from "~/lib/eventStory";
import { applyOptimistic, usePostGameStatus, type Optimistic, type PostGameStatus } from "./postGameStatus";
import { LastGameRecap } from "./LastGameRecap";
import { RecapReminder } from "./RecapReminder";
import { RecapScoreReminder } from "./RecapScoreReminder";
import { RecapSkeleton } from "./RecapSkeleton";
import { useSelfReport } from "./useSelfReport";

export interface EventRecapProps {
  eventId: string;
  eventTitle?: string;
  eventLocation?: string;
  initialStatus: PostGameStatus | null | undefined;
  viewerName: string | null;
  isAuthenticated: boolean;
  /** Owner or event admin. */
  canManage: boolean;
  /** The Season whose period contains today; the Ranking tile opens it. */
  activeSeason: { id: string; name: string } | null;
  /** Skill ratings are on for this event: the Ranking fallback. */
  rankingOn: boolean;
  isRecurring: boolean;
  /** The payload says a played game exists to recap, so the card's place can be held while it loads. */
  hasLastGame?: boolean;
  /** The event's current kickoff (ISO). Counts as "next game" only once it is after the last game. */
  nextKickoff: string;
  timezone: string;
  sport?: string;
  /** `?action=` from the URL. */
  deepLinkAction: string | null;
  /** True while the recap is showing something the viewer still has to do (the RSVP below goes quiet). */
  onBlockingChange?: (blocking: boolean) => void;
  /** True while the recap puts anything on the page above the next game (a recap, a strip or a reminder): "Next game" then needs its label. */
  onShownChange?: (shown: boolean) => void;
  /** How the viewer's last game ended while the recap is on the page (for the tab title); null when there is nothing to say. */
  onResultChange?: (result: { outcome: "won" | "lost" | "draw"; mine: number; theirs: number } | null) => void;
}

const seenKey = (eventId: string, gameId: string) => `recap:seen:${eventId}:${gameId}`;
const shapeKey = (eventId: string) => `recap:shape:${eventId}`;
/** setTimeout cannot wait longer than this; a longer wait is simply taken in two steps. */
const MAX_TIMEOUT = 2_147_000_000;

const read = (key: string): string | null => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const write = (key: string, value: string) => {
  try { localStorage.setItem(key, value); } catch { /* private mode */ }
};

/** The shape this viewer last saw the recap in on this event, or null if never: the loading page holds that much room. */
export const lastRecapShape = (eventId: string): "full" | "strip" | null => {
  const shape = read(shapeKey(eventId));
  return shape === "full" || shape === "strip" ? shape : null;
};

/**
 * The last game on top of the next game: decides how much recap to show
 * (full card, strip, game-day reminder or nothing) and wires its data.
 * Everything it decides lives in `src/lib/eventStory.ts`.
 */
export function EventRecap(p: EventRecapProps) {
  const { locale, t } = useLocale();
  const flags = useFeatureFlags();
  const { status: serverStatus, loaded, refresh, setPaused } = usePostGameStatus(p.eventId, p.initialStatus);
  const [optimistic, setOptimistic] = useState<Optimistic>({});
  const [open, setOpen] = useState<boolean | null>(null);
  // The viewer finished something this visit: the card stays open (and says so) until they hide it.
  const [justCompleted, setJustCompleted] = useState(false);
  const [reminderReported, setReminderReported] = useState<string | null>(null);
  // The score was added from the game-day reminder this visit: the row stays to say so.
  const [scoreSavedHere, setScoreSavedHere] = useState(false);

  const status = useMemo(() => (serverStatus ? applyOptimistic(serverStatus, optimistic) : null), [serverStatus, optimistic]);
  const lastGame = status?.lastGameDateTime ?? null;
  const gameKey = status?.latestHistoryId ?? lastGame ?? "";
  // The page is client-only, so localStorage can be read while rendering: no first frame with the wrong shape.
  // Read once per game: the card stays open for the whole visit even after it is marked seen.
  const seen = useMemo(() => (gameKey ? !!read(seenKey(p.eventId, gameKey)) : true), [p.eventId, gameKey]);

  const role: RecapRole = !p.isAuthenticated ? "signedOut" : status?.isPlayer ? "played" : "absent";
  const tasks = useMemo(() => !status ? [] : recapTasks({
    role, canManage: p.canManage, hasLastGame: !!lastGame, latestHistoryId: status.latestHistoryId, pendingGameId: status.pendingGameId, hasScore: status.hasScore,
    hasCost: status.hasCost, mvpEnabled: status.mvpEnabled, myMvpComplete: status.myMvpComplete ?? true, viewerName: p.viewerName,
    viewerNames: status.viewerNames,
    viewerPaymentSettled: !!status.viewerPaymentSettled, gameMode: status.gameConfig?.mode ?? null,
    payerName: status.gameConfig?.payerName ?? null, payments: status.gamePayments, allPaid: status.allPaid,
    payerHasPaymentDetails: !!status.payerHasPaymentDetails,
    setsScoring: isSetsScoringSport(p.sport ?? ""),
  }), [status, role, p.canManage, p.viewerName, p.sport, lastGame]);
  const pending = pendingTaskCount(tasks);

  const next = new Date(p.nextKickoff);
  const nextKickoff = lastGame && next.getTime() > new Date(lastGame).getTime() ? next : null;
  const weekly = p.isRecurring;

  // Game day arrives while the page is open — but only that one moment changes the
  // phase, so there is one timeout for it instead of a ticker that re-renders every minute.
  const [now, setNow] = useState(() => Date.now());
  const boundary = nextRecapBoundary({ now, nextKickoff, hasLastGame: !!lastGame, weekly });
  useEffect(() => {
    if (boundary === null) return;
    const id = setTimeout(() => setNow(Date.now()), Math.min(Math.max(boundary - Date.now(), 0) + 50, MAX_TIMEOUT));
    return () => clearTimeout(id);
  }, [boundary]);

  const payTask = tasks.find((x) => x.kind === "pay");
  const scoreTask = tasks.find((x) => x.kind === "addScore");
  const phase = recapPhase({
    now, nextKickoff, hasLastGame: !!lastGame, weekly, cancelled: false,
    role, taskCount: pending, seen, owesShare: !!payTask || !!reminderReported, addScorePending: !!scoreTask || scoreSavedHere,
  });

  // `?action=add-score` must reach score entry in every phase. Where it cannot open in place
  // (sets-scored sports, a game with no history row yet) it goes to History, as it always did.
  const addScoreTarget = addScoreDeepLinkTarget(tasks);
  const deepLinkSentRef = useRef(false);
  useEffect(() => {
    if (p.deepLinkAction !== "add-score" || addScoreTarget !== "history" || deepLinkSentRef.current) return;
    deepLinkSentRef.current = true;
    window.location.assign(`/events/${p.eventId}/history`);
  }, [p.deepLinkAction, p.eventId, addScoreTarget]);
  useEffect(() => { setPaused(phase === "hidden"); }, [phase, setPaused]);
  const blocking = pending > 0 && (phase === "full" || phase === "strip");
  const { onBlockingChange } = p;
  useEffect(() => { onBlockingChange?.(blocking); }, [blocking, onBlockingChange]);

  const reminderShown = phase === "reminder" && (payTask?.kind === "pay" || !!reminderReported || !!scoreTask || scoreSavedHere);
  const shown = !!status && !!lastGame && (phase === "full" || phase === "strip" || reminderShown);
  const { onShownChange } = p;
  useEffect(() => { onShownChange?.(shown); }, [shown, onShownChange]);

  const { onResultChange } = p;
  const viewerResult = useMemo(() => {
    if (!status || !status.hasScore || status.scoreOne === null || status.scoreTwo === null) return null;
    if (phase !== "full" && phase !== "strip") return null;
    if (status.viewerTeam === null || status.viewerTeam === undefined) return null;
    const [mine, theirs] = status.viewerTeam === 0 ? [status.scoreOne, status.scoreTwo] : [status.scoreTwo, status.scoreOne];
    return { outcome: mine === theirs ? "draw" as const : mine > theirs ? "won" as const : "lost" as const, mine, theirs };
  }, [status, phase]);
  const resultKey = viewerResult ? `${viewerResult.outcome}:${viewerResult.mine}:${viewerResult.theirs}` : "";
  useEffect(() => { onResultChange?.(viewerResult); }, [resultKey]); // eslint-disable-line react-hooks/exhaustive-deps -- the key stands for the value

  const onOptimistic = useCallback((patch: Optimistic) => setOptimistic((o) => ({ ...o, ...patch })), []);
  const onRollback = useCallback((key: keyof Optimistic) => setOptimistic((o) => { const { [key]: _gone, ...rest } = o; return rest; }), []);
  const reminderReport = useSelfReport(p.eventId, status, { onOptimistic, onRollback });

  const expanded = pending > 0 || justCompleted || (open ?? phase === "full");
  const showing = !!status && (phase === "full" || phase === "strip");
  useEffect(() => {
    if (showing && phase === "full" && gameKey) write(seenKey(p.eventId, gameKey), "1");
    if (showing && gameKey) write(shapeKey(p.eventId), phase);
  }, [showing, phase, gameKey, p.eventId]);

  const onToggle = () => {
    if (expanded) { setOpen(false); setJustCompleted(false); } else setOpen(true);
  };

  // Not known yet: hold the card's place so the page below does not jump when it arrives —
  // but only when a last game is known to exist (a played game in the payload, or a one-off that
  // has ended). A brand-new weekly game has none, and a skeleton for it would be a jump of its own.
  const expectRecap = !!p.hasLastGame || (!p.isRecurring && new Date(p.nextKickoff).getTime() < now);
  if (!loaded && !status) {
    return expectRecap ? <RecapSkeleton strip={lastRecapShape(p.eventId) === "strip"} /> : null;
  }
  if (!status || !lastGame) return null;
  const showScoreReminder = phase === "reminder" && (!!scoreTask || scoreSavedHere);
  if (phase === "hidden" || (phase === "reminder" && payTask?.kind !== "pay" && !reminderReported && !showScoreReminder)) return null;

  const result = {
    hasScore: status.hasScore, scoreOne: status.scoreOne, scoreTwo: status.scoreTwo,
    teamOneName: status.teamOneName, teamTwoName: status.teamTwoName, viewerTeam: status.viewerTeam ?? null,
  };
  const summary = scoreSummary({ ...result, seasonDelta: status.seasonRank?.counted ? status.seasonRank.delta : null }, t);
  const outcome = scoreSummary({ ...result, seasonDelta: null }, t);
  const dateLabel = formatDateInTz(new Date(lastGame), locale, p.timezone, { day: "numeric", month: "short" });
  return (
    <Stack spacing={1.5}>
      {showScoreReminder && (
        <RecapScoreReminder
          eventId={p.eventId} teamOneName={status.teamOneName} teamTwoName={status.teamTwoName}
          task={scoreTask?.kind === "addScore" ? scoreTask : { kind: "addScore", needsYou: true, inline: true }}
          targetId={status.latestHistoryId ?? status.pendingGameId ?? null} saved={scoreSavedHere} onSavedChange={setScoreSavedHere}
          autoOpen={p.deepLinkAction === "add-score"} onOptimistic={onOptimistic} onRollback={onRollback} onChanged={refresh}
        />
      )}
      {phase === "reminder" && (payTask?.kind === "pay" || reminderReported) && (
        <RecapReminder
          eventId={p.eventId} currency={status.costCurrency} highlight={p.deepLinkAction === "pay"}
          task={payTask?.kind === "pay" ? payTask : null}
          methods={status.payerPaymentMethods} payerHasDetails={!!status.payerHasPaymentDetails}
          failed={reminderReport.failed} reported={reminderReported}
          onPay={() => {
            if (payTask?.kind !== "pay") return;
            const text = t("recapPayReported", { amount: formatMoneyCompact(payTask.amount, status.costCurrency, locale), payer: payTask.payerName });
            void reminderReport.report(payTask.eventPlayerId, {
              applied: () => setReminderReported(text), reverted: () => setReminderReported(null),
            }).then((ok) => { if (ok) refresh(); });
          }}
        />
      )}
      {(phase === "full" || phase === "strip") && (
        <LastGameRecap
          eventId={p.eventId} eventTitle={p.eventTitle} eventLocation={p.eventLocation} journeyEnabled={flags.multiGroupJourney} status={status} expanded={expanded} canCollapse={pending === 0}
          onToggle={onToggle} dateLabel={dateLabel} role={role} viewerName={p.viewerName} viewerNames={status.viewerNames}
          tasks={tasks} summary={summary} outcome={outcome} onChanged={refresh}
          activeSeason={p.activeSeason} rankingOn={p.rankingOn} canViewRanking={p.canManage}
          onOptimistic={onOptimistic} onRollback={onRollback} onCompleted={() => setJustCompleted(true)}
          autoOpenScore={p.deepLinkAction === "add-score" && addScoreTarget === "inline"} highlightPay={p.deepLinkAction === "pay"}
        />
      )}
    </Stack>
  );
}
