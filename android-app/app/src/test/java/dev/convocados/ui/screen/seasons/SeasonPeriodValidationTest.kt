package dev.convocados.ui.screen.seasons

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The registration dates are sent to a server that parses them with
 * `new Date(...)`, which reads `01/02/2026` as January 2 and rejects
 * `2026-2-1`. Only strict ISO calendar days are deterministic.
 */
class SeasonPeriodValidationTest {

    @Test
    fun `accepts a strict ISO calendar range`() {
        assertTrue(isValidSeasonPeriod("2026-02-01", "2026-03-01"))
    }

    @Test
    fun `rejects a dd-mm range the server would read month-first`() {
        assertFalse(isValidSeasonPeriod("01/02/2026", "01/03/2026"))
    }

    @Test
    fun `rejects an unpadded day the server would reject`() {
        assertFalse(isValidSeasonPeriod("2026-2-1", "2026-3-1"))
    }

    @Test
    fun `rejects a day that does not exist`() {
        assertFalse(isValidSeasonPeriod("2026-02-30", "2026-03-01"))
    }

    @Test
    fun `rejects a range that closes on or before it opens`() {
        assertFalse(isValidSeasonPeriod("2026-03-01", "2026-03-01"))
        assertFalse(isValidSeasonPeriod("2026-04-01", "2026-03-01"))
    }

    @Test
    fun `rejects an empty field`() {
        assertFalse(isValidSeasonPeriod("", "2026-03-01"))
        assertFalse(isValidSeasonPeriod("2026-02-01", ""))
    }
}
