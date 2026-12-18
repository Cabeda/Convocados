import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";
import { KnowPlayerCard } from "../../KnowPlayerCard";
import { useLocale, useT } from "~/lib/useT";
import { nextOccurrence, parseRecurrenceRule } from "~/lib/recurrence";
import { canUndoRemoval, nextGamePhase, removeRule, rsvpView, type RemoveRule } from "~/lib/nextGame";
import { teamTitle } from "~/lib/teamsView";
import { splitRoster } from "~/lib/rosterCapacity";
import { findSelfRosterRow, type EventPermissions } from "~/lib/eventView";
import { ApiError, apiErrorMessage, apiRequest } from "~/lib/api/client";
import { RE_RERANK_MAX_GAMES } from "~/lib/playerSeeding";
import { isSetsScoringSport } from "~/lib/eventStory";
import { addedNamesHere, forgetAdded } from "~/lib/addedHere";
import { normalizeForMatch } from "~/lib/stringMatch";
import { canViewPrice } from "~/lib/eventHeader";
import type { EventData, Player } from "../types";
import { ConfirmLeaveDialog, computeBenchEmptyAfter, computeWithin48h } from "../ConfirmLeaveDialog";
import { InviteShareDialog } from "../InviteShareDialog";
import { PaymentNudgeDialog } from "../PaymentNudgeDialog";
import { AddCapsule } from "./AddCapsule";
import { AddFriendPanel } from "./AddFriendPanel";
import { LineupCount, RosterRows, SectionHead } from "./Lineup";
import { NextGameHeader } from "./NextGameHeader";
import { GameMeta } from "./GameMeta";
import { LiveScore } from "./LiveScore";
import { LiveSetsScore } from "./LiveSetsScore";
import { WhoCollects } from "./WhoCollects";
import { PageSection, nextArea, rosterArea } from "./PageSection";
import { PlayAgain } from "./PlayAgain";
import { PlayerOptions } from "./PlayerOptions";
import { RsvpRow } from "./RsvpRow";
import { UndoToast } from "./UndoToast";
import { WaitingRow } from "./WaitingRow";
import { TeamsBlock } from "./TeamsBlock";
import { srOnly, tappable } from "./styles";
import { useEventPrice } from "./useEventPrice";
import { useFriendActions } from "./useFriendActions";
import { useFriendSuggestions } from "./useFriendSuggestions";
import { useInviteActions } from "./useInviteActions";
import type { MyRsvp } from "./useMyRsvp";
import { useNextGameClock } from "./useNextGameClock";
import { usePlayAgain } from "./usePlayAgain";
import { usePaymentGate } from "./usePaymentGate";
import { useRosterActions } from "./useRosterActions";
import { useRosterAnnouncements } from "./useRosterAnnouncements";
import { useRosterRemoval } from "./useRosterRemoval";
import { typo } from "./typeScale";

export interface NextGameProps {
  eventId: string;
  event: EventData;
  setEvent: Dispatch<SetStateAction<EventData | null>>;
  refetch: () => Promise<void>;
  beginWrite: () => () => void;
  viewer: { id: string; name: string } | null;
  perms: EventPermissions;
  rsvp: MyRsvp;
  setRsvp: (next: MyRsvp) => void;
  /** The recap still has something for the viewer: the RSVP is then the quiet variant, not THE action. */
  recapBlocking: boolean;
  /** A recap of the last game (full, strip or reminder) is on the page above: only then does "Next game" need saying. */
  recapVisible: boolean;
  deepLinkAction: string | null;
  notify: (message: string) => void;
  onSignedIn: () => void;
}

type RowsProps = Parameters<typeof RosterRows>[0];

/** The bench: a numbered queue, under the one heading style. */
function BenchList({ players, rows }: { players: readonly Player[]; rows: Omit<RowsProps, "players"> }) {
  const t = useT();
  return (
    <Box component="section" aria-labelledby="bench-heading" data-testid="bench" sx={{ mt: 3 }}>
      <SectionHead id="bench-heading" title={t("ngBenchHeading", { n: players.length })} />
      <RosterRows players={players} testId="bench-list" ariaLabelledBy="bench-heading" {...rows} />
    </Box>
  );
}

