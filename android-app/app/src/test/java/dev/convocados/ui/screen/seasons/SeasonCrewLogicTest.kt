package dev.convocados.ui.screen.seasons

import dev.convocados.data.api.CoPlayer
import dev.convocados.data.api.CrewProposalCandidate
import dev.convocados.data.api.LeaderboardCrew
import dev.convocados.data.api.LeaderboardCrewScore
import dev.convocados.data.api.RecommendedCrew
import dev.convocados.data.api.RecommendedCrewMember
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure season-v2 Crew answers (#2259): credit, rounds, balance spread, co-play merge, rating gate. */
class SeasonCrewLogicTest {

    private fun score(credit: Double?, counted: Boolean = false) =
        LeaderboardCrewScore(gameId = "g", score = 3.0, counted = counted, credit = credit)

    @Test
    fun `credit classifies full, half and not counted rounds`() {
        assertEquals(CrewCredit.FULL, crewCreditOf(score(credit = 1.0)))
        assertEquals(CrewCredit.HALF, crewCreditOf(score(credit = 0.5)))
        assertEquals(CrewCredit.NOT_COUNTED, crewCreditOf(score(credit = 0.0)))
    }

    @Test
    fun `a payload without credit falls back to the counted flag`() {
        assertEquals(CrewCredit.FULL, crewCreditOf(score(credit = null, counted = true)))
        assertEquals(CrewCredit.NOT_COUNTED, crewCreditOf(score(credit = null, counted = false)))
    }

    @Test
    fun `rounds label counts credited rounds under season-v2`() {
        val crew = LeaderboardCrew(
            crewId = "c1",
            roundsCounted = 6,
            roundsRepresented = 10,
            gameScores = listOf(
                score(1.0), score(1.0), score(1.0), score(1.0), score(1.0), score(1.0),
                score(0.5), score(0.5), score(0.0), score(0.0),
            ),
        )
        assertEquals("8", crewRoundsLabel(crew, "season-v2"))
        assertEquals("6/10", crewRoundsLabel(crew, "season-v1"))
        assertEquals("6/10", crewRoundsLabel(crew, null))
        assertTrue(isSeasonV2("season-v2"))
        assertEquals(false, isSeasonV2("season-v1"))
    }

    @Test
    fun `crew average rounds like web and is null without rated members`() {
        assertEquals(1100, crewAverageRating(listOf(1000.0, 1200.0)))
        assertEquals(1101, crewAverageRating(listOf(1100.0, 1101.0)))
        assertNull(crewAverageRating(emptyList()))
    }

    @Test
    fun `spread needs at least two rated crews and ignores unrated ones`() {
        assertEquals(CrewRatingSpread(1200, 1000, 200), crewRatingSpread(listOf(1200, null, 1000)))
        assertNull(crewRatingSpread(listOf(1200, null)))
        assertNull(crewRatingSpread(emptyList()))
    }

    @Test
    fun `recommended crews yield the spread line and the kept total`() {
        val crews = listOf(
            RecommendedCrew(
                name = "Red",
                membershipIds = listOf("m1", "m2"),
                keptFromPreviousSeason = 2,
                members = listOf(
                    RecommendedCrewMember(membershipId = "m1", rating = 1200),
                    RecommendedCrewMember(membershipId = "m2", rating = 1200),
                ),
            ),
            RecommendedCrew(
                name = "Blue",
                membershipIds = listOf("m3"),
                keptFromPreviousSeason = 1,
                members = listOf(RecommendedCrewMember(membershipId = "m3", rating = 1000)),
            ),
            RecommendedCrew(name = "Unrated", membershipIds = listOf("m4"), keptFromPreviousSeason = 0),
        )
        assertEquals(CrewRatingSpread(1200, 1000, 200), recommendedCrewsSpread(crews))
        assertEquals(3, recommendedCrewsKept(crews))
        assertNull(recommendedCrewsSpread(crews.take(1)))
    }

    @Test
    fun `co-play counts merge by user id only`() {
        val candidates = listOf(
            CrewProposalCandidate(membershipId = "m1", userId = "u1", name = "Alice"),
            CrewProposalCandidate(membershipId = "m2", userId = "u2", name = "Bob"),
            CrewProposalCandidate(membershipId = "m3", name = "Guest"),
        )
        val merged = withCoPlayCounts(
            candidates,
            listOf(CoPlayer(name = "Alice", userId = "u1", coPlayCount = 4)),
        )
        assertEquals(listOf(4, 0, 0), merged.map { it.coPlayCount })
        assertEquals(candidates, withCoPlayCounts(candidates, emptyList()))
    }

    @Test
    fun `selected average exists only when the server sent ratings`() {
        val candidates = listOf(
            CrewProposalCandidate(membershipId = "m1", name = "Alice", rating = 1200),
            CrewProposalCandidate(membershipId = "m2", name = "Bob", rating = 1000),
            CrewProposalCandidate(membershipId = "m3", name = "Carol"),
        )
        assertEquals(1100, selectedCrewAverageRating(candidates, listOf("m1", "m2")))
        assertEquals(1200, selectedCrewAverageRating(candidates, listOf("m1", "m3")))
        // No ratings in the payload (a player viewer): no average, nothing to show.
        val withoutRatings = candidates.map { it.copy(rating = null) }
        assertNull(selectedCrewAverageRating(withoutRatings, listOf("m1", "m2")))
        assertNull(selectedCrewAverageRating(candidates, emptyList()))
    }
}
