package dev.convocados.ui.screen.seasons

import dev.convocados.data.api.CrewDraftInput
import dev.convocados.data.api.LeaderboardCrew
import dev.convocados.data.api.LeaderboardCrewScore
import kotlin.math.round

/** How one game of a Crew reaches its Season total. Display only — scoring stays on the server. */
internal enum class CrewRoundCredit { FULL, HALF, NOT_COUNTED }

internal fun isSeasonV2(ruleVersion: String?): Boolean = ruleVersion == "season-v2"

/**
 * A round is Full at credit 1, Half between 0 and 1, and Not counted at 0.
 * A server that predates `credit` falls back to the legacy `counted` flag.
 */
internal fun crewRoundCredit(score: LeaderboardCrewScore): CrewRoundCredit {
    val credit = score.credit
        ?: return if (score.counted) CrewRoundCredit.FULL else CrewRoundCredit.NOT_COUNTED
    return when {
        credit >= 1.0 -> CrewRoundCredit.FULL
        credit > 0.0 -> CrewRoundCredit.HALF
        else -> CrewRoundCredit.NOT_COUNTED
    }
}

/** v2 counts every credited round; v1 keeps the counted/represented fraction. */
internal fun crewRoundsLabel(crew: LeaderboardCrew, ruleVersion: String?): String =
    if (isSeasonV2(ruleVersion)) {
        crew.gameScores.count { crewRoundCredit(it) != CrewRoundCredit.NOT_COUNTED }.toString()
    } else {
        "${crew.roundsCounted}/${crew.roundsRepresented}"
    }

/** Rounded average rating of one draft Crew, or null when no member carries a rating. */
internal fun crewAverageRating(ratings: List<Double>): Int? =
    if (ratings.isEmpty()) null else round(ratings.sum() / ratings.size).toInt()

/** One dead-simple readout: spread between the strongest and weakest rated Crews. */
internal data class CrewRatingSpread(val strongest: Int, val weakest: Int, val spread: Int)

internal fun crewRatingSpread(averages: List<Int?>): CrewRatingSpread? {
    val rated = averages.filterNotNull()
    if (rated.size < 2) return null
    val strongest = rated.maxOrNull()!!
    val weakest = rated.minOrNull()!!
    return CrewRatingSpread(strongest, weakest, strongest - weakest)
}

/** Identity of a draft: the "N kept" hint is only shown while the drafts still match it. */
internal fun crewDraftsSignature(crews: List<CrewDraftInput>): String =
    crews.map { it.membershipIds.sorted().joinToString(",") }.sorted().joinToString("|")

/** A co-play hint appears only for a real count; guests and zero counts render nothing. */
internal fun coPlayHint(count: Int?): Int? = count?.takeIf { it > 0 }
