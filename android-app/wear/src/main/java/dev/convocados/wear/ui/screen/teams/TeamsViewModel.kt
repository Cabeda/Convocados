package dev.convocados.wear.ui.screen.teams

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.work.WorkManager
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.convocados.wear.data.api.ApiException
import dev.convocados.wear.data.api.StakesPreview
import dev.convocados.wear.data.api.TeamBalance
import dev.convocados.wear.data.local.entity.WearPlayerEntity
import dev.convocados.wear.data.local.CheckInStore
import dev.convocados.wear.data.repository.WearGameRepository
import dev.convocados.wear.data.repository.WearTeamRepository
import dev.convocados.wear.data.sync.ScoreSyncWorker
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import javax.inject.Inject

@Immutable
data class TeamsUiState(
    val teamOneName: String = "Team 1",
    val teamTwoName: String = "Team 2",
    val teamOnePlayers: List<WearPlayerEntity> = emptyList(),
    val teamTwoPlayers: List<WearPlayerEntity> = emptyList(),
    val unassigned: List<WearPlayerEntity> = emptyList(),
    val bench: List<WearPlayerEntity> = emptyList(),
    val arrivedIds: Set<String> = emptySet(),
    val isLoading: Boolean = true,
    val isSaving: Boolean = false,
    val saved: Boolean = false,
    val isReadOnly: Boolean = false, // true when showing snapshot from active game
    /** Each side's win chance from the event payload; null until drawn, gated off, or mid-move. */
    val teamBalance: TeamBalance? = null,
    val error: String? = null,
    val stakes: StakesPreview? = null,
    val stakesScenario: Int = 0,
    /** Opt-in substitution flow: the organizer is picking two rows to exchange (#1441). */
    val swapMode: Boolean = false,
    /** First row picked, waiting for the partner. Null while picking. */
    val swapFirstId: String? = null,
    /** The last completed swap, offered back once through Undo. */
    val lastSwap: SwapPair? = null,
)

/** The two rows of the last swap, so Undo can exchange them back. */
@Immutable
data class SwapPair(val firstId: String, val secondId: String)

@Serializable
private data class SnapshotTeam(
    val team: String = "",
    val players: List<SnapshotPlayer> = emptyList(),
)

@Serializable
private data class SnapshotPlayer(val name: String, val order: Int = 0)

