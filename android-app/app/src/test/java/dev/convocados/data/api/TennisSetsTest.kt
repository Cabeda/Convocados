package dev.convocados.data.api

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The phone's live set editor must decide a won set exactly as the watch does. */
class TennisSetsTest {
    @Test
    fun `a set needs six with a two-game lead, or seven, and a tiebreak needs seven with two`() {
        assertTrue(isCompletedSet(SetScore(6, 4)))
        assertTrue(isCompletedSet(SetScore(7, 5)))
        assertFalse(isCompletedSet(SetScore(6, 5)))
        assertFalse(isCompletedSet(SetScore(5, 2)))
        assertTrue(isCompletedSet(SetScore(6, 6, tiebreakTeamOne = 7, tiebreakTeamTwo = 5)))
        assertFalse(isCompletedSet(SetScore(6, 6, tiebreakTeamOne = 6, tiebreakTeamTwo = 5)))
        assertFalse(isCompletedSet(SetScore(6, 6, tiebreakTeamOne = 7, tiebreakTeamTwo = 6)))
    }

    @Test
    fun `only completed sets count towards the match score`() {
        val sets = listOf(SetScore(6, 4), SetScore(3, 2), SetScore(6, 6, 7, 6))
        assertFalse(hasCompletedMatch(sets))
        assertEquals(1 to 0, matchScoreFromSets(sets))
        val complete = listOf(SetScore(6, 4), SetScore(6, 6, tiebreakTeamOne = 5, tiebreakTeamTwo = 7))
        assertTrue(hasCompletedMatch(complete))
        assertEquals(1 to 1, matchScoreFromSets(complete))
    }

    @Test
    fun `a tap clamps at zero and the tiebreak toggles both sides together`() {
        val one = listOf(SetScore(0, 2))
        assertEquals(0, stepSetScore(one, 0, SetStep.ONE, -1).single().teamOne)
        assertEquals(3, stepSetScore(one, 0, SetStep.TWO, 1).single().teamTwo)
        val withTiebreak = toggleTiebreak(one, 0)
        assertEquals(0, withTiebreak.single().tiebreakTeamOne)
        assertEquals(0, withTiebreak.single().tiebreakTeamTwo)
        assertEquals(2, stepSetScore(withTiebreak, 0, SetStep.TIEBREAK_TWO, 2).single().tiebreakTeamTwo)
        val cleared = toggleTiebreak(withTiebreak, 0)
        assertEquals(null, cleared.single().tiebreakTeamOne)
        assertEquals(null, cleared.single().tiebreakTeamTwo)
    }
}
