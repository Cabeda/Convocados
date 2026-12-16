package dev.convocados.data.datastore

import android.content.Context
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.os.LocaleListCompat
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import dagger.hilt.android.qualifiers.ApplicationContext
import dev.convocados.ui.theme.ThemeMode
import dev.convocados.util.normalizeForMatch
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import javax.inject.Inject
import javax.inject.Singleton

private val Context.dataStore by preferencesDataStore("settings")

/** How long a name stays "mine": a weekly game's list is gone by then (the web's `addedHere` TTL). */
private const val ADDED_HERE_TTL_MS = 3L * 86_400_000L
private const val ADDED_HERE_SEPARATOR = '\u0000'
private const val ADDED_HERE_KEEP = 500

private fun addedHereEntry(eventId: String, name: String, at: Long) = "$eventId$ADDED_HERE_SEPARATOR$name$ADDED_HERE_SEPARATOR$at"

private fun addedHereKey(raw: String): Pair<String, String>? {
    val parts = raw.split(ADDED_HERE_SEPARATOR)
    return if (parts.size == 3) parts[0] to parts[1] else null
}

private fun addedHereName(raw: String, eventId: String, nowMs: Long): String? {
    val parts = raw.split(ADDED_HERE_SEPARATOR)
    if (parts.size != 3 || parts[0] != eventId) return null
    val at = parts[2].toLongOrNull() ?: return null
    return parts[1].takeIf { nowMs - at < ADDED_HERE_TTL_MS }
}

@Singleton
class SettingsStore @Inject constructor(@ApplicationContext private val context: Context) {

    private val LOCALE_KEY = stringPreferencesKey("locale")
    private val THEME_KEY = stringPreferencesKey("theme_mode")
    private val AUTO_PAY_ON_JOIN_KEY = booleanPreferencesKey("auto_pay_on_join")
    private val DYNAMIC_COLOR_KEY = booleanPreferencesKey("dynamic_color")
    // Post-game Season Rank reveals the viewer has dismissed, keyed by the
    // GameHistory id of the game the reveal described. A Set so dismissing one
    // game's reveal never suppresses another's.
    private val DISMISSED_RANK_REVEALS_KEY = stringSetPreferencesKey("dismissed_rank_reveals")
    // Last games whose full recap the viewer has already opened ("<eventId>:<gameKey>"): the recap then
    // folds to its one-line strip once nothing is left for them.
    private val SEEN_RECAPS_KEY = stringSetPreferencesKey("seen_recaps")
    // Whether the POST_NOTIFICATIONS runtime dialog was already attempted —
    // needed to tell "never asked" (OFF) from "permanently denied" (BLOCKED),
    // since shouldShowRationale is false in both cases before the first ask.
    private val NOTIF_PERM_REQUESTED_KEY = booleanPreferencesKey("notification_permission_requested")
    // When the event page's quiet push row was dismissed; hidden for a cooldown so
    // a viewer who does not want notifications is not asked on every game.
    private val EVENT_PUSH_DISMISSED_AT_KEY = longPreferencesKey("event_push_dismissed_at")

    val locale: Flow<String> = context.dataStore.data.map { it[LOCALE_KEY] ?: "en" }

    suspend fun setLocale(locale: String) {
        context.dataStore.edit { it[LOCALE_KEY] = locale }
        val localeList = LocaleListCompat.forLanguageTags(locale)
        AppCompatDelegate.setApplicationLocales(localeList)
    }

    val themeMode: Flow<ThemeMode> = context.dataStore.data.map { prefs ->
        when (prefs[THEME_KEY]) {
            "light" -> ThemeMode.Light
            "dark" -> ThemeMode.Dark
            else -> ThemeMode.System
        }
    }

    suspend fun setThemeMode(mode: ThemeMode) {
        context.dataStore.edit { prefs ->
            prefs[THEME_KEY] = when (mode) {
                ThemeMode.Light -> "light"
                ThemeMode.Dark -> "dark"
                ThemeMode.System -> "system"
            }
        }
    }

    val autoPayOnJoin: Flow<Boolean> = context.dataStore.data.map { it[AUTO_PAY_ON_JOIN_KEY] ?: false }

    suspend fun setAutoPayOnJoin(enabled: Boolean) {
        context.dataStore.edit { it[AUTO_PAY_ON_JOIN_KEY] = enabled }
    }

    /** Material You dynamic color (Android 12+). Defaults off to preserve brand palette. */
    val dynamicColor: Flow<Boolean> = context.dataStore.data.map { it[DYNAMIC_COLOR_KEY] ?: false }

    suspend fun setDynamicColor(enabled: Boolean) {
        context.dataStore.edit { it[DYNAMIC_COLOR_KEY] = enabled }
    }

    /** GameHistory ids whose post-game Season Rank reveal has been dismissed. */
    val dismissedRankReveals: Flow<Set<String>> =
        context.dataStore.data.map { it[DISMISSED_RANK_REVEALS_KEY] ?: emptySet() }

