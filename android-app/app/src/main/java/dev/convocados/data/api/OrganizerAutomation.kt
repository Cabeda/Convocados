package dev.convocados.data.api

import java.util.Locale

/**
 * ADR 0018 bounds shared by the :app settings surfaces and the server routes.
 *
 * The web writers reject a threshold outside 2..5 and a digest time that is not
 * zero-padded HH:MM. Clamping and normalising here means :app never sends a
 * value the routes would 400, and older servers that omit these fields decode
 * to the same safe defaults the web uses.
 */
object OrganizerAutomation {
    const val AUTO_CONFIRM_MIN = 2
    const val AUTO_CONFIRM_MAX = 5
    const val AUTO_CONFIRM_DEFAULT = 3
    const val DIGEST_TIME_DEFAULT = "09:00"

    /** The threshold slider's discrete values are MIN..MAX inclusive. */
    val AUTO_CONFIRM_STEPS = AUTO_CONFIRM_MAX - AUTO_CONFIRM_MIN - 1

    fun clampThreshold(value: Int): Int = value.coerceIn(AUTO_CONFIRM_MIN, AUTO_CONFIRM_MAX)

    /**
     * Accepts a text-field entry like "9:5" and returns the server's "09:05".
     * Returns null when the value would be rejected by PUT /notification-preferences.
     */
    fun normalizeDigestTime(value: String): String? {
        val parts = value.trim().split(":")
        if (parts.size != 2) return null
        val hour = parts[0].toIntOrNull() ?: return null
        val minute = parts[1].toIntOrNull() ?: return null
        if (hour !in 0..23 || minute !in 0..59) return null
        return String.format(Locale.US, "%02d:%02d", hour, minute)
    }

    fun isValidDigestTime(value: String): Boolean = normalizeDigestTime(value) != null
}
