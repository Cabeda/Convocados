package dev.convocados.ui.screen.event

import dev.convocados.data.api.Player
import dev.convocados.data.api.UndoData
import dev.convocados.ui.screen.event.story.Countdown
import dev.convocados.ui.screen.event.story.NextGamePhase
import dev.convocados.ui.screen.event.story.RemoveRule
import dev.convocados.ui.screen.event.story.StatusLine
import dev.convocados.ui.screen.event.story.gameDateParts
import dev.convocados.ui.screen.event.story.statusLineOf
import dev.convocados.ui.screen.event.story.RepeatLabel
import dev.convocados.ui.screen.event.story.RsvpView
import dev.convocados.ui.screen.event.story.nextGameLabelShown
import dev.convocados.ui.screen.event.story.featuredBoundary
import dev.convocados.ui.screen.event.story.featuredDisplayInstant
import dev.convocados.ui.screen.event.story.nextOccurrenceInstant
import dev.convocados.ui.screen.event.story.offersUndo
import dev.convocados.ui.screen.event.story.countdownOf
import dev.convocados.ui.screen.event.story.foreignTimezoneLabel
import dev.convocados.ui.screen.event.story.isGameDay
import dev.convocados.ui.screen.event.story.nextTickDelayMs
import dev.convocados.ui.screen.event.story.perPlayerShare
import dev.convocados.ui.screen.event.story.removeRule
import dev.convocados.ui.screen.event.story.repeatLabelOf
import dev.convocados.ui.screen.event.story.rsvpView
import dev.convocados.ui.screen.event.story.sentenceCase
import dev.convocados.ui.screen.event.story.reorderedIds
import dev.convocados.ui.screen.event.story.shouldCloseManageSheet
import dev.convocados.ui.screen.event.story.showErrorAsSnackbar
import dev.convocados.ui.screen.event.story.splitRoster
import dev.convocados.ui.screen.event.story.waitingCounts
import java.time.Instant
import java.util.Locale
import org.junit.Test
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue

class NextGameLogicTest {
    private val hour = 3_600_000L
    private val minute = 60_000L

    private fun player(id: String, name: String = id, userId: String? = null) = Player(id = id, name = name, order = 0, userId = userId)

    // ── countdown ──────────────────────────────────────────────────────

    @Test fun `countdown is null once it has begun or a day or more away`() {
        assertNull(countdownOf(0))
        assertNull(countdownOf(-5))
        assertNull(countdownOf(24 * hour))
        assertNull(countdownOf(30 * hour))
    }

    @Test fun `countdown splits into hours and minutes and rounds a part minute up`() {
        assertEquals(Countdown(3, 12), countdownOf(3 * hour + 11 * minute + 1))
        assertEquals(Countdown(0, 1), countdownOf(1))
        assertEquals(Countdown(2, 0), countdownOf(2 * hour))
        assertEquals(Countdown(23, 59), countdownOf(24 * hour - minute - 1))
    }

    @Test fun `tick sleeps to the countdown window, then to each minute, then to the end, then never`() {
        val start = 100 * hour
        val end = start + hour
        assertEquals(10 * hour + 50, nextTickDelayMs(start - 34 * hour, start, end))
        assertEquals(30_000L + 50, nextTickDelayMs(start - 5 * hour - 30_000, start, end))
        assertEquals(minute + 50, nextTickDelayMs(start - 5 * hour, start, end))
        assertEquals(hour + 50, nextTickDelayMs(start, start, end))
        assertNull(nextTickDelayMs(end, start, end))
    }

    // ── game day ───────────────────────────────────────────────────────

    @Test fun `game day is judged on the calendar of the place where it is played`() {
        val start = Instant.parse("2026-03-10T23:30:00Z").toEpochMilli()
        // Kickoff 23:30Z on the 10th is the 11th in Tokyo; "now" (01:00Z) is still the 10th there.
        val earlyUtc = Instant.parse("2026-03-10T01:00:00Z").toEpochMilli()
        assertTrue(isGameDay(earlyUtc, start, "UTC"))
        assertFalse(isGameDay(earlyUtc, start, "Asia/Tokyo"))
        assertTrue(isGameDay(earlyUtc, start, ""))
    }

    @Test fun `a foreign time zone is named only when it differs`() {
        assertNull(foreignTimezoneLabel(null, "Europe/Lisbon"))
        assertNull(foreignTimezoneLabel("", "Europe/Lisbon"))
        assertNull(foreignTimezoneLabel("UTC", "Europe/Lisbon"))
        assertNull(foreignTimezoneLabel("Europe/Lisbon", "Europe/Lisbon"))
        assertEquals("New York", foreignTimezoneLabel("America/New_York", "Europe/Lisbon"))
    }

