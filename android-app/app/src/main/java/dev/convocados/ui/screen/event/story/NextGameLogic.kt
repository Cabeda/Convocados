package dev.convocados.ui.screen.event.story

import dev.convocados.data.api.Player
import dev.convocados.data.api.UndoData
import java.time.DayOfWeek
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * Pure view logic for the Next game block and the one roster under it. A port of the rules in
 * `src/lib/nextGame.ts`, `src/lib/eventHeader.ts` and `src/lib/rosterCapacity.ts`; the composables only render what
 * this says, so every rule here is a unit test (`NextGameLogicTest`).
 */

private const val MINUTE_MS = 60_000L
private const val HOUR_MS = 3_600_000L

/** The countdown ("Starts in 3 h 12 min") shows for the last day before kickoff. */
const val COUNTDOWN_WINDOW_MS: Long = 24 * HOUR_MS

data class Countdown(val hours: Int, val minutes: Int)

/** Time to kickoff as hours and minutes, or null when it is a day or more away or has begun. A part-minute rounds up. */
fun countdownOf(msUntilStart: Long): Countdown? {
    if (msUntilStart <= 0 || msUntilStart >= COUNTDOWN_WINDOW_MS) return null
    val total = Math.ceil(msUntilStart.toDouble() / MINUTE_MS).toLong()
    return Countdown(hours = (total / 60).toInt(), minutes = (total % 60).toInt())
}

/**
 * How long to sleep until the next moment the block can change by the clock alone, or null when nothing can:
 * far from the game until the countdown opens, then to the next minute boundary, then to the end.
 */
fun nextTickDelayMs(nowMs: Long, startMs: Long, endMs: Long): Long? = when {
    nowMs < startMs - COUNTDOWN_WINDOW_MS -> startMs - COUNTDOWN_WINDOW_MS - nowMs + SLACK_MS
    nowMs < startMs -> {
        val left = startMs - nowMs
        (left % MINUTE_MS).let { if (it == 0L) MINUTE_MS else it } + SLACK_MS
    }
    nowMs < endMs -> endMs - nowMs + SLACK_MS
    else -> null
}

/** A timer wakes just after a boundary, never just before it. */
private const val SLACK_MS = 50L

private fun dayKey(ms: Long, timezone: String): String {
    val zone = runCatching { ZoneId.of(timezone.ifBlank { "UTC" }) }.getOrDefault(ZoneId.of("UTC"))
    return DateTimeFormatter.ISO_LOCAL_DATE.format(Instant.ofEpochMilli(ms).atZone(zone))
}

/** The game is today, on the calendar of the place where it is played. */
fun isGameDay(nowMs: Long, startMs: Long, timezone: String): Boolean = dayKey(nowMs, timezone) == dayKey(startMs, timezone)

/** The viewer is in another time zone than the game: the name of the game's, so "16:43" is not misread. */
fun foreignTimezoneLabel(eventTimezone: String?, viewerTimezone: String): String? {
    if (eventTimezone.isNullOrBlank() || eventTimezone == "UTC" || eventTimezone == viewerTimezone) return null
    return eventTimezone.substringAfterLast('/').replace('_', ' ')
}

/** Sentence case in the viewer's language: `DateTimeFormatter` gives "mon" or "segunda-feira" in some locales. */
fun sentenceCase(s: String, locale: Locale): String =
    if (s.isEmpty()) s else s.substring(0, 1).uppercase(locale) + s.substring(1)

/** The words of a recurrence the block names; the composable maps each to its string resource. */
sealed interface RepeatLabel {
    data object Weekly : RepeatLabel
    data object EveryDay : RepeatLabel
    data object EveryMonth : RepeatLabel
    data object EveryYear : RepeatLabel
    data class EveryNDays(val n: Int) : RepeatLabel
    data class EveryNWeeks(val n: Int) : RepeatLabel
    data class EveryNMonths(val n: Int) : RepeatLabel
    data class EveryNYears(val n: Int) : RepeatLabel
}

private val ruleJson = Json { ignoreUnknownKeys = true; isLenient = true }

