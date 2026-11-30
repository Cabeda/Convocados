package dev.convocados.ui.screen.payments

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.PayerState
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

/** What the viewer just did to the role: said once, politely, by the line that shows it (`WhoCollects`). */
enum class PayerAnnouncement { Claimed, StoodDown }

/**
 * Who is collecting for the current Game (ADR 0055). The role is a chore, not a privilege.
 * The line the page shows for it is `WhoCollects`, under the next game; this holds its state.
 */
@HiltViewModel
class PayerCardViewModel @Inject constructor(private val api: ConvocadosApi) : ViewModel() {
    private val _state = MutableStateFlow<PayerState?>(null)
    val state: StateFlow<PayerState?> = _state
    private val _busy = MutableStateFlow(false)
    val busy: StateFlow<Boolean> = _busy
    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error
    private val _announcement = MutableStateFlow<PayerAnnouncement?>(null)
    val announcement: StateFlow<PayerAnnouncement?> = _announcement

    fun clearAnnouncement() { _announcement.value = null }

    fun load(eventId: String) {
        viewModelScope.launch {
            runCatching { api.fetchPayer(eventId) }
                .onSuccess { _state.value = it }
                .onFailure { _error.value = it.message }
        }
    }

    fun claim(eventId: String) = act(eventId, PayerAnnouncement.Claimed) { api.claimPayer(eventId) }

    fun standDown(eventId: String) = act(eventId, PayerAnnouncement.StoodDown) { api.standDownPayer(eventId) }

    private fun act(eventId: String, done: PayerAnnouncement, block: suspend () -> Unit) {
        // A second tap while one is in flight does nothing.
        if (_busy.value) return
        // Shut before the coroutine starts, or two quick taps both get in.
        _busy.value = true
        viewModelScope.launch {
            _error.value = null
            runCatching {
                block()
                _state.value = api.fetchPayer(eventId)
                _announcement.value = done
            }.onFailure { _error.value = it.message ?: "failed" }
            _busy.value = false
        }
    }
}
