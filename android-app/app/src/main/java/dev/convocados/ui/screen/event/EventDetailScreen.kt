package dev.convocados.ui.screen.event

import android.content.Context
import android.content.Intent
import android.Manifest
import android.os.Build
import android.provider.CalendarContract
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.AnimatedVisibilityScope
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.SharedTransitionScope
import androidx.compose.animation.fadeIn
import androidx.compose.animation.scaleIn
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material3.*
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.core.app.NotificationManagerCompat
import coil3.compose.SubcomposeAsyncImage
import com.google.accompanist.permissions.ExperimentalPermissionsApi
import com.google.accompanist.permissions.PermissionStatus
import com.google.accompanist.permissions.isGranted
import com.google.accompanist.permissions.rememberPermissionState
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.convocados.R
import dev.convocados.util.formatMoney
import dev.convocados.data.api.*
import dev.convocados.data.auth.TokenStore
import dev.convocados.data.datastore.SettingsStore
import dev.convocados.data.push.openNotificationSettings
import dev.convocados.data.push.shouldRequestNotificationPermission
import dev.convocados.data.repository.EventRepository
import dev.convocados.ui.components.InitialAvatar
import dev.convocados.ui.components.MatchEventItem
import dev.convocados.ui.components.MatchEventPlayer
import dev.convocados.ui.components.MatchEventsSection
import dev.convocados.ui.screen.history.TennisSetEditor
import dev.convocados.ui.screen.games.formatEventDateInTz
import dev.convocados.ui.screen.games.formatRelativeDate
import dev.convocados.ui.screen.games.sportEmoji
import dev.convocados.ui.screen.rankings.SeasonRankReveal
import dev.convocados.ui.screen.event.story.EventHeaderBar
import dev.convocados.ui.screen.event.story.EventHeaderUi
import dev.convocados.ui.screen.event.story.EventMenuSheet
import dev.convocados.ui.screen.event.story.AddCapsule
import dev.convocados.ui.screen.event.story.BenchList
import dev.convocados.ui.screen.event.story.EventRecap
import dev.convocados.ui.screen.event.story.SignedOutEntry
import dev.convocados.ui.screen.event.story.LineupHeader
import androidx.compose.ui.platform.LocalConfiguration
import dev.convocados.ui.screen.event.story.DrawRow
import dev.convocados.ui.screen.event.story.claimableRow
import dev.convocados.ui.screen.event.story.namesAfterRename
import dev.convocados.ui.screen.event.story.PAY_DEEP_LINK_WAIT_MS
import dev.convocados.ui.screen.event.story.PayDeepLinkStep
import dev.convocados.ui.screen.event.story.STAKES_DEBOUNCE_MS
import dev.convocados.ui.screen.event.story.payDeepLinkStep
import dev.convocados.ui.screen.event.story.StakesSheet
import dev.convocados.ui.screen.event.story.crewChips
import dev.convocados.ui.screen.event.story.crewMapFromLineup
import dev.convocados.ui.screen.event.story.liveContribution
import dev.convocados.ui.screen.event.story.liveCrewMembers
import dev.convocados.ui.screen.event.story.liveCrewRoundScore
import dev.convocados.ui.screen.event.story.scenarioAt
import dev.convocados.ui.screen.event.story.stakeMap
import dev.convocados.ui.screen.event.story.teamLabel
import dev.convocados.ui.screen.event.story.stakesLineups
import dev.convocados.ui.screen.event.story.PlayAgain
import dev.convocados.ui.screen.event.story.playAgainShown
import dev.convocados.ui.screen.event.story.playAgainView
import dev.convocados.ui.screen.event.story.weekdayOf
import dev.convocados.ui.screen.event.story.ManageLineupSheet
import dev.convocados.ui.screen.event.story.TeamsSection
import dev.convocados.ui.screen.event.story.WhoCollects
import dev.convocados.ui.screen.payments.PayerCardViewModel
import dev.convocados.ui.screen.seasons.PollWhileResumed
import dev.convocados.ui.screen.event.story.paymentDetailsUrl
import dev.convocados.ui.screen.event.story.TeamsUi
import dev.convocados.ui.screen.event.story.benchWithoutDrawn
import dev.convocados.ui.screen.event.story.showRatings
import dev.convocados.ui.screen.event.story.teamsBlockVisible
import dev.convocados.ui.screen.event.story.undrawnPlayers
import dev.convocados.ui.screen.event.story.viewerTeamIndex
import dev.convocados.util.normalizeForMatch
import dev.convocados.ui.screen.event.story.RemoveRule
import dev.convocados.ui.screen.event.story.RosterRows
import dev.convocados.ui.screen.event.story.UNDO_WINDOW_MS
import dev.convocados.ui.screen.event.story.WaitingRow
import dev.convocados.ui.screen.event.story.nextGameLabelShown
import dev.convocados.ui.screen.event.story.offersUndo
import dev.convocados.ui.screen.event.story.removeRule
import dev.convocados.ui.screen.event.story.splitRoster
import dev.convocados.ui.screen.event.story.waitingCounts
import dev.convocados.designsystem.StoryTextRole
import dev.convocados.ui.theme.MatchDaySurface
import dev.convocados.ui.theme.style
import kotlinx.coroutines.withTimeoutOrNull
import dev.convocados.ui.screen.event.story.JoinUi
import dev.convocados.ui.screen.event.story.LiveScore
import dev.convocados.ui.screen.event.story.NextGameHeader
import dev.convocados.ui.screen.event.story.NextGameUi
import dev.convocados.ui.screen.event.story.isSetsScoringSport
import dev.convocados.ui.screen.event.story.RsvpRow
import dev.convocados.ui.screen.event.story.canViewPrice
import dev.convocados.ui.screen.event.story.canEditEvent
import dev.convocados.ui.screen.event.story.showsGuestAdd
import dev.convocados.ui.screen.event.story.showsGuestEntry
import dev.convocados.ui.screen.event.story.perPlayerShare
import dev.convocados.ui.screen.event.story.rememberNextGameClock
import dev.convocados.ui.screen.event.story.repeatLabelOf
import dev.convocados.ui.screen.event.story.rsvpView
import dev.convocados.ui.screen.event.story.MenuInput
import dev.convocados.ui.screen.event.story.MenuItemId
import dev.convocados.ui.screen.event.story.MenuOwner
import dev.convocados.ui.screen.event.story.NextGamePhase
import dev.convocados.ui.screen.event.story.mapsUri
import dev.convocados.ui.screen.event.story.menuGroups
import dev.convocados.ui.screen.event.story.without
import dev.convocados.ui.screen.event.story.nextGamePhaseOf
import dev.convocados.ui.screen.event.story.reorderedIds
import dev.convocados.ui.screen.event.story.rosterOpen
import dev.convocados.ui.screen.event.story.shouldCloseManageSheet
import dev.convocados.ui.screen.event.story.showErrorAsSnackbar
import dev.convocados.ui.theme.expressiveMotion
import dev.convocados.ui.theme.expressiveTokens
import dev.convocados.util.buildRankExplainerUrl
import dev.convocados.util.findSelfRosterRow
import dev.convocados.util.openInCustomTab
import dev.convocados.designsystem.ExpressiveMotion
import dev.convocados.designsystem.ExpressiveSemanticRole
import java.time.Duration
import java.time.Instant
import javax.inject.Inject
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json

/** Web `EventPage` re-reads the event every 10s while visible; the phone matches that cadence for the live score. */
private const val LIVE_SCORE_POLL_MS = 10_000L

data class EventScreenState(
    val loading: Boolean = true,
    val refreshing: Boolean = false,
    val event: EventDetail? = null,
    val history: List<GameHistory> = emptyList(),
    val liveScore: LiveScore? = null,
    val historyHasMore: Boolean = false,
    val historyCursor: String? = null,
    val knownPlayers: List<KnownPlayer> = emptyList(),
    val postGame: PostGameStatus? = null,
    // Local, editable copy of the PAST game's payment snapshot for the
    // post-game banner. Initialized from postGame.paymentsSnapshot; toggled
    // locally, then saved to the GameHistory entry. Null until status loads.
    val postGamePayments: List<PaymentSnapshotEntry>? = null,
    val postGamePaymentsDirty: Boolean = false,
    val postGameSaving: Boolean = false,
    val error: String? = null,
    // Raw result of the last refresh attempt. Display flags (isStale /
    // loadFailed) are derived against actual cache presence in the state
    // combine, so they never race the Room flow.
    val refreshFailed: Boolean = false,
    // Offline-first: refresh failed but cached data is on screen — content
    // may be outdated. Drives the "offline" banner.
    val isStale: Boolean = false,
    // Epoch millis of the last successful refresh. The quiet offline line names
    // this time, and a failed refresh never moves it.
    val lastSyncedAt: Long? = null,
    // The refresh failed AND nothing was ever cached — full error page.
    val loadFailed: Boolean = false,
    val locked: Boolean = false,
    val undoData: UndoData? = null,
    val teamMoveUndo: TeamMoveUndo? = null,
    val teamMoveAnimation: TeamMoveAnimation? = null,
    val teamShuffleAnimation: Boolean = false,
    val teamRatings: Map<String, Int>? = null,
    /** "What's at stake" for the drawn lineups; null when there is no Season for this viewer or nothing left to project. */
    val stakes: StakesPreview? = null,
    val stakesScenario: Int = 0,
    /** The signed-in viewer's own answer for the next game (`yes`, `no`, `maybe`), or null. */
    val myRsvp: String? = null,
    /** The order before "Reset order", offered back for a minute; null when there is nothing to undo. */
    val resetUndo: List<String>? = null,
    val teamViewMode: TeamViewMode = TeamViewMode.List,
    val isFollowing: Boolean = false,
    val isPlayer: Boolean = false,
    val isAdmin: Boolean = false,
    val mutePlayerActivity: Boolean? = null,
    val muteReminders: Boolean? = null,
    val mutePostGame: Boolean? = null,
    val muteEventDetails: Boolean? = null,
    /** ADR 0025: per-event invite opt-out (EventPlayer.invitationOptOutAt). */
    val inviteOptedOut: Boolean = false,
    val showNotificationSheet: Boolean = false,
    // Payment nudge
    val balance: BalanceResponse? = null,
    val paymentGateBlocked: Boolean = false,
    val showPaymentNudge: Boolean = false,
    // Contact-pick auto-add
    val addedPlayerName: String? = null,
    // ADR 0025: pending-invite resend (owner/admin) — inviteId in flight for the
    // button spinner; notice drives a snackbar (cooldownSeconds non-null = 429).
    val resendingInviteId: String? = null,
    val resendNotice: InviteResendNotice? = null,
    // ADR 0025: retracting a pending invite — inviteId in flight; removedInviteName
    // drives a snackbar.
    val retractingInviteId: String? = null,
    val removedInviteName: String? = null,
    // ADR 0025: an invite was created but the invitee has no notification channel —
    // surface the share sheet so the user can send the link directly.
    val pendingShareInvite: PendingShareInvite? = null,
    // ADR 0025: ranked co-play suggestions (owner/admin) — one-tap Invite
    val coPlaySuggestions: List<CoPlaySuggestion> = emptyList(),
    val mvp: MvpResponse? = null,
    val mvpLoading: Boolean = false,
    val matchEvents: MatchEventsResponse? = null,
    val matchEventsLoading: Boolean = false,
    val matchEventsSaving: Boolean = false,
    val cost: EventCost? = null,
    /** The price lookup has finished (it may have found nothing, or been refused): "Set price" waits for this. */
    val costLoaded: Boolean = false,
    val coPlayers: List<CoPlayer> = emptyList(),
    /** An add-player request is in flight: the add panel's submit disables until the server answers. */
    val addingPlayer: Boolean = false,
    /** Normalized names this device added to this event as guests: the entry closes and the row is theirs to remove. */
    val addedHereNames: Set<String> = emptySet(),
    /** A refused add, named so the page can say it in the viewer's language (the web's rosterErrors): never the server's English. */
    val rosterAddError: RosterAddErrorNotice? = null,
    /**
     * The single "Know this player?" pair on screen. Null hides the deck (signed out,
     * ineligible, ratings off, nothing pending). Names and progress only — never a rating.
     */
    val knowNext: KnowPlayerNext? = null,
    /** A post-add offer targets the just-added name; null is the event page's general queue. */
    val knowPreferred: String? = null,
    /** An answer is posting: buttons and swipe stay disabled until the server replies. */
    val knowBusy: Boolean = false,
    /** A non-skip answer finished the queue, so show the acknowledgement (skip stays silent). */
    val knowDoneAcknowledged: Boolean = false,
)

/** Why an add was refused, in the viewer's own words on screen — the web's `rosterErrorMessage` kinds. */
enum class RosterAddErrorKind { AlreadyIn, Cancelled, GameEnded, BenchFull, TooFast }

data class RosterAddErrorNotice(val kind: RosterAddErrorKind, val name: String, val maxPlayers: Int = 0)

/** Match a refused add the way the web does (`rosterErrors.ts`): by status and server code/sentence, never by showing that sentence. */
internal fun rosterAddErrorNotice(e: Throwable, name: String, maxPlayers: Int): RosterAddErrorNotice? {
    val ex = e as? ApiException ?: return null
    val said = ex.message ?: ""
    return when {
        ex.code == 409 && ex.serverCode == "ALREADY_IN_ROSTER" ->
            RosterAddErrorNotice(RosterAddErrorKind.AlreadyIn, name, maxPlayers)
        ex.code == 409 && said.contains("cancelled", ignoreCase = true) ->
            RosterAddErrorNotice(RosterAddErrorKind.Cancelled, name, maxPlayers)
        ex.code == 403 && said.contains("already ended", ignoreCase = true) ->
            RosterAddErrorNotice(RosterAddErrorKind.GameEnded, name, maxPlayers)
        ex.code == 400 && said.contains("bench is full", ignoreCase = true) ->
            RosterAddErrorNotice(RosterAddErrorKind.BenchFull, name, maxPlayers)
        ex.code == 429 -> RosterAddErrorNotice(RosterAddErrorKind.TooFast, name, maxPlayers)
        else -> null
    }
}

/** Result of a pending-invite resend, surfaced as a snackbar. */
data class InviteResendNotice(
    val playerName: String,
    val cooldownSeconds: Long? = null,
)

/** An invite that couldn't be delivered via email/push, so it must be shared. */
data class PendingShareInvite(
    val inviteUrl: String,
    val playerName: String,
)

data class TeamMoveAnimation(
    val playerName: String,
    val destinationTeamOne: Boolean,
)

data class TeamMoveUndo(
    val playerName: String,
    val previousTeamOneIds: List<String>,
    val previousTeamTwoIds: List<String>,
)

/** How the teams section renders: the classic list or the drag-and-drop pitch. */
enum class TeamViewMode { List, Field }

/** Where an add-player suggestion comes from — drives the transparent label. */
enum class SuggestionSource { EVENT, CO_PLAY }

/** Shared lenient parser for API error bodies (PAYMENT_GATE, invite cooldown). */
private val errorJson = Json { ignoreUnknownKeys = true }

/**
 * A merged add-player suggestion. [gamesPlayedHere] is the per-event history
 * count; [coPlayCount] is how often the viewer co-played with this person on
 * OTHER events. Either can be 0 — the UI surfaces whichever is non-zero so
 * the user knows why the name is being recommended.
 */
data class PlayerSuggestion(
    val name: String,
    val gamesPlayedHere: Int,
    val coPlayCount: Int,
    val userId: String?,
    val image: String?,
    val source: SuggestionSource,
)

/**
 * Merge this event's known players with the viewer's global co-play list.
 * Event history wins on name collision (case-insensitive) and absorbs the
 * co-play count. Roster names are excluded. Sorted by total relevance,
 * capped at 30.
 */
internal fun mergePlayerSuggestions(
    known: List<KnownPlayer>,
    coPlayers: List<CoPlayer>,
    currentNames: Set<String>,
): List<PlayerSuggestion> {
    val excluded = currentNames.map { it.lowercase() }.toSet()
    val byName = LinkedHashMap<String, PlayerSuggestion>()
    for (k in known) {
        val key = k.name.lowercase()
        if (key in excluded || key in byName) continue
        byName[key] = PlayerSuggestion(k.name, k.gamesPlayed, 0, null, null, SuggestionSource.EVENT)
    }
    for (c in coPlayers) {
        val key = c.name.lowercase()
        if (key in excluded) continue
        val existing = byName[key]
        if (existing != null) {
            // Same person in both lists — keep event count, absorb co-play count.
            byName[key] = existing.copy(coPlayCount = c.coPlayCount, userId = existing.userId ?: c.userId, image = existing.image ?: c.image)
        } else {
            byName[key] = PlayerSuggestion(c.name, 0, c.coPlayCount, c.userId, c.image, SuggestionSource.CO_PLAY)
        }
    }
    return byName.values
        .sortedByDescending { it.gamesPlayedHere + it.coPlayCount }
        .take(30)
}

