package dev.convocados.wear.ui.screen.recap

import dev.convocados.wear.data.api.SeasonRankMovement
import dev.convocados.wear.data.api.SetScore
import kotlin.math.roundToInt

/**
 * Tier names, index-aligned with the web `TIER_NAMES` and the phone's
 * `RankTierNames`. Like both, they are not localized.
 */
internal val RESULT_TIER_NAMES = listOf("Bronze", "Silver", "Gold", "Platinum", "Diamond", "Master")

/** The score line alone: `Team A 3–2 Team B`, with an en-dash for a score that does not exist yet. */
internal fun resultScoreLine(
    teamOneName: String,
    scoreOne: Int?,
    teamTwoName: String,
    scoreTwo: Int?,
): String = "$teamOneName ${scoreOne ?: "\u2013"}\u2013${scoreTwo ?: "\u2013"} $teamTwoName"

/**
 * The text the recap's share action sends to the group chat: the score line
 * first, then the season payout line — but only once the score exists, so a
 * scoreless game never claims points it has not paid yet — then the event
 * link. Mirrors the phone's `buildResultShareText` in EventStory.kt (and the
 * web builder in shareEvent.ts) so a result reads the same from every device.
 */
internal fun buildResultShareText(
    teamOneName: String,
    scoreOne: Int?,
    teamTwoName: String,
    scoreTwo: Int?,
    seasonLine: String?,
    url: String,
): String = listOfNotNull(
    resultScoreLine(teamOneName, scoreOne, teamTwoName, scoreTwo),
    seasonLine?.takeIf { scoreOne != null && scoreTwo != null },
    url.takeIf { it.isNotBlank() },
).joinToString("\n")

/**
 * The season payout line (`Spring: +3 RP · Gold · #2`) for a counted game, or
 * null when the game did not count for the viewer. Mirrors the web builder:
 * the signed delta, then the tier, then the shared place — each part only
 * when it carries information.
 */
internal fun seasonShareLine(movement: SeasonRankMovement?): String? {
    val counted = movement?.takeIf { it.counted } ?: return null
    if (counted.seasonName.isBlank()) return null
    val delta = counted.delta.roundToInt()
    val parts = buildList {
        add(if (delta > 0) "+$delta RP" else "$delta RP")
        RESULT_TIER_NAMES.getOrNull(counted.tierAfter)?.let { add(it) }
        if (counted.place > 0) add("#${counted.place}")
    }
    if (parts.isEmpty()) return null
    return "${counted.seasonName}: ${parts.joinToString(" \u00b7 ")}"
}

/** The sets line for a tennis/padel recap (`6-4 · 3-6 (5-7)`), tiebreaks in parentheses. */
internal fun setsLineOf(sets: List<SetScore>): String? = sets.takeIf { it.isNotEmpty() }?.joinToString(" \u00b7 ") { set ->
    if (set.tiebreakTeamOne != null && set.tiebreakTeamTwo != null) {
        "${set.teamOne}-${set.teamTwo} (${set.tiebreakTeamOne}-${set.tiebreakTeamTwo})"
    } else {
        "${set.teamOne}-${set.teamTwo}"
    }
}
