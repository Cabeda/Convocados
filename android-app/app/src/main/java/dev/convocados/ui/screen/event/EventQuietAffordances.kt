package dev.convocados.ui.screen.event

import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.NotificationsNone
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.data.push.DevicePushState
import dev.convocados.data.push.classifyDevicePushState
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

/** How long a dismissed event-page push nudge stays away, matching the web row's cooldown. */
internal const val EVENT_PUSH_ROW_COOLDOWN_MS = 14L * 24 * 60 * 60 * 1000

internal enum class EventPushRowState { Hidden, Prompt, Blocked }

/**
 * Hidden once notifications are on (or the nudge was dismissed), a prompt while
 * the system dialog can still be shown, and the settings hint once only system
 * settings can turn notifications back on.
 */
internal fun eventPushRowState(
    isAuthenticated: Boolean, notificationsEnabled: Boolean, canRequestInApp: Boolean,
    permissionGranted: Boolean, shouldShowRationale: Boolean, hasRequested: Boolean,
    dismissedAt: Long?, nowMs: Long,
): EventPushRowState {
    if (!isAuthenticated || notificationsEnabled) return EventPushRowState.Hidden
    if (dismissedAt != null && nowMs - dismissedAt < EVENT_PUSH_ROW_COOLDOWN_MS) return EventPushRowState.Hidden
    return when (classifyDevicePushState(notificationsEnabled, canRequestInApp, permissionGranted, shouldShowRationale, hasRequested)) {
        DevicePushState.ON -> EventPushRowState.Hidden
        DevicePushState.OFF -> EventPushRowState.Prompt
        DevicePushState.BLOCKED -> EventPushRowState.Blocked
    }
}

/** The quiet offline line; [since] is carried through an online transition so the next drop stays truthful. */
internal data class OfflineLineState(val visible: Boolean, val since: Long?)

internal fun offlineLineState(
    refreshFailed: Boolean, hasCachedEvent: Boolean, isOnline: Boolean,
    lastSyncedAt: Long?, eventUpdatedAt: String?,
): OfflineLineState {
    val since = lastSyncedAt ?: eventUpdatedAt?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }
    // No time means no truthful timestamp, so the line is withheld rather than guessed.
    return OfflineLineState(since != null && shouldShowOfflineStaleBanner(refreshFailed, hasCachedEvent, isOnline), since)
}

/** One quiet line, no box and no alert: static text with a polite live region. */
@Composable
internal fun OfflineLine(since: Long) {
    val configuration = LocalConfiguration.current
    val locale = remember(configuration) { configuration.locales[0] ?: Locale.getDefault() }
    val time = remember(since, locale) {
        DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).format(Instant.ofEpochMilli(since))
    }
    Text(
        stringResource(R.string.offline_showing, time),
        Modifier.fillMaxWidth().padding(bottom = 8.dp).semantics { liveRegion = LiveRegionMode.Polite },
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

/** The quiet notification row: an icon, one sentence, plain text actions. */
@Composable
internal fun EventPushQuietRow(
    state: EventPushRowState, onEnable: () -> Unit, onDismiss: () -> Unit, onOpenSettings: () -> Unit,
) {
    val tint = MaterialTheme.colorScheme.onSurfaceVariant
    when (state) {
        EventPushRowState.Hidden -> Unit
        EventPushRowState.Prompt -> QuietRow(
            { Icon(Icons.Default.NotificationsNone, null, tint = tint, modifier = Modifier.size(20.dp)) },
            stringResource(R.string.event_push_row),
            {
                TextButton(onEnable) { Text(stringResource(R.string.enable_push), fontWeight = FontWeight.SemiBold) }
                TextButton(onDismiss) { Text(stringResource(R.string.dismiss), color = tint) }
            },
        )
        EventPushRowState.Blocked -> QuietRow(
            { Icon(Icons.Default.Block, null, tint = tint, modifier = Modifier.size(20.dp)) },
            stringResource(R.string.event_push_blocked),
            { TextButton(onOpenSettings) { Text(stringResource(R.string.open_notification_settings), fontWeight = FontWeight.SemiBold) } },
        )
    }
}

@Composable
private fun QuietRow(icon: @Composable () -> Unit, text: String, actions: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        icon(); Spacer(Modifier.width(8.dp))
        Text(text, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        actions()
    }
}