@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel
class EventDetailViewModel @Inject constructor(
    private val repository: EventRepository,
    private val api: ConvocadosApi,
    private val tokenStore: TokenStore,
    private val client: ApiClient,
    private val settingsStore: SettingsStore,
) : ViewModel() {
    private val _eventId = MutableStateFlow<String?>(null)
    private val _optimisticTeamResults = MutableStateFlow<List<TeamResult>?>(null)

    /**
     * Monotonic generation for the live score. Every write that lands (initial load, a local tap, a
     * successful background read) bumps it; a read that began before a newer write landed is dropped
     * so an older answer can never overwrite a newer score on screen.
     */
    private var scoreGeneration = 0

    /** Names this device added to the event (guest rows): closes the signed-out entry and lets the visitor take the row back. */
    private val addedHere = _eventId.flatMapLatest { id ->
        if (id == null) flowOf(emptySet()) else settingsStore.addedHereNames(id)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptySet())

    /** Names a pending undo's removal forgot, keyed by that undo: a successful undo restores exactly that hold. */
    private val forgottenByUndo = mutableMapOf<UndoData, String>()

    val event = _eventId.flatMapLatest { id ->
        if (id == null) flowOf(null) else repository.getEventDetail(id)
    }.combine(_optimisticTeamResults) { event, optimisticTeams ->
        if (event == null || optimisticTeams == null) event else event.copy(teamResults = optimisticTeams)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    val players = _eventId.flatMapLatest { id ->
        if (id == null) flowOf(emptyList()) else repository.getPlayers(id)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val history = _eventId.flatMapLatest { id ->
        if (id == null) flowOf(emptyList()) else repository.getHistory(id)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    private val _state = MutableStateFlow(EventScreenState(locked = true))
    val state: StateFlow<EventScreenState> = combine(_state, event, history, _optimisticTeamResults, addedHere) { s, e, h, optimisticTeams, added ->
        val visibleEvent = e?.let { currentEvent ->
            if (optimisticTeams == null) currentEvent else currentEvent.copy(teamResults = optimisticTeams)
        }
        s.copy(
            event = visibleEvent,
            history = h,
            loading = s.loading && visibleEvent == null,
            locked = if (visibleEvent?.locked == true) s.locked else false,
            // Offline-first: a failed refresh never blanks the page. With
            // cached data we keep it on screen and flag it stale; with no
            // cache at all we surface the error page.
            isStale = s.refreshFailed && visibleEvent != null,
            loadFailed = s.refreshFailed && visibleEvent == null,
            addedHereNames = added,
        )
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), EventScreenState(locked = true))

    val autoPayOnJoin: StateFlow<Boolean> = settingsStore.autoPayOnJoin
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), false)

    /** Whether the runtime notification dialog was attempted; distinguishes OFF from a permanent block. */
    val notificationPermissionRequested: StateFlow<Boolean> = settingsStore.notificationPermissionRequested
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), false)

    /** When the event page's push row was last dismissed; 0 means never. */
    val eventPushDismissedAt: StateFlow<Long> = settingsStore.eventPushDismissedAt
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), 0L)

    fun markNotificationPermissionRequested() {
        viewModelScope.launch { settingsStore.markNotificationPermissionRequested() }
    }

    fun dismissEventPushRow() {
        viewModelScope.launch { settingsStore.dismissEventPushRow(System.currentTimeMillis()) }
    }

    fun setAutoPayOnJoin(enabled: Boolean) {
        viewModelScope.launch { settingsStore.setAutoPayOnJoin(enabled) }
    }

    /** GameHistory ids whose post-game Season Rank reveal the viewer dismissed. */
    val dismissedRankReveals: StateFlow<Set<String>> = settingsStore.dismissedRankReveals
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptySet())

    fun dismissRankReveal(historyId: String) {
        viewModelScope.launch { settingsStore.dismissRankReveal(historyId) }
    }

    /** "<eventId>:<gameKey>" of last games whose full recap the viewer already opened on this device. */
    val seenRecaps: StateFlow<Set<String>?> = settingsStore.seenRecaps
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    fun markRecapSeen(key: String) {
        viewModelScope.launch { settingsStore.markRecapSeen(key) }
    }

    /** "I've paid": tell the collector the viewer sent their share (settlement self-report), then re-read the status. */
    fun selfReportPaid(eventId: String, gameId: String, eventPlayerId: String, failureMessage: String, onResult: (Boolean) -> Unit = {}) {
        viewModelScope.launch {
            val ok = runCatching { api.selfReportSent(eventId, gameId, eventPlayerId) }.isSuccess
            if (ok) refreshPostGame(eventId) else _state.value = _state.value.copy(error = failureMessage)
            onResult(ok)
        }
    }

    private suspend fun refreshPostGame(eventId: String) {
        val pg = runCatching { api.fetchPostGameStatus(eventId) }.getOrNull() ?: return
        _state.value = _state.value.copy(
            postGame = pg,
            postGamePayments = if (_state.value.postGamePaymentsDirty) _state.value.postGamePayments else pg.paymentsSnapshot,
        )
    }

    private val _user = MutableStateFlow<UserProfile?>(null)
    val user: StateFlow<UserProfile?> = _user

    init {
        viewModelScope.launch { runCatching { _user.value = api.fetchUserInfo() } }
    }

    /** Server origin, used to build the public Rank explainer URL. */
    fun serverUrl(): String = tokenStore.getServerUrl()

    /**
     * The session itself, not the fetched profile: a member whose profile call failed is still signed in, and must
     * not be handed the guest path whose only write is an unlinked row (#2182).
     */
    val hasSession: StateFlow<Boolean> = tokenStore.isAuthenticated

    fun load(eventId: String) {
        _optimisticTeamResults.value = null
        _eventId.value = eventId
        viewModelScope.launch {
            _state.value = _state.value.copy(loading = event.value == null)
            val refreshed = repository.refreshEventDetail(eventId)
            val lastSyncedAt = if (refreshed) System.currentTimeMillis() else _state.value.lastSyncedAt
            val postGame = runCatching { api.fetchPostGameStatus(eventId) }.getOrNull()
            val myRsvp = runCatching { api.fetchMyRsvp(eventId) }.getOrNull()?.status
            val known = runCatching { api.fetchKnownPlayers(eventId) }.getOrNull()?.players ?: emptyList()
            val following = runCatching { api.getFollowState(eventId) }.getOrNull()
            val balance = runCatching { api.fetchBalance(eventId) }.getOrNull()
            // ADR 0025: co-play suggestions are owner/admin-only (server-gated).
            val ev = repository.getEventDetail(eventId).firstOrNull() ?: event.value
            // The profile is fetched once, fire-and-forget, in init: while that call is in flight — or
            // after it has failed — an owner looks like a stranger here, and nothing would re-check.
            // Retry once per load so owner-only fetches below (ratings, co-play) decide with it in hand.
            if (_user.value == null) {
                runCatching { _user.value = api.fetchUserInfo() }
            }
            val isOwner = _user.value?.id != null && ev?.ownerId == _user.value?.id
            val isManager = isOwner || following?.isAdmin == true
            val teamRatings = if (
                ev?.eloEnabled == true && (isManager || (!ev.hideEloInTeams && ev.showCompetitiveData))
            ) {
                runCatching {
                    api.fetchRatings(eventId).data.associate { it.name to it.rating }
                }.getOrNull()
            } else {
                null
            }
            val coPlay = if (isOwner || following?.isAdmin == true)
                runCatching { api.fetchEventSuggestions(eventId) }.getOrNull()?.suggestions ?: emptyList()
            else emptyList()
            val cost = runCatching { api.fetchEventCost(eventId) }.getOrNull()
            val liveScore = runCatching { api.fetchLiveScore(eventId) }.getOrNull()
            val coPlayers = runCatching { api.fetchCoPlayers() }.getOrNull()?.players ?: emptyList()
            // Seed the editable past-game payment snapshot from the server, but
            // don't clobber unsaved local edits.
            val seededPayments = if (_state.value.postGamePaymentsDirty)
                _state.value.postGamePayments
            else postGame?.paymentsSnapshot
            // A load is authoritative: invalidate any score read that began before this snapshot.
            scoreGeneration++
            _state.value = _state.value.copy(
                loading = false, refreshing = false, postGame = postGame, myRsvp = myRsvp, knownPlayers = known,
                refreshFailed = !refreshed,
                lastSyncedAt = lastSyncedAt,
                postGamePayments = seededPayments,
                isFollowing = following?.following ?: false,
                isPlayer = following?.isPlayer ?: false,
                isAdmin = following?.isAdmin ?: false,
                mutePlayerActivity = following?.mutePlayerActivity,
                muteReminders = following?.muteReminders,
                mutePostGame = following?.mutePostGame,
                muteEventDetails = following?.muteEventDetails,
                inviteOptedOut = following?.inviteOptedOut ?: false,
                balance = balance,
                coPlaySuggestions = coPlay,
                teamRatings = teamRatings,
                cost = cost,
                costLoaded = true,
                coPlayers = coPlayers,
                liveScore = liveScore,
            )
            // Web parity: a signed-in participant is asked about a newcomer when
            // they open the event. A post-add offer owns the shared deck while it
            // is up, so a refresh must not replace it with the general queue.
            if (_state.value.knowPreferred == null) loadKnowPlayer(eventId)
        }
    }

    /**
     * The general event-page queue. The server decides eligibility (signed-in,
     * linked player, ratings on, unlocked); an error or an empty answer leaves
     * the card invisible, exactly like the web component.
     */
    fun loadKnowPlayer(eventId: String) = loadKnowPair(eventId, null)

    /** Post-add offer: ask about the player just added, inline in the add panel. */
    private fun offerKnowPlayerFor(eventId: String, candidate: String) {
        _state.value = _state.value.copy(knowPreferred = candidate, knowNext = null, knowDoneAcknowledged = false)
        loadKnowPair(eventId, candidate)
    }

    /** Leaving the add panel (or an unavailable candidate) hands back to the general queue. */
    fun dismissKnowPlayerOffer(eventId: String) {
        if (_state.value.knowPreferred == null) return
        _state.value = _state.value.copy(knowPreferred = null, knowNext = null, knowDoneAcknowledged = false)
        loadKnowPair(eventId, null)
    }

    private fun loadKnowPair(eventId: String, candidate: String?) {
        if (!hasSession.value) return
        viewModelScope.launch {
            runCatching { api.fetchKnowPlayerNext(eventId, candidate) }
                .onSuccess { next ->
                    val usable = next.takeIf {
                        !it.done && !it.candidateName.isNullOrBlank() && !it.anchorName.isNullOrBlank()
                    }
                    if (usable != null) {
                        _state.value = _state.value.copy(knowNext = usable, knowDoneAcknowledged = false)
                    } else if (candidate != null) {
                        // Not rankable by this adder — fall back to the general queue (web's onUnavailable).
                        _state.value = _state.value.copy(knowPreferred = null, knowNext = null, knowDoneAcknowledged = false)
                        loadKnowPair(eventId, null)
                    } else {
                        _state.value = _state.value.copy(knowNext = null, knowDoneAcknowledged = false)
                    }
                }
                .onFailure {
                    if (candidate != null) {
                        _state.value = _state.value.copy(knowPreferred = null, knowNext = null, knowDoneAcknowledged = false)
                        loadKnowPair(eventId, null)
                    } else {
                        _state.value = _state.value.copy(knowNext = null, knowDoneAcknowledged = false)
                    }
                }
        }
    }

    /** One swipe/tap answer; the server's reply carries the next pair. No vote undo exists server-side. */
    fun answerKnowPlayer(eventId: String, choice: String) {
        val current = _state.value.knowNext ?: return
        val candidate = current.candidateName ?: return
        val anchor = current.anchorName ?: return
        if (_state.value.knowBusy) return
        viewModelScope.launch {
            _state.value = _state.value.copy(knowBusy = true)
            runCatching { api.postKnowPlayerVote(eventId, candidate, anchor, choice) }
                .onSuccess { res ->
                    val next = res.next.takeIf {
                        !it.done && !it.candidateName.isNullOrBlank() && !it.anchorName.isNullOrBlank()
                    }
                    if (next != null) {
                        _state.value = _state.value.copy(knowNext = next, knowDoneAcknowledged = false)
                    } else {
                        // Skipping out of the last pair is not a finish — stay silent.
                        // Keep knowPreferred so a post-add acknowledgement stays in
                        // the add panel; clearing it is the panel's dismiss job.
                        _state.value = _state.value.copy(
                            knowNext = null,
                            knowDoneAcknowledged = choice != "skip",
                        )
                    }
                }
                .onFailure { loadKnowPair(eventId, _state.value.knowPreferred) }
            _state.value = _state.value.copy(knowBusy = false)
        }
    }

    fun dismissKnowPlayerDone() {
        _state.value = _state.value.copy(knowDoneAcknowledged = false)
    }

    /**
     * Re-read follow/player state so the hero follow toggle and notifications
     * bell stay in sync after membership changes (join/leave). Best-effort — a
     * network blip keeps the optimistic local state.
     */
    private suspend fun refreshFollowState(eventId: String) {
        runCatching { api.getFollowState(eventId) }.getOrNull()?.let { f ->
            _state.value = _state.value.copy(
                isFollowing = f.following,
                isPlayer = f.isPlayer,
                isAdmin = f.isAdmin,
                mutePlayerActivity = f.mutePlayerActivity,
                muteReminders = f.muteReminders,
                mutePostGame = f.mutePostGame,
                muteEventDetails = f.muteEventDetails,
                inviteOptedOut = f.inviteOptedOut ?: false,
            )
        }
    }

    fun toggleFollow(eventId: String) {
        if (_state.value.isFollowing) {
            // Unfollow — opt out of notifications; keeps any player spot (ADR 0003).
            viewModelScope.launch {
                _state.value = _state.value.copy(isFollowing = false)
                runCatching { api.unfollowEvent(eventId) }
                    .onSuccess { repository.refreshMyGames() }
                    .onFailure { _state.value = _state.value.copy(isFollowing = true) }
            }
            return
        }
        viewModelScope.launch {
            _state.value = _state.value.copy(isFollowing = true)
            runCatching { api.followEvent(eventId) }
                .onSuccess { repository.refreshMyGames() }
                .onFailure { _state.value = _state.value.copy(isFollowing = false) }
        }
    }

    fun dismissNotificationSheet() {
        _state.value = _state.value.copy(showNotificationSheet = false)
    }

    fun showNotifications() {
        _state.value = _state.value.copy(showNotificationSheet = true)
    }

    fun updateNotificationOverride(eventId: String, field: String, value: Boolean?) {
        viewModelScope.launch {
            val req = when (field) {
                "mutePlayerActivity" -> FollowOverridesRequest(mutePlayerActivity = value)
                "muteReminders" -> FollowOverridesRequest(muteReminders = value)
                "mutePostGame" -> FollowOverridesRequest(mutePostGame = value)
                "muteEventDetails" -> FollowOverridesRequest(muteEventDetails = value)
                else -> return@launch
            }
            runCatching { api.updateFollowPreferences(eventId, req) }
                .onSuccess { res ->
                    _state.value = _state.value.copy(
                        mutePlayerActivity = res.mutePlayerActivity,
                        muteReminders = res.muteReminders,
                        mutePostGame = res.mutePostGame,
                        muteEventDetails = res.muteEventDetails,
                    )
                }
        }
    }

    /** ADR 0025: per-event invite opt-out — optimistic flip with rollback, matching
     *  the web MyNotificationsDialog toggle (endpoint 404s for non-players). */
    fun updateInviteOptOut(eventId: String, optOut: Boolean) {
        _state.value = _state.value.copy(inviteOptedOut = optOut)
        viewModelScope.launch {
            runCatching { api.setInvitationOptOut(eventId, optOut) }
                .onFailure { _state.value = _state.value.copy(inviteOptedOut = !optOut) }
        }
    }

    fun unfollow(eventId: String) {
        viewModelScope.launch {
            _state.value = _state.value.copy(isFollowing = false, showNotificationSheet = false)
            runCatching { api.unfollowEvent(eventId) }
                .onFailure { _state.value = _state.value.copy(isFollowing = true) }
        }
    }

    fun refresh(eventId: String) {
        _state.value = _state.value.copy(refreshing = true)
        load(eventId)
    }

    /** Retry after the full-screen error page (nothing was cached). */
    fun retry(eventId: String) {
        _state.value = _state.value.copy(refreshFailed = false)
        load(eventId)
    }

    /** Read the viewer's own answer again (a signed-out viewer, or an older server, has none). */
    fun refreshMyRsvp(eventId: String) {
        viewModelScope.launch {
            _state.value = _state.value.copy(myRsvp = runCatching { api.fetchMyRsvp(eventId) }.getOrNull()?.status)
        }
    }

    /**
     * "Can't make it" from the choose row: the viewer is not on the list, so only the answer is recorded. It shows at
     * once; if the server refuses, the old answer comes back and [onDone] says so.
     */
    fun declineRsvp(eventId: String, onDone: (Boolean) -> Unit = {}) {
        val previous = _state.value.myRsvp
        _state.value = _state.value.copy(myRsvp = "no")
        viewModelScope.launch {
            runCatching { api.submitRsvp(eventId, "no") }
                .onSuccess { onDone(true) }
                .onFailure { _state.value = _state.value.copy(myRsvp = previous); onDone(false) }
        }
    }

    fun addPlayer(eventId: String, name: String, link: Boolean = true, email: String? = null, position: String? = null) {
        // Generate a fresh UUID per add. Server replays the cached 2xx response
        // if the same key + same body is sent twice (e.g. on a network retry).
        val idempotencyKey = java.util.UUID.randomUUID().toString()
        viewModelScope.launch {
            _state.value = _state.value.copy(addingPlayer = true)
            repository.addPlayer(
                eventId = eventId,
                name = name,
                link = link,
                email = email,
                position = position,
                idempotencyKey = idempotencyKey,
            )
                .onSuccess { resolvedName ->
                    val resolved = resolvedName ?: name
                    _state.value = _state.value.copy(addedPlayerName = resolved)
                    // A name added without linking an account is this device's to take back (web parity: rememberAdded).
                    // Local bookkeeping must never turn a successful add into an error.
                    if (!link) runCatching { settingsStore.rememberAddedHere(eventId, resolved) }
                    // Joining auto-follows and makes the caller a player — re-sync
                    // so the hero hides the toggle and shows the bell immediately.
                    refreshFollowState(eventId)
                    refreshMyRsvp(eventId)
                    // Auto-open payment dialog after join if preference is set
                    if (autoPayOnJoin.value && _state.value.balance?.callerBalance?.let { it.amount > 0 } == true) {
                        _state.value = _state.value.copy(showPaymentNudge = true)
                    }
                    // A friend added (not a self-join) can be ranked inline right
                    // here — the web's post-add deck. Ratings on + signed in are
                    // re-checked server-side; a self-add is never offered.
                    if (!link && hasSession.value && event.value?.eloEnabled == true) {
                        offerKnowPlayerFor(eventId, resolved)
                    }
                }
                .onFailure { e ->
                    if (e is ApiException && e.code == 402) {
                        // Parse the PAYMENT_GATE response
                        val gateError = runCatching {
                            errorJson
                                .decodeFromString<PaymentGateError>(e.message ?: "")
                        }.getOrNull()
                        _state.value = _state.value.copy(
                            paymentGateBlocked = true,
                            balance = _state.value.balance?.copy(
                                callerBalance = gateError?.balance
                            ) ?: BalanceResponse(callerBalance = gateError?.balance),
                        )
                    } else {
                        val notice = rosterAddErrorNotice(e, name, event.value?.maxPlayers ?: 0)
                        _state.value = if (notice != null) {
                            _state.value.copy(rosterAddError = notice)
                        } else {
                            _state.value.copy(error = e.message)
                        }
                    }
                }
            _state.value = _state.value.copy(addingPlayer = false)
        }
    }

    fun dismissAddedPlayerSnackbar() {
        _state.value = _state.value.copy(addedPlayerName = null)
    }

    fun dismissResendNotice() {
        _state.value = _state.value.copy(resendNotice = null)
    }

    /** ADR 0025: one-tap invite from a co-play suggestion chip. */
    fun inviteSuggestion(eventId: String, userId: String, playerName: String) {
        viewModelScope.launch {
            runCatching { api.sendInvite(eventId, userId) }
                .onSuccess { res ->
                    // Pending invite created server-side — drop the chip locally.
                    _state.value = _state.value.copy(
                        coPlaySuggestions = _state.value.coPlaySuggestions.filter { it.userId != userId },
                    )
                    // No email/push channel for this invitee → the server intends
                    // the inviter to share the link directly (WhatsApp, SMS, ...).
                    if (!res.channels.email && !res.channels.webPush && !res.channels.appPush && res.inviteUrl.isNotBlank()) {
                        _state.value = _state.value.copy(pendingShareInvite = PendingShareInvite(res.inviteUrl, playerName))
                    }
                }
                .onFailure { _state.value = _state.value.copy(error = it.message) }
        }
    }

    /**
     * Share-a-link flow (web parity, PR #833): create the invite token silently
     * (deliver:false — no email/push/in-app notification) and always hand the
     * URL to the share sheet so the inviter delivers it themselves.
     */
    fun shareInviteLink(eventId: String, userId: String, playerName: String) {
        viewModelScope.launch {
            runCatching { api.sendInvite(eventId, userId, deliver = false) }
                .onSuccess { res ->
                    _state.value = _state.value.copy(
                        coPlaySuggestions = _state.value.coPlaySuggestions.filter { it.userId != userId },
                    )
                    if (res.inviteUrl.isNotBlank()) {
                        _state.value = _state.value.copy(pendingShareInvite = PendingShareInvite(res.inviteUrl, playerName))
                    }
                }
                .onFailure { _state.value = _state.value.copy(error = it.message) }
        }
    }

    /** Guest link invite for an anonymous player (no account) — always silent. */
    fun shareGuestLink(eventId: String, playerName: String) {
        viewModelScope.launch {
            runCatching { api.sendGuestInvite(eventId, playerName) }
                .onSuccess { res ->
                    if (res.inviteUrl.isNotBlank()) {
                        _state.value = _state.value.copy(pendingShareInvite = PendingShareInvite(res.inviteUrl, playerName))
                    }
                }
                .onFailure { _state.value = _state.value.copy(error = it.message) }
        }
    }

    fun dismissShareInvite() {
        _state.value = _state.value.copy(pendingShareInvite = null)
    }

    /** ADR 0025: retract (remove) a pending invite. */
    fun retractInvite(eventId: String, inviteId: String, playerName: String) {
        viewModelScope.launch {
            _state.value = _state.value.copy(retractingInviteId = inviteId)
            runCatching { api.retractInvite(eventId, inviteId) }
                .onSuccess {
                    _state.value = _state.value.copy(removedInviteName = playerName)
                    // Refresh so the removed invite disappears immediately (same
                    // pattern as undoRemove/removePlayer).
                    repository.refreshEventDetail(eventId)
                }
                .onFailure { _state.value = _state.value.copy(error = it.message) }
            _state.value = _state.value.copy(retractingInviteId = null)
        }
    }

    fun dismissRemovedInviteName() {
        _state.value = _state.value.copy(removedInviteName = null)
    }

    fun dismissError() {
        _state.value = _state.value.copy(error = null)
    }

    /** A sheet mutation whose API call reports failure through a callback (a refused reset) joins the shared error seam. */
    fun reportError(message: String) {
        _state.value = _state.value.copy(error = message)
    }

    fun dismissRosterAddError() {
        _state.value = _state.value.copy(rosterAddError = null)
    }

    /** ADR 0025: resend a pending invite (24h cooldown enforced server-side). */
    fun resendInvite(eventId: String, inviteId: String, playerName: String) {
        viewModelScope.launch {
            _state.value = _state.value.copy(resendingInviteId = inviteId)
            runCatching { api.resendInvite(eventId, inviteId) }
                .onSuccess {
                    _state.value = _state.value.copy(resendNotice = InviteResendNotice(playerName))
                    load(eventId)
                }
                .onFailure { e ->
                    val retryAfter = if (e is ApiException && e.code == 429) {
                        runCatching {
                            errorJson
                                .decodeFromString<InviteResendErrorBody>(e.message ?: "")
                        }.getOrNull()?.retryAfterSeconds
                    } else null
                    if (retryAfter != null) {
                        _state.value = _state.value.copy(resendNotice = InviteResendNotice(playerName, retryAfter))
                    } else {
                        _state.value = _state.value.copy(error = e.message)
                    }
                }
            _state.value = _state.value.copy(resendingInviteId = null)
        }
    }

    fun fetchBalance(eventId: String) {
        viewModelScope.launch {
            runCatching { api.fetchBalance(eventId) }
                .onSuccess { _state.value = _state.value.copy(balance = it) }
        }
    }

    /** Show payment nudge dialog before joining. */
    fun showPaymentNudge() {
        _state.value = _state.value.copy(showPaymentNudge = true)
    }

    fun dismissPaymentNudge() {
        _state.value = _state.value.copy(showPaymentNudge = false)
    }

    fun dismissPaymentGate() {
        _state.value = _state.value.copy(paymentGateBlocked = false)
    }

    /** Self-report as sent, then attempt to join. */
    fun markSentAndJoin(eventId: String, playerName: String) {
        viewModelScope.launch {
            _state.value = _state.value.copy(showPaymentNudge = false)
            runCatching { api.markPaymentSent(eventId, playerName) }
            // Now attempt to join (gate should clear since sent removes pending amount)
            repository.addPlayer(eventId, playerName, true)
                .onFailure { e ->
                    val notice = rosterAddErrorNotice(e, playerName, event.value?.maxPlayers ?: 0)
                    _state.value = if (notice != null) {
                        _state.value.copy(rosterAddError = notice)
                    } else {
                        _state.value.copy(error = e.message)
                    }
                }
        }
    }

    /** Join without paying (dismiss nudge). */
    fun joinWithoutPaying(eventId: String, name: String) {
        _state.value = _state.value.copy(showPaymentNudge = false)
        addPlayer(eventId, name, true)
    }

    fun removePlayer(eventId: String, playerId: String) {
        // The combined state, not the raw _state: the event only ever lands in the former.
        val removedName = state.value.event?.players?.firstOrNull { it.id == playerId }?.name
        viewModelScope.launch {
            repository.removePlayer(eventId, playerId)
                .onSuccess { undo ->
                    // The visitor took back a name they added: forget the shortcut so a later add is a new one.
                    // The name is kept against this undo so undoing the removal can remember it again.
                    val forgotten = removedName?.takeIf { normalizeForMatch(it) in addedHere.value }
                    if (forgotten != null) {
                        runCatching { settingsStore.forgetAddedHere(eventId, forgotten) }
                        if (undo != null) forgottenByUndo[undo] = forgotten
                    }
                    _state.value = _state.value.copy(undoData = undo)
                    // Leaving archives the player row and auto-unfollows — re-sync
                    // so the follow toggle reappears without a manual refresh.
                    refreshFollowState(eventId)
                    refreshMyRsvp(eventId)
                    delay(UNDO_WINDOW_MS)
                    // The window has closed with no undo: the forget stands.
                    undo?.let { forgottenByUndo.remove(it) }
                    // Only the removal that owns the timer takes its own undo back: a second removal
                    // inside the first's minute keeps the sheet's Undo for its own full window.
                    if (_state.value.undoData === undo) _state.value = _state.value.copy(undoData = null)
                }
                .onFailure { _state.value = _state.value.copy(error = it.message) }
        }
    }

    fun setPlayerPosition(eventId: String, name: String, position: String?) {
        viewModelScope.launch {
            repository.setPlayerPosition(eventId, name, position)
                .onFailure { _state.value = _state.value.copy(error = it.message) }
        }
    }

    fun undoRemove(eventId: String) {
        val undo = _state.value.undoData ?: return
        // Peeked, not removed, before the call: a failed attempt leaves the entry for a retry inside
        // the window (the removal timer still owns expiry), and the local capture covers the timer
        // closing the window while this attempt is in flight.
        val forgotten = forgottenByUndo[undo]
        viewModelScope.launch {
            runCatching { api.undoRemovePlayer(eventId, undo) }
                .onSuccess {
                    if (forgotten != null && forgottenByUndo[undo] == forgotten) forgottenByUndo.remove(undo)
                    // The row is back, and so is this device's hold on it — only when its removal forgot
                    // it here, never for someone else's row. Local bookkeeping must not fail the undo.
                    if (forgotten != null) runCatching { settingsStore.rememberAddedHere(eventId, forgotten) }
                    // Only the removal that owns the undo takes it back: a second removal made while
                    // this attempt was in flight keeps its own undo window.
                    if (_state.value.undoData === undo) _state.value = _state.value.copy(undoData = null)
                    repository.refreshEventDetail(eventId)
                }
        }
    }

    fun randomize(eventId: String, balanced: Boolean) {
        _state.value = _state.value.copy(teamShuffleAnimation = true)
        viewModelScope.launch {
            runCatching { api.randomizeTeams(eventId, balanced) }
                .onSuccess {
                    repository.refreshEventDetail(eventId)
                    delay(700)
                    _state.value = _state.value.copy(teamShuffleAnimation = false)
                }
                .onFailure {
                    _state.value = _state.value.copy(teamShuffleAnimation = false)
                }
        }
    }

    fun setTeamViewMode(mode: TeamViewMode) {
        _state.value = _state.value.copy(teamViewMode = mode)
    }

    fun movePlayerToTeam(eventId: String, playerId: String, playerName: String, toTeamOne: Boolean) {
        val event = event.value ?: return
        val teams = event.teamResults ?: return
        if (teams.size != 2) return

        val oldTeamOneIds = teams[0].members.map { m -> event.players.find { it.name == m.name }?.id }.filterNotNull()
        val oldTeamTwoIds = teams[1].members.map { m -> event.players.find { it.name == m.name }?.id }.filterNotNull()
        val sourceTeamOne = playerId in oldTeamOneIds
        if (sourceTeamOne == toTeamOne) return

        val newTeamOneIds = if (toTeamOne) (oldTeamOneIds + playerId).distinct() else oldTeamOneIds.filter { it != playerId }
        val newTeamTwoIds = if (toTeamOne) oldTeamTwoIds.filter { it != playerId } else (oldTeamTwoIds + playerId).distinct()
        val movedTeams = teams.mapIndexed { index, team ->
            val isDestination = (toTeamOne && index == 0) || (!toTeamOne && index == 1)
            val isSource = (sourceTeamOne && index == 0) || (!sourceTeamOne && index == 1)
            val remainingMembers = team.members.filterNot { member ->
                member.id == playerId || (isSource && member.name == playerName)
            }
            val updatedMembers = if (isDestination) {
                // The field places members by their stored slot, so the moved
                // player needs one before the server answers — the destination
                // team's first free slot, as the web's `firstFreeSlot` does.
                val slotCount = resolveFormation(event.sport, team.formation).slots.size
                val freeSlot = (0 until slotCount).firstOrNull { slot -> remainingMembers.none { it.slot == slot } }
                remainingMembers + TeamMember(playerId, playerName, remainingMembers.size, slot = freeSlot)
            } else {
                remainingMembers
            }
            team.copy(members = updatedMembers.mapIndexed { order, member -> member.copy(order = order) })
        }
        _optimisticTeamResults.value = movedTeams
        _state.value = _state.value.copy(
            teamMoveAnimation = TeamMoveAnimation(playerName, toTeamOne),
        )
        viewModelScope.launch {
            runCatching { api.updateTeams(eventId, newTeamOneIds, newTeamTwoIds) }
                .onSuccess {
                    _state.value = _state.value.copy(
                        teamMoveUndo = TeamMoveUndo(playerName, oldTeamOneIds, oldTeamTwoIds)
                    )
                    repository.refreshEventDetail(eventId)
                    _optimisticTeamResults.value = null
                    delay(700)
                    _state.value = _state.value.copy(teamMoveAnimation = null)
                    delay(2300)
                    _state.value = _state.value.copy(teamMoveUndo = null)
                }
                .onFailure { e ->
                    _optimisticTeamResults.value = null
                    _state.value = _state.value.copy(teamMoveAnimation = null)
                    val msg = parseApiErrorMessage(e) ?: "Failed to update teams"
                    _state.value = _state.value.copy(error = msg)
                }
        }
    }

    fun undoTeamMove(eventId: String) {
        val undo = _state.value.teamMoveUndo ?: return
        _state.value = _state.value.copy(teamMoveUndo = null)
        viewModelScope.launch {
            runCatching { api.updateTeams(eventId, undo.previousTeamOneIds, undo.previousTeamTwoIds) }
                .onSuccess { repository.refreshEventDetail(eventId) }
        }
    }

    /** Link an unlinked row to the viewer's account ("That's me"). [onDone] says whether the server took it. */
    fun claimPlayer(eventId: String, playerId: String, onDone: (Boolean) -> Unit = {}) {
        viewModelScope.launch {
            runCatching { api.claimPlayer(eventId, playerId) }
                .onSuccess { repository.refreshEventDetail(eventId); onDone(true) }
                .onFailure { repository.refreshEventDetail(eventId); onDone(false) }
        }
    }

    private var stakesJob: Job? = null

    /**
     * Ask the server what the next game is worth for the lineups as they are now. Debounced like the web's `useStakes`
     * so a burst of moves is one request; a refusal (no Season, not a participant, signed out) clears it, and being
     * offline keeps the last answer on screen. Empty lineups clear it at once.
     */
    fun loadStakes(eventId: String, teamOne: List<String>, teamTwo: List<String>) {
        stakesJob?.cancel()
        val lineups = stakesLineups(teamOne, teamTwo)
        if (lineups == null) {
            if (_state.value.stakes != null) _state.value = _state.value.copy(stakes = null, stakesScenario = 0)
            return
        }
        stakesJob = viewModelScope.launch {
            delay(STAKES_DEBOUNCE_MS)
            runCatching { api.fetchStakesPreview(eventId, lineups.first, lineups.second) }
                .onSuccess { r -> _state.value = _state.value.copy(stakes = if (r.active) r.preview else null) }
                .onFailure { e ->
                    if (e is CancellationException) throw e
                    if (e is ApiException) _state.value = _state.value.copy(stakes = null)
                }
        }
    }

    fun setStakesScenario(index: Int) {
        _state.value = _state.value.copy(stakesScenario = index)
    }

    /** The organizer renames one team: both names go to the server, the other side as it is. [onDone] says whether it took. */
    fun renameTeam(eventId: String, index: Int, name: String, one: String, two: String, onDone: (Boolean) -> Unit = {}) {
        val (nextOne, nextTwo) = namesAfterRename(index, name, one, two)
        viewModelScope.launch {
            runCatching { api.updateTeamNames(eventId, nextOne, nextTwo) }
                .onSuccess { repository.refreshEventDetail(eventId); onDone(true) }
                .onFailure { repository.refreshEventDetail(eventId); onDone(false) }
        }
    }

    /**
     * Put the list back in sign-up order. The order it had is kept for a minute so the organizer can take it back
     * ([undoResetOrder]); [onDone] says whether the server took it.
     */
    fun resetPlayerOrder(eventId: String, onDone: (Boolean) -> Unit = {}) {
        val previous = state.value.event?.players?.map { it.id } ?: return
        viewModelScope.launch {
            runCatching { api.resetPlayerOrder(eventId) }
                .onSuccess {
                    _state.value = _state.value.copy(resetUndo = previous)
                    repository.refreshEventDetail(eventId)
                    onDone(true)
                    delay(UNDO_WINDOW_MS)
                    if (_state.value.resetUndo === previous) _state.value = _state.value.copy(resetUndo = null)
                }
                .onFailure { repository.refreshEventDetail(eventId); onDone(false) }
        }
    }

    fun undoResetOrder(eventId: String) {
        val ids = _state.value.resetUndo ?: return
        _state.value = _state.value.copy(resetUndo = null)
        reorderPlayers(eventId, ids)
    }

    fun reorderPlayers(eventId: String, playerIds: List<String>) {
        viewModelScope.launch {
            runCatching { api.reorderPlayers(eventId, playerIds) }
                .onSuccess { repository.refreshEventDetail(eventId) }
                .onFailure { e ->
                    val msg = parseApiErrorMessage(e) ?: "Failed to reorder players"
                    _state.value = _state.value.copy(error = msg)
                    repository.refreshEventDetail(eventId)
                }
        }
    }

    fun movePlayerUp(eventId: String, playerId: String) {
        val ids = state.value.event?.players?.map { it.id }?.toMutableList() ?: return
        val idx = ids.indexOf(playerId)
        if (idx <= 0) return
        ids.removeAt(idx)
        ids.add(idx - 1, playerId)
        reorderPlayers(eventId, ids)
    }

    fun movePlayerDown(eventId: String, playerId: String) {
        val ids = state.value.event?.players?.map { it.id }?.toMutableList() ?: return
        val idx = ids.indexOf(playerId)
        if (idx < 0 || idx >= ids.lastIndex) return
        ids.removeAt(idx)
        ids.add(idx + 1, playerId)
        reorderPlayers(eventId, ids)
    }

    /** The organizer dragged a player to a place in the list: send the whole order, with that player moved there. */
    fun movePlayerTo(eventId: String, playerId: String, index: Int) {
        val ids = state.value.event?.players?.map { it.id } ?: return
        val from = ids.indexOf(playerId)
        if (from < 0) return
        val next = reorderedIds(ids, from, index)
        if (next != ids) reorderPlayers(eventId, next)
    }

    fun incrementLiveScore(eventId: String, side: String) = pushLiveScore { api.incrementLiveScore(eventId, side) }
    fun correctLiveScore(eventId: String, side: String, score: Int) = pushLiveScore { api.correctLiveScore(eventId, side, score) }

    private fun pushLiveScore(call: suspend () -> LiveScore) {
        viewModelScope.launch {
            runCatching { call() }
                .onSuccess {
                    scoreGeneration++
                    _state.value = _state.value.copy(liveScore = it)
                }
                .onFailure { e -> _state.value = _state.value.copy(error = parseApiErrorMessage(e) ?: "Failed to update score") }
        }
    }

    /**
     * Re-read just the score while the event screen is in the foreground, so a goal tapped on another
     * phone lands without leaving and reopening the screen. A failed read keeps the score already on
     * screen silently; a read that began before a newer write landed is dropped rather than
     * overwriting it.
     */
    fun refreshLiveScore(eventId: String) {
        viewModelScope.launch {
            val startedAtGeneration = scoreGeneration
            val fresh = runCatching { api.fetchLiveScore(eventId) }.getOrNull() ?: return@launch
            if (startedAtGeneration != scoreGeneration) return@launch
            scoreGeneration++
            _state.value = _state.value.copy(liveScore = fresh)
        }
    }

    fun saveScore(eventId: String, historyId: String, s1: Int? = null, s2: Int? = null, scoreSets: List<SetScore>? = null) {
        viewModelScope.launch {
            runCatching { api.updateScore(eventId, historyId, s1, s2, scoreSets) }
                .onSuccess {
                    repository.refreshEventDetail(eventId)
                    // Refresh post-game status so banner hides when allComplete
                    val pg = runCatching { api.fetchPostGameStatus(eventId) }.getOrNull()
                    _state.value = _state.value.copy(postGame = pg)
                }
                .onFailure { e ->
                    val msg = parseApiErrorMessage(e) ?: "Failed to update score"
                    _state.value = _state.value.copy(error = msg)
                }
        }
    }

    /**
     * Post-game "same again next week?": turn this one-off Event into a weekly
     * recurring one, then refresh the post-game status so the prompt settles.
     * Mirrors the web "Play again?" block. The event is read again on success, so the page shows the next game at once.
     *
     * [reportError] false leaves the failure to the caller (the Play again block says it in its own place, once).
     */
    fun makeWeekly(eventId: String, reportError: Boolean = true, onResult: (success: Boolean, message: String?) -> Unit) {
        viewModelScope.launch {
            runCatching { api.setRecurrence(eventId, isRecurring = true, freq = "weekly", interval = 1) }
                .onSuccess { resp ->
                    val pg = _state.value.postGame
                    if (pg != null) _state.value = _state.value.copy(postGame = pg.copy(isRecurring = resp.isRecurring))
                    if (resp.isRecurring) runCatching { repository.refreshEventDetail(eventId) }
                    onResult(resp.isRecurring, null)
                }
                .onFailure { e ->
                    val msg = parseApiErrorMessage(e) ?: "Failed to save recurrence"
                    if (reportError) _state.value = _state.value.copy(error = msg)
                    onResult(false, msg)
                }
        }
    }

    /** Cycle a past-game player's payment status (pending <-> paid) locally. */    fun togglePostGamePayment(playerName: String) {
        val current = _state.value.postGamePayments ?: return
        val updated = current.map {
            if (it.playerName == playerName)
                it.copy(status = if (it.status == "paid") "pending" else "paid")
            else it
        }
        _state.value = _state.value.copy(postGamePayments = updated, postGamePaymentsDirty = true)
    }

    /**
     * Settle / revert a durable GamePayment share (new-model games) through the
     * settlement API, then refresh the post-game status. Mirrors the web
     * PostGameBanner's handleToggleShare — the frozen snapshot is never touched.
     */
    fun togglePostGameShare(eventId: String, gameId: String, eventPlayerId: String, currentStatus: String) {
        viewModelScope.launch {
            runCatching {
                if (currentStatus == "paid") api.unsettleShare(eventId, gameId, eventPlayerId)
                else api.settleShare(eventId, gameId, eventPlayerId)
            }
                .onSuccess {
                    val pg = runCatching { api.fetchPostGameStatus(eventId) }.getOrNull()
                    if (pg != null) _state.value = _state.value.copy(postGame = pg)
                }
                .onFailure { e ->
                    _state.value = _state.value.copy(error = parseApiErrorMessage(e) ?: "Failed to settle payment")
                }
        }
    }

    /**
     * Persist the edited past-game payment snapshot to the GameHistory entry.
     * Mirrors the web PostGameBanner save (PATCH .../history/{id} with
     * paymentsSnapshot). Settled-game participants and admins may edit.
     */
    fun loadMvp(eventId: String, historyId: String) {
        _state.value = _state.value.copy(mvpLoading = true)
        viewModelScope.launch {
            runCatching { api.fetchMvp(eventId, historyId) }
                .onSuccess { resp -> _state.value = _state.value.copy(mvp = resp, mvpLoading = false) }
                .onFailure { _state.value = _state.value.copy(mvpLoading = false) }
        }
    }

    /** Fire-and-forget: the admin loop counts this share; the share sheet must not wait on it. */
    fun recordResultShare(eventId: String) {
        viewModelScope.launch { runCatching { api.recordResultShare(eventId) } }
    }

    fun voteMvp(eventId: String, historyId: String, playerId: String) {
        _state.value = _state.value.copy(mvpLoading = true)
        viewModelScope.launch {
            runCatching { api.castMvpVote(eventId, historyId, playerId) }
                .onSuccess {
                    val resp = runCatching { api.fetchMvp(eventId, historyId) }.getOrNull()
                    if (resp != null) _state.value = _state.value.copy(mvp = resp, mvpLoading = false) else _state.value = _state.value.copy(mvpLoading = false)
                    val pg = runCatching { api.fetchPostGameStatus(eventId) }.getOrNull()
                    if (pg != null) _state.value = _state.value.copy(
                        postGame = pg,
                        postGamePayments = if (_state.value.postGamePaymentsDirty) _state.value.postGamePayments else pg.paymentsSnapshot,
                    )
                }
                .onFailure { e -> _state.value = _state.value.copy(mvpLoading = false, error = parseApiErrorMessage(e) ?: "Failed to vote") }
        }
    }

    // ── Match Events (ADR 0039) ──────────────────────────────────────────

    fun loadMatchEvents(eventId: String, historyId: String) {
        _state.value = _state.value.copy(matchEventsLoading = true)
        viewModelScope.launch {
            runCatching { api.fetchMatchEvents(eventId, historyId) }
                .onSuccess { resp -> _state.value = _state.value.copy(matchEvents = resp, matchEventsLoading = false) }
                .onFailure { _state.value = _state.value.copy(matchEventsLoading = false) }
        }
    }

    fun addMatchEvent(eventId: String, historyId: String, body: MatchEventRequest) {
        _state.value = _state.value.copy(matchEventsSaving = true)
        viewModelScope.launch {
            runCatching { api.addMatchEvent(eventId, historyId, body) }
                .onSuccess {
                    val resp = runCatching { api.fetchMatchEvents(eventId, historyId) }.getOrNull()
                    _state.value = _state.value.copy(
                        matchEvents = resp ?: _state.value.matchEvents,
                        matchEventsSaving = false,
                    )
                    repository.refreshEventDetail(eventId)
                }
                .onFailure { e ->
                    _state.value = _state.value.copy(
                        matchEventsSaving = false,
                        error = parseApiErrorMessage(e) ?: "Failed to log the goal",
                    )
                }
        }
    }

    fun savePostGamePayments(eventId: String) {
        val historyId = _state.value.postGame?.latestHistoryId ?: return
        val payments = _state.value.postGamePayments ?: return
        _state.value = _state.value.copy(postGameSaving = true)
        viewModelScope.launch {
            runCatching { api.updateHistoryPayments(eventId, historyId, payments) }
                .onSuccess {
                    _state.value = _state.value.copy(postGamePaymentsDirty = false, postGameSaving = false)
                    // Refresh status so allComplete / hide logic re-evaluates.
                    val pg = runCatching { api.fetchPostGameStatus(eventId) }.getOrNull()
                    _state.value = _state.value.copy(
                        postGame = pg,
                        postGamePayments = pg?.paymentsSnapshot ?: payments,
                    )
                }
                .onFailure { e ->
                    val msg = parseApiErrorMessage(e) ?: "Failed to save payments"
                    _state.value = _state.value.copy(postGameSaving = false, error = msg)
                }
        }
    }

    fun verifyPassword(eventId: String, password: String) {
        viewModelScope.launch {
            repository.verifyPassword(eventId, password)
                .onSuccess { _state.value = _state.value.copy(locked = false) }
                .onFailure { _state.value = _state.value.copy(error = "Incorrect password") }
        }
    }

    fun getShareUrl(eventId: String): String = "${tokenStore.getServerUrl()}/events/$eventId"

    suspend fun fetchCalendarIcs(eventId: String): String? =
        runCatching { client.fetchCalendarIcs(eventId) }.getOrNull()
}