/** How a game repeats, from the event's JSON rule; null for a one-off (or a rule we cannot read). */
fun repeatLabelOf(recurrenceRule: String?): RepeatLabel? {
    if (recurrenceRule.isNullOrBlank()) return null
    val obj = runCatching { ruleJson.parseToJsonElement(recurrenceRule).jsonObject }.getOrNull() ?: return null
    val freq = obj["freq"]?.jsonPrimitive?.content ?: return null
    val n = runCatching { obj["interval"]?.jsonPrimitive?.int }.getOrNull()?.coerceAtLeast(1) ?: 1
    return when (freq) {
        "weekly" -> if (n == 1) RepeatLabel.Weekly else RepeatLabel.EveryNWeeks(n)
        "daily" -> if (n == 1) RepeatLabel.EveryDay else RepeatLabel.EveryNDays(n)
        "yearly" -> if (n == 1) RepeatLabel.EveryYear else RepeatLabel.EveryNYears(n)
        else -> if (n == 1) RepeatLabel.EveryMonth else RepeatLabel.EveryNMonths(n)
    }
}

private val DAY_CODES = mapOf(
    "MO" to DayOfWeek.MONDAY, "TU" to DayOfWeek.TUESDAY, "WE" to DayOfWeek.WEDNESDAY,
    "TH" to DayOfWeek.THURSDAY, "FR" to DayOfWeek.FRIDAY, "SA" to DayOfWeek.SATURDAY, "SU" to DayOfWeek.SUNDAY,
)

/**
 * First occurrence strictly after [after], mirroring web `nextOccurrence`
 * (`src/lib/recurrence.ts`): daily/weekly steps from the base instant,
 * weekly byDay shifts to the weekday first, monthly/yearly clamp to the
 * anchor day counted from the series base. Null rule/unparseable → [start].
 */
fun nextOccurrenceInstant(start: Instant, recurrenceRule: String?, after: Instant, timezone: String): Instant {
    if (recurrenceRule.isNullOrBlank()) return start
    val obj = runCatching { ruleJson.parseToJsonElement(recurrenceRule).jsonObject }.getOrNull() ?: return start
    val freq = obj["freq"]?.jsonPrimitive?.content ?: return start
    val interval = (runCatching { obj["interval"]?.jsonPrimitive?.int }.getOrNull() ?: 1).coerceAtLeast(1)
    val zone = runCatching { ZoneId.of(timezone.ifBlank { "UTC" }) }.getOrDefault(ZoneId.of("UTC"))
    val base: ZonedDateTime = start.atZone(zone)
    fun afterNow(z: ZonedDateTime) = !z.toInstant().isAfter(after)

    // Daily/weekly candidates are recomputed from the base civil time each
    // step (like the monthly branch below): chaining plusDays/plusWeeks from
    // a DST-gap-shifted result would keep the shifted wall-clock forever,
    // while web civil arithmetic returns to the original time after the gap.
    return when (freq) {
        "daily" -> {
            var steps = 0L
            var r = base
            var guard = 0
            while (afterNow(r) && guard++ < 100_000) {
                steps += interval
                r = base.plusDays(steps)
            }
            r.toInstant()
        }
        "weekly" -> {
            val days = obj["byDay"]?.jsonPrimitive?.content
                ?.split(",")?.map { DAY_CODES[it.trim()] }?.filterNotNull() ?: emptyList()
            if (days.isEmpty()) {
                var steps = 0L
                var r = base
                var guard = 0
                while (afterNow(r) && guard++ < 100_000) {
                    steps += interval
                    r = base.plusWeeks(steps)
                }
                r.toInstant()
            } else {
                days.minOf { day ->
                    val diff = ((day.value - base.dayOfWeek.value) + 7) % 7
                    var steps = 0L
                    var r = base.plusDays(diff.toLong())
                    var guard = 0
                    while (afterNow(r) && guard++ < 100_000) {
                        steps += interval
                        r = base.plusDays(diff + 7 * steps)
                    }
                    r.toInstant()
                }
            }
        }
        "monthly", "yearly" -> {
            val anchorDay = (runCatching { obj["anchorDay"]?.jsonPrimitive?.int }.getOrNull()
                ?: base.dayOfMonth).coerceIn(1, 31)
            val unit = if (freq == "monthly") ChronoUnit.MONTHS else ChronoUnit.YEARS
            var steps = 0L
            var r = base
            var guard = 0
            while (afterNow(r) && guard++ < 100_000) {
                steps += interval
                val shifted = base.plus(steps, unit)
                val clampedDay = minOf(anchorDay, shifted.toLocalDate().lengthOfMonth())
                r = shifted.withDayOfMonth(clampedDay)
            }
            r.toInstant()
        }
        else -> start
    }
}

