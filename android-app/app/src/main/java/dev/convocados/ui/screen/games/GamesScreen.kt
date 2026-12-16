package dev.convocados.ui.screen.games

import androidx.compose.animation.AnimatedVisibilityScope
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.SharedTransitionScope
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.PersonAdd
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import dev.convocados.R
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.convocados.util.formatMoney
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.EventSummary
import dev.convocados.data.api.MyGamesResponse
import dev.convocados.data.api.CoPlaySuggestion
import dev.convocados.data.api.HomeResponse
import dev.convocados.data.api.HomeStake
import dev.convocados.data.api.HomeAction
import dev.convocados.data.api.HomeInvitation
import dev.convocados.data.api.HomeRosterAdd
import dev.convocados.data.api.ProfileEvent
import dev.convocados.data.api.PublicEvent
import dev.convocados.data.api.UpNextGame
import dev.convocados.data.repository.EventRepository
import dev.convocados.data.repository.RecentlyViewedEvent
import dev.convocados.designsystem.MatchDayTokens
import dev.convocados.designsystem.StoryNumeralRole
import dev.convocados.ui.screen.event.story.gameDateParts
import dev.convocados.ui.screen.event.story.featuredBoundary
import dev.convocados.ui.screen.event.story.featuredDisplayInstant
import kotlinx.coroutines.delay
import dev.convocados.ui.theme.MatchDaySurface
import dev.convocados.ui.theme.style
import dev.convocados.ui.theme.contentMaxWidthDp
import dev.convocados.ui.theme.layoutForWidthDp
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import javax.inject.Inject
import androidx.compose.material.icons.filled.SportsSoccer
import androidx.compose.material.icons.filled.SportsBasketball
import androidx.compose.material.icons.filled.SportsVolleyball
import androidx.compose.material.icons.filled.SportsTennis
import androidx.compose.material.icons.filled.SportsRugby
import androidx.compose.material.icons.filled.SportsHandball
import androidx.compose.material.icons.filled.SportsHockey
import androidx.compose.material.icons.filled.SportsBaseball
import androidx.compose.material.icons.filled.SportsCricket
import androidx.compose.material.icons.filled.SportsMartialArts
import androidx.compose.material.icons.filled.Public
import androidx.compose.material.icons.filled.GroupAdd
import androidx.compose.material.icons.filled.Scoreboard
import androidx.compose.material.icons.filled.Payments
import androidx.compose.material.icons.filled.HowToVote
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Stadium
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Archive
import androidx.compose.material.icons.filled.Unarchive
import androidx.compose.foundation.combinedClickable
import androidx.compose.ui.platform.LocalContext
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon

/** ADR 0025: a managed game plus its ranked co-play invite candidates. */
data class GameSuggestions(val game: EventSummary, val suggestions: List<CoPlaySuggestion>)