private fun parseApiErrorMessage(e: Throwable): String? {
    val body = e.message ?: return null
    val match = Regex(""""error"\s*:\s*"([^"]+)"""").find(body)
    return match?.groupValues?.get(1)
}

/**
 * Top-level so the type can be referenced both at the call site of
 * `mutableStateOf` and from the AlertDialog body (forward references
 * inside a composable are not always resolved by the Kotlin compiler).
 */
internal data class PendingAdd(val name: String, val email: String? = null, val userId: String? = null, val position: String? = null)


// ── Phase helpers (parity with web countdownUrgency) ───────────────────────

internal enum class EventPhase { NORMAL, SOON, URGENT, LIVE, PAST }

internal data class PhaseUi(
    val phase: EventPhase,
    val timeLine: String,
    val secondary: String?,
)

internal fun parseInstant(iso: String): Instant? = runCatching { Instant.parse(iso) }.getOrNull()

/** Server-side resend cooldown (24h) — mirrors invite.server.ts RESEND_COOLDOWN_MS. */
internal val RESEND_COOLDOWN: Duration = Duration.ofHours(24)

/** Remaining cooldown before an invite can be resent, or null when eligible. */
internal fun resendCooldownRemaining(notifiedAt: String?): Duration? {
    if (notifiedAt.isNullOrBlank()) return null
    val sentAt = parseInstant(notifiedAt) ?: return null
    val ends = sentAt.plus(RESEND_COOLDOWN)
    val now = Instant.now()
    return if (now.isBefore(ends)) Duration.between(now, ends) else null
}

/** Compact cooldown label, e.g. "1h 5m" / "42m". */
internal fun formatCooldownRemaining(remaining: Duration): String {
    val mins = remaining.toMinutes().coerceAtLeast(1)
    return if (mins >= 60) "${mins / 60}h ${mins % 60}m" else "${mins}m"
}

internal fun countdownText(remaining: Duration): String {
    val d = remaining.toDays()
    val h = remaining.toHours() % 24
    val m = remaining.toMinutes() % 60
    val s = remaining.seconds % 60
    return when {
        d > 0 -> "${d}d ${h}h ${m}m"
        h > 0 -> "%dh %02dm %02ds".format(h, m, s)
        else -> "%02dm %02ds".format(m, s)
    }
}

internal fun computePhaseUi(event: EventDetail, now: Instant): PhaseUi {
    val start = parseInstant(event.dateTime) ?: return PhaseUi(EventPhase.NORMAL, event.dateTime, null)
    val end = start.plus(Duration.ofMinutes(event.durationMinutes.toLong()))
    val phase = when {
        now >= end -> EventPhase.PAST
        now >= start -> EventPhase.LIVE
        now >= start.minus(Duration.ofHours(2)) -> EventPhase.URGENT
        now >= start.minus(Duration.ofHours(24)) -> EventPhase.SOON
        else -> EventPhase.NORMAL
    }
    return when (phase) {
        EventPhase.NORMAL -> PhaseUi(phase, formatEventDateInTz(event.dateTime, event.timezone), event.recurrenceRule)
        EventPhase.SOON, EventPhase.URGENT -> PhaseUi(phase, countdownText(Duration.between(now, start)), formatEventDateInTz(event.dateTime, event.timezone))
        EventPhase.LIVE -> PhaseUi(EventPhase.LIVE, "Live now", null)
        EventPhase.PAST -> if (event.isRecurring && event.nextResetAt != null && parseInstant(event.nextResetAt)?.let { it > now } == true)
            PhaseUi(phase, "Next game: ${formatEventDateInTz(event.nextResetAt, event.timezone)}", event.recurrenceRule)
        else PhaseUi(phase, "Ended", null)
    }
}

@Composable
internal fun rememberPhaseUi(event: EventDetail): PhaseUi {
    val initial = remember(event.dateTime, event.durationMinutes) {
        runCatching { computePhaseUi(event, Instant.now()) }.getOrElse { PhaseUi(EventPhase.NORMAL, event.dateTime, null) }
    }
    return produceState(initial, event) {
        while (true) {
            value = runCatching { computePhaseUi(event, Instant.now()) }.getOrDefault(value)
            delay(1000)
        }
    }.value
}

internal fun phaseSemanticRole(phase: EventPhase): ExpressiveSemanticRole? = when (phase) {
    EventPhase.NORMAL -> null
    EventPhase.SOON -> ExpressiveSemanticRole.Warning
    EventPhase.URGENT -> ExpressiveSemanticRole.Error
    EventPhase.LIVE -> ExpressiveSemanticRole.Live
    EventPhase.PAST -> ExpressiveSemanticRole.Offline
}

internal fun shouldShowAutoPaymentPrompt(
    autoOpenPay: Boolean,
    balance: BalanceResponse?,
): Boolean = autoOpenPay && balance?.callerBalance != null

/** Recap renders above the next-game block when the roster is closed, or a
 *  payment deep link wants the pay row in view. Pure, truth-table tested. */
internal fun showRecapFirst(
    rosterOpen: Boolean,
    autoOpenPay: Boolean,
    payHighlight: Boolean,
): Boolean = !rosterOpen || autoOpenPay || payHighlight

@Composable
internal fun phaseColors(phase: EventPhase): Pair<Color, Color> {
    val base = MaterialTheme.colorScheme.surface
    val tokens = expressiveTokens()
    val accent = phaseSemanticRole(phase)?.let(tokens::colorFor) ?: when (phase) {
        EventPhase.NORMAL -> MaterialTheme.colorScheme.primary
        EventPhase.SOON,
        EventPhase.URGENT,
        EventPhase.LIVE,
        EventPhase.PAST,
        -> MaterialTheme.colorScheme.outline
    }
    val bgAlpha = when (phase) {
        EventPhase.NORMAL -> 0.08f
        EventPhase.SOON, EventPhase.URGENT, EventPhase.LIVE -> 0.12f
        EventPhase.PAST -> 0.06f
    }
    return accent to lerp(base, accent, bgAlpha)
}

internal fun activePlayersOf(e: EventDetail) = e.players.take(e.maxPlayers)
internal fun benchPlayersOf(e: EventDetail) = e.players.drop(e.maxPlayers)
internal fun spotsLabelOf(e: EventDetail): String {
    val left = e.maxPlayers - e.players.size
    return when {
        left <= 0 -> "Full"
        left == 1 -> "1 spot left"
        else -> "$left spots left"
    }
}

// ── HERO Event Detail Screen ────────────────────────────────────────────

/**
 * The post-add offer is ViewModel state, which survives a configuration change;
 * the add panel is composition state, which does not. Clear the offer when the
 * panel leaves composition, so a recreated page cannot strand a pending pair
 * with no card to answer it.
 */
@Composable
internal fun DisposeKnowPlayerOfferOnExit(onExit: () -> Unit) {
    DisposableEffect(Unit) {
        onDispose { onExit() }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalSharedTransitionApi::class, ExperimentalPermissionsApi::class)
@Composable
fun EventDetailScreen(
    eventId: String,
    autoOpenPay: Boolean = false,
    onAutoOpenPaymentConsumed: () -> Unit = {},
    autoOpenShare: Boolean = false,
    onAutoOpenShareConsumed: () -> Unit = {},
    onBack: () -> Unit,
    onSignIn: () -> Unit,
    onSettings: () -> Unit,
    onRankings: () -> Unit,
    onSeasons: () -> Unit = {},
    onSeasonDetail: (String) -> Unit = {},
    onPayments: () -> Unit,
    onLog: () -> Unit,
    onAttendance: () -> Unit,
    onNotificationPrefs: () -> Unit,
    onUserClick: (String) -> Unit,
    onHistoryClick: (String) -> Unit = {},
    onAllHistory: () -> Unit = {},
    onBackToGames: () -> Unit = {},
    onPlanAnother: () -> Unit = {},
    viewModel: EventDetailViewModel = hiltViewModel(key = "event-detail-$eventId"),
    payerViewModel: PayerCardViewModel = hiltViewModel(),
    sharedTransitionScope: SharedTransitionScope,
    animatedVisibilityScope: AnimatedVisibilityScope,
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val event by viewModel.event.collectAsStateWithLifecycle()
    val user by viewModel.user.collectAsStateWithLifecycle()
    // A session, not a fetched profile, decides "signed in" below.
    val hasSession by viewModel.hasSession.collectAsStateWithLifecycle()
    val context = LocalContext.current
    // Configuration-aware resources for text looked up inside callbacks (lint: LocalContextGetResourceValueCall).
    val resources = androidx.compose.ui.platform.LocalResources.current
    val isOnline = rememberNetworkAvailable()
    // Device notification state, refreshed on return from system settings so the
    // quiet event-page row never claims a permission the OS no longer grants.
    var notificationsEnabled by remember { mutableStateOf(NotificationManagerCompat.from(context).areNotificationsEnabled()) }
    LifecycleResumeEffect(Unit) {
        notificationsEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
        onPauseOrDispose { }
    }
    val notificationPermission = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        rememberPermissionState(Manifest.permission.POST_NOTIFICATIONS)
    } else {
        null
    }
    val pushPermissionRequested by viewModel.notificationPermissionRequested.collectAsStateWithLifecycle()
    val pushDismissedAt by viewModel.eventPushDismissedAt.collectAsStateWithLifecycle()
    var newPlayer by remember { mutableStateOf("") }
    var editingScoreId by remember { mutableStateOf<String?>(null) }
    var scoreOne by remember { mutableStateOf("") }
    var scoreTwo by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var pendingAdd by remember { mutableStateOf<PendingAdd?>(null) }
    var resendTarget by remember { mutableStateOf<RosterPlayer?>(null) }
    var retractTarget by remember { mutableStateOf<RosterPlayer?>(null) }
    var declinedOpen by remember { mutableStateOf(false) }
    // Hoisted to screen level so the error snackbar below can yield while the manage sheet is open: the sheet shows
    // mutation failures inline, and a snackbar behind a modal would be invisible (same hole as the removal Undo).
    var manageOpen by remember { mutableStateOf(false) }
    val snackbarHostState = remember { SnackbarHostState() }
    // Same rule as the snackbars below: a resource read has to happen at
    // composition time or it stops tracking a Configuration change. It lands in
    // an onClick, which is not a composable, so it is hoisted here.
    val inviteShareVia = stringResource(R.string.invite_share_chose)
    val shareChooserTitle = stringResource(R.string.share)

    // Hoisted string resources for LaunchedEffect snackbars — avoids
    // LocalContextGetResourceValueCall (must use stringResource, not context.getString inside effects).
    val teamMoveUndo = state.teamMoveUndo
    val playerMovedMessage = teamMoveUndo?.let { stringResource(R.string.player_moved, it.playerName) } ?: ""
    val undoLabel = stringResource(R.string.undo)
    val addedPlayerNameForSnackbar = state.addedPlayerName
    val addedPlayerMessage = addedPlayerNameForSnackbar?.let { stringResource(R.string.added_player_confirm, it) } ?: ""
    val resendNoticeForSnackbar = state.resendNotice
    val resendMessage = resendNoticeForSnackbar?.let { notice ->
        if (notice.cooldownSeconds != null) {
            val mins = (notice.cooldownSeconds / 60).coerceAtLeast(1)
            val time = if (mins >= 60) "${mins / 60}h ${mins % 60}m" else "${mins}m"
            stringResource(R.string.invite_resend_cooldown, time)
        } else {
            stringResource(R.string.invite_resent, notice.playerName)
        }
    } ?: ""
    val removedInviteNameForSnackbar = state.removedInviteName
    val inviteRemovedMessage = removedInviteNameForSnackbar?.let { stringResource(R.string.invite_removed, it) } ?: ""
    // A refused add in the viewer's language (the web's rosterErrors), never the server's English sentence.
    val rosterAddErrorForSnackbar = state.rosterAddError
    val rosterAddErrorMessage = rosterAddErrorForSnackbar?.let { notice ->
        when (notice.kind) {
            RosterAddErrorKind.AlreadyIn -> stringResource(R.string.story_ng_already_in, notice.name)
            RosterAddErrorKind.Cancelled -> stringResource(R.string.story_ng_cancelled)
            RosterAddErrorKind.GameEnded -> stringResource(R.string.story_ng_game_ended)
            RosterAddErrorKind.BenchFull -> stringResource(R.string.story_bench_full, notice.maxPlayers)
            RosterAddErrorKind.TooFast -> stringResource(R.string.story_ng_too_fast)
        }
    } ?: ""

    LaunchedEffect(teamMoveUndo) {
        if (teamMoveUndo == null) return@LaunchedEffect
        val result = snackbarHostState.showSnackbar(
            message = playerMovedMessage,
            actionLabel = undoLabel,
            duration = SnackbarDuration.Short,
        )
        if (result == SnackbarResult.ActionPerformed) viewModel.undoTeamMove(eventId)
    }
    // "Ana removed · Undo": whenever the server's answer carried a token (it sends `undo: null` to people it would refuse).
    val undoData = state.undoData
    val undoMessage = undoData?.let { stringResource(R.string.story_undo_remove_desc, it.name) } ?: ""
    val storyUndoLabel = stringResource(R.string.story_undo_remove)
    LaunchedEffect(undoData) {
        if (!offersUndo(undoData)) return@LaunchedEffect
        // The server takes the undo for a minute; the snackbar stays that long.
        val result = withTimeoutOrNull(UNDO_WINDOW_MS) {
            snackbarHostState.showSnackbar(message = undoMessage, actionLabel = storyUndoLabel, withDismissAction = true, duration = SnackbarDuration.Indefinite)
        }
        if (result == SnackbarResult.ActionPerformed) viewModel.undoRemove(eventId)
    }
    LaunchedEffect(addedPlayerNameForSnackbar) {
        if (addedPlayerNameForSnackbar == null) return@LaunchedEffect
        snackbarHostState.showSnackbar(message = addedPlayerMessage, duration = SnackbarDuration.Short)
        viewModel.dismissAddedPlayerSnackbar()
    }
    LaunchedEffect(resendNoticeForSnackbar) {
        if (resendNoticeForSnackbar == null) return@LaunchedEffect
        snackbarHostState.showSnackbar(message = resendMessage, duration = SnackbarDuration.Short)
        viewModel.dismissResendNotice()
    }
    LaunchedEffect(removedInviteNameForSnackbar) {
        if (removedInviteNameForSnackbar == null) return@LaunchedEffect
        snackbarHostState.showSnackbar(message = inviteRemovedMessage, duration = SnackbarDuration.Short)
        viewModel.dismissRemovedInviteName()
    }
    LaunchedEffect(rosterAddErrorForSnackbar) {
        if (rosterAddErrorForSnackbar == null) return@LaunchedEffect
        snackbarHostState.showSnackbar(message = rosterAddErrorMessage, duration = SnackbarDuration.Short)
        viewModel.dismissRosterAddError()
    }
    LaunchedEffect(state.error, manageOpen) {
        val err = state.error ?: return@LaunchedEffect
        // Only surface transient mutation errors here; the empty/not-found and
        // locked screens render state.error as inline text instead. A change made
        // in the manage sheet shows its error in the sheet; keep the error in
        // state until the sheet closes, then resume the snackbar if not dismissed.
        if (showErrorAsSnackbar(err, manageOpen, state.event != null)) {
            snackbarHostState.showSnackbar(message = err, duration = SnackbarDuration.Short)
            viewModel.dismissError()
        }
    }
    LaunchedEffect(eventId) { viewModel.load(eventId) }
    // `?action=pay` (a link, or the payment-nudge push) lands on the recap's pay row; the payment dialog is only the
    // fallback for a page whose recap is hidden. The recap says whether it shows that row; a slow answer is waited for.
    var payRowShown by remember { mutableStateOf(false) }
    var payHighlight by remember { mutableStateOf(false) }
    // Recap visit state lives at screen level: the recap renders at two
    // Column positions (recap-first vs after next-game), and a flip between
    // them must not reset reported/expanded/just-completed mid-visit.
    val recapSeenKey = eventId + ":" + (state.postGame?.latestHistoryId ?: state.postGame?.lastGameDateTime ?: "")
    var recapReported by remember(recapSeenKey) { mutableStateOf<String?>(null) }
    var recapOpen by remember(recapSeenKey) { mutableStateOf<Boolean?>(null) }
    var recapJustCompleted by remember(recapSeenKey) { mutableStateOf(false) }
    var payGaveUp by remember { mutableStateOf(false) }
    LaunchedEffect(autoOpenPay) {
        if (!autoOpenPay) return@LaunchedEffect
        delay(PAY_DEEP_LINK_WAIT_MS)
        payGaveUp = true
    }
    LaunchedEffect(autoOpenPay, payRowShown, state.postGame, payGaveUp, state.balance) {
        if (!autoOpenPay) return@LaunchedEffect
        when (payDeepLinkStep(payRowShown, state.postGame != null || payGaveUp, shouldShowAutoPaymentPrompt(true, state.balance))) {
            PayDeepLinkStep.Highlight -> { payHighlight = true; onAutoOpenPaymentConsumed() }
            PayDeepLinkStep.Nudge -> { viewModel.showPaymentNudge(); onAutoOpenPaymentConsumed() }
            PayDeepLinkStep.Wait -> Unit
        }
    }
    // ADR 0025: an invite that could not be delivered (or "Share link") is handed to the share sheet.
    val pendingShare = state.pendingShareInvite
    LaunchedEffect(pendingShare) {
        val invite = pendingShare ?: return@LaunchedEffect
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, invite.inviteUrl)
        }
        runCatching { context.startActivity(Intent.createChooser(send, inviteShareVia)) }
        viewModel.dismissShareInvite()
    }
    LaunchedEffect(autoOpenShare, event) {
        val ev = event ?: return@LaunchedEffect
        if (!autoOpenShare) return@LaunchedEffect
        launchEventShare(context, ev, viewModel.getShareUrl(eventId), shareChooserTitle)
        onAutoOpenShareConsumed()
    }
    // Notification sheet
    if (state.showNotificationSheet) {
        ModalBottomSheet(onDismissRequest = { viewModel.dismissNotificationSheet() }) {
            Column(Modifier.padding(horizontal = 24.dp, vertical = 16.dp)) {
                Text(stringResource(R.string.notification_settings), style = MaterialTheme.typography.titleLarge)
                Spacer(Modifier.height(16.dp))
                NotificationToggleRow(stringResource(R.string.player_activity), state.mutePlayerActivity) { v -> viewModel.updateNotificationOverride(eventId, "mutePlayerActivity", v) }
                NotificationToggleRow(stringResource(R.string.game_reminders), state.muteReminders) { v -> viewModel.updateNotificationOverride(eventId, "muteReminders", v) }
                NotificationToggleRow(stringResource(R.string.post_game_results), state.mutePostGame) { v -> viewModel.updateNotificationOverride(eventId, "mutePostGame", v) }
                NotificationToggleRow(stringResource(R.string.event_changes), state.muteEventDetails) { v -> viewModel.updateNotificationOverride(eventId, "muteEventDetails", v) }
                // ADR 0025: per-event invite opt-out — endpoint semantics: opted out
                // while true, so the switch reads as "invites on" (checked = !optedOut).
                NotificationToggleRow(
                    stringResource(R.string.invite_opt_out_label),
                    muted = if (state.inviteOptedOut) true else null,
                    description = stringResource(R.string.invite_opt_out_desc),
                ) { viewModel.updateInviteOptOut(eventId, it != true) }
                if (state.isAdmin) {
                    Spacer(Modifier.height(16.dp)); HorizontalDivider(); Spacer(Modifier.height(12.dp))
                    Text(stringResource(R.string.notify_admin_section_title), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
                    Spacer(Modifier.height(4.dp))
                    Text(stringResource(R.string.notify_admin_section_desc), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Spacer(Modifier.height(24.dp))
                TextButton(onClick = { viewModel.unfollow(eventId) }, colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error), modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.unfollow)) }
                Spacer(Modifier.height(16.dp))
            }
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        containerColor = MaterialTheme.colorScheme.background,
        modifier = with(sharedTransitionScope) {
            Modifier.sharedElement(rememberSharedContentState(key = "item-container-$eventId"), animatedVisibilityScope = animatedVisibilityScope)
        }
    ) { padding ->
        when {
            state.loading && event == null -> Box(Modifier.fillMaxSize().padding(padding), Alignment.Center) { CircularProgressIndicator() }
            state.locked -> {
                Column(Modifier.fillMaxSize().padding(padding).padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                    Text(stringResource(R.string.password_protected), fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(8.dp))
                    state.error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                    OutlinedTextField(value = password, onValueChange = { password = it }, placeholder = { Text(stringResource(R.string.password)) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 16.dp))
                    Button(onClick = { viewModel.verifyPassword(eventId, password.trim()) }, modifier = Modifier.fillMaxWidth().padding(top = 12.dp)) { Text(stringResource(R.string.unlock), fontWeight = FontWeight.Bold) }
                }
            }
            (state.error != null || state.loadFailed) && state.event == null -> {
                EventErrorPage(
                    onRetry = { viewModel.retry(eventId) },
                    onBackToGames = onBackToGames,
                    modifier = Modifier.fillMaxSize().padding(padding),
                )
            }
            else -> {
                val isDemo = dev.convocados.BuildConfig.DEBUG && state.event == null
                val demoState = remember { demoStateForHero() }
                val ds = if (isDemo) demoState else state
                val effectiveUser = if (isDemo) UserProfile(id = "u_demo", name = "João", email = "joao@example.com") else user
                // Signed in means a session exists, not that the profile call answered: a failed `fetchUserInfo` must
                // not hand a member the guest path, whose only write is an unlinked row under a typed name (#2182).
                val signedIn = effectiveUser != null || hasSession
                val pushRow = eventPushRowState(
                    isAuthenticated = signedIn && !isDemo,
                    notificationsEnabled = notificationsEnabled,
                    canRequestInApp = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU,
                    permissionGranted = notificationPermission?.status?.isGranted ?: notificationsEnabled,
                    shouldShowRationale = (notificationPermission?.status as? PermissionStatus.Denied)?.shouldShowRationale == true,
                    hasRequested = pushPermissionRequested,
                    dismissedAt = pushDismissedAt.takeIf { it > 0L },
                    nowMs = System.currentTimeMillis(),
                )
                val ev = ds.event ?: return@Scaffold
                val active = activePlayersOf(ev)
                val bench = benchPlayersOf(ev)
                val isOwner = effectiveUser?.id == ev.ownerId && ev.ownerId != null
                // #1269: linked rows match on userId; an anonymous row added by the
                // organizer matches on the normalized name (same rule as web).
                val myPlayer = findSelfRosterRow(ev.players, effectiveUser)
                // "That's you?": a row an organizer added under the viewer's name, with no account behind it.
                val claimable = claimableRow(ev.players, effectiveUser)
                val isOnBench = myPlayer != null && ev.players.indexOf(myPlayer) >= ev.maxPlayers
                val currentNames = ev.players.map { it.name.lowercase() }.toSet()
                val fillFraction = if (ev.maxPlayers > 0) active.size.toFloat() / ev.maxPlayers else 0f
                // The server refuses joins and adds once the game ended (403) or was cancelled (409): leave the controls out.
                val startMs = remember(ev.dateTime) { parseInstant(ev.dateTime)?.toEpochMilli() ?: 0L }
                val endMs = startMs + ev.durationMinutes * 60_000L
                // One clock for the whole block: it sleeps to the next boundary (countdown opens, each minute, the end).
                val nowMs = rememberNextGameClock(startMs, endMs)
                val gamePhase = nextGamePhaseOf(ev, nowMs)
                val rosterOpen = gamePhase.rosterOpen()
                // The sheet is rendered under `manageOpen && rosterOpen`, so when the clock closes the roster it is
                // disposed without onDismiss. Clear the request here, or manageOpen stays true with no sheet to show
                // the error inline while the page snackbar keeps standing down — the error is stranded unseen.
                LaunchedEffect(rosterOpen) {
                    if (shouldCloseManageSheet(manageOpen, rosterOpen)) manageOpen = false
                }
                val cancelled = gamePhase == NextGamePhase.Cancelled
                val isOwnerless = ev.ownerId == null
                // Owner, an event admin, or anyone signed in on an ownerless unlisted event — the web's rule. A
                // signed-out guest gets no organizer controls, because the server refuses those mutations (#2182).
                val canEdit = canEditEvent(signedIn, isOwner, ds.isAdmin, isOwnerless, ev.isPublic)
                var menuOpen by remember { mutableStateOf(false) }
                var recapVisible by remember { mutableStateOf(false) }
                var leaveOpen by remember { mutableStateOf(false) }
                var adding by remember { mutableStateOf(false) }
                var removeConfirm by remember { mutableStateOf<Player?>(null) }
                var claiming by remember { mutableStateOf(false) }
                var playAgainBusy by remember { mutableStateOf(false) }
                var playAgainError by remember { mutableStateOf<String?>(null) }
                val scope = rememberCoroutineScope()
                val playAgain = playAgainShown(gamePhase)
                val menu = remember(canEdit, isOwnerless, effectiveUser?.id, signedIn, ev.eloEnabled, ev.isRecurring, ev.isPublic, gamePhase, ev.dateTime) {
                    menuGroups(
                        MenuInput(
                            canEdit = canEdit,
                            isOwnerless = isOwnerless,
                            isAuthenticated = signedIn,
                            ratingsOn = ev.eloEnabled,
                            calendarOpen = gamePhase.rosterOpen(),
                            showAttendance = gamePhase != NextGamePhase.Open || ev.isRecurring,
                            canWatch = false,
                            isCancelled = cancelled,
                            canFollow = signedIn && !cancelled,
                            paymentsReachable = signedIn,
                            lineupOpen = rosterOpen,
                        ),
                    ).without(ANDROID_HIDDEN_MENU_ITEMS)
                }

                PullToRefreshBox(isRefreshing = ds.refreshing, onRefresh = { viewModel.refresh(eventId) }, modifier = Modifier.fillMaxSize().padding(padding)) {
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .widthIn(max = 1200.dp)
                            .align(Alignment.TopCenter)
                            .verticalScroll(rememberScrollState())
                            .padding(16.dp),
                    ) {
                        val offline = offlineLineState(
                            refreshFailed = state.refreshFailed,
                            hasCachedEvent = event != null,
                            isOnline = isOnline,
                            lastSyncedAt = state.lastSyncedAt,
                            eventUpdatedAt = ev.updatedAt,
                        )
                        if (offline.visible && offline.since != null) OfflineLine(offline.since)
                        // ── Header: the title, its actions and the place. When/how long/how much is the Next game block's.
                        EventHeaderBar(
                            ui = EventHeaderUi(
                                title = ev.title,
                                location = ev.location,
                                canEdit = canEdit,
                                showShare = !cancelled,
                                showFollow = signedIn && !cancelled,
                                following = ds.isFollowing,
                            ),
                            onBack = onBack,
                            onEdit = onSettings,
                            onShare = { launchEventShare(context, ev, viewModel.getShareUrl(eventId), shareChooserTitle) },
                            onFollow = { viewModel.toggleFollow(eventId) },
                            onMore = { menuOpen = true },
                            onOpenPlace = { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(mapsUri(ev.location)))) } },
                            onAddPlace = onSettings,
                            showEditShortcut = canEdit,
                        )

                        // Web parity: a signed-in participant is asked about a newcomer
                        // right under the header. A post-add offer owns the shared deck
                        // while it is up, so only the general queue renders here.
                        if (ds.knowPreferred == null) {
                            // Compose on the acknowledgement too: the finish state clears
                            // knowNext, so a ?.let here would hide the "Done" payoff.
                            KnowPlayerParticipantCard(
                                next = ds.knowNext,
                                busy = ds.knowBusy,
                                doneAcknowledged = ds.knowDoneAcknowledged,
                                onAnswer = { choice -> viewModel.answerKnowPlayer(eventId, choice) },
                                onDismissDone = { viewModel.dismissKnowPlayerDone() },
                                modifier = Modifier.padding(top = 12.dp),
                            )
                        }

                        Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            val recapFirst = showRecapFirst(rosterOpen, autoOpenPay, payHighlight)
                            val recap: @Composable () -> Unit = {
                                EventRecap(
                                    eventId = eventId, ev = ev, state = ds, user = effectiveUser, canManage = isOwner || ds.isAdmin,
                                    viewModel = viewModel,
                                    onOpenPayments = onPayments, onOpenRanking = onRankings, onOpenHistory = onAllHistory, onViewSeason = onSeasonDetail,
                                    onShownChange = { recapVisible = it },
                                    onPayRowShown = { payRowShown = it },
                                    highlightPay = payHighlight,
                                    reported = recapReported, onReportedChange = { recapReported = it },
                                    open = recapOpen, onOpenChange = { recapOpen = it },
                                    justCompleted = recapJustCompleted, onJustCompletedChange = { recapJustCompleted = it },
                                )
                            }
                            val settledMatchEvents: @Composable () -> Unit = {
                            // Match events (ADR 0039): logged only once the game is settled.
                            val settledHistoryId = ds.postGame?.latestHistoryId
                            if (settledHistoryId != null && ds.postGame.gameEnded == true && !usesStructuredTennisScore(ds.event.sport, null)) {
                                Card(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                                    Box(Modifier.padding(16.dp)) {
                                        MatchEventsSection(
                                            events = ds.matchEvents?.events?.map {
                                                MatchEventItem(
                                                    scorerName = it.scorerName,
                                                    assistName = it.assistName,
                                                    minute = it.minute,
                                                    count = it.count,
                                                    ownGoal = it.ownGoal,
                                                    penalty = it.penalty,
                                                )
                                            } ?: emptyList(),
                                            players = (ds.event.players).map { MatchEventPlayer(it.id, it.name) },
                                            loading = ds.matchEventsLoading,
                                            saving = ds.matchEventsSaving,
                                            loadOnAppear = { viewModel.loadMatchEvents(eventId, settledHistoryId) },
                                            onAdd = { draft ->
                                                viewModel.addMatchEvent(
                                                    eventId,
                                                    settledHistoryId,
                                                    MatchEventRequest(
                                                        type = "goal",
                                                        team = draft.team,
                                                        minute = draft.minute,
                                                        count = draft.count,
                                                        ownGoal = draft.ownGoal,
                                                        penalty = draft.penalty,
                                                        scorerEventPlayerId = draft.scorerEventPlayerId,
                                                        scorerName = draft.scorerName,
                                                    ),
                                                )
                                            },
                                        )
                                    }
                                }
                            }
                            }
                            if (recapFirst) { key("event-recap") { recap() }; settledMatchEvents() }

                            // The next game: its date and time said once, then the viewer's answer.
                            if (gamePhase != NextGamePhase.None) {
                                // Reading the price is the web's rule: a guest may on an ownerless unlisted event (the
                                // server answers it — the link is the key), while editing it stays behind the session.
                                val mayViewPrice = canViewPrice(
                                    canEdit = isOwner || ds.isAdmin || (isOwnerless && !ev.isPublic),
                                    isParticipant = myPlayer != null || ds.isPlayer,
                                    isOwnerless = isOwnerless,
                                    isPublic = ev.isPublic,
                                )
                                val cost = ds.cost?.takeIf { mayViewPrice && it.totalAmount > 0 }
                                val share = cost?.let { perPlayerShare(it.totalAmount, ev.maxPlayers) }?.takeIf { it > 0 }
                                val priceEach = if (cost != null && share != null) stringResource(R.string.story_price_each, formatMoney(share, cost.currency)) else null
                                val priceTotal = if (cost != null && canEdit) stringResource(R.string.story_price_total, formatMoney(cost.totalAmount, cost.currency)) else null
                                // The date and time, then the one line that says who collects the money: they belong together.
                                MatchDaySurface {
                                    NextGameHeader(
                                        ui = NextGameUi(
                                            phase = gamePhase, startMs = startMs, endMs = endMs,
                                            displayStartMs = if (gamePhase == NextGamePhase.SignupsSoon) ev.nextResetAt?.let { parseInstant(it)?.toEpochMilli() } ?: startMs else startMs,
                                            timezone = ev.timezone, showLabel = !recapFirst || nextGameLabelShown(recapVisible, ev.hasLastGame, ds.postGame != null),
                                            repeat = repeatLabelOf(ev.recurrenceRule.takeIf { ev.isRecurring }), durationMinutes = ev.durationMinutes,
                                            priceEach = priceEach, priceTotal = priceTotal,
                                            askForPrice = canEdit && ds.costLoaded && share == null,
                                        ),
                                        nowMs = nowMs,
                                        onSetPrice = onPayments,
                                    )
                                    if (gamePhase == NextGamePhase.Live && !isSetsScoringSport(ev.sport)) {
                                        // Shares the score block's own gate: no needless reads for set-scored sports,
                                        // and the loop stops when the screen leaves the foreground.
                                        PollWhileResumed(intervalMs = LIVE_SCORE_POLL_MS) { viewModel.refreshLiveScore(eventId) }
                                        val canScore = effectiveUser != null && (isOwner || ds.isAdmin || myPlayer != null || ds.isPlayer)
                                        LiveScore(
                                            ev.teamResults?.getOrNull(0)?.name ?: ev.teamOneName, ev.teamResults?.getOrNull(1)?.name ?: ev.teamTwoName,
                                            ds.liveScore?.scoreOne, ds.liveScore?.scoreTwo, canScore,
                                            { viewModel.incrementLiveScore(eventId, it) },
                                            { side, score -> viewModel.correctLiveScore(eventId, side, score) },
                                        )
                                    }
                                    WhoCollects(
                                        eventId = eventId,
                                        enabled = effectiveUser != null && cost != null && gamePhase.rosterOpen(),
                                        canManage = canEdit,
                                        recapVisible = recapVisible,
                                        onChoose = onPayments,
                                        onAddDetails = { path -> context.openInCustomTab(paymentDetailsUrl(viewModel.serverUrl(), path)) },
                                        viewModel = payerViewModel,
                                    )
                                }
                            }
                            // A one-off that has ended has no next game: "Play again?" stands in its place.
                            if (playAgain) {
                                val configuration = LocalConfiguration.current
                                val locale = remember(configuration) { configuration.locales[0] ?: java.util.Locale.getDefault() }
                                val nowEvery = stringResource(R.string.story_pa_now_every, weekdayOf(startMs, ev.timezone, locale))
                                val failedText = stringResource(R.string.story_pa_failed)
                                PlayAgain(
                                    view = playAgainView(canEdit, ev.ownerName),
                                    busy = playAgainBusy,
                                    error = playAgainError,
                                    onMakeWeekly = {
                                        if (!playAgainBusy) {
                                            playAgainBusy = true
                                            playAgainError = null
                                            viewModel.makeWeekly(eventId, reportError = false) { ok, _ ->
                                                playAgainBusy = false
                                                if (ok) scope.launch { snackbarHostState.showSnackbar(nowEvery, duration = SnackbarDuration.Short) } else playAgainError = failedText
                                            }
                                        }
                                    },
                                    onPlanAnother = onPlanAnother,
                                    onDismissError = { playAgainError = null },
                                )
                            }
                            if (effectiveUser?.name != null && rosterOpen) {
                                val callerBalance = ds.balance?.callerBalance
                                val debtGate = callerBalance != null && callerBalance.amount > 0 && (ds.balance?.enforcement ?: "off") != "off"
                                val currency = ds.cost?.currency ?: "EUR"
                                val userName = effectiveUser.name
                                // A row the organizer added under the viewer's own name counts as theirs here (it is what they can leave).
                                val rsvpPlayers = ev.players.map { if (myPlayer != null && it.id == myPlayer.id && it.userId == null) it.copy(userId = effectiveUser.id) else it }
                                val teamName = myPlayer?.let { me -> ev.teamResults?.firstOrNull { tr -> tr.members.any { it.name == me.name } }?.name }
                                RsvpRow(
                                    view = rsvpView(effectiveUser.id, rsvpPlayers, ev.maxPlayers, teamName, rsvp = ds.myRsvp),
                                    join = JoinUi(
                                        label = if (debtGate && callerBalance != null) stringResource(R.string.pay_and_join, formatMoney(callerBalance.amount, currency)) else stringResource(R.string.story_ng_im_in),
                                        note = if (debtGate && callerBalance != null) stringResource(R.string.owe_amount, formatMoney(callerBalance.amount, currency), callerBalance.gamesOwed) else null,
                                        enabled = !ds.paymentGateBlocked, highlightDebt = debtGate,
                                    ),
                                    busy = false,
                                    onJoin = { if (debtGate) viewModel.showPaymentNudge() else viewModel.addPlayer(eventId, userName, true) },
                                    onLeave = { leaveOpen = true },
                                    onDecline = {
                                        viewModel.declineRsvp(eventId) { ok ->
                                            scope.launch { snackbarHostState.showSnackbar(resources.getString(if (ok) R.string.story_ng_rsvp_no_toast else R.string.story_ng_rsvp_error), duration = SnackbarDuration.Short) }
                                        }
                                    },
                                )
                            }
                            if (!recapFirst) { key("event-recap") { recap() }; settledMatchEvents() }
                            // Signed out, the page is still a real invitation: a way to sign in, and the quiet add
                            // that posts just a name — the server's name/capacity/password rules decide the rest (#2182).
                            // A name this device already put on the list closes the add: the web does the same, so a
                            // successful add cannot invite a second tap the server answers with 409.
                            if (showsGuestEntry(hasProfile = effectiveUser != null, hasSession = hasSession) && !playAgain) {
                                val addedHereOnRoster = ds.addedHereNames.any { added ->
                                    ev.players.any { it.userId == null && normalizeForMatch(it.name) == added }
                                }
                                SignedOutEntry(
                                    rosterOpen = rosterOpen && showsGuestAdd(
                                        hasProfile = effectiveUser != null,
                                        hasSession = hasSession,
                                        addedHereOnRoster = addedHereOnRoster,
                                    ),
                                    busy = state.addingPlayer,
                                    onSignIn = onSignIn,
                                    onSubmit = { name -> viewModel.addPlayer(eventId, name, link = false) },
                                )
                            }
                            val renameFailedText = stringResource(R.string.story_tb_rename_failed)
                            val claimFailed = claimable?.let { stringResource(R.string.story_ng_claim_error, it.name) }
                            val onClaim: () -> Unit = {
                                if (claimable != null && !claiming) {
                                    claiming = true
                                    viewModel.claimPlayer(eventId, claimable.id) { ok ->
                                        claiming = false
                                        if (!ok && claimFailed != null) scope.launch { snackbarHostState.showSnackbar(claimFailed, duration = SnackbarDuration.Short) }
                                    }
                                }
                            }
                            if (claimable != null) {
                                Text(
                                    stringResource(R.string.story_ng_thats_you),
                                    style = StoryTextRole.Caption.style(),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.padding(vertical = 4.dp).testTag("claim-hint"),
                                )
                            }
                            // One roster: a single typographic list of names. Once teams are drawn they replace it (the same
                            // people, grouped, never listed twice).
                            val split = splitRoster(ev.players, ev.maxPlayers)
                            // Teams exist only for the game that is ahead or running: a finished game's teams are not the next game's.
                            val teamsDrawn = ev.teamResults?.size == 2 && teamsBlockVisible(gamePhase)
                            val removeRuleOf: (Player) -> RemoveRule = { p ->
                                removeRule(
                                    effectiveUser?.id,
                                    organizer = isOwner || ds.isAdmin,
                                    playerUserId = p.userId,
                                    addedHere = p.userId == null && normalizeForMatch(p.name) in ds.addedHereNames,
                                    nameMatch = myPlayer?.id == p.id && p.userId == null,
                                )
                            }
                            val onRemoveRow: (Player) -> Unit = { p ->
                                when (removeRuleOf(p)) {
                                    RemoveRule.Self -> leaveOpen = true
                                    RemoveRule.Direct -> viewModel.removePlayer(eventId, p.id)
                                    RemoveRule.ConfirmAccount, RemoveRule.ConfirmGuest -> removeConfirm = p
                                    RemoveRule.None -> Unit
                                }
                            }
                            if (ev.maxPlayers > 0 && !teamsDrawn && gamePhase != NextGamePhase.SignupsSoon && !playAgain) {
                                Column {
                                    LineupHeader(split.active.size, ev.maxPlayers)
                                    if (split.active.isEmpty()) {
                                        Text(stringResource(R.string.story_ng_lineup_empty), style = StoryTextRole.Caption.style(), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    } else {
                                        RosterRows(split.active, effectiveUser?.id, removeRuleOf, onRemoveRow, onUserClick, claimId = claimable?.id, claimBusy = claiming, onClaim = onClaim)
                                    }
                                }
                            }
                            // Teams: once drawn they ARE the roster, grouped (two columns, or the pitch). The organizer's draw
                            // control sits under the roster blocks, beside Manage lineup.
                            val teams = ev.teamResults.orEmpty()
                            // What's at stake: asked for whenever the drawn lineups change, only while the viewer is signed in.
                            val teamOneNames = teams.getOrNull(0)?.members?.map { it.name }.orEmpty()
                            val teamTwoNames = teams.getOrNull(1)?.members?.map { it.name }.orEmpty()
                            val stakesAsked = teamsDrawn && effectiveUser != null
                            LaunchedEffect(stakesAsked, teamOneNames, teamTwoNames) {
                                if (stakesAsked) viewModel.loadStakes(eventId, teamOneNames, teamTwoNames) else viewModel.loadStakes(eventId, emptyList(), emptyList())
                            }
                            val stakesData = state.stakes.takeIf { teamsDrawn }
                            val stakesScenario = stakesData?.scenarioAt(state.stakesScenario)
                            val stakesCrews = remember(stakesData) { stakesData?.let { crewMapFromLineup(it.lineup) }.orEmpty() }
                            val livePoints = stakesScenario?.let { liveContribution(teamOneNames, teamTwoNames, it.outcome) }.orEmpty()
                            val liveCrewScore = liveCrewRoundScore(teamOneNames + teamTwoNames, stakesCrews, livePoints)
                            val liveMembersByCrew = liveCrewMembers(teamOneNames + teamTwoNames, stakesCrews)
                            val crewNames = stakesCrews.mapNotNull { (name, crew) -> crew?.let { name to it.crewName } }.toMap()
                            var stakesOpen by rememberSaveable { mutableStateOf(false) }
                            if (teamsDrawn) {
                                val canMoveTeams = effectiveUser != null && (isOwner || ds.isAdmin || myPlayer != null || ds.isPlayer)
                                TeamsSection(
                                    ui = TeamsUi(
                                        teams = teams,
                                        sport = ev.sport,
                                        viewerTeam = viewerTeamIndex(teams, ev.players, effectiveUser),
                                        viewerName = myPlayer?.name,
                                        canMove = canMoveTeams,
                                        ratings = state.teamRatings?.takeIf { showRatings(ev.balanced, ev.hideEloInTeams, ev.eloEnabled, isOwner || ds.isAdmin) },
                                        positions = ev.players.mapNotNull { p -> p.position?.let { p.name to it } }.toMap(),
                                        playerIds = ev.players.associate { it.name to it.id },
                                        userIds = ev.players.mapNotNull { p -> p.userId?.let { p.name to it } }.toMap(),
                                        drawnEarly = split.active.size < ev.maxPlayers,
                                        arrived = state.teamMoveAnimation?.playerName,
                                        claimName = claimable?.name,
                                        claimBusy = claiming,
                                        canRename = canEdit,
                                        crews = crewNames,
                                        crewChips = stakesScenario?.let { crewChips(it, liveCrewScore) },
                                        hasStakes = stakesData != null,
                                        balance = ev.teamBalance,
                                    ),
                                    mode = state.teamViewMode,
                                    onMode = { viewModel.setTeamViewMode(it) },
                                    onMove = { pid, name, toTeamOne -> viewModel.movePlayerToTeam(eventId, pid, name, toTeamOne) },
                                    onProfile = onUserClick,
                                    onClaim = onClaim,
                                    onOpenStakes = { stakesOpen = true },
                                    onRename = { index, name ->
                                        viewModel.renameTeam(eventId, index, name, one = ev.teamOneName, two = ev.teamTwoName) { ok ->
                                            scope.launch { snackbarHostState.showSnackbar(if (ok) resources.getString(R.string.story_tb_renamed, name) else renameFailedText, duration = SnackbarDuration.Short) }
                                        }
                                    },
                                )
                            }
                            if (stakesOpen && stakesData != null && teams.size == 2) {
                                StakesSheet(
                                    data = stakesData,
                                    scenarioIndex = state.stakesScenario,
                                    onScenario = { viewModel.setStakesScenario(it) },
                                    teamNames = teamLabel(teams[0].name, 0) to teamLabel(teams[1].name, 1),
                                    crewOf = { crewNames[it] },
                                    stakes = stakesScenario?.let { stakeMap(it, livePoints) }.orEmpty(),
                                    liveCrewScore = liveCrewScore,
                                    liveCrewMembers = liveMembersByCrew,
                                    onDismiss = { stakesOpen = false },
                                )
                            }
                            // Add a friend: one dashed capsule (what is left, and the way to fill it) that opens the add panel.
                            // A signed-out viewer gets the quiet "add just your name" entry above instead.
                            if (rosterOpen && ev.maxPlayers > 0 && signedIn) {
                                if (adding) {
                                    // The offer must not outlive this panel: on rotation it is
                                    // disposed while the ViewModel keeps knowPreferred, which
                                    // would hide both cards until the panel was reopened.
                                    DisposeKnowPlayerOfferOnExit { viewModel.dismissKnowPlayerOffer(eventId) }
                                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        AddPlayerHeroSection(eventId, ds, viewModel, currentNames, pendingAddSetter = { pendingAdd = it })
                                        // Post-add deck: the player just added owns the shared deck,
                                        // inline so the field stays usable for the next name.
                                        if (ds.knowPreferred != null) {
                                            // Finish keeps knowPreferred until the panel closes, so the
                                            // acknowledgement must render with a null pair here as well.
                                            KnowPlayerParticipantCard(
                                                next = ds.knowNext,
                                                busy = ds.knowBusy,
                                                doneAcknowledged = ds.knowDoneAcknowledged,
                                                onAnswer = { choice -> viewModel.answerKnowPlayer(eventId, choice) },
                                                onDismissDone = { viewModel.dismissKnowPlayerDone() },
                                            )
                                        }
                                        TextButton(
                                            onClick = { adding = false; viewModel.dismissKnowPlayerOffer(eventId) },
                                            modifier = Modifier.align(Alignment.End),
                                        ) { Text(stringResource(R.string.cancel)) }
                                    }
                                } else {
                                    AddCapsule(spotsLeft = split.spotsLeft, onOpen = { adding = true })
                                }
                                if (!teamsDrawn && split.spotsLeft > 0) {
                                    Text(
                                        stringResource(R.string.story_tb_auto_draw),
                                        style = StoryTextRole.Caption.style(),
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.testTag("auto-draw-note"),
                                    )
                                }
                            }
                            // Someone who joined after the draw is on the roster and in no team: listed on their own, not lost.
                            val undrawn = if (teamsDrawn) undrawnPlayers(split.active, teams, ::normalizeForMatch) else emptyList()
                            if (undrawn.isNotEmpty()) {
                                Column(Modifier.testTag("undrawn")) {
                                    Text(
                                        stringResource(R.string.story_tb_not_drawn),
                                        style = StoryTextRole.Section.style(),
                                        modifier = Modifier.heightIn(min = 44.dp).semantics { heading() },
                                    )
                                    RosterRows(undrawn, effectiveUser?.id, removeRuleOf, onRemoveRow, onUserClick, numbered = false, tag = "undrawn-list", claimId = claimable?.id, claimBusy = claiming, onClaim = onClaim)
                                }
                            }
                            // Whoever the drawn teams already name is playing wherever the roster says they are: not "on the bench".
                            val waiting = if (teamsDrawn) benchWithoutDrawn(split.bench, teams, ::normalizeForMatch) else split.bench
                            if (waiting.isNotEmpty() && gamePhase != NextGamePhase.SignupsSoon && !playAgain) {
                                BenchList(waiting, effectiveUser?.id, removeRuleOf, onRemoveRow, onUserClick, claimId = claimable?.id, claimBusy = claiming, onClaim = onClaim)
                            }
                            if (!playAgain) WaitingRow(waitingCounts(ev.invited.size, ev.declined.size)) {
                                Column {
                                    if (ev.invited.isNotEmpty()) {
                                        Text(stringResource(R.string.story_ng_invited_heading), style = StoryTextRole.Section.style())
                                        ev.invited.forEach { inv ->
                                            val inviteActionId = inv.inviteId ?: inv.id
                                            InvitedRow(
                                                player = inv,
                                                resending = state.resendingInviteId == inviteActionId,
                                                removing = state.retractingInviteId == inviteActionId,
                                                onResend = { resendTarget = inv },
                                                onRemove = { retractTarget = inv },
                                            )
                                        }
                                    }
                                    if (ev.declined.isNotEmpty()) {
                                        Text(stringResource(R.string.story_ng_declined_heading), style = StoryTextRole.Section.style(), modifier = Modifier.padding(top = if (ev.invited.isNotEmpty()) 8.dp else 0.dp))
                                        ev.declined.forEach { Text(it.name, style = StoryTextRole.Caption.style(), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.heightIn(min = 44.dp)) }
                                    }
                                }
                            }
                            // The organizer's draw control, with Manage lineup beside it. Drawing again lives here, with the teams.
                            val manageLineup: @Composable () -> Unit = {
                                if (canEdit && rosterOpen && split.active.isNotEmpty()) {
                                    TextButton(onClick = { manageOpen = true }, modifier = Modifier.heightIn(min = 48.dp)) {
                                        Text(stringResource(R.string.story_menu_manage_lineup), style = StoryTextRole.Label.style())
                                    }
                                }
                            }
                            if (canEdit && teamsBlockVisible(gamePhase)) {
                                DrawRow(
                                    hasTeams = teamsDrawn,
                                    count = split.active.size,
                                    max = ev.maxPlayers,
                                    canBalance = ev.eloEnabled || ev.balanced,
                                    balancedDefault = ev.balanced,
                                    busy = state.teamShuffleAnimation,
                                    onDraw = { balanced -> viewModel.randomize(eventId, balanced) },
                                    adminActions = manageLineup,
                                )
                            } else if (!playAgain) {
                                manageLineup()
                            }
                            // History
                            if (ds.history.isNotEmpty()) {
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                    Text("History", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, modifier = Modifier.semantics { heading() })
                                    TextButton(onClick = onLog) { Text(stringResource(R.string.view_log), style = MaterialTheme.typography.bodySmall) }
                                }
                                ds.history.take(2).forEach { h ->
                                    Card(Modifier.fillMaxWidth().clickable { onHistoryClick(h.id) }) {
                                        Column(Modifier.padding(12.dp)) {
                                            Text(formatEventDateInTz(h.dateTime, ev.timezone), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.outline)
                                            if (h.scoreOne != null && h.scoreTwo != null) Text("${h.teamOneName} ${h.scoreOne} \u2013 ${h.scoreTwo} ${h.teamTwoName}", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                                            h.eloUpdates?.takeIf { it.isNotEmpty() }?.let { ups ->
                                                Row(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                                    ups.forEach { eu -> Text("${eu.name} ${if (eu.delta > 0) "+" else ""}${eu.delta}", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = if (eu.delta > 0) MaterialTheme.colorScheme.primary else if (eu.delta < 0) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.outline) }
                                                }
                                            }
                                        }
                                    }
                                }
                                if (ds.history.size > 2) TextButton(onClick = onAllHistory, modifier = Modifier.fillMaxWidth()) { Text("See all games", color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold) }
                            }
                            // The quietest thing on the page: one notification row, only while there is something to ask.
                            EventPushQuietRow(
                                state = pushRow,
                                onEnable = {
                                    if (shouldRequestNotificationPermission(
                                            sdkInt = Build.VERSION.SDK_INT,
                                            isAuthenticated = true,
                                            isReady = true,
                                            isGranted = notificationPermission?.status?.isGranted == true,
                                            userInitiated = true,
                                        )
                                    ) {
                                        viewModel.markNotificationPermissionRequested()
                                        notificationPermission?.launchPermissionRequest()
                                    } else {
                                        openNotificationSettings(context)
                                    }
                                },
                                onDismiss = { viewModel.dismissEventPushRow() },
                                onOpenSettings = { openNotificationSettings(context) },
                            )
                            Spacer(Modifier.height(40.dp))
                        }
                    }
                }
                if (leaveOpen && myPlayer != null) {
                    AlertDialog(
                        onDismissRequest = { leaveOpen = false },
                        title = { Text(stringResource(R.string.story_leave_dialog_self_title)) },
                        text = { Text(stringResource(R.string.story_leave_dialog_self_body_no_warn)) },
                        confirmButton = { TextButton(onClick = { leaveOpen = false; viewModel.removePlayer(eventId, myPlayer.id) }) { Text(stringResource(R.string.story_leave_dialog_confirm_self)) } },
                        dismissButton = { TextButton(onClick = { leaveOpen = false }) { Text(stringResource(R.string.story_leave_dialog_cancel)) } },
                    )
                }
                removeConfirm?.let { target ->
                    val guest = removeRule(effectiveUser?.id, organizer = isOwner || ds.isAdmin, playerUserId = target.userId) == RemoveRule.ConfirmGuest
                    AlertDialog(
                        onDismissRequest = { removeConfirm = null },
                        title = { Text(stringResource(R.string.story_leave_dialog_organizer_title, target.name)) },
                        text = {
                            Text(
                                stringResource(R.string.story_leave_dialog_organizer_body_no_warn, target.name) +
                                    if (guest) " " + stringResource(R.string.story_ng_remove_guest_body) else "",
                            )
                        },
                        confirmButton = { TextButton(onClick = { removeConfirm = null; viewModel.removePlayer(eventId, target.id) }) { Text(stringResource(R.string.story_leave_dialog_confirm_organizer)) } },
                        dismissButton = { TextButton(onClick = { removeConfirm = null }) { Text(stringResource(R.string.story_leave_dialog_cancel)) } },
                    )
                }
                if (manageOpen && rosterOpen) {
                    ManageLineupSheet(
                        players = ev.players, maxPlayers = ev.maxPlayers, viewerId = effectiveUser?.id,
                        onMoveUp = { viewModel.movePlayerUp(eventId, it.id) },
                        onMoveDown = { viewModel.movePlayerDown(eventId, it.id) },
                        onSetPosition = { p, position -> viewModel.setPlayerPosition(eventId, p.name, position) },
                        onRemove = { viewModel.removePlayer(eventId, it.id) },
                        resetUndo = state.resetUndo != null,
                        onResetOrder = {
                            viewModel.resetPlayerOrder(eventId) { ok ->
                                // The same seam as every other sheet mutation: a refused reset belongs in the sheet,
                                // not in a snackbar the modal hides.
                                if (!ok) viewModel.reportError(resources.getString(R.string.story_ng_manage_error))
                            }
                        },
                        onUndoReset = { viewModel.undoResetOrder(eventId) },
                        onMoveTo = { p, index -> viewModel.movePlayerTo(eventId, p.id, index) },
                        removedName = state.undoData?.name,
                        onUndoRemove = { viewModel.undoRemove(eventId) },
                        error = state.error,
                        onDismissError = { viewModel.dismissError() },
                        onDismiss = { manageOpen = false },
                    )
                }
                if (menuOpen) {
                    EventMenuSheet(
                        groups = menu,
                        owner = ev.ownerId?.let { id -> ev.ownerName?.let { MenuOwner(id, it) } },
                        following = ds.isFollowing,
                        onSelect = { item ->
                            menuOpen = false
                            when (item) {
                                MenuItemId.Ics -> launchAddToCalendar(context, ev)
                                MenuItemId.History -> onAllHistory()
                                MenuItemId.Seasons -> onSeasons()
                                MenuItemId.Attendance -> onAttendance()
                                MenuItemId.Log -> onLog()
                                MenuItemId.Ratings -> onRankings()
                                MenuItemId.Payments -> onPayments()
                                MenuItemId.Notifications -> viewModel.showNotifications()
                                MenuItemId.Follow -> viewModel.toggleFollow(eventId)
                                MenuItemId.Edit, MenuItemId.Settings -> onSettings()
                                MenuItemId.Lineup -> manageOpen = true
                                MenuItemId.Cancel, MenuItemId.Watch, MenuItemId.Gcal -> Unit
                            }
                        },
                        onOpenOwner = { menuOpen = false; onUserClick(it) },
                        onDismiss = { menuOpen = false },
                    )
                }
                // Add-player confirm — Invite or Add for registered users (web parity),
                // plain Add for anonymous/new names. Uses the display event `ev` so the
                // demo event shows its own title/list instead of "joins null".
                pendingAdd?.let { pending ->
                    val isBench = ev.players.size >= ev.maxPlayers
                    val isRegistered = pending.userId != null
                    AlertDialog(
                        onDismissRequest = { pendingAdd = null },
                        title = { Text(if (isRegistered) "Add or invite ${pending.name}?" else "Add ${pending.name}?") },
                        text = {
                            Column {
                                Text(when {
                                    pending.email != null && isBench -> "${pending.name} will be invited by email (${pending.email}) and placed on the bench."
                                    pending.email != null -> "${pending.name} will be invited by email (${pending.email})."
                                    isBench -> "${pending.name} joins ${ev.title} \u2014 the list is full, so they go to the bench."
                                    else -> "${pending.name} joins ${ev.title}."
                                })
                                // Web parity (PR #833): silent link-only invite handed
                                // straight to the share sheet — nothing sent to the invitee.
                                // Available for guests too: their only invite path.
                                if (isRegistered) {
                                    Spacer(Modifier.height(8.dp))
                                    TextButton(
                                        onClick = {
                                            viewModel.shareInviteLink(eventId, requireNotNull(pending.userId), pending.name)
                                            pendingAdd = null
                                        },
                                        modifier = Modifier.fillMaxWidth(),
                                    ) { Text(stringResource(R.string.invite_share_link), color = MaterialTheme.colorScheme.primary) }
                                } else {
                                    Spacer(Modifier.height(8.dp))
                                    TextButton(
                                        onClick = {
                                            viewModel.shareGuestLink(eventId, pending.name)
                                            pendingAdd = null
                                        },
                                        modifier = Modifier.fillMaxWidth(),
                                    ) { Text(stringResource(R.string.invite_share_link), color = MaterialTheme.colorScheme.primary) }
                                }
                            }
                        },
                        confirmButton = {
                            if (isRegistered) TextButton(onClick = { viewModel.inviteSuggestion(eventId, requireNotNull(pending.userId), pending.name); pendingAdd = null }) { Text(stringResource(R.string.invite)) }
                            else TextButton(onClick = { viewModel.addPlayer(eventId, pending.name, link = false, email = pending.email, position = pending.position); pendingAdd = null }) { Text(stringResource(R.string.add_button)) }
                        },
                        dismissButton = {
                            if (isRegistered) TextButton(onClick = { viewModel.addPlayer(eventId, pending.name, link = false, email = pending.email, position = pending.position); pendingAdd = null }) { Text(stringResource(R.string.add_to_list)) }
                            else TextButton(onClick = { pendingAdd = null }) { Text(stringResource(R.string.cancel)) }
                        },
                    )
                }
            }
        }
    }
    // Invited-row action: confirm the resend, or share the invite link directly
    // through Android's share sheet (contacts / messaging apps).
    resendTarget?.let { target ->
        val actionId = target.inviteId ?: target.id
        AlertDialog(
            onDismissRequest = { resendTarget = null },
            title = { Text(stringResource(R.string.invite_resend_confirm_title, target.name)) },
            text = {
                Column {
                    Text(stringResource(R.string.invite_resend_confirm_body))
                    val labels = channelLabels(target.channels)
                    if (labels != null) { Spacer(Modifier.height(8.dp)); Text(labels, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    target.inviteUrl?.takeIf { it.isNotBlank() }?.let { url ->
                        Spacer(Modifier.height(16.dp))
                        TextButton(
                            onClick = {
                                val send = Intent(Intent.ACTION_SEND).apply {
                                    type = "text/plain"
                                    putExtra(Intent.EXTRA_TEXT, url)
                                }
                                context.startActivity(Intent.createChooser(send, inviteShareVia))
                                resendTarget = null
                            },
                            modifier = Modifier.align(Alignment.CenterHorizontally),
                        ) { Text(stringResource(R.string.invite_share_link), color = MaterialTheme.colorScheme.primary) }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { viewModel.resendInvite(eventId, actionId, target.name); resendTarget = null }) { Text(stringResource(R.string.invite_resend_confirm)) } },
            dismissButton = { TextButton(onClick = { resendTarget = null }) { Text(stringResource(R.string.cancel)) } },
        )
    }
    // Invited-row remove: confirm before retracting the pending invite.
    retractTarget?.let { target ->
        val actionId = target.inviteId ?: target.id
        AlertDialog(
            onDismissRequest = { retractTarget = null },
            title = { Text(stringResource(R.string.invite_retract_confirm_title, target.name)) },
            text = { Text(stringResource(R.string.invite_retract_confirm_body)) },
            confirmButton = { TextButton(onClick = { viewModel.retractInvite(eventId, actionId, target.name); retractTarget = null }) { Text(stringResource(R.string.invite_retract_confirm)) } },
            dismissButton = { TextButton(onClick = { retractTarget = null }) { Text(stringResource(R.string.cancel)) } },
        )
    }
    if (state.showPaymentNudge && user?.name != null) {
        val paymentTokens = expressiveTokens()
        val callerBalance = state.balance?.callerBalance
        val autoPayPref by viewModel.autoPayOnJoin.collectAsStateWithLifecycle()
        AlertDialog(onDismissRequest = { viewModel.dismissPaymentNudge() }, title = { Text(stringResource(R.string.settle_up_title)) }, text = {
            Column {
                if (callerBalance != null) Text(stringResource(R.string.owe_amount, formatMoney(callerBalance.amount, state.cost?.currency ?: "EUR"), callerBalance.gamesOwed))
                state.balance?.aggregate?.let { agg -> if (agg.totalCount > 0) { Spacer(Modifier.height(8.dp)); Text(stringResource(R.string.paid_for_last_game, agg.paidCount, agg.totalCount), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) } }
                Spacer(Modifier.height(16.dp))
                Row(verticalAlignment = Alignment.CenterVertically) { Text(stringResource(R.string.always_show_payment), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f)); Switch(checked = autoPayPref, onCheckedChange = { viewModel.setAutoPayOnJoin(it) }) }
            }
        }, confirmButton = { val userName = user?.name ?: ""; Button(onClick = { viewModel.markSentAndJoin(eventId, userName) }, colors = ButtonDefaults.buttonColors(containerColor = paymentTokens.colorFor(ExpressiveSemanticRole.Payment), contentColor = paymentTokens.onColorFor(ExpressiveSemanticRole.Payment))) { Text(if (callerBalance != null) stringResource(R.string.pay_and_join, formatMoney(callerBalance.amount, state.cost?.currency ?: "EUR")) else stringResource(R.string.sent_confirmation)) } }, dismissButton = { TextButton(onClick = { viewModel.joinWithoutPaying(eventId, user?.name ?: "") }) { Text(stringResource(R.string.join_pay_later)) } })
    }
}

internal fun shouldAnimateLiveIndicator(motion: ExpressiveMotion): Boolean = motion == ExpressiveMotion.Expressive

@Composable
internal fun PulsingDot(color: Color) {
    val motion = expressiveMotion()
    val description = stringResource(
        if (shouldAnimateLiveIndicator(motion)) R.string.live_indicator_pulsing else R.string.live_indicator_steady,
    )
    if (!shouldAnimateLiveIndicator(motion)) {
        Box(Modifier.size(14.dp).semantics { contentDescription = description }.background(color, CircleShape))
    } else {
        val t = rememberInfiniteTransition(label = "pulse")
        val a by t.animateFloat(
            initialValue = 1f,
            targetValue = 0.2f,
            animationSpec = infiniteRepeatable(
                tween(750),
                RepeatMode.Reverse,
            ),
            label = "pulseA",
        )
        Box(Modifier.size(14.dp).semantics { contentDescription = description }.alpha(a).background(color, CircleShape))
    }
}

internal fun eventShareText(ev: EventDetail, url: String): String {
    val spots = ev.maxPlayers - ev.players.size
    return "${sportEmoji(ev.sport)} ${ev.title}\n${formatEventDateInTz(ev.dateTime, ev.timezone)}" +
        (if (ev.location.isNotBlank()) "\n📍 ${ev.location}" else "") +
        "\n👥 ${if (spots > 0) "$spots spot(s) left" else "Full"}\n\n$url"
}

private fun launchEventShare(context: Context, ev: EventDetail, url: String, chooserTitle: String) {
    val send = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_TEXT, eventShareText(ev, url))
    }
    context.startActivity(Intent.createChooser(send, chooserTitle))
}