    @Test fun `sentence case follows the locale`() {
        assertEquals("Segunda-feira", sentenceCase("segunda-feira", Locale("pt", "PT")))
        assertEquals("Mon", sentenceCase("mon", Locale.ENGLISH))
        assertEquals("", sentenceCase("", Locale.ENGLISH))
        // Turkish dotted capital I, which is why the locale matters.
        assertEquals("\u0130zmir", sentenceCase("izmir", Locale("tr")))
    }

    // ── repeat and price ───────────────────────────────────────────────

    @Test fun `a one-off has no repeat label`() {
        assertNull(repeatLabelOf(null))
        assertNull(repeatLabelOf(""))
        assertNull(repeatLabelOf("not json"))
        assertNull(repeatLabelOf("""{"interval":2}"""))
    }

    @Test fun `repeat labels name the frequency and the interval`() {
        assertEquals(RepeatLabel.Weekly, repeatLabelOf("""{"freq":"weekly","interval":1,"byDay":"MO"}"""))
        assertEquals(RepeatLabel.EveryNWeeks(2), repeatLabelOf("""{"freq":"weekly","interval":2}"""))
        assertEquals(RepeatLabel.EveryDay, repeatLabelOf("""{"freq":"daily","interval":1}"""))
        assertEquals(RepeatLabel.EveryNDays(3), repeatLabelOf("""{"freq":"daily","interval":3}"""))
        assertEquals(RepeatLabel.EveryMonth, repeatLabelOf("""{"freq":"monthly","interval":1}"""))
        assertEquals(RepeatLabel.EveryNMonths(2), repeatLabelOf("""{"freq":"monthly","interval":2}"""))
        assertEquals(RepeatLabel.EveryYear, repeatLabelOf("""{"freq":"yearly","interval":1}"""))
        assertEquals(RepeatLabel.EveryNYears(2), repeatLabelOf("""{"freq":"yearly","interval":2}"""))
        // No interval means every one.
        assertEquals(RepeatLabel.Weekly, repeatLabelOf("""{"freq":"weekly"}"""))
    }

    @Test fun `the per player share rounds to the nearest cent`() {
        assertEquals(0.0, perPlayerShare(50.0, 0), 0.0)
        assertEquals(5.0, perPlayerShare(50.0, 10), 0.0)
        assertEquals(3.33, perPlayerShare(10.0, 3), 1e-9)
        assertEquals(0.67, perPlayerShare(10.0, 15), 1e-9)
    }

    // ── RSVP ───────────────────────────────────────────────────────────

    @Test fun `signed out viewers are asked to sign in`() {
        assertEquals(RsvpView.SignIn, rsvpView(null, emptyList(), 10, null))
        assertEquals(RsvpView.SignIn, rsvpView("", emptyList(), 10, null))
    }

    @Test fun `a viewer not on the list chooses, and is told when the game is full`() {
        val three = listOf(player("a", userId = "u1"), player("b"), player("c"))
        assertEquals(RsvpView.Choose(full = false), rsvpView("me", three, 4, null))
        assertEquals(RsvpView.Choose(full = true), rsvpView("me", three, 3, null))
    }

    @Test fun `a viewer on the list is in with their team, or on the bench with their place in the queue`() {
        val roster = listOf(player("a", userId = "u1"), player("b", userId = "me"), player("c", userId = "u3"), player("d", userId = "u4"))
        assertEquals(RsvpView.In("Team 2"), rsvpView("me", roster, 3, "Team 2"))
        assertEquals(RsvpView.Bench(1), rsvpView("u4", roster, 3, null))
        assertEquals(RsvpView.Bench(2), rsvpView("u4", roster, 2, null))
    }

    @Test fun `a row that merely shares the viewer's name is not the viewer`() {
        val roster = listOf(player("a", name = "Ana", userId = null))
        assertEquals(RsvpView.Choose(full = false), rsvpView("me", roster, 4, null))
    }

    // ── waiting, remove, undo ──────────────────────────────────────────

    @Test fun `someone who said no and is not on the list is out, and can change their mind`() {
        val roster = listOf(player("a", userId = "u1"))
        assertEquals(RsvpView.Out, rsvpView("me", roster, 4, null, rsvp = "no"))
    }

    @Test fun `being on the list outranks an old no`() {
        val roster = listOf(player("a", userId = "me"))
        assertEquals(RsvpView.In(null), rsvpView("me", roster, 4, null, rsvp = "no"))
    }

