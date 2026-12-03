package dev.convocados.wear.util

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import kotlin.math.abs

/** Parse an ISO date-time string to [Instant], tolerating both zoned and UTC formats. */
fun parseInstant(dateTime: String): Instant? = try {
    ZonedDateTime.parse(dateTime, DateTimeFormatter.ISO_DATE_TIME).toInstant()
} catch (_: Exception) {
    try { Instant.parse(dateTime) } catch (_: Exception) { null }
}

/** ISO-8601 UTC (with millis) bounds of the device-local "today". Mirrors the
 *  watch API's today-scoped events query (issue #691). */
fun todayBoundsIso(): Pair<String, String> {
    val zone = ZoneId.systemDefault()
    val today = LocalDate.now(zone)
    val fmt = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)
    val start = today.atStartOfDay(zone).toInstant()
    val end = today.plusDays(1).atStartOfDay(zone).toInstant()
    return fmt.format(start) to fmt.format(end)
}

/** Whether a game can be scored: within 1 hour before start, or any time after. */
fun canScoreGame(dateTime: String): Boolean {
    val instant = parseInstant(dateTime) ?: return false
    val minutesUntil = ChronoUnit.MINUTES.between(Instant.now(), instant)
    return minutesUntil <= 60
}

/** Whether a past game should be hidden from the main list.
 *  Non-recurring games older than 1 day are hidden from the upcoming view. */
fun isStalePastGame(dateTime: String, isRecurring: Boolean): Boolean {
    if (isRecurring) return false
    val instant = parseInstant(dateTime) ?: return true
    val minutesAgo = ChronoUnit.MINUTES.between(instant, Instant.now())
    return minutesAgo > 1440 // more than 1 day ago
}

/** Human-friendly relative time label for wear UI. */
fun formatRelativeTime(dateTime: String, now: Instant = Instant.now()): String {
    val instant = parseInstant(dateTime) ?: return dateTime
    val seconds = ChronoUnit.SECONDS.between(now, instant)
    val minutes = ChronoUnit.MINUTES.between(now, instant)

    return when {
        seconds > 0 && minutes == 0L -> "In 1m"
        minutes in -120..0 -> "In progress"
        minutes in 1..59 -> "In ${minutes}m"
        minutes in 60..1440 -> "In ${minutes / 60}h ${minutes % 60}m"
        minutes > 1440 -> {
            val zoned = instant.atZone(ZoneId.systemDefault())
            zoned.format(DateTimeFormatter.ofPattern("EEE HH:mm"))
        }
        minutes in -1440..-121 -> {
            val ago = abs(minutes)
            "${ago / 60}h ago"
        }
        else -> {
            val zoned = instant.atZone(ZoneId.systemDefault())
            zoned.format(DateTimeFormatter.ofPattern("MMM d"))
        }
    }
}

/** Default game duration in minutes by sport ID. */
fun sportDurationMinutes(sport: String): Int = when (sport) {
    "football-5v5" -> 60
    "football-7v7" -> 70
    "football-11v11" -> 90
    "futsal" -> 60
    "basketball" -> 48
    "volleyball" -> 60
    "tennis-singles", "tennis-doubles" -> 90
    "padel" -> 90
    else -> 60
}

enum class GameListTimeState {
    UPCOMING,
    LIVE,
    ENDED,
    UNKNOWN,
}

/** Classifies the games-list label using kickoff and the Event's duration.
 *  Falls back to the sport's expected duration when the Event sends none. */
fun gameListTimeState(
    dateTime: String,
    sport: String,
    now: Instant = Instant.now(),
    durationMinutes: Int = sportDurationMinutes(sport),
): GameListTimeState {
    val start = parseInstant(dateTime) ?: return GameListTimeState.UNKNOWN
    val end = start.plus(durationMinutes.toLong(), ChronoUnit.MINUTES)

    return when {
        now.isBefore(start) -> GameListTimeState.UPCOMING
        now.isBefore(end) -> GameListTimeState.LIVE
        else -> GameListTimeState.ENDED
    }
}

/** Returns elapsed fraction (0f..1f) of a game given its start time and sport. */
fun gameProgressFraction(dateTime: String, sport: String): Float {
    val start = parseInstant(dateTime) ?: return 0f
    val now = Instant.now()
    val elapsed = ChronoUnit.SECONDS.between(start, now)
    if (elapsed <= 0) return 0f
    val total = sportDurationMinutes(sport) * 60L
    return (elapsed.toFloat() / total).coerceIn(0f, 1f)
}
