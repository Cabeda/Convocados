package dev.convocados.ui.screen.history

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.convocados.data.api.ApiException
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.KnowPlayerNext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

/** One player a history card wants to re-evaluate, with the gate count captured at tap time. */
data class PlayerRerankTarget(val name: String, val gamesPlayed: Int)

/**
 * The one answer to "may this player be re-ranked from a history screen?".
 *
 * The server gate is PlayerRating.gamesPlayed ≤ 3, manager-only, ratings on,
 * never the viewer's own row. Ratings are owner/admin-only and paginated, so
 * every page is loaded before anything is offered: a failed page yields an
 * empty map, because an unknown count must never read as "0 games" and promise
 * a reset the server would refuse.
 */
@HiltViewModel
class PlayerRerankViewModel @Inject constructor(private val api: ConvocadosApi) : ViewModel() {
    private val RE_RERANK_MAX_GAMES = 3

    private val _gamesByName = MutableStateFlow<Map<String, Int>>(emptyMap())
    /** The one answer the surfaces render: lowercase name → games played, only for eligible players. */
    private val _eligible = MutableStateFlow<Map<String, Int>>(emptyMap())
    val eligible: StateFlow<Map<String, Int>> = _eligible
    private val _canManage = MutableStateFlow(false)
    val canManage: StateFlow<Boolean> = _canManage
    private val _eloEnabled = MutableStateFlow(false)
    val eloEnabled: StateFlow<Boolean> = _eloEnabled
    private val _viewerName = MutableStateFlow<String?>(null)
    val viewerName: StateFlow<String?> = _viewerName

    private fun recomputeEligible() {
        _eligible.value = if (!_canManage.value || !_eloEnabled.value) emptyMap()
        else _gamesByName.value.filter { (name, games) ->
            games <= RE_RERANK_MAX_GAMES && name != _viewerName.value?.lowercase()
        }
    }

    private val _target = MutableStateFlow<PlayerRerankTarget?>(null)
    val target: StateFlow<PlayerRerankTarget?> = _target
    private val _busy = MutableStateFlow(false)
    val busy: StateFlow<Boolean> = _busy
    /** Set on a 400: the host shows the localized "too many games" copy. */
    private val _refused = MutableStateFlow(false)
    val refused: StateFlow<Boolean> = _refused
    /** A non-400 refusal, shown verbatim with the confirm still open. */
    private val _message = MutableStateFlow<String?>(null)
    val message: StateFlow<String?> = _message

    private val _deckOpen = MutableStateFlow(false)
    val deckOpen: StateFlow<Boolean> = _deckOpen
    private val _deck = MutableStateFlow<KnowPlayerNext?>(null)
    val deck: StateFlow<KnowPlayerNext?> = _deck
    /** Name whose reset was just requested; the deck shows the landing notice when it cannot serve a pair. */
    private val _requestedName = MutableStateFlow<String?>(null)
    val requestedName: StateFlow<String?> = _requestedName

    private var eventId: String? = null

    fun load(id: String) {
        eventId = id
        viewModelScope.launch {
            val user = runCatching { api.fetchUserInfo() }.getOrNull()
            val event = runCatching { api.fetchEvent(id) }.getOrNull()
            _viewerName.value = user?.name
            val viewerId = user?.id
            val isOwner = viewerId != null && event?.ownerId == viewerId
            val manages = isOwner || event?.isAdmin == true || event?.ownerId == null
            _canManage.value = manages
            _eloEnabled.value = event?.eloEnabled == true
            recomputeEligible()

            if (!manages || event?.eloEnabled != true) {
                _gamesByName.value = emptyMap()
                recomputeEligible()
                return@launch
            }
            val all = mutableMapOf<String, Int>()
            var cursor: String? = null
            var complete = true
            try {
                do {
                    val page = api.fetchRatings(id, cursor)
                    page.data.forEach { all[it.name.lowercase()] = it.gamesPlayed }
                    cursor = page.nextCursor.takeIf { page.hasMore }
                } while (cursor != null)
            } catch (e: Exception) {
                complete = false
            }
            _gamesByName.value = if (complete) all.toMap() else emptyMap()
            recomputeEligible()
        }
    }

    /** null means the surface must not offer a trigger for this name. */
    fun gamesPlayedFor(name: String): Int? = _eligible.value[name.lowercase()]

    fun open(name: String, gamesPlayed: Int) {
        _refused.value = false
        _message.value = null
        _target.value = PlayerRerankTarget(name, gamesPlayed)
    }

    fun dismiss() {
        _target.value = null
        _refused.value = false
        _message.value = null
    }

    fun confirmRerank() {
        val id = eventId ?: return
        val t = _target.value ?: return
        if (_busy.value) return
        viewModelScope.launch {
            _busy.value = true
            val result = runCatching { api.postKnowPlayerReset(id, t.name) }
            _busy.value = false
            result.onSuccess {
                _target.value = null
                openDeck(id, t.name)
            }.onFailure { e ->
                if (e is ApiException && e.code == 400) _refused.value = true
                else _message.value = e.message
            }
        }
    }

    private suspend fun openDeck(id: String, candidate: String) {
        _deck.value = null
        _requestedName.value = candidate
        _deckOpen.value = true
        runCatching { api.fetchKnowPlayerNext(id, candidate) }
            .onSuccess { _deck.value = it }
            .onFailure { _deck.value = KnowPlayerNext(done = true) }
    }

    fun answer(choice: String) {
        val id = eventId ?: return
        val next = _deck.value ?: return
        val candidate = next.candidateName ?: return
        val anchor = next.anchorName ?: return
        if (_busy.value) return
        _requestedName.value = null
        viewModelScope.launch {
            _busy.value = true
            runCatching { api.postKnowPlayerVote(id, candidate, anchor, choice) }
                .onSuccess { res ->
                    _deck.value = res.next
                    if (res.next.done) load(id) // a seed landed — the gate counts may have moved
                }
                .onFailure { /* a failed vote keeps the deck; nothing destructive happened */ }
            _busy.value = false
        }
    }

    fun closeDeck() {
        _deckOpen.value = false
        _deck.value = null
        _requestedName.value = null
    }
}