@HiltViewModel
class GamesViewModel @Inject constructor(
    private val repository: EventRepository,
    private val api: ConvocadosApi,
    private val tokenStore: dev.convocados.data.auth.TokenStore,
    private val settingsStore: dev.convocados.data.datastore.SettingsStore,
) : ViewModel() {
    private val _refreshing = MutableStateFlow(false)
    val refreshing: StateFlow<Boolean> = _refreshing

    // ADR 0041: signed-in Home feed (Up next + Discover), network-first. Kept
    // out of Room — it is inherently live; on failure the previous value stays.
    private val _home = MutableStateFlow<HomeResponse?>(null)
    val home: StateFlow<HomeResponse?> = _home

    val ownedGames = repository.getEventsByType("owned")
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val adminGames = repository.getEventsByType("admin")
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val followedGames = repository.getEventsByType("followed")
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val archivedOwned = repository.getEventsByType("archivedOwned")
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    /** Events opened recently (incl. link visits) — one-tap return. */
    val recentlyViewed = repository.recentlyViewed()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    /** Past events the user participated in (own profile `joined`), ELO-independent. */
    private val _participatedEvents = MutableStateFlow<List<ProfileEvent>>(emptyList())
    val participatedEvents: StateFlow<List<ProfileEvent>> = _participatedEvents

    // ADR 0025: "Suggested players for your games" — co-play invite candidates
    // for the 3 nearest upcoming managed games.
    private val _suggestionsPanel = MutableStateFlow<List<GameSuggestions>>(emptyList())
    val suggestionsPanel: StateFlow<List<GameSuggestions>> = _suggestionsPanel

    init { refresh() }

    fun refresh() {
        viewModelScope.launch {
            _refreshing.value = true
            repository.refreshMyGames()
            loadHome()
            _refreshing.value = false
            loadSuggestionsPanel()
            loadParticipatedEvents()
        }
    }

    private suspend fun loadHome() {
        runCatching { api.fetchHome() }.onSuccess { _home.value = it }
    }

    // #1166: growth prompt — visible when the feed flags it and the viewer
    // hasn't dismissed it (a session flag for instant hide plus a 30-day
    // DataStore cooldown so it survives restarts, mirroring the web prompt).
    private val _addGamesDismissedSession = MutableStateFlow(false)
    val showAddGamesPrompt: StateFlow<Boolean> = combine(
        home,
        settingsStore.addGamesPromptDismissedUntil,
        _addGamesDismissedSession,
    ) { h, dismissedUntil, dismissedSession ->
        (h?.suggestAddGames == true) && !dismissedSession && System.currentTimeMillis() > dismissedUntil
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), false)

    fun dismissAddGamesPrompt() {
        _addGamesDismissedSession.value = true
        viewModelScope.launch {
            settingsStore.setAddGamesPromptDismissedUntil(
                System.currentTimeMillis() + ADD_GAMES_PROMPT_COOLDOWN_MS,
            )
        }
    }

    // ── Invitations inbox ────────────────────────────────────────────────
    // Pending invites the viewer can accept/decline, and direct roster adds
    // that only need acknowledging (they're already on the list).
    val invitations: StateFlow<List<HomeInvitation>> = home
        .map { it?.invitations.orEmpty() }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val rosterAdds: StateFlow<List<HomeRosterAdd>> = combine(
        home,
        settingsStore.rosterAddsAcked,
    ) { h, acked ->
        h?.rosterAdds.orEmpty().filter { it.eventId !in acked }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    /** Accept or decline a pending invitation, then refresh so the card clears. */
    fun respondToHomeInvitation(token: String, action: String) {
        viewModelScope.launch {
            runCatching { api.respondToInvite(token, action) }.onSuccess { loadHome() }
        }
    }

    fun dismissRosterAdd(eventId: String) {
        viewModelScope.launch { settingsStore.ackRosterAdd(eventId) }
    }

    private suspend fun loadParticipatedEvents() {        val ownId = runCatching { api.fetchUserInfo().id }.getOrNull() ?: return
        _participatedEvents.value = runCatching { api.fetchUserProfile(ownId) }.getOrNull()?.joined.orEmpty()
    }

    private suspend fun loadSuggestionsPanel() {
        val nowMs = System.currentTimeMillis()
        val managed = (ownedGames.value + adminGames.value)
            .filter { it.archivedAt == null && runCatching { Instant.parse(it.dateTime).toEpochMilli() }.getOrNull()?.let { it > nowMs } == true }
            .sortedBy { runCatching { Instant.parse(it.dateTime).toEpochMilli() }.getOrDefault(Long.MAX_VALUE) }
            .take(3)
        _suggestionsPanel.value = managed.map { game ->
            GameSuggestions(
                game = game,
                suggestions = runCatching { api.fetchEventSuggestions(game.id) }.getOrNull()?.suggestions ?: emptyList(),
            )
        }.filter { it.suggestions.isNotEmpty() }
    }

    /** ADR 0025: one-tap invite from the suggestions panel. */
    fun sendInvite(eventId: String, userId: String) {
        viewModelScope.launch {
            runCatching { api.sendInvite(eventId, userId) }.onSuccess {
                _suggestionsPanel.value = _suggestionsPanel.value
                    .map { if (it.game.id == eventId) it.copy(suggestions = it.suggestions.filter { s -> s.userId != userId }) else it }
                    .filter { it.suggestions.isNotEmpty() }
            }
        }
    }

    fun archive(eventId: String) {
        viewModelScope.launch { repository.archiveEvent(eventId) }
    }

    fun unarchive(eventId: String) {
        viewModelScope.launch { repository.unarchiveEvent(eventId) }
    }

    fun shareUrl(eventId: String): String = "${tokenStore.getServerUrl()}/events/$eventId"

    companion object {
        private const val ADD_GAMES_PROMPT_COOLDOWN_MS = 30L * 24 * 60 * 60 * 1000
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalSharedTransitionApi::class)
@Composable
fun GamesScreen(
    onEventClick: (String) -> Unit,
    onPayments: (String) -> Unit,
    onCreateClick: () -> Unit,
    onQuickAdd: () -> Unit,
    onPublicClick: () -> Unit,
    onOpenSettings: (String) -> Unit = {},
    viewModel: GamesViewModel = hiltViewModel(),
    sharedTransitionScope: SharedTransitionScope,
    animatedVisibilityScope: AnimatedVisibilityScope,
) {
    val owned by viewModel.ownedGames.collectAsState()
    val admin by viewModel.adminGames.collectAsState()
    val followed by viewModel.followedGames.collectAsState()
    val archivedOwned by viewModel.archivedOwned.collectAsState()
    val isRefreshing by viewModel.refreshing.collectAsState()
    val suggestionsPanel by viewModel.suggestionsPanel.collectAsState()
    val recentlyViewed by viewModel.recentlyViewed.collectAsState()
    val participated by viewModel.participatedEvents.collectAsState()
    val home by viewModel.home.collectAsState()
    val upNext = home?.upNext.orEmpty()
    val discover = home?.discover.orEmpty()
    val actions = home?.actions.orEmpty()
    val invitations by viewModel.invitations.collectAsState()
    val rosterAdds by viewModel.rosterAdds.collectAsState()
    val showAddGamesPrompt by viewModel.showAddGamesPrompt.collectAsState()
    var showArchived by remember { mutableStateOf(false) }
    val ctx = LocalContext.current

    // Refresh on (re-)entry — returning from a detail screen shows fresh data,
    // on top of pull-to-refresh.
    LaunchedEffect(Unit) { viewModel.refresh() }

    Scaffold(
        floatingActionButton = {
            FloatingActionButton(onClick = onCreateClick, containerColor = MaterialTheme.colorScheme.primary, contentColor = MaterialTheme.colorScheme.onPrimary, modifier = Modifier.testTag("create_game_fab")) {
                Icon(Icons.Default.Add, stringResource(R.string.create_game_button))
            }
        },
        containerColor = MaterialTheme.colorScheme.background,
    ) { padding ->
        val active = owned + admin + followed
        val archived = archivedOwned
        val games = if (showArchived) archived else active

        BoxWithConstraints(
            Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            val layout = layoutForWidthDp(maxWidth.value.toInt())
            val contentMaxWidth = contentMaxWidthDp(layout).dp

            Column(
                Modifier
                    .widthIn(max = contentMaxWidth)
                    .fillMaxSize()
                    .align(Alignment.TopCenter),
            ) {
            // Fixed tab header — stays visible while content scrolls.
            // SecondaryScrollableTabRow adapts: scrollable when tabs overflow,
            // fills width otherwise. Better than chips that clip on small screens.
            val tabIndex = if (showArchived) 1 else 0
            SecondaryScrollableTabRow(
                selectedTabIndex = tabIndex,
                edgePadding = 16.dp,
                containerColor = MaterialTheme.colorScheme.background,
                divider = {},
            ) {
                Tab(
                    selected = tabIndex == 0,
                    onClick = { showArchived = false },
                    text = { Text("${stringResource(R.string.home)} (${active.size})") },
                )
                if (archived.isNotEmpty()) {
                    Tab(
                        selected = tabIndex == 1,
                        onClick = { showArchived = true },
                        text = { Text("${stringResource(R.string.archived)} (${archived.size})") },
                    )
                }
                Tab(
                    selected = false,
                    onClick = onPublicClick,
                    text = { Text(stringResource(R.string.public_label)) },
                    icon = { Icon(Icons.Default.Public, null, modifier = Modifier.size(18.dp)) },
                )
            }

            PullToRefreshBox(
                isRefreshing = isRefreshing,
                onRefresh = { viewModel.refresh() },
                modifier = Modifier.fillMaxSize(),
            ) {
                LazyColumn(
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {

                // Invitations inbox — the most time-sensitive thing on Home.
                if (!showArchived && (invitations.isNotEmpty() || rosterAdds.isNotEmpty())) {
                    item(key = "invitations-header") {
                        SectionHeader(stringResource(R.string.invitations_title))
                    }
                    items(invitations, key = { "invitation-${it.id}" }) { invitation ->
                        HomeInvitationCard(
                            invitation = invitation,
                            onAccept = { viewModel.respondToHomeInvitation(invitation.token, "accept") },
                            onDecline = { viewModel.respondToHomeInvitation(invitation.token, "decline") },
                        )
                    }
                    items(rosterAdds, key = { "roster-add-${it.id}" }) { add ->
                        HomeRosterAddCard(
                            add = add,
                            onOpen = { onEventClick(add.eventId) },
                            onDismiss = { viewModel.dismissRosterAdd(add.eventId) },
                        )
                    }
                }

                // Ticket #1166: growth prompt — add your other games.
                if (!showArchived && showAddGamesPrompt) {
                    item(key = "add-games-prompt") {
                        AddGamesPromptCard(
                            onAdd = onQuickAdd,
                            onDismiss = { viewModel.dismissAddGamesPrompt() },
                        )
                    }
                }

                // #2382: the viewer's stake in their next game's Season — RP/Tier,
                // Crew Place and the road to the next Tier, above the countdown.
                if (!showArchived) {
                    home?.stake?.let { stake ->
                        item(key = "home-stake") {
                            HomeStakeCard(stake = stake, onClick = { onEventClick(stake.eventId) })
                        }
                    }
                }

                // ADR 0041: Up next — games the user plays or organizes.
                if (!showArchived) {
                    item(key = "up-next-header") {
                        SectionHeader(stringResource(R.string.up_next))
                    }
                    if (upNext.isEmpty()) {
                        item(key = "up-next-empty") {
                            Text(
                                stringResource(R.string.no_upcoming_games),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.outline,
                            )
                        }
                    } else {
                        val featured = upNext.first()
                        item(key = "featured-${featured.id}") {
                            FeaturedGame(featured, onOpen = { onEventClick(featured.id) })
                        }
                        items(upNext.drop(1), key = { "upnext-${it.id}" }) { game ->
                            UpNextCard(game = game, onClick = { onEventClick(game.id) })
                        }
                    }
                }

                // ADR 0041: Needs you — the viewer's own actionable items.
                if (!showArchived && actions.isNotEmpty()) {
                    item(key = "needs-you-header") {
                        SectionHeader(stringResource(R.string.needs_you))
                    }
                    items(actions, key = { "action-${it.type}-${it.eventId}" }) { action ->
                        HomeActionCard(
                            action = action,
                            onClick = homeActionClick(action, onEventClick, onPayments),
                        )
                    }
                }

                // ADR 0041: Discover — a glimpse of public games looking for players.
                if (!showArchived) {
                    item(key = "discover-header") {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            SectionHeader(stringResource(R.string.discover))
                            TextButton(onClick = onPublicClick) {
                                Text(stringResource(R.string.browse_all_public_games))
                            }
                        }
                    }
                    if (discover.isEmpty()) {
                        item(key = "discover-empty") {
                            Text(
                                stringResource(R.string.no_discover_games),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.outline,
                            )
                        }
                    } else {
                        item(key = "discover-games") {
                            DiscoverGameCards(discover, onEventClick)
                        }
                    }
                }

                if (games.isEmpty() && showArchived) {
                    item {
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 48.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Icon(Icons.Default.Archive, contentDescription = null, modifier = Modifier.size(48.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                            Spacer(Modifier.height(12.dp))
                            Text(stringResource(R.string.no_archived_games), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.outline)
                        }
                    }
                }

                if (games.isEmpty() && !showArchived && upNext.isEmpty() && discover.isEmpty()) {
                    item {
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 48.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Icon(Icons.Default.Stadium, contentDescription = null, modifier = Modifier.size(48.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                            Spacer(Modifier.height(12.dp))
                            Text(stringResource(R.string.no_games_yet), style = MaterialTheme.typography.headlineSmall, color = MaterialTheme.colorScheme.onSurface)
                            Spacer(Modifier.height(8.dp))
                            Text(stringResource(R.string.no_games_desc), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.outline)
                            Spacer(Modifier.height(20.dp))
                            Button(
                                onClick = onCreateClick,
                                colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.primary),
                            ) {
                                Text(stringResource(R.string.create_a_game), color = MaterialTheme.colorScheme.onPrimary, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }

                // ADR 0025: "Suggested players for your games" — co-play invite panel.
                if (!showArchived && suggestionsPanel.isNotEmpty()) {
                    item(key = "suggestions-panel") {
                        SuggestionsPanel(
                            games = suggestionsPanel,
                            onInvite = { eventId, userId -> viewModel.sendInvite(eventId, userId) },
                            onEventClick = onEventClick,
                        )
                    }
                }

                // Recently viewed — one-tap return for link/invite-checked events.
                if (!showArchived && recentlyViewed.isNotEmpty()) {
                    item(key = "recently-viewed") {
                        SectionHeader(stringResource(R.string.recently_viewed))
                        RecentEventsRow(recentlyViewed.take(6), onEventClick)
                    }
                }

                // Past events the player actually participated in.
                if (!showArchived && participated.isNotEmpty()) {
                    item(key = "participated") {
                        SectionHeader(stringResource(R.string.games_you_played))
                        ParticipatedEventsList(participated.take(6), onEventClick)
                    }
                }

                val hostGames = owned + admin
                val shareGame: (EventSummary) -> Unit = { game ->
                    val text = "${game.title}\n${formatRelativeDate(game.dateTime)}" +
                        (if (game.location.isNotBlank()) "\n${game.location}" else "") +
                        "\n\n${viewModel.shareUrl(game.id)}"
                    ctx.startActivity(
                        android.content.Intent.createChooser(
                            android.content.Intent(android.content.Intent.ACTION_SEND).apply {
                                type = "text/plain"; putExtra(android.content.Intent.EXTRA_TEXT, text)
                            },
                            null,
                        )
                    )
                }

                // Games I host / manage — labeled section.
                if (hostGames.isNotEmpty()) {
                    item(key = "sec-hosted") {
                        SectionHeader(stringResource(R.string.games_you_host, hostGames.size))
                    }
                    items(hostGames, key = { it.id }) { game ->
                        GameCard(
                            game = game,
                            onClick = { onEventClick(game.id) },
                            onOpenSettings = { onOpenSettings(game.id) },
                            onArchiveToggle = {
                                if (game.archivedAt != null) viewModel.unarchive(game.id) else viewModel.archive(game.id)
                            },
                            onShare = { shareGame(game) },
                            sharedTransitionScope = sharedTransitionScope,
                            animatedVisibilityScope = animatedVisibilityScope,
                        )
                    }
                }

                // Games I follow — labeled section.
                if (followed.isNotEmpty()) {
                    item(key = "sec-followed") {
                        SectionHeader(stringResource(R.string.games_you_follow, followed.size))
                    }
                    items(followed, key = { it.id }) { game ->
                        GameCard(
                            game = game,
                            onClick = { onEventClick(game.id) },
                            onOpenSettings = { onOpenSettings(game.id) },
                            onArchiveToggle = {
                                if (game.archivedAt != null) viewModel.unarchive(game.id) else viewModel.archive(game.id)
                            },
                            onShare = { shareGame(game) },
                            sharedTransitionScope = sharedTransitionScope,
                            animatedVisibilityScope = animatedVisibilityScope,
                        )
                    }
                }
            }
        }  // PullToRefreshBox
            }  // Column
        }  // BoxWithConstraints
    }
}

@OptIn(ExperimentalSharedTransitionApi::class, androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
fun GameCard(
    game: EventSummary,
    onClick: () -> Unit,
    sharedTransitionScope: SharedTransitionScope,
    animatedVisibilityScope: AnimatedVisibilityScope,
    onOpenSettings: () -> Unit = {},
    onArchiveToggle: () -> Unit = {},
    onShare: () -> Unit = {},
) {
    var menuOpen by remember { mutableStateOf(false) }
    ElevatedCard(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("game_card_${game.id}")
            .combinedClickable(
                onClick = onClick,
                onLongClick = { menuOpen = true },
                onLongClickLabel = stringResource(R.string.quick_actions),
            )
            .then(
                with(sharedTransitionScope) {
                    Modifier.sharedElement(
                        rememberSharedContentState(key = "item-container-${game.id}"),
                        animatedVisibilityScope = animatedVisibilityScope
                    )
                }
            ),
        elevation = CardDefaults.elevatedCardElevation(defaultElevation = 2.dp),
        colors = CardDefaults.elevatedCardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        shape = MaterialTheme.shapes.large,
    ) {
        Column(modifier = Modifier.padding(20.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                SportIcon(game.sport, modifier = Modifier.size(24.dp).padding(end = 2.dp))
                Spacer(Modifier.width(8.dp))
                Text(game.title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f))
            }
            Spacer(Modifier.height(6.dp))
            Text(
                stringResource(R.string.event_meta, formatRelativeDate(game.dateTime), game.playerCount, game.maxPlayers) + (if (game.isRecurring) stringResource(R.string.recurring_suffix) else ""),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (game.lastScoreOne != null && game.lastScoreTwo != null) {
                val scoreOne = game.lastScoreOne
                val scoreTwo = game.lastScoreTwo
                Text(
                    stringResource(R.string.last_score, scoreOne, scoreTwo),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(top = 2.dp),
                )
            }
            if (game.location.isNotBlank()) {
                Text(game.location, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.outline, modifier = Modifier.padding(top = 4.dp), maxLines = 1)
            }
            if (game.archivedAt != null) {
                Text(stringResource(R.string.archived_label), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.outline, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 4.dp))
            }
        }

        // Long-press quick actions
        DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.open_settings)) },
                leadingIcon = { Icon(Icons.Default.Settings, null) },
                onClick = { menuOpen = false; onOpenSettings() },
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.share)) },
                leadingIcon = { Icon(Icons.Default.Share, null) },
                onClick = { menuOpen = false; onShare() },
            )
            DropdownMenuItem(
                text = { Text(stringResource(if (game.archivedAt != null) R.string.unarchive_game else R.string.archive_game)) },
                leadingIcon = { Icon(if (game.archivedAt != null) Icons.Default.Unarchive else Icons.Default.Archive, null) },
                onClick = { menuOpen = false; onArchiveToggle() },
            )
        }
    }
}

