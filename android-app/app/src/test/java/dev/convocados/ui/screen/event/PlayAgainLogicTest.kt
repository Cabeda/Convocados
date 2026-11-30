package dev.convocados.ui.screen.event

import dev.convocados.ui.screen.event.story.NextGamePhase
import dev.convocados.ui.screen.event.story.PlayAgainView
import dev.convocados.ui.screen.event.story.nextGamePhase
import dev.convocados.ui.screen.event.story.playAgainShown
import dev.convocados.ui.screen.event.story.playAgainView
import dev.convocados.ui.screen.event.story.weekdayOf
import java.time.Instant
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Kotlin twin of the `playAgainView` cases in `src/test/teamsView.test.ts`, and of when the web shows the block. */
class PlayAgainLogicTest {
    @Test fun `a manager is offered both ways to play again`() {
        assertEquals(PlayAgainView.Manage, playAgainView(canManage = true, ownerName = "Sam"))
        assertEquals(PlayAgainView.Manage, playAgainView(canManage = true, ownerName = null))
    }

    @Test fun `everyone else is told who to ask, or to ask the organizer when nobody owns it`() {
        assertEquals(PlayAgainView.Ask("Sam"), playAgainView(canManage = false, ownerName = "Sam"))
        assertEquals(PlayAgainView.Ask(null), playAgainView(canManage = false, ownerName = null))
    }

    @Test fun `it stands where the next game would be, only once a one-off has ended`() {
        val start = Instant.parse("2026-03-10T19:30:00Z").toEpochMilli()
        val minute = 60_000L
        fun phase(now: Long, weekly: Boolean, cancelled: Boolean = false) = nextGamePhase(now, start, 60, weekly, cancelled)
        assertFalse(playAgainShown(phase(start - 10 * minute, weekly = false)))
        assertFalse(playAgainShown(phase(start + 10 * minute, weekly = false)))
        assertTrue(playAgainShown(phase(start + 61 * minute, weekly = false)))
        // A weekly game that has ended waits for its reset; a cancelled one has nothing to play again.
        assertFalse(playAgainShown(phase(start + 61 * minute, weekly = true)))
        assertFalse(playAgainShown(phase(start + 61 * minute, weekly = false, cancelled = true)))
    }

    @Test fun `making it weekly takes the block away and brings the next game, with no other change`() {
        val start = Instant.parse("2026-03-10T19:30:00Z").toEpochMilli()
        val after = start + 90 * 60_000L
        assertEquals(NextGamePhase.None, nextGamePhase(after, start, 60, weekly = false, cancelled = false))
        assertEquals(NextGamePhase.SignupsSoon, nextGamePhase(after, start, 60, weekly = true, cancelled = false))
    }

    @Test fun `the weekday is the one where the game is played, not where the phone is`() {
        // 23:30 UTC on a Tuesday is already Wednesday in Lisbon in summer.
        val start = Instant.parse("2026-07-14T23:30:00Z").toEpochMilli()
        assertEquals("Tuesday", weekdayOf(start, "UTC", Locale.ENGLISH))
        assertEquals("Wednesday", weekdayOf(start, "Europe/Lisbon", Locale.ENGLISH))
        assertEquals("quarta-feira", weekdayOf(start, "Europe/Lisbon", Locale.forLanguageTag("pt-PT")))
        // An unknown zone falls back to UTC rather than failing the page.
        assertEquals("Tuesday", weekdayOf(start, "Not/AZone", Locale.ENGLISH))
    }
}