/** What this client has nowhere to send the viewer to: the web's watch scorer, Cancel game and the second calendar. */
internal val ANDROID_HIDDEN_MENU_ITEMS = setOf(MenuItemId.Gcal, MenuItemId.Watch, MenuItemId.Cancel)

private fun launchAddToCalendar(context: Context, ev: EventDetail) {
    val start = parseInstant(ev.dateTime) ?: return
    val end = start.plus(Duration.ofMinutes(ev.durationMinutes.toLong()))
    val intent = Intent(Intent.ACTION_INSERT).apply {
        data = CalendarContract.Events.CONTENT_URI
        putExtra(CalendarContract.Events.TITLE, ev.title)
        putExtra(CalendarContract.Events.EVENT_LOCATION, ev.location)
        putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, start.toEpochMilli())
        putExtra(CalendarContract.EXTRA_EVENT_END_TIME, end.toEpochMilli())
    }
    runCatching { context.startActivity(intent) }
}

internal fun usesStructuredTennisScore(eventSport: String?, history: GameHistory?): Boolean {
    val isTennis = eventSport?.lowercase() in setOf("tennis", "tennis-singles", "tennis-doubles", "padel") || history?.scoringType == "tennis"
    if (!isTennis) return false
    // A nullable scoreSets field distinguishes a legacy scalar tennis result
    // from a structured editor that has been explicitly started. A blank
    // history has no scalar baseline, so it should open the set editor.
    return history?.scoreSets != null || history?.scoreOne == null || history.scoreTwo == null
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AddPlayerHeroSection(eventId: String, state: EventScreenState, viewModel: EventDetailViewModel, currentNames: Set<String>, pendingAddSetter: (PendingAdd)->Unit) {
    var query by remember { mutableStateOf("") }
    var expanded by remember { mutableStateOf(false) }
    var choice by remember { mutableStateOf<CoPlaySuggestion?>(null) }
    var selectedPosition by remember { mutableStateOf<String?>(null) }
    val context = LocalContext.current
    val isEmail = query.contains("@") && query.contains(".")
    // Merged suggestions: this event's history + global co-players, with a
    // transparent source label per entry.
    val mergedSuggestions = remember(state.knownPlayers, state.coPlayers, currentNames) {
        mergePlayerSuggestions(state.knownPlayers, state.coPlayers, currentNames)
    }
    val filtered by remember(query, mergedSuggestions) {
        derivedStateOf {
            if (query.isBlank()) emptyList()
            else mergedSuggestions.filter { it.name.lowercase().contains(query.lowercase()) }.take(5)
        }
    }
    val showDropdown = expanded && (filtered.isNotEmpty() || query.isNotBlank())

    val contactPicker = rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == android.app.Activity.RESULT_OK) {
            result.data?.data?.let { uri ->
                runCatching {
                    context.contentResolver.query(uri, arrayOf(android.provider.ContactsContract.CommonDataKinds.Email.ADDRESS, android.provider.ContactsContract.CommonDataKinds.Email.DISPLAY_NAME), null, null, null)?.use { c ->
                        if (c.moveToFirst()) {
                            val n = c.getString(1)?.takeIf { it.isNotBlank() } ?: ""
                            val e = c.getString(0)?.takeIf { it.isNotBlank() }
                            if (e != null) { viewModel.addPlayer(eventId, n, link=false, email=e, position=selectedPosition); query=""; expanded=false } else { query=n; expanded=true }
                        }
                    }
                }
            }
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        ExposedDropdownMenuBox(
            expanded = showDropdown,
            onExpandedChange = { expanded = it }
        ) {
            OutlinedTextField(
                value = query,
                onValueChange = {
                    query = it
                    expanded = it.isNotBlank()
                },
                placeholder = { Text(stringResource(R.string.add_player_placeholder)) },
                leadingIcon = { Icon(Icons.Default.PersonAdd, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant) },
                trailingIcon = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (query.isNotBlank()) {
                            IconButton(onClick = { query = ""; expanded = false }, modifier = Modifier.size(32.dp)) {
                                Icon(Icons.Default.Clear, contentDescription = stringResource(R.string.cancel), tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(16.dp))
                            }
                        }
                        IconButton(onClick = { contactPicker.launch(Intent(Intent.ACTION_PICK, android.provider.ContactsContract.CommonDataKinds.Email.CONTENT_URI)) }, modifier = Modifier.size(32.dp)) {
                            Icon(Icons.Default.Contacts, contentDescription = stringResource(R.string.add_from_contacts), tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(18.dp))
                        }
                        FilledTonalIconButton(
                            onClick = {
                                if (query.isNotBlank()) {
                                    // Exact match against merged suggestions → confirm dialog; otherwise direct add
                                    val exact = mergedSuggestions.find { it.name.equals(query.trim(), ignoreCase = true) }
                                    if (exact != null) pendingAddSetter(PendingAdd(exact.name, userId = exact.userId, position = selectedPosition)) else viewModel.addPlayer(eventId, query.trim(), position = selectedPosition)
                                    query = ""; expanded = false
                                }
                            },
                            enabled = query.isNotBlank(),
                            modifier = Modifier.size(36.dp),
                            colors = IconButtonDefaults.filledTonalIconButtonColors(containerColor = MaterialTheme.colorScheme.primary, contentColor = MaterialTheme.colorScheme.onPrimary)
                        ) {
                            Icon(Icons.Default.Add, contentDescription = stringResource(R.string.add_button), modifier = Modifier.size(18.dp))
                        }
                        Spacer(Modifier.width(4.dp))
                    }
                },
                shape = RoundedCornerShape(28.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = MaterialTheme.colorScheme.primary,
                    unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
                    focusedContainerColor = MaterialTheme.colorScheme.surface,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surface
                ),
                singleLine = true,
                modifier = Modifier.menuAnchor(ExposedDropdownMenuAnchorType.PrimaryEditable).fillMaxWidth()
            )
            ExposedDropdownMenu(
                expanded = showDropdown,
                onDismissRequest = { expanded = false }
            ) {
                filtered.forEach { s ->
                    DropdownMenuItem(
                        text = {
                            Column {
                                Text(s.name, style = MaterialTheme.typography.bodyMedium)
                                Text(
                                    when {
                                        s.gamesPlayedHere > 0 -> "${s.gamesPlayedHere} games here"
                                        s.coPlayCount > 0 -> "played with you ${s.coPlayCount}\u00d7"
                                        else -> "suggested"
                                    },
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        },
                        leadingIcon = {
                            Icon(
                                if (s.source == SuggestionSource.EVENT) Icons.Default.History else Icons.Default.Group,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                                tint = if (s.source == SuggestionSource.EVENT) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.tertiary,
                            )
                        },
                        onClick = { pendingAddSetter(PendingAdd(s.name, userId = s.userId, position = selectedPosition)); query = ""; expanded = false }
                    )
                }
                if (query.isNotBlank() && filtered.none { it.name.equals(query.trim(), ignoreCase = true) }) {
                    DropdownMenuItem(
                        text = { Text("Add \"${query.trim()}\" as new player", fontStyle = androidx.compose.ui.text.font.FontStyle.Italic) },
                        leadingIcon = { Icon(Icons.Default.PersonAdd, contentDescription = null, modifier = Modifier.size(18.dp)) },
                        onClick = { pendingAddSetter(PendingAdd(query.trim(), position = selectedPosition)); query = ""; expanded = false }
                    )
                }
                if (isEmail) {
                    DropdownMenuItem(
                        text = { Text("Invite by email: ${query.trim()}") },
                        leadingIcon = { Icon(Icons.Default.Email, contentDescription = null, modifier = Modifier.size(18.dp)) },
                        onClick = {
                            val namePart = query.substringBefore("@").ifBlank { query.trim() }
                            viewModel.addPlayer(eventId, namePart, link = false, email = query.trim(), position = selectedPosition); query = ""; expanded = false
                        }
                    )
                }
            }
        }

        // Optional position for the row being added. "None" is the default, so an
        // event that never asks for positions is unchanged.
        Row(
            modifier = Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                stringResource(R.string.position_label),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            for (option in listOf(null, "GK", "DEF", "MID", "FWD")) {
                FilterChip(
                    selected = selectedPosition == option,
                    onClick = { selectedPosition = option },
                    label = { Text(positionLabel(option)) },
                )
            }
        }

        // Quick suggestions when empty — merged list, labeled by source
        if (query.isBlank() && mergedSuggestions.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("Suggestions", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (s in mergedSuggestions.take(5)) {
                        AssistChip(
                            onClick = { pendingAddSetter(PendingAdd(s.name, userId = s.userId, position = selectedPosition)) },
                            label = {
                                Column {
                                    Text(s.name, style = MaterialTheme.typography.labelLarge)
                                    Text(
                                        when {
                                            s.gamesPlayedHere > 0 -> "${s.gamesPlayedHere}g here"
                                            s.coPlayCount > 0 -> "${s.coPlayCount}\u00d7 with you"
                                            else -> "suggested"
                                        },
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            },
                            leadingIcon = {
                                Icon(
                                    if (s.source == SuggestionSource.EVENT) Icons.Default.History else Icons.Default.Group,
                                    contentDescription = null,
                                    modifier = Modifier.size(16.dp),
                                    tint = if (s.source == SuggestionSource.EVENT) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.tertiary,
                                )
                            }
                        )
                    }
                }
            }
        }
        if (state.coPlaySuggestions.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Frequently played with", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (s in state.coPlaySuggestions) {
                            AssistChip(
                                onClick = { choice = s },
                                label = { Text(s.name) },
                                leadingIcon = { Icon(Icons.Default.Group, contentDescription = null, modifier = Modifier.size(16.dp)) }
                            )
                        }
                    }
                }
                choice?.let { sel ->
                    AlertDialog(
                        onDismissRequest = { choice = null },
                        title = { Text("Invite ${sel.name}?") },
                        text = { Text("${sel.name} has played ${sel.gamesPlayed} games with you. Add them directly to the roster or send them an invite to join?") },
                        confirmButton = {
                            TextButton(onClick = { viewModel.inviteSuggestion(eventId, sel.userId, sel.name); choice = null }) { Text("Invite") }
                        },
                        dismissButton = {
                            TextButton(onClick = { viewModel.addPlayer(eventId, sel.name, link = false); choice = null }) { Text("Add to list") }
                        }
                    )
                }
            }
        }
    }