@HiltViewModel
class TeamsViewModel @Inject constructor(
    private val repository: WearTeamRepository,
    private val gameRepository: WearGameRepository,
    private val checkInStore: CheckInStore,
    private val workManager: WorkManager,
) : ViewModel() {

    private val _uiState = MutableStateFlow(TeamsUiState())
    val uiState: StateFlow<TeamsUiState> = _uiState.asStateFlow()

    private var eventId: String = ""
    private val json = Json { ignoreUnknownKeys = true }

    fun load(eventId: String) {
        if (this.eventId == eventId && !_uiState.value.isLoading) return
        this.eventId = eventId

        viewModelScope.launch {
            // Arrival flags (local check-in) react to toggles.
            checkInStore.arrived.collect { ids ->
                _uiState.update { it.copy(arrivedIds = ids) }
            }
        }

        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true) }

            // Check if there's an active history for today (a played game session)
            // with a teams snapshot.
            val activeHistory = gameRepository.getLatestTodayHistory(eventId)
            val snapshot = activeHistory?.teamsSnapshot

            if (snapshot != null) {
                // Show snapshot teams from the active game (read-only)
                showSnapshotTeams(snapshot, activeHistory.teamOneName, activeHistory.teamTwoName)
            } else {
                // No active game — show live roster (editable for upcoming game).
                // Seed the labels from the cached event so custom team names show
                // before (or without) a network round-trip.
                gameRepository.getGame(eventId)?.let { game ->
                    _uiState.update {
                        it.copy(teamOneName = game.teamOneName, teamTwoName = game.teamTwoName)
                    }
                }
                showLiveRoster(eventId)
            }
        }
    }

    private fun showSnapshotTeams(snapshot: String, teamOneName: String, teamTwoName: String) {
        val teams = try {
            json.decodeFromString<List<SnapshotTeam>>(snapshot)
        } catch (_: Exception) {
            _uiState.update { it.copy(isLoading = false, isReadOnly = true, teamBalance = null) }
            return
        }

        val teamOne = teams.getOrNull(0)
        val teamTwo = teams.getOrNull(1)

        _uiState.update {
            it.copy(
                teamOneName = teamOne?.team?.ifBlank { teamOneName } ?: teamOneName,
                teamTwoName = teamTwo?.team?.ifBlank { teamTwoName } ?: teamTwoName,
                teamOnePlayers = teamOne?.players?.mapIndexed { i, p ->
                    WearPlayerEntity(id = "snap-t1-$i", eventId = eventId, name = p.name, order = p.order, teamAssignment = "teamOne")
                } ?: emptyList(),
                teamTwoPlayers = teamTwo?.players?.mapIndexed { i, p ->
                    WearPlayerEntity(id = "snap-t2-$i", eventId = eventId, name = p.name, order = p.order, teamAssignment = "teamTwo")
                } ?: emptyList(),
                unassigned = emptyList(),
                bench = emptyList(),
                // The balance belongs to the live draw, not to a played snapshot.
                teamBalance = null,
                isLoading = false,
                isReadOnly = true,
            )
        }
    }

    private fun showLiveRoster(eventId: String) {
        viewModelScope.launch {
            // Observe local cache immediately
            launch {
                repository.observePlayers(eventId).collect { players ->
                    _uiState.update { state ->
                        state.copy(
                            teamOnePlayers = players.filter { it.teamAssignment == "teamOne" }.sortedBy { it.order },
                            teamTwoPlayers = players.filter { it.teamAssignment == "teamTwo" }.sortedBy { it.order },
                            unassigned = players.filter { it.teamAssignment == "unassigned" }.sortedBy { it.order },
                            bench = players.filter { it.teamAssignment == "bench" }.sortedBy { it.order },
                            isLoading = false,
                            isReadOnly = false,
                        )
                    }
                }
            }
            // Non-blocking refresh from API — also applies the event's custom
            // team names (defaults to the current labels when unavailable).
            launch {
                repository.refreshTeams(eventId).onSuccess { response ->
                    _uiState.update {
                        it.copy(
                            teamOneName = response.teamOne.name.ifBlank { it.teamOneName },
                            teamTwoName = response.teamTwo.name.ifBlank { it.teamTwoName },
                        )
                    }
                }
            }
            // Balance comes from the event payload, where the server applies the
            // same gate as web and phone — including organizer visibility.
            loadTeamBalance()
        }
    }

    fun movePlayerToTeamOne(player: WearPlayerEntity) {
        if (_uiState.value.isReadOnly) return
        val current = _uiState.value
        val optimisticState = current.copy(
            teamOnePlayers = (current.teamOnePlayers + player.copy(teamAssignment = "teamOne")).sortedBy { it.order },
            unassigned = current.unassigned.filter { it.id != player.id },
            teamTwoPlayers = current.teamTwoPlayers.filter { it.id != player.id },
            // The percent describes the old lineup; hide it until the server confirms.
            teamBalance = null,
            isSaving = true,
            error = null,
        )
        _uiState.value = optimisticState
        syncRoster(optimisticState.teamOnePlayers.map { it.id }, optimisticState.teamTwoPlayers.map { it.id })
    }

    fun movePlayerToTeamTwo(player: WearPlayerEntity) {
        if (_uiState.value.isReadOnly) return
        val current = _uiState.value
        val optimisticState = current.copy(
            teamTwoPlayers = (current.teamTwoPlayers + player.copy(teamAssignment = "teamTwo")).sortedBy { it.order },
            unassigned = current.unassigned.filter { it.id != player.id },
            teamOnePlayers = current.teamOnePlayers.filter { it.id != player.id },
            teamBalance = null,
            isSaving = true,
            error = null,
        )
        _uiState.value = optimisticState
        syncRoster(optimisticState.teamOnePlayers.map { it.id }, optimisticState.teamTwoPlayers.map { it.id })
    }

    fun movePlayerToUnassigned(player: WearPlayerEntity) {
        if (_uiState.value.isReadOnly) return
        val current = _uiState.value
        val optimisticState = current.copy(
            unassigned = (current.unassigned + player.copy(teamAssignment = "unassigned")).sortedBy { it.order },
            teamOnePlayers = current.teamOnePlayers.filter { it.id != player.id },
            teamTwoPlayers = current.teamTwoPlayers.filter { it.id != player.id },
            teamBalance = null,
            isSaving = true,
            error = null,
        )
        _uiState.value = optimisticState
        syncRoster(optimisticState.teamOnePlayers.map { it.id }, optimisticState.teamTwoPlayers.map { it.id })
    }

    // ── In-game substitution (#1441) ──────────────────────────────────────
    // Opt-in: nothing changes until the organizer picks two rows. The exchange
    // is written through `updateTeams`, the same durable roster path the move
    // arrows use — offline it is queued in `pending_roster_changes` and replayed
    // by ScoreSyncWorker on reconnect, exactly like a queued `add_player`.

    /** Enter the opt-in swap flow. Read-only snapshots and one-row rosters cannot be changed. */
    fun startSwap() {
        val state = _uiState.value
        if (state.isReadOnly || state.teamOnePlayers.size + state.teamTwoPlayers.size < 2) return
        _uiState.update { it.copy(swapMode = true, swapFirstId = null, error = null) }
    }

    fun cancelSwap() {
        _uiState.update { it.copy(swapMode = false, swapFirstId = null) }
    }

    /**
     * First tap anchors a row; the second exchanges the two. A row cannot be
     * its own partner. Positions are not recorded on the watch, so no swap is
     * proposed here — the manual exchange still works with positions off.
     */
    fun swapPlayer(player: WearPlayerEntity) {
        val state = _uiState.value
        if (state.isReadOnly || !state.swapMode) return
        val firstId = state.swapFirstId
        if (firstId == null) {
            _uiState.update { it.copy(swapFirstId = player.id) }
            return
        }
        if (firstId == player.id) return
        val first = findPlayer(firstId, state)
        if (first == null) {
            // A row left the roster while the organizer was picking: restart.
            _uiState.update { it.copy(swapFirstId = null) }
            return
        }
        performSwap(first, player)
    }

    /** Offer the previous order back once, as the web lineup's Undo does. */
    fun undoSwap() {
        val state = _uiState.value
        val pair = state.lastSwap ?: return
        val first = findPlayer(pair.firstId, state)
        val second = findPlayer(pair.secondId, state)
        if (first == null || second == null) {
            _uiState.update { it.copy(lastSwap = null) }
            return
        }
        performSwap(first, second, clearUndo = true)
    }

    private fun findPlayer(id: String, state: TeamsUiState): WearPlayerEntity? =
        (state.teamOnePlayers + state.teamTwoPlayers + state.unassigned + state.bench)
            .firstOrNull { it.id == id }

    private fun performSwap(first: WearPlayerEntity, second: WearPlayerEntity, clearUndo: Boolean = false) {
        val state = _uiState.value
        val byId = (state.teamOnePlayers + state.teamTwoPlayers + state.unassigned + state.bench)
            .associateBy { it.id }
        val oneIds = state.teamOnePlayers.map { it.id }.toMutableList()
        val twoIds = state.teamTwoPlayers.map { it.id }.toMutableList()

        val one1 = oneIds.indexOf(first.id)
        val one2 = oneIds.indexOf(second.id)
        val two1 = twoIds.indexOf(first.id)
        val two2 = twoIds.indexOf(second.id)

        // Exchange the two rows' slots. A row not on a team is off the bench:
        // dropping it from the team list lets the server mark it unassigned.
        when {
            one1 >= 0 && one2 >= 0 -> {
                oneIds[one1] = second.id
                oneIds[one2] = first.id
            }
            two1 >= 0 && two2 >= 0 -> {
                twoIds[two1] = second.id
                twoIds[two2] = first.id
            }
            one1 >= 0 && two2 >= 0 -> {
                oneIds[one1] = second.id
                twoIds[two2] = first.id
            }
            two1 >= 0 && one2 >= 0 -> {
                twoIds[two1] = second.id
                oneIds[one2] = first.id
            }
            one1 >= 0 -> oneIds[one1] = second.id
            two1 >= 0 -> twoIds[two1] = second.id
            one2 >= 0 -> oneIds[one2] = first.id
            two2 >= 0 -> twoIds[two2] = first.id
            else -> {
                // Neither row is on a team: no server write to make.
                _uiState.update { it.copy(swapMode = false, swapFirstId = null) }
                return
            }
        }

        val assigned = oneIds.toSet() + twoIds.toSet()
        // The list index is the slot after the exchange. Re-index `order` to it:
        // `order` belongs to the player, so keeping the stale value and sorting
        // by it would restore the old display for a within-team swap and break
        // Undo (which reads back the optimistic list). Offline, this is the only
        // order the watch has until the server round-trip.
        val newOne = oneIds.mapIndexedNotNull { index, id ->
            byId[id]?.copy(teamAssignment = "teamOne", order = index)
        }
        val newTwo = twoIds.mapIndexedNotNull { index, id ->
            byId[id]?.copy(teamAssignment = "teamTwo", order = index)
        }
        val newUnassigned = (state.unassigned + state.teamOnePlayers + state.teamTwoPlayers)
            .filter { it.id !in assigned }
            .map { it.copy(teamAssignment = "unassigned") }
        val newBench = state.bench.filter { it.id !in assigned }.map { it.copy(teamAssignment = "bench") }

        _uiState.value = state.copy(
            teamOnePlayers = newOne.sortedBy { it.order },
            teamTwoPlayers = newTwo.sortedBy { it.order },
            unassigned = newUnassigned.sortedBy { it.order },
            bench = newBench.sortedBy { it.order },
            swapMode = false,
            swapFirstId = null,
            lastSwap = if (clearUndo) null else SwapPair(first.id, second.id),
            teamBalance = null,
            isSaving = true,
            error = null,
        )
        syncRoster(oneIds, twoIds, keepUndo = true)
    }

    /** Toggle the local "arrived" flag for a player (wrist check-in). */
    fun toggleArrived(playerId: String) {
        checkInStore.toggle(playerId)
    }

    private var stakesJob: Job? = null

    /**
     * Monotonic stamp for balance reads. A roster mutation and each fetch start
     * bump it, so a slower GET computed against an older lineup cannot overwrite
     * a fresher one — the load-time GET can finish after the post-move GET.
     */
    private var balanceGeneration = 0

    /** Read the server's win chance, applying it only while it is the newest roster state. */
    private fun loadTeamBalance() {
        val generation = ++balanceGeneration
        viewModelScope.launch {
            repository.fetchTeamBalance(eventId)
                .onSuccess { balance ->
                    if (generation == balanceGeneration) _uiState.update { it.copy(teamBalance = balance) }
                }
                .onFailure { e ->
                    if (e is kotlinx.coroutines.CancellationException) throw e
                    if (generation == balanceGeneration) _uiState.update { it.copy(teamBalance = null) }
                }
        }
    }

    fun loadStakes(eventId: String, teamOne: List<String>, teamTwo: List<String>) {
        stakesJob?.cancel()
        if (teamOne.isEmpty() || teamTwo.isEmpty()) {
            _uiState.update { it.copy(stakes = null, stakesScenario = 0) }
            return
        }
        stakesJob = viewModelScope.launch {
            delay(STAKES_DEBOUNCE_MS)
            repository.fetchStakesPreview(eventId, teamOne, teamTwo)
                .onSuccess { preview -> _uiState.update { it.copy(stakes = preview) } }
                .onFailure { e ->
                    if (e is kotlinx.coroutines.CancellationException) throw e
                    if (e is ApiException) _uiState.update { it.copy(stakes = null) }
                }
        }
    }

    fun setStakesScenario(index: Int) {
        _uiState.update { it.copy(stakesScenario = index) }
    }

    private fun syncRoster(teamOneIds: List<String>, teamTwoIds: List<String>, keepUndo: Boolean = false) {
        // The optimistic clear above invalidates any balance GET already in flight;
        // without this, a slow load-time response could reintroduce the old percent.
        balanceGeneration++
        viewModelScope.launch {
            val result = repository.updateTeams(eventId, teamOneIds, teamTwoIds)
            ScoreSyncWorker.enqueueOneTime(workManager)
            if (result.isSuccess) {
                // Only trust the balance once the server confirms the new lineup.
                // A failed or offline move leaves it hidden, never stale.
                loadTeamBalance()
            }
            _uiState.update {
                it.copy(
                    isSaving = false,
                    saved = result.isSuccess,
                    error = result.exceptionOrNull()?.let { e -> parseTeamError(e) },
                    // Any other roster move supersedes a pending swap Undo:
                    // re-applying it against a changed roster is not a restore.
                    lastSwap = if (keepUndo) it.lastSwap else null,
                )
            }
        }
    }

    private fun parseTeamError(e: Throwable): String {
        if (e is dev.convocados.wear.data.api.ApiException) {
            val match = Regex(""""error"\s*:\s*"([^"]+)"""").find(e.message ?: "")
            if (match != null) return match.groupValues[1]
            if (e.code == 401) return "Session expired — sign in again"
            if (e.code == 403) return "Not authorized to update teams"
        }
        return e.message ?: "Failed to update teams"
    }
}
