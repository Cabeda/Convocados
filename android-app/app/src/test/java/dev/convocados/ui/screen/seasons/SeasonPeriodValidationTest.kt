package dev.convocados.ui.screen.seasons

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Only strict ISO days: the server reads `01/02/2026` month-first and rejects `2026-2-1`.
 *
 * The dialog itself cannot be driven here: Robolectric never reaches idle while
 * its text-field cursor animates (`AppNotIdleException`), so these tests pin the
 * guard the dialog's Create button calls rather than the dialog UI.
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

    /** The server rejects a trimmed name over 100 characters with a "required fields" error. */
    @Test
    fun `accepts a name up to the server limit`() {
        assertTrue(canSubmitSeason("Spring", "2026-02-01", "2026-03-01"))
        assertTrue(canSubmitSeason("x".repeat(100), "2026-02-01", "2026-03-01"))
        assertFalse(canSubmitSeason("x".repeat(101), "2026-02-01", "2026-03-01"))
        assertFalse(canSubmitSeason("   ", "2026-02-01", "2026-03-01"))
    }
}
