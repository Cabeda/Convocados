package dev.convocados.data.api

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OrganizerAutomationTest {

    @Test
    fun `threshold accepts exactly the server range 2 to 5`() {
        assertFalse(OrganizerAutomation.isValidAutoConfirmThreshold(1))
        assertTrue(OrganizerAutomation.isValidAutoConfirmThreshold(2))
        assertTrue(OrganizerAutomation.isValidAutoConfirmThreshold(3))
        assertTrue(OrganizerAutomation.isValidAutoConfirmThreshold(5))
        assertFalse(OrganizerAutomation.isValidAutoConfirmThreshold(6))
    }

    @Test
    fun `coercing a slider value lands inside the server range`() {
        assertEquals(2, OrganizerAutomation.coerceAutoConfirmThreshold(1))
        assertEquals(3, OrganizerAutomation.coerceAutoConfirmThreshold(3))
        assertEquals(5, OrganizerAutomation.coerceAutoConfirmThreshold(6))
    }

    @Test
    fun `safe defaults are off-equivalent - threshold 3 and digest at 09-00`() {
        assertEquals(3, OrganizerAutomation.AUTO_CONFIRM_DEFAULT_THRESHOLD)
        assertEquals("09:00", OrganizerAutomation.DEFAULT_DIGEST_TIME)
        assertTrue(OrganizerAutomation.isValidAutoConfirmThreshold(OrganizerAutomation.AUTO_CONFIRM_DEFAULT_THRESHOLD))
        assertTrue(OrganizerAutomation.isValidDigestTime(OrganizerAutomation.DEFAULT_DIGEST_TIME))
    }

    @Test
    fun `digest time accepts only zero-padded HH-MM like the server`() {
        assertTrue(OrganizerAutomation.isValidDigestTime("09:00"))
        assertTrue(OrganizerAutomation.isValidDigestTime("00:00"))
        assertTrue(OrganizerAutomation.isValidDigestTime("23:59"))
        assertFalse(OrganizerAutomation.isValidDigestTime("9:00"))
        assertFalse(OrganizerAutomation.isValidDigestTime("24:00"))
        assertFalse(OrganizerAutomation.isValidDigestTime("09:60"))
        assertFalse(OrganizerAutomation.isValidDigestTime(""))
    }

    @Test
    fun `parse and format round-trip a digest time for the picker`() {
        assertEquals(9 to 0, OrganizerAutomation.parseDigestTime("09:00"))
        assertEquals(7 to 5, OrganizerAutomation.parseDigestTime("07:05"))
        assertEquals("07:05", OrganizerAutomation.formatDigestTime(7, 5))
        assertEquals("23:59", OrganizerAutomation.formatDigestTime(23, 59))
    }

    @Test
    fun `parsing an invalid digest time yields null so the picker falls back to the default`() {
        assertNull(OrganizerAutomation.parseDigestTime("24:00"))
        assertNull(OrganizerAutomation.parseDigestTime("9:00"))
        assertNull(OrganizerAutomation.parseDigestTime("soon"))
    }
}
