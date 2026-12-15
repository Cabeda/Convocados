package dev.convocados.ui.screen.rankings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.convocados.R
import dev.convocados.data.api.ApiException
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.EventDetail
import dev.convocados.data.api.KnowPlayerNext
import dev.convocados.data.api.UserProfile
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

/** Who a re-rank/reset would act on, with the rating-game count captured when the trigger opened. */
data class RerankTarget(val name: String, val gamesPlayed: Int)

/**
 * The confirm → reset → deck flow behind every Android "rank this player again"
 * trigger (history list cards and the history detail), mirroring the web flow in
 * `RerankDialogs`: the server owns the ≤3-games gate, its too-many-games refusal
 * is the one error relabelled with localized copy, and every other refusal keeps
 * the confirm open with the server's own sentence. One shared answer so the
 * surfaces cannot drift — the same seam the web component serves.
 *
 * Gate context comes from the manager-only ratings endpoint (every page): when
 * that load fails or is incomplete, no count is known, so nothing is offered
 * rather than promising a reset the server may refuse.
 */
@HiltViewModel
class PlayerRerankViewModel @Inject constructor(
    private val api: ConvocadosApi,
) : ViewModel() {
    private val _event = MutableStateFlow<EventDetail?>(null)
    val event: StateFlow<EventDetail?> = _event
    private val _user = MutableStateFlow<UserProfile?>(null)
    val user: StateFlow<UserProfile?> = _user
    private val _ratingGames = MutableStateFlow<Map<String, Int>>(emptyMap())
    private val _ratingsUnavailable = MutableStateFlow(true)
    val ratingsUnavailable: StateFlow<Boolean> = _ratingsUnavailable
    /** True once a gate-context load has finished (successfully or not); screens read it to recompose. */
    private val _gateReady = MutableStateFlow(false)
    val gateReady: StateFlow<Boolean> = _gateReady

    private val _resetTarget = MutableStateFlow<RerankTarget?>(null)
    val resetTarget: StateFlow<RerankTarget?> = _resetTarget
    private val _resetting = MutableStateFlow(false)
    val resetting: StateFlow<Boolean> = _resetting
    private val _resetError = MutableStateFlow<String?>(null)
    val resetError: StateFlow<String?> = _resetError
    private val _tooManyGamesRefused = MutableStateFlow(false)
    val tooManyGamesRefused: StateFlow<Boolean> = _tooManyGamesRefused

    private val _deckFor = MutableStateFlow<String?>(null)
    val deckFor: StateFlow<String?> = _deckFor
    private val _knowNext = MutableStateFlow<KnowPlayerNext?>(null)
    val knowNext: StateFlow<KnowPlayerNext?> = _knowNext
    private val _knowBusy = MutableStateFlow(false)
    val knowBusy: StateFlow<Boolean> = _knowBusy
    private val _noticeFor = MutableStateFlow<String?>(null)
    val noticeFor: StateFlow<String?> = _noticeFor

    fun load(eventId: String) {
        viewModelScope.launch {
            _user.value = runCatching { api.fetchUserInfo() }.getOrNull()
            _event.value = runCatching { api.fetchEvent(eventId) }.getOrNull()
            // Every ratings page or nothing: a capped first page would read a
            // veteran past it as "0 games" and offer a reset the server refuses.
            val games = mutableMapOf<String, Int>()
            var cursor: String? = null
            var complete = false
            try {
                var pages = 0
                while (true) {
                    val page = api.fetchRatings(eventId, cursor)
                    page.data.forEach { games[it.name.lowercase()] = it.gamesPlayed }
                    if (!page.hasMore) {
                        complete = true
                        break
                    }
                    val next = page.nextCursor?.takeIf { it.isNotBlank() } ?: break
                    if (++pages > 50) break
                    cursor = next
                }
            } catch (e: Exception) {
                complete = false
            }
            if (complete) _ratingGames.value = games
            _ratingsUnavailable.value = !complete
            _gateReady.value = true
        }
    }

    fun gamesPlayed(name: String): Int = _ratingGames.value[name.lowercase()] ?: 0

    /**
     * Whether the trigger may render for [name]: manager (the Rankings rule),
     * ratings on, a complete ratings load, ≤3 rating games, and not the
     * viewer's own row (the deck cannot serve a voter their own comparison).
     */
    fun canRerank(name: String): Boolean {
        val ev = _event.value ?: return false
        if (!ev.eloEnabled || _ratingsUnavailable.value) return false
        val user = _user.value
        val isOwner = user?.id != null && ev.ownerId == user.id
        if (!isOwner && !ev.isAdmin && ev.ownerId != null) return false
        if (isSelfRow(name, ev, user)) return false
        return gamesPlayed(name) <= RE_RERANK_MAX_GAMES
    }

    /** A linked row is claimed by account id; an unlinked row falls back to the name. */
    private fun isSelfRow(name: String, ev: EventDetail, user: UserProfile?): Boolean {
        val row = ev.players.find { it.name.equals(name, ignoreCase = true) }
        return if (row?.userId != null) {
            row.userId == user?.id
        } else {
            user != null && name.equals(user.name, ignoreCase = true)
        }
    }

    fun requestRerank(name: String) {
        _resetError.value = null
        _tooManyGamesRefused.value = false
        _resetTarget.value = RerankTarget(name, gamesPlayed(name))
    }

    fun cancelRerank() {
        if (_resetting.value) return
        _resetTarget.value = null
        _resetError.value = null
        _tooManyGamesRefused.value = false
    }

    /** Confirm → reset → deck. A refusal keeps the confirm open with its reason. */
    fun confirmRerank(eventId: String) {
        val target = _resetTarget.value ?: return
        if (_resetting.value) return
        viewModelScope.launch {
            _resetting.value = true
            _resetError.value = null
            _tooManyGamesRefused.value = false
            runCatching { api.postKnowPlayerReset(eventId, target.name) }
                .onSuccess {
                    _resetTarget.value = null
                    openDeck(eventId, target.name)
                }
                .onFailure { e ->
                    // The server's sentence is English-only; the refusal the
                    // organizer can actually hit (too many games) is relabelled
                    // localized by the host. Any other refusal keeps its reason.
                    if (e is ApiException && e.code == 400 && e.message.contains("already has games")) {
                        _tooManyGamesRefused.value = true
                    } else {
                        _resetError.value = e.message ?: "Request failed"
                    }
                }
            _resetting.value = false
        }
    }

    /** Open the deck for this player; nothing servable means the reset landed — say so. */
    fun openDeck(eventId: String, candidate: String) {
        _deckFor.value = candidate
        _knowNext.value = null
        viewModelScope.launch {
            runCatching { api.fetchKnowPlayerNext(eventId, candidate) }
                .onSuccess { next ->
                    _knowNext.value = next
                    if (next.done || next.candidateName == null) {
                        _deckFor.value = null
                        _noticeFor.value = candidate
                    }
                }
                .onFailure {
                    _deckFor.value = null
                    _noticeFor.value = candidate
                }
        }
    }

    /** One deck answer; the server's reply already carries the next pair. */
    fun answerKnowPlayer(eventId: String, choice: String) {
        val current = _knowNext.value ?: return
        val candidate = current.candidateName ?: return
        val anchor = current.anchorName ?: return
        if (_knowBusy.value) return
        viewModelScope.launch {
            _knowBusy.value = true
            runCatching { api.postKnowPlayerVote(eventId, candidate, anchor, choice) }
                .onSuccess { _knowNext.value = it.next }
                .onFailure { openDeck(eventId, candidate) }
            _knowBusy.value = false
        }
    }

    fun closeDeck() {
        _deckFor.value = null
    }

    fun clearNotice() {
        _noticeFor.value = null
    }

    companion object {
        /** Mirrors `RE_RERANK_MAX_GAMES` on the web/server: re-rank only while match evidence is thin. */
        const val RE_RERANK_MAX_GAMES = 3
    }
}

