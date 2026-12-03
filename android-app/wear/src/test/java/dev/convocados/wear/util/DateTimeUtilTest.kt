package dev.convocados.wear.util

import org.junit.Assert.*
import org.junit.Test
import java.time.Instant
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

class DateTimeUtilTest {

    // ── parseInstant ─────────────────────────────────────────────────────

    @Test
    fun `parseInstant parses ISO zoned datetime`() {
        val input = "2025-06-15T14:30:00+01:00"
        val result = parseInstant(input)
        assertNotNull(result)
        assertEquals(
            ZonedDateTime.parse(input).toInstant(),
            result,
        )
    }

    @Test
    fun `parseInstant parses UTC instant format`() {
        val input = "2025-06-15T13:30:00Z"
        val result = parseInstant(input)
        assertNotNull(result)
        assertEquals(Instant.parse(input), result)
    }

    @Test
    fun `parseInstant parses ISO datetime without offset`() {
        // ISO_DATE_TIME also handles "2025-06-15T14:30:00" when a zone is implicit
        val input = "2025-06-15T14:30:00Z"
        val result = parseInstant(input)
        assertNotNull(result)
    }

    @Test
    fun `parseInstant returns null for garbage input`() {
        assertNull(parseInstant("not-a-date"))
        assertNull(parseInstant(""))
        assertNull(parseInstant("2025-13-45"))
    }

    // ── formatRelativeTime ───────────────────────────────────────────────

    @Test
    fun `formatRelativeTime returns In progress for recent past`() {
        // 30 minutes ago
        val instant = Instant.now().minus(30, ChronoUnit.MINUTES)
        val input = ZonedDateTime.ofInstant(instant, ZoneOffset.UTC)
            .format(DateTimeFormatter.ISO_DATE_TIME)
        assertEquals("In progress", formatRelativeTime(input))
    }

    @Test
    fun `formatRelativeTime returns minutes for near future`() {
        // 15 minutes from now
        val instant = Instant.now().plus(15, ChronoUnit.MINUTES)
        val input = ZonedDateTime.ofInstant(instant, ZoneOffset.UTC)
            .format(DateTimeFormatter.ISO_DATE_TIME)
        val result = formatRelativeTime(input)
        assertTrue("Expected 'In XXm' but got '$result'", result.startsWith("In ") && result.endsWith("m"))
    }

    @Test
    fun `formatRelativeTime returns hours for medium future`() {
        // 3 hours from now
        val instant = Instant.now().plus(180, ChronoUnit.MINUTES)
        val input = ZonedDateTime.ofInstant(instant, ZoneOffset.UTC)
            .format(DateTimeFormatter.ISO_DATE_TIME)
        val result = formatRelativeTime(input)
        assertTrue("Expected 'In Xh Ym' but got '$result'", result.startsWith("In ") && result.contains("h"))
    }

    @Test
    fun `formatRelativeTime returns hours ago for past games`() {
        // 5 hours ago
        val instant = Instant.now().minus(300, ChronoUnit.MINUTES)
        val input = ZonedDateTime.ofInstant(instant, ZoneOffset.UTC)
            .format(DateTimeFormatter.ISO_DATE_TIME)
        val result = formatRelativeTime(input)
        assertTrue("Expected 'Xh ago' but got '$result'", result.endsWith("h ago"))
    }

    @Test
    fun `formatRelativeTime returns raw string for unparseable input`() {
        assertEquals("garbage", formatRelativeTime("garbage"))
    }

    @Test
    fun `formatRelativeTime accepts a fixed clock for deterministic fixtures`() {
        val now = Instant.parse("2026-08-28T10:30:00Z")
        assertEquals(
            "In progress",
            formatRelativeTime("2026-08-28T10:15:00Z", now),
        )
        assertEquals(
            "In 1h 30m",
            formatRelativeTime("2026-08-28T12:00:00Z", now),
        )
    }

    @Test
    fun `formatRelativeTime keeps a future sub-minute game as a countdown`() {
        val now = Instant.parse("2026-08-28T10:00:00Z")

        assertEquals(
            "In 1m",
            formatRelativeTime("2026-08-28T10:00:30Z", now),
        )
    }