/**
 * What the featured card shows for an upcoming game as of [now]: the served
 * kickoff while it is still ahead (or the game is live), else the next
 * occurrence after [now]. Pure — the composable re-derives it on a boundary
 * wake so a retained screen advances past kickoff without a refresh.
 */
fun featuredDisplayInstant(
    start: Instant,
    recurrenceRule: String?,
    live: Boolean,
    now: Instant,
    timezone: String,
): Instant =
    if (live || !start.isBefore(now) || recurrenceRule.isNullOrBlank()) {
        start
    } else {
        nextOccurrenceInstant(start, recurrenceRule, now, timezone)
    }

/** The next instant at which the featured display can change, or null when it never does. */
fun featuredBoundary(
    start: Instant,
    recurrenceRule: String?,
    live: Boolean,
    now: Instant,
    timezone: String,
): Instant? {
    if (live) return null
    if (start.isAfter(now)) return start
    if (recurrenceRule.isNullOrBlank()) return null
    val next = nextOccurrenceInstant(start, recurrenceRule, now, timezone)
    // A rule we cannot advance (malformed JSON, unknown freq) returns the
    // start unchanged: that is in the past, and waking on it would spin the
    // card's clock loop forever. No future boundary, no wake.
    return next.takeIf { it.isAfter(now) }
}

/** Per-player share in whole cents, rounded to the nearest cent; 0 when there are no playing slots. */
fun perPlayerShare(total: Double, maxPlayers: Int): Double {
    if (maxPlayers <= 0) return 0.0
    return Math.round(total / maxPlayers * 100) / 100.0
}

/** What the RSVP row says. */
sealed interface RsvpView {
    /** Not signed in. */
    data object SignIn : RsvpView
    /** Signed in and not on the list: one question. [full] means "I'm in" puts them on the bench. */
    data class Choose(val full: Boolean) : RsvpView
    data class In(val team: String?) : RsvpView
    data class Bench(val position: Int) : RsvpView
    /** The viewer answered "can't make it" and is not on the list. */
    data object Out : RsvpView
}

/**
 * The viewer is matched through the linked account only: an unlinked row that merely shares their name is not them
 * (name match is removal-only, #1331).
 */
fun rsvpView(viewerId: String?, players: List<Player>, maxPlayers: Int, teamName: String?, rsvp: String? = null): RsvpView {
    if (viewerId.isNullOrEmpty()) return RsvpView.SignIn
    val index = players.indexOfFirst { it.userId == viewerId }
    if (index >= 0) return if (index >= maxPlayers) RsvpView.Bench(index - maxPlayers + 1) else RsvpView.In(teamName)
    if (rsvp == "no") return RsvpView.Out
    return RsvpView.Choose(full = players.size >= maxPlayers)
}

data class WaitingCounts(val invited: Int, val declined: Int) {
    val any: Boolean get() = invited + declined > 0
}

fun waitingCounts(invited: Int, declined: Int) = WaitingCounts(invited, declined)

/**
 * Whether to offer "Undo" after a removal: whenever the server's answer carries a token. The server hands a token only
 * to people the undo route will accept (the organizer, and a player taking back their own removal) and answers
 * `undo: null` to everyone else, so the client has no rule of its own to keep in step.
 */
fun offersUndo(undo: UndoData?): Boolean = undo != null

/**
 * Where a failed mutation is shown. The manage sheet renders [error] inline at the top, so the page's snackbar must
 * stand down while that sheet is open and take the error back if the sheet closes before it was dismissed.
 */
fun showErrorAsSnackbar(error: String?, manageSheetOpen: Boolean, hasEvent: Boolean): Boolean =
    error != null && !manageSheetOpen && hasEvent

/**
 * The sheet is rendered only while the roster is open, so the clock disposes it without its `onDismiss` running.
 * Clear the open request then: otherwise `manageOpen` stays true, the sheet is gone, and any error in state is
 * stranded — shown neither inline nor as a snackbar. One shared decision keeps the request and the view in step.
 */
fun shouldCloseManageSheet(manageOpen: Boolean, rosterOpen: Boolean): Boolean = manageOpen && !rosterOpen

/**
 * Whether the "Next game" label shows: the recap above it says "Last game", so the next one is named too. While the
 * recap's status is still on its way, an event that has a game to recap ([hasLastGame], from the event itself) already
 * says so, so the label does not pop in and move the page when the recap arrives.
 */