@Composable
fun SportIcon(sport: String, modifier: Modifier = Modifier, tint: androidx.compose.ui.graphics.Color = MaterialTheme.colorScheme.primary) {
    val icon = when {
        sport.contains("football") || sport.contains("soccer") || sport.contains("futsal") -> Icons.Default.SportsSoccer
        sport.contains("basketball") -> Icons.Default.SportsBasketball
        sport.contains("volleyball") -> Icons.Default.SportsVolleyball
        sport.contains("tennis") || sport.contains("padel") -> Icons.Default.SportsTennis
        sport.contains("rugby") -> Icons.Default.SportsRugby
        sport.contains("handball") -> Icons.Default.SportsHandball
        sport.contains("hockey") -> Icons.Default.SportsHockey
        sport.contains("baseball") -> Icons.Default.SportsBaseball
        sport.contains("cricket") -> Icons.Default.SportsCricket
        else -> Icons.Default.SportsMartialArts
    }
    Icon(icon, contentDescription = sport, modifier = modifier, tint = tint)
}

fun sportEmoji(sport: String): String = when {
    sport.contains("football") || sport.contains("soccer") -> "⚽"
    sport.contains("futsal") -> "⚽"
    sport.contains("basketball") -> "🏀"
    sport.contains("volleyball") -> "🏐"
    sport.contains("tennis") -> "🎾"
    sport.contains("padel") -> "🏓"
    sport.contains("rugby") -> "🏉"
    sport.contains("handball") -> "🤾"
    sport.contains("hockey") -> "🏑"
    sport.contains("baseball") -> "⚾"
    sport.contains("cricket") -> "🏏"
    sport.isNotBlank() -> "🏅"
    else -> "🎯"
}

