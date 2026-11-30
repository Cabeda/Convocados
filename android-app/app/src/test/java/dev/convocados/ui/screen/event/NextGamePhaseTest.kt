package dev.convocados.ui.screen.event

import dev.convocados.ui.screen.event.story.NextGamePhase
import dev.convocados.data.api.EventDetail
import dev.convocados.ui.screen.event.story.nextGamePhase
import dev.convocados.ui.screen.event.story.nextGamePhaseOf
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

    private fun event(gameStatus: String? = null, recurring: Boolean = false) = EventDetail(
        id = "e", title = "T", dateTime = "2026-11-27T18:00:00Z", maxPlayers = 10, durationMinutes = 60,
        isRecurring = recurring, gameStatus = gameStatus,
    )
    private val kickoff = java.time.Instant.parse("2026-11-27T18:00:00Z").toEpochMilli()

    @Test fun `an event payload maps to the phase through its game status and recurrence`() {
        assertEquals(NextGamePhase.Open, nextGamePhaseOf(event(), kickoff - minute))
        assertEquals(NextGamePhase.None, nextGamePhaseOf(event(), kickoff + 61 * minute))
        assertEquals(NextGamePhase.SignupsSoon, nextGamePhaseOf(event(recurring = true), kickoff + 61 * minute))
        assertEquals(NextGamePhase.Cancelled, nextGamePhaseOf(event(gameStatus = "cancelled"), kickoff - minute))
    }

    @Test fun `an unparseable date leaves the roster open rather than hiding it`() {
        assertEquals(NextGamePhase.Open, nextGamePhaseOf(event().copy(dateTime = "soon"), kickoff))
    }
}