    suspend fun dismissRankReveal(historyId: String) {
        context.dataStore.edit { prefs ->
            prefs[DISMISSED_RANK_REVEALS_KEY] = (prefs[DISMISSED_RANK_REVEALS_KEY] ?: emptySet()) + historyId
        }
    }

    val seenRecaps: Flow<Set<String>> =
        context.dataStore.data.map { it[SEEN_RECAPS_KEY] ?: emptySet() }

    suspend fun markRecapSeen(key: String) {
        context.dataStore.edit { prefs -> prefs[SEEN_RECAPS_KEY] = ((prefs[SEEN_RECAPS_KEY] ?: emptySet()) + key).toList().takeLast(200).toSet() }
    }

    /** True once the notification permission dialog has been attempted at least once. */
    val notificationPermissionRequested: Flow<Boolean> =
        context.dataStore.data.map { it[NOTIF_PERM_REQUESTED_KEY] ?: false }

    suspend fun markNotificationPermissionRequested() {
        context.dataStore.edit { it[NOTIF_PERM_REQUESTED_KEY] = true }
    }

    /** Epoch millis of the last dismissal of the event page's push row; 0 means never dismissed. */
    val eventPushDismissedAt: Flow<Long> =
        context.dataStore.data.map { it[EVENT_PUSH_DISMISSED_AT_KEY] ?: 0L }

    suspend fun dismissEventPushRow(nowMs: Long) {
        context.dataStore.edit { it[EVENT_PUSH_DISMISSED_AT_KEY] = nowMs }
    }

    // #1166: epoch-ms until which the "Add your other games" Home prompt stays
    // hidden after dismissal (30-day cooldown, mirroring the web prompt).
    private val ADD_GAMES_PROMPT_DISMISSED_UNTIL_KEY = longPreferencesKey("add_games_prompt_dismissed_until")

    val addGamesPromptDismissedUntil: Flow<Long> =
        context.dataStore.data.map { it[ADD_GAMES_PROMPT_DISMISSED_UNTIL_KEY] ?: 0L }

    suspend fun setAddGamesPromptDismissedUntil(epochMs: Long) {
        context.dataStore.edit { it[ADD_GAMES_PROMPT_DISMISSED_UNTIL_KEY] = epochMs }
    }

    companion object {
        /** How long dismissing the growth prompt hides it on every surface (Home and the recap). */
        const val ADD_GAMES_PROMPT_COOLDOWN_MS = 30L * 24 * 60 * 60 * 1000
    }

    // Invitations inbox: direct roster adds the viewer has acknowledged. Stored
    // as a comma-joined Event-id set, mirroring the web's localStorage flag.
    private val ROSTER_ADDS_ACKED_KEY = stringPreferencesKey("roster_adds_acked")

    val rosterAddsAcked: Flow<Set<String>> =
        context.dataStore.data.map { prefs ->
            prefs[ROSTER_ADDS_ACKED_KEY]
                ?.split(",")
                ?.filter { it.isNotBlank() }
                ?.toSet()
                .orEmpty()
        }

    suspend fun ackRosterAdd(eventId: String) {
        context.dataStore.edit { prefs ->
            val current = prefs[ROSTER_ADDS_ACKED_KEY]
                ?.split(",")
                ?.filter { it.isNotBlank() }
                ?.toMutableSet()
                ?: mutableSetOf()
            current.add(eventId)
            prefs[ROSTER_ADDS_ACKED_KEY] = current.joinToString(",")
        }
    }

    // Names added to an event from THIS device, so the visitor who added a person can take them back and nobody
    // else's. The server does not return the new row's id, so the normalized name is the key (same rule as the
    // web's src/lib/addedHere.ts). It also closes the guest entry once the name is on the roster.
    private val ADDED_HERE_KEY = stringSetPreferencesKey("added_here")

    /** Normalized names this device added to [eventId] within the TTL. */
    fun addedHereNames(eventId: String, nowMs: Long = System.currentTimeMillis()): Flow<Set<String>> =
        context.dataStore.data.map { prefs ->
            (prefs[ADDED_HERE_KEY] ?: emptySet())
                .mapNotNull { raw -> addedHereName(raw, eventId, nowMs) }
                .toSet()
        }

    suspend fun rememberAddedHere(eventId: String, name: String, nowMs: Long = System.currentTimeMillis()) {
        val normalized = normalizeForMatch(name)
        context.dataStore.edit { prefs ->
            val key = eventId to normalized
            val kept = (prefs[ADDED_HERE_KEY] ?: emptySet()).filterNot { addedHereKey(it) == key }
            prefs[ADDED_HERE_KEY] = (kept + addedHereEntry(eventId, normalized, nowMs)).toList().takeLast(ADDED_HERE_KEEP).toSet()
        }
    }

    suspend fun forgetAddedHere(eventId: String, name: String) {
        val key = eventId to normalizeForMatch(name)
        context.dataStore.edit { prefs ->
            prefs[ADDED_HERE_KEY] = (prefs[ADDED_HERE_KEY] ?: emptySet())
                .filterNot { addedHereKey(it) == key }
                .toSet()
        }
    }
}