fun formatRelativeDate(iso: String): String = runCatching {
    val instant = Instant.parse(iso)
    val formatter = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
        .withZone(ZoneId.systemDefault())
    formatter.format(instant)
}.getOrDefault(iso)

/**
 * Format an ISO instant in the event's IANA timezone (not the device timezone),
 * so shared text reflects the time the game actually happens. Falls back to the
 * device timezone when the event timezone is blank or invalid.
 */
fun formatEventDateInTz(iso: String, timezone: String): String = runCatching {
    val instant = Instant.parse(iso)
    val zone = runCatching { ZoneId.of(timezone) }.getOrDefault(ZoneId.systemDefault())
    val formatter = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
        .withZone(zone)
    formatter.format(instant)
}.getOrDefault(iso)

/**
 * ADR 0025, compact: one card for every managed game that has co-play invite
 * candidates. Each game is a single wrapping chip row (first few visible,
 * "+N" expands) instead of a full card with one chip per line — the old layout
 * cost a whole screen of vertical scrolling for three games.
 */
private const val MAX_VISIBLE_SUGGESTIONS = 4

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SuggestionsPanel(
    games: List<GameSuggestions>,
    onInvite: (eventId: String, userId: String) -> Unit,
    onEventClick: (String) -> Unit,
) {
    val expanded = remember { mutableStateMapOf<String, Boolean>() }
    val total = games.sumOf { it.suggestions.size }

    ElevatedCard(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.elevatedCardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        shape = MaterialTheme.shapes.large,
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    stringResource(R.string.suggested_players_games),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    "$total",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            games.forEachIndexed { index, gs ->
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        gs.game.title,
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.primary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.clickable { onEventClick(gs.game.id) },
                    )
                    val isExpanded = expanded[gs.game.id] == true
                    val visible = if (isExpanded) gs.suggestions else gs.suggestions.take(MAX_VISIBLE_SUGGESTIONS)
                    val hidden = gs.suggestions.size - visible.size
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        visible.forEach { s ->
                            AssistChip(
                                onClick = { onInvite(gs.game.id, s.userId) },
                                label = { Text(s.name, maxLines = 1) },
                                leadingIcon = {
                                    Icon(
                                        Icons.Default.PersonAdd,
                                        contentDescription = null,
                                        modifier = Modifier.size(16.dp),
                                    )
                                },
                            )
                        }
                        if (hidden > 0) {
                            TextButton(onClick = { expanded[gs.game.id] = true }) {
                                Text("+$hidden")
                            }
                        }
                    }
                }
                if (index < games.lastIndex) {
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                }
            }
        }
    }
}

