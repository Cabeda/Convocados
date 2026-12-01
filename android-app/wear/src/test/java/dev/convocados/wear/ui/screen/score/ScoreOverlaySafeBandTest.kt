package dev.convocados.wear.ui.screen.score

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The 12 o'clock hint pill has to sit *below* the edge-progress ring's band,
 * not at a number typed into each screen. The band is the ring's stroke plus
 * the inward reach of the emphasised next-alarm tick; the pill clears it by
 * [EDGE_PROGRESS_HINT_GAP]. Both score screens read [SCORE_HINT_TOP_INSET], so
 * they cannot drift apart, and a thicker ring moves the pill with it.
 */
class ScoreOverlaySafeBandTest {

    @Test
    fun hintInsetClearsTheWholeRingBand() {
        val band = EDGE_PROGRESS_RING_INNER + EDGE_PROGRESS_NEXT_TICK
        assertEquals(
            "the hint inset must be the ring band plus the gap, not a hard-coded 20dp",
            band + EDGE_PROGRESS_HINT_GAP,
            SCORE_HINT_TOP_INSET,
        )
        assertTrue(
            "the hint top inset ${SCORE_HINT_TOP_INSET.value}dp does not clear the " +
                "${band.value}dp ring band",
            SCORE_HINT_TOP_INSET > band,
        )
    }

    @Test
    fun ringBandIncludesTheTickThatReachesInward() {
        assertTrue(
            "the safe band must cover the next-alarm tick's inward reach, not just the stroke",
            EDGE_PROGRESS_RING_INNER + EDGE_PROGRESS_NEXT_TICK > EDGE_PROGRESS_RING_INNER,
        )
    }
}