/** The confirm, deck and landed-notice dialogs for [PlayerRerankViewModel] — one copy for every host screen. */
@Composable
fun PlayerRerankHost(
    eventId: String,
    viewModel: PlayerRerankViewModel = hiltViewModel(),
) {
    val target by viewModel.resetTarget.collectAsStateWithLifecycle()
    val resetting by viewModel.resetting.collectAsStateWithLifecycle()
    val resetError by viewModel.resetError.collectAsStateWithLifecycle()
    val tooMany by viewModel.tooManyGamesRefused.collectAsStateWithLifecycle()
    val deckFor by viewModel.deckFor.collectAsStateWithLifecycle()
    val knowNext by viewModel.knowNext.collectAsStateWithLifecycle()
    val knowBusy by viewModel.knowBusy.collectAsStateWithLifecycle()
    val noticeFor by viewModel.noticeFor.collectAsStateWithLifecycle()

    target?.let { t ->
        AlertDialog(
            onDismissRequest = { viewModel.cancelRerank() },
            title = { Text(stringResource(if (t.gamesPlayed > 0) R.string.know_player_rerank_seed else R.string.know_player_reset_seed)) },
            text = {
                Column {
                    Text(
                        stringResource(
                            if (t.gamesPlayed > 0) R.string.know_player_rerank_confirm else R.string.know_player_reset_confirm,
                            t.name,
                        ),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (tooMany) {
                        Text(
                            stringResource(R.string.know_player_rerank_refused),
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(top = 8.dp),
                        )
                    } else {
                        resetError?.let { message ->
                            Text(
                                message,
                                color = MaterialTheme.colorScheme.error,
                                style = MaterialTheme.typography.bodySmall,
                                modifier = Modifier.padding(top = 8.dp),
                            )
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { viewModel.confirmRerank(eventId) }, enabled = !resetting) {
                    Text(
                        stringResource(if (t.gamesPlayed > 0) R.string.know_player_rerank_seed else R.string.know_player_reset_seed),
                        color = MaterialTheme.colorScheme.error,
                        fontWeight = FontWeight.Bold,
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = { viewModel.cancelRerank() }, enabled = !resetting) {
                    Text(stringResource(R.string.cancel))
                }
            },
            containerColor = MaterialTheme.colorScheme.surface,
        )
    }

    if (deckFor != null) {
        AlertDialog(
            onDismissRequest = { viewModel.closeDeck() },
            title = { Text(stringResource(R.string.know_player_rank_button)) },
            text = {
                val next = knowNext
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    when {
                        next == null -> CircularProgressIndicator()
                        next.done || next.candidateName == null ->
                            Text(stringResource(R.string.know_player_done), color = MaterialTheme.colorScheme.onSurfaceVariant)
                        else -> {
                            Text(stringResource(R.string.know_player_title, next.candidateName), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                            Text(stringResource(R.string.know_player_hint), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                            KnowPlayerDeck(next, knowBusy) { choice -> viewModel.answerKnowPlayer(eventId, choice) }
                        }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { viewModel.closeDeck() }) { Text(stringResource(R.string.continue_action), color = MaterialTheme.colorScheme.primary) } },
            containerColor = MaterialTheme.colorScheme.surface,
        )
    }

    noticeFor?.let { name ->
        AlertDialog(
            onDismissRequest = { viewModel.clearNotice() },
            title = { Text(stringResource(R.string.know_player_rerank_seed)) },
            text = { Text(stringResource(R.string.know_player_rerank_requested, name), color = MaterialTheme.colorScheme.onSurfaceVariant) },
            confirmButton = { TextButton(onClick = { viewModel.clearNotice() }) { Text(stringResource(R.string.continue_action), color = MaterialTheme.colorScheme.primary) } },
            containerColor = MaterialTheme.colorScheme.surface,
        )
    }
}