@Composable
private fun NotificationToggleRow(label: String, muted: Boolean?, description: String? = null, onToggle: (Boolean?) -> Unit) {
    val enabled = muted != true
    Row(Modifier.fillMaxWidth().padding(vertical=4.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).padding(end = 12.dp)) {
            Text(label, style = MaterialTheme.typography.bodyLarge)
            if (description != null) {
                Text(description, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        Switch(checked = enabled, onCheckedChange = { c -> onToggle(if (c) null else true) })
    }
}

// Keep legacy small views for preview compat

private fun demoStateForHero(): EventScreenState {
    val now = java.time.Instant.now()
    val ev = demoEventForPreview(now.plus(java.time.Duration.ofHours(5)), false, null, "Weekly · Thu 19:00")
    val history = listOf(
        GameHistory(id = "h1", dateTime = now.minus(java.time.Duration.ofDays(7)).toString(), scoreOne = 5, scoreTwo = 3, teamOneName = "Whites", teamTwoName = "Blues", eloUpdates = listOf(EloUpdate("Marta", 12), EloUpdate("João", -8))),
        GameHistory(id = "h2", dateTime = now.minus(java.time.Duration.ofDays(14)).toString(), scoreOne = 2, scoreTwo = 2, teamOneName = "Whites", teamTwoName = "Blues"),
    )
    val payments = listOf(PaymentSnapshotEntry("Marta", 5.0, "paid"), PaymentSnapshotEntry("João", 5.0, "pending"), PaymentSnapshotEntry("Alex", 5.0, "paid"))
    val postGame = PostGameStatus(gameEnded = true, hasScore = false, hasCost = true, allPaid = false, allComplete = false, isParticipant = true, isPlayer = true, latestHistoryId = "h1", costAmount = 15.0, hasPendingPastPayments = false, paymentsSnapshot = payments, mvpEnabled = true, mvpComplete = false, paidAggregate = PaidAggregate(2,3))
    val balance = BalanceResponse(enforcement = "nudge", callerBalance = PlayerBalance("João", 5.0, 1, 3), aggregate = BalanceAggregate(6,9))
    val demoMvp = MvpResponse(mvp = null, votes = emptyList(), isVotingOpen = true, hasVoted = false, totalVotes = 0)
    val demoCost = EventCost(totalAmount = 30.0, currency = "EUR")
    val demoCoPlayers = listOf(CoPlayer("Bruno", "u-bruno", null, 6), CoPlayer("Diana", "u-diana", null, 3))
    return EventScreenState(loading = false, event = ev, history = history, knownPlayers = listOf(KnownPlayer("Rui",12), KnownPlayer("Sofia",8)), postGame = postGame, postGamePayments = payments, mvp = demoMvp, cost = demoCost, coPlayers = demoCoPlayers, isFollowing = true, isPlayer = false, isAdmin = true, balance = balance, coPlaySuggestions = listOf(CoPlaySuggestion("u2","Marta", gamesPlayed=9), CoPlaySuggestion("u3","Alex", gamesPlayed=6)))
}

private fun demoEventForPreview(at: java.time.Instant, isRecurring: Boolean, nextResetAt: java.time.Instant?, recurrenceRule: String?): EventDetail {
    val players = listOf(
        Player("p1", "Marta", 0, "u2"),
        Player("p2", "João", 1, "u_demo"),
        Player("p3", "Alex", 2, "u3"),
        Player("p4", "Sofia", 3),
        Player("p5", "Rui", 4),
        Player("p6", "Tiago", 5),
        Player("p7", "Inês", 6),
        Player("p8", "Nuno", 7),
        Player("p9", "Carla", 8),
    )
    return EventDetail(
        id = "demo", title = "Thursday 5-a-side", location = "Riverside Astro, Pitch 2", latitude = 38.7223, longitude = -9.1393,
        dateTime = at.toString(), timezone = "Europe/Lisbon", maxPlayers = 10, teamOneName = "Whites", teamTwoName = "Blues",
        sport = "football", durationMinutes = 90, isRecurring = isRecurring, recurrenceRule = recurrenceRule, nextResetAt = nextResetAt?.toString(),
        ownerId = "u_demo", ownerName = "João", isAdmin = true, eloEnabled = true, splitCostsEnabled = true, mvpEnabled = true,
        players = players,
        teamResults = listOf(
            TeamResult("t1", "Whites", listOf(TeamMember("p1", "Marta", 0, slot = 0), TeamMember("p3", "Alex", 1, slot = 1), TeamMember("p5", "Rui", 2, slot = 2))),
            TeamResult("t2", "Blues", listOf(TeamMember("p2", "João", 0, slot = 0), TeamMember("p4", "Sofia", 1, slot = 1), TeamMember("p6", "Tiago", 2, slot = 2))),
        ),
        invited = listOf(RosterPlayer("i1", "Hugo"), RosterPlayer("i2", "Beatriz")),
        declined = listOf(RosterPlayer("d1", "Marco")),
    )
}

@Composable fun SectionTitle(text: String) { Text(text, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelMedium, letterSpacing = 1.sp, modifier = Modifier.padding(top=16.dp, bottom=8.dp).semantics { heading() }) }
@Composable fun EventHeader(title: String, dateLabel: String, location: String, modifier: Modifier=Modifier) { Column(modifier){ Text(title, style=MaterialTheme.typography.titleLarge, modifier=Modifier.semantics{heading()}); Text(dateLabel, style=MaterialTheme.typography.bodyMedium, color=MaterialTheme.colorScheme.onSurfaceVariant); if(location.isNotBlank()) Text(location, style=MaterialTheme.typography.bodySmall, color=MaterialTheme.colorScheme.outline) } }
@Composable fun RosterStatusList(names: List<String>){ Card(modifier=Modifier.fillMaxWidth()){ Column{ names.forEachIndexed{i,n-> Text(n, style=MaterialTheme.typography.bodyMedium, color=MaterialTheme.colorScheme.onSurfaceVariant, modifier=Modifier.fillMaxWidth().padding(horizontal=16.dp, vertical=8.dp)); if(i<n.lastIndex) HorizontalDivider(color=MaterialTheme.colorScheme.outlineVariant) } } } }
@Composable fun PlayerListCard(players: List<Player>, currentUserId: String?, isOwner: Boolean, onRemove:(String)->Unit, onUserClick:(String)->Unit={}, modifier:Modifier=Modifier, isBench:Boolean=false){ Card(modifier=modifier.fillMaxWidth()){ Column{ players.forEachIndexed{i,p-> PlayerRow(player=p, isMe=p.userId==currentUserId, isBench=isBench, onRemove={onRemove(p.id)}, onUserClick=p.userId?.let{{onUserClick(it)}}?:{}, canRemove=isOwner||p.userId==currentUserId||p.userId==null); if(i<players.lastIndex) HorizontalDivider(color=MaterialTheme.colorScheme.outlineVariant) } } } }
/**
 * Full-page error state when an event could not be fetched and nothing is
 * cached. Friendly "sorry" copy plus retry and a way out to the games list.
 */
@Composable
private fun EventErrorPage(onRetry: () -> Unit, onBackToGames: () -> Unit, modifier: Modifier = Modifier) {
    Column(
        modifier.padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Box(
            Modifier.size(88.dp).clip(CircleShape).background(MaterialTheme.colorScheme.errorContainer),
            contentAlignment = Alignment.Center,
        ) {
            Icon(Icons.Default.CloudOff, contentDescription = null, tint = MaterialTheme.colorScheme.onErrorContainer, modifier = Modifier.size(40.dp))
        }
        Spacer(Modifier.height(24.dp))
        Text(
            stringResource(R.string.error_page_title),
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(8.dp))
        Text(
            stringResource(R.string.error_offline_message),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(24.dp))
        Button(onClick = onRetry, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.retry)) }
        TextButton(onClick = onBackToGames, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.back_to_games)) }
    }
}

