package dev.convocados.data.api

/**
 * ADR 0018 organizer-automation bounds, mirroring the server validators
 * (`PUT /api/events/{id}/auto-confirm`, `PUT /api/me/notification-preferences`)
 * so :app never sends a value the web routes would reject. Safe defaults stay
 * off / 3 / "09:00" — an organizer opts in, never the other way round (#1772).
 */
object OrganizerAutomation {
    const val AUTO_CONFIRM_MIN_THRESHOLD = 2
    const val AUTO_CONFIRM_MAX_THRESHOLD = 5
    const val AUTO_CONFIRM_DEFAULT_THRESHOLD = 3
    const val DEFAULT_DIGEST_TIME = "09:00"

    private val DIGEST_TIME_PATTERN = Regex("""^([01]\d|2[0-3]):[0-5]\d$""")

    fun isValidAutoConfirmThreshold(value: Int): Boolean =
        value in AUTO_CONFIRM_MIN_THRESHOLD..AUTO_CONFIRM_MAX_THRESHOLD

    /** A slider's float can land a hair outside 2..5; the server 400s there, so clamp before sending. */
    fun coerceAutoConfirmThreshold(value: Int): Int =
        value.coerceIn(AUTO_CONFIRM_MIN_THRESHOLD, AUTO_CONFIRM_MAX_THRESHOLD)

    fun isValidDigestTime(value: String): Boolean = DIGEST_TIME_PATTERN.matches(value)

    /** `(hour, minute)` for the Material 3 time picker, or null when not HH:MM. */
    fun parseDigestTime(value: String): Pair<Int, Int>? {
        if (!isValidDigestTime(value)) return null
        return value.substringBefore(':').toInt() to value.substringAfter(':').toInt()
    }

    fun formatDigestTime(hour: Int, minute: Int): String =
        "${hour.coerceIn(0, 23).toString().padStart(2, '0')}:${minute.coerceIn(0, 59).toString().padStart(2, '0')}"
}
