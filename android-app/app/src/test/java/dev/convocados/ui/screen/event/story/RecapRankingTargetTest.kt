package dev.convocados.ui.screen.event.story

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The Ranking row under the recap: the live Season first, then the page the viewer can use. */
class RecapRankingTargetTest {
    @Test
    fun `active season opens before any ranking fallback`() {
        assertEquals(RecapRankingTarget.Season("s1"), recapRankingTarget("s1", eloEnabled = true, canManage = true))
    }

    @Test
    fun `falls back to Rankings only when ratings are on and the viewer manages`() {
        assertEquals(RecapRankingTarget.Rankings, recapRankingTarget(null, eloEnabled = true, canManage = true))
        assertNull(recapRankingTarget(null, eloEnabled = false, canManage = true))
        assertNull(recapRankingTarget(null, eloEnabled = true, canManage = false))
    }
}
