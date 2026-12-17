package dev.convocados.ui.screen.seasons

import dev.convocados.data.api.CrewDraftInput
import dev.convocados.data.api.LeaderboardCrew
import dev.convocados.data.api.LeaderboardCrewScore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Pure display rules shared by the Crew table, setup balance and proposal hint. */
class CrewDisplayLogicTest {
    @Test
    fun `credit maps to Full, Half and Not counted`() {
        assertEquals(CrewRoundCredit.FULL, crewRoundCredit(LeaderboardCrewScore("a", credit = 1.0)))
        assertEquals(CrewRoundCredit.HALF, crewRoundCredit(LeaderboardCrewScore("b", credit = 0.5)))
        assertEquals(CrewRoundCredit.NOT_COUNTED, crewRoundCredit(LeaderboardCrewScore("c", credit = 0.0)))
    }

    @Test
    fun `a legacy payload without credit falls back to the counted flag`() {
        assertEquals(CrewRoundCredit.FULL, crewRoundCredit(LeaderboardCrewScore("a", counted = true, credit = null)))
        assertEquals(CrewRoundCredit.NOT_COUNTED, crewRoundCredit(LeaderboardCrewScore("b", counted = false, credit = null)))
    }

    @Test
    fun `v2 rounds count every credited round while v1 keeps the fraction`() {
        val crew = LeaderboardCrew(
            roundsCounted = 6,
            roundsRepresented = 9,
            gameScores = listOf(
                LeaderboardCrewScore("g1", credit = 1.0),
                LeaderboardCrewScore("g7", credit = 0.5),
                LeaderboardCrewScore("g8", credit = 0.5),
                LeaderboardCrewScore("g9", credit = 0.0),
            ),
        )
        assertEquals("3", crewRoundsLabel(crew, "season-v2"))
        assertEquals("6/9", crewRoundsLabel(crew, "season-v1"))
        assertEquals("6/9", crewRoundsLabel(crew, null))
    }

    @Test
    fun `balance needs two rated Crews and ignores unrated ones`() {
        assertNull(crewRatingSpread(emptyList()))
        assertNull(crewRatingSpread(listOf(1200)))
        assertNull(crewRatingSpread(listOf(1200, null)))
        val spread = crewRatingSpread(listOf(1200, null, 1000))
        assertEquals(CrewRatingSpread(1200, 1000, 200), spread)
    }

    @Test
    fun `a Crew average rounds to the nearest rating and is null without members`() {
        assertNull(crewAverageRating(emptyList()))
        assertEquals(1201, crewAverageRating(listOf(1200.0, 1201.0, 1201.0)))
        assertEquals(1000, crewAverageRating(listOf(1000.0)))
    }

    @Test
    fun `draft signature ignores crew and membership order`() {
        val a = listOf(
            CrewDraftInput(name = "Red", membershipIds = listOf("m1", "m2")),
            CrewDraftInput(name = "Blue", membershipIds = listOf("m3", "m4")),
        )
        val b = listOf(
            CrewDraftInput(name = "Blue", membershipIds = listOf("m4", "m3")),
            CrewDraftInput(name = "Red", membershipIds = listOf("m2", "m1")),
        )
        assertEquals(crewDraftsSignature(a), crewDraftsSignature(b))
    }

    @Test
    fun `a co-play hint needs a positive count`() {
        assertNull(coPlayHint(null))
        assertNull(coPlayHint(0))
        assertEquals(3, coPlayHint(3))
    }
}
