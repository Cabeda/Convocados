package dev.convocados.wear.ui.screen.recap

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.convocados.wear.data.api.SetScore
import dev.convocados.wear.data.api.WearApiClient
import dev.convocados.wear.data.auth.WearTokenStore
import dev.convocados.wear.data.local.entity.WearHistoryEntity
import dev.convocados.wear.data.repository.WearGameRepository
import dev.convocados.wear.ui.screen.score.hasCompletedMatch
import dev.convocados.wear.ui.screen.score.isStructuredTennisScore
import dev.convocados.wear.ui.screen.score.matchScoreFromSets
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.Json
import javax.inject.Inject

@Immutable
data class RecapUiState(
    val eventId: String? = null,
    val isLoading: Boolean = true,
    val teamOneName: String = "Team 1",
    val teamTwoName: String = "Team 2",
    /** The score line as displayed and shared (`Team A 3–2 Team B`), en-dashes for a missing score. */
    val scoreLine: String = "",
    val scoreOne: Int? = null,
    val scoreTwo: Int? = null,
    /** True only for a finished score: both halves exist, and a structured match is complete. */
    val hasFinalScore: Boolean = false,
    val scoreSets: List<SetScore> = emptyList(),
    /** The tennis/padel sets line, when there are sets to show. */
    val setsLine: String? = null,
    val isTennisScoring: Boolean = false,
    /** The season payout line, when this game counted for the viewer and the server agrees it is this game. */
    val seasonLine: String? = null,
    /** The exact text a share tap sends, or null when there is no final score to send. */
    val shareText: String? = null,
    /** Set when the last share tap could not launch a chooser (no share target on the watch). */
    val shareUnavailable: Boolean = false,
)

/**
 * The post-game recap behind the score screen's Finish: re-reads the latest
 * local history (the score edits land in Room before the network, so the recap
 * shows what the organizer scored even while a sync is queued) and asks the
 * server for this game's season movement.
 *
 * The season line is claimed only when the server says the movement is for
 * this history at this score. A queued score whose PATCH has not landed yet,
 * a locally-started game the server has never seen, and a newer game on
 * another device all fail that check — and the share falls back to the plain
 * score and link rather than claiming a payout for a different result.
 */
@HiltViewModel
class RecapViewModel @Inject constructor(
    private val repository: WearGameRepository,
    private val client: WearApiClient,
    private val tokenStore: WearTokenStore,
) : ViewModel() {

    private val _uiState = MutableStateFlow(RecapUiState())
    val uiState: StateFlow<RecapUiState> = _uiState.asStateFlow()

    fun load(eventId: String) {
        viewModelScope.launch {
            _uiState.update { it.copy(eventId = eventId, isLoading = true) }
            _uiState.value = runCatching { readSnapshot(eventId) }
                .getOrElse { _uiState.value.copy(isLoading = false) }
        }
    }

    /**
     * Re-read the score and season movement at the moment of the tap, so the
     * shared text is the result on screen now — not the result as it was when
     * the recap first loaded (a queued sync may have landed in between).
     * Returns the text to hand to the share sheet, or null with nothing to share.
     */
    suspend fun prepareShareText(): String? {
        val eventId = _uiState.value.eventId ?: return null
        val snapshot = runCatching { readSnapshot(eventId) }.getOrNull() ?: return _uiState.value.shareText
        _uiState.value = snapshot.copy(shareUnavailable = _uiState.value.shareUnavailable)
        return snapshot.shareText
    }

    /**
     * The share sheet actually launched: count it (fire-and-forget, failures
     * silent — the counting must never delay or break the share itself).
     * Mirrors the phone: Android gives no signal for a sheet the user then
     * cancels, so the launch is the counted moment, never the tap before it.
     */
    fun onShareLaunched() {
        val eventId = _uiState.value.eventId ?: return
        _uiState.update { it.copy(shareUnavailable = false) }
        viewModelScope.launch {
            runCatching { client.recordResultShare(eventId) }
        }
    }

    /** The share sheet could not launch at all: say so instead of a dead tap, and count nothing. */
    fun onShareUnavailable() {
        _uiState.update { it.copy(shareUnavailable = true) }
    }

    private suspend fun readSnapshot(eventId: String): RecapUiState {
        val game = repository.getGame(eventId)
        val history = repository.getLatestHistory(eventId)
        val tennisScoring = isStructuredTennisScore(game?.sport)
        val sets: List<SetScore> = if (tennisScoring) {
            history?.scoreSetsJson?.let { runCatching { Json.decodeFromString<List<SetScore>>(it) }.getOrNull() }
                ?: emptyList()
        } else {
            emptyList()
        }

        // Structured sets are the match score (sets won) only once every set is
        // complete; a legacy scalar result (no sets recorded) is final as it
        // stands, exactly as the score screen treats it.
        val scoreOne: Int?
        val scoreTwo: Int?
        val hasFinalScore: Boolean
        if (tennisScoring && sets.isNotEmpty()) {
            val match = matchScoreFromSets(sets)
            scoreOne = match.first
            scoreTwo = match.second
            hasFinalScore = hasCompletedMatch(sets)
        } else {
            scoreOne = history?.scoreOne
            scoreTwo = history?.scoreTwo
            hasFinalScore = scoreOne != null && scoreTwo != null
        }

        val teamOneName = history?.teamOneName?.takeIf { it.isNotBlank() }
            ?: game?.teamOneName?.takeIf { it.isNotBlank() }
            ?: "Team 1"
        val teamTwoName = history?.teamTwoName?.takeIf { it.isNotBlank() }
            ?: game?.teamTwoName?.takeIf { it.isNotBlank() }
            ?: "Team 2"

        val seasonLine = if (
            hasFinalScore && history != null &&
            !history.id.startsWith(WearHistoryEntity.LOCAL_START_PREFIX)
        ) {
            val status = runCatching { client.getPostGameStatus(eventId) }.getOrNull()
            val isThisGameAtThisScore = status != null &&
                status.latestHistoryId == history.id &&
                status.scoreOne == scoreOne &&
                status.scoreTwo == scoreTwo
            if (isThisGameAtThisScore) seasonShareLine(status?.seasonRank) else null
        } else {
            null
        }

        val url = "${tokenStore.getServerUrl().trimEnd('/')}/events/$eventId"
        val shareText = if (hasFinalScore) {
            buildResultShareText(teamOneName, scoreOne, teamTwoName, scoreTwo, seasonLine, url)
        } else {
            null
        }

        return RecapUiState(
            eventId = eventId,
            isLoading = false,
            teamOneName = teamOneName,
            teamTwoName = teamTwoName,
            scoreLine = resultScoreLine(teamOneName, scoreOne, teamTwoName, scoreTwo),
            scoreOne = scoreOne,
            scoreTwo = scoreTwo,
            hasFinalScore = hasFinalScore,
            scoreSets = sets,
            setsLine = if (tennisScoring) setsLineOf(sets) else null,
            isTennisScoring = tennisScoring,
            seasonLine = seasonLine,
            shareText = shareText,
        )
    }
}