internal fun shouldShowOfflineStaleBanner(
    refreshFailed: Boolean,
    hasCachedEvent: Boolean,
    isOnline: Boolean,
): Boolean = refreshFailed && hasCachedEvent && !isOnline

@Composable
private fun rememberNetworkAvailable(): Boolean {
    val connectivityManager = LocalContext.current
        .getSystemService(ConnectivityManager::class.java)
    var isOnline by remember(connectivityManager) {
        mutableStateOf(connectivityManager?.hasValidatedNetwork() == true)
    }

    DisposableEffect(connectivityManager) {
        if (connectivityManager == null) return@DisposableEffect onDispose {}

        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: android.net.Network) {
                isOnline = connectivityManager.hasValidatedNetwork()
            }

            override fun onLost(network: android.net.Network) {
                isOnline = connectivityManager.hasValidatedNetwork()
            }

            override fun onCapabilitiesChanged(
                network: android.net.Network,
                networkCapabilities: NetworkCapabilities,
            ) {
                isOnline = networkCapabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
            }
        }
        connectivityManager.registerDefaultNetworkCallback(callback)
        onDispose { connectivityManager.unregisterNetworkCallback(callback) }
    }
    return isOnline
}

private fun ConnectivityManager.hasValidatedNetwork(): Boolean =
    activeNetwork?.let { getNetworkCapabilities(it) }
        ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true

