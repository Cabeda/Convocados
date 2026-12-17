import type { APIRoute } from "astro";
import { prisma } from "../../../../lib/db.server";
import { advanceDueRecurringEvent } from "../../../../lib/advanceOccurrence.server";
import { getSession, checkEventAdmin } from "../../../../lib/auth.helpers.server";
import { checkAccess } from "../../../../lib/eventAccess";
import { computePostGameStatus } from "../../../../lib/postgame.server";
import { findActiveSeason, findCompetitionLock } from "../../../../lib/seasonSetup.server";
import { hasRecappableGame } from "../../../../lib/eventStory";
import { activeParticipantsWhere } from "../../../../lib/activeParticipants.server";
import { hasValidInviteToken } from "../../../../lib/invite.server";
import { isBannedFromEvent } from "../../../../lib/eventAuthz.server";
import { teamBalanceView } from "../../../../lib/teamBalance";

export const GET: APIRoute = async ({ params, request }) => {
  const event = await prisma.event.findUnique({
    where: { id: params.id },
    include: {
      players: { where: { archivedAt: null }, orderBy: [{ order: "asc" }, { createdAt: "asc" }], include: { user: { select: { image: true } } } },
      teamResults: { include: { members: { orderBy: { order: "asc" } } } },
      owner: { select: { id: true, name: true } },
    },
  });

  if (!event) return Response.json({ error: "Not found." }, { status: 404 });

  // ── Access control ──────────────────────────────────────────────────────
  if (event.accessPassword) {
    const session = await getSession(request);
    const isInvited = session?.user
      ? (await prisma.eventInvite.count({ where: { eventId: event.id, userId: session.user.id } })) > 0
      : false;
    const isEventAdmin = session?.user
      ? await checkEventAdmin(event.id, session.user.id)
      : false;

    // Invite link bypass: a valid PlayerInvite token for this event unlocks the
    // page, so an organizer can share the event link with ?inviteToken=xxx to
    // skip the password and the EventPage shows an Accept/Decline banner.
    const inviteTokenValid = await hasValidInviteToken(request, event.id);

    const access = checkAccess({
      eventOwnerId: event.ownerId,
      accessPassword: event.accessPassword,
      requestUserId: session?.user?.id ?? null,
      cookieHeader: request.headers.get("cookie"),
      eventId: event.id,
      isInvited: isInvited || isEventAdmin || inviteTokenValid,
    });

    if (!access.granted) {
      return Response.json({
        locked: true,
        id: event.id,
        title: event.title,
        hasPassword: true,
      });
    }
  }

  let wasReset = false;

  // Lazy recurrence reset — the CAS advance lives in advanceDueRecurringEvent,
  // shared with the cron sweep (issue #1176) so visits aren't the only trigger.
  const advance = await advanceDueRecurringEvent(event);
  if (advance !== "not-due") {
    if (advance === "advanced") wasReset = true;
    // Reload so the response reflects the new occurrence — also when a
    // concurrent caller won the CAS (state already moved under us).
    const fresh = await prisma.event.findUnique({
      where: { id: event.id },
      include: {
        players: { where: { archivedAt: null }, orderBy: [{ order: "asc" }, { createdAt: "asc" }] },
        teamResults: { include: { members: { orderBy: { order: "asc" } } } },
      },
    });
    if (fresh) Object.assign(event, fresh);
  }

  // Check if current user is an admin of this event
  let isAdmin = false;
  if (request && event.ownerId) {
    try {
      const sessionForAdmin = await getSession(request);
      if (sessionForAdmin?.user) {
        isAdmin = await checkEventAdmin(event.id, sessionForAdmin.user.id);
      }
    } catch { /* ignore — request may not have valid headers in tests */ }
  }

  // ADR 0016: read players from GameParticipant+EventPlayer when currentGameId is set
  let playersPayload: any[];
  // Hoisted for the ADR 0025 invited/declined gating below (separate if-block).
  let pendingParticipants: Array<{ eventPlayer: { id: string; name: string; userId: string | null; invitationOptOutAt: Date | null; eventId: string }; order: number; createdAt: Date; status: string }> = [];
  let playersByName = new Map<string, string | null>();
  let imageByUserId = new Map<string, string | null>();
  if (event.currentGameId) {
    // Use shared helper for active roster (status != pending) and a parallel
    // query for pending ghosts (ADR 0025). Single where shape kept in one place (#803).
    const [activeParticipants, pendingRows, autoRsvps] = await Promise.all([
      prisma.gameParticipant.findMany({
        where: activeParticipantsWhere(event.currentGameId),
        include: { eventPlayer: true },
        orderBy: [{ order: "asc" }, { createdAt: "asc" }],
      }),
      prisma.gameParticipant.findMany({
        where: { gameId: event.currentGameId, archivedAt: null, status: "pending" },
        include: { eventPlayer: true },
        orderBy: [{ order: "asc" }, { createdAt: "asc" }],
      }),
      // ADR 0018: applyAutoConfirm writes exactly this row — status "yes" with
      // null respondedAt/respondedByUserId. Every explicit RSVP write stamps
      // respondedAt, so this one predicate separates assumed from answered
      // attendance without a new column or a write-path change.
      prisma.rsvp.findMany({
        where: { gameId: event.currentGameId, status: "yes", respondedAt: null },
        select: { eventPlayerId: true },
      }),
    ]);
    const autoConfirmedEpIds = new Set(autoRsvps.map((r) => r.eventPlayerId));
    pendingParticipants = pendingRows;
    const participants = [...activeParticipants, ...pendingRows].sort(
      (a, b) => a.order - b.order || a.createdAt.getTime() - b.createdAt.getTime(),
    );

    // ponytail: EventPlayer.userId may be stale (null) if the player rejoined
    // after a reset and the upsert didn't update it. Fall back to the event-level
    // Player.userId which is the authoritative link.
    playersByName = new Map(
      event.players
        .filter((p) => p.userId)
        .map((p) => [p.name, p.userId]),
    );

    // EventPlayer has no Prisma relation to User, so resolve profile images in
    // one batch query keyed by the resolved userId (account-linked identity).
    const linkedUserIds = [...new Set(participants.map((gp) => gp.eventPlayer.userId ?? playersByName.get(gp.eventPlayer.name)))].filter((u): u is string => !!u);
    const linkedUsers = linkedUserIds.length
      ? await prisma.user.findMany({ where: { id: { in: linkedUserIds } }, select: { id: true, image: true } })
      : [];
    imageByUserId = new Map(linkedUsers.map((u) => [u.id, u.image]));

    playersPayload = activeParticipants.map((gp) => {
      const userId = gp.eventPlayer.userId ?? playersByName.get(gp.eventPlayer.name) ?? null;
      return {
        id: gp.eventPlayer.id,
        name: gp.eventPlayer.name,
        position: gp.eventPlayer.position,
        order: gp.order,
        eventId: gp.eventPlayer.eventId,
        userId,
        image: userId ? (imageByUserId.get(userId) ?? null) : null,
        createdAt: gp.createdAt.toISOString(),
        invitationOptOutAt: gp.eventPlayer.invitationOptOutAt?.toISOString() ?? null,
        autoConfirmed: autoConfirmedEpIds.has(gp.eventPlayer.id),
      };
    });
  } else {
    // No current game means no current-game RSVP to auto-confirm against.
    playersPayload = event.players.map(({ user, ...p }) => ({
      ...p,
      userId: p.userId ?? null,
      image: user?.image ?? null,
      createdAt: p.createdAt.toISOString(),
      invitationOptOutAt: null,
      autoConfirmed: false,
    }));
  }

  // ADR 0016: include current game status and live score for the UI
  let gameStatus: string | null = null;
  let gameScoreOne: number | null = null;
  let gameScoreTwo: number | null = null;
  if (event.currentGameId) {
    const currentGame = await prisma.game.findUnique({
      where: { id: event.currentGameId },
      select: { status: true, scoreOne: true, scoreTwo: true },
    });
    gameStatus = currentGame?.status ?? null;
    gameScoreOne = currentGame?.scoreOne ?? null;
    gameScoreTwo = currentGame?.scoreTwo ?? null;
  }

  // ADR 0025: declined roster (rsvp=no on the current game) + pending invitees —
  // both read-only, visible to participants + owner + admins only (plus the
  // invitee's own pending entry). Anonymous/followers get [].
  let declined: Array<{ id: string; name: string; userId: string | null; image: string | null }> = [];
  let invited: Array<{
    id: string;
    name: string;
    userId: string | null;
    image: string | null;
    channels: { email: boolean; webPush: boolean; appPush: boolean };
    notifiedAt: string | null;
  }> = [];
  if (event.currentGameId) {
    const sessionForViewer = await getSession(request).catch(() => null);
    const viewerId = sessionForViewer?.user?.id ?? null;

    let viewerIsParticipant = false;
    let viewerIsAdmin = false;
    let viewerHasPendingHere = false;
    if (viewerId) {
      viewerIsParticipant = playersPayload.some((p) => p.userId === viewerId)
        || pendingParticipants.some((gp) => (gp.eventPlayer.userId ?? playersByName.get(gp.eventPlayer.name)) === viewerId);
      if (event.ownerId === viewerId) {
        viewerIsAdmin = true;
      } else {
        try {
          const isAdminResult = await checkEventAdmin(event.id, viewerId);
          viewerIsAdmin = isAdminResult === true;
        } catch {
          viewerIsAdmin = false;
        }
      }
      viewerHasPendingHere = pendingParticipants.some((gp) => (gp.eventPlayer.userId ?? playersByName.get(gp.eventPlayer.name)) === viewerId);
    }
    const viewerSeesRosterExtras = !!viewerId && (viewerIsParticipant || viewerIsAdmin);

    if (viewerSeesRosterExtras) {
      const declinedRsvps = await prisma.rsvp.findMany({
        where: { gameId: event.currentGameId, status: "no" },
        select: { eventPlayerId: true },
      });
      if (declinedRsvps.length > 0) {
        const declinedEps = await prisma.eventPlayer.findMany({
          where: { id: { in: declinedRsvps.map((r) => r.eventPlayerId) } },
          select: { id: true, name: true, userId: true },
        });
        const declinedUserIds = declinedEps.map((e) => e.userId).filter((u): u is string => !!u);
        const declinedUsers = declinedUserIds.length
          ? await prisma.user.findMany({ where: { id: { in: declinedUserIds } }, select: { id: true, image: true } })
          : [];
        const declinedImageByUserId = new Map(declinedUsers.map((u) => [u.id, u.image]));
        declined = declinedEps.map((e) => ({
          id: e.id,
          name: e.name,
          userId: e.userId,
          image: e.userId ? (declinedImageByUserId.get(e.userId) ?? null) : null,
        }));
      }
    }

    // The invitee's own pending entry is always visible to them.
    if (viewerId && (viewerSeesRosterExtras || viewerHasPendingHere)) {
      const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "convocados.cabeda.dev";
      const proto = request.headers.get("x-forwarded-proto") ?? "https";
      const origin = `${proto}://${host}`;
      // ADR 0025 follow-up: attach the persisted per-invite delivery channels
      // (email / web push / app push) + last-notified time so admins can see
      // how an invite was sent and when a resend becomes available.
      const pendingInviteRows = await prisma.playerInvite.findMany({
        where: { gameId: event.currentGameId, status: "pending" },
        select: {
          id: true,
          eventPlayerId: true,
          token: true,
          notifiedAt: true,
          sentViaEmail: true,
          sentViaWebPush: true,
          sentViaAppPush: true,
        },
      });
      const inviteByEventPlayerId = new Map(pendingInviteRows.map((pi) => [pi.eventPlayerId, pi]));
      // Invariant heal (ADR 0025): a pending GameParticipant without a pending
      // PlayerInvite is an orphan ghost left by expiry/merge/retract races.
      // Delete it instead of rendering an "Invited" chip with a null inviteId
      // that can never be retracted ("Invite not found or no longer pending.").
      const orphanEpIds = pendingParticipants
        .filter((gp) => !inviteByEventPlayerId.has(gp.eventPlayer.id))
        .map((gp) => gp.eventPlayer.id);
      if (orphanEpIds.length > 0) {
        await prisma.gameParticipant
          .deleteMany({ where: { gameId: event.currentGameId, eventPlayerId: { in: orphanEpIds }, status: "pending" } })
          .catch(() => {});
      }
      invited = pendingParticipants
        .filter((gp) => inviteByEventPlayerId.has(gp.eventPlayer.id))
        .map((gp) => {
        const userId = gp.eventPlayer.userId ?? playersByName.get(gp.eventPlayer.name) ?? null;
        const pi = inviteByEventPlayerId.get(gp.eventPlayer.id);
        return {
          id: gp.eventPlayer.id,
          inviteId: pi?.id ?? null,
          inviteUrl: pi?.token ? `${origin}/invite/${pi.token}` : null,
          name: gp.eventPlayer.name,
          userId,
          image: userId ? (imageByUserId.get(userId) ?? null) : null,
          channels: {
            email: pi?.sentViaEmail ?? false,
            webPush: pi?.sentViaWebPush ?? false,
            appPush: pi?.sentViaAppPush ?? false,
          },
          notifiedAt: pi?.notifiedAt?.toISOString() ?? null,
        };
      });
    }
  }

  // ADR 0016: filter teamResults to only include members in the current game's player list.
  // After a recurrence reset, old team members linger in TeamResult but the player list
  // is now game-scoped via GameParticipant. Only show team members who are active players.
  // Teams that end up with no active members are dropped entirely: a Teams section with
  // empty rosters is never meaningful, and UIs use this array to decide whether teams exist.
  const activePlayerNames = new Set(playersPayload.map((p: { name: string }) => p.name));
  const filteredTeamResults = event.teamResults
    .map((tr) => ({
      ...tr,
      members: tr.members.filter((m) => activePlayerNames.has(m.name)),
    }))
    .filter((tr) => tr.members.length > 0);

  const viewerSession = await getSession(request).catch(() => null);
  // Owner ban: the banned viewer still reads the event, but the page must not
  // offer them a join that every roster-entry path will refuse.
  const viewerBannedFromEvent = viewerSession?.user
    ? await isBannedFromEvent(event.id, viewerSession.user.id)
    : false;
  // How even the drawn teams are, as each side's win chance. It carries no
  // single player's rating, so `hideEloInTeams` (per-player numbers) does not
  // apply; it is competitive data, so players see it only when the event shows
  // competitive data. Organizers always see it. Gated here, not in the UI,
  // because this payload is public.
  const viewerManages = isAdmin || (!!event.ownerId && viewerSession?.user?.id === event.ownerId);
  let teamBalance = null;
  if (event.eloEnabled && filteredTeamResults.length === 2 && (event.showCompetitiveData || viewerManages)) {
    const names = filteredTeamResults.flatMap((tr) => tr.members.map((m) => m.name));
    const rows = await prisma.playerRating.findMany({ where: { eventId: event.id, name: { in: names } }, select: { name: true, rating: true } });
    teamBalance = teamBalanceView(filteredTeamResults, new Map(rows.map((r) => [r.name, r.rating])));
  }

  // Games played per roster name, so organizer-only affordances (the re-rank
  // entry) can gate on the window the server enforces. Counts only — never
  // ratings — and only where competitive data or management already shows.
  if (event.eloEnabled && (event.showCompetitiveData || viewerManages)) {
    const gpRows = await prisma.playerRating.findMany({
      where: { eventId: event.id, name: { in: playersPayload.map((p) => p.name) } },
      select: { name: true, gamesPlayed: true },
    });
    const gpByName = new Map(gpRows.map((r) => [r.name, r.gamesPlayed]));
    playersPayload = playersPayload.map((p) => ({ ...p, gamesPlayed: gpByName.get(p.name) ?? 0 }));
  }

  // Post-game wrap-up status rides the initial payload so the UI can decide
  // whether to render the post-game banner without flashing it and hiding it
  // after a client-side fetch resolves. Only computed for authenticated
  // viewers — anonymous visitors never see the banner (isParticipant=false),
  // so the extra queries would be wasted on every public/crawler request.
  const postGameStatus = viewerSession?.user
    ? await computePostGameStatus(params.id!, request)
    : null;

  // The Season whose period contains today, for everyone (signed out too): the post-game
  // recap's Ranking tile opens it instead of the Skill Rating page.
  const activeSeason = await findActiveSeason(event.id);

  // The Season that locks competition settings (active or under review) — surfaced so the
  // settings screens disable the switch instead of letting the organizer find the 409.
  const competitionLock = await findCompetitionLock(event.id);

  // Whether a last game exists to recap, for everyone (signed out too): the page reserves the recap's
  // place only when there is one, so a brand-new weekly game does not jump when it turns out to have none.
  const latestHistory = await prisma.gameHistory.findFirst({
    where: { eventId: event.id }, orderBy: { dateTime: "desc" }, select: { status: true },
  });

  return Response.json({
    wasReset,
    ...event,
    hasLastGame: hasRecappableGame(latestHistory),
    postGameStatus,
    activeSeason,
    competitionLocked: !!competitionLock,
    teamResults: filteredTeamResults,
    teamBalance,
    gameId: event.currentGameId ?? null,
    gameStatus,
    gameScoreOne,
    gameScoreTwo,
    accessPassword: undefined, // never expose the hash
    hasPassword: !!event.accessPassword,
    ownerId: event.ownerId ?? null,
    ownerName: event.owner?.name ?? null,
    isAdmin,
    viewerBannedFromEvent,
    dateTime: event.dateTime.toISOString(),
    createdAt: event.createdAt.toISOString(),
    updatedAt: event.updatedAt.toISOString(),
    nextResetAt: event.nextResetAt?.toISOString() ?? null,
    archivedAt: event.archivedAt?.toISOString() ?? null,
    players: playersPayload,
    declined,
    invited,
  });
};
