package dev.convocados.ui.screen.seasons

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay

/**
 * Calls [onTick] every [intervalMs] while the screen is RESUMED, so the Season table follows the games the same way the
 * web table does. The loop is cancelled when the screen leaves the foreground and starts again (with a fresh wait) when
 * it returns, so a backgrounded app never polls.
 */
@Composable
fun PollWhileResumed(
    intervalMs: Long = SEASON_POLL_MS,
    enabled: Boolean = true,
    onTick: suspend () -> Unit,
) {
    val lifecycleOwner = LocalLifecycleOwner.current
    val currentTick by rememberUpdatedState(onTick)
    LaunchedEffect(lifecycleOwner, enabled, intervalMs) {
        if (!enabled) return@LaunchedEffect
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                delay(intervalMs)
                currentTick()
            }
        }
    }
}