@Composable fun PlayerAvatar(name:String,image:String?,isMe:Boolean,onClick:()->Unit,modifier:Modifier=Modifier){ val bg=if(isMe) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant; val fg=if(isMe) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant; Box(modifier.size(24.dp).clip(CircleShape).background(bg).clickable(onClick=onClick), Alignment.Center){ if(image!=null) SubcomposeAsyncImage(model=image, contentDescription=name, modifier=Modifier.fillMaxSize(), loading={ InitialAvatar(name, fg) }, error={ InitialAvatar(name, fg) }) else InitialAvatar(name, fg) } }
@Composable fun PlayerRow(player: Player, isMe:Boolean=false, isBench:Boolean=false, canRemove:Boolean=false, onRemove:()->Unit={}, onUserClick:()->Unit={}, canEditPosition:Boolean=false, onPositionChange:(String?)->Unit={}, canReorder:Boolean=false, onMoveUp:()->Unit={}, onMoveDown:()->Unit={}, dimmed:Boolean=false, dragHandle:(@Composable ()->Unit)?=null){ ListItem(headlineContent={ Text("${player.name}${if(isMe) stringResource(R.string.you_suffix) else ""}", color=if(isBench) MaterialTheme.colorScheme.outline else MaterialTheme.colorScheme.onSurface, fontWeight=if(isMe) FontWeight.SemiBold else FontWeight.Normal, style=MaterialTheme.typography.bodyMedium)}, leadingContent={ if(player.userId!=null) PlayerAvatar(player.name, player.image, isMe, onUserClick) else Icon(Icons.Outlined.Person, stringResource(R.string.anonymous_player), tint=MaterialTheme.colorScheme.outline, modifier=Modifier.size(20.dp))}, trailingContent={
    Row(verticalAlignment = Alignment.CenterVertically) {
        // A row with no position renders exactly as before: no chip, no gap.
        player.position?.let { set ->
            var menu by remember { mutableStateOf(false) }
            Box {
                TextButton(onClick = { if (canEditPosition) menu = true }, contentPadding = PaddingValues(horizontal = 8.dp)) {
                    Text(positionLabel(set), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                }
                if (canEditPosition) {
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        for (option in listOf(null, "GK", "DEF", "MID", "FWD")) {
                            DropdownMenuItem(
                                text = { Text(positionLabel(option)) },
                                onClick = { menu = false; onPositionChange(option) },
                            )
                        }
                    }
                }
            }
        }
        if (canReorder) {
            IconButton(onClick = onMoveUp, modifier = Modifier.size(32.dp)) { Icon(Icons.Default.KeyboardArrowUp, stringResource(R.string.story_ng_manage_move_up, player.name), tint = MaterialTheme.colorScheme.outline, modifier = Modifier.size(16.dp)) }
            IconButton(onClick = onMoveDown, modifier = Modifier.size(32.dp)) { Icon(Icons.Default.KeyboardArrowDown, stringResource(R.string.story_ng_manage_move_down, player.name), tint = MaterialTheme.colorScheme.outline, modifier = Modifier.size(16.dp)) }
        }
        dragHandle?.invoke()
        if (canRemove) IconButton(onClick = onRemove, modifier = Modifier.size(32.dp).testTag("player-remove-${player.id}")) { Icon(Icons.Default.Close, stringResource(R.string.remove), tint = MaterialTheme.colorScheme.outline, modifier = Modifier.size(16.dp)) }
    }
}, colors=ListItemDefaults.colors(containerColor=Color.Transparent), modifier=Modifier.height(44.dp).alpha(if (dimmed) 0.4f else 1f)) }

