package dev.convocados.ui.screen.seasons

import dev.convocados.data.api.CoPlayer
import dev.convocados.data.api.CrewDraftInput
import dev.convocados.data.api.CrewProposalCandidate
import dev.convocados.data.api.LeaderboardCrewScore
import dev.convocados.data.api.SeasonMember
import kotlin.math.roundToInt

/** Half-credit Season rules: v2 is the pilot, v3 scales the window to the Season (web `CURRENT_RULE_VERSION`). */
const val SEASON_RULE_V2 = "season-v2"
const val SEASON_RULE_V3 = "season-v3"

/** True when extra games count at half weight, so rounds show the credited count instead of a fraction. */
fun usesHalfCreditRule(ruleVersion: String?): Boolean =
    ruleVersion == SEASON_RULE_V2 || ruleVersion == SEASON_RULE_V3

/**
 * The share of a game that reached a Crew total: 1 full, 0.5 half, 0 not counted.
 * A legacy payload has no `credit`, so the old `counted` flag answers instead.
 */
fun crewRoundCredit(score: LeaderboardCrewScore): Double =
    score.credit ?: if (score.counted) 1.0 else 0.0

/** Rounds that reached the total: a fraction under v1, one number (full + half) under v2/v3. */
fun crewRoundsLabel(
    roundsCounted: Int,
    roundsRepresented: Int,
    gameScores: List<LeaderboardCrewScore>,
    ruleVersion: String?,
): String = if (usesHalfCreditRule(ruleVersion)) {
    gameScores.count { crewRoundCredit(it) > 0.0 }.toString()
} else {
    "$roundsCounted/$roundsRepresented"
}

/** One rounded average per drafted Crew and the spread between the extremes, or null with fewer than two rated Crews. */
data class CrewBalance(val strongest: Int, val weakest: Int, val spread: Int)

fun crewBalance(drafts: List<CrewDraftInput>, members: List<SeasonMember>): CrewBalance? {
    val ratingsById = members.associateBy({ it.membershipId }, { it.rating })
    val averages = drafts.mapNotNull { draft ->
        val ratings = draft.membershipIds.mapNotNull { ratingsById[it] }
        if (ratings.isEmpty()) null else (ratings.sum() / ratings.size).roundToInt()
    }
    if (averages.size < 2) return null
    val strongest = averages.maxOrNull() ?: return null
    val weakest = averages.minOrNull() ?: return null
    return CrewBalance(strongest, weakest, strongest - weakest)
}

/**
 * Adds the co-play hint to proposal candidates by user id, as the web panel does.
 * Guests (no user id), zero counts and a failed/empty co-players fetch add no hint.
 * No rating is carried over: candidates stay admin-free of raw Elo.
 */
fun mergeCoPlayCounts(
    candidates: List<CrewProposalCandidate>,
    coPlayers: List<CoPlayer>,
): List<CrewProposalCandidate> {
    val countsByUserId = coPlayers
        .filter { !it.userId.isNullOrBlank() }
        .associateBy({ it.userId!! }, { it.coPlayCount })
    return candidates.map { candidate ->
        val count = candidate.userId?.let { countsByUserId[it] } ?: 0
        if (count > 0) candidate.copy(coPlayCount = count) else candidate
    }
}
