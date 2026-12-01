package dev.convocados.wear.ui.screen.score

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The 12 o'clock hint pill sits below the edge-progress ring's band. Both score
 * screens read [SCORE_HINT_TOP_INSET], so they cannot drift apart, and a thicker
 * ring moves the pill with it. The `20dp` assertion pins the value the screens
 * shipped with, so deriving the inset did not quietly move the pill; the golden
 * screenshots remain the check that it actually clears the ring on screen.
 */
class ScoreOverlaySafeBandTest {

    @Test
    fun hintInsetKeepsTheShippedTwentyDp() {
        assertEquals(
            "the derived inset must keep the hint pill at the 20dp both screens shipped",
            20f,
            SCORE_HINT_TOP_INSET.value,
            0.01f,
        )
    }

    @Test
    fun hintInsetClearsTheRingBand() {
        val band = EDGE_PROGRESS_RING_INNER + EDGE_PROGRESS_NEXT_TICK
        assertTrue(
            "the hint top inset ${SCORE_HINT_TOP_INSET.value}dp must clear the " +
                "${band.value}dp ring band",
            SCORE_HINT_TOP_INSET > band,
        )
    }
}