/** GK/DEF/MID/FWD label, or the "none" dash. */
@Composable private fun positionLabel(position: String?): String = when (position) {
    "GK" -> stringResource(R.string.position_gk)
    "DEF" -> stringResource(R.string.position_def)
    "MID" -> stringResource(R.string.position_mid)
    "FWD" -> stringResource(R.string.position_fwd)
    else -> stringResource(R.string.position_none)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun InvitedRow(player: RosterPlayer, resending: Boolean, removing: Boolean, onResend: () -> Unit, onRemove: (() -> Unit)?) {
    val cooldown = resendCooldownRemaining(player.notifiedAt)
    val inCooldown = cooldown != null
    val tooltipState = rememberTooltipState()
    ListItem(
        headlineContent = { Text(player.name, style = MaterialTheme.typography.bodyMedium) },
        supportingContent = {
            channelLabels(player.channels)?.let { channels ->
                Text(channels, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        },
        leadingContent = { PlayerAvatar(player.name, player.image, false, {}) },
        trailingContent = {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                TooltipBox(
                    state = tooltipState,
                    tooltip = {
                        PlainTooltip {
                            Text(
                                cooldown?.let { stringResource(R.string.invite_resend_cooldown, formatCooldownRemaining(it)) }
                                    ?: stringResource(R.string.resend),
                            )
                        }
                    },
                    positionProvider = TooltipDefaults.rememberTooltipPositionProvider(TooltipAnchorPosition.Above),
                ) {
                    TextButton(
                        onClick = onResend,
                        enabled = !resending && !removing && !inCooldown,
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                    ) {
                        when {
                            resending -> CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                            inCooldown -> Text(formatCooldownRemaining(requireNotNull(cooldown)), color = MaterialTheme.colorScheme.outline)
                            else -> Text(stringResource(R.string.resend))
                        }
                    }
                }
                onRemove?.let {
                    IconButton(onClick = it, enabled = !removing && !resending, modifier = Modifier.size(32.dp)) {
                        if (removing) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                        else Icon(Icons.Default.Close, stringResource(R.string.remove), tint = MaterialTheme.colorScheme.outline, modifier = Modifier.size(16.dp))
                    }
                }
            }
        },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
    )
}

@Composable private fun channelLabels(channels: InviteChannels): String? {
    val labels = buildList {
        if (channels.email) add(stringResource(R.string.channel_email))
        if (channels.webPush) add(stringResource(R.string.channel_web_push))
        if (channels.appPush) add(stringResource(R.string.channel_app_push))
    }
    return labels.takeIf { it.isNotEmpty() }?.joinToString(", ")
}
@Composable fun HistoryCard(h: GameHistory, editingScoreId: String?, scoreOne: String, scoreTwo: String, onClick:()->Unit={}, onEditScore:()->Unit, onScoreOneChange:(String)->Unit, onScoreTwoChange:(String)->Unit, onSaveScore:()->Unit){ Card(modifier=Modifier.fillMaxWidth().padding(bottom=6.dp).clickable(onClick=onClick)){ Column(Modifier.padding(12.dp)){ Text(formatRelativeDate(h.dateTime), color=MaterialTheme.colorScheme.outline, style=MaterialTheme.typography.bodySmall); if(h.scoreOne!=null&&h.scoreTwo!=null) Text("${h.teamOneName} ${h.scoreOne} - ${h.scoreTwo} ${h.teamTwoName}", style=MaterialTheme.typography.titleSmall, modifier=Modifier.clickable(onClick=onEditScore)) else { if(editingScoreId==h.id){ Row(verticalAlignment=Alignment.CenterVertically, horizontalArrangement=Arrangement.spacedBy(8.dp), modifier=Modifier.padding(top=4.dp)){ OutlinedTextField(value=scoreOne, onValueChange=onScoreOneChange, modifier=Modifier.width(50.dp), singleLine=true); Text("-", color=MaterialTheme.colorScheme.outline, fontWeight=FontWeight.Bold); OutlinedTextField(value=scoreTwo, onValueChange=onScoreTwoChange, modifier=Modifier.width(50.dp), singleLine=true); Button(onClick=onSaveScore){ Text(stringResource(R.string.save)) } } } else TextButton(onClick=onEditScore){ Text(stringResource(R.string.add_score), color=MaterialTheme.colorScheme.primary, fontWeight=FontWeight.SemiBold)} } ; h.eloUpdates?.takeIf{it.isNotEmpty()}?.let{ ups-> Row(Modifier.padding(top=6.dp), horizontalArrangement=Arrangement.spacedBy(6.dp)){ ups.forEach{eu-> Text("${eu.name} ${if(eu.delta>0) "+" else ""}${eu.delta}", color=if(eu.delta>0) MaterialTheme.colorScheme.primary else if(eu.delta<0) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.outline, style=MaterialTheme.typography.labelSmall, fontWeight=FontWeight.SemiBold)}} } } } }