    // ── gameListTimeState ─────────────────────────────────────────────────

    @Test
    fun `gameListTimeState is upcoming before kickoff`() {
        val now = Instant.parse("2026-08-28T10:00:00Z")

        assertEquals(
            GameListTimeState.UPCOMING,
            gameListTimeState("2026-08-28T10:30:00Z", "football-5v5", now),
        )
    }

    @Test
    fun `gameListTimeState is live at kickoff and until sport duration ends`() {
        val kickoff = Instant.parse("2026-08-28T10:00:00Z")

        assertEquals(
            GameListTimeState.LIVE,
            gameListTimeState("2026-08-28T10:00:00Z", "football-5v5", kickoff),
        )
        assertEquals(
            GameListTimeState.LIVE,
            gameListTimeState(
                "2026-08-28T10:00:00Z",
                "football-5v5",
                kickoff.plusSeconds(3_599),
            ),
        )
    }

    @Test
    fun `gameListTimeState is ended at the sport duration boundary`() {
        val kickoff = Instant.parse("2026-08-28T10:00:00Z")

        assertEquals(
            GameListTimeState.ENDED,
            gameListTimeState(
                "2026-08-28T10:00:00Z",
                "football-5v5",
                kickoff.plus(1, ChronoUnit.HOURS),
            ),
        )
        assertEquals(
            GameListTimeState.ENDED,
            gameListTimeState(
                "2026-08-28T10:00:00Z",
                "football-5v5",
                kickoff.plus(90, ChronoUnit.MINUTES),
            ),
        )
    }

    @Test
    fun `gameListTimeState uses each sports configured duration`() {
        val kickoff = Instant.parse("2026-08-28T10:00:00Z")

        assertEquals(
            GameListTimeState.ENDED,
            gameListTimeState(
                "2026-08-28T10:00:00Z",
                "basketball",
                kickoff.plus(48, ChronoUnit.MINUTES),
            ),
        )
        assertEquals(
            GameListTimeState.LIVE,
            gameListTimeState(
                "2026-08-28T10:00:00Z",
                "football-7v7",
                kickoff.plus(60, ChronoUnit.MINUTES),
            ),
        )
    }

    @Test
    fun `gameListTimeState uses the Event duration over the sport default`() {
        val kickoff = Instant.parse("2026-08-28T10:00:00Z")
        // A 30-minute Event ends before the 60-minute football default; 120 is still live.
        assertEquals(GameListTimeState.ENDED, gameListTimeState("2026-08-28T10:00:00Z", "football-5v5", kickoff.plus(31, ChronoUnit.MINUTES), 30))
        assertEquals(GameListTimeState.LIVE, gameListTimeState("2026-08-28T10:00:00Z", "football-5v5", kickoff.plus(100, ChronoUnit.MINUTES), 120))
    }

    @Test
    fun `gameListTimeState returns unknown for an invalid date`() {
        assertEquals(
            GameListTimeState.UNKNOWN,
            gameListTimeState("not-a-date", "football-5v5", Instant.EPOCH),
        )
    }

    // ── canScoreGame ──────────────────────────────────────────────────────

    @Test
    fun `canScoreGame returns true for game starting now`() {
        val instant = Instant.now()
        val input = ZonedDateTime.ofInstant(instant, ZoneOffset.UTC)
            .format(DateTimeFormatter.ISO_DATE_TIME)
        assertTrue(canScoreGame(input))
    }

    @Test
    fun `canScoreGame returns true for game starting in 30 minutes`() {
        val instant = Instant.now().plus(30, ChronoUnit.MINUTES)
        val input = ZonedDateTime.ofInstant(instant, ZoneOffset.UTC)
            .format(DateTimeFormatter.ISO_DATE_TIME)
        assertTrue(canScoreGame(input))
    }

    @Test
    fun `canScoreGame returns true for game starting in exactly 60 minutes`() {
        val instant = Instant.now().plus(60, ChronoUnit.MINUTES)
        val input = ZonedDateTime.ofInstant(instant, ZoneOffset.UTC)
            .format(DateTimeFormatter.ISO_DATE_TIME)
        assertTrue(canScoreGame(input))
    }

