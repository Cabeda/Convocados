package dev.convocados.ui.screen.rankings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.HowToReg
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.RestartAlt
import androidx.compose.material.icons.filled.SportsSoccer
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import android.content.Context
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import dev.convocados.R
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.ApiException
import dev.convocados.data.api.EventDetail
import dev.convocados.data.api.KnowPlayerNext
import dev.convocados.data.api.LeaderboardPayload
import dev.convocados.data.api.Player
import dev.convocados.data.api.PlayerRating
import dev.convocados.data.api.SeasonRankPayload
import dev.convocados.data.api.UserProfile
import dev.convocados.ui.screen.seasons.PollWhileResumed
import dev.convocados.ui.screen.seasons.SeasonPlayerTable
import dev.convocados.ui.screen.seasons.buildSeasonTable
import dev.convocados.util.buildRankExplainerUrl
import dev.convocados.util.openInCustomTab
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

data class RankingRow(
    val name: String,
    val rating: Int?,
    val gamesPlayed: Int,
    val wins: Int,
    val draws: Int,
    val losses: Int,
    val playerId: String?,
    val userId: String?,
    val initialRating: Int? = null,
    val mvpAwards: Int = 0,
)

@HiltViewModel
class RankingsViewModel @Inject constructor(
    private val api: ConvocadosApi,
) : ViewModel() {
    private val _ratings = MutableStateFlow<List<PlayerRating>>(emptyList())
    val ratings: StateFlow<List<PlayerRating>> = _ratings
    private val _event = MutableStateFlow<EventDetail?>(null)
    val event: StateFlow<EventDetail?> = _event
    private val _loading = MutableStateFlow(true)
    val loading: StateFlow<Boolean> = _loading
    private val _refreshing = MutableStateFlow(false)
    val refreshing: StateFlow<Boolean> = _refreshing
    private val _user = MutableStateFlow<UserProfile?>(null)
    val user: StateFlow<UserProfile?> = _user
    private val _hidden = MutableStateFlow(false)
    val hidden: StateFlow<Boolean> = _hidden
    private val _hasMore = MutableStateFlow(false)
    val hasMore: StateFlow<Boolean> = _hasMore
    private val _loadingMore = MutableStateFlow(false)
    val loadingMore: StateFlow<Boolean> = _loadingMore
    private val _canEdit = MutableStateFlow(false)
    val canEdit: StateFlow<Boolean> = _canEdit
    private val _canManage = MutableStateFlow(false)
    val canManage: StateFlow<Boolean> = _canManage
    /** The swipe deck's next pair; null until loaded, `done` when nothing is pending. */
    private val _knowNext = MutableStateFlow<KnowPlayerNext?>(null)
    val knowNext: StateFlow<KnowPlayerNext?> = _knowNext
    private val _knowBusy = MutableStateFlow(false)
    val knowBusy: StateFlow<Boolean> = _knowBusy
    private val _message = MutableStateFlow<String?>(null)
    val message: StateFlow<String?> = _message
    private val _seasonRank = MutableStateFlow<SeasonRankPayload?>(null)
    val seasonRank: StateFlow<SeasonRankPayload?> = _seasonRank
    private val _seasonRankName = MutableStateFlow<String?>(null)
    val seasonRankName: StateFlow<String?> = _seasonRankName
    /** The Season player table's stats and per-game results (gated: `hidden` when the viewer may not see them). */
    private val _seasonLeaderboard = MutableStateFlow<LeaderboardPayload?>(null)
    val seasonLeaderboard: StateFlow<LeaderboardPayload?> = _seasonLeaderboard
    private var activeSeasonId: String? = null
    private var tableJob: Job? = null
    private var nextCursor: String? = null

    init {
        viewModelScope.launch { runCatching { _user.value = api.fetchUserInfo() } }
    }

    fun load(id: String) {
        viewModelScope.launch {
            _loading.value = true
            val evResult = runCatching { api.fetchEvent(id) }
            val ratResult = runCatching { api.fetchRatings(id) }
            evResult.onSuccess {
                _event.value = it
                val isOwner = _user.value?.id != null && it.ownerId == _user.value?.id
                val hasEditPermission = isOwner || it.isAdmin || it.ownerId == null
                _canEdit.value = hasEditPermission && it.allowManualRating
                _canManage.value = hasEditPermission
            }
            ratResult.onSuccess { page ->
                _hidden.value = false
                _ratings.value = page.data
                nextCursor = page.nextCursor
                _hasMore.value = page.hasMore
            }.onFailure { e ->
                if (e is ApiException && e.code == 403) _hidden.value = true
                else _message.value = e.message
            }
            _loading.value = false
            _refreshing.value = false

            // Season Rank (ADR 0031): fetch the active Season's ladder for the
            // viewer. Non-fatal — a failure leaves the lifetime ratings intact.
            runCatching { api.fetchSeasons(id) }.onSuccess { seasons ->
                val active = seasons.seasons.firstOrNull { it.status == "active" || it.status == "review" || it.status == "completed" }
                if (active != null) {
                    _seasonRankName.value = active.name
                    activeSeasonId = active.id
                    fetchSeasonTable(id, active.id)
                }
            }
        }
    }

    fun loadKnowPlayer(eventId: String) {
        viewModelScope.launch {
            runCatching { api.fetchKnowPlayerNext(eventId) }
                .onSuccess { _knowNext.value = it }
                .onFailure { _knowNext.value = KnowPlayerNext() }
        }
    }

    /** One swipe/tap answer; the server's reply already carries the next pair. */
    fun answerKnowPlayer(eventId: String, choice: String) {
        val current = _knowNext.value ?: return
        val candidate = current.candidateName ?: return
        val anchor = current.anchorName ?: return
        if (_knowBusy.value) return
        viewModelScope.launch {
            _knowBusy.value = true
            runCatching { api.postKnowPlayerVote(eventId, candidate, anchor, choice) }
                .onSuccess { res ->
                    _knowNext.value = res.next
                    if (res.next.done) load(eventId) // a seed landed — refresh the ladder
                }
                .onFailure { loadKnowPlayer(eventId) }
            _knowBusy.value = false
        }
    }

    /** Admin seed reset (pre-debut only, enforced server-side); reloads the ladder on success. */
    fun resetKnowPlayer(eventId: String, candidateName: String) {
        viewModelScope.launch {
            runCatching { api.postKnowPlayerReset(eventId, candidateName) }
                .onSuccess { load(eventId) }
                .onFailure { _message.value = it.message }
        }
    }

    /** Both halves of the Season table. Each is non-fatal and keeps the last good answer when it fails. */
    private suspend fun fetchSeasonTable(eventId: String, seasonId: String) {
        runCatching { api.fetchSeasonRank(eventId, seasonId) }.onSuccess { _seasonRank.value = it }
        runCatching { api.fetchLeaderboard(eventId, seasonId) }.onSuccess { _seasonLeaderboard.value = it }
    }

    /**
     * The 15 s refresh while the screen is resumed: refetches only the Season table, with no spinner and no reload of
     * the lifetime ratings. A tick that arrives while the last one is still in flight is dropped.
     */
    fun refreshSeasonTable(eventId: String) {
        val seasonId = activeSeasonId ?: return
        if (tableJob?.isActive == true) return
        tableJob = viewModelScope.launch { fetchSeasonTable(eventId, seasonId) }
    }

    fun refresh(id: String) {
        _refreshing.value = true
        load(id)
    }

    fun loadMore(id: String) {
        val cursor = nextCursor ?: return
        if (_loadingMore.value) return
        _loadingMore.value = true
        viewModelScope.launch {
            runCatching { api.fetchRatings(id, cursor) }
                .onSuccess { page ->
                    _ratings.value = _ratings.value + page.data
                    nextCursor = page.nextCursor
                    _hasMore.value = page.hasMore
                }
                .onFailure { _message.value = it.message }
            _loadingMore.value = false
        }
    }

    fun recalculate(id: String) {
        viewModelScope.launch {
            runCatching { api.recalculateRatings(id) }
                .onSuccess { load(id) }
                .onFailure { _message.value = it.message }
        }
    }

    fun setInitialRating(id: String, name: String, initialRating: Int) {
        viewModelScope.launch {
            runCatching { api.setInitialRating(id, name, initialRating) }
                .onSuccess { load(id) }
                .onFailure { _message.value = it.message }
        }
    }

    fun purgePlayer(id: String, name: String) {
        viewModelScope.launch {
            runCatching { api.purgePlayer(id, name) }
                .onSuccess { _ratings.value = _ratings.value.filter { it.name != name } }
                .onFailure { _message.value = it.message }
        }
    }

    fun claimPlayer(eventId: String, playerId: String) {
        viewModelScope.launch {
            runCatching { api.claimPlayer(eventId, playerId) }
                .onSuccess { load(eventId) }
        }
    }

    fun clearMessage() {
        _message.value = null
    }

    /** Server origin, used to build the public Rank explainer URL. */
    fun serverUrl(): String = api.serverUrl
}