@Composable
private fun SectionHeader(title: String) {
    Text(
        title,
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.Bold,
        modifier = Modifier.padding(top = 12.dp, bottom = 4.dp),
    )
}

/**
 * #2382: the viewer's stake in their next game's Season — RP and Tier, Crew
 * Place, and how far from the next Tier — so Home opens on a competition.
 * A port of the web StakeCard; tapping opens the event, whose Season page
 * carries the full table.
 */
@Composable
internal fun HomeStakeCard(stake: HomeStake, onClick: () -> Unit) {
    ElevatedCard(
        modifier = Modifier.fillMaxWidth().testTag("home-stake-card").clickable { onClick() },
        colors = CardDefaults.elevatedCardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        shape = MaterialTheme.shapes.large,
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                if (stake.seasonName.isNotBlank()) {
                    "${stringResource(R.string.story_stakes_title)} · ${stake.seasonName}"
                } else {
                    stringResource(R.string.story_stakes_title)
                },
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    "${stake.rp} RP",
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.testTag("home-stake-rp"),
                )
                if (stake.tierName.isNotBlank()) {
                    AssistChip(onClick = onClick, label = { Text(stake.tierName) })
                }
            }
            val toNextRp = stake.toNextRp
            val nextTierName = stake.nextTierName
            Text(
                if (toNextRp != null && nextTierName != null) {
                    stringResource(R.string.milestone_tier, toNextRp, nextTierName)
                } else {
                    stringResource(R.string.season_rank_top_tier)
                },
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            stake.crew?.let { crew ->
                Text(
                    stringResource(R.string.home_stake_crew_place, crew.name, crew.place, crew.placeCount),
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }
    }
}