    @Test fun `yes, maybe and no answer at all still ask the question`() {
        val roster = listOf(player("a", userId = "u1"))
        listOf("yes", "maybe", null).forEach { assertEquals(RsvpView.Choose(full = false), rsvpView("me", roster, 4, null, rsvp = it)) }
    }

    @Test fun `signed out stays signed out whatever an earlier visit said`() {
        assertEquals(RsvpView.SignIn, rsvpView(null, emptyList(), 4, null, rsvp = "no"))
    }

    @Test fun `waiting counts know whether there is anything to say`() {
        assertFalse(waitingCounts(0, 0).any)
        assertTrue(waitingCounts(1, 0).any)
        assertTrue(waitingCounts(0, 2).any)
    }

    @Test fun `undo is offered whenever the server sent a token, and never without one`() {
        assertTrue(offersUndo(UndoData(name = "Ana", order = 2, userId = null, removedAt = 1L)))
        assertFalse(offersUndo(null))
    }

    @Test fun `the Next game label shows with the recap, and holds its place while the recap is on its way`() {
        assertTrue(nextGameLabelShown(recapVisible = true, hasLastGame = false, recapSettled = true))
        assertTrue(nextGameLabelShown(recapVisible = false, hasLastGame = true, recapSettled = false))
    }

    @Test fun `with nothing to recap, or a recap that is hidden, there is no label`() {
        assertFalse(nextGameLabelShown(recapVisible = false, hasLastGame = false, recapSettled = false))
        assertFalse(nextGameLabelShown(recapVisible = false, hasLastGame = true, recapSettled = true))
    }

    @Test fun `your own row is leaving`() {
        assertEquals(RemoveRule.Self, removeRule("me", organizer = false, playerUserId = "me"))
        assertEquals(RemoveRule.Self, removeRule("me", organizer = true, playerUserId = "me"))
        assertEquals(RemoveRule.Self, removeRule("me", organizer = false, playerUserId = null, nameMatch = true))
    }

    @Test fun `an organizer takes a guest off at once and asks before removing an account`() {
        assertEquals(RemoveRule.Direct, removeRule("org", organizer = true, playerUserId = null))
        assertEquals(RemoveRule.ConfirmAccount, removeRule("org", organizer = true, playerUserId = "u1"))
    }

    @Test fun `a player may take a guest off after asking, and never someone with an account`() {
        assertEquals(RemoveRule.ConfirmGuest, removeRule("me", organizer = false, playerUserId = null))
        assertEquals(RemoveRule.None, removeRule("me", organizer = false, playerUserId = "u1"))
    }

    @Test fun `a signed out visitor takes off only the names this device added`() {
        assertEquals(RemoveRule.Direct, removeRule(null, organizer = false, playerUserId = null, addedHere = true))
        assertEquals(RemoveRule.None, removeRule(null, organizer = false, playerUserId = null, addedHere = false))
        assertEquals(RemoveRule.None, removeRule(null, organizer = false, playerUserId = "u1", addedHere = true))
    }

    // ── roster split ───────────────────────────────────────────────────

    @Test fun `the first maxPlayers play and the rest wait in order`() {
        val roster = listOf("a", "b", "c", "d", "e").map { player(it) }
        val split = splitRoster(roster, 3)
        assertEquals(listOf("a", "b", "c"), split.active.map { it.id })
        assertEquals(listOf("d", "e"), split.bench.map { it.id })
        assertEquals(0, split.spotsLeft)
    }

    @Test fun `spots left never goes below zero and an empty list has all of them`() {
        assertEquals(16, splitRoster(emptyList(), 16).spotsLeft)
        assertEquals(2, splitRoster(listOf(player("a")), 3).spotsLeft)
        assertTrue(splitRoster(listOf(player("a")), 3).bench.isEmpty())
        assertEquals(0, splitRoster(listOf(player("a")), 0).spotsLeft)
    }

    // ── drag to reorder ────────────────────────────────────────────────

    @Test fun `a dragged player lands at the place it was dropped on`() {
        val ids = listOf("a", "b", "c", "d")
        assertEquals(listOf("b", "c", "a", "d"), reorderedIds(ids, 0, 2))
        assertEquals(listOf("d", "a", "b", "c"), reorderedIds(ids, 3, 0))
        assertEquals(listOf("a", "c", "b", "d"), reorderedIds(ids, 1, 2))
    }

    @Test fun `a drop that changes nothing, or a place off the list, leaves the order alone`() {
        val ids = listOf("a", "b", "c")
        assertEquals(ids, reorderedIds(ids, 1, 1))
        assertEquals(ids, reorderedIds(ids, -1, 2))
        assertEquals(ids, reorderedIds(ids, 0, 3))
        assertEquals(emptyList<String>(), reorderedIds(emptyList(), 0, 0))
    }

