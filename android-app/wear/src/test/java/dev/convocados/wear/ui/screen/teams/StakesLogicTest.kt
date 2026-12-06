package dev.convocados.wear.ui.screen.teams

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class StakesLogicTest {

    @Test
    fun `scenarioAt falls back to the first scenario`() {
        val data = stakesPreview()
        assertEquals("teamOne", data.scenarioAt(0)?.outcome)
        assertEquals("teamTwo", data.scenarioAt(2)?.outcome)
        assertEquals("teamOne", data.scenarioAt(99)?.outcome)
        assertNull(data.copy(scenarios = emptyList()).scenarioAt(0))
    }

    @Test
    fun `viewerStake only returns the viewer's row`() {
        val data = stakesPreview()
        assertEquals(2, viewerStake(data, data.scenarioAt(0))?.rpDelta)
        assertNull(viewerStake(data.copy(viewerName = "Nobody"), data.scenarioAt(0)))
        assertNull(viewerStake(data, null))
    }

    @Test
    fun `crewMove and crewColorArgb follow the web`() {
        assertEquals("", crewMove(0))
        assertEquals(" ▲2", crewMove(2))
        assertEquals(" ▼3", crewMove(-3))
        assertEquals(0xFF4DB6AC, crewColorArgb("c1"))
        assertEquals(0xFF3FA8A0, crewColorArgb("abc"))
        assertEquals(crewColorArgb("same"), crewColorArgb("same"))
    }
}