/** Home has no viewer RSVP state: open Match Detail for the existing, permission-aware action. */
@Composable
internal fun FeaturedGame(game: UpNextGame, onOpen: () -> Unit) {
    val locale = LocalConfiguration.current.locales[0] ?: java.util.Locale.ROOT
    val live = game.status == "in_progress"
    // Mirror web FeaturedGameCard: a live game shows its served kickoff; a
    // retained upcoming screen past kickoff advances to the next occurrence
    // instead of presenting yesterday's time as the next game. The clock
    // wakes at the next display boundary so a retained screen advances
    // without a refresh (web recomputes on its 30s poll).
    val start = remember(game.dateTime) { runCatching { Instant.parse(game.dateTime) }.getOrNull() }
    val now by produceState(Instant.now(), game.dateTime, game.recurrenceRule, live) {
        var current = Instant.now()
        value = current
        val s = start ?: return@produceState
        while (true) {
            val boundary = featuredBoundary(s, game.recurrenceRule, live, current, game.timezone) ?: break
            val waitMs = boundary.toEpochMilli() - current.toEpochMilli()
            if (waitMs <= 0) break // defensive: never spin on a stale boundary
            delay(waitMs)
            current = Instant.now()
            value = current
        }
    }
    val date = remember(game.dateTime, game.timezone, locale, game.recurrenceRule, live, now) {
        start?.let {
            gameDateParts(
                featuredDisplayInstant(it, game.recurrenceRule, live, now, game.timezone).toEpochMilli(),
                game.timezone, locale,
            )
        }
    }
    val spots = (game.maxPlayers - game.playerCount).coerceAtLeast(0)
    MatchDaySurface(Modifier.testTag("featured-game")) {
        Text(game.title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
        if (date != null) {
            Text(date.spoken, style = MaterialTheme.typography.labelLarge)
            Text(date.time, style = StoryNumeralRole.Xl.style(), modifier = Modifier.testTag("featured-kickoff"))
        }
        if (game.location.isNotBlank()) Text(game.location, style = MaterialTheme.typography.bodyMedium)
        Text(
            text = when {
                live -> stringResource(R.string.live_now)
                spots == 0 -> stringResource(R.string.full)
                spots == 1 -> stringResource(R.string.story_ng_spot_left_one)
                else -> stringResource(R.string.story_ng_spots_left, spots.toString())
            },
            style = MaterialTheme.typography.labelLarge,
        )
        Button(onClick = onOpen, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("featured-open")) {
            Text(stringResource(R.string.game_details))
        }
    }
}

/** ADR 0041: a game the user plays/organizes, with a Live badge for in-progress games. */
@Composable
private fun UpNextCard(game: UpNextGame, onClick: () -> Unit) {
    val isLive = game.status == "in_progress"
    OutlinedCard(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                SportIcon(game.sport, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(8.dp))
                Text(
                    game.title,
                    style = MaterialTheme.typography.titleMedium,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (isLive) {
                    Text(stringResource(R.string.live_now), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                }
            }
            Spacer(Modifier.height(6.dp))
            Text(
                stringResource(R.string.event_meta, formatEventDateInTz(game.dateTime, game.timezone), game.playerCount, game.maxPlayers) +
                    (if (game.isRecurring) stringResource(R.string.recurring_suffix) else ""),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (game.location.isNotBlank()) {
                Text(game.location, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.outline, maxLines = 1)
            }
        }
    }
}

/** Ticket #1166: growth prompt nudging players to add their other games. */
@Composable
private fun AddGamesPromptCard(onAdd: () -> Unit, onDismiss: () -> Unit) {
    ElevatedCard(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.elevatedCardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
        shape = MaterialTheme.shapes.large,
    ) {
        Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Default.GroupAdd, contentDescription = null, modifier = Modifier.size(24.dp))
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    stringResource(R.string.add_games_prompt_title),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    stringResource(R.string.add_games_prompt_body),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(8.dp))
                Row {
                    TextButton(onClick = onAdd) { Text(stringResource(R.string.add_games_cta)) }
                    TextButton(onClick = onDismiss) { Text(stringResource(R.string.dismiss)) }
                }
            }
        }
    }
}