    @Test fun `a sheet error waits for the sheet to close before the page snackbar shows it`() {
        assertTrue(showErrorAsSnackbar("failed", manageSheetOpen = false, hasEvent = true))
        assertFalse(showErrorAsSnackbar("failed", manageSheetOpen = true, hasEvent = true))
        assertFalse(showErrorAsSnackbar(null, manageSheetOpen = false, hasEvent = true))
        // The empty/not-found page renders its own error: no transient snackbar there.
        assertFalse(showErrorAsSnackbar("failed", manageSheetOpen = false, hasEvent = false))
    }

    @Test fun `the clock closing the roster frees a stranded sheet error for the page snackbar`() {
        // The sheet renders under manageOpen && rosterOpen; when the clock closes the roster the sheet is disposed
        // without onDismiss, so the open request must be cleared or the error is shown neither inline nor as a snackbar.
        assertTrue(shouldCloseManageSheet(manageOpen = true, rosterOpen = false))
        assertFalse(shouldCloseManageSheet(manageOpen = true, rosterOpen = true))
        assertFalse(shouldCloseManageSheet(manageOpen = false, rosterOpen = false))
        // Once cleared, the same error falls back to the page snackbar instead of being stranded.
        assertTrue(showErrorAsSnackbar("failed", manageSheetOpen = false, hasEvent = true))
    }

    // ── status line and date parts ─────────────────────────────────────

    @Test fun `the status line is the countdown inside the last day and sign-ups between weeks`() {
        val start = 100 * hour
        assertEquals(StatusLine.SignupsSoon, statusLineOf(NextGamePhase.SignupsSoon, start + 2 * hour, start))
        assertEquals(StatusLine.StartsInM(45), statusLineOf(NextGamePhase.Open, start - 45 * minute, start))
        assertEquals(StatusLine.StartsInH(3), statusLineOf(NextGamePhase.Open, start - 3 * hour, start))
        assertEquals(StatusLine.StartsInHM(3, 12), statusLineOf(NextGamePhase.Open, start - 3 * hour - 12 * minute, start))
    }

    @Test fun `no status line far from the game, while it is live, once cancelled or when there is no next game`() {
        val start = 100 * hour
        assertNull(statusLineOf(NextGamePhase.Open, start - 2 * 24 * hour, start))
        assertNull(statusLineOf(NextGamePhase.Live, start + minute, start))
        assertNull(statusLineOf(NextGamePhase.Cancelled, start - hour, start))
        assertNull(statusLineOf(NextGamePhase.None, start + 5 * hour, start))
    }

    @Test fun `the date tile reads in the game's zone, not the phone's`() {
        val start = Instant.parse("2026-03-10T19:30:00Z").toEpochMilli()
        val lisbon = gameDateParts(start, "Europe/Lisbon", Locale("pt", "PT"))
        assertEquals("19:30", lisbon.time)
        assertEquals("10", lisbon.day)
        val tokyo = gameDateParts(start, "Asia/Tokyo", Locale("pt", "PT"))
        assertEquals("04:30", tokyo.time)
        assertEquals("11", tokyo.day)
        assertEquals("Mar", gameDateParts(start, "UTC", Locale("pt", "PT")).month.take(3))
    }

    @Test fun `featured display stays served while live and advances once kickoff passes`() {
        val start = Instant.parse("2026-03-10T19:30:00Z")
        val rule = """{"freq":"weekly","interval":1}"""
        val before = Instant.parse("2026-03-10T19:00:00Z")
        val after = Instant.parse("2026-03-10T20:00:00Z")
        // Before kickoff and live: served kickoff, boundary at kickoff / never.
        assertEquals(start, featuredDisplayInstant(start, rule, false, before, "UTC"))
        assertEquals(start, featuredDisplayInstant(start, rule, true, after, "UTC"))
        assertEquals(start, featuredBoundary(start, rule, false, before, "UTC"))
        assertNull(featuredBoundary(start, rule, true, after, "UTC"))
        // Retained screen after kickoff: advances; boundary is that occurrence.
        assertEquals(
            Instant.parse("2026-03-17T19:30:00Z"),
            featuredDisplayInstant(start, rule, false, after, "UTC"),
        )
        assertEquals(
            Instant.parse("2026-03-17T19:30:00Z"),
            featuredBoundary(start, rule, false, after, "UTC"),
        )
        // No recurrence: past kickoff stays served, no boundary.
        assertEquals(start, featuredDisplayInstant(start, null, false, after, "UTC"))
        assertNull(featuredBoundary(start, null, false, after, "UTC"))
        // Unreadable rule: nextOccurrenceInstant returns the (past) start, and
        // a past boundary would spin the card's clock loop — never returned.
        assertNull(featuredBoundary(start, "{not json", false, after, "UTC"))
        assertNull(featuredBoundary(start, """{"freq":"unknown","interval":1}""", false, after, "UTC"))
    }

