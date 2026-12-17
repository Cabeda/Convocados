package dev.convocados.wear.ui.screen.recap

import dev.convocados.wear.data.api.SeasonRankMovement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The watch must send the same text as the phone and web recaps (GH #2320). */
class ResultShareTextTest {

    private fun movement(
        counted: Boolean = true,
        seasonName: String = "Spring",
        delta: Double = 3.0,
        tierAfter: Int = 2,
        place: Int = 2,
    ) = SeasonRankMovement(
        seasonName = seasonName,
        counted = counted,
        delta = delta,
        tierAfter = tierAfter,
        place = place,
    )

    @Test
    fun `score line is team, score, team with the same en dash as the phone`() {
        assertEquals("Northside 5\u20133 Riverside", ResultShareText.scoreLine("Northside", 5, "Riverside", 3))
    }

    @Test
    fun `a missing score shows the en dash placeholder on both sides`() {
        assertEquals("Northside \u2013\u2013 Riverside", ResultShareText.scoreLine("Northside", null, "Riverside", null))
    }

    @Test
    fun `season line mirrors the phone payout text`() {
        assertEquals("Spring: +3 RP \u00b7 Gold \u00b7 #2", ResultShareText.seasonLine(movement()))
    }

    @Test
    fun `a game that paid no points has no plus sign`() {
        assertEquals("Spring: 0 RP \u00b7 Gold \u00b7 #2", ResultShareText.seasonLine(movement(delta = 0.0)))
    }

    @Test
    fun `a game that did not count, or has no season name, adds no payout line`() {
        assertNull(ResultShareText.seasonLine(movement(counted = false)))
        assertNull(ResultShareText.seasonLine(movement(seasonName = "")))
        assertNull(ResultShareText.seasonLine(null))
    }

    @Test
    fun `built text is score, season line, then the event link`() {
        assertEquals(
            "Northside 5\u20133 Riverside\nSpring: +3 RP \u00b7 Gold \u00b7 #2\nhttps://x.dev/events/e1",
            ResultShareText.build("Northside", 5, "Riverside", 3, "Spring: +3 RP \u00b7 Gold \u00b7 #2", "https://x.dev/events/e1"),
        )
    }

    @Test
    fun `a scoreless game never claims season points it has not paid`() {
        assertEquals(
            "Northside \u2013\u2013 Riverside\nhttps://x.dev/events/e1",
            ResultShareText.build("Northside", null, "Riverside", null, "Spring: +3 RP \u00b7 Gold \u00b7 #2", "https://x.dev/events/e1"),
        )
    }
}
