/* eslint-disable @eslint-react/purity -- React Compiler hint, not a bug. Reading the clock during render is how "has the game ended" is decided. */
import { useEffect, useRef, useState } from "react";
import { Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, List, ListItemButton, ListItemText, Tooltip, Typography, useMediaQuery, useTheme } from "@mui/material";
import EditIcon from "@mui/icons-material/Edit";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import { useLocale } from "~/lib/useT";
import { googleCalendarUrl } from "~/lib/calendar";
import { isGameEnded } from "~/lib/gameStatus";
import { useLargeText } from "./story/useLargeText";
import { menuGroups } from "~/lib/eventHeader";
import type { EventData, Player } from "./types";
import { MyNotificationsDialog } from "./MyNotificationsDialog";
import { SignInModal } from "../SignInModal";
import { EventEditForm, type EditField, type EventEdits } from "./story/EventEditForm";
import { EventInfoLines } from "./story/EventInfoLines";
import { EventMenuSheet } from "./story/EventMenuSheet";
import { FollowButton, useFollow } from "./story/FollowToggle";
import { HeaderToast, useHeaderToasts } from "./story/HeaderToast";
import { ShareButton } from "./story/ShareButton";
import { iconAction, tappable } from "./story/styles";
import { typo } from "./story/typeScale";

const MENU_ID = "event-menu";
const EDIT_ID = "event-edit-form";

interface Props {
  eventId: string;
  event: EventData;
  sport: string;
  gameDate: Date;
  /** Owner or event admin. */
  canEditSettings: boolean;
  /** The event's owner, who alone may hand the game over. */
  isOwner: boolean;
  isAuthenticated: boolean;
  isOwnerless: boolean;
  hasTeams: boolean;
  gameStatus?: string | null;
  /** The organizer's share token, carried so subpages keep the Event page's access. */
  inviteToken?: string | null;
  onSaveTitle: (title: string) => Promise<void>;
  onSaveLocation: (location: string) => Promise<void>;
  onSaveDateTime: (dateTime: string, timezone: string) => Promise<void>;
  onSaveSport: (sport: string) => Promise<void>;
  /** Rejects when the server says no, so the header can say so. */
  onClaimOwnership: () => Promise<void>;
  onTransferOwnership: (targetUserId: string) => Promise<void>;
  onCancelGame: () => void;
  /** After an in-place sign-in from "Sign in to follow". */
  onSignedIn?: () => void;
}

/**
 * The top of the event page, flat on the page background: the title with its actions in one row (Edit for an admin, Share,
 * Follow, More), and where it is (one place link). Nothing else: it never says WHEN, how long, how often or how much — the
 * Next game lockup owns those, once. Everything else lives in the ⋮ sheet, which repeats Follow and Edit.
 */
