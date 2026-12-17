package dev.convocados.wear.ui.screen.recap

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.convocados.wear.data.api.SetScore
import dev.convocados.wear.data.api.WearApiClient
import dev.convocados.wear.data.auth.WearTokenStore
import dev.convocados.wear.data.local.entity.WearGameEntity
import dev.convocados.wear.data.local.entity.WearHistoryEntity
import dev.convocados.wear.data.repository.WearGameRepository
import dev.convocados.wear.ui.screen.score.hasCompletedMatch
import dev.convocados.wear.ui.screen.score.isStructuredTennisScore
import dev.convocados.wear.ui.screen.score.matchScoreFromSets
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.Json
import javax.inject.Inject

@Immutable
data class RecapUiState(
    val eventId: String = "",
    val game: WearGameEntity? = null,
    val history: WearHistoryEntity? = null,
    val scoreOne: Int? = null,
    val scoreTwo: Int? = null,
    /** False for a scoreless game, an incomplete match, or a legacy scalar result. */
    val hasFinalScore: Boolean = false,
    val teamOneName: String = "Team 1",
    val teamTwoName: String = "Team 2",
    val setsLine: String? = null,
    val seasonLine: String? = null,
    val isLoading: Boolean = true,
)

@HiltViewModel
class RecapViewModel @Inject constructor(
    private val repository: WearGameRepository,
    private val client: WearApiClient,
    private val tokenStore: WearTokenStore,
) : ViewModel() {

    private val _uiState = MutableStateFlow(RecapUiState())
    val uiState: StateFlow<RecapUiState> = _uiState.asStateFlow()

    private var eventId: String = ""

    fun load(eventId: String) {
        if (this.eventId == eventId) return
        this.eventId = eventId
        viewModelScope.launch {
            _uiState.value = RecapUiState(eventId = eventId)
            val game = repository.getGame(eventId)
            repository.refreshHistory(eventId)
            val history = repository.getLatestHistory(eventId)
            // A lookup failure is not a game that went uncounted: fall back to
            // the score-only recap rather than blocking the share with a spinner.
            val movement = runCatching { client.getPostGameStatus(eventId) }
                .getOrNull()?.seasonRank?.takeIf { it.counted }
            _uiState.value = snapshot(game, history, movement)
        }
    }

    /**
     * Builds the share text from a fresh read of the history and the season
     * movement, so a score saved after the recap opened is the one sent.
     * Null when there is no final score to share.
     */
    suspend fun shareText(): String? {
        val history = repository.getLatestHistory(eventId) ?: return null
        val game = repository.getGame(eventId)
        val score = scoreOf(game, history)
        if (!score.hasFinal) return null
        val movement = runCatching { client.getPostGameStatus(eventId) }
            .getOrNull()?.seasonRank?.takeIf { it.counted }
        return ResultShareText.build(
            teamOneName = nameOf(history?.teamOneName, game?.teamOneName, "Team 1"),
            scoreOne = score.one,
            teamTwoName = nameOf(history?.teamTwoName, game?.teamTwoName, "Team 2"),
            scoreTwo = score.two,
            seasonLine = ResultShareText.seasonLine(movement),
            url = eventUrl(),
        )
    }

    /** Count the share after the chooser launches. Failures are silent: counting never delays the UI. */
    fun recordResultShare() {
        viewModelScope.launch {
            runCatching { client.recordResultShare(eventId) }
        }
    }

    /** The same address the phone shares: the event page, never a query string. */
    fun eventUrl(): String = "${tokenStore.getServerUrl().trimEnd('/')}/events/$eventId"

    private fun snapshot(
        game: WearGameEntity?,
        history: WearHistoryEntity?,
        movement: dev.convocados.wear.data.api.SeasonRankMovement?,
    ): RecapUiState {
        val score = scoreOf(game, history)
        return RecapUiState(
            eventId = eventId,
            game = game,
            history = history,
            scoreOne = score.one,
            scoreTwo = score.two,
            hasFinalScore = score.hasFinal,
            teamOneName = nameOf(history?.teamOneName, game?.teamOneName, "Team 1"),
            teamTwoName = nameOf(history?.teamTwoName, game?.teamTwoName, "Team 2"),
            setsLine = if (score.tennis) setsLineOf(score.sets) else null,
            seasonLine = ResultShareText.seasonLine(movement),
            isLoading = false,
        )
    }

    private data class ScoreSnapshot(
        val one: Int?,
        val two: Int?,
        val sets: List<SetScore>,
        val tennis: Boolean,
        val hasFinal: Boolean,
    )

    /** The score rules the live screen uses, so Finish cannot show a shareable result the scorer did not have. */
    private fun scoreOf(game: WearGameEntity?, history: WearHistoryEntity?): ScoreSnapshot {
        val tennis = isStructuredTennisScore(game?.sport)
        val sets = history?.scoreSetsJson
            ?.let { runCatching { Json.decodeFromString<List<SetScore>>(it) }.getOrNull() }
            ?: emptyList()
        val structured = tennis && sets.isNotEmpty()
        return ScoreSnapshot(
            one = if (structured) matchScoreFromSets(sets).first else history?.scoreOne,
            two = if (structured) matchScoreFromSets(sets).second else history?.scoreTwo,
            sets = sets,
            tennis = tennis,
            hasFinal = if (tennis) hasCompletedMatch(sets) else history?.scoreOne != null && history?.scoreTwo != null,
        )
    }

    private fun nameOf(historyName: String?, gameName: String?, fallback: String): String =
        historyName?.takeIf { it.isNotBlank() } ?: gameName?.takeIf { it.isNotBlank() } ?: fallback

    private fun setsLineOf(sets: List<SetScore>): String? =
        if (sets.isEmpty()) null else sets.joinToString(" \u00b7 ") { set ->
            if (set.tiebreakTeamOne != null && set.tiebreakTeamTwo != null) {
                "${set.teamOne}-${set.teamTwo} (${set.tiebreakTeamOne}-${set.tiebreakTeamTwo})"
            } else {
                "${set.teamOne}-${set.teamTwo}"
            }
        }
}