    @Test
    fun `canScoreGame returns false for game well over 1 hour away`() {
        val instant = Instant.now().plus(90, ChronoUnit.MINUTES)
        val input = ZonedDateTime.ofInstant(instant, ZoneOffset.UTC)
            .format(DateTimeFormatter.ISO_DATE_TIME)
        assertFalse(canScoreGame(input))
    }

    @Test
    fun `canScoreGame returns false for game starting in 2 hours`() {
        val instant = Instant.now().plus(120, ChronoUnit.MINUTES)
        val input = ZonedDateTime.ofInstant(instant, ZoneOffset.UTC)
            .format(DateTimeFormatter.ISO_DATE_TIME)
        assertFalse(canScoreGame(input))
    }

    @Test
    fun `canScoreGame returns true for game that already started`() {
        val instant = Instant.now().minus(30, ChronoUnit.MINUTES)
        val input = ZonedDateTime.ofInstant(instant, ZoneOffset.UTC)
            .format(DateTimeFormatter.ISO_DATE_TIME)
        assertTrue(canScoreGame(input))
    }

    @Test
    fun `canScoreGame returns false for unparseable input`() {
        assertFalse(canScoreGame("garbage"))
    }

    @Test
    fun `canScoreGame returns true for JS toISOString format with milliseconds`() {
        // JavaScript's toISOString() produces "2025-01-15T14:30:00.000Z"
        val instant = Instant.now().plus(30, ChronoUnit.MINUTES)
        val jsFormat = instant.toString() // Produces "2025-01-15T14:30:00.000Z"
        assertTrue(canScoreGame(jsFormat))
    }

    @Test
    fun `canScoreGame handles UTC Z suffix correctly`() {
        // Simulate a game in 30 minutes, sent as UTC ISO string (what the API returns)
        val gameTime = Instant.now().plus(30, ChronoUnit.MINUTES)
        val apiString = gameTime.toString() // e.g., "2025-06-15T13:30:00.123Z"
        assertTrue("Expected scorable for game 30min away: $apiString", canScoreGame(apiString))
    }

    @Test
    fun `canScoreGame handles timezone offset format`() {
        // Some APIs might send offsets like "+01:00" instead of "Z"
        val instant = Instant.now().plus(30, ChronoUnit.MINUTES)
        val zoned = ZonedDateTime.ofInstant(instant, ZoneOffset.ofHours(1))
        val offsetString = zoned.format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)
        assertTrue("Expected scorable for offset format: $offsetString", canScoreGame(offsetString))
    }

    // ── isStalePastGame ──────────────────────────────────────────────────

    @Test
    fun `isStalePastGame returns false for recurring game regardless of age`() {
        val instant = Instant.now().minus(7, ChronoUnit.DAYS)
        val input = ZonedDateTime.ofInstant(instant, ZoneOffset.UTC)
            .format(DateTimeFormatter.ISO_DATE_TIME)
        assertFalse(isStalePastGame(input, true))
    }

    @Test
    fun `isStalePastGame returns false for non-recurring game less than 1 day old`() {
        val instant = Instant.now().minus(30, ChronoUnit.MINUTES)
        val input = ZonedDateTime.ofInstant(instant, ZoneOffset.UTC)
            .format(DateTimeFormatter.ISO_DATE_TIME)
        assertFalse(isStalePastGame(input, false))
    }

    @Test
    fun `isStalePastGame returns true for non-recurring game more than 1 day old`() {
        val instant = Instant.now().minus(2, ChronoUnit.DAYS)
        val input = ZonedDateTime.ofInstant(instant, ZoneOffset.UTC)
            .format(DateTimeFormatter.ISO_DATE_TIME)
        assertTrue(isStalePastGame(input, false))
    }

    @Test
    fun `isStalePastGame returns false for future game`() {
        val instant = Instant.now().plus(1, ChronoUnit.HOURS)
        val input = ZonedDateTime.ofInstant(instant, ZoneOffset.UTC)
            .format(DateTimeFormatter.ISO_DATE_TIME)
        assertFalse(isStalePastGame(input, false))
    }

    @Test
    fun `isStalePastGame returns true for unparseable input`() {
        assertTrue(isStalePastGame("garbage", false))
    }
}
