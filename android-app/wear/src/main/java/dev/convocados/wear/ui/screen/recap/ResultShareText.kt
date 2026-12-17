package dev.convocados.wear.ui.screen.recap

import dev.convocados.wear.data.api.SeasonRankMovement
import kotlin.math.roundToInt

/** The dash the phone and web recaps use for a missing score. */
internal const val RESULT_SHARE_DASH = "\u2013"

/** Mirrors the phone's `RankTierNames` so the season line cannot drift between devices. */
internal val RESULT_SHARE_TIER_NAMES = listOf("Bronze", "Silver", "Gold", "Platinum", "Diamond", "Master")

/**
 * The result text sent to the group chat. Mirrors the phone's
 * `buildResultShareText` (EventStory.kt) and the web's `buildResultShareText`
 * (shareEvent.ts): score first, the season payout line only once the score
 * exists, then the event link.
 */
internal object ResultShareText {
    fun scoreLine(
        teamOneName: String,
        scoreOne: Int?,
        teamTwoName: String,
        scoreTwo: Int?,
    ): String =
        "$teamOneName ${scoreOne ?: RESULT_SHARE_DASH}$RESULT_SHARE_DASH${scoreTwo ?: RESULT_SHARE_DASH} $teamTwoName"

    /**
     * The payout line, or null when this game did not count for the viewer (or
     * the server sent no season name). Format matches `share_result_season`
     * / `share_result_season_flat` on the phone.
     */
    fun seasonLine(movement: SeasonRankMovement?): String? {
        val rank = movement?.takeIf { it.counted } ?: return null
        if (rank.seasonName.isBlank()) return null
        val delta = rank.delta.roundToInt()
        val earned = if (delta > 0) "+$delta" else "$delta"
        val parts = mutableListOf("$earned RP")
        RESULT_SHARE_TIER_NAMES.getOrNull(rank.tierAfter)?.let { parts += it }
        if (rank.place > 0) parts += "#${rank.place}"
        return "${rank.seasonName}: ${parts.joinToString(" \u00b7 ")}"
    }

    fun build(
        teamOneName: String,
        scoreOne: Int?,
        teamTwoName: String,
        scoreTwo: Int?,
        seasonLine: String?,
        url: String,
    ): String = listOfNotNull(
        scoreLine(teamOneName, scoreOne, teamTwoName, scoreTwo),
        // A scoreless game must never claim points it has not paid yet.
        seasonLine.takeIf { scoreOne != null && scoreTwo != null },
        url,
    ).joinToString("\n")
}
