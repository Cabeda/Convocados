package dev.convocados.wear.ui.screen.recap

import dev.convocados.wear.data.api.SeasonRankMovement
import dev.convocados.wear.data.api.SetScore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The watch's result share text must read exactly like the phone's
 * (`EventStoryTest`) and the web's (`shareText.test.ts`): the same seam,
 * answered once per platform, with nothing to drift between them.
 */
class ResultShareTextTest {

    @Test
    fun `share text carries the score, the season line and the url`() {
        assertEquals(
            "Shadow Foxes 5\u20133 Blue Lions\nSpring: +3 RP \u00b7 Gold \u00b7 #2\nhttps://x.dev/events/e1",
            buildResultShareText("Shadow Foxes", 5, "Blue Lions", 3, "Spring: +3 RP \u00b7 Gold \u00b7 #2", "https://x.dev/events/e1"),
        )
    }

    @Test
    fun `share text drops the season line until the score exists`() {
        assertEquals(
            "Shadow Foxes \u2013\u2013\u2013 Blue Lions\nhttps://x.dev/events/e1",
            buildResultShareText("Shadow Foxes", null, "Blue Lions", null, "Spring: +3 RP", "https://x.dev/events/e1"),
        )
    }

    @Test
    fun `share text is just the score at nil-nil with no season`() {
        assertEquals(
            "A 0\u20130 B",
            buildResultShareText("A", 0, "B", 0, null, ""),
        )
    }

    @Test
    fun `counted movement builds the signed season line`() {
        assertEquals(
            "Spring: +3 RP \u00b7 Gold \u00b7 #2",
            seasonShareLine(
                SeasonRankMovement(seasonName = "Spring", counted = true, delta = 3.0, tierAfter = 2, place = 2),
            ),
        )
    }

    @Test
    fun `a scoreless payout is written without a plus`() {
        assertEquals(
            "Spring: 0 RP \u00b7 Bronze \u00b7 #5",
            seasonShareLine(
                SeasonRankMovement(seasonName = "Spring", counted = true, delta = 0.0, tierAfter = 0, place = 5),
            ),
        )
    }

    @Test
    fun `an uncounted or absent movement has no season line`() {
        assertNull(seasonShareLine(null))
        assertNull(
            seasonShareLine(
                SeasonRankMovement(seasonName = "Spring", counted = false, delta = 3.0, tierAfter = 2, place = 2),
            ),
        )
    }

    @Test
    fun `parts that carry no information are omitted, not dotted`() {
        // No place yet and a tier the list does not know: delta alone, no "· ·".
        assertEquals(
            "Spring: +1 RP",
            seasonShareLine(
                SeasonRankMovement(seasonName = "Spring", counted = true, delta = 1.0, tierAfter = 99, place = 0),
            ),
        )
        assertNull(
            seasonShareLine(
                SeasonRankMovement(seasonName = "", counted = true, delta = 1.0, tierAfter = 0, place = 1),
            ),
        )
    }

    @Test
    fun `sets line carries tiebreaks in parentheses`() {
        assertEquals(
            "6-4 \u00b7 3-6 (5-7)",
            setsLineOf(listOf(SetScore(6, 4), SetScore(3, 6, tiebreakTeamOne = 5, tiebreakTeamTwo = 7))),
        )
        assertNull(setsLineOf(emptyList()))
    }

    @Test
    fun `score line uses an en-dash for a missing half`() {
        assertEquals("A \u2013\u2013\u2013 B", resultScoreLine("A", null, "B", null))
        assertEquals("A 2\u2013\u2013 B", resultScoreLine("A", 2, "B", null))
    }
}
