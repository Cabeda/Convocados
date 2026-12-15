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
    val error: String? = null,
    val stakes: StakesPreview? = null,
    val stakesScenario: Int = 0,
    /** Each side's win chance for the drawn teams; null hides the balance line. */
    val teamBalance: TeamBalance? = null,
)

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
            // A new event's teams have no server balance yet — never carry the
            // previous event's percent over the freshly loading roster.
            _uiState.update { it.copy(isLoading = true, teamBalance = null) }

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
                isLoading = false,
                isReadOnly = true,
                // The snapshot is the finished game's teams; the server's
                // balance describes the next drawn teams, so it must not
                // be read over this roster.
                teamBalance = null,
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
                            teamBalance = response.teamBalance,
                        )
                    }
                }
            }
        }
    }

    fun movePlayerToTeamOne(player: WearPlayerEntity) {
        if (_uiState.value.isReadOnly) return
        val current = _uiState.value
        val optimisticState = current.copy(
            teamOnePlayers = (current.teamOnePlayers + player.copy(teamAssignment = "teamOne")).sortedBy { it.order },
            unassigned = current.unassigned.filter { it.id != player.id },
            teamTwoPlayers = current.teamTwoPlayers.filter { it.id != player.id },
            isSaving = true,
            error = null,
            // The roster on screen no longer matches the server's percent
            // until the refresh after this move lands; show no percent than
            // a stale one.
            teamBalance = null,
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
            isSaving = true,
            error = null,
            teamBalance = null,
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
            isSaving = true,
            error = null,
            teamBalance = null,
        )
        _uiState.value = optimisticState
        syncRoster(optimisticState.teamOnePlayers.map { it.id }, optimisticState.teamTwoPlayers.map { it.id })
    }

    /** Toggle the local "arrived" flag for a player (wrist check-in). */
    fun toggleArrived(playerId: String) {
        checkInStore.toggle(playerId)
    }

    private var stakesJob: Job? = null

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

    private fun syncRoster(teamOneIds: List<String>, teamTwoIds: List<String>) {
        viewModelScope.launch {
            val result = repository.updateTeams(eventId, teamOneIds, teamTwoIds)
            ScoreSyncWorker.enqueueOneTime(workManager)
            _uiState.update {
                it.copy(
                    isSaving = false,
                    saved = result.isSuccess,
                    error = result.exceptionOrNull()?.let { e -> parseTeamError(e) },
                )
            }
            // The move changed the teams the server priced, and the optimistic
            // copy cleared its percent. Refresh once here so the line comes
            // back for the new teams (the repository already refreshed the
            // cached roster; this is the names-and-balance half). A failed
            // write queued the change instead — then the cleared line stays
            // hidden rather than pricing a roster the server has not seen.
            if (result.isSuccess) {
                repository.refreshTeams(eventId).onSuccess { response ->
                    _uiState.update {
                        it.copy(
                            teamOneName = response.teamOne.name.ifBlank { it.teamOneName },
                            teamTwoName = response.teamTwo.name.ifBlank { it.teamTwoName },
                            teamBalance = response.teamBalance,
                        )
                    }
                }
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