    @Test fun `next occurrence advances a past weekly kickoff by whole interval weeks`() {
        val start = Instant.parse("2026-03-10T19:30:00Z") // Tuesday
        val after = Instant.parse("2026-03-12T00:00:00Z")
        assertEquals(
            Instant.parse("2026-03-17T19:30:00Z"),
            nextOccurrenceInstant(start, """{"freq":"weekly","interval":1}""", after, "UTC"),
        )
        // Strictly after: an occurrence exactly at `after` advances again.
        assertEquals(
            Instant.parse("2026-03-24T19:30:00Z"),
            nextOccurrenceInstant(start, """{"freq":"weekly","interval":1}""", Instant.parse("2026-03-17T19:30:00Z"), "UTC"),
        )
    }

    @Test fun `next occurrence lands on the byDay weekday`() {
        val start = Instant.parse("2026-03-10T19:30:00Z") // Tuesday
        assertEquals(
            Instant.parse("2026-03-13T19:30:00Z"), // Friday
            nextOccurrenceInstant(start, """{"freq":"weekly","interval":1,"byDay":"FR"}""", start, "UTC"),
        )
    }

    @Test fun `daily occurrence returns to wall-clock time after a DST gap`() {
        // 02:30 America/New_York starting 2026-03-07: Mar 8 is the spring gap
        // (shifted to 03:30 EDT that day only); Mar 9 is 02:30 EDT again.
        val start = Instant.parse("2026-03-07T07:30:00Z")
        val rule = """{"freq":"daily","interval":1}"""
        assertEquals(
            Instant.parse("2026-03-08T07:30:00Z"),
            nextOccurrenceInstant(start, rule, start, "America/New_York"),
        )
        assertEquals(
            Instant.parse("2026-03-09T06:30:00Z"),
            nextOccurrenceInstant(start, rule, Instant.parse("2026-03-08T08:00:00Z"), "America/New_York"),
        )
    }

    @Test fun `weekly 19_30 Europe Madrid stays 19_30 across the DST switch`() {
        val start = Instant.parse("2026-03-22T18:30:00Z") // 19:30 CET
        val rule = """{"freq":"weekly","interval":1}"""
        assertEquals(
            Instant.parse("2026-04-05T17:30:00Z"), // 19:30 CEST
            nextOccurrenceInstant(start, rule, Instant.parse("2026-03-30T00:00:00Z"), "Europe/Madrid"),
        )
    }

    @Test fun `an explicit anchorDay is honoured when the base is a shorter month`() {
        // Stored rules carry the series' original day; the base here is the
        // 15th, so only anchorDay can produce the 31st.
        val start = Instant.parse("2026-01-15T19:30:00Z")
        assertEquals(
            Instant.parse("2026-02-28T19:30:00Z"),
            nextOccurrenceInstant(start, """{"freq":"monthly","interval":1,"anchorDay":31}""", start, "UTC"),
        )
        assertEquals(
            Instant.parse("2026-03-31T19:30:00Z"),
            nextOccurrenceInstant(
                start, """{"freq":"monthly","interval":1,"anchorDay":31}""", Instant.parse("2026-02-28T19:30:00Z"), "UTC",
            ),
        )
    }

    @Test fun `monthly occurrence clamps to the anchor day and returns to it`() {
        val start = Instant.parse("2026-01-31T19:30:00Z")
        assertEquals(
            Instant.parse("2026-02-28T19:30:00Z"),
            nextOccurrenceInstant(start, """{"freq":"monthly","interval":1}""", start, "UTC"),
        )
        assertEquals(
            Instant.parse("2026-03-31T19:30:00Z"),
            nextOccurrenceInstant(start, """{"freq":"monthly","interval":1}""", Instant.parse("2026-02-28T19:30:00Z"), "UTC"),
        )
    }

    @Test fun `the tile says its weekday and month in sentence case and speaks the full date`() {
        val start = Instant.parse("2026-03-10T19:30:00Z").toEpochMilli()
        val parts = gameDateParts(start, "UTC", Locale.ENGLISH)
        assertEquals("Tue", parts.weekday)
        assertEquals("Mar", parts.month)
        assertEquals("Tuesday 10 March", parts.spoken)
    }
}