fun nextGameLabelShown(recapVisible: Boolean, hasLastGame: Boolean, recapSettled: Boolean): Boolean =
    recapVisible || (hasLastGame && !recapSettled)

/** The length of the window in which the server takes an undo (`UNDO_WINDOW_MS`). */
const val UNDO_WINDOW_MS: Long = 60_000L

enum class RemoveRule {
    /** The viewer's own slot: that is leaving. */
    Self,
    /** Take off at once. */
    Direct,
    /** An organizer removing someone with an account: ask first. */
    ConfirmAccount,
    /** A signed-in player removing a guest: ask first. */
    ConfirmGuest,
    /** Not theirs to remove. */
    None,
}

/**
 * Who may take whom off the list, and how. The server lets ANYONE take an anonymous row off, which would let a
 * passer-by empty the list, so the page narrows it: a signed-in player asks first; someone with an account is
 * protected from everyone but themselves and the organizer.
 */
fun removeRule(viewerId: String?, organizer: Boolean, playerUserId: String?, addedHere: Boolean = false, nameMatch: Boolean = false): RemoveRule {
    if (!viewerId.isNullOrEmpty() && (playerUserId == viewerId || (nameMatch && playerUserId == null))) return RemoveRule.Self
    if (organizer) return if (playerUserId != null) RemoveRule.ConfirmAccount else RemoveRule.Direct
    if (playerUserId != null) return RemoveRule.None
    if (viewerId.isNullOrEmpty()) return if (addedHere) RemoveRule.Direct else RemoveRule.None
    return RemoveRule.ConfirmGuest
}

/** The roster's active/bench rule: the first `maxPlayers` play, the rest wait in order. */
data class RosterSplit(val active: List<Player>, val bench: List<Player>, val spotsLeft: Int)

/**
 * The order after dropping the player at [from] on the place [to], in the whole list (active and bench together).
 * A place off the list, or the one the player already has, leaves the order alone.
 */
fun reorderedIds(ids: List<String>, from: Int, to: Int): List<String> {
    if (from !in ids.indices || to !in ids.indices || from == to) return ids
    return ids.toMutableList().apply { add(to, removeAt(from)) }
}

fun splitRoster(players: List<Player>, maxPlayers: Int): RosterSplit {
    val active = players.take(maxPlayers.coerceAtLeast(0))
    return RosterSplit(active, players.drop(active.size), (maxPlayers - active.size).coerceAtLeast(0))
}

/** The one status line under the time: what is about to happen, said once. */
sealed interface StatusLine {
    data object SignupsSoon : StatusLine
    data class StartsInM(val minutes: Int) : StatusLine
    data class StartsInH(val hours: Int) : StatusLine
    data class StartsInHM(val hours: Int, val minutes: Int) : StatusLine
}

/** "Sign-ups open in a moment" between weeks, the countdown inside the last day, nothing otherwise ("Live now" is a pill). */
fun statusLineOf(phase: NextGamePhase, nowMs: Long, startMs: Long): StatusLine? {
    if (phase == NextGamePhase.SignupsSoon) return StatusLine.SignupsSoon
    if (phase != NextGamePhase.Open) return null
    val left = countdownOf(startMs - nowMs) ?: return null
    return when {
        left.hours == 0 -> StatusLine.StartsInM(left.minutes)
        left.minutes == 0 -> StatusLine.StartsInH(left.hours)
        else -> StatusLine.StartsInHM(left.hours, left.minutes)
    }
}

/** The date tile and the big time, in the game's own time zone and the viewer's language. */
data class GameDateParts(val weekday: String, val day: String, val month: String, val time: String, val spoken: String)

fun gameDateParts(startMs: Long, timezone: String, locale: Locale): GameDateParts {
    val zone = runCatching { ZoneId.of(timezone.ifBlank { "UTC" }) }.getOrDefault(ZoneId.of("UTC"))
    val at = Instant.ofEpochMilli(startMs).atZone(zone)
    fun fmt(pattern: String) = DateTimeFormatter.ofPattern(pattern, locale).format(at)
    return GameDateParts(
        weekday = sentenceCase(fmt("EEE"), locale),
        day = fmt("d"),
        month = sentenceCase(fmt("MMM"), locale),
        time = DateTimeFormatter.ofLocalizedTime(java.time.format.FormatStyle.SHORT).withLocale(locale).format(at),
        spoken = DateTimeFormatter.ofPattern("EEEE d MMMM", locale).format(at),
    )
}