/**
 * The next game, flat on the page: its date, the viewer's answer, the line-up (or, once they are drawn, the teams: the
 * same people, grouped, never listed twice), the bench, and who is still being waited for.
 * Everything it decides lives in `src/lib/nextGame.ts`.
 */
export function NextGame(p: NextGameProps) {
  const { t, locale } = useLocale();
  const { event, viewer, perms } = p;
  const rule = useMemo(() => parseRecurrenceRule(event.recurrenceRule), [event.recurrenceRule]);
  const startMs = useMemo(() => Date.parse(event.dateTime), [event.dateTime]);
  const durationMinutes = event.durationMinutes ?? 0;
  const now = useNextGameClock(startMs, startMs + durationMinutes * 60_000);
  const cancelled = event.gameStatus === "cancelled";
  const phase = nextGamePhase({ now, startMs, durationMinutes, weekly: !!rule, cancelled });

  // The viewer's own changes are tracked, so the polite announcement of OTHER people's changes stays out of their way.
  const ownWritesRef = useRef({ active: 0, lastEnd: 0 });
  const upstreamBegin = p.beginWrite;
  const beginWrite = useCallback(() => {
    ownWritesRef.current.active += 1;
    const end = upstreamBegin();
    return () => { end(); ownWritesRef.current.active -= 1; ownWritesRef.current.lastEnd = Date.now(); };
  }, [upstreamBegin]);
  const viewerBusy = useCallback(() => ownWritesRef.current.active > 0 || Date.now() - ownWritesRef.current.lastEnd < 2500, []);
  const announcement = useRosterAnnouncements(event.players, viewer?.id ?? null, viewerBusy);

  const removal = useRosterRemoval({ eventId: p.eventId, players: event.players, setEvent: p.setEvent, refetch: p.refetch, beginWrite, perms, notify: p.notify });
  const roster = useRosterActions({
    eventId: p.eventId, event, setEvent: p.setEvent, refetch: p.refetch, beginWrite,
    viewer, rsvp: p.rsvp, setRsvp: p.setRsvp, notify: p.notify, onLeft: removal.offerUndo,
  });
  const invites = useInviteActions({ eventId: p.eventId, refetch: p.refetch, notify: p.notify });
  const gate = usePaymentGate(p.eventId);
  const mayViewPrice = canViewPrice({
    canEdit: perms.canEditSettings, isParticipant: perms.isParticipant, isOwnerless: perms.isOwnerless, isPublic: !!event.isPublic,
  });
  const price = useEventPrice(p.eventId, mayViewPrice);

  const playAgain = usePlayAgain({
    event, setEvent: p.setEvent, refetch: p.refetch, beginWrite, notify: p.notify, locale,
    words: useMemo(() => ({ failed: t("paFailed"), now: (day: string) => t("paNowEvery", { day }) }), [t]),
  });
  // When "Make it weekly" worked, the next game is on the page: it takes focus, so the button that went away is not missed.
  const { worked, ack } = playAgain;
  useEffect(() => {
    if (worked && phase === "signupsSoon") { ack(); document.getElementById("next-game-heading")?.focus(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `ack` only clears the flag
  }, [worked, phase]);

  const [nudgeOpen, setNudgeOpen] = useState(false);
  // The warnings the leave dialog shows are worked out when it opens, not on every render.
  const [leaving, setLeaving] = useState<{ player: Player; benchEmptyAfter: boolean; within48h: boolean } | null>(null);
  // "That's you?": the viewer tapped "I'm in" and a row with their own name, but no account, was already there.
  const [thatsYou, setThatsYou] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [leaveBusy, setLeaveBusy] = useState(false);
  // Add a friend: the panel, opened from the capsule (or "Or add just your name"). Its lists are read the first time it opens.
  const [adding, setAdding] = useState(false);
  const [addingEver, setAddingEver] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  // Options for one person (their profile, remove), opened from their name in the line-up or in a team.
  const [selection, setSelection] = useState<{ id: string; name: string } | null>(null);
  const [rerankFor, setRerankFor] = useState<string | null>(null);
  const [rerankConfirmFor, setRerankConfirmFor] = useState<Player | null>(null);
  const [removeConfirm, setRemoveConfirm] = useState<{ player: Player; guest: boolean; benchEmptyAfter: boolean; within48h: boolean } | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const focusRow = () => rowRef.current?.focus();

  const { active, bench } = splitRoster(event.players, event.maxPlayers);
  const myRow = viewer ? event.players.find((x) => x.userId === viewer.id) ?? null : null;
  // A row an organizer added under the viewer's name before they signed in: theirs to leave or claim, never linked by guesswork (#1331).
  const nameRow = viewer && !myRow ? findSelfRosterRow(event.players, viewer) : null;
  // The self-check the page shows: the viewer already has a place, linked or only named (#1269).
  const selfRowId = myRow?.id ?? nameRow?.id ?? null;
  // The team is called what the teams block calls it: "Team 2" until a group renames it.
  const teamIndex = myRow ? event.teamResults.findIndex((tr) => tr.members.some((m) => m.name === myRow.name)) : -1;
  const myTeam = teamIndex >= 0 ? teamTitle(event.teamResults[teamIndex].name, teamIndex) : null;
  const teamName = myTeam ? (myTeam.custom ? myTeam.name : t(teamIndex === 0 ? "tbTeam1" : "tbTeam2")) : null;
  const takenNames = [...event.players.map((x) => x.name), ...(event.invited ?? []).map((x) => x.name)];
  const takenKey = takenNames.join("\u0000");
  const takenStable = useMemo(() => (takenKey ? takenKey.split("\u0000") : []), [takenKey]);
  const suggestions = useFriendSuggestions({
    eventId: p.eventId, enabled: addingEver, signedIn: !!viewer, organizer: perms.canManageInvites, hasGame: !!event.gameId, takenNames: takenStable,
  });
  const friends = useFriendActions({ add: roster.add, invites, signedIn: !!viewer, takenNames: takenStable, notify: p.notify });
  // The server lets anyone take an anonymous row off; the page narrows it (see removeRule).
  const addedHere = addedNamesHere(p.eventId);
  const ruleFor = (player: Player): RemoveRule => removeRule({
    viewerId: viewer?.id ?? null, organizer: perms.isOwner || perms.isAdmin, player, addedHere: addedHere.has(normalizeForMatch(player.name)),
    nameMatch: nameRow?.id === player.id,
  });
  const canRemove = (player: Player) => ruleFor(player) !== "none";
  const isSelf = (player: Player) => ruleFor(player) === "self";
  const view = rsvpView({ viewerId: viewer?.id ?? null, players: event.players, maxPlayers: event.maxPlayers, rsvp: p.rsvp, teamName });

  const join = async (skipGate = false) => {
    if (!skipGate && (await gate.decide()) === "prompt") { setNudgeOpen(true); return; }
    const outcome = await roster.join();
    if (outcome === "payment") setNudgeOpen(true);
    else if (outcome === "alreadyIn" && nameRow) {
      // Not an error: that row is probably them. Open its options, with focus on Leave.
      roster.clearError();
      setThatsYou(true);
      setSelection({ id: nameRow.id, name: nameRow.name });
    } else if (outcome !== "busy") focusRow();
  };
  const askToLeave = (row: Player | null = myRow ?? nameRow) => {
    if (!row) return;
    setLeaving({ player: row, benchEmptyAfter: computeBenchEmptyAfter(row.id, event.players, active, event.maxPlayers), within48h: computeWithin48h(event.dateTime) });
  };
  const claim = async (player: Player) => {
    setClaiming(true);
    setSelection(null);
    setThatsYou(false);
    const end = beginWrite();
    try {
      await apiRequest("POST /api/events/{id}/claim-player", { params: { id: p.eventId }, body: { playerId: player.id } });
      end();
      await p.refetch();
      focusRow();
    } catch {
      end();
      roster.setError(t("ngClaimError", { name: player.name }));
      void p.refetch();
    } finally { setClaiming(false); }
  };
  const closeOptions = () => {
    const was = selection;
    setSelection(null);
    // Back to the name the options were opened from, so a keyboard user keeps their place. A name in the line-up is keyed by id, in a team by name.
    if (was) setTimeout(() => [...document.querySelectorAll<HTMLElement>("[data-trigger]")].find((el) => el.dataset.trigger === `row:${was.id}` || el.dataset.trigger === `row:${was.name}`)?.focus(), 0);
  };
  const doRemove = async (player: Player) => {
    setSelection(null);
    const ok = await removal.remove(player);
    if (ok) forgetAdded(p.eventId, player.name);
    // Nobody to offer Undo to: say what happened instead.
    if (ok && !canUndoRemoval(perms)) p.notify(t("undoRemoveDesc", { name: player.name }));
    setTimeout(() => addButtonRef.current?.focus(), 0);
  };
  const requestRemove = (player: Player) => {
    const rule = ruleFor(player);
    if (rule === "none") return;
    if (rule === "self") { setSelection(null); askToLeave(player); return; }
    if (rule === "direct") { void doRemove(player); return; }
    setSelection(null);
    setRemoveConfirm({
      player, guest: rule === "confirmGuest", benchEmptyAfter: computeBenchEmptyAfter(player.id, event.players, active, event.maxPlayers), within48h: computeWithin48h(event.dateTime),
    });
  };
  const select = (player: Player) => {
    if (selection?.id === player.id) closeOptions(); else setSelection({ id: player.id, name: player.name });
  };
  const decline = async () => { if (await roster.decline()) focusRow(); };

  // Deep links: ?action=join joins once the page is ready; ?action=pay opens the payment dialog.
  // A join link obeys the page's self-check too: when the roster already names the viewer
  // (linked or not), there is nothing to join and a POST would recreate the duplicate row (#1333).
  const handledRef = useRef({ join: false, pay: false });
  const canAct = phase === "open" || phase === "live";
  const hasViewer = !!viewer;
  const autoJoin = useEffectEvent(() => { if (!selfRowId) void join(); });
  const autoPay = useEffectEvent(() => setNudgeOpen(true));
  useEffect(() => {
    if (!canAct || !hasViewer) return;
    if (p.deepLinkAction === "pay" && !handledRef.current.pay) { handledRef.current.pay = true; autoPay(); }
    if (p.deepLinkAction === "join" && !handledRef.current.join && view.kind === "choose" && !selfRowId) {
      handledRef.current.join = true;
      const timer = setTimeout(autoJoin, 500);
      return () => clearTimeout(timer);
    }
  }, [canAct, hasViewer, view.kind, p.deepLinkAction, selfRowId]);

  if (phase === "none") {
    return (
      <Box sx={nextArea}>
        <PlayAgain
          canManage={perms.canEditSettings} ownerName={event.ownerName} busy={playAgain.busy} error={playAgain.error}
          onMakeWeekly={() => void playAgain.makeWeekly()} onDismissError={playAgain.clearError}
        />
      </Box>
    );
  }
  const hasTeams = event.teamResults.length > 0;
  // Whoever the drawn teams already name is playing, wherever the roster says they are: they are not "on the bench".
  const inTeams = new Set(event.teamResults.flatMap((tr) => tr.members.map((m) => normalizeForMatch(m.name))));
  const waiting = bench.filter((x) => !inTeams.has(normalizeForMatch(x.name)));
  // Someone who joined after the draw is on the roster and in no team: they are listed on their own, not lost.
  const undrawn = hasTeams ? active.filter((x) => !inTeams.has(normalizeForMatch(x.name))) : [];
  const spotsLeft = Math.max(0, event.maxPlayers - active.length);
  const error = roster.error ?? invites.error ?? removal.error;
  const selectedPlayer = selection ? event.players.find((x) => x.id === selection.id) ?? null : null;

  // What a tap on a name offers: their profile, Remove or Leave when the page's rules allow it,
  // and — for an organizer — ranking this player again (the server refuses once match
  // evidence outweighs opinions, and says so in the toast).
  const canManageGame = perms.isOwner || perms.isAdmin;
  const canPress = (player: Player) => canRemove(player) || !!player.userId || (canManageGame && !!event.eloEnabled);
  const requestRerank = async (player: Player) => {
    setRerankConfirmFor(null);
    try {
      await apiRequest("POST /api/events/{id}/know-player/reset", {
        params: { id: p.eventId },
        body: { candidateName: player.name },
      });
      setRerankFor(player.name);
    } catch (requestError) {
      // The server's sentence is English-only; the refusal the organizer can
      // actually hit (too many games) gets the localized copy.
      p.notify(
        requestError instanceof ApiError && requestError.status === 400
          ? t("knowPlayerRerankRefused")
          : apiErrorMessage(requestError, t("somethingWentWrong")),
      );
    }
  };
  const optionsFor = (pl: Player) => (
    <PlayerOptions
      id="player-options" player={pl} onClose={closeOptions} disabled={removal.busy || claiming} self={isSelf(pl)}
      onRemove={canRemove(pl) ? () => requestRemove(pl) : undefined} onClaim={nameRow?.id === pl.id ? () => void claim(pl) : undefined}
      onRerank={canManageGame && event.eloEnabled && !isSelf(pl) && (pl.gamesPlayed ?? 0) <= RE_RERANK_MAX_GAMES
        ? () => { closeOptions(); setRerankConfirmFor(pl); }
        : undefined}
    />
  );
  const rows = { viewerId: viewer?.id ?? null, positionsEnabled: !!event.positionsEnabled, canPress, selectedId: selection?.id ?? null, onPress: select, controlsId: "player-options", options: optionsFor };

  // What the game costs, how often it repeats and how long it lasts belong to the Next game, called off or not.
  const gameMeta = (
    <GameMeta
      eventId={p.eventId} recurrenceRule={event.recurrenceRule} durationMinutes={durationMinutes} maxPlayers={event.maxPlayers}
      canEdit={perms.canEditSettings} canViewPrice={mayViewPrice} price={price}
    />
  );

  // A cancelled game keeps its list for reading — who was in — and nothing to press but a profile.
  if (phase === "cancelled") {
    const readOnly = { ...rows, canPress: (pl: Player) => !!pl.userId, options: (pl: Player) => <PlayerOptions id="player-options" player={pl} onClose={closeOptions} /> };
    return (
      <>
        <PageSection gap="major" aria-label={t("nextGame")} data-testid="cancelled-next" sx={nextArea}>
          <NextGameHeader phase="cancelled" date={new Date(startMs)} timezone={event.timezone} now={now} startMs={startMs} showLabel={false} meta={gameMeta} />
        </PageSection>
        {(active.length > 0 || waiting.length > 0) && (
          <Box data-area="roster" data-testid="cancelled-roster" sx={rosterArea}>
            {active.length > 0 && (
              <PageSection gap="nested" aria-labelledby="lineup-heading">
                <SectionHead id="lineup-heading" title={t("lineupHeading")} end={<LineupCount n={active.length} max={event.maxPlayers} />} />
                <RosterRows players={active} testId="lineup-list" ariaLabelledBy="lineup-heading" {...readOnly} />
              </PageSection>
            )}
            {waiting.length > 0 && <BenchList players={waiting} rows={readOnly} />}
          </Box>
        )}
      </>
    );
  }

  const date = phase === "signupsSoon" && rule ? nextOccurrence(new Date(startMs), rule, new Date(now), event.timezone) : new Date(startMs);

  // Adding people. A signed-in viewer adds a friend; a signed-out one may add just their own name (an old, real path
  // for people without an account), offered quietly under the one primary action, Sign in.
  const anonName = !viewer && event.players.some((x) => !x.userId && addedHere.has(normalizeForMatch(x.name)));
  const addPanel = adding && (
    <Box id="add-friend" sx={{ mt: 2 }}>
      <AddFriendPanel
        eventId={p.eventId} rankGameEnabled={!!viewer && event.eloEnabled}
        variant={viewer ? "friend" : "self"}
        full={event.players.length >= event.maxPlayers} positionsEnabled={!!event.positionsEnabled} suggestions={suggestions} busy={friends.busy || roster.busy}
        onSubmit={viewer ? friends.submit : friends.submitName} onAddNamedEmail={friends.submitNamedEmail} onSubmitMany={friends.submitMany} onLink={friends.linkFor}
        onClose={() => { setAdding(false); setTimeout(() => addButtonRef.current?.focus(), 0); }}
      />
    </Box>
  );
  const openAdd = () => { setAdding(true); setAddingEver(true); };

  // Who collects the money is arranged while the game is ahead: when it ends, the reminder to pay goes out naming that
  // person and carrying their link. Only for a game with a price, and not once it is over or called off.
  const collectsAreAsked = !!viewer && mayViewPrice && !!price.cost && price.cost.totalAmount > 0 && (phase === "open" || phase === "live");
  const meta = (
    <>
      {gameMeta}
      <WhoCollects
        eventId={p.eventId} enabled={collectsAreAsked} viewerName={viewer?.name ?? null} canManage={perms.canEditSettings}
        recapVisible={p.recapVisible}
      />
    </>
  );

  return (
    <>
    <PageSection gap="major" aria-label={t("nextGame")} data-testid="next-game" sx={nextArea}>
      {/* Other people joining or leaving, read out politely by a screen reader; never shown. */}
      <Box role="status" aria-live="polite" aria-atomic data-testid="roster-announcement" sx={srOnly}>{announcement}</Box>
      <NextGameHeader phase={phase} date={date} timezone={event.timezone} now={now} startMs={startMs} showLabel={p.recapVisible} meta={meta} />

      {phase === "live" && !isSetsScoringSport(event.sport) && (
        <LiveScore
          eventId={p.eventId}
          teamOneName={event.teamResults[0]?.name || event.teamOneName || t("tbTeam1")}
          teamTwoName={event.teamResults[1]?.name || event.teamTwoName || t("tbTeam2")}
          scoreOne={event.gameScoreOne ?? null} scoreTwo={event.gameScoreTwo ?? null}
          canScore={perms.isOwner || perms.isAdmin || perms.isParticipant}
          onChange={({ scoreOne, scoreTwo }) => p.setEvent((e) => e ? { ...e, gameScoreOne: scoreOne, gameScoreTwo: scoreTwo } : e)}
          beginWrite={beginWrite}
        />
      )}
      {phase === "live" && isSetsScoringSport(event.sport) && (
        <LiveSetsScore
          eventId={p.eventId}
          teamOneName={event.teamResults[0]?.name || event.teamOneName || t("tbTeam1")}
          teamTwoName={event.teamResults[1]?.name || event.teamTwoName || t("tbTeam2")}
          scoreSets={event.gameScoreSets ?? null}
          canScore={perms.isOwner || perms.isAdmin || perms.isParticipant}
          onChange={({ scoreOne, scoreTwo, scoreSets }) => p.setEvent((e) => e ? { ...e, gameScoreOne: scoreOne, gameScoreTwo: scoreTwo, gameScoreSets: scoreSets } : e)}
          beginWrite={beginWrite}
        />
      )}
      {phase !== "signupsSoon" && !event.viewerBannedFromEvent && (
        <>
          <RsvpRow
            view={view} emphasis={!p.recapBlocking} busy={roster.busy} eventId={p.eventId} rowRef={rowRef}
            highlight={p.deepLinkAction === "rsvp"} onSignedIn={p.onSignedIn}
            onJoin={() => void join()} onDecline={() => void decline()} onLeave={() => askToLeave()}
          />

          {!viewer && !anonName && !adding && (
            <Button
              ref={addButtonRef} aria-controls="add-friend" aria-expanded={false} onClick={openAdd}
              sx={{ mt: 0.5, minHeight: 44, minWidth: 0, px: 0, justifyContent: "flex-start", borderRadius: 999, textTransform: "none", ...typo.label, color: "text.secondary", ...tappable }}
            >
              {t("ngAddJustName")}
            </Button>
          )}
          {!viewer && addPanel}

          {thatsYou && nameRow && (
            <Typography data-testid="thats-you" role="status" sx={{ mt: 1.5, ...typo.caption, textWrap: "pretty" }}>{t("ngThatsYou")}</Typography>
          )}

          {error && (
            <Alert severity="error" onClose={() => { roster.clearError(); invites.clearError(); removal.clearError(); }} sx={{ mt: 1.5 }}>{error}</Alert>
          )}
        </>
      )}

      {viewer && (
        <PaymentNudgeDialog
          eventId={event.id} open={nudgeOpen} onClose={() => setNudgeOpen(false)}
          onJoin={async () => { setNudgeOpen(false); await join(true); }}
        />
      )}

      <InviteShareDialog open={!!invites.share} name={invites.share?.name ?? ""} url={invites.share?.url ?? ""} onClose={invites.closeShare} />

      <ConfirmLeaveDialog
        open={!!removeConfirm} onClose={() => setRemoveConfirm(null)} context={removeConfirm?.guest ? "guest" : "organizer"} playerName={removeConfirm?.player.name ?? ""}
        benchEmptyAfter={removeConfirm?.benchEmptyAfter ?? false} within48h={removeConfirm?.within48h ?? false} busy={removeBusy}
        onConfirm={async () => {
          if (!removeConfirm) return;
          setRemoveBusy(true);
          try { await doRemove(removeConfirm.player); } finally { setRemoveBusy(false); setRemoveConfirm(null); }
        }}
      />

      <ConfirmLeaveDialog
        open={!!leaving} onClose={() => setLeaving(null)} context="self" playerName={leaving?.player.name ?? myRow?.name ?? viewer?.name ?? ""}
        benchEmptyAfter={leaving?.benchEmptyAfter ?? false} within48h={leaving?.within48h ?? false} busy={leaveBusy}
        onExited={focusRow}
        onConfirm={async () => {
          setLeaveBusy(true);
          try {
            // A linked row leaves through /leave, which also records "no". A row with only the viewer's name is taken off, never linked.
            if (leaving && !leaving.player.userId) await doRemove(leaving.player);
            else await roster.leave();
          } finally { setLeaveBusy(false); setLeaving(null); }
        }}
      />

      {/* Confirm before any reset POST: a 0-game tap destroys accumulated reads. */}
      <Dialog open={rerankConfirmFor !== null} onClose={() => setRerankConfirmFor(null)} maxWidth="xs" fullWidth>
        <DialogTitle>
          {(rerankConfirmFor?.gamesPlayed ?? 0) > 0 ? t("knowPlayerRerankSeed") : t("knowPlayerResetSeed")}
        </DialogTitle>
        <DialogContent>
          {(rerankConfirmFor?.gamesPlayed ?? 0) > 0
            ? t("knowPlayerRerankConfirm", { name: rerankConfirmFor?.name ?? "" })
            : t("knowPlayerResetConfirm", { name: rerankConfirmFor?.name ?? "" })}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRerankConfirmFor(null)}>{t("cancel")}</Button>
          <Button
            color="error" variant="contained"
            onClick={() => { if (rerankConfirmFor) void requestRerank(rerankConfirmFor); }}
          >
            {(rerankConfirmFor?.gamesPlayed ?? 0) > 0 ? t("knowPlayerRerankSeed") : t("knowPlayerResetSeed")}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Organizer-requested re-rank: the deck for this player, co-players vote too. */}
      <Dialog open={rerankFor !== null} onClose={() => setRerankFor(null)} maxWidth="xs" fullWidth>
        <DialogTitle>{t("knowPlayerRankButton")}</DialogTitle>
        <DialogContent>
          {rerankFor && (
            <KnowPlayerCard
              eventId={p.eventId}
              preferredCandidateName={rerankFor}
              onUnavailable={() => setRerankFor(null)}
            />
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRerankFor(null)}>{t("done")}</Button>
        </DialogActions>
      </Dialog>
    </PageSection>

    {phase !== "signupsSoon" && (
      <Box data-area="roster" data-testid="roster-area" sx={rosterArea}>
        {event.maxPlayers > 0 && !hasTeams && (
          <PageSection gap="nested" aria-labelledby="lineup-heading" data-testid="lineup">
            <SectionHead id="lineup-heading" title={t("lineupHeading")} end={<LineupCount n={active.length} max={event.maxPlayers} />} />
            {active.length === 0
              ? <Typography data-testid="lineup-empty" sx={{ ...typo.caption, color: "text.secondary", textWrap: "pretty" }}>{t("ngLineupEmpty")}</Typography>
              : <RosterRows players={active} testId="lineup-list" ariaLabelledBy="lineup-heading" {...rows} />}
          </PageSection>
        )}

        <TeamsBlock
          event={event} perms={perms} viewer={viewer} refetch={p.refetch} notify={p.notify} count={active.length}
          adminActions={active.length > 0 ? (
            <Button href={`/events/${p.eventId}/lineup`} sx={{ minHeight: 48, px: 1.5, textTransform: "none", ...typo.label, color: "text.secondary", borderRadius: 999, ...tappable }}>
              {t("menuManageLineup")}
            </Button>
          ) : undefined}
          rowOptions={{
            canPress: (name) => { const pl = event.players.find((x) => x.name === name); return !!pl && canPress(pl); },
            selected: selection?.name ?? null,
            onPress: (name) => { const pl = event.players.find((x) => x.name === name); if (pl) select(pl); },
            render: (name) => (selectedPlayer?.name === name ? optionsFor(selectedPlayer) : null),
          }}
        >
          {event.maxPlayers > 0 && (
            <Box sx={{ mt: viewer ? 3 : 2 }}>
              {viewer && (adding ? addPanel : <AddCapsule ref={addButtonRef} spotsLeft={spotsLeft} onOpen={openAdd} />)}
              {!hasTeams && spotsLeft > 0 && (
                <Typography data-testid="auto-draw-note" sx={{ mt: viewer ? 1.5 : 0, ...typo.caption, color: "text.secondary", textWrap: "pretty" }}>{t("ngAutoDraw")}</Typography>
              )}
            </Box>
          )}
          {undrawn.length > 0 && (
            <Box component="section" aria-labelledby="undrawn-heading" data-testid="undrawn" sx={{ mt: 3 }}>
              <SectionHead id="undrawn-heading" title={t("ngNotDrawn")} />
              <RosterRows players={undrawn} numbered={false} ariaLabelledBy="undrawn-heading" {...rows} />
            </Box>
          )}
          {waiting.length > 0 && <BenchList players={waiting} rows={rows} />}
          <WaitingRow
            invited={event.invited ?? []} declined={event.declined ?? []} canManage={perms.canManageInvites}
            resendingId={invites.resendingId} retractingId={invites.retractingId} onResend={invites.resend} onRetract={invites.retract}
          />
          {removal.undo && <UndoToast message={t("undoRemoveDesc", { name: removal.undo.name })} onUndo={() => void removal.runUndo()} onDismiss={removal.dismissUndo} />}
        </TeamsBlock>
      </Box>
    )}
    </>
  );
}