/**
 * ADR 0041: where tapping a "Needs you" card goes. `pay_share` opens settlement
 * for the event, every other action opens the event itself.
 */
internal fun homeActionClick(
    action: HomeAction,
    onEventClick: (String) -> Unit,
    onPayments: (String) -> Unit,
): () -> Unit = if (action.type == "pay_share") {
    { onPayments(action.eventId) }
} else {
    { onEventClick(action.eventId) }
}

/** ADR 0041: a "Needs you" actionable item, deep-linking to its event. */
@Composable
private fun HomeActionCard(action: HomeAction, onClick: () -> Unit) {
    val (icon, label, tint) = when (action.type) {
        "fill_spots" -> Triple(
            Icons.Default.GroupAdd,
            stringResource(R.string.action_fill_spots, action.spotsLeft ?: 0),
            MaterialTheme.colorScheme.primary,
        )
        "settle_score" -> Triple(
            Icons.Default.Scoreboard,
            stringResource(R.string.action_settle_score),
            MaterialTheme.colorScheme.tertiary,
        )
        "pay_share" -> Triple(
            Icons.Default.Payments,
            stringResource(R.string.action_pay_share, formatAmount(action.amount, action.currency)),
            MaterialTheme.colorScheme.error,
        )
        "vote_mvp" -> Triple(
            Icons.Default.HowToVote,
            stringResource(R.string.action_vote_mvp),
            MaterialTheme.colorScheme.secondary,
        )
        else -> Triple(Icons.Default.Info, "", MaterialTheme.colorScheme.primary)
    }
    Card(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
    ) {
        Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(24.dp))
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    action.eventTitle,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

private fun formatAmount(amount: Double?, currency: String?): String =
    formatMoney(amount ?: 0.0, currency)

/**
 * A pending invitation: "Rui invited you to play" with a real choice. The user
 * should not have to find the original push notification to answer.
 */
@Composable
private fun HomeInvitationCard(
    invitation: HomeInvitation,
    onAccept: () -> Unit,
    onDecline: () -> Unit,
) {
    ElevatedCard(
        modifier = Modifier.fillMaxWidth().testTag("home_invitation_${invitation.id}"),
        colors = CardDefaults.elevatedCardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        shape = MaterialTheme.shapes.large,
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                stringResource(R.string.invite_invited_by, invitation.invitedByName),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                invitation.eventTitle,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                formatEventDateInTz(invitation.dateTime, "UTC") +
                    if (invitation.location.isNotBlank()) " · ${invitation.location}" else "",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = onAccept,
                    modifier = Modifier.testTag("home_invitation_accept_${invitation.id}"),
                ) {
                    Icon(Icons.Default.Check, null, Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(stringResource(R.string.invite_accept))
                }
                OutlinedButton(
                    onClick = onDecline,
                    modifier = Modifier.testTag("home_invitation_decline_${invitation.id}"),
                ) {
                    Icon(Icons.Default.Close, null, Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(stringResource(R.string.invite_decline))
                }
            }
        }
    }
}

