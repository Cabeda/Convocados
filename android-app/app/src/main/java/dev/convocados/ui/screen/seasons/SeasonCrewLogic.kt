package dev.convocados.ui.screen.seasons

import dev.convocados.data.api.CoPlayer
import dev.convocados.data.api.CrewProposalCandidate
import dev.convocados.data.api.LeaderboardCrew
import dev.convocados.data.api.LeaderboardCrewScore
import dev.convocados.data.api.RecommendedCrew

/**
 * The pure answers behind the season-v2 Crew display (#2259), mirroring web:
 * `crewBalance.ts` (average + spread), `leaderboard.ts` (`finalizeCrew` credit)
 * and `CrewProposalPanel` (co-play merge, rating only when the server sent it).
 */

/** Rounded average Rating, or null when there is no rated member. */
internal fun crewAverageRating(ratings: List<Double>): Int? {
    if (ratings.isEmpty()) return null
    return Math.round(ratings.sum() / ratings.size).toInt()
}

internal data class CrewRatingSpread(
    val strongest: Int,
    val weakest: Int,
    val spread: Int,
)

/** Strongest/weakest Crew averages and their difference; null with fewer than two rated Crews. */
internal fun crewRatingSpread(averages: List<Int?>): CrewRatingSpread? {
    val rated = averages.filterNotNull()
    if (rated.size < 2) return null
    val strongest = rated.max()
    val weakest = rated.min()
    return CrewRatingSpread(strongest, weakest, strongest - weakest)
}

/** The balance readout for a recommended set of Crews, from their member Ratings. */
internal fun recommendedCrewsSpread(crews: List<RecommendedCrew>): CrewRatingSpread? =
    crewRatingSpread(crews.map { crew -> crewAverageRating(crew.members.map { it.rating }) })

/** Members kept together from the previous Season across a recommended set of Crews. */
internal fun recommendedCrewsKept(crews: List<RecommendedCrew>): Int =
    crews.sumOf { it.keptFromPreviousSeason }

/**
 * Enrich candidates with the viewer's co-play count per user, as web merges
 * `/api/me/co-players` into the proposal candidates. A candidate without a
 * user id (a guest membership) can never match and keeps its own count.
 */
internal fun withCoPlayCounts(
    candidates: List<CrewProposalCandidate>,
    coPlayers: List<CoPlayer>,
): List<CrewProposalCandidate> {
    if (coPlayers.isEmpty()) return candidates
    val byUserId = coPlayers.mapNotNull { player -> player.userId?.let { it to player.coPlayCount } }.toMap()
    if (byUserId.isEmpty()) return candidates
    return candidates.map { candidate ->
        val count = candidate.userId?.let { byUserId[it] }
        if (count == null) candidate else candidate.copy(coPlayCount = count)
    }
}

/**
 * The selected proposal Crew's rounded average Rating, over members whose
 * rating the server sent. Null when no selected member carries one — the
 * (non-admin) case web also shows nothing for.
 */
internal fun selectedCrewAverageRating(
    candidates: List<CrewProposalCandidate>,
    selectedMembershipIds: Collection<String>,
): Int? {
    val selected = selectedMembershipIds.toSet()
    return crewAverageRating(
        candidates.filter { it.membershipId in selected }.mapNotNull { it.rating },
    )
}

/** How much of a Game reaches its Crew's Season total. */
internal enum class CrewCredit { FULL, HALF, NOT_COUNTED }

internal fun crewCreditOf(score: LeaderboardCrewScore): CrewCredit = when {
    score.effectiveCredit >= 1.0 -> CrewCredit.FULL
    score.effectiveCredit > 0.0 -> CrewCredit.HALF
    else -> CrewCredit.NOT_COUNTED
}

internal fun isSeasonV2(ruleVersion: String?): Boolean = ruleVersion == "season-v2"

/**
 * Rounds that reached the total: the count of credited Games under season-v2
 * (full and half both count), a counted/represented fraction under season-v1.
 */
internal fun crewRoundsLabel(crew: LeaderboardCrew, ruleVersion: String?): String =
    if (isSeasonV2(ruleVersion)) {
        crew.gameScores.count { it.effectiveCredit > 0.0 }.toString()
    } else {
        "${crew.roundsCounted}/${crew.roundsRepresented}"
    }
