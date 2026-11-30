package dev.convocados.ui.screen.event.story

import java.time.Instant
import java.time.ZoneId
import java.time.format.TextStyle
import java.util.Locale

/**
 * "Play again?": what a one-off game offers once it has ended, instead of a next game. A port of `playAgainView` in
 * `src/lib/teamsView.ts` and of the rule `NextGame.tsx` applies (`phase === "none"`). Pure: tested in
 * `PlayAgainLogicTest`.
 */
sealed interface PlayAgainView {
    /** The people who run the game choose: make it weekly, or plan another. */
    data object Manage : PlayAgainView

    /** Everyone else is told who to ask. [owner] is null when nobody owns the game. */
    data class Ask(val owner: String?) : PlayAgainView
}

fun playAgainView(canManage: Boolean, ownerName: String?): PlayAgainView =
    if (canManage) PlayAgainView.Manage else PlayAgainView.Ask(ownerName)

/** The block stands where the next game would be, and only when there is none: a one-off that has ended. */
fun playAgainShown(phase: NextGamePhase): Boolean = phase == NextGamePhase.None

/** "Thursday": the day the game is on, on the calendar of the place it is played, for "Now every Thursday". */
fun weekdayOf(startMs: Long, timezone: String, locale: Locale): String {
    val zone = runCatching { ZoneId.of(timezone) }.getOrDefault(ZoneId.of("UTC"))
    return Instant.ofEpochMilli(startMs).atZone(zone).dayOfWeek.getDisplayName(TextStyle.FULL, locale)
}