private fun mergeRows(
    ratings: List<PlayerRating>,
    players: List<Player>,
): List<RankingRow> {
    val seen = mutableSetOf<String>()
    val rows = mutableListOf<RankingRow>()

    for (r in ratings) {
        val p = players.find { it.name.lowercase() == r.name.lowercase() }
        rows.add(RankingRow(
            name = r.name,
            rating = r.rating,
            gamesPlayed = r.gamesPlayed,
            wins = r.wins,
            draws = r.draws,
            losses = r.losses,
            playerId = p?.id,
            userId = p?.userId,
            initialRating = r.initialRating,
            mvpAwards = r.mvpAwards,
        ))
        seen.add(r.name.lowercase())
    }

    for (p in players) {
        if (p.name.lowercase() !in seen) {
            rows.add(RankingRow(
                name = p.name,
                rating = null,
                gamesPlayed = 0,
                wins = 0,
                draws = 0,
                losses = 0,
                playerId = p.id,
                userId = p.userId,
            ))
        }
    }

    return rows
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RankingsScreen(
    eventId: String,
    onBack: () -> Unit,
    onUserClick: (String) -> Unit = {},
    viewModel: RankingsViewModel = hiltViewModel(),
) {
    val ratings by viewModel.ratings.collectAsStateWithLifecycle()
    val event by viewModel.event.collectAsStateWithLifecycle()
    val loading by viewModel.loading.collectAsStateWithLifecycle()
    val refreshing by viewModel.refreshing.collectAsStateWithLifecycle()
    val user by viewModel.user.collectAsStateWithLifecycle()
    val hidden by viewModel.hidden.collectAsStateWithLifecycle()
    val hasMore by viewModel.hasMore.collectAsStateWithLifecycle()
    val loadingMore by viewModel.loadingMore.collectAsStateWithLifecycle()
    val canEdit by viewModel.canEdit.collectAsStateWithLifecycle()
    val canManage by viewModel.canManage.collectAsStateWithLifecycle()
    val message by viewModel.message.collectAsStateWithLifecycle()
    val seasonRank by viewModel.seasonRank.collectAsStateWithLifecycle()
    val seasonRankName by viewModel.seasonRankName.collectAsStateWithLifecycle()
    val seasonLeaderboard by viewModel.seasonLeaderboard.collectAsStateWithLifecycle()
    val knowNext by viewModel.knowNext.collectAsStateWithLifecycle()
    val knowBusy by viewModel.knowBusy.collectAsStateWithLifecycle()

    // The Season table follows the games: refetch it every ~15 s while this screen is resumed.
    PollWhileResumed(enabled = seasonRank != null) { viewModel.refreshSeasonTable(eventId) }

    // Season Rank tier transition (ADR 0031): celebrate up (with haptic), calm
    // fresh-start down. Fires once per transition, tracked per Season in prefs.
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    var transition by remember { mutableStateOf<TierTransition?>(null) }
    LaunchedEffect(seasonRank) {
        val rank = seasonRank ?: return@LaunchedEffect
        val you = rank.youName?.let { name -> rank.players.firstOrNull { it.name == name } } ?: return@LaunchedEffect
        val prefs = context.getSharedPreferences("season_rank", Context.MODE_PRIVATE)
        val key = "tier_${rank.seasonId}_${you.name}"
        val prev = prefs.getInt(key, -1)
        prefs.edit().putInt(key, you.tier).apply()
        if (prev >= 0 && prev != you.tier) {
            val kind = if (you.tier > prev) TierTransitionKind.UP else TierTransitionKind.DOWN
            if (kind == TierTransitionKind.UP) haptic.performHapticFeedback(HapticFeedbackType.LongPress)
            transition = TierTransition(kind, prev, you.tier)
        }
    }

    LaunchedEffect(eventId) { viewModel.load(eventId) }

    val players = event?.players ?: emptyList()
    val rows = mergeRows(ratings, players)
    val userHasLinkedPlayer = user != null && players.any { it.userId == user?.id }

    var claimTarget by remember { mutableStateOf<RankingRow?>(null) }
    var editTarget by remember { mutableStateOf<RankingRow?>(null) }
    var editValue by remember { mutableStateOf("") }
    var purgeTarget by remember { mutableStateOf<RankingRow?>(null) }
    var knowOpen by remember { mutableStateOf(false) }
    var resetTarget by remember { mutableStateOf<RankingRow?>(null) }

    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val recalculatingMsg = stringResource(R.string.recalculating)

    LaunchedEffect(message) {
        val m = message ?: return@LaunchedEffect
        snackbarHostState.showSnackbar(m)
        viewModel.clearMessage()
    }

    val accent = MaterialTheme.colorScheme.primary

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        containerColor = MaterialTheme.colorScheme.background,
    ) { padding ->
        PullToRefreshBox(
            isRefreshing = refreshing,
            onRefresh = { viewModel.refresh(eventId) },
            modifier = Modifier.fillMaxSize().padding(padding),
        ) {
            LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                item {
                    Box(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp))
                            .background(Brush.verticalGradient(listOf(accent.copy(alpha = 0.35f), MaterialTheme.colorScheme.surface)))
                            .padding(16.dp),
                    ) {
                        Column {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                IconButton(onClick = onBack, modifier = Modifier.size(36.dp)) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) }
                                Spacer(Modifier.weight(1f))
                                if (canEdit) {
                                    IconButton(onClick = {
                                        viewModel.recalculate(eventId)
                                        scope.launch { snackbarHostState.showSnackbar(recalculatingMsg) }
                                    }) { Icon(Icons.Default.Refresh, stringResource(R.string.recalculate), tint = accent) }
                                }
                                if (canManage) {
                                    IconButton(onClick = {
                                        knowOpen = true
                                        viewModel.loadKnowPlayer(eventId)
                                    }) { Icon(Icons.Default.SportsSoccer, stringResource(R.string.know_player_rank_button), tint = accent) }
                                }
                            }
                            Text(event?.title ?: stringResource(R.string.rankings), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.ExtraBold)
                            Text(stringResource(R.string.rankings), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }

                if (!hidden && !loading && seasonRank?.players?.isNotEmpty() == true) {
                    val rank = requireNotNull(seasonRank)
                    item {
                        SeasonRankCard(rank, seasonLeaderboard, seasonRankName, onHowItWorks = {
                            context.openInCustomTab(
                                buildRankExplainerUrl(
                                    serverUrl = viewModel.serverUrl(),
                                    eventId = eventId,
                                    seasonId = rank.seasonId,
                                )
                            )
                        })
                    }
                }

                if (hidden) {
                    item { Card(Modifier.fillMaxWidth()) { Text(stringResource(R.string.ratings_hidden), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(20.dp)) } }
                } else if (loading) {
                    item { Box(Modifier.fillMaxWidth().padding(48.dp), Alignment.Center) { CircularProgressIndicator(color = accent) } }
                } else if (rows.isEmpty()) {
                    item { Box(Modifier.fillMaxWidth().padding(48.dp), Alignment.Center) { Text(stringResource(R.string.no_ratings), color = MaterialTheme.colorScheme.outline) } }
                } else {
                    item { Card(Modifier.fillMaxWidth()) { Text(stringResource(R.string.elo_explainer), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(12.dp)) } }

                    itemsIndexed(rows, key = { _, r -> r.name }) { index, r ->
                        val canClaim = user != null && !userHasLinkedPlayer && r.userId == null && r.playerId != null
                        val podiumColor = if (index < 3 && r.rating != null) PodiumColors[index] else null

                        Card(
                            colors = CardDefaults.cardColors(containerColor = if (podiumColor != null) podiumColor.copy(alpha = 0.09f) else MaterialTheme.colorScheme.surface),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                                RankBadge(index + 1, podiumColor)
                                Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
                                    Text(
                                        r.name + if (r.userId == user?.id) stringResource(R.string.you_suffix) else "",
                                        color = MaterialTheme.colorScheme.onSurface,
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = if (podiumColor != null) FontWeight.Bold else FontWeight.SemiBold,
                                        modifier = if (r.userId != null) Modifier.clickable { onUserClick(requireNotNull(r.userId)) } else Modifier,
                                    )
                                    if (r.rating != null) {
                                        Text("${r.gamesPlayed}g \u00B7 W${r.wins}/D${r.draws}/L${r.losses}", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                                    } else {
                                        Text(stringResource(R.string.new_player), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                                    }
                                }
                                Column(horizontalAlignment = Alignment.End) {
                                    if (r.rating != null) {
                                        Text("${r.rating}", color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.ExtraBold)
                                        if (r.initialRating != null) Text(stringResource(R.string.initial_rating) + " ${r.initialRating}", color = MaterialTheme.colorScheme.outline, style = MaterialTheme.typography.labelSmall)
                                    } else {
                                        Text("\u2014", color = MaterialTheme.colorScheme.outline, style = MaterialTheme.typography.titleMedium)
                                    }
                                }
                                if (r.mvpAwards > 0) {
                                    Spacer(Modifier.width(8.dp))
                                    Text("\uD83C\uDFC6${r.mvpAwards}", color = MaterialTheme.colorScheme.tertiary, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                                }
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    if (canClaim) IconButton(onClick = { claimTarget = r }, modifier = Modifier.size(40.dp)) { Icon(Icons.Default.HowToReg, stringResource(R.string.claim_as_me), tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(20.dp)) }
                                    if (canEdit && r.rating != null) IconButton(onClick = { editTarget = r; editValue = (r.initialRating ?: r.rating).toString() }, modifier = Modifier.size(40.dp)) { Icon(Icons.Default.Edit, stringResource(R.string.set_initial_rating), tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(18.dp)) }
                                    if (canManage && ((r.gamesPlayed == 0 && r.initialRating != null) || r.gamesPlayed in 1..3)) IconButton(onClick = { resetTarget = r }, modifier = Modifier.size(40.dp)) { Icon(Icons.Default.RestartAlt, stringResource(if (r.gamesPlayed > 0) R.string.know_player_rerank_seed else R.string.know_player_reset_seed), tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(18.dp)) }
                                    if (canManage) IconButton(onClick = { purgeTarget = r }, modifier = Modifier.size(40.dp)) { Icon(Icons.Default.Delete, stringResource(R.string.purge_player), tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(18.dp)) }
                                }
                            }
                        }
                    }

                    if (hasMore) {
                        item {
                            OutlinedButton(onClick = { viewModel.loadMore(eventId) }, enabled = !loadingMore, modifier = Modifier.fillMaxWidth()) {
                                if (loadingMore) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Text(stringResource(R.string.load_more))
                            }
                        }
                    }
                }
            }
        }
    }

    // Claim player confirmation dialog
    claimTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { claimTarget = null },
            title = { Text(stringResource(R.string.claim_player), color = MaterialTheme.colorScheme.onSurface) },
            text = { Text(stringResource(R.string.claim_confirm, target.name), color = MaterialTheme.colorScheme.onSurfaceVariant) },
            confirmButton = {
                TextButton(onClick = { target.playerId?.let { viewModel.claimPlayer(eventId, it) }; claimTarget = null }) { Text(stringResource(R.string.claim), color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Bold) }
            },
            dismissButton = { TextButton(onClick = { claimTarget = null }) { Text(stringResource(R.string.cancel), color = MaterialTheme.colorScheme.outline) } },
            containerColor = MaterialTheme.colorScheme.surface,
        )
    }

    // Set initial rating dialog
    editTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { editTarget = null },
            title = { Text(stringResource(R.string.set_initial_rating_confirm, target.name)) },
            text = {
                Column {
                    Text(stringResource(R.string.set_initial_rating), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(value = editValue, onValueChange = { editValue = it.filter { c -> c.isDigit() } }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.fillMaxWidth())
                }
            },
            confirmButton = { TextButton(onClick = { editValue.toIntOrNull()?.let { viewModel.setInitialRating(eventId, target.name, it) }; editTarget = null }) { Text(stringResource(R.string.save), color = MaterialTheme.colorScheme.primary) } },
            dismissButton = { TextButton(onClick = { editTarget = null }) { Text(stringResource(R.string.cancel), color = MaterialTheme.colorScheme.outline) } },
        )
    }

    // Purge player confirmation dialog
    purgeTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { purgeTarget = null },
            title = { Text(stringResource(R.string.purge_player), color = MaterialTheme.colorScheme.error) },
            text = { Text(stringResource(R.string.purge_player_confirm, target.name), color = MaterialTheme.colorScheme.onSurfaceVariant) },
            confirmButton = { TextButton(onClick = { viewModel.purgePlayer(eventId, target.name); purgeTarget = null }) { Text(stringResource(R.string.remove), color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.Bold) } },
            dismissButton = { TextButton(onClick = { purgeTarget = null }) { Text(stringResource(R.string.cancel), color = MaterialTheme.colorScheme.outline) } },
        )
    }

    // Reset a pre-debut seed so the group ranks the player again
    resetTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { resetTarget = null },
            title = { Text(stringResource(if (target.gamesPlayed > 0) R.string.know_player_rerank_seed else R.string.know_player_reset_seed)) },
            text = { Text(stringResource(if (target.gamesPlayed > 0) R.string.know_player_rerank_confirm else R.string.know_player_reset_confirm, target.name), color = MaterialTheme.colorScheme.onSurfaceVariant) },
            confirmButton = { TextButton(onClick = { viewModel.resetKnowPlayer(eventId, target.name); resetTarget = null }) { Text(stringResource(if (target.gamesPlayed > 0) R.string.know_player_rerank_seed else R.string.know_player_reset_seed), color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.Bold) } },
            dismissButton = { TextButton(onClick = { resetTarget = null }) { Text(stringResource(R.string.cancel), color = MaterialTheme.colorScheme.outline) } },
        )
    }

    // Know-this-player swipe deck (rapid pairwise seeding for admins)
    if (knowOpen) {
        AlertDialog(
            onDismissRequest = { knowOpen = false },
            title = { Text(stringResource(R.string.know_player_rank_button)) },
            text = {
                val next = knowNext
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (next == null) {
                        CircularProgressIndicator()
                    } else if (next.done || next.candidateName == null) {
                        Text(stringResource(R.string.know_player_all_done), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    } else {
                        Text(stringResource(R.string.know_player_title, next.candidateName), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                        Text(stringResource(R.string.know_player_hint), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                        KnowPlayerDeck(next, knowBusy) { choice -> viewModel.answerKnowPlayer(eventId, choice) }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { knowOpen = false }) { Text(stringResource(R.string.continue_action), color = MaterialTheme.colorScheme.primary) } },
        )
    }

    // Season Rank tier transition dialog (ADR 0031)
    transition?.let { tr ->
        val tierName = RankTierNames.getOrElse(tr.to) { "" }
        AlertDialog(
            onDismissRequest = { transition = null },
            title = { Text(if (tr.kind == TierTransitionKind.UP) stringResource(R.string.tier_up_title, tierName) else stringResource(R.string.tier_down_title)) },
            text = { Text(if (tr.kind == TierTransitionKind.UP) stringResource(R.string.tier_up_body) else stringResource(R.string.tier_down_body, tierName), color = MaterialTheme.colorScheme.onSurfaceVariant) },
            confirmButton = { TextButton(onClick = { transition = null }) { Text(stringResource(R.string.continue_action), color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Bold) } },
        )
    }
}

private val PodiumColors = listOf(Color(0xFFC9A227), Color(0xFF9EA7B3), Color(0xFFB08D57))

@Composable private fun RankBadge(rank: Int, color: Color?) {
    if (color != null) {
        Box(Modifier.size(30.dp).clip(CircleShape).background(color.copy(alpha = 0.25f)), Alignment.Center) {
            Text("$rank", fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurface)
        }
    } else {
        Text("$rank", color = MaterialTheme.colorScheme.outline, fontWeight = FontWeight.Bold, modifier = Modifier.width(24.dp))
    }
}

enum class TierTransitionKind { UP, DOWN }

data class TierTransition(val kind: TierTransitionKind, val from: Int, val to: Int)

/** Season Rank ladder (ADR 0031, ADR 0058): the shared player table, with the Season's cut-offs and per-game results. */
@Composable private fun SeasonRankCard(
    rank: SeasonRankPayload,
    leaderboard: LeaderboardPayload?,
    seasonName: String?,
    onHowItWorks: () -> Unit = {},
) {
    val table = buildSeasonTable(rank, leaderboard)
    val howItWorksAria = stringResource(R.string.rank_explainer_link_desc)
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(R.string.season_rank), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    if (!seasonName.isNullOrBlank()) {
                        Text(seasonName, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                TextButton(onClick = onHowItWorks, modifier = Modifier.semantics { contentDescription = howItWorksAria }) {
                    Text(stringResource(R.string.season_rank_how_it_works), style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                }
            }
            Text(stringResource(R.string.season_rank_subtitle, rank.gamesCount), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(8.dp))
            SeasonPlayerTable(table = table, youName = rank.youName)
        }
    }
}