/**
 * A direct add: the manager already put the viewer on the list, so this is an
 * acknowledgement ("you were added"), not a question. Dismissible only.
 */
@Composable
private fun HomeRosterAddCard(
    add: HomeRosterAdd,
    onOpen: () -> Unit,
    onDismiss: () -> Unit,
) {
    ElevatedCard(
        modifier = Modifier.fillMaxWidth().testTag("home_roster_add_${add.id}"),
        colors = CardDefaults.elevatedCardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        shape = MaterialTheme.shapes.large,
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Default.PersonAdd, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(18.dp))
                Text(
                    stringResource(R.string.roster_added_you),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Text(
                add.eventTitle,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                formatEventDateInTz(add.dateTime, "UTC") +
                    if (add.location.isNotBlank()) " · ${add.location}" else "",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = onOpen) { Text(stringResource(R.string.invite_view_game)) }
                TextButton(
                    onClick = onDismiss,
                    modifier = Modifier.testTag("home_roster_add_dismiss_${add.id}"),
                ) {
                    Text(stringResource(R.string.dismiss))
                }
            }
        }
    }
}

@Composable
private fun DiscoverGameCards(games: List<PublicEvent>, onOpen: (String) -> Unit) {
    val gap = MatchDayTokens.CARD_GAP.dp
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val columns = gameSummaryColumns(maxWidth)
        Column(verticalArrangement = Arrangement.spacedBy(gap)) {
            games.chunked(columns).forEach { row ->
                GameSummaryRow(row, columns, onOpen)
            }
        }
    }
}

/** Horizontal row of compact recently-viewed event cards (link/invite return). */
@Composable
private fun RecentEventsRow(events: List<RecentlyViewedEvent>, onEventClick: (String) -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        events.forEach { ev ->
            ElevatedCard(
                modifier = Modifier.width(220.dp).clickable { onEventClick(ev.eventId) },
            ) {
                Column(Modifier.padding(12.dp)) {
                    Text(sportEmoji(ev.sport), style = MaterialTheme.typography.titleLarge)
                    Spacer(Modifier.height(6.dp))
                    Text(ev.title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.height(4.dp))
                    if (ev.location.isNotBlank()) {
                        Text(ev.location, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Text(formatRelativeDate(ev.dateTime), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                }
            }
        }
    }
}

/** Vertical list of past events the player actually played in. */
@Composable
private fun ParticipatedEventsList(events: List<ProfileEvent>, onEventClick: (String) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        events.forEach { ev ->
            ElevatedCard(
                modifier = Modifier.fillMaxWidth().clickable { onEventClick(ev.id) },
            ) {
                Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(sportEmoji(ev.sport), style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(end = 10.dp))
                    Column(Modifier.weight(1f)) {
                        Text(ev.title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(
                            if (ev.dateTime.isNotEmpty()) formatRelativeDate(ev.dateTime) else "",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(16.dp))
                }
            }
        }
    }
}
