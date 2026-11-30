package dev.convocados.ui.screen.event

import dev.convocados.ui.screen.event.story.NextGamePhase
import dev.convocados.ui.screen.event.story.nextGamePhase
import dev.convocados.ui.screen.event.story.rosterOpen
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NextGamePhaseTest {
    private val start = 1_000_000_000L
    private val minute = 60_000L

    private fun phase(now: Long, weekly: Boolean = false, cancelled: Boolean = false) =
        nextGamePhase(nowMs = now, startMs = start, durationMinutes = 60, weekly = weekly, cancelled = cancelled)

    @Test fun `before kickoff the roster is open`() = assertEquals(NextGamePhase.Open, phase(start - minute))

    @Test fun `from kickoff to the end it is live`() {
        assertEquals(NextGamePhase.Live, phase(start))
        assertEquals(NextGamePhase.Live, phase(start + 59 * minute))
    }

    @Test fun `a one-off that ended has no next game`() = assertEquals(NextGamePhase.None, phase(start + 60 * minute))

    @Test fun `a weekly game that ended waits for its reset`() =
        assertEquals(NextGamePhase.SignupsSoon, phase(start + 61 * minute, weekly = true))

    @Test fun `cancelled wins over every clock reading`() {
        assertEquals(NextGamePhase.Cancelled, phase(start - minute, cancelled = true))
        assertEquals(NextGamePhase.Cancelled, phase(start + 90 * minute, weekly = true, cancelled = true))
    }

    @Test fun `joins and adds are offered only before the end of an uncancelled game`() {
        assertTrue(NextGamePhase.Open.rosterOpen())
        assertTrue(NextGamePhase.Live.rosterOpen())
        assertFalse(NextGamePhase.SignupsSoon.rosterOpen())
        assertFalse(NextGamePhase.None.rosterOpen())
        assertFalse(NextGamePhase.Cancelled.rosterOpen())
    }
}
