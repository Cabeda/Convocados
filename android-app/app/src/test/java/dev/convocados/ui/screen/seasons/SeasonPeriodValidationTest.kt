package dev.convocados.ui.screen.seasons

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Only strict ISO days: the server reads `01/02/2026` month-first and rejects `2026-2-1`.
 * Robolectric never idles while the dialog's text cursor animates, so the dialog's
 * guard is pinned through the helper its Create button calls, not through the dialog.
 */
class SeasonPeriodValidationTest {
    @Test
    fun `accepts only a strict forward ISO range`() {
        assertTrue(isValidSeasonPeriod("2026-02-01", "2026-03-01"))
        assertFalse(isValidSeasonPeriod("01/02/2026", "01/03/2026"))
        assertFalse(isValidSeasonPeriod("2026-2-1", "2026-3-1"))
        assertFalse(isValidSeasonPeriod("2026-02-30", "2026-03-01"))
        assertFalse(isValidSeasonPeriod("", "2026-03-01"))
        assertFalse(isValidSeasonPeriod("2026-03-01", "2026-03-01"))
        assertFalse(isValidSeasonPeriod("2026-04-01", "2026-03-01"))
    }

    @Test
    fun `refuses a name longer than the server limit`() {
        assertTrue(canSubmitSeason("Spring", "2026-02-01", "2026-03-01"))
        assertTrue(canSubmitSeason("x".repeat(100), "2026-02-01", "2026-03-01"))
        assertFalse(canSubmitSeason("x".repeat(101), "2026-02-01", "2026-03-01"))
    }
}
