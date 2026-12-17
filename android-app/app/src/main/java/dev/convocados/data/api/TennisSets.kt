package dev.convocados.data.api

import kotlin.math.abs

/**
 * The set-completion rule the watch's TennisScoring uses, shared by the phone's
 * live editor so both surfaces agree on when a set (and the match) is won.
 */
internal fun isCompletedSet(set: SetScore): Boolean {
    if (set.tiebreakTeamOne != null && set.tiebreakTeamTwo != null) {
        return maxOf(set.tiebreakTeamOne, set.tiebreakTeamTwo) >= 7 &&
            abs(set.tiebreakTeamOne - set.tiebreakTeamTwo) >= 2
    }
    val high = maxOf(set.teamOne, set.teamTwo)
    return high >= 6 && (abs(set.teamOne - set.teamTwo) >= 2 || high >= 7)
}

internal fun hasCompletedMatch(sets: List<SetScore>): Boolean =
    sets.isNotEmpty() && sets.all(::isCompletedSet)

internal fun matchScoreFromSets(sets: List<SetScore>): Pair<Int, Int> = sets.fold(0 to 0) { score, set ->
    if (!isCompletedSet(set)) return@fold score
    val hasTiebreak = set.tiebreakTeamOne != null && set.tiebreakTeamTwo != null
    val teamOneWon = if (hasTiebreak) set.tiebreakTeamOne!! > set.tiebreakTeamTwo!! else set.teamOne > set.teamTwo
    val teamTwoWon = if (hasTiebreak) set.tiebreakTeamTwo!! > set.tiebreakTeamOne!! else set.teamTwo > set.teamOne
    when {
        teamOneWon -> (score.first + 1) to score.second
        teamTwoWon -> score.first to (score.second + 1)
        else -> score
    }
}

internal enum class SetStep { ONE, TWO, TIEBREAK_ONE, TIEBREAK_TWO }

/** A tap never takes a set or tiebreak below zero, matching the web band. */
internal fun stepSetScore(sets: List<SetScore>, index: Int, step: SetStep, delta: Int): List<SetScore> {
    if (index !in sets.indices) return sets
    return sets.mapIndexed { i, set ->
        if (i != index) set else when (step) {
            SetStep.ONE -> set.copy(teamOne = (set.teamOne + delta).coerceAtLeast(0))
            SetStep.TWO -> set.copy(teamTwo = (set.teamTwo + delta).coerceAtLeast(0))
            SetStep.TIEBREAK_ONE -> set.copy(tiebreakTeamOne = ((set.tiebreakTeamOne ?: 0) + delta).coerceAtLeast(0))
            SetStep.TIEBREAK_TWO -> set.copy(tiebreakTeamTwo = ((set.tiebreakTeamTwo ?: 0) + delta).coerceAtLeast(0))
        }
    }
}

internal fun toggleTiebreak(sets: List<SetScore>, index: Int): List<SetScore> {
    if (index !in sets.indices) return sets
    return sets.mapIndexed { i, set ->
        if (i != index) set else if (set.tiebreakTeamOne == null || set.tiebreakTeamTwo == null)
            set.copy(tiebreakTeamOne = 0, tiebreakTeamTwo = 0)
        else set.copy(tiebreakTeamOne = null, tiebreakTeamTwo = null)
    }
}