export function EventHeader({
  eventId, event, sport, gameDate, canEditSettings, isOwner, isAuthenticated, isOwnerless, hasTeams, gameStatus, inviteToken,
  onSaveTitle, onSaveLocation, onSaveDateTime, onSaveSport, onClaimOwnership, onTransferOwnership, onCancelGame, onSignedIn,
}: Props) {
  const { t } = useLocale();
  const isMobile = useMediaQuery(useTheme().breakpoints.down("sm"));
  const [editing, setEditing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [claimFailed, setClaimFailed] = useState(false);
  const [signInOpen, setSignInOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferTo, setTransferTo] = useState<Player | null>(null);
  const [transferBusy, setTransferBusy] = useState(false);
  const [transferFailed, setTransferFailed] = useState(false);
  const { queue, push: setToast, next } = useHeaderToasts();
  const pencilRef = useRef<HTMLButtonElement>(null);
  const wasEditingRef = useRef(false);

  // Back to the pencilRef when the form closes, so a keyboard user does not lose their place.
  useEffect(() => {
    if (wasEditingRef.current && !editing) pencilRef.current?.focus();
    wasEditingRef.current = editing;
  }, [editing]);

  // Close only once the server has said yes. A refused field keeps the form (and the draft) open.
  const submit = async (e: EventEdits): Promise<EditField[]> => {
    const jobs: [EditField, Promise<void> | false][] = [
      ["title", e.title !== undefined && onSaveTitle(e.title)],
      ["location", e.location !== undefined && onSaveLocation(e.location)],
      ["dateTime", !!e.dateTime && onSaveDateTime(e.dateTime.value, e.dateTime.timezone)],
      ["sport", !!e.sport && onSaveSport(e.sport)],
    ];
    const results = await Promise.allSettled(jobs.map(([, job]) => job || Promise.resolve()));
    const refused = jobs.filter((_, i) => results[i].status === "rejected").map(([field]) => field);
    if (refused.length === 0) {
      setEditing(false);
      setToast(t("saved"));
    }
    return refused;
  };

  const claim = async () => {
    if (claiming) return;
    setClaiming(true);
    setClaimFailed(false);
    try {
      await onClaimOwnership();
      setToast(t("claimedToast"));
    } catch {
      setClaimFailed(true);
    } finally {
      setClaiming(false);
    }
  };

  const cancelled = gameStatus === "cancelled";
  const canFollow = !cancelled;
  const gameEnded = isGameEnded(event.dateTime, event.durationMinutes ?? 60);
  const transferCandidates = event.players.filter((p) => !!p.userId && p.userId !== event.ownerId);
  const closeTransfer = () => { setTransferOpen(false); setTransferTo(null); setTransferFailed(false); };
  const handOver = async () => {
    if (!transferTo?.userId || transferBusy) return;
    setTransferBusy(true);
    setTransferFailed(false);
    try {
      await onTransferOwnership(transferTo.userId);
      closeTransfer();
    } catch {
      setTransferFailed(true);
    } finally {
      setTransferBusy(false);
    }
  };
  const groups = menuGroups({
    canEdit: canEditSettings, isOwner, isOwnerless, isAuthenticated,
    ratingsOn: event.eloEnabled ?? true,
    calendarOpen: !cancelled && !gameEnded,
    showAttendance: gameDate < new Date() || !!event.isRecurring,
    canWatch: isMobile && hasTeams,
    isCancelled: cancelled, canFollow,
    paymentsReachable: isAuthenticated || (isOwnerless && !event.isPublic),
  });
  const googleCalendarHref = googleCalendarUrl({
    id: eventId, title: event.title, location: event.location, dateTime: gameDate,
    url: typeof window !== "undefined" ? window.location.href : undefined,
    recurrence: event.isRecurring && event.recurrenceRule ? JSON.parse(event.recurrenceRule) : undefined,
  });

  const largeText = useLargeText();
  const follow = useFollow(eventId, isAuthenticated && canFollow, setToast);
  const callbackURL = typeof window !== "undefined" ? window.location.pathname : `/events/${eventId}`;

  return (
    <Box component="header">
      <Box sx={{ display: "flex", alignItems: "flex-start", flexWrap: "wrap", columnGap: 1, rowGap: 0 }}>
        <Box sx={{ flex: "1 1 10rem", minWidth: 0, minHeight: 44, display: "flex", alignItems: "center", py: 0.5 }}>
          <Typography
            component="h1" title={event.title}
            sx={{
              ...typo.title, m: 0,
              overflowWrap: "anywhere", textWrap: "balance",
              // Three lines at most; the whole title is in the edit form and the tooltip. Not for large text: it is shown whole.
              ...(largeText ? {} : { display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: 3, overflow: "hidden" }),
            }}
          >
            {event.title}
          </Typography>
        </Box>
        {/* The icons' glyphs, not their 44px boxes, line up with the page edge. */}
        {/* From md the title has the column to itself and the actions are a row of their own under it, flush left. */}
        <Box sx={{ display: "flex", flexShrink: 0, ml: { xs: "auto", md: -1.25 }, mr: { xs: -1.25, md: 0 }, flexBasis: { md: "100%" } }}>
          {canEditSettings && (
            <Tooltip title={t("editDateTime")}>
              <IconButton
                ref={pencilRef} aria-label={t("editDateTime")} aria-expanded={editing} aria-controls={editing ? EDIT_ID : undefined}
                onClick={() => setEditing((v) => !v)} sx={iconAction}
              >
                <EditIcon />
              </IconButton>
            </Tooltip>
          )}
          {!cancelled && (
            <ShareButton
              title={event.title} dateTime={gameDate} timezone={event.timezone} location={event.location}
              maxPlayers={event.maxPlayers} playerCount={event.players.length} onToast={setToast}
            />
          )}
          {canFollow && <FollowButton follow={isAuthenticated ? follow : null} onSignIn={() => setSignInOpen(true)} />}
          <Tooltip title={t("moreActions")}>
            <Button
              aria-label={t("moreActions")} aria-haspopup="dialog" aria-expanded={menuOpen} aria-controls={menuOpen ? MENU_ID : undefined}
              onClick={() => setMenuOpen(true)}
              sx={{ ...iconAction, minWidth: 44, px: { xs: 0, md: 1.5 }, width: { xs: 44, md: "auto" }, gap: 0.5, borderRadius: { xs: "50%", md: 999 }, textTransform: "none", ...typo.label }}
            >
              <MoreVertIcon />
              <Box component="span" sx={{ display: { xs: "none", md: "inline" } }}>{t("moreActions")}</Box>
            </Button>
          </Tooltip>
        </Box>
      </Box>

      {event.archivedAt && <Chip label={t("archivedBadge")} size="small" variant="outlined" sx={{ mt: 0.5 }} />}

      {editing
        ? <EventEditForm event={event} sport={sport} onSave={submit} onCancel={() => setEditing(false)} />
        : (
          <EventInfoLines event={event} canEdit={canEditSettings} onAddLocation={() => setEditing(true)} />
        )}

      {isAuthenticated && isOwnerless && (
        <Box sx={{ mt: 1 }}>
          <Chip
            label={t("claimThisGame")} color="primary" variant="outlined" clickable disabled={claiming} onClick={claim}
            sx={{ height: 44, borderRadius: 999, ...typo.label, ...tappable }}
          />
          {claimFailed && <Typography role="alert" sx={{ mt: 0.5, color: "error.main", ...typo.caption }}>{t("claimFailed")}</Typography>}
        </Box>
      )}

      <EventMenuSheet
        open={menuOpen} onClose={() => setMenuOpen(false)} groups={groups} eventId={eventId} menuId={MENU_ID}
        owner={event.ownerId && event.ownerName ? { id: event.ownerId, name: event.ownerName } : null}
        googleCalendarHref={googleCalendarHref} inviteToken={inviteToken} onCancelGame={onCancelGame} onOpenNotifications={() => setNotificationsOpen(true)}
        following={isAuthenticated ? follow.following : null}
        onFollow={isAuthenticated ? () => void follow.toggle() : () => setSignInOpen(true)} onEdit={() => setEditing(true)}
        onTransfer={() => setTransferOpen(true)}
      />
      <Dialog open={transferOpen} onClose={() => { if (!transferBusy) closeTransfer(); }} aria-labelledby="transfer-title">
        <DialogTitle id="transfer-title">{t("transferOwnership")}</DialogTitle>
        <DialogContent>
          {transferTo ? (
            <>
              <Typography sx={{ fontWeight: 700 }}>{transferTo.name}</Typography>
              <Typography color="text.secondary">{t("transferOwnershipDesc")}</Typography>
            </>
          ) : (
            <>
              <Typography color="text.secondary" sx={{ mb: 1 }}>{t("transferOwnershipDesc")}</Typography>
              {transferCandidates.length > 0 && (
                <List>
                  {transferCandidates.map((p) => (
                    <ListItemButton key={p.id} onClick={() => { setTransferTo(p); setTransferFailed(false); }}>
                      <ListItemText primary={p.name} />
                    </ListItemButton>
                  ))}
                </List>
              )}
            </>
          )}
          {transferFailed && <Typography role="alert" sx={{ mt: 1, color: "error.main" }}>{t("somethingWentWrong")}</Typography>}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { if (transferTo) { setTransferTo(null); setTransferFailed(false); } else closeTransfer(); }} disabled={transferBusy}>
            {t("cancel")}
          </Button>
          {transferTo && <Button onClick={handOver} disabled={transferBusy}>{t("transferOwnership")}</Button>}
        </DialogActions>
      </Dialog>
      <SignInModal open={signInOpen} onClose={() => setSignInOpen(false)} callbackURL={callbackURL} onSuccess={() => { setSignInOpen(false); onSignedIn?.(); }} />
      <MyNotificationsDialog eventId={eventId} open={notificationsOpen} onClose={() => setNotificationsOpen(false)} />
      <HeaderToast queue={queue} onDone={next} />
    </Box>
  );
}
